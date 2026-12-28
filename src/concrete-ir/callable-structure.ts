/**
 * What the functions in values are, for the versions of a program that share values, and for a host
 * that is compiled against one.
 *
 * The record of a function has one entry for each way that the program calls functions of its type.
 * They are numbered, and a nominal type is identified by its declaration alone. So neither the
 * fields of the record nor the id of a type that holds one says how each entry is called.
 */
import { child, key } from '../keys.ts';
import { stableHash } from '../stable-hash.ts';
import type { ConcreteProgram } from './concrete-ir.ts';

/**
 * Gives a key for all of the function records that values of `ids`, layouts or ABIs, reach: also
 * through boxes, and through what a call of a function takes and gives. It is empty if there are
 * none. Two programs with the same ids, and the same key, mean the same by such a value.
 */
export function callableStructure({
    abis,
    layouts,
}: Pick<ConcreteProgram, 'abis' | 'layouts'>): (ids: readonly string[]) => string {
    const reached = new Map<string, readonly string[]>();
    for (const { id, fields } of layouts)
        reached.set(
            id,
            fields.flatMap((f) => (f.kind === 'code' ? [f.abi] : f.layout ? [f.layout] : [])),
        );
    for (const { id, arguments: given, result, error } of abis)
        reached.set(id, [...given, result, ...(error ? [error] : [])]);
    // Only what reaches a function has to be looked through.
    const holders = new Map<string, string[]>();
    for (const [id, held] of reached)
        for (const h of held) holders.set(h, [...(holders.get(h) ?? []), id]);
    const holding = new Set<string>();
    const pending = layouts.filter((l) => l.origin.kind === 'callable').map((l) => l.id);
    while (pending.length) {
        const id = pending.pop()!;
        if (holding.has(id)) continue;
        holding.add(id);
        pending.push(...(holders.get(id) ?? []));
    }
    return (ids) => {
        const seen = new Set<string>();
        const visit = (id: string): void => {
            if (seen.has(id) || !holding.has(id)) return;
            seen.add(id);
            reached.get(id)!.forEach(visit);
        };
        ids.forEach(visit);
        if (!seen.size) return '';
        const parts = [...seen].sort().map((id) => child(key('holds', id, ...reached.get(id)!)));
        return stableHash(key('callable-structure', ...parts));
    };
}
