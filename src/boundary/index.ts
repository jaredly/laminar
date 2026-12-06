// Public surface of stage 1: the internal boundary input API and its validator. Later stages add
// `emitBoundary` and `assembleArtifact`; nothing here generates or assembles code yet.
//
// `sealValidatedBoundary` is deliberately not exported: the branded `ValidatedBoundary` type is
// constructible only by `validateBoundary`.
export type {
    AssemblyAsset,
    AssemblyFile,
    AssemblyInput,
    BindingFileInput,
    BindingFileV1,
    BindingLocation,
    BoundaryConventions,
    BoundaryDiagnostic,
    BoundaryLanguagePolicy,
    BoundaryProfile,
    BoundarySpec,
    CheckedProgram,
    ErrorCase,
    ErrorRow,
    ExportBindingV1,
    FatalCode,
    HostedBindingV1,
    HostedOperationInput,
    LifecycleState,
    OutcomeStatus,
    OwnershipModel,
    ParameterOwnership,
    ResolvedBinding,
    ResolvedBindings,
    SourceMark,
    ValidatedBoundary,
    ValidatedOperation,
    ValidatedWrapper,
    Validation,
    WireShape,
    WireSignature,
    WireTypeGraph,
    WireTypeId,
    WireTypeNode,
    WrapperExportInput,
} from './types.ts';
export {
    BINDING_SCHEMA_VERSION,
    BOUNDARY_CONVENTIONS,
    DEFAULT_GENERATOR_VERSION,
    DEFAULT_SUSPENDING_EFFECTS,
    ERROR_CASE_DISCRIMINATOR_BASE,
    FATAL_CODES,
    LIFECYCLE_STATES,
    OUTCOME_STATUS,
    SUPPORTED_ABI_VERSION,
} from './types.ts';
export { validateBoundary } from './validate.ts';
export { emitBoundary } from './emit/index.ts';
export type {
    AssemblyRecipe,
    EmitOptions,
    EmittedBoundary,
    EmittedFile,
    EmittedFileInventoryEntry,
    EmittedFileRole,
    GeneratedInputFingerprint,
    RecipeGeneratedInput,
    RecipeSourceRoot,
} from './emit/index.ts';
export {
    canonicalJson,
    canonicalEffects,
    compareCodePoints,
    encodeFloat,
    encodeInteger,
    float64Bits,
    abiFingerprint,
} from './fingerprint.ts';
export {
    backendForProfile,
    parseBindingFile,
    resolveBindings,
    symbolProblem,
    validateBindingFile,
} from './bindings.ts';
export { buildBoundaryFixture, FixtureError } from './fixture.ts';
export type {
    BoundaryFixture,
    BuildBoundaryFixtureInput,
    FixtureExport,
    FixtureOperation,
} from './fixture.ts';
export { checkSignature, describe as describePath } from './transfer.ts';
export type { SignatureCheck, SignatureRole, TransferPolicy } from './transfer.ts';
