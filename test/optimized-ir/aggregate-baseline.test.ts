import { expect, test } from 'bun:test';
import { testPlatformDirectory } from '../platforms/test-platform.ts';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { checkSource, compileSource } from '../backend/checked-source.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import { tsCompilerOptions } from '@/src/backends/ts/build.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { goTarget } from '@/src/backend/target.ts';
import { buildAndRun } from '@/src/backends/c/build.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
import { expectRun, executionEnabled } from '../backend/backends.ts';
import {
    examplePath,
    aggregateSamples,
    aggregateNames,
    exampleSource,
} from './aggregate-fixtures.ts';
import { captureAggregate, run } from './capture-aggregate.ts';
import { observe } from './observations.ts';

const root = join(import.meta.dir, '../..');
const baseline = JSON.parse(
    readFileSync(join(import.meta.dir, 'aggregate-stage0.json'), 'utf8'),
) as { witnesses: (ReturnType<typeof observe> & { name: string })[] };
const canonical = (v: unknown): unknown =>
    Array.isArray(v)
        ? v.map(canonical)
        : v && typeof v === 'object'
          ? (() => {
                const x = v as Record<string, unknown>;
                if (x.tag === 'nil') return [];
                if (x.tag === 'cons') {
                    const items = x.items as unknown[];
                    return [canonical(items[0]), ...(canonical(items[1]) as unknown[])];
                }
                if ('index' in x && 'length' in x && Object.keys(x).length === 2)
                    return [x.index, x.length];
                return x.kind === 'variant'
                    ? { tag: x.name, items: canonical(x.items) }
                    : Object.fromEntries(Object.entries(x).map(([k, x]) => [k, canonical(x)]));
            })()
          : v;

/**
 * The top-level declarations of a C or Go file, sorted, without the hashes that end some names. The
 * order in the file and the hashes come from ids that hold the version of the target's compiler and
 * the absolute paths of the sources, so they differ between machines.
 */
const declarations = (code: string): string[] => {
    const found: string[] = [];
    for (const line of code.replace(/_[0-9a-f]{10}\b/g, '_hash').split('\n'))
        if (/^[^\s})]/.test(line) || !found.length) found.push(line);
        else if (line) found[found.length - 1] += `\n${line}`;
    return found.sort();
};

test('aggregate capture is deterministic, exact CLI assembly and decomposed byte accounting', () => {
    const captured = captureAggregate();
    for (const item of captured.metrics) {
        for (const module of [
            ...Object.values(item.cli),
            ...item.modes.flatMap((m) => Object.values(m.targets)),
        ])
            expect(Object.values(module.sections).reduce((n, s) => n + s.bytes, 0)).toBe(
                module.bytes,
            );
        for (const target of ['ts', 'go', 'native']) {
            const code = run([
                'cli/laminar.ts',
                'emit',
                examplePath(item.name),
                '--platform',
                testPlatformDirectory,
                '--target',
                target,
                ...(target === 'ts' ? ['--runtime', '../../src/backends/ts/'] : []),
            ]);
            const path =
                target === 'go'
                    ? `examples/emitted/${item.name}.lm.go/main.go`
                    : `examples/emitted/${item.name}.lm.${target === 'ts' ? 'ts' : 'c'}`;
            // Plain/lens/generic controls only have TS review artifacts.
            if (target === 'ts') expect(code).toBe(readFileSync(join(root, path), 'utf8'));
            else if (['bump', 'deep-update', 'errors'].includes(item.name))
                expect(declarations(code)).toEqual(
                    declarations(readFileSync(join(root, path), 'utf8')),
                );
        }
    }
}, 180_000);

for (const sample of aggregateSamples) {
    test(`${sample.name}: original oracle, enabled/disabled TS, native and Go`, async () => {
        const p = checkSource(sample.source),
            original = JSON.stringify(p),
            before = observe(p);
        const recorded = baseline.witnesses.find((w) => w.name === sample.name)!;
        expect(before).toEqual({ outcome: recorded.outcome, effects: recorded.effects });
        expect(canonical(before.outcome)).toEqual({ result: sample.expected });
        expect(
            before.effects
                .filter((e) => (e as unknown[])[0] === 'stdout')
                .map((e) => (e as unknown[])[1])
                .join(''),
        ).toBe(sample.output);
        for (const optimize of [false, true]) {
            expect(observe(prepareProgram(p, { optimize }).body)).toEqual(before);
            for (const debug of [false, true]) {
                let output = '';
                const compiled = compileTsJavaScript(p, { debug, optimization: { optimize } });
                expect(
                    canonical(
                        compiled.program.main({
                            stdout: (s: string) => {
                                output += s;
                            },
                        }),
                    ),
                ).toEqual(sample.expected);
                expect(output).toBe(sample.output);
            }
            for (const backend of ['native', 'go'] as const) {
                if (!executionEnabled(backend)) continue;
                const target = backend === 'go' ? goTarget('baseline') : detectTarget('native');
                const { code } = compileSource(sample.source, {
                    target,
                    optimization: { optimize },
                });
                const options = { target, expected: [sample.expected], output: sample.output };
                // Result printers use the native tagged representation.
                const nativeExpected = (v: unknown): unknown =>
                    Array.isArray(v)
                        ? v.map(nativeExpected)
                        : v && typeof v === 'object'
                          ? (() => {
                                const x = v as Record<string, unknown>;
                                return 'tag' in x
                                    ? {
                                          kind: 'variant',
                                          name: x.tag,
                                          items: nativeExpected(x.items),
                                      }
                                    : x;
                            })()
                          : v;
                options.expected = [nativeExpected(sample.expected) as typeof sample.expected];
                if (backend === 'go') await buildAndRunGo(code, options);
                else
                    for (const build of [{ sanitize: true }, { optimize: true }])
                        await buildAndRun(code, { ...options, compiler: 'clang', ...build });
            }
        }
        expect(JSON.stringify(p)).toBe(original);
        // Strict TypeScript plus Bun/Node execution through the common corpus harness.
        await expectRun('ts', sample.source, sample);
    }, 180_000);
}

test('errors: host IO failure during each cleanup is caught exactly once', () => {
    const source = exampleSource('errors');
    for (const optimize of [false, true]) {
        const run = (compiled: boolean) => {
            let output = '',
                closes = 0;
            const stdout = (s: string) => {
                if (s.startsWith('closing the log')) {
                    closes++;
                    throw Error('injected output failure');
                }
                output += s;
            };
            const program = checkSource(source);
            const result = compiled
                ? compileTsJavaScript(program, { optimization: { optimize } }).program.main({
                      stdout,
                  })
                : execute(program, stdout);
            return { result: canonical(result), output, closes };
        };
        expect(run(true)).toEqual(run(false));
        expect(run(true).closes).toBe(2);
    }
});
import { executeTypedProgram } from '@/src/eval-typed.ts';
const execute = (p: ReturnType<typeof checkSource>, stdout: (s: string) => void) =>
    executeTypedProgram(p, { stdout });

test('all aggregate external-runtime artifacts assemble and execute on Bun and Node', () => {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-aggregate-external-'));
    try {
        mkdirSync(join(directory, 'examples/emitted'), { recursive: true });
        mkdirSync(join(directory, 'src/backends/ts'), { recursive: true });
        mkdirSync(join(directory, 'src/runtime'), { recursive: true });
        writeFileSync(
            join(directory, 'src/runtime/errors.ts'),
            readFileSync(join(root, 'src/runtime/errors.ts')),
        );
        for (const file of [
            'open-table.ts',
            'resource-limits.ts',
            'scalars.ts',
            'structural-hash.ts',
        ])
            writeFileSync(join(directory, 'src', file), readFileSync(join(root, 'src', file)));
        for (const file of ['runtime.ts', 'numeric.ts'])
            writeFileSync(
                join(directory, 'src/backends/ts', file),
                readFileSync(join(root, 'src/backends/ts', file)),
            );
        for (const name of aggregateNames)
            writeFileSync(
                join(directory, `examples/emitted/${name}.lm.ts`),
                readFileSync(join(root, `examples/emitted/${name}.lm.ts`)),
            );
        writeFileSync(
            join(directory, 'runner.ts'),
            aggregateNames
                .map((n, i) => `import { main as main${i} } from './examples/emitted/${n}.lm.ts';`)
                .join('\n') +
                '\n' +
                aggregateNames
                    .map((_, i) => `console.log(JSON.stringify(main${i}({stdout: () => {}})));`)
                    .join('\n'),
        );
        writeFileSync(join(directory, 'package.json'), '{"type":"module"}');
        writeFileSync(
            join(directory, 'tsconfig.json'),
            JSON.stringify({
                compilerOptions: {
                    ...tsCompilerOptions,
                    noEmit: false,
                    rewriteRelativeImportExtensions: true,
                    outDir: 'dist',
                },
                files: ['runner.ts'],
            }),
        );
        const checked = spawnSync(
            'node',
            [join(root, 'node_modules/typescript/bin/tsc'), '-p', directory],
            { encoding: 'utf8' },
        );
        expect({ status: checked.status, stdout: checked.stdout, stderr: checked.stderr }).toEqual({
            status: 0,
            stdout: '',
            stderr: '',
        });
        const outputs = ['bun', 'node'].map((runtime) => {
            const result = spawnSync(runtime, [join(directory, 'dist/runner.js')], {
                encoding: 'utf8',
            });
            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');
            return result.stdout;
        });
        expect(outputs[0]).toBe(outputs[1]);
        expect(outputs[0]!.trim().split('\n')).toHaveLength(aggregateNames.length);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}, 180_000);
