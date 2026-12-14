// Finds a Chromium for the real-browser gates (`test/platforms/wasm-direct-browser.test.ts`).
//
// Order: `PLAYWRIGHT_CHROMIUM_EXECUTABLE`, the Chromium `playwright-core install chromium` put in
// its cache, then a system Chrome/Chromium on the usual paths and `PATH`. A missing browser is
// reported as `UNAVAILABLE` with the places that were searched; a visible skip, never a pass. The
// dedicated CI job sets `LAMINAR_REQUIRE_BROWSER=1`, which turns the missing browser into a failure.
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

export type ChromiumLookup =
    | { readonly status: 'found'; readonly executable: string; readonly source: string }
    | { readonly status: 'UNAVAILABLE'; readonly reason: string };

const systemPaths = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
];
const pathNames = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];

export function findChromium(env: NodeJS.ProcessEnv = process.env): ChromiumLookup {
    const searched: string[] = [];
    const explicit = env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
    if (explicit) {
        if (existsSync(explicit))
            return {
                status: 'found',
                executable: explicit,
                source: 'PLAYWRIGHT_CHROMIUM_EXECUTABLE',
            };
        // An explicit request that cannot be honored is an error, not a fall-through.
        return {
            status: 'UNAVAILABLE',
            reason: `PLAYWRIGHT_CHROMIUM_EXECUTABLE=${explicit} does not exist`,
        };
    }
    try {
        const installed = chromium.executablePath();
        searched.push(installed);
        if (installed && existsSync(installed))
            return { status: 'found', executable: installed, source: 'playwright cache' };
    } catch {
        searched.push('playwright cache (no browser registry)');
    }
    for (const path of systemPaths) {
        searched.push(path);
        if (existsSync(path)) return { status: 'found', executable: path, source: 'system' };
    }
    for (const name of pathNames) {
        const found = Bun.which(name);
        searched.push(`PATH:${name}`);
        if (found) return { status: 'found', executable: found, source: 'PATH' };
    }
    return {
        status: 'UNAVAILABLE',
        reason: `no Chromium found (set PLAYWRIGHT_CHROMIUM_EXECUTABLE or run \`bunx playwright-core install chromium\`); searched ${searched.join(', ')}`,
    };
}
