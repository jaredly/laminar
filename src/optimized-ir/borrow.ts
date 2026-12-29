import {
    borrowedArguments,
    borrowedParameters,
    scalarCopyType,
} from '../typed-ir/place-semantics.ts';
import {
    armPatterns,
    nestedBlocks,
    type Cleanup,
    type Instruction,
    type IRBlock,
    type IRPattern,
    type IRUnit,
    type TypedProgram,
    type UnwindStep,
    type ValueId,
} from '../typed-ir/typed-ir.ts';
import { countUses, operands } from './native.ts';

type Case = Extract<Instruction, { op: 'case' }>;
type Read = Extract<Instruction, { op: 'copy-read' | 'scalar-read' }>;

/** Adds the places that `p` binds, or answers false if it makes a value rather than names a part. */
export function namesParts(p: IRPattern, into: Set<string>): boolean {
    switch (p.kind) {
        case 'bind':
            into.add(p.slot.place);
            return true;
        case 'drop':
        case 'literal':
            return true;
        case 'tuple':
        case 'constructor':
        case 'variant':
            return p.items.every((item) => namesParts(item, into));
        case 'record':
            return !p.rest && p.fields.every((f) => namesParts(f.pattern, into));
        case 'others':
            return false;
    }
}

/** Places that hold a lens or stand for what one is of. Only bindings of a value are borrowed. */
export function lensPlaces(unit: IRUnit): Set<string> {
    const found = new Set<string>();
    for (const loan of unit.loans) if (loan.owners) found.add(loan.place);
    for (const f of unit.functions) {
        f.parameters.forEach((p) => p.lensPlace && found.add(p.lensPlace));
        f.captures.forEach((c) => c.lens && found.add(c.place));
    }
    return found;
}

/**
 * Whether `body` only reads the places in `bound`, and `subject`, which the values in them are
 * parts of: it never moves, writes or drops one, or lends one where it might be written.
 * Dropping one in `bound` whole is allowed, since what borrows them removes those drops.
 */
function onlyReads(
    body: IRBlock,
    bound: ReadonlySet<string>,
    shared: ReadonlySet<string>,
    subject?: string,
): boolean {
    const held = (place: string) => place === subject || bound.has(place);
    const step = (s: UnwindStep, leaves: boolean): boolean => {
        if (!('slot' in s) || !held(s.slot.place)) return true;
        if (s.kind !== 'drop-place') return false;
        // A throw that ends the scope of the subject has left the arm.
        return s.slot.place === subject ? leaves : !s.slot.path.length;
    };
    const instruction = (i: Instruction): boolean => {
        if (i.op === 'move' && held(i.slot.place)) return false;
        // What nothing writes, no lens of it writes: see `IRUnit.shared`.
        if (i.op === 'acquire' && held(i.slot.place) && !shared.has(i.slot.place)) return false;
        if (i.op === 'give' && 'place' in i.from && held(i.from.place)) return false;
        if (
            i.op === 'record' &&
            i.parts.some(
                (p) => p.kind === 'spread' && 'slot' in p.source && held(p.source.slot.place),
            )
        )
            return false;
        if ('unwind' in i && !(i.unwind ?? []).every((s) => step(s, true))) return false;
        if (
            (i.op === 'case' || i.op === 'case-focus') &&
            !i.cases.every((c) => edges(c).every((s) => step(s, false)))
        )
            return false;
        return nestedBlocks(i).every(block);
    };
    const block = (b: IRBlock): boolean =>
        b.cleanup.every((s) => step(s, false)) && b.instructions.every(instruction);
    return block(body);
}
const edges = (arm: { setup?: Cleanup[]; restored?: Cleanup[] }): Cleanup[] => [
    ...(arm.setup ?? []),
    ...(arm.restored ?? []),
];

/** Removes the steps for which `drops` holds, from every cleanup and unwinding in `b`. */
function withoutSteps(b: IRBlock, drops: (s: UnwindStep) => boolean): void {
    const kept = <T extends UnwindStep>(steps: T[]): T[] => steps.filter((s) => !drops(s));
    b.cleanup = kept(b.cleanup);
    for (const i of b.instructions) {
        if ('unwind' in i && i.unwind) i.unwind = kept(i.unwind);
        if (i.op === 'case' || i.op === 'case-focus')
            for (const c of i.cases) {
                if (c.setup) c.setup = kept(c.setup);
                if (c.restored) c.restored = kept(c.restored);
            }
        nestedBlocks(i).forEach((nested) => withoutSteps(nested, drops));
    }
}
/** Removes every drop of a place in `bound`. */
const withoutDrops = (b: IRBlock, bound: ReadonlySet<string>): void =>
    withoutSteps(b, (s) => s.kind === 'drop-place' && bound.has(s.slot.place));

/**
 * Match a shared value where it is. A `copy-read` whose only use is the `case` right after it
 * becomes a `borrow-read`, so no reference is added for the match, and none for what it binds:
 * the binding that was read stays as it is until the arm ends. An arm that does more than read
 * either one keeps the copy, and `verify-ir.ts` checks the same rules on the result.
 */
function borrowMatches(
    unit: IRUnit,
    root: IRBlock,
    lenses: ReadonlySet<string>,
    apart: ReadonlySet<Instruction>,
): void {
    const uses = new Map<string, number>();
    countUses(root, uses);
    const shared = new Set(unit.shared);
    const visit = (b: IRBlock): void =>
        b.instructions.forEach((match, n) => {
            const read = b.instructions[n - 1];
            if (match.op === 'case' && read?.op === 'copy-read' && !apart.has(match)) {
                const borrowed = borrow(read, match);
                if (borrowed) b.instructions[n - 1] = borrowed;
            }
            nestedBlocks(match).forEach(visit);
        });
    const borrow = (read: Read, match: Case): Instruction | undefined => {
        const { out, slot, origin } = read;
        if (
            match.value !== out.id ||
            uses.get(out.id) !== 1 ||
            match.out.type.tag !== 'plain' ||
            out.type.tag !== 'plain' ||
            out.type.mode !== 'shared' ||
            scalarCopyType(out.type.value) ||
            slot.permit ||
            lenses.has(slot.place)
        )
            return undefined;
        const bound = new Set<string>();
        if (
            !match.cases.every((arm) =>
                armPatterns(arm.pattern).every((p) => namesParts(p, bound)),
            ) ||
            !match.cases.every(
                (arm) => !edges(arm).length && onlyReads(arm.body, bound, shared, slot.place),
            )
        )
            return undefined;
        match.cases.forEach((arm) => withoutDrops(arm.body, bound));
        return { op: 'borrow-read', origin, out, slot };
    };
    visit(root);
}

type Call = Extract<Instruction, { op: 'call' }>;

/**
 * The places of the parameters of `f` that callers keep. The checker lets nothing write one, so a
 * lens of one, as in `xs[i]`, only reads: its place is one of `IRUnit.shared`.
 */
function lentPlaces(unit: IRUnit, f: IRUnit['functions'][number]): ReadonlySet<string> {
    const bound = new Set<string>();
    for (const n of borrowedParameters(f))
        if (!namesParts(f.parameters[n]!.pattern, bound))
            throw new Error(`A shared parameter of ${unit.id} is taken apart, not named`);
    const shared = new Set(unit.shared);
    const visit = (b: IRBlock): void =>
        b.instructions.forEach((i) => {
            if (i.op === 'acquire' && bound.has(i.slot.place)) shared.add(i.slot.place);
            nestedBlocks(i).forEach(visit);
        });
    visit(f.body);
    if (shared.size) unit.shared = [...shared];
    return bound;
}

/**
 * Lend each call in `root` the arguments it borrows. A `copy-read` of a binding that stays as
 * it is until the call returns becomes a `borrow-read` right before the call. Anything else is
 * a temporary, which the caller now holds in a place around the call, and drops after it.
 *
 * An adapter that the compiler made moves each of its parameters to the one call it makes. It
 * does not own those in `parameters`, so it lends them on.
 */
function borrowCallArguments(
    unit: IRUnit,
    root: IRBlock,
    lenses: ReadonlySet<string>,
    parameters: ReadonlySet<string>,
): void {
    const shared = new Set(unit.shared);
    const made = new Map<ValueId, Instruction>();
    const index = (b: IRBlock): void =>
        b.instructions.forEach((i) => {
            if ('out' in i) made.set(i.out.id, i);
            nestedBlocks(i).forEach(index);
        });
    index(root);
    /** The places that what makes `id` may write, now or when the lens it gives ends. */
    const lent = (id: ValueId, into: Set<string>): Set<string> => {
        const seen = new Set<Instruction>();
        const visit = (i: Instruction | undefined): void => {
            if (!i || seen.has(i)) return;
            seen.add(i);
            if (i.op === 'acquire' && !shared.has(i.slot.place)) into.add(i.slot.place);
            if (i.op === 'aslens') i.holds.forEach((slot) => into.add(slot.place));
            operands(i).forEach((used) => visit(made.get(used)));
            nestedBlocks(i).forEach((b) => b.instructions.forEach(visit));
        };
        visit(made.get(id));
        return into;
    };
    /** Whether `place` may change or end in one of `between`. */
    const changes = (between: Instruction[], place: string): boolean => {
        const writes = (i: Instruction): boolean =>
            operands(i).some((id) => {
                const value = made.get(id);
                return (
                    !!value &&
                    'out' in value &&
                    value.out.type.tag === 'flow' &&
                    lent(id, new Set()).has(place)
                );
            }) || nestedBlocks(i).some((b) => b.instructions.some(writes));
        const block = { origin: '', instructions: between, result: '', cleanup: [] };
        return between.some(writes) || !onlyReads(block, new Set(), shared, place);
    };
    const freed = new Set<ValueId>();
    const visit = (b: IRBlock): void => {
        const instructions: Instruction[] = [];
        for (const i of b.instructions) {
            nestedBlocks(i).forEach(visit);
            if (i.op !== 'call') instructions.push(i);
            else instructions.push(...lend(i, instructions));
        }
        b.instructions = instructions;
    };
    /** `call` with what goes right before it. Takes the reads it replaces out of `before`. */
    const lend = (call: Call, before: Instruction[]): Instruction[] => {
        const type = made.get(call.callee);
        if (!type || !('out' in type) || type.out.type.tag !== 'plain') return [call];
        const fn = type.out.type.value;
        if (fn.tag !== 'fn') return [call];
        const positions = borrowedArguments(fn, call.handed);
        if (!positions.length) return [call];
        const written = new Set<string>();
        fn.args.forEach((a, n) => a.tag === 'flow' && lent(call.args[n]!, written));
        const binds: Instruction[] = [];
        const reads: Instruction[] = [];
        const drops: Cleanup[] = [];
        const args = [...call.args];
        for (const n of positions) {
            const id = args[n]!;
            const source = made.get(id)!;
            if (!('out' in source) || source.out.type.tag !== 'plain') continue;
            const at = before.indexOf(source);
            const held = { ...source.out.type, mode: 'shared' as const };
            const lendable =
                source.op === 'move'
                    ? !source.slot.path.length && parameters.has(source.slot.place)
                    : (source.op === 'copy-read' || source.op === 'scalar-read') &&
                      source.out.type.mode === 'shared';
            if (
                lendable &&
                'slot' in source &&
                at >= 0 &&
                !source.slot.permit &&
                !lenses.has(source.slot.place) &&
                !written.has(source.slot.place) &&
                !changes(before.slice(at + 1), source.slot.place)
            ) {
                before.splice(at, 1);
                freed.add(id);
                reads.push({
                    op: 'borrow-read',
                    origin: source.origin,
                    out: { ...source.out, type: held },
                    slot: source.slot,
                });
                continue;
            }
            const slot = { place: `${call.out.id}/argument${n}`, path: [] };
            binds.push({
                op: 'bind',
                origin: call.origin,
                value: id,
                pattern: { kind: 'bind', slot, type: source.out.type.value },
            });
            args[n] = `${call.out.id}/borrowed${n}`;
            reads.push({
                op: 'borrow-read',
                origin: call.origin,
                out: { id: args[n]!, type: held },
                slot,
            });
            drops.push({ kind: 'drop-place', slot });
        }
        if (!drops.length) return [...reads, { ...call, args }];
        drops.reverse();
        const out = { ...call.out, id: `${call.out.id}/result` };
        const inner: Call = {
            ...call,
            args,
            out,
            ...(call.unwind ? { unwind: [...drops, ...call.unwind] } : {}),
        };
        return [
            {
                op: 'scope',
                origin: call.origin,
                out: call.out,
                body: {
                    origin: call.origin,
                    instructions: [...binds, ...reads, inner],
                    result: out.id,
                    cleanup: drops,
                },
            },
        ];
    };
    visit(root);
    if (freed.size) withoutSteps(root, (s) => s.kind === 'discard' && freed.has(s.value));
}

/**
 * Makes every call lend its shared arguments and every function take them so, but for those that
 * `handParameters` marked before. Nothing else decides it, so direct calls, closures and
 * evidence agree. A specialized program has to go through here, whatever else runs on it, before
 * representations are inferred.
 */
export function borrowSharedParameters(program: TypedProgram): void {
    for (const unit of program.units) {
        const lenses = lensPlaces(unit);
        const parameters = unit.functions.map((f) => lentPlaces(unit, f));
        borrowCallArguments(unit, unit.entry, lenses, new Set());
        unit.functions.forEach(({ body }, n) => {
            const bound = parameters[n]!;
            borrowCallArguments(unit, body, lenses, bound);
            if (!onlyReads(body, bound, new Set(unit.shared)))
                throw new Error(`A shared parameter of ${unit.id} is written or moved`);
            withoutDrops(body, bound);
        });
    }
    program.borrowsShared = true;
}

/**
 * Runs on the specialized program: the targets that need it, C and Wasm, are lowered from there,
 * and which types are scalars is known. TypeScript already reads a shared value without copying.
 * The matches in `apart` take their value apart instead: see `handParameters`.
 */
export function borrowProgramMatches(program: TypedProgram, apart: ReadonlySet<Instruction>): void {
    for (const unit of program.units) {
        const lenses = lensPlaces(unit);
        borrowMatches(unit, unit.entry, lenses, apart);
        unit.functions.forEach((f) => borrowMatches(unit, f.body, lenses, apart));
    }
}
