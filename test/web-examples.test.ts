import { expect, it } from 'bun:test';
import { Glob } from 'bun';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
    createExampleCatalog,
    examplePlatformManifests,
    readExampleFile,
} from '../web/example-catalog.ts';
import { toModulePath } from '../src/module-path.ts';
import { parseSource } from '../src/parse.ts';
import { inspectSource } from '../web/inspect.ts';
import { checkPlaygroundSource } from '../web/platform.ts';
import { browserPlatform } from '../web/browser-platforms.ts';
import { checkBenchmarkSource } from '../bench/algorithms/platform-check.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { starterExamples } from '../web/starter-examples.ts';
import { generatedBrowserHosts } from '../web/browser-platforms.generated.ts';
import { bundledPlaygroundFiles } from '../web/bundled-platform-files.ts';

const files = (root: string, pattern: string) =>
    Object.fromEntries(
        [...new Glob(pattern).scanSync(fileURLToPath(new URL(root, import.meta.url)))]
            .map(toModulePath)
            .map((path) => [
                `${root}${path}`,
                readFileSync(new URL(`${root}${path}`, import.meta.url), 'utf8'),
            ]),
    );
const examples = files('../examples/', '**/*.lm');
const benchmarks = files('../bench/algorithms/laminar/', '**/*.lm');
const catalog = createExampleCatalog(
    examples,
    benchmarks,
    examplePlatformManifests(bundledPlaygroundFiles),
    new Set(generatedBrowserHosts.map(({ id }) => id)),
);
const benchmarkSamples = Object.values(catalog).filter((sample) => sample.group === 'Benchmarks');

it('keeps repository applications verbatim at stable picker IDs, even without a browser host', () => {
    for (const [path, source] of Object.entries(examples)) {
        if (path.split('/').includes('hostile')) continue;
        if (
            !parseSource(source).items.some(
                (item) => item.kind === 'valid' && item.value.type === 'app-header',
            )
        )
            continue;
        expect(catalog[path.slice(3)]?.source).toBe(source);
    }
    for (const filename of [
        'servers/server.lm',
        'programs/guess-my-number.lm',
        'language/unions.lm',
        'platforms/portable-cli/apps/hello.lm',
    ]) {
        expect(catalog[`examples/${filename}`]).toMatchObject({
            source: examples[`../examples/${filename}`],
            path: `/playground/${filename}`,
        });
    }
    expect(catalog.hello.path).toBe('/playground/main.lm');
    expect(Object.values(catalog).every((sample) => sample.filename.endsWith('.lm'))).toBe(true);
});

it('hides repository platform parts, imported modules and hostile fixtures from the picker', () => {
    for (const path of Object.keys(examples)) {
        if (path.split('/').includes('hostile')) expect(catalog[path.slice(3)]).toBeUndefined();
    }
    for (const filename of [
        'platforms/demo-io/platform.lm',
        'platforms/demo-io/Driver.lm',
        'platforms/demo-net/Console.lm',
        'platforms/demo-net/entry.lm',
        'platforms/restricted/cross/FsReport.lm',
        'platforms/restricted/cross/Report.lm',
        'platforms/tea-ui/apps/todo/Msg.lm',
    ]) {
        expect(examples[`../examples/${filename}`]).toBeDefined();
        expect(catalog[`examples/${filename}`]).toBeUndefined();
    }
});

it('classifies picker sources by parsed headers and entries, imports, and manifest paths', () => {
    const result = createExampleCatalog(
        {
            '../examples/sample/app.lm': 'app { pf: platform "./package" }\nimport ./lib/Wrapper',
            '../examples/sample/main.lm': 'import ./lib/Wrapper\nfn main() { () }',
            '../examples/sample/script.lm': 'import ./lib/Wrapper\n42',
            '../examples/sample/lib/Wrapper.lm': 'import Data\ntype Wrapper = Data',
            '../examples/sample/Data.lm': 'type Data = Int',
            '../examples/sample/lib/Unused.lm': 'import Missing\nfn helper() { () }',
            '../examples/sample/package/platform.lm': 'platform "local:sample"',
            '../examples/sample/package/requires.lm': 'requires {}',
            '../examples/sample/package/exposes.lm': 'exposes [Inventory]',
            '../examples/sample/package/Inventory.lm': 'type Inventory = Int',
            '../examples/sample/package/entry.lm': '()',
            '../examples/sample/package/demo/entry.lm': '42',
        },
        {},
        {
            '../examples/sample/package/platform.json': {
                modules: ['Inventory'],
                entries: ['platformRun'],
            },
        },
    );
    expect(Object.keys(result).slice(Object.keys(starterExamples).length)).toEqual([
        'examples/sample/app.lm',
        'examples/sample/main.lm',
        'examples/sample/package/demo/entry.lm',
        'examples/sample/script.lm',
    ]);
});

it('defaults only the pure teaching examples to Pure', () => {
    expect(catalog['examples/pure/1-plain-fns.lm'].pure).toBe(true);
    expect(catalog.hello.pure).toBe(false);
    expect(catalog['benchmarks/mergesort.lm'].pure).toBe(false);
});

it('lists the Asteroids and Todo project sources and their own platform inputs', () => {
    const asteroids = catalog['examples/platforms/game-2d/apps/asteroids.lm'];
    const todo = catalog['examples/platforms/tea-ui/apps/todo/main.lm'];
    expect(asteroids.appFiles[0]).toBe(asteroids.entryPath);
    expect(asteroids.appFiles).toContain('/playground/platforms/game-2d/apps/asteroids/Ship.lm');
    expect(asteroids.appFiles).toContain(
        '/playground/platforms/game-2d/apps/asteroids/Asteroid.lm',
    );
    expect(todo.appFiles).toEqual(
        ['main.lm', 'Item.lm', 'Model.lm', 'Msg.lm'].map(
            (file) => `/playground/platforms/tea-ui/apps/todo/${file}`,
        ),
    );
    for (const [example, owner, modules] of [
        [asteroids, 'game-2d', ['Draw.lm', 'Driver.lm', 'Input.lm']],
        [todo, 'tea-ui', ['Driver.lm', 'Node.lm', 'Snapshot.lm', 'Ui.lm']],
    ] as const) {
        const root = `/playground/platforms/${owner}/platform`;
        expect(example.platform).toMatchObject({
            name: owner,
            root,
            files: ['platform.lm', 'entry.lm', ...modules, 'platform.json'].map(
                (file) => `${root}/${file}`,
            ),
        });
        expect(example.group).toBe('Complex applications');
        for (const file of example.platform!.files)
            expect(catalog[`examples/${file.slice('/playground/'.length)}`]).toBeUndefined();
    }
    expect(asteroids.compileOnly).toBe(false);
    expect(todo.compileOnly).toBe(true);
    expect(readExampleFile(bundledPlaygroundFiles, asteroids, todo.appFiles[1])).toBeUndefined();
});

it('uses the entry root for transitive bare imports and walks each file once in a cycle', () => {
    const result = createExampleCatalog(
        {
            '../examples/sample/main.lm': 'import ./left/Value\nimport ./right/Value\n42',
            '../examples/sample/left/Value.lm': 'import Data\nimport Rng\ntype Value = Data',
            '../examples/sample/right/Value.lm': 'type Value = Int',
            '../examples/sample/Data.lm': 'import ./left/Value\ntype Data = Int',
            '../examples/sample/left/Data.lm': 'type Data = Float',
        },
        {},
    );
    const example = result['examples/sample/main.lm'];
    expect(example.appFiles).toEqual(
        ['main.lm', 'Data.lm', 'left/Value.lm', 'right/Value.lm'].map(
            (path) => `/playground/sample/${path}`,
        ),
    );
    expect(result['examples/sample/Data.lm']).toBeUndefined();
    expect(result['examples/sample/left/Value.lm']).toBeUndefined();
    expect(result['examples/sample/right/Value.lm']).toBeUndefined();
});

it('uses curated descriptions, then leading comments, then the catalog fallback', () => {
    const result = createExampleCatalog(
        {
            '../examples/a.lm': '//\n// ---\n/// A short lesson.\n42',
            '../examples/b.lm': '42\n// A trailing comment is not a description.',
            '../examples/programs/mandelbrot.lm': '// Replaced by a curated description.\n42',
        },
        {},
    );
    expect(result['examples/a.lm'].description).toBe('A short lesson.');
    expect(result['examples/b.lm'].description).toBe('An example Laminar program.');
    expect(result['examples/programs/mandelbrot.lm'].description).toContain('generated bitmap');
    expect(catalog['benchmarks/mergesort.lm'].description).toBe('Stable bottom-up mergesort');
});

it('has bundled text for every project source and uses the wrapped benchmark entry', () => {
    for (const [id, example] of Object.entries(catalog)) {
        const paths = [...example.appFiles, ...(example.platform?.files ?? [])];
        expect(new Set(paths).size).toBe(paths.length);
        for (const path of paths) {
            const source = readExampleFile(bundledPlaygroundFiles, example, path);
            expect(typeof source).toBe('string');
            if (id.includes('/'))
                expect(source?.replace(/\r\n?/g, '\n')).toBe(bundledPlaygroundFiles[path]);
        }
    }
    const benchmark = catalog['benchmarks/mergesort.lm'];
    expect(benchmark.platform?.name).toBe('bench-algorithms');
    expect(readExampleFile(bundledPlaygroundFiles, benchmark, benchmark.entryPath)).toContain(
        'CorpusReturned',
    );
});

it('discovers new nested examples and keeps duplicate basenames distinct in sorted order', () => {
    const result = createExampleCatalog(
        {
            '../examples/z/demo.lm': '2',
            '../examples/a/demo.lm': '1',
        },
        {},
    );
    expect(Object.keys(result).slice(Object.keys(starterExamples).length)).toEqual([
        'examples/a/demo.lm',
        'examples/z/demo.lm',
    ]);
    expect(result['examples/a/demo.lm'].source).toBe('1');
    expect(result['examples/z/demo.lm'].source).toBe('2');
});

it('includes each benchmark with shared I/O and a checked entry, excluding the helper itself', () => {
    expect(benchmarkSamples).toHaveLength(Object.keys(benchmarks).length - 1);
    expect(catalog['benchmarks/io.lm']).toBeUndefined();
    expect(catalog['benchmarks/mergesort.lm'].path).toBe(
        '/playground/bench/algorithms/laminar/mergesort.lm',
    );
    for (const sample of benchmarkSamples) {
        expect(sample.source).toContain('fn readInt()');
        expect(sample.source).toContain('CorpusReturned');
    }
});

for (const sample of benchmarkSamples)
    for (const backend of ['ts', 'c', 'go'] as const)
        it(`compiles benchmark ${sample.filename} with ${backend}, but it is not runnable`, () => {
            // The corpus reads input through its platform, which has no browser host: it checks
            // from the virtual project tree, and the registry marks it compile-only.
            const result = inspectSource(sample.source, backend, true, sample.path);
            expect(result.typed).toContain('typed-ir 1');
            expect(result.error ?? '').not.toContain('needs a platform');
            expect(result.error ?? '').not.toContain('import-loader-required');
            // The platform declares no entry roots (the harness wraps `main`), so only the
            // generic TypeScript emitter has code to show, as with the CLI's C and Go targets.
            if (backend === 'ts') {
                expect(result.error).toBeUndefined();
                expect(result.code).not.toBe('');
            }
            const checked = checkPlaygroundSource(sample.source, { path: sample.path });
            expect(checked.hosted).toBeDefined();
            expect(browserPlatform(checked.hosted!.platform)).toBeUndefined();
        }, 60_000);

it('runs the mergesort benchmark with line-based console input', () => {
    const lines = ['3', '1', '3', '1', '2'];
    const result = executeTypedProgram(
        checkBenchmarkSource(catalog['benchmarks/mergesort.lm'].source),
        {
            stdin: () => lines.shift()!,
            stdout: () => {},
        },
    );
    expect(result).toMatchObject({ kind: 'variant', name: 'CorpusReturned' });
    expect((result as { items: unknown[] }).items[0]).toEqual([
        [
            [1, 1],
            [2, 2],
            [3, 0],
        ],
        313665,
    ]);
    expect(lines).toHaveLength(0);
});

/** The playground's error for `source` at `path`, or '' when it loads without module errors. */
const loadError = (source: string, path: string) => {
    let message = '';
    try {
        checkPlaygroundSource(source, {
            path,
            typeErrors: 'defer',
            onTypeErrors: (errors) => {
                message += errors.render();
            },
        });
    } catch (error) {
        message += String(error);
    }
    return message;
};

it('hides an example that reaches a local module outside the examples, directly or through another example', () => {
    const result = createExampleCatalog(
        {
            '../examples/app/direct.lm': 'import ../../lib/Seq\nfn main() { () }',
            '../examples/app/Wrapped.lm': 'import ../../lib/Seq\ntype Wrapped := Int',
            '../examples/app/through.lm': 'import ./Wrapped\nfn main() { () }',
            '../examples/app/Item.lm': 'type Item := Int',
            '../examples/app/ok.lm': 'import ./Item\nfn main() { () }',
        },
        {},
    );
    expect(Object.keys(result).slice(Object.keys(starterExamples).length)).toEqual([
        'examples/app/ok.lm',
    ]);
});

it('does not offer the state example, whose library import the playground cannot load', () => {
    expect(catalog['examples/state/main.lm']).toBeUndefined();
    expect(loadError(examples['../examples/state/main.lm'], '/playground/state/main.lm')).toMatch(
        /Cannot find module \/lib\/state\/Seq\.lm/,
    );
});

it('every picker example loads in the playground without a missing module', () => {
    const failures = Object.values(catalog)
        .filter(
            (sample) => sample.entryPath !== '/playground/main.lm' && sample.group !== 'Benchmarks',
        )
        .map((sample) => [sample.path, loadError(sample.source, sample.path)])
        .filter(([, message]) => /Cannot find module/.test(message));
    expect(failures).toEqual([]);
}, 300_000);
