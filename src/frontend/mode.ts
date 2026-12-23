export type Policy = {
    readonly mode: 'pure' | 'dual';
    /** Whether `type linear` and the linearity checks are available. */
    readonly linearTypes: boolean;
    /** Whether bindings are plain (shared, immutable) unless declared `mut`. */
    readonly plainBindings: boolean;
};

export const pureMode: Policy = { mode: 'pure', linearTypes: false, plainBindings: false };
export const dualMode: Policy = { mode: 'dual', linearTypes: true, plainBindings: true };

/** Whole-file integer representation on the first nonblank line. */
export function declaredInts(
    source: string,
): 'default' | 'exact' | undefined | { invalid: string } {
    for (const line of source.split('\n')) {
        if (!line.trim()) continue;
        const match = /^\s*\/\/\s*laminar:\s*ints\s+(\S+)\s*$/.exec(line);
        if (match)
            return match[1] === 'default' || match[1] === 'exact'
                ? match[1]
                : { invalid: match[1]! };
        return undefined;
    }
    return undefined;
}
