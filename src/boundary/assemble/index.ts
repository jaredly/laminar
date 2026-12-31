// Stage-3 assembly surface: declaration validation, input materializers, artifact descriptions,
// assembly/emission, the deterministic assembly fingerprint and the runner.
export { defaultAssemblySection, validateAssemblyDeclaration } from './manifest.ts';
export {
    collidesWithReserved,
    executablePathForTriple,
    findPathCollisions,
    isPathProblem,
    isUnder,
    joinRelative,
    normalizeRelativePath,
    normalizeRootPath,
    parentDir,
    stageHostPath,
    stageModulePath,
} from './path.ts';
export type { PathCollision, PathProblem } from './path.ts';
export {
    collectFile,
    collectTree,
    diskInputMaterializer,
    inspectGoModule,
    InputMaterializationError,
    memoryInputMaterializer,
    scanCIncludes,
} from './inputs.ts';
export type {
    GoModuleInfo,
    GoRequirement,
    InputMaterializer,
    InputProblem,
    InputResult,
    MaterializedTree,
} from './inputs.ts';
export {
    ARTIFACT_FILE_NAME,
    ARTIFACT_SCHEMA_VERSION,
    parseArtifactDescription,
    serializeArtifactDescription,
} from './artifact.ts';
export type {
    ArtifactAndroidPackage,
    ArtifactAndroidTarget,
    ArtifactDescriptionV1,
    ArtifactExecution,
    ArtifactFileEntry,
    ArtifactFileRole,
    ArtifactKind,
    ArtifactRequirements,
    ArtifactState,
    ArtifactToolchainRequirement,
} from './artifact.ts';
export { assembleArtifact, writeEmittedArtifact, writeLibrarySourceArtifact } from './assemble.ts';
export type {
    AssemblyDiagnostic,
    AssemblyDiagnosticCategory,
    AssemblyFailure,
    AssemblyMode,
    AssemblyOptimization,
    AssemblyResult,
    AssemblySanitizer,
    BuildOptions,
    CachePolicy,
    CompletedArtifact,
    KnownToolchain,
    LibrarySourceFile,
    LibrarySourceOptions,
} from './assemble.ts';
export { createAssemblyDrivers } from '@/src/backend/boundary-assemble.ts';
export type {
    AssemblyBuildContext,
    AssemblyDriver,
    AssemblyDriverContext,
    AssemblyDrivers,
    AssemblyKindContext,
    AssemblyOutputContext,
    AssemblyStageContribution,
    AssemblyStageState,
    StagedEntry,
    ToolchainContribution,
    ToolchainDriverContext,
    ToolchainIdentity,
} from '@/src/backend/boundary-assemble.ts';
export { computeAssemblyFingerprint } from './fingerprint.ts';
export type { AssemblyFingerprintFile, AssemblyFingerprintInput } from './fingerprint.ts';
export {
    describeToolFailure,
    localToolchainResolver,
    runTool,
    sanitizeEnvironment,
    ToolchainError,
} from './toolchain.ts';
export type {
    EnvironmentProblem,
    ResolvedAndroidToolchain,
    ResolvedLibrary,
    ResolvedPkgConfig,
    ResolvedToolchain,
    SanitizedEnvironment,
    ToolRunResult,
    ToolchainRequest,
    ToolchainResolver,
} from './toolchain.ts';
export { runArtifact } from './runner.ts';
export type { ArtifactRunResult, RunArtifactOptions } from './runner.ts';
