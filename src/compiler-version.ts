// The version of what the compiler makes, for stores that outlive the process
// (docs/plans/aggressive-caching.md, Phases 5 to 7).
//
// A cache of what the compiler produced must never serve what another compiler would not. The
// in-memory caches live as long as one compiler, so they need nothing. A store on disk does, and
// `src/build-cache.ts` keys every native build by it. The version is a digest of the compiler's
// sources (`src/compiler-sources.ts`), so a change to any stage, the front end included, changes
// it with no constant to remember to bump, together with the version constant of each stage whose
// output a cache holds (those also key the in-memory caches, and name what changed).
import { statDigest } from './compiler-sources.ts';
import { EMIT_VERSION } from './emit-cache.ts';
import { LOWERING_VERSION, OPTIMIZER_VERSION } from './unit-cache.ts';

/** The compiler's version given its source digest: see `compilerVersionOf`. */
export const compilerVersionOf = (sources: string): string =>
    `src${sources}.lower${LOWERING_VERSION}.opt${OPTIMIZER_VERSION}.emit${EMIT_VERSION}`;

/** The running compiler: its sources as they are on disk now (a stat of each, not a read). */
export const COMPILER_VERSION = compilerVersionOf(statDigest());
