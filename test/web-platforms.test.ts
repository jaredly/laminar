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
    playgroundMainPath,
    playgroundSourcePath,
    prepareBundledPlatform,
    registerBundledPlatform,
    selectedBundledPlatform,
} from '../web/bundled-platforms.ts';
import {
    browserPlatform,
    browserPlatformReducer,
    registerBrowserPlatform,
} from '../web/browser-platforms.ts';
import { generatedBrowserHosts } from '../web/browser-platforms.generated.ts';
import { generatedBrowserViews } from '../web/browser-platform-views.generated.tsx';
import { consolePlatformReducer } from '../src/browser-platform.ts';
import { checkPlaygroundSource, clearPlaygroundItemCache } from '../web/platform.ts';
import { countElaborations } from '../scripts/count-elaborations.ts';
import { CompileError } from './backend/checked-source.ts';
import { packages as composites } from './platforms/composite-wrap/files.ts';

/** The package `name` of a fixture set, as the bundle registers it: its files by relative path. */
const packageFiles = (name: string) =>
    Object.fromEntries(
        Object.entries(composites)
            .filter(([path]) => path.startsWith(`${name}/`))
            .map(([path, text]) => [path.slice(name.length + 1), text]),
    );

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

it('checks the SQLite CLI and REPL using the bundled database provider', () => {
    for (const [platform, app] of [
        ['sqlite', 'hello'],
        ['sqlite-repl', 'repl'],
    ]) {
        const example = `examples/platforms/${platform}/apps/${app}.lm`;
        const path = playgroundSourcePath(example);
        const source = readFileSync(join(import.meta.dir, '..', example), 'utf8');
        const prepared = prepareBundledPlatform(
            { id: path, path, text: source },
            `${platform}/platform`,
            {
                // These drivers have arguments supplied by their own hosts.
                entryCall: '',
            },
        );
        expect(prepared.reusedOperations).toEqual([
            expect.objectContaining({ alias: 'sql', ownerId: 'local:sqlite-core' }),
        ]);
        expect(prepared.reusedOperations[0]?.operations).toContainEqual({
            symbol: 'sqlDbExec',
            providerSymbol: 'dbExec',
        });
    }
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
    const nested = 'app { pf: platform "../platforms/demo-net" }';
    expect(selectedBundledPlatform(demo)).toBe('demo-io');
    expect(selectedBundledPlatform(server)).toBe('demo-net');
    expect(
        selectedBundledPlatform(nested, playgroundSourcePath('examples/servers/server.lm')),
    ).toBe('demo-net');
    expect(selectedBundledPlatform('app { pf: platform "./platforms/missing" }')).toBeUndefined();
});

it('marks a bundled platform runnable only when the browser registry has its host', () => {
    const path = playgroundSourcePath('examples/servers/server.lm');
    const text = readFileSync(new URL('../examples/servers/server.lm', import.meta.url), 'utf8');
    const checked = checkPlaygroundSource(text, { path });
    expect(checked.hosted?.platform).toBe('local:demo-net');
    expect(browserPlatform(checked.hosted!.platform)).toBeUndefined();
    const demo = checkPlaygroundSource(
        readFileSync(new URL('../examples/programs/mandelbrot.lm', import.meta.url), 'utf8'),
        { path: playgroundSourcePath('examples/programs/mandelbrot.lm') },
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

// --- Profile and entry selection (phase 4) -----------------------------------------------------

/** A package with only a `ts-browser` adapter: a browser-only platform like image-draw. */
function browserOnlyFiles(id: string) {
    return {
        'platform.json': JSON.stringify({
            schemaVersion: 2,
            id,
            modules: [],
            entries: ['boot'],
            adapters: {
                'ts-browser': {},
            },
        }),
        'platform.lm': `platform "${id}"\nrequires { main :: () => Int }\nexposes []\n`,
        'entry.lm': 'fn boot(): Int { main() }\n',
    };
}

const hostedBrowserOnlyId = 'local:hosted-browser-only';
const plainBrowserOnlyId = 'local:plain-browser-only';
registerBundledPlatform('hosted-browser-only', browserOnlyFiles(hostedBrowserOnlyId));
registerBundledPlatform('plain-browser-only', browserOnlyFiles(plainBrowserOnlyId));
registerBrowserPlatform({
    id: hostedBrowserOnlyId,
    createHost: () => ({}),
    // A view supplies the run's input; with no arguments (an editor check) it is harmless.
    entryCall: (args) => `configured(${typeof args === 'number' ? args : 0})`,
});

const browserOnlyApp = (platform: string) => `app { pf: platform "./platforms/${platform}" }
fn main(): Int { 0 }
fn configured(n: Int): Int { n }
`;

const preparedRootText = (
    checked: ReturnType<typeof checkPlaygroundSource>,
    path = playgroundMainPath,
) => {
    if (typeof checked.sources === 'string') throw new Error('expected a platform project');
    return checked.sources.get(path).text;
};

it('defaults a browser-only platform to ts-browser and appends a supplied entry call', () => {
    const source = browserOnlyApp('hosted-browser-only');
    // Without a supplied call the root stays entry-free: its entries[0] need not be zero-argument.
    const plain = prepareBundledPlatform(
        { id: playgroundMainPath, path: playgroundMainPath, text: source },
        'hosted-browser-only',
    );
    expect(plain.adapter.profile).toBe('ts-browser');
    expect(plain.entry).toBe(false);
    // The link defines `boot`, but no call line is appended.
    expect(/\nboot\(\)\n/.test(plain.root.text)).toBe(false);

    const checked = checkPlaygroundSource(source, { args: 7 });
    expect(checked.diagnostics).toEqual([]);
    expect(checked.hosted?.platform).toBe(hostedBrowserOnlyId);
    expect(checked.linkedEntry).toBe(true);
    // The registered browser host replaced the default call with the view's arguments.
    expect(preparedRootText(checked)).toContain('configured(7)');
    expect(preparedRootText(checked)).not.toContain('configured(0)');
    expect(browserPlatform(hostedBrowserOnlyId)?.entryCall?.(7)).toBe('configured(7)');

    // An editor check or proposal supplies no arguments and gets the harmless empty call.
    const empty = checkPlaygroundSource(source);
    expect(preparedRootText(empty)).toContain('configured(0)');
});

it('leaves a ts-browser platform entry-free when no browser host supplies a call', () => {
    const source = browserOnlyApp('plain-browser-only');
    const project = prepareBundledPlatform(
        { id: playgroundMainPath, path: playgroundMainPath, text: source },
        'plain-browser-only',
    );
    expect(project.adapter.profile).toBe('ts-browser');
    expect(project.entry).toBe(false);
    expect(/\nconfigured\(\d+\)\n/.test(project.root.text)).toBe(false);

    const checked = checkPlaygroundSource(source, { args: 7 });
    expect(checked.diagnostics).toEqual([]);
    expect(checked.hosted?.platform).toBe(plainBrowserOnlyId);
    expect(checked.linkedEntry).toBe(false);
    expect(browserPlatform(plainBrowserOnlyId)).toBeUndefined();
    expect(/\nconfigured\(\d+\)\n/.test(preparedRootText(checked))).toBe(false);
});

it('keeps linking the default ts-node entry call, and a supplied call replaces it', () => {
    const source = {
        id: playgroundMainPath,
        path: playgroundMainPath,
        text: `app { pf: platform "./platforms/demo-io" }
import pf.Console
fn main() {
    Console.print("x")
}
fn wrapped() {
    try { main() } catch { IoError(_) -> () }
}
`,
    };
    const project = prepareBundledPlatform(source, 'demo-io');
    expect(project.adapter.profile).toBe('ts-node');
    expect(project.entry).toBe(true);
    expect(project.root.text).toContain('platformRun()');

    const replaced = prepareBundledPlatform(source, 'demo-io', { entryCall: 'wrapped()' });
    expect(replaced.entry).toBe(true);
    // The supplied call replaces the default: the link's own `platformRun()` is not repeated.
    expect(replaced.root.text.match(/platformRun\(\)/g)).toHaveLength(1);
    expect(replaced.root.text.endsWith('wrapped()\n')).toBe(true);
});

it('checks a platform app without re-elaborating dependencies for the requirement check', () => {
    // Requirements are compared on the checked root against the real pass's interfaces. Before
    // that, every value requirement re-elaborated all dependencies (292 elaborations for draw.lm,
    // now ~153, plus the compiler-supplied Json library that Schema imports: ~320).
    const source = readFileSync(
        join(import.meta.dir, '../examples/platforms/hello-cli/draw.lm'),
        'utf8',
    );
    const { value, elaborations } = countElaborations(() =>
        checkPlaygroundSource(source, {
            path: '/playground/platforms/hello-cli/draw.lm',
            typeErrors: 'strict',
        }),
    );
    expect(value.diagnostics).toEqual([]);
    expect(elaborations).toBeLessThan(400);
});

const drawPath = '/playground/platforms/hello-cli/draw.lm';
const drawSource = readFileSync(
    join(import.meta.dir, '../examples/platforms/hello-cli/draw.lm'),
    'utf8',
);

/** One check with the playground's dependency cache either empty (uncached) or as left by earlier checks. */
function checkCounted(source: string, path: string, typeErrors: 'strict' | 'defer', cold: boolean) {
    if (cold) clearPlaygroundItemCache();
    return countElaborations(() => checkPlaygroundSource(source, { path, typeErrors }));
}

for (const typeErrors of ['strict', 'defer'] as const) {
    it(`checks draw.lm from the dependency cache exactly as an uncached check (${typeErrors})`, () => {
        const uncached = checkCounted(drawSource, drawPath, typeErrors, true);
        const first = checkCounted(drawSource, drawPath, typeErrors, false);
        const second = checkCounted(drawSource, drawPath, typeErrors, false);
        expect(first.value.diagnostics).toEqual(uncached.value.diagnostics);
        expect(second.value.diagnostics).toEqual(uncached.value.diagnostics);
        expect(second.value.program).toEqual(uncached.value.program);
        expect(second.value.hosted).toEqual(uncached.value.hosted);
        expect(second.value.schemas).toEqual(uncached.value.schemas);
        expect(second.value.sources).toEqual(uncached.value.sources);
        expect(second.value.items).toEqual(uncached.value.items);
        // The warm check elaborates the document only; the cold check elaborates the platform too.
        expect(second.elaborations).toBeLessThan(uncached.elaborations / 2);
    });
}

it('reports an edited root that uses a name its import does not provide, cached or not', () => {
    const broken = drawSource.replace('Canvas.putPixel(', 'Canvas.putPixelMissing(');
    expect(broken).not.toBe(drawSource);
    const failure = (cold: boolean) => {
        try {
            checkCounted(broken, drawPath, 'strict', cold);
        } catch (error) {
            return error instanceof CompileError ? error.render() : String(error);
        }
        return undefined;
    };
    // Warm the cache with the good document first, so the root alone must fail.
    checkCounted(drawSource, drawPath, 'strict', true);
    const warm = failure(false);
    expect(warm).toContain('putPixelMissing');
    expect(warm).toEqual(failure(true));
});

it('checks a platform with runtime slots (demo-net) the same from the cache as uncached', () => {
    const path = playgroundSourcePath('examples/servers/server.lm');
    const text = readFileSync(new URL('../examples/servers/server.lm', import.meta.url), 'utf8');
    const uncached = checkCounted(text, path, 'strict', true);
    const first = checkCounted(text, path, 'strict', false);
    const second = checkCounted(text, path, 'strict', false);
    expect(uncached.value.diagnostics).toEqual([]);
    for (const warm of [first, second]) {
        expect(warm.value.diagnostics).toEqual(uncached.value.diagnostics);
        expect(warm.value.program).toEqual(uncached.value.program);
        expect(warm.value.hosted).toEqual(uncached.value.hosted);
        expect(warm.value.schemas).toEqual(uncached.value.schemas);
    }
});

it('checks a composite of bundled platforms, loading the packages it uses from the bundle', () => {
    // Test-only packages: the playground's visible examples are unchanged.
    registerBundledPlatform('kv', packageFiles('kv'));
    registerBundledPlatform('store', packageFiles('store'));
    const text = `app { pf: platform "./platforms/store" }
import pf.Log
import pf.Store

main :: (mut ~Store) ={Store.Error, !Log.Write}> ()
fn main(mut ~store) {
    Log.line("start")
}
`;
    const { checked } = prepareBundledPlatform(
        { id: playgroundMainPath, path: playgroundMainPath, text },
        'store',
    );
    expect(checked.diagnostics).toEqual([]);
    // The dependency's module is in the graph, under the package that declares it.
    expect(checked.graph.units.has('package/local%3Akv/Db.lm')).toBe(true);
});
