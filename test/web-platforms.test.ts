import { expect, it } from 'bun:test';
import { Glob } from 'bun';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
    collectBrowserPackages,
    generateHosts,
    generateViews,
    hostsOutputPath,
    viewsOutputPath,
} from '../scripts/bundle-browser-platforms.ts';
import { collectPlaygroundFiles } from '../scripts/bundle-playground-platforms.ts';
import { bundledPlaygroundFiles } from '../web/bundled-platform-files.ts';
import {
    bundledPlatformName,
    bundledPlatformProject,
    playgroundSourcePath,
    prepareBundledPlatform,
    selectedBundledPlatform,
} from '../web/bundled-platforms.ts';
import { browserPlatform, browserPlatformReducer } from '../web/browser-platforms.ts';
import { generatedBrowserHosts } from '../web/browser-platforms.generated.ts';
import { generatedBrowserViews } from '../web/browser-platform-views.generated.tsx';
import { consolePlatformReducer } from '../src/browser-platform.ts';
import { checkPlaygroundSource } from '../web/platform.ts';

it('embeds the current platform compiler inputs without host assets', () => {
    // Run `bun run web:platforms` after editing a bundled input.
    expect(bundledPlaygroundFiles).toEqual(collectPlaygroundFiles());
    expect(bundledPlaygroundFiles['/playground/platforms/demo-io/entry.lm']).toBeDefined();
    expect(
        bundledPlaygroundFiles['/playground/platforms/sqlite/platform/platform.json'],
    ).toBeDefined();
    expect(
        bundledPlaygroundFiles['/playground/platforms/restricted/platform/host/c/main.c'],
    ).toBeUndefined();
    expect(bundledPlaygroundFiles['/playground/bench/algorithms/validation.json']).toBeUndefined();
});

it('resolves local platform headers relative to their normalized virtual document paths', () => {
    const example = playgroundSourcePath('examples/platforms/restricted/cross/./restricted.lm');
    expect(example).toBe('/playground/platforms/restricted/cross/restricted.lm');
    expect(bundledPlatformName('../platform/', example)).toBe('restricted/platform');
    expect(bundledPlatformName('../../author-walkthrough/step2', example)).toBe(
        'author-walkthrough/step2',
    );
    expect(bundledPlatformName('../Platform', example)).toBeUndefined();
    expect(bundledPlatformName('../missing', example)).toBeUndefined();
    expect(bundledPlatformName('/playground/platforms/demo-io')).toBeUndefined();
    expect(playgroundSourcePath()).toBe('/playground/main.lm');
    expect(playgroundSourcePath('hello')).toBe('/playground/main.lm');
    expect(bundledPlatformName('./platforms/../platforms/demo-io')).toBe('demo-io');
});

it('finds benchmark platform inputs via the benchmark document path', () => {
    const path = playgroundSourcePath('benchmarks/mergesort.lm');
    expect(path).toBe('/playground/bench/algorithms/laminar/mergesort.lm');
    const name = selectedBundledPlatform('app { pf: platform "../platform" }', path);
    expect(name).toBe('bench/algorithms/platform');
    const project = bundledPlatformProject(name!);
    expect(project.config.path).toBe('/playground/bench/algorithms/platform/platform.json');
    expect(project.contract.path).toBe('/playground/bench/algorithms/platform/platform.lm');
});

it('checks a platform example with a sibling module outside the platform package', () => {
    const example = 'platforms/retained-values/apps/ledger/main.lm';
    const text = readFileSync(new URL(`../examples/${example}`, import.meta.url), 'utf8');
    const path = playgroundSourcePath(`examples/${example}`);
    const name = selectedBundledPlatform(text, path);
    expect(name).toBe('retained-values/platform');
    const { checked } = prepareBundledPlatform({ id: path, path, text }, name!);
    const sibling = '/playground/platforms/retained-values/apps/ledger/State.lm';
    expect(checked.graph.units.get(sibling)?.source).toEqual({
        id: sibling,
        path: sibling,
        text: bundledPlaygroundFiles[sibling],
    });
    expect(checked.diagnostics).toEqual([]);
});

it('selects any bundled platform, relative to the document path or custom main.lm', () => {
    const demo = 'app { pf: platform "./platforms/demo-io" }';
    const server = 'app { pf: platform "./platforms/demo-net" }';
    expect(selectedBundledPlatform(demo)).toBe('demo-io');
    expect(selectedBundledPlatform(server)).toBe('demo-net');
    expect(selectedBundledPlatform(server, playgroundSourcePath('examples/server.lm'))).toBe(
        'demo-net',
    );
    expect(selectedBundledPlatform('app { pf: platform "./platforms/missing" }')).toBeUndefined();
});

it('marks a bundled platform runnable only when the browser registry has its host', () => {
    const path = playgroundSourcePath('examples/server.lm');
    const text = readFileSync(new URL('../examples/server.lm', import.meta.url), 'utf8');
    const checked = checkPlaygroundSource(text, { path });
    expect(checked.hosted?.platform).toBe('local:demo-net');
    expect(browserPlatform(checked.hosted!.platform)).toBeUndefined();
    const demo = checkPlaygroundSource(
        readFileSync(new URL('../examples/mandelbrot.lm', import.meta.url), 'utf8'),
    );
    expect(browserPlatform(demo.hosted!.platform)).toBeDefined();
});

it('generates the browser registries from the platform packages on disk', () => {
    // Run `bun run web:platforms` after adding or moving a browser host.
    expect(readFileSync(hostsOutputPath, 'utf8')).toBe(generateHosts());
    expect(readFileSync(viewsOutputPath, 'utf8')).toBe(generateViews());

    const packages = collectBrowserPackages();
    const hostIds = packages.map((one) => one.id);
    expect(new Set(hostIds).size).toBe(hostIds.length);
    expect(generatedBrowserHosts.map((host) => host.id).sort()).toEqual([...hostIds].sort());
    for (const host of generatedBrowserHosts) {
        const found = packages.find((one) => one.id === host.id)!;
        expect(host.package).toBe(found.package);
        expect(browserPlatformReducer(host.id)).toBe(
            found.reducer ? host.reducer : consolePlatformReducer,
        );
        if (!found.reducer) expect(host.reducer).toBe(consolePlatformReducer);
    }
    expect(generatedBrowserViews.map((view) => view.id).sort()).toEqual(
        packages
            .filter((one) => one.view)
            .map((one) => one.id)
            .sort(),
    );
    for (const view of generatedBrowserViews) expect(view.View).toBeDefined();
});

it('keeps the worker-safe host closure free of React and of .tsx imports', () => {
    const root = join(import.meta.dir, '..');
    const scan = (pattern: string) =>
        Array.from(new Glob(pattern).scanSync({ cwd: root, onlyFiles: true }));
    const sources = [
        ...scan('examples/platforms/*/host/browser/host.ts'),
        ...scan('examples/platforms/*/host/browser/state.ts'),
        'src/browser-platform.ts',
        'web/browser-platforms.generated.ts',
    ];
    const visited = new Set<string>();
    const pending: string[] = [...sources];
    while (pending.length) {
        const file = pending.pop();
        if (file === undefined) break;
        if (visited.has(file)) continue;
        visited.add(file);
        const text = readFileSync(file, 'utf8');
        // Skip comment lines: a commented-out import is not one.
        const code = text.replace(/^\s*\/\/.*$/gm, '');
        for (const match of code.matchAll(/\bimport\b\s+(type\s+)?[^;]*?from\s*'([^']+)'/g)) {
            const [, typeOnly, specifier] = match;
            if (typeOnly) continue;
            expect(specifier, `${file} imports react at runtime`).not.toBe('react');
            expect(specifier, `${file} imports a .tsx module at runtime`).not.toMatch(/\.tsx$/);
            // Bare specifiers resolve to packages, not to files in the host closure.
            if (specifier.startsWith('.')) pending.push(join(dirname(file), specifier));
        }
    }
});
