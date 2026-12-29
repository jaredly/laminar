/** Whether Lean will see that a definition ends (docs/linear-ir.md#lean). */

/** What is known of a value: the parameter it is, or that it was matched out of. */
export type Part = { param: number; smaller: boolean };
/** A Lean definition that is being emitted: a function, or the helper of a loop. */
export type Unit = { params: number };
/** A call between definitions that call each other. An argument that is no part is left out. */
export type Call = { from: Unit; to: Unit; args: (Part | undefined)[] };

/**
 * Whether each definition has a parameter such that every call gives the one it calls something
 * matched out of its own. Lean accepts that with no more said, for a group as for one definition.
 */
export function isStructural(calls: readonly Call[]): boolean {
    const units = [...new Set(calls.flatMap(({ from, to }) => [from, to]))];
    const smaller = (call: Call, chosen: ReadonlyMap<Unit, number>): boolean => {
        const own = chosen.get(call.from);
        const given = chosen.get(call.to);
        // Not both are chosen yet.
        if (own === undefined || given === undefined) return true;
        const part = call.args[given];
        return !!part?.smaller && part.param === own;
    };
    const choose = (index: number, chosen: ReadonlyMap<Unit, number>): boolean => {
        const unit = units[index];
        if (!unit) return true;
        return Array.from({ length: unit.params }, (_, param) => param).some((param) => {
            const next = new Map(chosen).set(unit, param);
            return calls.every((call) => smaller(call, next)) && choose(index + 1, next);
        });
    };
    return choose(0, new Map());
}
