// Keying for the check layer: what each unit publishes to the units that import it, which
// units cannot be keyed, and the options and salt every item key of a unit starts from.
// `analyzeProgram` calls this object and never sees a hash (docs/done/phase-owned-caches.md,
// phase 3).
import type { CheckOptions, PlatformAuthority } from '../check-options.ts';
import type { Diagnostic } from '../diagnostics.ts';
import { importScheme } from '../core/ir-scheme.ts';
import { encodeValue } from '../cache/item-codec.ts';
import { optionsFingerprint, unitSalt } from '../item-cache.ts';
import type { GroupMemo } from '../cache-types.ts';
import type { ModuleUnit } from '../module-graph.ts';
import type { ModuleInterface } from '../module-interface.ts';
import { interfaceFingerprint } from '../runtime/fingerprint.ts';
import { stableHash } from '../stable-hash.ts';
import type { AnalysisDefinition } from './elaborated.ts';
import { decodeDeclarationIdentity } from './identity.ts';
import type { ExternalInterfaces, ItemChecking } from './item-graph.ts';

/** The inputs that decide the options part of every key. */
export type CheckKeyerInput = {
    groupMemo: GroupMemo | undefined;
    check: CheckOptions;
    authority: PlatformAuthority;
    /** The integer mode the module graph resolved from the program's root. */
    ints: 'default' | 'exact';
};

/** What a unit's scope holds when it is keyed, and whether it can be keyed at all. */
export type UnitKeyScope = {
    /** Parse or import errors leave a unit unkeyed. */
    errors: readonly Diagnostic[];
    /** The names whose import was refused; a poisoned unit is not keyed. */
    poisoned: ReadonlyMap<string, Diagnostic>;
    values: ReadonlyMap<string, string>;
    types: ReadonlyMap<string, string>;
    constants: ReadonlySet<string>;
    schemaImports: ReadonlyMap<string, string>;
    /** Imported values by identity, so a method name hashes every member taken together. */
    importedValues: ReadonlyMap<string, unknown>;
};

/**
 * The check layer's cache keyer. It remembers what every unit checked so far publishes, by
 * `refId` (`value:<identity>`, `type:<identity>`): the hash of a definition's interface, or of a
 * type's declaration. The keys of the items of a unit that uses them are made from these, so an
 * edit that leaves a definition's interface as it was does not reach the units that use it.
 */
export class CheckKeyer {
    readonly #groupMemo: GroupMemo | undefined;
    readonly #optionsKey: string;
    readonly #published = new Map<string, string>();
    /** Units whose definitions publish no hash, and so those that use them cannot be keyed. */
    readonly #unkeyed = new Set<ModuleUnit>();
    #unhashable = 0;

    constructor(input: CheckKeyerInput) {
        this.#groupMemo = input.groupMemo;
        this.#optionsKey = input.groupMemo
            ? optionsFingerprint(input.check, input.authority, {
                  ints: input.ints,
              })
            : '';
    }

    /**
     * Record what a compiler-supplied module interface publishes. Only the interface is known,
     * so what it publishes is a hash of that.
     */
    publishSupplied(_unit: ModuleUnit, supplied: ModuleInterface): void {
        if (!this.#groupMemo) return;
        const hashed = (value: unknown): string => {
            try {
                return stableHash(encodeValue(value));
            } catch {
                return stableHash(`unhashable ${this.#unhashable++}`);
            }
        };
        for (const [name, value] of supplied.checked.types)
            this.#published.set(`type:${name}`, hashed(value));
        for (const [name, value] of supplied.checked.values)
            this.#published.set(
                `value:${name}`,
                hashed([
                    interfaceFingerprint(importScheme(value.definition, value.scheme), (t) =>
                        this.#published.get(`type:${t}`),
                    ),
                    value.scheme.loopedErrors,
                    value.scheme.silenced,
                    value.scheme.heldAcrossThrow,
                ]),
            );
    }

    /**
     * The checking context of a unit, when it is checked group by group: the salt of its scope
     * and what the units before it publish. A unit that imports an unkeyed unit, or has errors or
     * poisoned names, is itself unkeyed and gets no context. Nothing is recorded here:
     * `publishChecked` is told whether the unit was keyed.
     */
    keyUnit(unit: ModuleUnit, scope: UnitKeyScope): ItemChecking | undefined {
        const groupMemo = this.#groupMemo;
        if (!groupMemo) return undefined;
        if (
            scope.errors.length ||
            scope.poisoned.size ||
            unit.imports.some((edge) => this.#unkeyed.has(edge.target))
        )
            return undefined;
        /** What each member name of the imports means, by the name written after its dot. */
        let shorts: Map<string, string[]> | undefined;
        const hashes = new Map<string, string | undefined>();
        const members = (name: string): string | undefined => {
            if (!shorts) {
                shorts = new Map();
                for (const identity of scope.importedValues.keys()) {
                    const path = decodeDeclarationIdentity(identity)?.path;
                    if (!path || path.length < 2) continue;
                    const short = path[path.length - 1]!;
                    shorts.set(short, [...(shorts.get(short) ?? []), identity]);
                }
            }
            if (hashes.has(name)) return hashes.get(name);
            const found = (shorts.get(name) ?? []).sort();
            const hash = found.length
                ? stableHash(
                      JSON.stringify(found.map((id) => [id, this.#published.get(`value:${id}`)])),
                  )
                : undefined;
            hashes.set(name, hash);
            return hash;
        };
        const external: ExternalInterfaces = (kind, name) =>
            kind === 'method' ? members(name) : this.#published.get(`${kind}:${name}`);
        return {
            external,
            salt: unitSalt({
                version: groupMemo.version,
                options: this.#optionsKey,
                sourceId: unit.source.id,
                typeName: unit.typeName,
                values: scope.values,
                types: scope.types,
                constants: scope.constants,
                schemaImports: scope.schemaImports,
            }),
        };
    }

    /**
     * Record what a checked unit's definitions publish, by `refId`. A unit that `keyUnit` gave no
     * context is recorded as unkeyed, and so are then those that import it. A unit that failed is
     * not recorded: the units that import it are skipped, and never keyed.
     */
    publishChecked(
        unit: ModuleUnit,
        keyed: boolean,
        published: ReadonlyMap<string, string> | undefined,
    ): void {
        if (!this.#groupMemo) return;
        if (!keyed) this.#unkeyed.add(unit);
        for (const [ref, hash] of published ?? []) this.#published.set(ref, hash);
    }

    /** Hand `from`'s definition key to `to`, a copy that differs only in display names. */
    derive(from: AnalysisDefinition, to: AnalysisDefinition): void {
        this.#groupMemo?.derive(from, to);
    }
}
