// The generic cache types of docs/done/phase-owned-caches.md: storage written once, and the
// composition type a host hands the pipeline.
//
// The rule: generic storage once — a `CacheStore` is bytes by key and a `Memo<In, Out>` is values
// by input — and each phase owns its key and codec. The check layer keys checked items and owns
// the item codec; `typed-ir` keys lowered units; `optimized-ir` keys optimized units; emission is
// `EmitCache` as it is. A host composes the phases' memos into one `CompileSession`. The
// `ItemBacking` tiers (directory, IndexedDB, prebuilt, tiered) sit behind `CacheStore` through
// `ItemBackingStore`, which keeps their `EncodedItem` codec.
//
// Types and small adapters. `GroupMemo` and `LoweringMemo` are what the checker and lowerer see
// (phase 4); `OptimizationMemo` is passed explicitly to the optimizer and `EmitCache` (phase 5).
// Note the unrelated `CacheStore` type in `cache-command.ts`, which names a store the `laminar
// cache` command reports and clears; it is a different thing and keeps its name.
import type { ItemBacking } from './item-cache.ts';
import type { CheckedItem, EncodedItem } from './cache/item-codec.ts';
import type { ConstantEntry } from './constants.ts';
import type { EmitCache } from './emit-cache.ts';
import type { AnalysisDefinition } from './frontend/elaborated.ts';
import type { Parse } from './parse.ts';
import type { VerifiedUnits } from './typed-ir/verified-units.ts';
import type { IRUnit, IRScheme } from './typed-ir/typed-ir.ts';

/** Bytes by key: what a store (a directory, IndexedDB, a prebuilt bundle, memory) holds. */
export interface CacheStore {
    get(key: string): Uint8Array | undefined;
    set(key: string, value: Uint8Array): void;
}

/** Values by the input a phase keys on: what a phase's memo holds. */
export interface Memo<In, Out> {
    get(input: In): Out | undefined;
    put(input: In, out: Out): void;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * An `ItemBacking` as a `CacheStore`: entries as the JSON text of their `EncodedItem`, so the
 * tiers sit behind the generic byte store without changing what they hold. Bytes that are not one
 * of ours are a miss, and a write that will not parse is dropped, as everywhere in the tiers: the
 * cache is an optimization, never a failure.
 */
export class ItemBackingStore implements CacheStore {
    constructor(private readonly backing: ItemBacking) {}

    get(key: string): Uint8Array | undefined {
        const found = this.backing.get(key);
        return found === undefined ? undefined : encoder.encode(JSON.stringify(found));
    }

    set(key: string, value: Uint8Array): void {
        let parsed: unknown;
        try {
            parsed = JSON.parse(decoder.decode(value));
        } catch {
            return;
        }
        if (isEncodedItem(parsed)) this.backing.set(key, parsed);
    }
}

function isEncodedItem(value: unknown): value is EncodedItem {
    if (typeof value !== 'object' || value === null) return false;
    const { header, definitions } = value as Record<string, unknown>;
    return (
        typeof header === 'string' &&
        Array.isArray(definitions) &&
        definitions.every((one: unknown) => typeof one === 'string')
    );
}

/**
 * What the check layer may use of a host's cache: checked groups by key, the counts the checker
 * updates, the version mixed into every key, and the hand-off of a definition's key to the
 * lowering side. `ItemCache` is the concrete store a host creates; `groupMemoOf` adapts it.
 */
export interface GroupMemo {
    /** The build of the compiler, mixed into every key (`unitSalt`). */
    readonly version: string;
    /** What the check has done: the checker counts hits, misses, stores and rebases. */
    readonly stats: GroupMemoStats;
    /** The checked item held under `key`, if any. */
    lookup(key: string): CheckedItem | undefined;
    /** Keep `item` under `key`. */
    store(key: string, item: CheckedItem): void;
    /** Tell the lowering side what key a definition's content is held under. */
    identify(definition: AnalysisDefinition, key: string): void;
    /** `to` is `from` with only what the key already says changed (display names, location). */
    derive(from: AnalysisDefinition, to: AnalysisDefinition): void;
}

/** The counts of `GroupMemo`: what the checker adds to as it restores and stores groups. */
export type GroupMemoStats = {
    /** Groups restored instead of checked. */
    hits: number;
    /** Groups looked up, not found, and checked. */
    misses: number;
    /** Groups stored after a check. */
    stores: number;
    /** Hits whose positions had to be moved to the current layout of the file. */
    rebased: number;
};

export type CachedConstant = {
    readonly entry: ConstantEntry;
    /** Direct constant reads in the order the initializer first needed them. */
    readonly reads: readonly string[];
};

export interface ConstantMemo extends Memo<string, CachedConstant> {
    /** Content before constant folding, independent of source positions. */
    contentKey(unit: IRUnit): string | undefined;
}

/**
 * `typed-ir`'s memo: the lowering side of `UnitIRCache`, with the `ImportIndex` read-tracking
 * that keeps its logic.
 */
export interface LoweringMemo {
    readonly constants?: ConstantMemo;
    /** A function lowering definitions against `imports`, as `UnitIRCache.lowerer` gives. */
    lowerer(imports: readonly IRScheme[]): (definition: AnalysisDefinition) => IRUnit;
    /**
     * `to` is `from` with something the lowered unit did not have: the values of the constants
     * it reads, or its own (`finalizeConstants`). `to` is held under what `from` is and `extra`.
     */
    refine(from: IRUnit, to: IRUnit, extra: string): void;
}

/**
 * `optimized-ir`'s memo: optimized units by the key of their content, passed explicitly instead
 * of through a module-level tag.
 */
export interface OptimizationMemo {
    /** The optimized form of `unit` if one is held, or the one `build` makes. */
    optimize(unit: IRUnit, passes: boolean, build: () => IRUnit): IRUnit;
    /**
     * The key an optimized unit is held under, which `EmitCache` reads through this memo;
     * `undefined` for a unit no memo lowered.
     */
    keyOf(unit: IRUnit): string | undefined;
}

/** Emission is `EmitCache` as it is, passed to a backend as an optional decorator. */
export type EmitMemo = EmitCache;

/**
 * What a host composes and hands the pipeline as one session, in the `session` option of every
 * source-compiling entry. Each field is that phase's memo; `sessionOf` composes one from an
 * `ItemCache`.
 */
export interface CompileSession {
    /** Parses each distinct text once: `ParseMemo`. */
    readonly parse: Parse;
    /** What the checker sees: `GroupMemo`, the check layer's memo. */
    readonly check: GroupMemo;
    /** The units that platform assembly need not verify again. */
    readonly verified: VerifiedUnits;
    readonly lowering: LoweringMemo;
    readonly optimization: OptimizationMemo;
    readonly emit: EmitMemo;
    /**
     * Only for a host whose module files cannot change while the session lives: the last checked
     * platform project is then determined by the texts it was asked to check.
     */
    readonly projects?: ProjectMemo;
}

/** The last checked project, kept whole for another consumer of the same one. */
export interface ProjectMemo {
    /** The result kept under `key`, or else `check`'s, which is kept if `keep` accepts it. */
    reuse<Result>(key: string, check: () => Result, keep: (result: Result) => boolean): Result;
}
