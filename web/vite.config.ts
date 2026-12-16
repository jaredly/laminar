// The playground's generated browser registries (`web/browser-platforms.generated.ts`,
// `web/browser-platform-views.generated.tsx`) import platform glue from `examples/platforms/`,
// outside the `web/` root, so the dev server must be allowed to serve the repository.
// `@/` imports resolve from the repository root, mirroring the `paths` mapping in the root
// tsconfig.json.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');

export default defineConfig({
    resolve: {
        alias: { '@': root },
    },
    server: {
        fs: {
            allow: [root],
        },
    },
});
