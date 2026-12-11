// Shared naming and concrete-layout mapping for boundary wire unions (platform unions, stage 2).
// Everything here is pure, plain data: the C, Go and TypeScript emitters and lowerers all consume
// these spellings, so a case is spelled the same way wherever a backend needs to name it.
//
// Public discriminators are one-based in canonical (code point) case-name order. The compiler's
// concrete union layouts number their cases independently, so a backend must locate a case in a
// concrete layout BY NAME (`mapConcreteCase`), never by comparing positions or numbers.
import type { ConcreteField, ConcreteLayout } from '../concrete-ir/concrete-ir.ts';
import type { WireCasePlan, WireUnionPlan, WireValuePlan } from './boundary-plan.ts';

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

/**
 * The stack an Emscripten program is linked with when its boundary has recursive types. The C
 * converters recurse one to four frames per level up to `LM_WIRE_MAX_DEPTH` levels and the program
 * releases a value of that depth recursively too; 1000 levels fit in well under 400 KiB at `-O0`
 * (measured), and a wasm stack overflow corrupts memory silently instead of trapping.
 */
export const LM_WASM_RECURSIVE_STACK_BYTES = 1 << 20;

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
 * Backend conversions of a `ref` plan arrive with the recursive C, Go and TypeScript stages
 * (platform unions 04, stages 4, 7 and 8). Until then a lowerer that meets one refuses it by name.
 */
export const recursiveConversionNotImplemented = (backend: string): Error =>
    new Error(
        `Recursive wire values are planned and declared, but ${backend} conversions are not yet ` +
            'implemented',
    );

/**
 * TS type text for a wire plan, as the public API sees it. A value whose wire type contains a
 * union uses this public form throughout; in particular bytes are a `Uint8Array` there, copied
 * to and from the program's internal `Vector` of numbers at the boundary. Values without a union
 * keep the TypeScript profile's existing representation (a bytes value is still the runtime
 * `Vector`), so ordinary hosted operations and exports are unchanged.
 */
export function tsWireType(
    plan: import('./boundary-plan.ts').WireValuePlan,
    readOnly = false,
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
                ? tsUnionTypeName(plan.fingerprint)
                : tsRecordTypeName(plan.fingerprint);
        case 'record':
            return plan.recursive
                ? tsRecordTypeName(plan.fingerprint)
                : tsRecordTypeText(plan, readOnly);
        case 'union':
            return tsUnionTypeName(plan.fingerprint);
        case 'list': {
            // Parameters are `readonly T[]` (the host's array is only read); results are `T[]`.
            // Union payloads are shared across signatures, so they always spell `T[]`.
            const element = tsWireType(plan.element, readOnly);
            return `${readOnly ? 'readonly ' : ''}${element.startsWith('readonly ') ? `(${element})` : element}[]`;
        }
    }
}

/** The inline object type of a record (the right-hand side of a recursive record's alias). */
export function tsRecordTypeText(
    plan: import('./boundary-plan.ts').WireRecordPlan,
    readOnly = false,
): string {
    return plan.fields.length
        ? `{ ${plan.fields
              .map(
                  (field) =>
                      `readonly ${tsPropertyKey(field.name)}: ${tsWireType(field.plan, readOnly)}`,
              )
              .join('; ')} }`
        : '{}';
}

export function tsUnionNames(
    plan: WireUnionPlan,
    name = tsUnionTypeName(plan.fingerprint),
): TsUnionNames {
    return {
        name,
        is: `${name}__is`,
        tags: `${name}__tags`,
        cases: plan.cases.map((entry) => ({
            name: entry.name,
            discriminator: entry.discriminator,
            key: tsPropertyKey(entry.name),
            objectType: tsCaseObjectType(entry),
        })),
    };
}

/** `{ readonly tag: "Found"; readonly items: readonly [string] }`; `items` is absent when nullary. */
export function tsCaseObjectType(entry: WireCasePlan): string {
    const tag = `readonly tag: ${JSON.stringify(entry.name)}`;
    if (!entry.payload.length) return `{ ${tag} }`;
    return `{ ${tag}; readonly items: readonly [${entry.payload.map((item) => tsWireType(item)).join(', ')}] }`;
}

/** The union's public TS type text: the discriminated union of its case objects. */
export const tsUnionTypeText = (plan: WireUnionPlan): string =>
    plan.cases.map(tsCaseObjectType).join(' | ');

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
