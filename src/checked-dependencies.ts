import type { ModuleGraphOptions } from './modules.ts';
import type { analyzeUnit } from './frontend.ts';
import type { AnalysisDefinition } from './frontend/elaborated.ts';
import type { ModuleInterface } from './module-check.ts';

/** What `analyzeProgram` records for a unit's bindings. */
export type UnitBindings = {
    values: ReadonlyMap<string, string>;
    types: ReadonlyMap<string, string>;
    constants: ReadonlySet<string>;
};

/**
 * Everything `analyzeProgram` produces for one dependency unit. A supplied `ModuleInterface` alone
 * is not enough to lower a program: lowering also reads the unit's elaborated bodies, its analysis
 * (nominal types, hosted declarations, imports) and its bindings. These are kept as they were
 * produced, so a hit reproduces the uncached result exactly.
 *
 * The retained values are shared by every check that hits the entry and are not frozen. Nothing
 * downstream mutates them; `test/checked-dependencies.test.ts` guards that.
 */
export type CheckedDependency = {
    readonly text: string;
    readonly fingerprint: string;
    readonly interface: ModuleInterface;
    readonly bindings: UnitBindings;
    readonly analysis: ReturnType<typeof analyzeUnit>;
    readonly elaborations: readonly AnalysisDefinition[];
};

/**
 * Checked dependency units kept across `analyzeProgram` calls, for a long-lived host such as the
 * playground's checker worker. It is an explicit object passed as `checkedDependencies`, never a
 * global. Only dependencies that checked without any diagnostic are stored, and the root never is.
 *
 * Reuse is by unit source id, exact text, an options fingerprint, and transitively: a unit is reused
 * only when every module it imports was reused too, so editing a module invalidates its dependents.
 *
 * One caveat: the text of a trap diagnostic inside a dependency's elaboration renders display names
 * using the units checked before it in the graph order, which depends on the root's imports. A
 * different root can change that rendering only, never behavior. This is accepted.
 */
export class CheckedDependencyCache {
    readonly #entries = new Map<string, CheckedDependency>();

    get size(): number {
        return this.#entries.size;
    }

    /** The entry for a unit, only if it was stored for exactly this text and fingerprint. */
    lookup(sourceId: string, text: string, fingerprint: string): CheckedDependency | undefined {
        const entry = this.#entries.get(sourceId);
        return entry && entry.text === text && entry.fingerprint === fingerprint
            ? entry
            : undefined;
    }

    store(sourceId: string, entry: CheckedDependency): void {
        this.#entries.set(sourceId, entry);
    }

    clear(): void {
        this.#entries.clear();
    }
}

const stable = (_key: string, value: unknown): unknown =>
    value instanceof Map ? { map: [...value] } : value instanceof Set ? { set: [...value] } : value;

const memo = new WeakMap<object, string>();
const remembered = (value: object, render: () => string): string => {
    let text = memo.get(value);
    if (text === undefined) memo.set(value, (text = render()));
    return text;
};

/**
 * Every option that can change a dependency's checked output, other than its own id and text.
 * Without these a cache hit can be wrong: `preparePlatformProject` checks twice, first with
 * provisional and then with validated service bindings, and those change the platform modules'
 * elaborations (found with `demo-net`, a platform with `runtime.slots`). Imports are covered by the
 * transitive reuse rule, not by this fingerprint.
 *
 * Service bindings and the platform selection are immutable once built, so each object is rendered
 * once and remembered.
 */
export function dependencyFingerprint(
    options: ModuleGraphOptions,
    graph: { policy: unknown; ints: unknown },
): string {
    const { serviceBindings, platformSelection, effectAliases } = options;
    return JSON.stringify(
        [
            options.typeErrors ?? null,
            options.platformSelected ?? null,
            options.published ?? null,
            graph.policy,
            graph.ints,
            serviceBindings
                ? remembered(serviceBindings, () => stringify([...serviceBindings]))
                : null,
            platformSelection
                ? remembered(platformSelection, () =>
                      stringify([
                          platformSelection.ownerId,
                          platformSelection.authority,
                          [...platformSelection.bindings],
                          platformSelection.effectAliases
                              ? [...platformSelection.effectAliases]
                              : null,
                      ]),
                  )
                : null,
            effectAliases ? [...effectAliases] : null,
        ],
        stable,
    );
}

const stringify = (value: unknown): string => JSON.stringify(value, stable);
