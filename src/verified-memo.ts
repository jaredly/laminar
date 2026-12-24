/**
 * Full verifications that have run, by verifier. A call answered from a `VerifiedMemo` is not counted.
 * Tests read this to check that an IR was verified once, not to time anything.
 */
export const verifierRuns = {
    typed: 0,
    optimized: 0,
    representations: 0,
    concrete: 0,
};

/** Objects whose contents are mutable even when the object itself is frozen. */
function hasMutableState(value: object): boolean {
    return (
        value instanceof Map ||
        value instanceof Set ||
        value instanceof WeakMap ||
        value instanceof WeakSet ||
        value instanceof Date ||
        value instanceof RegExp ||
        value instanceof ArrayBuffer ||
        value instanceof Promise ||
        ArrayBuffer.isView(value)
    );
}

/**
 * Whether `value` and everything reachable from it is frozen. Every object is checked, including
 * those under a frozen parent, since `Object.isFrozen` looks at one object's own properties only.
 * Accessors count as mutable, because a getter can return state that changes.
 */
export function deeplyFrozen(value: unknown): boolean {
    if (value === null || typeof value !== 'object') return true;
    const seen = new Set<object>();
    const pending: object[] = [value];
    while (pending.length) {
        const current = pending.pop()!;
        if (seen.has(current)) continue;
        seen.add(current);
        if (!Object.isFrozen(current) || hasMutableState(current)) return false;
        for (const key of Reflect.ownKeys(current)) {
            const descriptor = Reflect.getOwnPropertyDescriptor(current, key);
            if (!descriptor || !('value' in descriptor)) return false;
            const child = descriptor.value;
            if (child !== null && typeof child === 'object') pending.push(child);
        }
    }
    return true;
}

/**
 * Remembers the programs a verifier accepted. A program is remembered only once it verified, and
 * only if it is deeply frozen, so a remembered program cannot change and needs no second check.
 * A copy of a remembered program is a new object, so it is verified in full.
 */
export class VerifiedMemo {
    readonly #single = new WeakSet<object>();
    readonly #paired = new WeakMap<object, WeakSet<object>>();

    /** Whether `program` (with `analysis`, when the verifier takes one) was remembered. */
    has(program: object, analysis?: object): boolean {
        if (analysis === undefined) return this.#single.has(program);
        return this.#paired.get(program)?.has(analysis) ?? false;
    }

    /** Remembers the pair after a successful verification, if both are deeply frozen. */
    remember(program: object, analysis?: object): void {
        if (!deeplyFrozen(program)) return;
        if (analysis === undefined) {
            this.#single.add(program);
            return;
        }
        if (!deeplyFrozen(analysis)) return;
        let analyses = this.#paired.get(program);
        if (!analyses) this.#paired.set(program, (analyses = new WeakSet()));
        analyses.add(analysis);
    }
}
