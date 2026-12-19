import { describe, expect, it } from 'bun:test';
import { testPlatformDirectory } from './platforms/test-platform.ts';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectTarget } from '../src/backend/host.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';
import { buildTs } from '../src/backends/ts/build.ts';
import {
    buildCompiled,
    checkSource,
    checkSourceWithItems,
    compileLibrary,
    compileSource,
    compileTs,
} from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { nestedBlocks, type IRBlock, type UnwindStep } from '../src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { backendAvailable, expectRun, normalize, selectedBackends } from './backend/backends.ts';
import { checkedEntry, successfulValue } from './backend/checked-entry.ts';
import { throwsSamples } from './backend/throws-samples.ts';

export const reference = (source: string) => {
    let output = '';
    const value = successfulValue(
        executeTypedProgram(checkSource(checkedEntry(source), { mode: 'dual' }), {
            stdout: (text) => (output += text),
        }),
    );
    return { output, value };
};

describe('throwing programs in the reference evaluator', () => {
    for (const sample of throwsSamples)
        it(sample.name, () => {
            expect(reference(sample.source)).toMatchSnapshot();
        });
});

// The reference runs the typed IR directly, so it does not share the backends' lowering. Each
// backend must print and return what it does.
for (const backend of selectedBackends().filter((b) => b !== 'reference'))
    for (const sample of throwsSamples)
        (backendAvailable(backend) ? it : it.skip)(
            `${backend} runs as the reference does: ${sample.name}`,
            async () => {
                const { output, value } = reference(sample.source);
                await expectRun(backend, sample.source, { expected: normalize(value), output });
            },
        );

// Wasm builds the same C through Emscripten.
for (const sample of throwsSamples)
    it(`emits C for wasm: ${sample.name}`, () => {
        expect(() =>
            compileSource(checkedEntry(sample.source), { target: cTestTarget('test') }),
        ).not.toThrow();
    });

// Phase 2 of docs/done/allow-toplevel-errors.md: an error beyond the entry's empty row is
// uncatchable. The TypeScript runtime throws a class no generated `catch` accepts, and the runner
// reports it and exits nonzero. `buildTs` runs each generated module under both runtimes.
describe('an uncaught top-level error in the TypeScript target', () => {
    const outcomes = (source: string) => {
        const program = checkSourceWithItems(source, { typeErrors: 'defer' }).program;
        const build = buildTs([{ name: 'uncaught', source: compileTs(program).code }]);
        try {
            return build.runs.map((run) => ({
                runtime: run.runtime,
                stdout: run.stdout,
                result: (run.result as { uncaught?: unknown }).uncaught,
            }));
        } finally {
            build.cleanup();
        }
    };
    const outputThenFail = `fn say(s) {
    try { print(s) } catch { _ -> () }
}
type E := [Failed(Int)]
fn f() { throw Failed(2) }
say("before")
f()`;

    it('reports the case and payload after the output before it', () => {
        for (const outcome of outcomes(outputThenFail)) {
            expect(outcome.stdout).toBe('before\n');
            expect(outcome.result).toEqual({ tag: 'Failed', items: [2] });
        }
    });

    it('reports a direct top-level throw', () => {
        for (const outcome of outcomes('type E := [Failed(Int)]\nthrow Failed(2)')) {
            expect(outcome.stdout).toBe('');
            expect(outcome.result).toEqual({ tag: 'Failed', items: [2] });
        }
    });

    it('reports a builtin failure at the top level', () => {
        for (const outcome of outcomes('1 / 0')) {
            expect(outcome.stdout).toBe('');
            expect(outcome.result).toEqual({ tag: 'DivisionByZero', items: [] });
        }
    });

    it('an enclosing try does not catch an error thrown from its handler', () => {
        for (const outcome of outcomes(`type E := [Bad, Worse(Int)]
fn f(n) { if n < 1 then throw Bad else throw Worse(2) }
try { f(0) } catch { Bad -> f(1) }`)) {
            expect(outcome.stdout).toBe('');
            expect(outcome.result).toEqual({ tag: 'Worse', items: [2] });
        }
    });

    it('the run command prints the report and exits nonzero', async () => {
        const directory = mkdtempSync(join(tmpdir(), 'laminar-uncaught-'));
        try {
            const file = join(directory, 'main.lm');
            // The bundled default platform supplies Console and reports the uncaught error.
            writeFileSync(file, outputThenFail.replace('print(s)', 'Console.print(s)'));
            const run = Bun.spawn(
                [
                    process.execPath,
                    join(import.meta.dir, '../cli/laminar.ts'),
                    'run',
                    file,
                    '--target',
                    'ts',
                ],
                { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
            );
            const [stdout, stderr, status] = await Promise.all([
                new Response(run.stdout).text(),
                new Response(run.stderr).text(),
                run.exited,
            ]);
            expect(stdout).toBe('before\n');
            expect(stderr).toBe('LaminarUncaught: Failed(2)\n');
            expect(status).toBe(70);
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    }, 60_000);
});

// Phase 3 of docs/done/allow-toplevel-errors.md: the C and Go targets report an uncaught
// top-level error and exit nonzero. The same `leave` path serves the inline `main` and the
// dispatch-mode `test_N` wrapper, so both are exercised.
describe('an uncaught top-level error in the compiled targets', () => {
    const source = `type E := [Failed(Int)]
fn f() { throw Failed(2) }
fn say(s) { () }
say("before")
f()`;
    const promised = (stdout: string) => {
        expect(stdout).toContain('laminar uncaught error:');
        expect(stdout).toContain('Failed');
    };
    const targetFor = (backend: 'native' | 'go') =>
        backend === 'native'
            ? detectTarget('native')
            : goTarget(spawnSync('go', ['version'], { encoding: 'utf8' }).stdout.trim());

    for (const backend of ['native', 'go'] as const)
        (backendAvailable(backend) ? it : it.skip)(
            `${backend} reports a top-level error from the inline entry`,
            async () => {
                const directory = mkdtempSync(join(tmpdir(), 'laminar-uncaught-'));
                try {
                    const file = join(directory, 'main.lm');
                    writeFileSync(file, source);
                    const run = Bun.spawn(
                        [
                            process.execPath,
                            join(import.meta.dir, '../cli/laminar.ts'),
                            'run',
                            file,
                            '--platform',
                            testPlatformDirectory,
                            '--target',
                            backend,
                        ],
                        { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
                    );
                    const [stdout, , status] = await Promise.all([
                        new Response(run.stdout).text(),
                        new Response(run.stderr).text(),
                        run.exited,
                    ]);
                    expect(status).toBe(1);
                    promised(stdout);
                } finally {
                    rmSync(directory, { recursive: true, force: true });
                }
            },
            60_000,
        );

    for (const backend of ['native', 'go'] as const)
        (backendAvailable(backend) ? it : it.skip)(
            `${backend} reports a top-level error from a dispatch entry`,
            () => {
                const target = targetFor(backend);
                const options = { target, typeErrors: 'defer' as const };
                const entries = compileSource(source, options)
                    .program.units.filter((u) => !u.definition)
                    .map((u) => u.id);
                expect(entries.length).toBe(2);
                const compiled = compileSource(source, { ...options, dispatch: entries });
                const built = buildCompiled(compiled, target);
                try {
                    const run = Bun.spawnSync(
                        [built.command, ...built.args, String(entries.length - 1)],
                        {
                            stdout: 'pipe',
                            stderr: 'pipe',
                        },
                    );
                    expect(run.exitCode).toBe(1);
                    promised(run.stdout.toString());
                } finally {
                    rmSync(built.directory, { recursive: true, force: true });
                }
            },
            60_000,
        );
});

it('adds nothing to the instance of a function whose callback cannot throw', () => {
    const sample = throwsSamples.find(
        (s) => s.name === 'one higher-order function with a pure and a throwing callback',
    )!;
    const { code } = compileSource(checkedEntry(sample.source), {
        target: cTestTarget('test'),
    });
    const instances = [...code.matchAll(/^(\w+) (twice\w*)\(.*\) \{\n([\s\S]*?)^\}/gm)].map(
        ([, result, , body]) => ({ result: result!, body: body! }),
    );
    expect(instances.map((i) => i.result.replace(/^Outcome\d+$/, 'Outcome')).sort()).toEqual([
        'Outcome',
        'int64_t',
    ]);
    const pure = instances.find((i) => i.result === 'int64_t')!;
    expect(pure.body).not.toMatch(/Outcome|raised|failed/);
    // The throwing instance is the one these words would find.
    expect(instances.find((i) => i !== pure)!.body).toMatch(/failed/);
});

describe('what cannot be compiled yet', () => {
    const rejection = (run: () => unknown) => {
        try {
            run();
        } catch (e) {
            return (e as { code?: string }).code;
        }
        return 'accepted';
    };
    const throwing = '// laminar: dual\nfn f(n) { if n > 5 then throw Big else n * 1 }';
    const library = (source: string) => () =>
        compileLibrary(source, { target: cTestTarget('test'), exports: [{ name: 'f' }] });

    it('a host export that can throw', () => {
        expect(rejection(library(throwing))).toBe('unsupported-export');
        expect(rejection(library('// laminar: dual\nfn f() { fn () { throw Big } }'))).toBe(
            'unsupported-export',
        );
        expect(rejection(library('// laminar: dual\nfn f(n) { n + 1 }'))).toBe('accepted');
    });
});

describe('throwing programs in the IR verifier', () => {
    /** The first instruction that unwinds through something, in a copy of the program. */
    const tampered = (name: string, change: (steps: UnwindStep[]) => void) => {
        const sample = throwsSamples.find((s) => s.name === name)!;
        const program = structuredClone(checkSource(checkedEntry(sample.source), { mode: 'dual' }));
        const found: UnwindStep[][] = [];
        const visit = (b: IRBlock): void =>
            b.instructions.forEach((i) => {
                if ((i.op === 'throw' || i.op === 'call') && i.unwind?.length) found.push(i.unwind);
                nestedBlocks(i).forEach(visit);
            });
        for (const unit of program.units) unit.functions.forEach((f) => visit(f.body));
        return found.map((_, n) => () => {
            const copy = structuredClone(program);
            const again: UnwindStep[][] = [];
            const walk = (b: IRBlock): void =>
                b.instructions.forEach((i) => {
                    if ((i.op === 'throw' || i.op === 'call') && i.unwind?.length)
                        again.push(i.unwind);
                    nestedBlocks(i).forEach(walk);
                });
            for (const unit of copy.units) unit.functions.forEach((f) => walk(f.body));
            change(again[n]!);
            verifyTypedProgram(copy);
        });
    };
    const rejected = (run: () => void) => {
        try {
            run();
        } catch (e) {
            return (e as { code?: string }).code === 'invalid-ir';
        }
        return false;
    };

    it('rejects a throw that leaves a lens pending', () => {
        const runs = tampered('cleanups run innermost first on the way out', (steps) => {
            const at = steps.findIndex((s) => s.kind === 'release');
            if (at >= 0) steps.splice(at, 1);
            else steps.length = 0;
        });
        expect(runs.length).toBeGreaterThan(0);
        expect(runs.some(rejected)).toBe(true);
    });
    it('rejects a throw that leaves an owned lens unended', () => {
        const runs = tampered(
            'an owned lens captured by a closure that throws ends once',
            (steps) => {
                steps.splice(0, steps.length, ...steps.filter((s) => s.kind !== 'end'));
            },
        );
        expect(runs.some(rejected)).toBe(true);
    });
    it('rejects a throw that keeps a temporary', () => {
        const runs = tampered('heap values in scope are dropped on the way out', (steps) => {
            steps.splice(0, steps.length, ...steps.filter((s) => s.kind !== 'discard'));
        });
        expect(runs.some(rejected)).toBe(true);
    });
});
