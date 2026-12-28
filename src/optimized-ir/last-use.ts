import { borrowedParameters, copiesFreely } from '../typed-ir/place-semantics.ts';
import {
    nestedBlocks,
    subpatterns,
    type Instruction,
    type IRBlock,
    type IRFunction,
    type IRPattern,
    type IRUnit,
    type SlotRef,
    type TypedProgram,
    type UnwindStep,
    type ValueId,
} from '../typed-ir/typed-ir.ts';
import { lensPlaces } from './borrow.ts';
import { operands } from './native.ts';
import { instructionSlots } from './permissions.ts';

const boundPlaces = (p: IRPattern): string[] =>
    p.kind === 'bind'
        ? [p.slot.place]
        : p.kind === 'others'
          ? boundPlaces(p.inner)
          : p.kind === 'record'
            ? subpatterns(p).flatMap(boundPlaces)
            : p.kind === 'drop' || p.kind === 'literal'
              ? []
              : p.items.flatMap(boundPlaces);

const isRead = (i: Instruction) =>
    i.op === 'copy-read' || i.op === 'scalar-read' || i.op === 'borrow-read';

const stepSlots = (steps: readonly UnwindStep[] = []): (SlotRef & { drop: boolean })[] =>
    steps.flatMap((s) => ('slot' in s ? [{ ...s.slot, drop: s.kind === 'drop-place' }] : []));

/** The parameters of `f` that it has to drop itself. */
const ownedParameters = (f: IRFunction): string[] => {
    const borrowed = new Set(borrowedParameters(f));
    return f.parameters.flatMap((p, n) =>
        p.lensPlace || borrowed.has(n) ? [] : boundPlaces(p.pattern),
    );
};

/**
 * The places bound in `root` that it owns, and does nothing to but read and, whole, drop. Any
 * that a lens is or may be of is left out, as is all that a block mentions whose cleanup waits
 * for a lens to end: what comes last in the text need not be the last use there.
 */
export function readPlaces(unit: IRUnit, root: IRBlock, f?: IRFunction): ReadonlySet<string> {
    const owned = new Set(f && ownedParameters(f));
    const others = new Set([...lensPlaces(unit), ...(unit.shared ?? [])]);
    for (const loan of unit.loans)
        [loan, ...(loan.owners ?? [])].forEach((slot) => others.add(slot.place));
    const borrowed = new Set<ValueId>();
    const steps = (list: readonly UnwindStep[] | undefined, waits: boolean) => {
        for (const s of stepSlots(list))
            if (waits || !s.drop || s.path.length || s.permit) others.add(s.place);
    };
    const bind = (p: IRPattern, into: Set<string>) =>
        boundPlaces(p).forEach((place) => into.add(place));
    /** `waits`: the block, or one around it, may be cleaned up after what follows it. */
    const visit = (b: IRBlock, waits: boolean): void => {
        steps(b.cleanup, waits);
        for (const i of b.instructions) {
            if (i.op === 'bind') bind(i.pattern, waits ? others : owned);
            if (i.op === 'borrow-read') borrowed.add(i.out.id);
            if (i.op === 'give' && 'place' in i.from) others.add(i.from.place);
            for (const slot of instructionSlots(i))
                if (waits || slot.permit || !isRead(i)) others.add(slot.place);
            if ('unwind' in i) steps(i.unwind, waits);
            const inner = waits || i.op === 'aslens' || ('out' in i && i.out.type.tag === 'flow');
            if (i.op === 'case')
                for (const { pattern } of i.cases)
                    bind(pattern, inner || borrowed.has(i.value) ? others : owned);
            if (i.op === 'case' || i.op === 'case-focus')
                for (const { setup, restored } of i.cases) {
                    steps(setup, true);
                    steps(restored, true);
                }
            nestedBlocks(i).forEach((nested) => visit(nested, inner));
        }
    };
    visit(root, false);
    others.forEach((place) => owned.delete(place));
    return owned;
}

/**
 * The reads in `root` that take a reference to one of `places` that nothing reads afterwards.
 * No place is moved while a value or binding borrowed from it lives, nor in a `try` that it is
 * outside of: whether it still held its value would depend on what threw.
 */
function lastReads(root: IRBlock, places: ReadonlySet<string>): ReadonlySet<Instruction> {
    const last = new Set<Instruction>();
    const lent = new Map<ValueId, string>();
    /** The places that `b` binds, at any depth. */
    const boundIn = (b: IRBlock): string[] =>
        b.instructions.flatMap((i) => [
            ...(i.op === 'bind' ? boundPlaces(i.pattern) : []),
            ...(i.op === 'case' ? i.cases.flatMap((c) => boundPlaces(c.pattern)) : []),
            ...nestedBlocks(i).flatMap(boundIn),
        ]);
    const index = (b: IRBlock): void =>
        b.instructions.forEach((i) => {
            if (i.op === 'borrow-read') lent.set(i.out.id, i.slot.place);
            nestedBlocks(i).forEach(index);
        });
    index(root);
    /** The places that `b` reads. None of those in `after` can be moved in it. */
    const visit = (b: IRBlock, after: ReadonlySet<string>): ReadonlySet<string> => {
        const read = new Set<string>();
        for (const i of b.instructions.toReversed()) {
            for (const id of operands(i)) if (lent.has(id)) read.add(lent.get(id)!);
            const isLast = (place: string) =>
                places.has(place) && !after.has(place) && !read.has(place);
            if (
                (i.op === 'copy-read' || i.op === 'scalar-read') &&
                isLast(i.slot.place) &&
                !i.slot.path.length &&
                i.out.type.tag === 'plain' &&
                // An owned copy may be written, and what the place holds may have other holders.
                i.out.type.mode === 'shared' &&
                !copiesFreely(i.out.type.value)
            )
                last.add(i);
            const nested = nestedBlocks(i);
            const kept = nested.length ? new Set([...after, ...read]) : after;
            for (const inner of nested) {
                let fixed = kept;
                // A loop may read a place from outside on its next pass.
                if (i.op === 'try' || i.op === 'loop') {
                    const own = new Set(boundIn(inner));
                    fixed = new Set([...places].filter((place) => !own.has(place)));
                }
                visit(inner, fixed).forEach((place) => read.add(place));
            }
            instructionSlots(i).forEach((slot) => read.add(slot.place));
        }
        return read;
    };
    visit(root, new Set());
    return last;
}

/**
 * Turns the reads in `last` into moves, and leaves each place to be dropped only where it still
 * holds its value: a throw before the move drops it, a later one does not, and where only some
 * arms of a `case` move it, the others end by dropping it.
 */
function moveReads(root: IRBlock, last: ReadonlySet<Instruction>, parameters: string[]): void {
    /** `scope` has the places in view, oldest first. Answers which of them `b` leaves empty. */
    const visit = (b: IRBlock, scope: readonly string[], before: ReadonlySet<string>) => {
        const places = [...scope];
        const empty = new Set(before);
        const full = <T extends UnwindStep>(steps: T[]): T[] =>
            steps.filter((s) => s.kind !== 'drop-place' || !empty.has(s.slot.place));
        b.instructions = b.instructions.map((i) => {
            if (last.has(i) && 'slot' in i) {
                empty.add(i.slot.place);
                return { op: 'move', origin: i.origin, out: i.out, slot: i.slot };
            }
            if (i.op === 'bind') places.push(...boundPlaces(i.pattern));
            if ('unwind' in i && i.unwind) i.unwind = full(i.unwind);
            if (i.op === 'loop') {
                visit(i.body, places, empty);
                return i;
            }
            if (i.op !== 'case' && i.op !== 'case-focus') {
                for (const nested of nestedBlocks(i))
                    visit(nested, places, empty).forEach((place) => empty.add(place));
                return i;
            }
            const arms = i.cases.map(({ pattern, body }) => ({
                body,
                left: new Set(
                    visit(
                        body,
                        i.op === 'case' ? [...places, ...boundPlaces(pattern)] : places,
                        empty,
                    ),
                ),
            }));
            const reaching = arms.filter(({ body }) => !body.diverges);
            const moved = places.filter((p) => reaching.some(({ left }) => left.has(p))).reverse();
            for (const { body, left } of reaching)
                for (const place of moved)
                    if (!left.has(place))
                        body.cleanup.push({ kind: 'drop-place', slot: { place, path: [] } });
            moved.forEach((place) => empty.add(place));
            return i;
        });
        b.cleanup = full(b.cleanup);
        return scope.filter((place) => empty.has(place));
    };
    visit(root, parameters, new Set());
}

/**
 * Where a binding is read for the last time, take its value instead of adding a reference to it
 * and dropping the binding later. This comes after borrowing: a value that is only matched or
 * passed on costs nothing where it is, and moving it there would make it a temporary to drop.
 */
export function moveLastUses(program: TypedProgram): void {
    for (const unit of program.units) {
        const move = (root: IRBlock, f?: IRFunction): void => {
            const last = lastReads(root, readPlaces(unit, root, f));
            if (last.size) moveReads(root, last, f ? ownedParameters(f) : []);
        };
        move(unit.entry);
        // The cleanup of a function that gives a lens runs when that lens ends.
        for (const f of unit.functions) if (f.type.result.tag === 'plain') move(f.body, f);
    }
}
