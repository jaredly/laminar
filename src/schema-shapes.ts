// Compatibility re-export: the canonical schema spec lives in src/schema/spec.ts
// (docs/plans/schema-spec-unification.md, phase 3). Existing imports from this module keep
// working during the transition.
export {
    collectSchemaShapes,
    expandSchemaSpec,
    resolveSchemaShape,
    schemaEncodingVersion,
    schemaFingerprint,
    schemaTransportVersion,
    schemaScalars,
    visitSchemaSpec,
} from './schema/spec.ts';
export type {
    CheckedSchema,
    CheckedSchemaShape,
    ExpandedSchemaSpec,
    SchemaDefault,
    SchemaEnumCase,
    SchemaEnumSpec,
    SchemaFieldSpec,
    SchemaListSpec,
    SchemaNominalSpec,
    SchemaOptionSpec,
    SchemaRecordSpec,
    SchemaScalarSpec,
    SchemaSpec,
    SchemaSpecVisitor,
    SchemaUnionCase,
    SchemaUnionSpec,
    Scalar,
} from './schema/spec.ts';
