// The canonical schema spec published through module interfaces, and the external (JavaScript)
// artifacts generated from it (docs/done/derive-schema-plan.md, stage 4;
// docs/plans/schema-spec-unification.md, phase 3).
//
// `SchemaSpec` is the one structural description of every schema node kind. Nominal nodes carry
// canonical type identities instead of source spellings, so a consumer can resolve nested
// schemas across module boundaries without seeing private representations. The frontend's
// placeholder-bearing `SchemaShape` is converted once through `resolveSchemaShape`; consumers
// (fingerprinting, declarations and recursion expansion) walk the result with `visitSchemaSpec`.
import { stableHash } from '../stable-hash.ts';
import type { SchemaShape } from '../frontend/schema-derive.ts';
import { schemaTransportVersion } from '../frontend/schema-library.ts';

export { schemaTransportVersion };

/** The scalar types a schema can name. */
export type Scalar = 'Bool' | 'String' | 'U8' | 'U32' | 'Int' | 'U64' | 'Float';
export const schemaScalars: ReadonlySet<Scalar> = new Set<Scalar>([
    'Bool',
    'String',
    'U8',
    'U32',
    'Int',
    'U64',
    'Float',
]);

/**
 * A checked field default in the subset a schema can describe: its shape is resolved, so it
 * names no local spellings and can be published, fingerprinted and encoded without the
 * declaring module. Integers keep their exact digit text and floats keep signed zero.
 */
export type SchemaDefault =
    | { kind: 'bool'; value: boolean }
    | { kind: 'string'; value: string }
    | { kind: 'int'; text: string; scalar: string }
    | { kind: 'float'; value: number }
    | { kind: 'option'; value: SchemaDefault | null }
    | { kind: 'record'; fields: { key: string; value: SchemaDefault }[] }
    | { kind: 'enum'; name: string };

export type SchemaScalarSpec = { kind: 'scalar'; name: Scalar };
export type SchemaOptionSpec = { kind: 'option'; inner: SchemaSpec };
/** One record field's spec, documentation comment and declared default, if any. */
export type SchemaFieldSpec = {
    key: string;
    description?: string;
    default?: SchemaDefault;
    shape: SchemaSpec;
};
export type SchemaRecordSpec = { kind: 'record'; fields: SchemaFieldSpec[] };
export type SchemaEnumCase = { name: string; description?: string };
export type SchemaEnumSpec = { kind: 'enum'; cases: SchemaEnumCase[] };
export type SchemaListSpec = { kind: 'list'; item: SchemaSpec };
/** A union with at least one payload case; cases are sorted by name, payloads are positional. */
export type SchemaUnionCase = { name: string; description?: string; payload: SchemaSpec[] };
export type SchemaUnionSpec = { kind: 'union'; cases: SchemaUnionCase[] };
export type SchemaNominalSpec = { kind: 'nominal'; identity: string; name: string };

/** The canonical structural schema node. */
export type SchemaSpec =
    | SchemaScalarSpec
    | SchemaOptionSpec
    | SchemaRecordSpec
    | SchemaEnumSpec
    | SchemaListSpec
    | SchemaUnionSpec
    | SchemaNominalSpec;

/** Published name during the transition; `SchemaSpec` is the canonical name. */
export type CheckedSchemaShape = SchemaSpec;

/** One authorized type's published schema spec. */
export type CheckedSchema = {
    name: string;
    description?: string;
    shape: SchemaSpec;
};

/**
 * A schema node whose nominal references have been expanded in place. `rec` lists the identities
 * a back-edge to this node names.
 */
export type ExpandedSchemaSpec = SchemaSpec & { rec?: string[] };

/**
 * The one exhaustive traversal of a schema spec. Every node kind is handled in exactly one
 * switch; consumers decide how to recurse (or whether to, for a back-edge) through `walk`.
 */
export type SchemaSpecVisitor<R> = {
    scalar: (node: SchemaScalarSpec) => R;
    enum: (node: SchemaEnumSpec) => R;
    option: (node: SchemaOptionSpec, walk: (child: SchemaSpec) => R) => R;
    record: (node: SchemaRecordSpec, walk: (child: SchemaSpec) => R) => R;
    list: (node: SchemaListSpec, walk: (child: SchemaSpec) => R) => R;
    union: (node: SchemaUnionSpec, walk: (child: SchemaSpec) => R) => R;
    nominal: (node: SchemaNominalSpec, walk: (child: SchemaSpec) => R) => R;
};

const unreachable = (node: never): never => {
    throw Error(`Unknown schema kind: ${String((node as { kind?: unknown }).kind)}`);
};

export function visitSchemaSpec<R>(spec: SchemaSpec, visitor: SchemaSpecVisitor<R>): R {
    const walk = (child: SchemaSpec): R => visitSchemaSpec(child, visitor);
    switch (spec.kind) {
        case 'scalar':
            return visitor.scalar(spec);
        case 'enum':
            return visitor.enum(spec);
        case 'option':
            return visitor.option(spec, walk);
        case 'record':
            return visitor.record(spec, walk);
        case 'list':
            return visitor.list(spec, walk);
        case 'union':
            return visitor.union(spec, walk);
        case 'nominal':
            return visitor.nominal(spec, walk);
        default:
            return unreachable(spec);
    }
}

/**
 * Bump when the external encoding or generated artifact shape changes. Version 4 adds recursive
 * types: a back-edge in a fingerprint is `{kind: 'rec', distance}` and a generated artifact names
 * the target of a back-edge. The fingerprint below deliberately leaves out source paths and
 * backend layouts: it keys portable artifacts, not a particular build directory.
 */
export const schemaEncodingVersion = 4;

/** A default as stable JSON, keeping signed zero distinct from zero. */
const portableDefault = (value: SchemaDefault | undefined): unknown => {
    if (value === undefined) return null;
    switch (value.kind) {
        case 'float':
            return { kind: 'float', value: Object.is(value.value, -0) ? '-0' : value.value };
        case 'option':
            return {
                kind: 'option',
                value: value.value === null ? null : portableDefault(value.value),
            };
        case 'record':
            return {
                kind: 'record',
                fields: value.fields.map((field) => ({
                    key: field.key,
                    value: portableDefault(field.value),
                })),
            };
        default:
            return value;
    }
};

/** Every published shape, keyed by canonical identity. */
export function collectSchemaShapes(
    interfaces: Iterable<{ schemaShapes: ReadonlyMap<string, CheckedSchema> }>,
): Map<string, CheckedSchema> {
    const shapes = new Map<string, CheckedSchema>();
    for (const iface of interfaces)
        for (const [identity, schema] of iface.schemaShapes) shapes.set(identity, schema);
    return shapes;
}

/**
 * Expand a published schema into a finite view: the first expansion of a nominal on the path is
 * inlined, a nominal met again below it stays a reference (`kind: 'nominal'`), and the expansion
 * that a reference points at is labelled with `rec`, the identities it stands for. A type with
 * no cycle has no reference and no label, so its artifact is unchanged.
 */
export function expandSchemaSpec(
    identity: string,
    shapes: ReadonlyMap<string, CheckedSchema>,
): ExpandedSchemaSpec {
    const root = shapes.get(identity);
    if (!root) throw Error(`No checked schema is published for ${identity}`);
    // A back-edge to a type being walked is counted so the expansion it targets can be labelled.
    const backEdges = new Map<string, number>();
    const expand = (shape: SchemaSpec, seen: readonly string[]): ExpandedSchemaSpec =>
        visitSchemaSpec<ExpandedSchemaSpec>(shape, {
            scalar: (node) => node,
            enum: (node) => node,
            option: (node, walk) => ({ kind: 'option', inner: walk(node.inner) }),
            list: (node, walk) => ({ kind: 'list', item: walk(node.item) }),
            union: (node, walk) => ({
                kind: 'union',
                cases: node.cases.map((one) => ({
                    name: one.name,
                    ...(one.description !== undefined ? { description: one.description } : {}),
                    payload: one.payload.map((item) => walk(item)),
                })),
            }),
            record: (node, walk) => ({
                kind: 'record',
                fields: node.fields.map((field) => ({
                    key: field.key,
                    ...(field.description !== undefined ? { description: field.description } : {}),
                    ...(field.default !== undefined ? { default: field.default } : {}),
                    shape: walk(field.shape),
                })),
            }),
            nominal: (node) => {
                if (seen.includes(node.identity)) {
                    backEdges.set(node.identity, (backEdges.get(node.identity) ?? 0) + 1);
                    return node;
                }
                const target = shapes.get(node.identity);
                if (!target) throw Error(`No checked schema is published for ${node.identity}`);
                const before = backEdges.get(node.identity) ?? 0;
                const expanded = expand(target.shape, [...seen, node.identity]);
                if ((backEdges.get(node.identity) ?? 0) === before) return expanded;
                // This expansion is the target of a back-edge. Another nominal that wraps it may
                // share the node, so a label is a list.
                return { ...expanded, rec: [...(expanded.rec ?? []), node.identity] };
            },
        });
    const expanded = expand(root.shape, [identity]);
    // The root is an expansion like any other: a back-edge to it labels it.
    return (backEdges.get(identity) ?? 0) > 0
        ? { ...expanded, rec: [...(expanded.rec ?? []), identity] }
        : expanded;
}

/**
 * A stable fingerprint of one published schema. It follows nominal references (a reference back
 * to a type being walked is written as `rec` and its distance up the path) and covers
 * ordered structure, keys, enum cases and descriptions, so a description-only change still
 * invalidates generated help and forms. Source paths are not part of it: the same public
 * shape has the same fingerprint wherever it is checked. A build that also caches codec or
 * owner-conversion code must key that code separately.
 */
export function schemaFingerprint(
    identity: string,
    shapes: ReadonlyMap<string, CheckedSchema>,
    options: { transportVersion?: number } = {},
): string {
    const portable = (shape: SchemaSpec, seen: readonly string[]): unknown =>
        visitSchemaSpec<unknown>(shape, {
            scalar: (node) => node,
            enum: (node) => node,
            option: (node, walk) => ({ kind: 'option', inner: walk(node.inner) }),
            list: (node, walk) => ({ kind: 'list', item: walk(node.item) }),
            union: (node, walk) => ({
                kind: 'union',
                cases: node.cases.map((one) => ({
                    name: one.name,
                    description: one.description ?? null,
                    payload: one.payload.map((item) => walk(item)),
                })),
            }),
            record: (node, walk) => ({
                kind: 'record',
                fields: node.fields.map((field) => ({
                    key: field.key,
                    description: field.description ?? null,
                    default: portableDefault(field.default),
                    shape: walk(field.shape),
                })),
            }),
            nominal: (node) => {
                // A back-edge to a type being walked is its distance up the path of nominals, so
                // the text depends only on structure, never on identities or traversal order.
                const at = seen.lastIndexOf(node.identity);
                if (at >= 0) return { kind: 'rec', distance: seen.length - 1 - at };
                const target = shapes.get(node.identity);
                if (!target) throw Error(`No checked schema is published for ${node.identity}`);
                return {
                    kind: 'nominal',
                    name: target.name,
                    description: target.description ?? null,
                    shape: portable(target.shape, [...seen, node.identity]),
                };
            },
        });
    const root = shapes.get(identity);
    if (!root) throw Error(`No checked schema is published for ${identity}`);
    return stableHash(
        JSON.stringify({
            generator: schemaEncodingVersion,
            transport: options.transportVersion ?? schemaTransportVersion,
            name: root.name,
            description: root.description ?? null,
            shape: portable(root.shape, [identity]),
        }),
    );
}

/** Rewrite the source-level references of a generated shape as canonical identities. */
export function resolveSchemaShape(
    shape: SchemaShape,
    local: (name: string) => string | undefined,
    imported: (placeholder: string) => string | undefined,
): SchemaSpec | undefined {
    switch (shape.kind) {
        case 'scalar':
            return shape;
        case 'option': {
            const inner = resolveSchemaShape(shape.inner, local, imported);
            return inner && { kind: 'option', inner };
        }
        case 'record': {
            const fields: SchemaFieldSpec[] = [];
            for (const field of shape.fields) {
                const resolved = resolveSchemaShape(field.shape, local, imported);
                if (!resolved) return undefined;
                fields.push({
                    key: field.key,
                    ...(field.description !== undefined ? { description: field.description } : {}),
                    ...(field.default !== undefined ? { default: field.default } : {}),
                    shape: resolved,
                });
            }
            return { kind: 'record', fields };
        }
        case 'list': {
            const item = resolveSchemaShape(shape.item, local, imported);
            return item && { kind: 'list', item };
        }
        case 'union': {
            const cases: SchemaUnionCase[] = [];
            for (const one of shape.cases) {
                const payload: SchemaSpec[] = [];
                for (const item of one.payload) {
                    const resolved = resolveSchemaShape(item, local, imported);
                    if (!resolved) return undefined;
                    payload.push(resolved);
                }
                cases.push({
                    name: one.name,
                    ...(one.description !== undefined ? { description: one.description } : {}),
                    payload,
                });
            }
            return { kind: 'union', cases };
        }
        case 'enum':
            return {
                kind: 'enum',
                cases: shape.cases.map((one) => ({
                    name: one.name,
                    ...(one.description !== undefined ? { description: one.description } : {}),
                })),
            };
        case 'nominal': {
            const identity =
                shape.ref.kind === 'local'
                    ? local(shape.ref.name)
                    : imported(shape.ref.placeholder);
            return identity === undefined
                ? undefined
                : { kind: 'nominal', identity, name: shape.name };
        }
    }
}
