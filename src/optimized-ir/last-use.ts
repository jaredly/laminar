/**
 * Moves a value out of its place at the last read, instead of copying it there and dropping the
 * place later. A backend then keeps one reference fewer, which lets C reuse storage, saves Wasm a
 * deep copy, and leaves nothing to do after a self call in tail position.
 *
 * Only a shared read (`mode: 'shared'`) becomes a move. An owned copy has to be storage of its
 * own, while others may hold what the place does; a shared read promises only that nothing writes
 * its result, so it can be the place's own reference. The result stays shared, so every consumer
 * still treats its storage as held by others too.
 *
 * A self call in tail position becomes a loop only if nothing follows it. So a place that is
 * still full there, and would be dropped after the call, is emptied before it instead. That is
 * unobservable for a copyable value, whose disposal runs no code of the user's.
 */
import { linearUnions, requirements } from '../frontend/constraints.ts';
import { scalarCopyType } from '../typed-ir/place-semantics.ts';
import {
    nestedBlocks,
    subpatterns,
    type Cleanup,
    type Instruction,
    type IRBlock,
    type IRFunction,
    type IRPattern,
    type IRUnit,
    type SlotRef,
    type TypedProgram,
    type UnwindStep,
} from '../typed-ir/typed-ir.ts';
import type { SemanticFlow, SemanticType } from '../frontend/elaborated.ts';
import { operands } from './native.ts';

/**
 * Where in a block something is: at an instruction, or in the block's cleanup, which is at the
 * index past the last instruction.
 */
type Position = { block: IRBlock; at: number };
type Read = Position & { instruction: Instruction & { op: 'copy-read' | 'scalar-read' } };
/** A drop of a place, in the unwind steps or the block cleanup that `at` says. */
type Drop = Position;
type Place = {
    binder: IRBlock;
    type: SemanticType;
    /** Whether it is in `IRUnit.shared`, so others may hold its value and a lens only reads it. */
    shared: boolean;
    reads: Read[];
    /** Where lenses of it end, each in the block that makes it. */
    lenses: Position[];
    drops: Drop[];
};
/**
 * A self call in tail position, which is the last instruction of its block. `chain` is that
 * block and those around it, up to the body: what they clean up runs after the call.
 */
type Tail = { block: IRBlock; chain: ReadonlySet<IRBlock> };
/** What the pass does, decided for a whole place before anything changes. */
type Edit =
    | { move: Read }
    /** Read it only just before the instruction that uses what was read, and by moving it. */
    | { delay: Read; user: Instruction }
    | { undrop: Drop }
    | { drop: IRBlock }
    /** Empty the place just before the tail call that ends this block. */
    | { release: IRBlock; type: SemanticType };

/** A copy of one is no more than a register, and none is ever disposed. */
const free = (type: SemanticType): boolean =>
    (type.tag === 'tuple' && !type.items.length) ||
    (scalarCopyType(type) && !(type.tag === 'con' && type.name === 'String'));

function bindings(p: IRPattern, found: (place: string, type: SemanticType) => void): void {
    switch (p.kind) {
        case 'bind':
            return found(p.slot.place, p.type);
        case 'others':
            return bindings(p.inner, found);
        case 'tuple':
        case 'constructor':
        case 'variant':
            return p.items.forEach((item) => bindings(item, found));
        case 'record':
            return subpatterns(p).forEach((item) => bindings(item, found));
        case 'drop':
        case 'literal':
    }
}

/** `Copyable` asks nothing of nominal types but whether they are linear. */
const unasked = { get: () => undefined };
/** Whether nobody can tell when a value of this type is disposed. */
const disposedQuietly = (type: SemanticType, linear: ReadonlySet<string>): boolean =>
    requirements('Copyable', type, unasked, (name) => linear.has(name))?.length === 0;

const irShared = (value: SemanticType): SemanticFlow => ({ tag: 'plain', value, mode: 'shared' });

const isDrop = (step: UnwindStep, place: string): boolean =>
    step.kind === 'drop-place' && step.slot.place === place;

/** Whether `block` ends by calling the definition `self`, which it is in the code of. */
function callsSelf(self: string, block: IRBlock): boolean {
    const last = block.instructions.at(-1);
    if (last?.op !== 'call' || last.detached) return false;
    const callee = block.instructions.find((i) => 'out' in i && i.out.id === last.callee);
    return callee?.op === 'global' && callee.instance.definition === self;
}

/**
 * The index in `block` of the instruction that ends the lens made at `at`: a call given it, or
 * given another call's lens of it, that gives data. Undefined if it ends any other way.
 */
function lensEnd(block: IRBlock, at: number): number | undefined {
    const made = block.instructions[at]!;
    if (!('out' in made)) return undefined;
    const end = block.instructions.findIndex((i, n) => n > at && operands(i).includes(made.out.id));
    const user = block.instructions[end];
    if ((user?.op !== 'call' && user?.op !== 'native') || user.detached) return undefined;
    return user.out.type.tag === 'flow' ? lensEnd(block, end) : end;
}

class Root {
    private readonly places = new Map<string, Place>();
    /** Places with a use this pass does not follow. */
    private readonly rejected: Set<string>;
    /** Where each nested block is. */
    private readonly parents = new Map<IRBlock, Position>();
    /** The tail calls that nothing would follow if the places in the way were emptied. */
    private tails: Tail[] = [];
    /**
     * For a target that is to get no new loops, the blocks that end in a self call, with the first
     * thing each cleans up. A call with nothing after it is a loop already, and has to stay one.
     */
    private readonly calls = new Map<IRBlock, Cleanup | undefined>();
    private readonly shared: ReadonlySet<string>;

    constructor(
        unit: IRUnit,
        private readonly linear: ReadonlySet<string>,
        loops: boolean,
        body: IRBlock,
        fn?: IRFunction,
    ) {
        this.shared = new Set(unit.shared);
        this.rejected = new Set([
            ...unit.loans.flatMap((l) => [l.place, ...(l.owners ?? []).map((o) => o.place)]),
            ...(fn?.captures.map((c) => c.place) ?? []),
        ]);
        // The cleanup of a block whose result is a lens runs when that lens ends, not here.
        const deferred = fn?.type.result.tag === 'flow';
        fn?.parameters.forEach((p) => {
            if (p.lensPlace) {
                this.rejected.add(p.lensPlace);
                bindings(p.pattern, (place) => this.rejected.add(place));
            } else this.bind(p.pattern, body, deferred);
        });
        this.scan(body, deferred);
        const made = unit.entry.instructions[0];
        if (unit.definition && fn && made?.op === 'closure' && made.function === fn.id) {
            if (loops) this.findTails(unit.definition, body, []);
            else this.findSelfCalls(unit.definition, body);
        }
    }

    private findTails(self: string, block: IRBlock, around: IRBlock[]): void {
        const last = block.instructions.at(-1);
        if (!last || !('out' in last) || last.out.id !== block.result) return;
        if (last.out.type.tag === 'flow') return;
        const chain = [...around, block];
        if (last.op === 'case' || last.op === 'scope')
            nestedBlocks(last).forEach((nested) => this.findTails(self, nested, chain));
        if (last.op !== 'call' || !callsSelf(self, block)) return;
        const steps = [...chain.flatMap((b) => b.cleanup), ...(last.unwind ?? [])];
        if (
            steps.every((step) => step.kind === 'drop-place' && !this.rejected.has(step.slot.place))
        )
            this.tails.push({ block, chain: new Set(chain) });
    }

    private findSelfCalls(self: string, block: IRBlock): void {
        if (callsSelf(self, block)) this.calls.set(block, block.cleanup[0]);
        for (const i of block.instructions)
            nestedBlocks(i).forEach((nested) => this.findSelfCalls(self, nested));
    }

    private bind(p: IRPattern, binder: IRBlock, deferred: boolean): void {
        bindings(p, (place, type) => {
            if (deferred || this.places.has(place)) this.rejected.add(place);
            this.places.set(place, {
                binder,
                type,
                shared: this.shared.has(place),
                reads: [],
                lenses: [],
                drops: [],
            });
        });
    }

    private scan(block: IRBlock, deferred: boolean): void {
        block.instructions.forEach((i, at) => {
            this.uses(i, { block, at });
            if (i.op === 'bind') return this.bind(i.pattern, block, deferred);
            const inside =
                deferred || i.op === 'aslens' || ('out' in i && i.out.type.tag === 'flow');
            if (i.op === 'case')
                for (const arm of i.cases) this.bind(arm.pattern, arm.body, inside);
            for (const nested of nestedBlocks(i)) {
                this.parents.set(nested, { block, at });
                this.scan(nested, inside);
            }
        });
        this.drops(block.cleanup, { block, at: block.instructions.length });
    }

    private uses(i: Instruction, at: Position): void {
        const reject = (slot: SlotRef): unknown => this.rejected.add(slot.place);
        switch (i.op) {
            case 'copy-read':
            case 'scalar-read': {
                const place = this.places.get(i.slot.place);
                if (!place || i.slot.path.length || i.slot.permit) reject(i.slot);
                else place.reads.push({ ...at, instruction: i });
                break;
            }
            case 'acquire': {
                const place = this.places.get(i.slot.place);
                const end = lensEnd(at.block, at.at);
                if (!place?.shared || i.slot.permit || end === undefined) reject(i.slot);
                else place.lenses.push({ block: at.block, at: end });
                break;
            }
            case 'move':
                reject(i.slot);
                break;
            case 'give':
                if ('place' in i.from) this.rejected.add(i.from.place);
                break;
            case 'aslens':
                this.rejected.add(i.backing);
                i.holds.forEach(reject);
                break;
            case 'record':
                for (const part of i.parts)
                    if (part.kind === 'spread' && 'slot' in part.source) reject(part.source.slot);
                break;
            case 'case':
            case 'case-focus':
                for (const arm of i.cases) {
                    if ('place' in arm) this.rejected.add(arm.place);
                    // Only a case that gives a lens has these.
                    for (const step of [...(arm.setup ?? []), ...(arm.restored ?? [])])
                        if ('slot' in step) reject(step.slot);
                }
                break;
        }
        if ('unwind' in i && i.unwind) this.drops(i.unwind, at);
    }

    private drops(steps: readonly UnwindStep[], at: Position): void {
        for (const step of steps) {
            if (!('slot' in step)) continue;
            const place = this.places.get(step.slot.place);
            if (step.kind !== 'drop-place' || step.slot.path.length || step.slot.permit || !place)
                this.rejected.add(step.slot.place);
            else place.drops.push(at);
        }
    }

    /** The index in `block` that holds `position`, if it is within the block. */
    private within(block: IRBlock, position: Position): number | undefined {
        let here: Position | undefined = position;
        while (here && here.block !== block) here = this.parents.get(here.block);
        return here?.at;
    }

    /** Those of `positions` in `block`, with the index there that holds each. */
    private held<P extends Position>(block: IRBlock, all: P[]): { position: P; at: number }[] {
        return all.flatMap((position) => {
            const at = this.within(block, position);
            return at === undefined ? [] : [{ position, at }];
        });
    }

    /** The drops of `place` from the index `at` of `block` on. */
    private undrop(place: Place, block: IRBlock, at: number): Edit[] {
        return this.held(block, place.drops).flatMap((d): Edit[] =>
            d.at >= at ? [{ undrop: d.position }] : [],
        );
    }

    /**
     * What leaves `place` empty at the end of `block`, or nothing if that is not possible or
     * not worthwhile. The last read moves it, or else it is emptied before a tail call. No drop
     * that runs after that is needed any more. An error thrown before it still finds the place
     * full and drops it.
     */
    private empty(place: Place, block: IRBlock): Edit[] | undefined {
        const reads = this.held(block, place.reads);
        const lent = Math.max(-1, ...this.held(block, place.lenses).map((l) => l.at));
        const last = Math.max(-1, ...reads.map((r) => r.at));
        // A lens that ends later may still be reading what a move would take.
        const read = last >= lent ? reads.find((r) => r.at === last)?.position : undefined;
        if (read && read.instruction === block.instructions[last]) {
            const { type } = read.instruction.out;
            const shared = type.tag === 'plain' && type.mode === 'shared';
            // It does not matter whose a machine scalar is, but the verifier holds what leaves a
            // shared place to be shared.
            if (shared || (free(place.type) && !place.shared))
                return [{ move: read }, ...this.undrop(place, block, last + 1)];
        } else if (read && !free(place.type)) {
            const inside = this.emptyInside(place, block, last);
            if (inside) return inside;
        }
        const delayed = last < lent && this.delay(place, block, last, lent);
        if (delayed) return delayed;
        if (!this.tails.some((tail) => tail.chain.has(block))) return undefined;
        const end = block.instructions.length - 1;
        if (block.instructions[end]!.op !== 'call') return this.emptyInside(place, block, end);
        return this.release(place, block);
    }

    /** What empties `place` just before the call that ends `block`. */
    private release(place: Place, block: IRBlock): Edit[] | undefined {
        const end = block.instructions.length - 1;
        if (place.lenses.some((l) => l.block === block && l.at === end)) return undefined;
        if (!disposedQuietly(place.type, this.linear)) return undefined;
        return [{ release: block, type: place.type }, ...this.undrop(place, block, end)];
    }

    /**
     * As in `f(v, size(~v))`, where the last read comes before the last lens has ended, but what
     * it gives is only used after. Nothing writes the place in between, since a lens of a shared
     * value only reads it, so the value may as well be taken once the lens is done.
     */
    private delay(place: Place, block: IRBlock, last: number, lent: number): Edit[] | undefined {
        const read = place.reads.find((r) => r.block === block && r.at === last);
        if (!read) return undefined;
        const { id, type } = read.instruction.out;
        if (type.tag !== 'plain' || type.mode !== 'shared' || free(place.type)) return undefined;
        const at = block.instructions.findIndex((i) => operands(i).includes(id));
        if (at <= lent) return undefined;
        return [{ delay: read, user: block.instructions[at]! }, ...this.undrop(place, block, at)];
    }

    /** What leaves `place` empty after the instruction at `at`, by its nested blocks. */
    private emptyInside(place: Place, block: IRBlock, at: number): Edit[] | undefined {
        const i = block.instructions[at]!;
        if (!('out' in i) || i.out.type.tag === 'flow') return undefined;
        const after = this.undrop(place, block, at + 1);
        if (i.op === 'scope' || i.op === 'inject') {
            const inside = this.empty(place, i.body);
            return inside && [...inside, ...after];
        }
        if (i.op !== 'case' && i.op !== 'case-focus') return undefined;
        const arms = i.cases.map((arm) => this.empty(place, arm.body));
        if (arms.every((edits) => !edits)) return undefined;
        // Every arm that goes on has to leave the place empty, so one that does not move it
        // drops it as it ends. One that always throws has dropped it on the way out.
        const all = arms.map((edits, n): Edit[] | undefined => {
            const { body } = i.cases[n]!;
            if (edits || body.diverges) return edits ?? [];
            const loop = this.calls.has(body) && !this.calls.get(body);
            return loop ? this.release(place, body) : [{ drop: body }];
        });
        return all.every((edits) => !!edits) ? [...all.flat(), ...after] : undefined;
    }

    /** Whether `edits` leave nothing to do between `tail` and the return of its function. */
    private clears(tail: Tail, edits: ReadonlyMap<string, Edit[]>): boolean {
        for (const list of edits.values())
            if (list.some((edit) => 'drop' in edit && tail.chain.has(edit.drop))) return false;
        const cleared = (block: IRBlock, name: string): boolean =>
            !!edits
                .get(name)
                ?.some(
                    (edit) =>
                        'undrop' in edit &&
                        edit.undrop.block === block &&
                        edit.undrop.at === block.instructions.length,
                );
        return [...tail.chain].every((block) =>
            block.cleanup.every(
                (step) =>
                    step.kind === 'drop-place' &&
                    // The drop of a machine scalar does nothing. Only beside the call is there
                    // a backend, Wasm, that takes it for something to do.
                    ((block !== tail.block && free(this.places.get(step.slot.place)!.type)) ||
                        cleared(block, step.slot.place)),
            ),
        );
    }

    private plan(): Map<string, Edit[]> {
        const edits = new Map<string, Edit[]>();
        for (const [name, place] of this.places) {
            if (this.rejected.has(name)) continue;
            // Only for a tail call is it worth touching a machine scalar.
            if (free(place.type) && !this.tails.some((tail) => tail.block === place.binder))
                continue;
            const found = this.empty(place, place.binder);
            if (found) edits.set(name, found);
        }
        return edits;
    }

    move(): void {
        let edits = this.plan();
        // Emptying a place early helps only if nothing else is left after the call.
        for (;;) {
            const clear = this.tails.filter((tail) => this.clears(tail, edits));
            if (clear.length === this.tails.length) break;
            this.tails = clear;
            edits = this.plan();
        }
        // The edits that go by index come first, since the others insert and remove.
        const all = [...edits].flatMap(([name, list]) => list.map((edit) => ({ name, edit })));
        const shifts = (edit: Edit): boolean => 'release' in edit || 'delay' in edit;
        for (const { name, edit } of all) if (!shifts(edit)) apply(name, edit);
        for (const { name, edit } of all) if (shifts(edit)) apply(name, edit);
        // Dropping what is empty by now does nothing, but it keeps the call from being the last.
        for (const [block, first] of this.calls)
            if (first && !block.cleanup.length) block.cleanup = [first];
    }
}

/** Leaves `value` out of what is discarded on any way out of `i`. */
function undiscard(i: Instruction, value: string): void {
    if ('unwind' in i && i.unwind)
        i.unwind = i.unwind.filter((step) => step.kind !== 'discard' || step.value !== value);
    for (const block of nestedBlocks(i)) block.instructions.forEach((n) => undiscard(n, value));
}

const moved = ({ origin, out, slot }: Read['instruction']): Instruction => ({
    op: 'move',
    origin,
    out,
    slot,
});

function apply(place: string, edit: Edit): void {
    if ('release' in edit) {
        const { instructions } = edit.release;
        const call = instructions.pop() as Instruction & { op: 'call' };
        const { origin } = call;
        // As many as were put before the call, so no two have the same.
        const out = {
            id: `${call.out.id}/emptied${instructions.length}`,
            type: irShared(edit.type),
        };
        instructions.push(
            { op: 'move', origin, out, slot: { place, path: [] } },
            { op: 'bind', origin, value: out.id, pattern: { kind: 'drop', type: edit.type } },
            call,
        );
        return;
    }
    if ('drop' in edit) {
        const { cleanup } = edit.drop;
        if (!cleanup.some((step) => isDrop(step, place)))
            edit.drop.cleanup = [...cleanup, { kind: 'drop-place', slot: { place, path: [] } }];
        return;
    }
    if ('move' in edit) {
        const { block, at, instruction } = edit.move;
        block.instructions[at] = moved(instruction);
        return;
    }
    if ('delay' in edit) {
        const { block, instruction } = edit.delay;
        const { instructions } = block;
        const from = instructions.indexOf(instruction);
        const to = instructions.indexOf(edit.user);
        // Until then the place itself is still full, and the way out drops that.
        instructions.slice(from, to).forEach((i) => undiscard(i, instruction.out.id));
        instructions.splice(to, 0, moved(instruction));
        instructions.splice(from, 1);
        return;
    }
    const { block, at } = edit.undrop;
    const i = block.instructions[at];
    if (!i) block.cleanup = block.cleanup.filter((step: Cleanup) => !isDrop(step, place));
    else if ('unwind' in i && i.unwind)
        i.unwind = i.unwind.filter((step: UnwindStep) => !isDrop(step, place));
}

/**
 * Changes the units of `program`, which are the caller's own and in specialized form. `loops` is
 * whether the target's self tail calls may become loops that did not before. Without it, the
 * values still move, but no call is left without the cleanup it had after it.
 */
export function moveLastUses(program: TypedProgram, { loops }: { loops: boolean }): void {
    const linear = linearUnions(program.imports);
    for (const unit of program.units) {
        new Root(unit, linear, loops, unit.entry).move();
        for (const fn of unit.functions) new Root(unit, linear, loops, fn.body, fn).move();
    }
}
