// Checked schema shapes published through module interfaces, and the external (JavaScript)
// artifacts generated from them (docs/plans/derive-schema-plan.md, stage 4).
//
// A shape is the same finite structure the generated Laminar codec checks; nominal nodes carry
// canonical type identities instead of source spellings, so a consumer can resolve nested
// schemas across module boundaries without seeing private representations.
import type { SchemaShape, Scalar } from './frontend/schema-derive.ts';

export type CheckedSchemaShape =
    | { kind: 'scalar'; name: Scalar }
    | { kind: 'option'; inner: CheckedSchemaShape }
    | {
          kind: 'record';
          fields: { key: string; description?: string; shape: CheckedSchemaShape }[];
      }
    | { kind: 'enum'; cases: { name: string; description?: string }[] }
    | { kind: 'nominal'; identity: string; name: string };

/** One authorized type's published schema shape. */
export type CheckedSchema = {
    name: string;
    description?: string;
    shape: CheckedSchemaShape;
};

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
            const fields: { key: string; description?: string; shape: CheckedSchemaShape }[] = [];
            for (const field of shape.fields) {
                const resolved = resolveSchemaShape(field.shape, local, imported);
                if (!resolved) return undefined;
                fields.push({
                    key: field.key,
                    ...(field.description !== undefined ? { description: field.description } : {}),
                    shape: resolved,
                });
            }
            return { kind: 'record', fields };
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
