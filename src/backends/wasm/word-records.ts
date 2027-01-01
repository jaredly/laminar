/**
 * The records whose fields must all be word references. Wasm stores a scalar field inline, which
 * only works where every reader and writer knows the record's layout. Two kinds of lens do not:
 *
 * - A tuple or constructor lens reads and writes its whole value as one word per part
 *   (`lens_get` and `lens_set`), whatever the part is.
 * - A lens that changes the type it holds writes a value of the new type through code that was
 *   compiled for the old one.
 */
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { sumParts, type LayoutLookup } from '@/src/backend/lens-storage.ts';

export function wordRecordLayouts(program: ConcreteProgram, lookup: LayoutLookup): Set<string> {
    const records = new Set<string>();
    const seen = new Set<string>();
    /** Marks the records of `id`, and with `deep`, all those that it holds. */
    const mark = (id: string, deep: boolean): void => {
        const l = lookup(id);
        if (l.kind === 'record') records.add(id);
        const key = `${deep}:${id}`;
        if (seen.has(key)) return;
        seen.add(key);
        // A union's payload records are part of the value itself.
        if (l.kind !== 'union' && !deep) return;
        for (const field of l.fields)
            if ('layout' in field && field.layout) mark(field.layout, deep);
    };
    /**
     * The layouts that a lens can give (`read`) or take (`replacement`). A tuple lens gives a
     * record of its parts: one that the program has, or else the `read:` one that `endpoint` in
     * `patterns.ts` makes.
     */
    const ends = (id: string, which: 'read' | 'replacement'): string[] => {
        const l = lookup(id);
        const scattered = sumParts(lookup, id);
        if (scattered) return [scattered.union];
        const own =
            l.fields.find((f) => f.name === which) ?? l.fields.find((f) => f.name === 'read');
        if (own?.kind === 'pointer' && own.layout) return [own.layout];
        const parts = l.fields.flatMap((f) =>
            f.name.startsWith('item') && 'layout' in f && f.layout ? [ends(f.layout, which)] : [],
        );
        const matching = program.layouts.filter(
            (record) =>
                record.kind === 'record' &&
                record.fields.length === parts.length &&
                record.fields.every((f, n) => f.kind === 'value' && parts[n]!.includes(f.layout)),
        );
        const restore = l.fields.find((f) => f.name === 'restore');
        const replacement =
            which === 'replacement' && restore?.kind === 'code'
                ? program.abis.find((abi) => abi.id === restore.abi)?.arguments[0]
                : undefined;
        return [
            ...matching.map((record) => record.id),
            `read:${id}`,
            ...(replacement ? [replacement] : []),
        ];
    };
    for (const lens of program.layouts) {
        if (lens.origin.kind !== 'lens') continue;
        const composite = !lens.fields.some((field) => field.name === 'read');
        const read = ends(lens.id, 'read');
        const replacement = ends(lens.id, 'replacement');
        const changes = String(read) !== String(replacement);
        if (!changes && !composite) continue;
        for (const id of [...read, ...replacement]) {
            // Not made yet, so nothing is inside it but what the parts already give.
            if (id.startsWith('read:')) records.add(id);
            else mark(id, changes);
        }
    }
    return records;
}
