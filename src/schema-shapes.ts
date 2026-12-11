// Checked schema shapes published through module interfaces, and the external (JavaScript)
// artifacts generated from them (docs/done/derive-schema-plan.md, stage 4).
//
// A shape is the same finite structure the generated Laminar codec checks; nominal nodes carry
// canonical type identities instead of source spellings, so a consumer can resolve nested
// schemas across module boundaries without seeing private representations.
import { stableHash } from './stable-hash.ts';
import type { SchemaDefault, SchemaShape, Scalar } from './frontend/schema-derive.ts';
import { schemaTransportVersion } from './frontend/schema-library.ts';

export { schemaTransportVersion };

export type CheckedSchemaShape =
    | { kind: 'scalar'; name: Scalar }
    | { kind: 'option'; inner: CheckedSchemaShape }
    | {
          kind: 'record';
          fields: {
              key: string;
              description?: string;
              default?: SchemaDefault;
              shape: CheckedSchemaShape;
          }[];
      }
    | { kind: 'enum'; cases: { name: string; description?: string }[] }
    | { kind: 'list'; item: CheckedSchemaShape }
    /** A union with a payload case; cases are sorted by name, payloads are positional. */
    | {
          kind: 'union';
          cases: { name: string; description?: string; payload: CheckedSchemaShape[] }[];
      }
    | { kind: 'nominal'; identity: string; name: string };

/** One authorized type's published schema shape. */
export type CheckedSchema = {
    name: string;
    description?: string;
    shape: CheckedSchemaShape;
};

/**
 * Bump when the external encoding or generated artifact shape changes. Version 4 adds recursive
 * types: a back-edge in a fingerprint is `{kind: 'rec', distance}` and a generated artifact names
 * the target of a back-edge. The fingerprint below
 * deliberately leaves out source paths and backend layouts: it keys portable artifacts, not
 * a particular build directory.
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
    const portable = (shape: CheckedSchemaShape, seen: readonly string[]): unknown => {
        switch (shape.kind) {
            case 'scalar':
            case 'enum':
                return shape;
            case 'option':
                return { kind: 'option', inner: portable(shape.inner, seen) };
            case 'list':
                return { kind: 'list', item: portable(shape.item, seen) };
            case 'union':
                return {
                    kind: 'union',
                    cases: shape.cases.map((one) => ({
                        name: one.name,
                        description: one.description ?? null,
                        payload: one.payload.map((item) => portable(item, seen)),
                    })),
                };
            case 'record':
                return {
                    kind: 'record',
                    fields: shape.fields.map((field) => ({
                        key: field.key,
                        description: field.description ?? null,
                        default: portableDefault(field.default),
                        shape: portable(field.shape, seen),
                    })),
                };
            case 'nominal': {
                // A back-edge to a type being walked is its distance up the path of nominals, so
                // the text depends only on structure, never on identities or traversal order.
                const at = seen.lastIndexOf(shape.identity);
                if (at >= 0) return { kind: 'rec', distance: seen.length - 1 - at };
                const target = shapes.get(shape.identity);
                if (!target) throw Error(`No checked schema is published for ${shape.identity}`);
                return {
                    kind: 'nominal',
                    name: target.name,
                    description: target.description ?? null,
                    shape: portable(target.shape, [...seen, shape.identity]),
                };
            }
        }
    };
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
): CheckedSchemaShape | undefined {
    switch (shape.kind) {
        case 'scalar':
            return shape;
        case 'option': {
            const inner = resolveSchemaShape(shape.inner, local, imported);
            return inner && { kind: 'option', inner };
        }
        case 'record': {
            const fields: {
                key: string;
                description?: string;
                default?: SchemaDefault;
                shape: CheckedSchemaShape;
            }[] = [];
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
            const cases: {
                name: string;
                description?: string;
                payload: CheckedSchemaShape[];
            }[] = [];
            for (const one of shape.cases) {
                const payload: CheckedSchemaShape[] = [];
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
