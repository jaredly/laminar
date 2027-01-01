import {
    nestedBlocks,
    type IRBlock,
    type IRFunction,
    type IRUnit,
    type Instruction,
    type ValueId,
} from './typed-ir.ts';
import { vectorImports } from '../frontend/normalize-vectors.ts';
import { nativeDefinition } from '../definition-names.ts';

/**
 * What of a function's storage is only read: the places a read-only lens focuses, and the lens
 * values made of them. A read-only lens leaves what it focuses as it was, and that may be a
 * shared value, which others can see. So whoever ends one must put nothing back through it, not
 * even what it read. Its producer's own restoration still runs, with what the lens holds.
 *
 * That is so of a lens parameter written `~A` whichever storage its caller has, so one compiled
 * body serves a lens of `mut` storage and one of a shared value, passed the same way.
 */
export type ReadOnlyLenses = {
    readonly places: ReadonlySet<string>;
    readonly lenses: ReadonlySet<ValueId>;
};

/**
 * `v[i]`, whose signature takes a writable lens but whose result is as read-only as what it
 * indexes. It is the one callee a read-only lens may be passed to in writable position.
 */
export const INDEX_DEFINITION = nativeDefinition(vectorImports.index);

/** `body` is the body of `fn`, or the entry of `unit` where there is no function. */
export function readOnlyLenses(
    unit: Pick<IRUnit, 'shared' | 'loans'>,
    body: IRBlock,
    fn?: Pick<IRFunction, 'type' | 'parameters'>,
): ReadOnlyLenses {
    const places = new Set<string>(unit.shared);
    const lenses = new Set<ValueId>();
    fn?.parameters.forEach((p, i) => {
        const type = fn.type.args[i];
        if (p.lensPlace && type?.tag === 'flow' && type.lensMode === 'read')
            places.add(p.lensPlace);
    });
    /** The callees seen so far: which are `v[i]`, and which give a read-only lens. */
    const indexing = new Set<ValueId>(),
        reading = new Set<ValueId>();
    const visit = (block: IRBlock): void => block.instructions.forEach(step);
    const step = (i: Instruction): void => {
        if (i.op === 'case-focus' && lenses.has(i.value))
            i.cases.forEach((c) => places.add(c.place));
        if (i.op === 'loop' && i.each?.kind === 'list' && lenses.has(i.each.list))
            lenses.add(i.each.element.id);
        if (i.op === 'loop' && i.each?.kind === 'table') {
            const { table, key, value, take } = i.each;
            // A key is never written, whatever the table lets a lens do with its value.
            if (!take && key) lenses.add(key.id);
            if (!take && value && lenses.has(table)) lenses.add(value.id);
        }
        nestedBlocks(i).forEach(visit);
        if (i.op === 'bind') return;
        if (i.op === 'borrow') {
            // A direct loan is of a place that is known already; a computed one has its own.
            const loan = lenses.has(i.lens) && unit.loans.find((l) => l.id === i.loan);
            if (loan && loan.owners) places.add(loan.place);
            return;
        }
        if (readOnly(i)) lenses.add(i.out.id);
    };
    const readOnly = (i: Exclude<Instruction, { op: 'bind' | 'borrow' }>): boolean => {
        if (i.out.type.tag === 'plain') {
            if (i.op === 'global' && i.instance.definition === INDEX_DEFINITION)
                indexing.add(i.out.id);
            const type = i.out.type.value;
            if (type.tag === 'fn' && type.result.tag === 'flow' && type.result.lensMode === 'read')
                reading.add(i.out.id);
            return false;
        }
        switch (i.op) {
            case 'acquire':
                return places.has(i.slot.place);
            case 'lens-tuple':
            case 'lens-variant':
            case 'lens-construct':
                return i.items.some((id) => lenses.has(id));
            case 'call':
                return (
                    reading.has(i.callee) ||
                    (indexing.has(i.callee) && i.args.some((id) => lenses.has(id)))
                );
            case 'native':
                return (
                    i.instance.definition === INDEX_DEFINITION &&
                    i.args.some((id) => lenses.has(id))
                );
            case 'scope':
            case 'case':
            case 'case-focus':
            case 'inject':
            case 'try':
                return nestedBlocks(i).some((b) => lenses.has(b.result));
            default:
                return false;
        }
    };
    visit(body);
    return { places, lenses };
}
