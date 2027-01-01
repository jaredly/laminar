import type { ProjectOverlay } from '../src/project-files.ts';
// The checker worker's result cache: a short-circuit for identical re-requests, not the way edits
// are made cheap (that is the item cache, `src/item-cache.ts`, which a check goes through).
// Selecting an example inspects it (a deferred check) and the next Run prepares it (a strict
// check) of the same document; with this cache the document is checked once. It is pure: the
// check function is a parameter, so tests count calls.
import type { CompileError } from '../src/frontend.ts';
import type { CheckOptions } from '../src/check-options.ts';

/** The options the cache understands. Anything else is passed through, uncached keys aside. */
export type CachedCheckOptions = Pick<CheckOptions, 'typeErrors' | 'onTypeErrors'> & {
    pure?: boolean;
    path?: string;
    overlay?: ProjectOverlay;
    args?: unknown;
    /** Whether a main-less document's expressions are split out as cells. */
    cells?: boolean;
};

/** What the cache needs of a check result: whether the document was clean. */
type Checked = { diagnostics: readonly unknown[] };

type Mode = 'strict' | 'defer';

type Entry<Result> =
    | { kind: 'result'; result: Result; deferred: CompileError | undefined }
    // A check can report deferred errors and then throw (a platform mismatch after type errors).
    | { kind: 'threw'; error: unknown; deferred: CompileError | undefined };

/** Insertion-ordered map that forgets its least recently used entry past `limit`. */
export class BoundedCache<Value> {
    readonly #entries = new Map<string, Value>();
    readonly #limit: number;

    constructor(limit: number) {
        this.#limit = limit;
    }

    get size(): number {
        return this.#entries.size;
    }

    get(key: string): Value | undefined {
        const value = this.#entries.get(key);
        if (value === undefined) return undefined;
        this.#entries.delete(key);
        this.#entries.set(key, value);
        return value;
    }

    set(key: string, value: Value) {
        this.#entries.delete(key);
        this.#entries.set(key, value);
        while (this.#entries.size > this.#limit)
            this.#entries.delete(this.#entries.keys().next().value!);
    }

    clear() {
        this.#entries.clear();
    }
}

/** `undefined` means the compiler's default, which is strict. */
const modeOf = (options: CachedCheckOptions): Mode =>
    options.typeErrors === 'defer' ? 'defer' : 'strict';

/** The opaque `args` are part of the key; a value that is not JSON is simply never cached. */
function keyFor(
    source: string,
    options: CachedCheckOptions,
    defaultPlatform: boolean,
    mode: Mode,
): string | undefined {
    if (options.overlay && Object.keys(options.overlay).length) return undefined;
    let args = 'undefined';
    if (options.args !== undefined) {
        try {
            args = JSON.stringify(options.args) ?? 'undefined';
        } catch {
            return undefined;
        }
    }
    return JSON.stringify([
        options.path ?? '',
        source,
        mode,
        args,
        defaultPlatform,
        options.cells === true,
        options.pure === true,
    ]);
}

export type CachedChecker<Result> = {
    (source: string, options?: CachedCheckOptions, defaultPlatform?: boolean): Result;
    /** Entries currently held. */
    readonly size: number;
    clear(): void;
};

/**
 * Wrap a check function with a cache keyed by (path, source, type-error mode, args). A result
 * keeps the type errors the check deferred, and replays them to `onTypeErrors` on a hit. A check
 * that threw is cached too, since checking is a function of its inputs.
 *
 * A clean result (no deferred errors, no diagnostics) is the same under either mode, so it also
 * answers a request for the other one: the inspection's deferred check serves the strict check a
 * Run prepares, and the other way round.
 */
export function cachedChecker<Result extends Checked>(
    check: (source: string, options: CachedCheckOptions, defaultPlatform?: boolean) => Result,
    limit = 8,
): CachedChecker<Result> {
    const cache = new BoundedCache<Entry<Result>>(limit);
    const run = (
        source: string,
        options: CachedCheckOptions = {},
        defaultPlatform = true,
    ): Result => {
        const mode = modeOf(options);
        const key = keyFor(source, options, defaultPlatform, mode);
        const replay = (entry: Entry<Result>): Result => {
            if (entry.deferred) options.onTypeErrors?.(entry.deferred);
            if (entry.kind === 'threw') throw entry.error;
            return entry.result;
        };
        if (key !== undefined) {
            const exact = cache.get(key);
            if (exact) return replay(exact);
            const other = cache.get(
                keyFor(source, options, defaultPlatform, mode === 'strict' ? 'defer' : 'strict')!,
            );
            if (
                other?.kind === 'result' &&
                !other.deferred &&
                other.result.diagnostics.length === 0
            )
                return replay(other);
        }
        let deferred: CompileError | undefined;
        let entry: Entry<Result>;
        try {
            const result = check(
                source,
                {
                    ...options,
                    onTypeErrors: (errors) => {
                        deferred = errors;
                        options.onTypeErrors?.(errors);
                    },
                },
                defaultPlatform,
            );
            entry = { kind: 'result', result, deferred };
        } catch (error) {
            entry = { kind: 'threw', error, deferred };
        }
        if (key !== undefined) cache.set(key, entry);
        // The miss already reported its deferred errors while checking; only a hit replays them.
        if (entry.kind === 'threw') throw entry.error;
        return entry.result;
    };
    return Object.defineProperties(run, {
        size: { get: () => cache.size },
        clear: { value: () => cache.clear() },
    }) as CachedChecker<Result>;
}
