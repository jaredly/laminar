// The compiler this bundle was built from. `vite.config.ts` defines the constant from a digest of
// the compiler's sources (`src/compiler-sources.ts`), the same version the precompiled item cache
// is made under, so a cache is only used by the compiler that made it. Outside a vite build (the
// tests, the scripts) it is empty and the caches in use are not shared with anything.
declare const __LAMINAR_COMPILER_VERSION__: string | undefined;

export const compilerBuildVersion: string =
    typeof __LAMINAR_COMPILER_VERSION__ === 'string' ? __LAMINAR_COMPILER_VERSION__ : '';
