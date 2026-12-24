/**
 * Moves a value out of its place at the last read, instead of copying it there and dropping the
 * place later. A backend then keeps one reference fewer, which lets C reuse storage, saves Wasm a
 * deep copy, and leaves nothing to do after a self call in tail position.
 *
 * Only a shared read (`mode: 'shared'`) becomes a move. An owned copy has to be storage of its
 * own, while others may hold what the place does; a shared read promises only that nothing writes
 * its result, so it can be the place's own reference. The result stays shared, so every consumer
 * still treats its storage as held by others too.
 */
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
import type { SemanticType } from '../frontend/elaborated.ts';

/**
 * Where in a block something is: at an instruction, or in the block's cleanup, which is at the
 * index past the last instruction.
 */
type Position = { block: IRBlock; at: number };
type Read = Position & { instruction: Instruction & { op: 'copy-read' | 'scalar-read' } };
/** A drop of a place, in the unwind steps or the block cleanup that `at` says. */
type Drop = Position;
type Place = { binder: IRBlock; type: SemanticType; reads: Read[]; drops: Drop[] };
/** What the pass does, decided for a whole place before anything changes. */
type Edit = { move: Read } | { undrop: Drop } | { drop: IRBlock };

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

const isDrop = (step: UnwindStep, place: string): boolean =>
    step.kind === 'drop-place' && step.slot.place === place;

class Root {
    private readonly places = new Map<string, Place>();
    /** Places with a use this pass does not follow. */
    private readonly rejected: Set<string>;
    /** Where each nested block is. */
    private readonly parents = new Map<IRBlock, Position>();

    constructor(unit: IRUnit, body: IRBlock, fn?: IRFunction) {
        this.rejected = new Set([
            ...(unit.shared ?? []),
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
    }

    private bind(p: IRPattern, binder: IRBlock, deferred: boolean): void {
        bindings(p, (place, type) => {
            if (deferred || free(type) || this.places.has(place)) this.rejected.add(place);
            this.places.set(place, { binder, type, reads: [], drops: [] });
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
            case 'move':
            case 'acquire':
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

    /**
     * What leaves `place` empty at the end of `block`, or nothing if that is not possible. The
     * last read moves it, and no drop that runs after that read is needed any more. An error
     * thrown before the read still finds the place full and drops it.
     */
    private empty(place: Place, block: IRBlock): Edit[] | undefined {
        const held = <P extends Position>(all: P[]): { position: P; at: number }[] =>
            all.flatMap((position) => {
                const at = this.within(block, position);
                return at === undefined ? [] : [{ position, at }];
            });
        const reads = held(place.reads);
        if (!reads.length) return undefined;
        const last = Math.max(...reads.map((r) => r.at));
        const read = reads.find((r) => r.at === last)!.position;
        const after = held(place.drops).flatMap((d): Edit[] =>
            d.at > last ? [{ undrop: d.position }] : [],
        );
        const i = block.instructions[last]!;
        if (i === read.instruction) {
            const { type } = read.instruction.out;
            return type.tag === 'plain' && type.mode === 'shared'
                ? [{ move: read }, ...after]
                : undefined;
        }
        if (!('out' in i) || i.out.type.tag === 'flow') return undefined;
        if (i.op === 'scope' || i.op === 'inject') {
            const inside = this.empty(place, i.body);
            return inside && [...inside, ...after];
        }
        if (i.op !== 'case' && i.op !== 'case-focus') return undefined;
        const arms = i.cases.map((arm) => this.empty(place, arm.body));
        if (arms.every((edits) => !edits)) return undefined;
        // Every arm that goes on has to leave the place empty, so one that does not move it
        // drops it as it ends. One that always throws has dropped it on the way out.
        return [
            ...arms.flatMap((edits, n): Edit[] => {
                const { body } = i.cases[n]!;
                return edits ?? (body.diverges ? [] : [{ drop: body }]);
            }),
            ...after,
        ];
    }

    move(): void {
        for (const [name, place] of this.places) {
            if (this.rejected.has(name)) continue;
            for (const edit of this.empty(place, place.binder) ?? []) apply(name, edit);
        }
    }
}

function apply(place: string, edit: Edit): void {
    if ('drop' in edit) {
        const { cleanup } = edit.drop;
        if (!cleanup.some((step) => isDrop(step, place)))
            edit.drop.cleanup = [...cleanup, { kind: 'drop-place', slot: { place, path: [] } }];
        return;
    }
    if ('move' in edit) {
        const { block, at, instruction } = edit.move;
        const { origin, out, slot } = instruction;
        block.instructions[at] = { op: 'move', origin, out, slot };
        return;
    }
    const { block, at } = edit.undrop;
    const i = block.instructions[at];
    if (!i) block.cleanup = block.cleanup.filter((step: Cleanup) => !isDrop(step, place));
    else if ('unwind' in i && i.unwind)
        i.unwind = i.unwind.filter((step: UnwindStep) => !isDrop(step, place));
}

/** Changes the units of `program`, which are the caller's own and in specialized form. */
export function moveLastUses(program: TypedProgram): void {
    for (const unit of program.units) {
        new Root(unit, unit.entry).move();
        for (const fn of unit.functions) new Root(unit, fn.body, fn).move();
    }
}
