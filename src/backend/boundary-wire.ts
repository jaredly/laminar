// Shared naming and concrete-layout mapping for boundary wire unions (platform unions, stage 2).
// Everything here is pure, plain data: the C, Go and TypeScript emitters and lowerers all consume
// these spellings, so a case is spelled the same way wherever a backend needs to name it.
//
// Public discriminators are one-based in canonical (code point) case-name order. The compiler's
// concrete union layouts number their cases independently, so a backend must locate a case in a
// concrete layout BY NAME (`mapConcreteCase`), never by comparing positions or numbers.
import type { ConcreteField, ConcreteLayout } from '../concrete-ir/concrete-ir.ts';
import type { SourceName } from '../boundary/types.ts';
import { compareCodePoints } from '../core/text.ts';
import type {
    BoundaryErrorPlan,
    WireAggregatePlan,
    WireCasePlan,
    WireUnionPlan,
    WireValuePlan,
} from './boundary-plan.ts';

/**
 * Encode a case name as an identifier fragment. ASCII letters and digits are kept; every other
 * character (including `_`) becomes `_` plus its code point as exactly six lowercase hex digits.
 * The mapping is injective and the result never contains `__`, which every helper family below
 * relies on to stay disjoint from constructor names.
 */
export function encodeCaseIdentifier(name: string): string {
    let out = '';
    for (const char of name) {
        out += /^[A-Za-z0-9]$/.test(char)
            ? char
            : `_${char.codePointAt(0)!.toString(16).padStart(6, '0')}`;
    }
    return out;
}

/** Inverse of `encodeCaseIdentifier`; used by tests and diagnostics. */
export function decodeCaseIdentifier(ident: string): string {
    return ident.replace(/_([0-9a-f]{6})/g, (_, hex: string) =>
        String.fromCodePoint(Number.parseInt(hex, 16)),
    );
}

/** A comment-safe rendering of a source name (never ends a C comment or breaks a line). */
export const commentSafe = (text: string): string =>
    text.replace(/\*\//g, '* /').replace(/[\r\n\u2028\u2029]+/g, ' ');

/**
 * C spellings. Constructors (`<type>_<ident>`) are the only names built with a single `_`
 * separator; `__is_`, `__get_` and the upper-case tag constants live in separate families, so a
 * case named `is_X` can never collide with the `is` helper of `X`.
 */
export type CUnionCaseNames = {
    readonly name: string;
    readonly discriminator: number;
    readonly ident: string;
    /** Named tag constant (`#define`/enum value) equal to the public discriminator. */
    readonly tag: string;
    /** `static inline <type> ctor(<payload>)`; nullary cases take no parameters. */
    readonly constructor: string;
    /** `static inline bool is(const <type> *value)`. */
    readonly is: string;
    /** `static inline bool get(const <type> *value, T0 *out0, ...)`; writes nothing on mismatch. */
    readonly get: string;
    /** Active payload struct member inside `as` (the error-row spelling, `c<discriminator>`). */
    readonly member: string;
    /** Positional payload fields inside the member (`v0`, `v1`, ...); empty for nullary cases. */
    readonly items: readonly string[];
};
export type CUnionNames = {
    readonly type: string;
    readonly cases: readonly CUnionCaseNames[];
};

export const cUnionTypeName = (fingerprint: string): string => `lm_u_${fingerprint}`;
export const cRecordTypeName = (fingerprint: string): string => `lm_t_${fingerprint}`;
export const cErrorTypeName = (fingerprint: string): string => `lm_e_${fingerprint}`;

export function cUnionNames(
    plan: WireUnionPlan,
    type = cUnionTypeName(plan.fingerprint),
): CUnionNames {
    return {
        type,
        cases: plan.cases.map((entry) => ({
            name: entry.name,
            discriminator: entry.discriminator,
            ident: entry.ident,
            tag: `${type.toUpperCase()}_TAG_${entry.ident}`,
            constructor: `${type}_${entry.ident}`,
            is: `${type}__is_${entry.ident}`,
            get: `${type}__get_${entry.ident}`,
            member: `c${entry.discriminator}`,
            items: entry.payload.map((_, item) => `v${item}`),
        })),
    };
}

/** Go spellings; the same family rules as C, with exported (capitalized) identifiers. */
export type GoUnionCaseNames = {
    readonly name: string;
    readonly discriminator: number;
    readonly ident: string;
    /** Typed constant of the public discriminator. */
    readonly tag: string;
    readonly constructor: string;
    /** `func is(value T) bool`. */
    readonly is: string;
    /** `func get(value T) (T0, ..., ok bool)`; payload values are zero on mismatch. */
    readonly get: string;
    /** Struct fields holding the positional payload (`C<disc>V<item>`, as in error rows). */
    readonly fields: readonly string[];
};
export type GoUnionNames = {
    readonly type: string;
    /** Name of the discriminator field (`Case`, as in error rows). */
    readonly discriminatorField: 'Case';
    readonly cases: readonly GoUnionCaseNames[];
};

export const goUnionTypeName = (fingerprint: string): string => `LmU_${fingerprint}`;
export const goRecordTypeName = (fingerprint: string): string => `Lm_${fingerprint}`;
export const goErrorTypeName = (fingerprint: string): string => `LmE_${fingerprint}`;

export function goUnionNames(
    plan: WireUnionPlan,
    type = goUnionTypeName(plan.fingerprint),
): GoUnionNames {
    return {
        type,
        discriminatorField: 'Case',
        cases: plan.cases.map((entry) => ({
            name: entry.name,
            discriminator: entry.discriminator,
            ident: entry.ident,
            tag: `${type}__Tag_${entry.ident}`,
            constructor: `${type}_${entry.ident}`,
            is: `${type}__Is_${entry.ident}`,
            get: `${type}__Get_${entry.ident}`,
            fields: entry.payload.map((_, item) => `C${entry.discriminator}V${item}`),
        })),
    };
}

// ---------------------------------------------------------------------------------------------
// Readable type names. A record, union or checked-error row that has a source name is declared
// under an identifier made from it; anything else keeps its fingerprint name.
// ---------------------------------------------------------------------------------------------

export type TypeNameBackend = 'c' | 'go' | 'ts';

/** One type's identifiers: the declaration that owns its helpers, and plain aliases of it. */
export type ClaimedTypeName = {
    readonly name: string;
    /** Further language-level type aliases of `name`; they have no helpers of their own. */
    readonly aliases: readonly string[];
};

/** By fingerprint, so a `ref` plan finds its target's name. A type without one is absent. */
export type ClaimedTypeNames = {
    readonly records: ReadonlyMap<string, ClaimedTypeName>;
    readonly unions: ReadonlyMap<string, ClaimedTypeName>;
    readonly errors: ReadonlyMap<string, ClaimedTypeName>;
};

/** The Go type of a record, union or checked-error row: its readable name, if it has one. */
export const goDeclaredType = (
    names: ClaimedTypeNames | undefined,
    kind: 'record' | 'union' | 'error',
    fingerprint: string,
): string =>
    names?.[`${kind}s`].get(fingerprint)?.name ??
    { record: goRecordTypeName, union: goUnionTypeName, error: goErrorTypeName }[kind](fingerprint);

/** The C type of a record, union or checked-error row: its readable name, if it has one. */
export const cDeclaredType = (
    names: ClaimedTypeNames | undefined,
    kind: 'record' | 'union' | 'error',
    fingerprint: string,
): string =>
    names?.[`${kind}s`].get(fingerprint)?.name ??
    { record: cRecordTypeName, union: cUnionTypeName, error: cErrorTypeName }[kind](fingerprint);

/** The TypeScript type of a record or union: its readable name, if it has one. */
export const tsDeclaredType = (
    names: ClaimedTypeNames | undefined,
    kind: 'record' | 'union',
    fingerprint: string,
): string | undefined => names?.[`${kind}s`].get(fingerprint)?.name;

/**
 * Exported names that generated code or its language already uses. Source names are capitalized,
 * so they cannot be Go or TypeScript keywords, and C names carry an `lm_` prefix.
 */
const RESERVED_TYPE_NAMES: Record<TypeNameBackend, readonly string[]> = {
    c: [],
    go: [
        'Fatal',
        'Host',
        'HotBox',
        'HotHost',
        'HotHosting',
        'HotInstance',
        'HotInterrupted',
        'HotLeaveTask',
        'HotProceed',
        'HotReturned',
        'HotShared',
        'HotUnbox',
        'HotWork',
        'Instance',
        'LmAbiFingerprint',
        'New',
        'Outcome',
        'Status',
        'StatusCancelled',
        'StatusDeclaredError',
        'StatusFatal',
        'StatusLifecycleError',
        'StatusOk',
    ],
    // The ECMAScript globals a declaration would shadow, then the names the generated program and
    // its runtime import or declare in the same module (`LifecycleError`, `Vector`, ...).
    ts: [
        'Array',
        'ArrayBuffer',
        'BigInt',
        'Boolean',
        'Channel',
        'Char',
        'DataView',
        'Date',
        'Error',
        'Exclude',
        'Extract',
        'Function',
        'Generator',
        'HashMap',
        'HashSet',
        'Iterable',
        'Iterator',
        'JSON',
        'LaminarUncaught',
        'LifecycleError',
        'LmList',
        'LmOnce',
        'LmPublic',
        'Map',
        'Math',
        'Number',
        'Object',
        'Omit',
        'Partial',
        'Pick',
        'Promise',
        'Readonly',
        'ReadonlyArray',
        'Record',
        'RegExp',
        'Set',
        'String',
        'StringBuilder',
        'Symbol',
        'Uint8Array',
        'Vector',
    ],
};

/**
 * `Json.Member` as `JsonMember`: an ASCII identifier that starts with a capital and holds no `_`,
 * so it stays apart from fingerprint names and from the `_`-joined helper families.
 */
export function sourceTypeIdentifier(qualified: string): string {
    const out = qualified
        .split(/[._]+/)
        .map((part) => {
            const safe = part.replace(
                /[^A-Za-z0-9]/gu,
                (char) => `U${char.codePointAt(0)!.toString(16)}`,
            );
            return safe.charAt(0).toUpperCase() + safe.slice(1);
        })
        .join('');
    return /^[A-Z]/.test(out) ? out : `T${out}`;
}

/** The module part of a collision suffix: `package/app/Db.lm` is `Db`. */
const moduleLabel = (sourceId: string): string => {
    const file = sourceId.slice(sourceId.lastIndexOf('/') + 1).replace(/\.lm$/, '');
    return file ? sourceTypeIdentifier(file) : '';
};

type NamedKind = 'record' | 'union' | 'error';
type NameRequest = {
    readonly kind: NamedKind;
    readonly fingerprint: string;
    readonly canonical: SourceName;
    readonly others: readonly SourceName[];
    /** Every identifier that declaring the type under `name` introduces. */
    readonly derived: (name: string) => readonly string[];
};

const typeSpelling = (backend: TypeNameBackend, kind: NamedKind, identifier: string): string =>
    backend === 'c'
        ? `lm_${{ record: 't', union: 'u', error: 'e' }[kind]}_${identifier}`
        : identifier;

const unionIdentifiers = (backend: TypeNameBackend, plan: WireUnionPlan, name: string) => {
    if (backend === 'ts') {
        const names = tsUnionNames(plan, name);
        return [names.name, names.is, names.tags];
    }
    const names = backend === 'c' ? cUnionNames(plan, name) : goUnionNames(plan, name);
    return [
        names.type,
        ...names.cases.flatMap((entry) => [entry.tag, entry.constructor, entry.is, entry.get]),
    ];
};

/**
 * Claim one backend's readable names, adding every identifier taken to `reserved` (which holds
 * what the emitter already uses). The result depends only on the set of types and `reserved`,
 * never on the order of the plans:
 *
 * - a type takes its canonical source name (`Json.Member` is `JsonMember`, in C
 *   `lm_t_JsonMember`);
 * - an error row whose name a record or union holds takes `<Name>Row`;
 * - types that want one name, or whose name or helpers are reserved, all take `<Name><Module>`,
 *   then `<Name><Module>2`, `3`, ...;
 * - the other source names of a type are claimed afterwards as plain aliases.
 */
export function claimTypeNames(
    backend: TypeNameBackend,
    plans: {
        readonly aggregates: readonly WireAggregatePlan[];
        readonly errors: readonly BoundaryErrorPlan[];
    },
    reserved: Set<string>,
): ClaimedTypeNames {
    for (const name of RESERVED_TYPE_NAMES[backend]) reserved.add(name);

    const requests = new Map<string, NameRequest>();
    const request = (
        kind: NamedKind,
        fingerprint: string,
        sourceNames: readonly SourceName[] | undefined,
        derived: NameRequest['derived'],
    ) => {
        const [canonical, ...others] = sourceNames ?? [];
        if (canonical)
            requests.set(`${kind} ${fingerprint}`, {
                kind,
                fingerprint,
                canonical,
                others,
                derived,
            });
    };
    for (const plan of plans.aggregates)
        if (plan.kind === 'record')
            request('record', plan.fingerprint, plan.sourceNames, (name) => [name]);
        else if (plan.kind === 'union')
            request('union', plan.fingerprint, plan.sourceNames, (name) =>
                unionIdentifiers(backend, plan, name),
            );
    for (const row of plans.errors)
        request('error', row.fingerprint, row.sourceNames, (name) => [name]);

    const ordered = [...requests.values()].sort(
        (a, b) =>
            Number(a.kind === 'error') - Number(b.kind === 'error') ||
            compareCodePoints(a.canonical.name, b.canonical.name) ||
            compareCodePoints(a.canonical.sourceId, b.canonical.sourceId) ||
            compareCodePoints(a.fingerprint, b.fingerprint),
    );
    const wantedBy = (entry: NameRequest): string =>
        `${entry.kind === 'error'} ${sourceTypeIdentifier(entry.canonical.name)}`;
    const wanted = new Map<string, number>();
    for (const entry of ordered)
        wanted.set(wantedBy(entry), (wanted.get(wantedBy(entry)) ?? 0) + 1);

    const take = (names: readonly string[]): boolean => {
        if (names.some((name) => reserved.has(name))) return false;
        for (const name of names) reserved.add(name);
        return true;
    };
    const qualified = (
        kind: NamedKind,
        source: SourceName,
        derived: NameRequest['derived'],
    ): string => {
        const stem = sourceTypeIdentifier(source.name) + moduleLabel(source.sourceId);
        for (let n = 1; ; n++) {
            if (n === 1 && !moduleLabel(source.sourceId)) continue;
            const name = typeSpelling(backend, kind, n === 1 ? stem : `${stem}${n}`);
            if (take(derived(name))) return name;
        }
    };

    const claimed = new Map<NameRequest, string>();
    // Uncontested names first, so no module-qualified spelling can take one of them.
    for (const entry of ordered) {
        if (wanted.get(wantedBy(entry))! > 1) continue;
        const identifier = sourceTypeIdentifier(entry.canonical.name);
        const candidates = entry.kind === 'error' ? [identifier, `${identifier}Row`] : [identifier];
        const name = candidates
            .map((candidate) => typeSpelling(backend, entry.kind, candidate))
            .find((candidate) => take(entry.derived(candidate)));
        if (name !== undefined) claimed.set(entry, name);
    }
    for (const entry of ordered)
        if (!claimed.has(entry))
            claimed.set(entry, qualified(entry.kind, entry.canonical, entry.derived));

    const out = {
        records: new Map<string, ClaimedTypeName>(),
        unions: new Map<string, ClaimedTypeName>(),
        errors: new Map<string, ClaimedTypeName>(),
    };
    const tables = { record: out.records, union: out.unions, error: out.errors };
    for (const entry of ordered) {
        const name = claimed.get(entry)!;
        // Two modules may declare one name for one shape; it is declared once.
        const spelled = new Set([sourceTypeIdentifier(entry.canonical.name)]);
        const aliases = entry.others.flatMap((source) => {
            const identifier = sourceTypeIdentifier(source.name);
            if (spelled.has(identifier)) return [];
            spelled.add(identifier);
            const plain = typeSpelling(backend, entry.kind, identifier);
            return [take([plain]) ? plain : qualified(entry.kind, source, (alias) => [alias])];
        });
        tables[entry.kind].set(entry.fingerprint, { name, aliases });
    }
    return out;
}

/** An object-literal / property-access key for a source name. */
export const tsPropertyKey = (name: string): string =>
    /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);

/**
 * TypeScript spellings. The public value is a discriminated object; the case name (not the
 * numeric discriminator) is the tag. The namespace object holds constructors ONLY, keyed by the
 * original case name, so no helper can shadow a case; predicates and tags live in sibling
 * exports with the `__` marker.
 */
export type TsUnionCaseNames = {
    readonly name: string;
    readonly discriminator: number;
    /** Property key of the constructor on the namespace object and of the predicate. */
    readonly key: string;
    /** TS type text of this case's public object (`{ readonly tag: "Found"; ... }`). */
    readonly objectType: string;
};
export type TsUnionNames = {
    /** Exported type alias AND constant namespace object (the two name spaces are disjoint). */
    readonly name: string;
    /** Exported constant: predicate per case, `LmU_<fp>__is.Found(value)` (a type guard). */
    readonly is: string;
    /** Exported constant: case names in canonical (discriminator) order. */
    readonly tags: string;
    readonly cases: readonly TsUnionCaseNames[];
};

export const tsUnionTypeName = (fingerprint: string): string => `LmU_${fingerprint}`;
/** Named alias of a recursive record; every other record is spelled inline. */
export const tsRecordTypeName = (fingerprint: string): string => `LmT_${fingerprint}`;

/**
 * The deepest nesting of recursive values a host adapter converts, on every profile (platform
 * unions 04). A value's depth is the number of recursive nominal values on its longest path
 * (the outermost counts as 1): a `Chain` of `n` links ending in `End` has depth `n + 1`. List
 * length and breadth do not count. A value deeper than this fails validation at its path.
 */
export const LM_WIRE_MAX_DEPTH = 1000;

const deepCache = new WeakMap<object, boolean>();
/**
 * Does converting this plan involve recursion, so the depth must be threaded through its
 * conversion? True for a node on a type cycle, a `ref`, and anything that contains one. Plans
 * that are not deep convert exactly as they did before recursive types existed.
 */
export function wireDeep(plan: WireValuePlan): boolean {
    switch (plan.kind) {
        case 'ref':
            return true;
        case 'record':
        case 'union':
        case 'list': {
            const known = deepCache.get(plan);
            if (known !== undefined) return known;
            const found =
                plan.kind === 'list'
                    ? wireDeep(plan.element)
                    : plan.kind === 'record'
                      ? plan.recursive === true || plan.fields.some((field) => wireDeep(field.plan))
                      : plan.recursive === true ||
                        plan.cases.some((entry) => entry.payload.some(wireDeep));
            deepCache.set(plan, found);
            return found;
        }
        default:
            return false;
    }
}

/**
 * TS type text for a wire plan, as the public API sees it. A value whose wire type contains a
 * union uses this public form throughout; in particular bytes are a `Uint8Array` there, copied
 * to and from the program's internal `Vector` of numbers at the boundary. Values without a union
 * keep the TypeScript profile's existing representation (a bytes value is still the runtime
 * `Vector`), so ordinary hosted operations and exports are unchanged. A record or union with a
 * readable name (`names`) is spelled by that name.
 */
export function tsWireType(
    plan: import('./boundary-plan.ts').WireValuePlan,
    readOnly = false,
    names?: ClaimedTypeNames,
): string {
    switch (plan.kind) {
        case 'unit':
            return 'null';
        case 'bool':
            return 'boolean';
        case 'u8':
        case 'u32':
        case 'int':
        case 'float':
            return 'number';
        case 'u64':
        case 'resource':
            return 'bigint';
        case 'string':
            return 'string';
        case 'bytes':
            return 'Uint8Array';
        case 'ref':
            return plan.target === 'union'
                ? (tsDeclaredType(names, 'union', plan.fingerprint) ??
                      tsUnionTypeName(plan.fingerprint))
                : (tsDeclaredType(names, 'record', plan.fingerprint) ??
                      tsRecordTypeName(plan.fingerprint));
        case 'record': {
            const named = tsDeclaredType(names, 'record', plan.fingerprint);
            if (named) return named;
            return plan.recursive
                ? tsRecordTypeName(plan.fingerprint)
                : tsRecordTypeText(plan, readOnly, names);
        }
        case 'union':
            return (
                tsDeclaredType(names, 'union', plan.fingerprint) ??
                tsUnionTypeName(plan.fingerprint)
            );
        case 'list': {
            // Parameters are `readonly T[]` (the host's array is only read); results are `T[]`.
            // Union payloads are shared across signatures, so they always spell `T[]`.
            const element = tsWireType(plan.element, readOnly, names);
            return `${readOnly ? 'readonly ' : ''}${element.startsWith('readonly ') ? `(${element})` : element}[]`;
        }
    }
}

/** The inline object type of a record (the right-hand side of a named or recursive record). */
export function tsRecordTypeText(
    plan: import('./boundary-plan.ts').WireRecordPlan,
    readOnly = false,
    names?: ClaimedTypeNames,
): string {
    return plan.fields.length
        ? `{ ${plan.fields
              .map(
                  (field) =>
                      `readonly ${tsPropertyKey(field.name)}: ${tsWireType(field.plan, readOnly, names)}`,
              )
              .join('; ')} }`
        : '{}';
}

export function tsUnionNames(
    plan: WireUnionPlan,
    name = tsUnionTypeName(plan.fingerprint),
    names?: ClaimedTypeNames,
): TsUnionNames {
    return {
        name,
        is: `${name}__is`,
        tags: `${name}__tags`,
        cases: plan.cases.map((entry) => ({
            name: entry.name,
            discriminator: entry.discriminator,
            key: tsPropertyKey(entry.name),
            objectType: tsCaseObjectType(entry, names),
        })),
    };
}

/** `{ readonly tag: "Found"; readonly items: readonly [string] }`; `items` is absent when nullary. */
export function tsCaseObjectType(entry: WireCasePlan, names?: ClaimedTypeNames): string {
    const tag = `readonly tag: ${JSON.stringify(entry.name)}`;
    if (!entry.payload.length) return `{ ${tag} }`;
    return `{ ${tag}; readonly items: readonly [${entry.payload.map((item) => tsWireType(item, false, names)).join(', ')}] }`;
}

/** The union's public TS type text: the discriminated union of its case objects. */
export const tsUnionTypeText = (plan: WireUnionPlan, names?: ClaimedTypeNames): string =>
    plan.cases.map((entry) => tsCaseObjectType(entry, names)).join(' | ');

/**
 * How one public case sits in a concrete (compiler-erased) union layout. Found by case NAME:
 * the concrete tag number, the position of the case in `layout.fields`, nullary erasure and the
 * single-item versus tuple payload layout are all backend details independent of the public
 * discriminator.
 */
export type ConcreteCaseMapping = {
    /** Position of the case in the concrete union's fields (its own tag number, NOT public). */
    readonly index: number;
    readonly field: ConcreteField;
    /**
     * `none`: no public payload (a nullary case, whether erased or holding an empty tuple);
     * `inline`: stored by value; `boxed`: behind a pointer.
     */
    readonly storage: 'none' | 'inline' | 'boxed';
    /** The whole payload's layout: the single item, or the tuple record for several. */
    readonly payloadLayout?: string;
    /** Concrete layout per public payload item (`undefined` when it has no storage). */
    readonly items: readonly (string | undefined)[];
};

/**
 * Map a public union case to the concrete layout case with the same name. Returns undefined when
 * the layout has no such case or its shape cannot hold the public payload (an arity mismatch),
 * so a caller can raise a precise internal error instead of misreading storage.
 */
export function mapConcreteCase(
    layouts: (id: string) => ConcreteLayout | undefined,
    unionLayout: string,
    entry: { readonly name: string; readonly payload: readonly unknown[] },
): ConcreteCaseMapping | undefined {
    const union = layouts(unionLayout);
    if (!union || union.kind !== 'union') return undefined;
    const index = union.fields.findIndex((field) => field.name === entry.name);
    if (index < 0) return undefined;
    const field = union.fields[index]!;
    const arity = entry.payload.length;
    if (field.kind === 'code') return undefined;
    if (field.kind === 'tag') {
        return arity === 0 ? { index, field, storage: 'none', items: [] } : undefined;
    }
    const payloadLayout = field.layout;
    const storage = field.kind === 'pointer' ? 'boxed' : 'inline';
    // A nullary case may still own an empty tuple layout; its storage carries no public data.
    if (arity === 0) return { index, field, storage: 'none', items: [] };
    if (!payloadLayout) return undefined;
    if (arity === 1) return { index, field, storage, payloadLayout, items: [payloadLayout] };
    const tuple = layouts(payloadLayout);
    if (!tuple) return undefined;
    const items = entry.payload.map((_, item) => {
        const member = tuple.fields[item];
        return member && member.kind !== 'code' ? member.layout : undefined;
    });
    return { index, field, storage, payloadLayout, items };
}
