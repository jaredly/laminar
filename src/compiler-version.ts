// The version of what the compiler makes, for stores that outlive the process
// (docs/plans/aggressive-caching.md, Phase 5).
//
// A cache of what the compiler produced must never serve what another compiler would not. The
// in-memory caches live as long as one compiler, so they need nothing. A store on disk does, and
// `src/build-cache.ts` keys every native build by it. It is made of the version constant of each
// stage whose output a cache holds: bump the stage's own constant when its output changes, and the
// compiler version, and so every key made with it, changes with it.
import { EMIT_VERSION } from './emit-cache.ts';
import { LOWERING_VERSION, OPTIMIZER_VERSION } from './unit-cache.ts';

/** Bump for a change to the compiler that no stage's constant says (the front end, say). */
export const COMPILER_REVISION = 1;

export const COMPILER_VERSION = `r${COMPILER_REVISION}.lower${LOWERING_VERSION}.opt${OPTIMIZER_VERSION}.emit${EMIT_VERSION}`;
