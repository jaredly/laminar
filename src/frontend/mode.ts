/**
 * Laminar has two languages that are never mixed in one program (docs/plans/mut-and-linear-plan.md):
 *
 * - `pure`: the paper's language. Every binding is consume-once and `dup` is explicit.
 * - `dual`: adds `mut`, `linear`, scalar copying and shared immutable values.
 *
 * The checker consults a {@link Policy} at the points where the languages differ. `pure` answers
 * every question with the paper's behavior.
 */
export type Mode = 'pure' | 'dual';
export const modes: readonly Mode[] = ['pure', 'dual'];

export type Policy = {
    readonly mode: Mode;
    /** Whether `type linear` and the linearity checks are available. */
    readonly linearTypes: boolean;
    /** Whether bindings are plain (shared, immutable) unless declared `mut`. */
    readonly plainBindings: boolean;
};

export const pureMode: Policy = { mode: 'pure', linearTypes: false, plainBindings: false };
export const dualMode: Policy = { mode: 'dual', linearTypes: true, plainBindings: true };

export const policyFor = (mode: Mode): Policy => (mode === 'pure' ? pureMode : dualMode);

/** `// laminar: dual` on the first line that is not blank selects the file's mode. */
const pragma = /^\s*\/\/\s*laminar:\s*(\S*)\s*$/;

/** The mode a source file declares, `undefined` when it declares none, or the bad value. */
export function declaredMode(source: string): Mode | undefined | { invalid: string } {
    for (const line of source.split('\n')) {
        if (!line.trim()) continue;
        if (/^\s*\/\/\s*laminar:\s*ints\s+/.test(line)) continue;
        const match = pragma.exec(line);
        if (!match) return undefined;
        const value = match[1]!;
        return (modes as readonly string[]).includes(value) ? (value as Mode) : { invalid: value };
    }
    return undefined;
}

/** Whole-file integer representation; may follow the language-mode pragma. */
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
        if (/^\s*\/\/\s*laminar:/.test(line)) continue;
        return undefined;
    }
    return undefined;
}
