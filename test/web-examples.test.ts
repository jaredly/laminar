import { expect, it } from 'bun:test';
import { Glob } from 'bun';
import { readFileSync } from 'node:fs';
import { createExampleCatalog } from '../web/example-catalog.ts';
import { inspectSource } from '../web/inspect.ts';
import { platformOnlyMessage } from '../web/platform.ts';
import { checkBenchmarkSource } from '../bench/algorithms/platform-check.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { starterExamples } from '../web/starter-examples.ts';
import '../web/bundled-platform-files.ts';

const sources = (root: string) =>
    Object.fromEntries(
        [...new Glob('**/*.lm').scanSync(new URL(root, import.meta.url).pathname)].map((path) => [
            `${root}${path}`,
            readFileSync(new URL(`${root}${path}`, import.meta.url), 'utf8'),
        ]),
    );
const examples = sources('../examples/');
const benchmarks = sources('../bench/algorithms/laminar/');
const catalog = createExampleCatalog(examples, benchmarks);
const benchmarkSamples = Object.values(catalog).filter((sample) => sample.group === 'Benchmarks');

it('includes every repository .lm example verbatim and excludes generated files', () => {
    const entries = Object.values(catalog).filter((sample) => sample.group === 'Examples');
    expect(entries).toHaveLength(Object.keys(examples).length);
    for (const [path, source] of Object.entries(examples)) {
        expect(catalog[path.slice(3)]?.source).toBe(source);
    }
    expect(Object.values(catalog).every((sample) => sample.filename.endsWith('.lm'))).toBe(true);
});

it('explains why platform applications and modules cannot run in the playground', () => {
    // `demo-io` is hosted by the playground; other platforms still are not.
    expect(platformOnlyMessage(catalog['examples/guess-my-number.lm'].source)).toBeUndefined();
    expect(platformOnlyMessage(catalog['examples/server.lm'].source)).toContain('needs a platform');
    expect(platformOnlyMessage(catalog['examples/platforms/demo-io/platform.lm'].source)).toContain(
        'platform definition',
    );
    expect(platformOnlyMessage(catalog['examples/platforms/demo-io/Driver.lm'].source)).toContain(
        'module host',
    );
    expect(platformOnlyMessage(catalog['examples/unions.lm'].source)).toBeUndefined();
    expect(inspectSource(catalog['examples/server.lm'].source, 'c').error).toContain(
        'needs a platform',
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
    for (const sample of benchmarkSamples) {
        expect(sample.source).toContain('fn readInt()');
        expect(sample.source).toContain('CorpusReturned');
    }
});

for (const sample of benchmarkSamples)
    for (const backend of ['c', 'go'] as const)
        it(`classifies benchmark ${sample.filename} as platform-only with ${backend}`, () => {
            // The corpus reads input through its platform, so the playground cannot run it. It
            // still parses and is catalogued verbatim; inspection says which host is missing.
            expect(inspectSource(sample.source, backend).error).toContain('needs a platform');
            expect(platformOnlyMessage(sample.source)).toContain('needs a platform');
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
