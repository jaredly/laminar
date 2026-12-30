// Shared spelling of the TypeScript reference interface (ABI 3): how a `ReferenceBoundaryPlan` is
// named and printed as TypeScript types, and the layout descriptors the explicit materializers
// walk. The generated bindings module (`src/backends/ts/boundary-bindings.ts`), the program
// module's exported wrappers and its runtime helpers (`src/backends/ts/reference.ts`) all take
// their spellings from here, so a public declaration cannot drift from the layout the helpers
// and wrappers assume.
//
// Everything is pure and deterministic: names depend only on the set of declarations, never on the
// order signatures were validated in.
import type {
    ReferenceBoundaryPlan,
    ReferenceCasePlan,
    ReferenceDeclarationPlan,
    ReferenceFieldPlan,
    ReferenceTypePlan,
    ReferenceValuePlan,
} from './boundary-plan.ts';
import { declaringPackage, decodeDeclarationIdentity } from '../frontend/identity.ts';
import { tsPropertyKey } from './boundary-wire.ts';

const q = JSON.stringify;

/** Names the generated bindings module exports besides declaration names. Never reused. */
export const REFERENCE_RESERVED_NAMES: readonly string[] = [
    'LmList',
    'LmVector',
    'LmBorrow',
    'LmOnce',
    'LmOpaque',
    'LmValues',
    'LmProgram',
    'LmProgramExports',
    'LmHot',
    'LmHostOperations',
    'LM_REFERENCE_LAYOUT_VERSION',
    'LM_REFERENCE_HELPER_API_VERSION',
];

/** What a type's name looks like in each of the two spellings of one declaration. */
export type ReferenceDeclarationNames = {
    /** The runtime layout type and (for records and unions) the constructor namespace. */
    readonly name: string;
    /** A record's field object type (the value inside the nominal box). */
    readonly fields: string;
    /** The explicit host shape of `toHost` / `fromHost`. */
    readonly host: string;
    /** A union's per-case type guards, and its case-name list. */
    readonly is: string;
    readonly tags: string;
};

export type ReferenceNames = ReadonlyMap<string, ReferenceDeclarationNames>;

/** The declaration identity in a nominal's name, which may be the name itself or a type key. */
function nominalIdentity(nominal: string): string {
    if (nominal.startsWith('[')) {
        try {
            const parsed: unknown = JSON.parse(nominal);
            if (Array.isArray(parsed) && typeof parsed[1] === 'string') return parsed[1];
        } catch {
            // Not a type key; fall back to the text.
        }
    }
    return nominal;
}

/** The platform package that declares a nominal, spelled as part of an identifier. */
function nominalPackage(nominal: string): string | undefined {
    const source = decodeDeclarationIdentity(nominalIdentity(nominal))?.sourceId;
    return declaringPackage(source)?.replace(/[^A-Za-z0-9_$]/g, '_');
}

/**
 * The readable part of a nominal identity: `@%2FProbe%2Elm@Probe.Model` is `Model`, the opaque
 * `["con","@...@Probe.Token",[]]` is `Token`, the prelude `Option` is `Option`. Two instantiations
 * of one generic nominal share it; `referenceNames` disambiguates them.
 */
export function nominalBaseName(nominal: string): string {
    const id = nominalIdentity(nominal);
    const path = id.slice(id.lastIndexOf('@') + 1);
    const last = path.slice(path.lastIndexOf('.') + 1) || path;
    const safe = last.replace(/[^A-Za-z0-9_$]/g, '_') || 'Type';
    return /^[0-9]/.test(safe) ? `_${safe}` : safe;
}

const derived = (name: string): ReferenceDeclarationNames => ({
    name,
    fields: `${name}Fields`,
    host: `${name}Host`,
    is: `${name}__is`,
    tags: `${name}__tags`,
});
const spellings = (names: ReferenceDeclarationNames): string[] => [
    names.name,
    names.fields,
    names.host,
    names.is,
    names.tags,
];

/**
 * Assign every declaration a stable TypeScript name. A unique readable base name is used as is. When
 * several declarations share one (distinct instantiations of one generic nominal, or equally named
 * types from different modules) every one of them gets `<Base>_<fingerprint prefix>`, so the
 * result depends on the declaration set alone and a name is never reassigned by signature order.
 * When each of them comes from a different platform package, they are named after their packages
 * instead: `Entry_local_fs` and `Entry_local_net`, which host files can rely on.
 * A name that would shadow a reserved export or another declaration's derived spelling is
 * disambiguated the same way, with a longer prefix on a further collision.
 */
export function referenceNames(declarations: readonly ReferenceDeclarationPlan[]): ReferenceNames {
    const packages = new Map<string, (string | undefined)[]>();
    for (const { nominal } of declarations) {
        const base = nominalBaseName(nominal);
        packages.set(base, [...(packages.get(base) ?? []), nominalPackage(nominal)]);
    }
    const sorted = [...declarations].sort((a, b) =>
        a.nominal === b.nominal
            ? a.fingerprint < b.fingerprint
                ? -1
                : 1
            : a.nominal < b.nominal
              ? -1
              : 1,
    );
    const taken = new Set<string>(REFERENCE_RESERVED_NAMES);
    const out = new Map<string, ReferenceDeclarationNames>();
    for (const declaration of sorted) {
        const base = nominalBaseName(declaration.nominal);
        const sharing = packages.get(base)!;
        const byPackage = !sharing.includes(undefined) && new Set(sharing).size === sharing.length;
        let length = 8;
        let candidate =
            sharing.length === 1
                ? base
                : `${base}_${byPackage ? nominalPackage(declaration.nominal) : declaration.fingerprint.slice(0, length)}`;
        while (spellings(derived(candidate)).some((spelling) => taken.has(spelling))) {
            length += 4;
            candidate = `${base}_${declaration.fingerprint.slice(0, length)}`;
        }
        const names = derived(candidate);
        for (const spelling of spellings(names)) taken.add(spelling);
        out.set(declaration.fingerprint, names);
    }
    return out;
}

export type ReferenceTypeOptions = {
    /** `bigint` for `Int` under `ints: 'exact'`, `number` otherwise. U64 is always `bigint`. */
    readonly exact: boolean;
    readonly names: ReferenceNames;
    /**
     * `runtime`: the program's actual layout. `host`: the explicit `toHost` / `fromHost` shape
     * (nominal records unboxed, nullary cases without `items`, lists and vectors as arrays, bytes
     * as `Uint8Array`).
     */
    readonly mode: 'runtime' | 'host';
    /** Qualifier of the bindings module's exports, for use from the program module (`Ns.`). */
    readonly qualifier?: string;
};

const nameOf = (names: ReferenceNames, fingerprint: string): ReferenceDeclarationNames => {
    const found = names.get(fingerprint);
    if (!found) throw Error(`No reference declaration ${fingerprint}`);
    return found;
};

/** One case's object type. */
export const referenceCaseType = (
    entry: ReferenceCasePlan,
    options: ReferenceTypeOptions,
): string => {
    const tag = `readonly tag: ${q(entry.tag)}`;
    const items = `readonly [${entry.payload.map((item) => referenceType(item, options)).join(', ')}]`;
    return options.mode === 'host' && !entry.payload.length
        ? `{ ${tag} }`
        : `{ ${tag}; readonly items: ${items} }`;
};

/** The field object type of a record, runtime or host spelling. */
export const referenceFieldsType = (
    fields: readonly ReferenceFieldPlan[],
    options: ReferenceTypeOptions,
): string =>
    fields.length
        ? `{ ${fields
              .map(
                  (field) =>
                      `readonly ${tsPropertyKey(field.name)}: ${referenceType(field.plan, options)}`,
              )
              .join('; ')} }`
        : '{}';

/** The union type text of a case list. */
export const referenceCasesType = (
    cases: readonly ReferenceCasePlan[],
    options: ReferenceTypeOptions,
): string =>
    cases.length ? cases.map((entry) => referenceCaseType(entry, options)).join(' | ') : 'never';

/**
 * Parenthesize a type where a surrounding union or array would otherwise bind to its
 * function arrow, union or readonly modifier.
 */
const wrap = (text: string): string =>
    text.startsWith('readonly ') ||
    text.includes(' | ') ||
    (text.startsWith('(') && text.includes('=>'))
        ? `(${text})`
        : text;

/** The TypeScript spelling of one use of a type. */
export function referenceType(plan: ReferenceTypePlan, options: ReferenceTypeOptions): string {
    const prefix = options.qualifier ?? '';
    switch (plan.kind) {
        case 'unit':
            return 'null';
        case 'bool':
            return 'boolean';
        case 'u8':
        case 'u32':
        case 'float':
            return 'number';
        case 'int':
            return options.exact ? 'bigint' : 'number';
        case 'u64':
        case 'resource':
            return 'bigint';
        case 'string':
            return 'string';
        case 'bytes':
            return options.mode === 'host' ? 'Uint8Array' : `${prefix}LmVector<number>`;
        case 'tuple':
            return `readonly [${plan.items.map((item) => referenceType(item, options)).join(', ')}]`;
        case 'record':
            return referenceFieldsType(plan.fields, options);
        case 'union':
            return wrap(referenceCasesType(plan.cases, options));
        case 'list':
            return options.mode === 'host'
                ? `readonly ${wrap(referenceType(plan.element, options))}[]`
                : `${prefix}LmList<${referenceType(plan.element, options)}>`;
        case 'vector':
            return options.mode === 'host'
                ? `readonly ${wrap(referenceType(plan.element, options))}[]`
                : `${prefix}LmVector<${referenceType(plan.element, options)}>`;
        case 'named': {
            const names = nameOf(options.names, plan.fingerprint);
            // An opaque nominal has no host shape: it stays the opaque value.
            return `${prefix}${options.mode === 'host' && plan.declaration !== 'opaque' ? names.host : names.name}`;
        }
        case 'fn': {
            // A function is carried unchanged, like an opaque value or a resource handle: its
            // parameters and result are the program's runtime values in both spellings.
            const runtime: ReferenceTypeOptions = { ...options, mode: 'runtime' };
            const signature = `(${plan.parameters
                .map((parameter, index) => `a${index}: ${referenceValueType(parameter, runtime)}`)
                .join(', ')}) => ${referenceValueType(plan.result, runtime)}`;
            return plan.call === 'once' ? `${prefix}LmOnce<${signature}>` : signature;
        }
    }
}

/**
 * The spelling of an argument or result at a call: its type, or for a `borrowed` mode that is not a
 * resource handle, the call-scoped place the callee reads and updates (`LmBorrow<T>`).
 */
export const referenceValueType = (
    value: ReferenceValuePlan,
    options: ReferenceTypeOptions,
): string =>
    value.mode === 'borrowed' && value.plan.kind !== 'resource'
        ? `${options.qualifier ?? ''}LmBorrow<${referenceType(value.plan, options)}>`
        : referenceType(value.plan, options);

// ---------------------------------------------------------------------------------------------
// Layout descriptors for the explicit materializers
// ---------------------------------------------------------------------------------------------

/**
 * A compact, JSON-serializable description of a value's runtime layout, walked by the generated
 * `toHost` / `fromHost`. A nominal is referenced by its declaration name, so a recursive type is
 * described once and no setup or call entry walks a value.
 *
 * - a string: `unit | bool | u8 | u32 | int | u64 | float | string` (scalars, never converted by
 *   `toHost`), or `id` for a resource handle or an opaque value (carried unchanged)
 * - `{t:'bytes'}`, `{t:'tuple', i}`, `{t:'list', e}`, `{t:'vector', e}`
 * - `{t:'rec', f:[[name, shape]...]}` a plain object of fields
 * - `{t:'sum', c:{[tag]: shape[]}}` a `{tag, items}` union
 * - `{t:'box', tag, r}` a nominal record boxed under `tag` around the record shape `r`
 * - `{t:'named', n}` a declaration, looked up by its name in the shape table
 */
export type ReferenceShape =
    | string
    | { readonly t: 'bytes' }
    | { readonly t: 'tuple'; readonly i: readonly ReferenceShape[] }
    | { readonly t: 'list' | 'vector'; readonly e: ReferenceShape }
    | { readonly t: 'rec'; readonly f: readonly (readonly [string, ReferenceShape])[] }
    | { readonly t: 'sum'; readonly c: { readonly [tag: string]: readonly ReferenceShape[] } }
    | { readonly t: 'box'; readonly tag: string; readonly r: ReferenceShape }
    | { readonly t: 'named'; readonly n: string };

export function referenceShape(plan: ReferenceTypePlan, names: ReferenceNames): ReferenceShape {
    switch (plan.kind) {
        case 'resource':
        case 'fn':
            return 'id';
        case 'bytes':
            return { t: 'bytes' };
        case 'tuple':
            return { t: 'tuple', i: plan.items.map((item) => referenceShape(item, names)) };
        case 'list':
        case 'vector':
            return { t: plan.kind, e: referenceShape(plan.element, names) };
        case 'record':
            return recordShape(plan.fields, names);
        case 'union':
            return sumShape(plan.cases, names);
        case 'named':
            return plan.declaration === 'opaque'
                ? 'id'
                : { t: 'named', n: nameOf(names, plan.fingerprint).name };
        default:
            return plan.kind;
    }
}

const recordShape = (
    fields: readonly ReferenceFieldPlan[],
    names: ReferenceNames,
): ReferenceShape => ({
    t: 'rec',
    f: fields.map((field) => [field.name, referenceShape(field.plan, names)] as const),
});

const sumShape = (cases: readonly ReferenceCasePlan[], names: ReferenceNames): ReferenceShape => ({
    t: 'sum',
    c: Object.fromEntries(
        cases.map((entry) => [entry.tag, entry.payload.map((item) => referenceShape(item, names))]),
    ),
});

/** The shape of each convertible declaration, keyed by its generated name. Opaque types are absent. */
export function referenceShapeTable(plan: ReferenceBoundaryPlan): Record<string, ReferenceShape> {
    const names = referenceNames(plan.declarations);
    const out: Record<string, ReferenceShape> = {};
    for (const declaration of plan.declarations) {
        const name = names.get(declaration.fingerprint)!.name;
        if (declaration.kind === 'record')
            out[name] = {
                t: 'box',
                tag: declaration.tag,
                r: recordShape(declaration.fields, names),
            };
        else if (declaration.kind === 'union') out[name] = sumShape(declaration.cases, names);
    }
    return out;
}
