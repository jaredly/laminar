// The version constant of each stage whose output a cache holds. They sit apart from the stages
// so that `compiler-version.ts`, which the build configuration loads, needs none of the compiler.

/** Bump when `lowerTypedUnit` changes what it makes of an elaboration. */
export const LOWERING_VERSION = 8;
/**
 * Bump when any optimizer pass changes what it makes of a unit, or the table of native
 * semantics it reads (`src/native-semantics.ts`) does.
 */
export const OPTIMIZER_VERSION = 4;
/**
 * Bump when any backend's output for the same optimized program and options changes. That output
 * includes `laminar:float-display`, which no cached program holds, so bump it for a change there too.
 */
export const EMIT_VERSION = 14;
