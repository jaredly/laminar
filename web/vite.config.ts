// The playground's generated browser registries (`web/browser-platforms.generated.ts`,
// `web/browser-platform-views.generated.tsx`) import platform glue from `examples/platforms/`,
// outside the `web/` root, so the dev server must be allowed to serve the repository.
// `@/` imports resolve from the repository root, mirroring the `paths` mapping in the root
// tsconfig.json.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { contentDigest } from '../src/compiler-sources.ts';
import { compilerVersionOf } from '../src/compiler-version.ts';

const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');

export default defineConfig({
    // The compiler this bundle is made of, which the precompiled item cache is made under
    // (`scripts/precompile-examples.ts` computes the same version): a cache of another compiler
    // is never read.
    define: {
        __LAMINAR_COMPILER_VERSION__: JSON.stringify(compilerVersionOf(contentDigest())),
    },
    resolve: {
        alias: { '@': root },
    },
    server: {
        fs: {
            allow: [root],
        },
    },
});
