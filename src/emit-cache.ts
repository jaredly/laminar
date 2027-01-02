// Emitted artifacts by the optimized program they were emitted from
// (docs/done/aggressive-caching.md, Phase 5).
//
// The item cache keeps what checking made, and `UnitIRCache` what lowering and optimizing made of
// each definition. This keeps what a backend made of the whole optimized program: the TypeScript
// text, a Wasm binary, C or Go source. Emitting the same program again with the same options
// then costs one lookup.
//
// The grain is the whole program on purpose. A backend's output for one definition is not a
// function of that definition: names are allocated across the module in order (so a new function
// can rename an unrelated one), type declarations and the dictionary parameters a function takes
// are found by walking the program, and the instruction facts the emitters read (completion
// summaries, checked-error permissions) look across units. Specialization and representation
// inference are whole-program too. A per-definition text cache would have to record every one of
// those reads and replay the allocations a hit skips; see Phase 5 of the plan for why that is not
// done. What can be done soundly is to key the program, and that is cheap:
//
// - A unit the caller's `OptimizationMemo` optimized has a key (`keyOf`) that says what it is a
//   function of, so it costs a string. The key leaves out where the unit is written (`origins`),
//   and so does this: no backend reads a unit's origins (the spans a trap reports come from
//   diagnostics that are part of an uncached unit's content, as no unit with a trap is cached),
//   so a comment that moves every definition still finds every artifact.
// - Everything else in the program (imports, nominal types, aliases, flags) is small (about 40 KB
//   of JSON for `flow.lm`, hashed in 0.3 ms) and is hashed as it is.
// - A unit with no key (the wrapper units of a platform, a hand-built program) is hashed as it is,
//   once, since nobody may change it. A program with many such units (one that crossed a worker boundary
//   has lost every key) has no cheap key. For TypeScript, whose emission takes a millisecond or
//   so, it is not cached: hashing all of it (about 6 ms for `flow.lm`) would cost more than
//   emitting it. Direct Wasm, C and Go take tens of milliseconds, so a kind that says
//   `contentKeys` has such a program hashed whole.
//
// The cache is an optimization only. A hit returns what the backend returned for a program with
// the same key and options, and `test/emit-cache.test.ts` compares the two over every example.
import type { OptimizedProgram } from './optimized-ir/optimized-ir.ts';
import { stableHash } from './stable-hash.ts';
import type { IRUnit } from './typed-ir/typed-ir.ts';
import { EMIT_VERSION } from './stage-versions.ts';
import type { OptimizationMemo } from './cache-types.ts';

export { EMIT_VERSION };

/** A program with more units than this that no cache made has no cheap key. */
export const MAX_UNKEYED_UNITS = 16;

/** What a cache has done, for tests and benchmarks. */
export type EmitCacheStats = {
    /** Artifacts found. */
    hits: number;
    /** Artifacts built because none was held (each is then held). */
    misses: number;
    /** Emissions that could not be keyed, and so were built and not held. */
    bypassed: number;
    /** Artifacts dropped to stay within `maxBytes` and `maxEntries`. */
    evictions: number;
};

const UNDEFINED = '\u0000undefined';

/**
 * JSON that tells apart what `JSON.stringify` alone would not: a property that is `undefined`
 * from one that is absent, `-0` and the non-finite numbers from `0` and `null`, and a `Map` or
 * `Set` from an array. A function, a symbol or a bigint has no stable text, so it throws.
 */
function replacer(_key: string, value: unknown): unknown {
    switch (typeof value) {
        case 'undefined':
            return UNDEFINED;
        case 'number':
            return Number.isFinite(value) && !Object.is(value, -0) ? value : `\u0000n:${value}`;
        case 'function':
        case 'symbol':
        case 'bigint':
            throw new TypeError(`no stable text for a ${typeof value}`);
        case 'object':
            if (value instanceof Map) return ['\u0000Map', [...value]];
            if (value instanceof Set) return ['\u0000Set', [...value]];
            return value;
        default:
            return value;
    }
}

/** `value` as text that equal values share, or `undefined` if it has none. */
export function canonicalText(value: unknown): string | undefined {
    try {
        return JSON.stringify(value, replacer);
    } catch {
        return undefined;
    }
}

/** The text of a unit no cache keyed. Nobody may change one, and it is shared between programs, so made once. */
const unkeyedTexts = new WeakMap<object, string | null>();

function unkeyedText(unit: IRUnit): string | undefined {
    let text = unkeyedTexts.get(unit);
    if (text === undefined) {
        text = canonicalText(unit) ?? null;
        unkeyedTexts.set(unit, text);
    }
    return text ?? undefined;
}

/**
 * The key of an optimized program, or `undefined` if it has no cheap one: a text that two
 * programs share only if every backend emits the same from both. The facts of an optimized
 * program (`factsOf`) are a function of its body and need not be hashed.
 */
export function optimizedProgramKey(
    optimized: OptimizedProgram,
    hashUnkeyed = false,
    optimization?: OptimizationMemo,
): string | undefined {
    const { units, ...shell } = optimized.body;
    const parts: string[] = [];
    let unkeyed = 0;
    for (const unit of units) {
        const key = optimization?.keyOf(unit);
        if (key !== undefined) {
            parts.push(key);
            continue;
        }
        if (++unkeyed > MAX_UNKEYED_UNITS && !hashUnkeyed) return undefined;
        const text = unkeyedText(unit);
        if (text === undefined) return undefined;
        parts.push(text);
    }
    const header = canonicalText([
        EMIT_VERSION,
        optimized.format,
        optimized.version,
        optimized.passesEnabled,
        shell,
    ]);
    return header === undefined ? undefined : stableHash(`${header}\u0001${parts.join('\u0002')}`);
}

export const DEFAULT_MAX_EMIT_ENTRIES = 64;
export const DEFAULT_MAX_EMIT_BYTES = 64 * 1024 * 1024;

type Entry = { value: unknown; bytes: number };

/** How a kind of artifact is held. */
export type EmitKind<T> = {
    /** What the artifact is emitted as, in the key: a backend and what it is for. */
    domain: string;
    /**
     * Emission is slow enough that a program no cache made, which has no cheap key, is worth
     * hashing whole (see `MAX_UNKEYED_UNITS`).
     */
    contentKeys?: true;
    /** Its size, to bound what is held. */
    size(artifact: T): number;
    /**
     * What a caller is given of a held artifact. A text is its own, but bytes a caller could
     * write to are copied.
     */
    share?(artifact: T): T;
};

/** Emitted artifacts, least recently used first. */
export class EmitCache {
    readonly stats: EmitCacheStats = { hits: 0, misses: 0, bypassed: 0, evictions: 0 };
    readonly #entries = new Map<string, Entry>();
    readonly #maxEntries: number;
    readonly #maxBytes: number;
    #bytes = 0;

    constructor(maxEntries = DEFAULT_MAX_EMIT_ENTRIES, maxBytes = DEFAULT_MAX_EMIT_BYTES) {
        this.#maxEntries = maxEntries;
        this.#maxBytes = maxBytes;
    }

    /** Artifacts held. */
    get size(): number {
        return this.#entries.size;
    }

    /** Bytes held, by `EmitKind.size`. */
    get bytes(): number {
        return this.#bytes;
    }

    clear(): void {
        this.#entries.clear();
        this.#bytes = 0;
    }

    /**
     * What `build` gives for `optimized` and `options`, built once for each program and options
     * that agree, which are `options` as `canonicalText` writes them. `options` is everything,
     * besides the program, that the artifact is a function of. `optimization` is the memo whose
     * `keyOf` supplies each unit's key; a program whose units have no key is hashed whole or, for
     * a fast backend, not held. A `build` that throws holds nothing. Nothing is held for a
     * program or options with no key.
     */
    memo<T>(
        kind: EmitKind<T>,
        optimized: OptimizedProgram,
        options: unknown,
        build: () => T,
        optimization?: OptimizationMemo,
    ): T {
        const program = optimizedProgramKey(optimized, kind.contentKeys, optimization);
        const text = program === undefined ? undefined : canonicalText(options);
        if (program === undefined || text === undefined) {
            this.stats.bypassed++;
            return build();
        }
        const key = stableHash(`${EMIT_VERSION}\u0001${kind.domain}\u0001${program}\u0001${text}`);
        const held = this.#entries.get(key);
        if (held) {
            this.stats.hits++;
            this.#entries.delete(key);
            this.#entries.set(key, held);
            return kind.share ? kind.share(held.value as T) : (held.value as T);
        }
        const artifact = build();
        this.stats.misses++;
        const bytes = kind.size(artifact);
        this.#entries.set(key, { value: kind.share ? kind.share(artifact) : artifact, bytes });
        this.#bytes += bytes;
        for (const [oldest, entry] of this.#entries) {
            // What was just built stays, however large it is.
            if (
                (this.#entries.size <= this.#maxEntries && this.#bytes <= this.#maxBytes) ||
                oldest === key
            )
                break;
            this.#entries.delete(oldest);
            this.#bytes -= entry.bytes;
            this.stats.evictions++;
        }
        return artifact;
    }
}

/** Source text of a slow backend (C, Go): immutable, so shared as it is. */
export const textKind = (domain: string): EmitKind<string> => ({
    domain,
    contentKeys: true,
    size: (text) => text.length,
});
