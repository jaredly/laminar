// The playground's generated browser registries (`web/browser-platforms.generated.ts`,
// `web/browser-platform-views.generated.tsx`) import platform glue from `examples/platforms/`,
// outside the `web/` root, so the dev server must be allowed to serve the repository.
import { defineConfig } from 'vite';

export default defineConfig({
    server: {
        fs: {
            allow: [new URL('..', import.meta.url).pathname],
        },
    },
});
