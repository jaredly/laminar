/** Adjacent single-use forwarding shared by target trees. The adapter defines
 * legal destinations and sequencing: this algorithm never parses target text,
 * folds arithmetic, duplicates an initializer or crosses a statement. */
export function fuseAdjacent<S, E>(
    body: readonly S[],
    adapter: {
        definition(s: S): { id: string; value: E } | undefined;
        reads(s: S): readonly string[] | undefined;
        substitute(s: S, id: string, value: E): S | undefined;
    },
): S[] {
    const result = [...body];
    for (let index = result.length - 2; index >= 0; index--) {
        const definition = adapter.definition(result[index]!);
        if (!definition) continue;
        let count = 0;
        let known = true;
        for (const statement of result.slice(index + 1)) {
            const reads = adapter.reads(statement);
            if (!reads) {
                known = false;
                break;
            }
            count += reads.filter((id) => id === definition.id).length;
        }
        if (!known || count !== 1) continue;
        const next = adapter.substitute(result[index + 1]!, definition.id, definition.value);
        if (next === undefined) continue;
        result[index + 1] = next;
        result.splice(index, 1);
    }
    return result;
}
