import { scalarCopyType } from '../typed-ir/place-semantics.ts';
import {
    nestedBlocks,
    type Cleanup,
    type Instruction,
    type IRBlock,
    type IRPattern,
    type IRUnit,
    type TypedProgram,
    type UnwindStep,
} from '../typed-ir/typed-ir.ts';
import { countUses } from './native.ts';

type Case = Extract<Instruction, { op: 'case' }>;
type Read = Extract<Instruction, { op: 'copy-read' | 'scalar-read' }>;

/** Adds the places that `p` binds, or answers false if it makes a value rather than names a part. */
function boundPlaces(p: IRPattern, into: Set<string>): boolean {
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
            return p.items.every((item) => boundPlaces(item, into));
        case 'record':
            return !p.rest && p.fields.every((f) => boundPlaces(f.pattern, into));
        case 'others':
            return false;
    }
}

/** Places that hold a lens or stand for what one is of. Only bindings of a value are borrowed. */
function lensPlaces(unit: IRUnit): Set<string> {
    const found = new Set<string>();
    for (const loan of unit.loans) if (loan.owners) found.add(loan.place);
    for (const f of unit.functions) {
        f.parameters.forEach((p) => p.lensPlace && found.add(p.lensPlace));
        f.captures.forEach((c) => c.lens && found.add(c.place));
    }
    return found;
}

/**
 * Whether `arm` only reads what the match binds, `bound`, and what it matches, `subject`: it
 * never moves, writes or drops either, or lends one where it might be written. Dropping a
 * binding whole is allowed, since a borrowed match has no such drop.
 */
function onlyReads(
    arm: Case['cases'][number],
    bound: ReadonlySet<string>,
    subject: string,
    shared: ReadonlySet<string>,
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
    return edges(arm).every((s) => step(s, false)) && block(arm.body);
}
const edges = (arm: { setup?: Cleanup[]; restored?: Cleanup[] }): Cleanup[] => [
    ...(arm.setup ?? []),
    ...(arm.restored ?? []),
];

/** Removes every drop of a place in `bound`. */
function withoutDrops(b: IRBlock, bound: ReadonlySet<string>): void {
    const kept = <T extends UnwindStep>(steps: T[]): T[] =>
        steps.filter((s) => s.kind !== 'drop-place' || !bound.has(s.slot.place));
    b.cleanup = kept(b.cleanup);
    for (const i of b.instructions) {
        if ('unwind' in i && i.unwind) i.unwind = kept(i.unwind);
        nestedBlocks(i).forEach((nested) => withoutDrops(nested, bound));
    }
}

/**
 * Match a shared value where it is. A `copy-read` whose only use is the `case` right after it
 * becomes a `borrow-read`, so no reference is added for the match, and none for what it binds:
 * the binding that was read stays as it is until the arm ends. An arm that does more than read
 * either one keeps the copy, and `verify-ir.ts` checks the same rules on the result.
 */
function borrowMatches(unit: IRUnit, root: IRBlock, lenses: ReadonlySet<string>): void {
    const uses = new Map<string, number>();
    countUses(root, uses);
    const shared = new Set(unit.shared);
    const visit = (b: IRBlock): void =>
        b.instructions.forEach((match, n) => {
            const read = b.instructions[n - 1];
            if (match.op === 'case' && read?.op === 'copy-read') {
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
            !match.cases.every((arm) => boundPlaces(arm.pattern, bound)) ||
            !match.cases.every((arm) => onlyReads(arm, bound, slot.place, shared))
        )
            return undefined;
        match.cases.forEach((arm) => withoutDrops(arm.body, bound));
        return { op: 'borrow-read', origin, out, slot };
    };
    visit(root);
}

/**
 * Runs on the specialized program: the targets that need it, C and Wasm, are lowered from there,
 * and which types are scalars is known. TypeScript already reads a shared value without copying.
 */
export function borrowProgramMatches(program: TypedProgram): void {
    for (const unit of program.units) {
        const lenses = lensPlaces(unit);
        borrowMatches(unit, unit.entry, lenses);
        unit.functions.forEach((f) => borrowMatches(unit, f.body, lenses));
    }
}
