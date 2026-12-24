// The parts of the TypeScript runtime that a minimal build may leave out.
import { BackendDiagnostic } from '@/src/backend/target.ts';

/**
 * Each group is the `//#region <group>` parts of `runtime.ts` and `numeric.ts`. Everything outside a
 * region is in every build, so it may not refer to anything inside one. `provides` lists the names generated code uses of the group: runtime
 * members, exports and `createRuntime` options. Lowering records a name where it prints it
 * (`TsModule.uses`). `needs` lists the groups this one refers to.
 */
const groups = {
    /** Generator calls, the scheduler, channels, and input that suspends. */
    tasks: { provides: ['suspending', 'Channel'], needs: [] },
    files: { provides: ['readBytes', 'writeBytes'], needs: [] },
    /** Checks for ownership mistakes, and the count of disposed closures. */
    debug: { provides: ['debug'], needs: [] },
    /** BigInt arithmetic: the dictionaries of exact `Int` and the word types, and bit operations. */
    words: { provides: ['numExact', 'numU8', 'numU32', 'numU64', 'wordBits'], needs: [] },
} as const satisfies Record<
    string,
    { readonly provides: readonly string[]; readonly needs: readonly string[] }
>;
export type RuntimeGroup = keyof typeof groups;

export const runtimeGroups = Object.keys(groups) as readonly RuntimeGroup[];

/**
 * The groups that provide `names`, and every group those need, in the order of the table. A name that
 * no group provides selects them all: something was recorded that this table does not know.
 */
export function selectRuntimeGroups(names: Iterable<string>): readonly RuntimeGroup[] {
    const selected = new Set<RuntimeGroup>();
    const select = (group: RuntimeGroup): void => {
        if (selected.has(group)) return;
        selected.add(group);
        groups[group].needs.forEach(select);
    };
    for (const name of names) {
        const provider = runtimeGroups.find((group) =>
            (groups[group].provides as readonly string[]).includes(name),
        );
        if (!provider) return runtimeGroups;
        select(provider);
    }
    return runtimeGroups.filter((group) => selected.has(group));
}

/** The runtime text without the regions of the groups that are not `kept`, or without any marker. */
export function withRuntimeGroups(
    source: string,
    kept: readonly RuntimeGroup[] = runtimeGroups,
): string {
    const malformed = (line: string): never => {
        throw new BackendDiagnostic('ts-build', `Malformed TS runtime region: ${line.trim()}`);
    };
    const lines: string[] = [];
    let region: string | undefined;
    for (const line of source.split('\n')) {
        const marker = /^\s*\/\/#(region|endregion)\b\s*(.*)$/.exec(line);
        if (!marker) {
            if (region === undefined || (kept as readonly string[]).includes(region))
                lines.push(line);
        } else if (marker[1] === 'endregion') {
            if (region === undefined) malformed(line);
            region = undefined;
        } else {
            if (region !== undefined || !Object.hasOwn(groups, marker[2]!)) malformed(line);
            region = marker[2]!;
        }
    }
    if (region !== undefined) malformed(`${region} is never closed`);
    return lines.join('\n');
}
