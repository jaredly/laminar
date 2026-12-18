import { describe, expect, test } from 'bun:test';
import { testPlatformDirectory } from '../platforms/test-platform.ts';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSource, compileTs, type TsExport } from '../backend/checked-source.ts';
import { buildTsPackage } from '@/src/backends/ts/build.ts';
import type { SemanticType } from '@/src/frontend/elaborated.ts';
import { expectRun } from '../backend/backends.ts';

const Int: SemanticType = { tag: 'con', name: 'Int', args: [] };
const library = `type Pair := [Both(Int, Bool)]
fn add(x, y) { x + y }
fn id(x) { x }
fn keep(n: Int) { n }
makePair :: (Int) => Pair
fn makePair(n) { Both(n, true) }
pairInt :: (Pair) => Int
fn pairInt(p) { match p { Both(n, _) -> n } }
`;
const exports: readonly TsExport[] = [
    { name: 'add', typeArguments: [Int] },
    { name: 'id' },
    { name: 'keep' },
    { name: 'makePair' },
    { name: 'pairInt' },
];

const defaultConsumer = `import { add, id, keep, makePair, pairInt, LaminarTrap } from 'laminar-ts-sample';
let overflow = '';
try { keep(Number.MAX_SAFE_INTEGER + 2); } catch (error) { if (error instanceof LaminarTrap) overflow = error.code; }
const pair = makePair(2);
console.log(JSON.stringify({ add: add(2, 3), id: id('x'), keep: keep(7), pair, n: pairInt(pair), overflow }));
`;
const exactConsumer = `import { add, id, keep, makePair, pairInt } from 'laminar-ts-sample';
const wrapped = keep(2n ** 64n + 1n);
const pair = makePair(2n);
console.log(JSON.stringify({ add: String(add(2n, 3n)), id: id('x'), keep: String(keep(7n)), pairTag: pair.tag, n: String(pairInt(pair)), wrapped: String(wrapped) }));
`;
const compileLibrary = (ints: 'default' | 'exact') =>
    compileTs(checkSource(library), { ints, exports }).code;

describe('a package consumer uses the generated module', () => {
    test('default Int exports as number', () => {
        const build = buildTsPackage({
            packageName: 'laminar-ts-sample',
            moduleSource: compileLibrary('default'),
            consumerSource: defaultConsumer,
        });
        try {
            expect(build.tscInvocations).toBe(2);
            expect(build.declaration).toMatch(
                /export declare function add\(x: number, y: number\): number;/,
            );
            expect(build.declaration).toMatch(/export declare function id<T>\(x: T\): T;/);
            expect(build.declaration).toMatch(/export declare function keep\(n: number\): number;/);
            expect(build.declaration).toMatch(/export type Pair = \{/);
            const expected =
                '{"add":5,"id":"x","keep":7,"pair":{"tag":"Both","items":[2,true]},"n":2,"overflow":"int-range"}';
            expect(build.consumerRuns.map((run) => run.runtime)).toEqual(['bun', 'node']);
            for (const run of build.consumerRuns) expect(run.stdout.trim()).toBe(expected);
        } finally {
            build.cleanup();
        }
    }, 120_000);

    test('exact Int exports as bigint and wraps incoming values', () => {
        const build = buildTsPackage({
            packageName: 'laminar-ts-sample',
            moduleSource: compileLibrary('exact'),
            consumerSource: exactConsumer,
        });
        try {
            expect(build.declaration).toMatch(
                /export declare function add\(x: bigint, y: bigint\): bigint;/,
            );
            expect(build.declaration).toMatch(/export declare function keep\(n: bigint\): bigint;/);
            const expected =
                '{"add":"5","id":"x","keep":"7","pairTag":"Both","n":"2","wrapped":"1"}';
            for (const run of build.consumerRuns) expect(run.stdout.trim()).toBe(expected);
        } finally {
            build.cleanup();
        }
    }, 120_000);
});

describe('the export boundary rejects what the runtime cannot own', () => {
    const rejection = (source: string, name: string, typeArguments?: SemanticType[]) => {
        try {
            compileTs(checkSource(source), { exports: [{ name, typeArguments }] });
        } catch (error) {
            return (error as { code?: string }).code;
        }
        return 'accepted';
    };
    test('a throwing definition', () =>
        expect(
            rejection('// laminar: dual\nfn f(n) { if n > 5 then throw Big else n * 1 }', 'f'),
        ).toBe('ts-export'));
    test('a definition with dependencies', () =>
        expect(rejection('fn f() { #a }', 'f')).toBe('ts-export'));
    test('a lens parameter', () =>
        expect(rejection('fn inc(~c) { c := c + 1 }', 'inc')).toBe('ts-export'));
    test('a returned function with a lens', () =>
        expect(
            rejection(
                'fn choose(condition) { match condition { true -> fn (~p) ~p; false -> fn (~(x, y)) ~(x, y) } }',
                'choose',
            ),
        ).toBe('ts-export'));
    test('a generic definition that needs a numeric dictionary', () =>
        expect(rejection('fn add(x, y) { x + y }', 'add')).toBe('ts-export'));
    test('the wrong number of type arguments', () =>
        expect(rejection('fn add(x, y) { x + y }', 'add', [])).toBe('ts-export'));
    test('an unknown definition', () =>
        expect(rejection('fn f(x) { x }', 'nope')).toBe('ts-export'));
    test('a public name the runtime already exports', () =>
        expect(rejection('fn resultProtocol(x) { x }', 'resultProtocol')).toBe('ts-export'));
    test('the same definition twice', () => {
        try {
            compileTs(checkSource('fn f(x) { x }'), {
                exports: [{ name: 'f' }, { name: 'f' }],
            });
        } catch (error) {
            expect((error as { code?: string }).code).toBe('ts-export');
            return;
        }
        throw Error('duplicate export accepted');
    });
});

describe('the command line routes the TypeScript backend', () => {
    const cli = join(import.meta.dir, '..', '..', 'cli', 'laminar.ts');
    const runCli = (...args: string[]) =>
        spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
    // Tests are registered before they run, so each owns and removes its own fixture.
    const withSource = (body: (file: string) => void) => {
        const directory = mkdtempSync(join(tmpdir(), 'laminar-ts-cli-'));
        const file = join(directory, 'sample.lm');
        writeFileSync(file, '{let x = 41\n x + 1}\n');
        try {
            body(file);
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    };
    test('emit writes a module with the chosen integer mode', () =>
        withSource((file) => {
            const output = file + '.ts';
            const result = runCli(
                'emit',
                file,
                '--platform',
                testPlatformDirectory,
                '--target',
                'ts',
                '--ints',
                'exact',
                '-o',
                output,
            );
            expect(result.status).toBe(0);
            const text = readFileSync(output, 'utf8');
            expect(text).toContain('numExact');
            expect(text).toContain('bigint');
        }));
    test('run executes the generated module', () =>
        withSource((file) => {
            const result = runCli(
                'run',
                file,
                '--platform',
                testPlatformDirectory,
                '--target',
                'ts',
            );
            expect(result.status).toBe(0);
            expect(result.stdout.trim()).toBe('42');
        }));
    test('run honors exact integers', () =>
        withSource((file) => {
            const result = runCli(
                'run',
                file,
                '--platform',
                testPlatformDirectory,
                '--target',
                'ts',
                '--ints',
                'exact',
            );
            expect(result.status).toBe(0);
            expect(result.stdout.trim()).toBe('42');
        }));
    test('--ints needs the TypeScript target', () =>
        withSource((file) => {
            const result = runCli('run', file, '--target', 'native', '--ints', 'exact');
            expect(result.status).toBe(1);
            expect(result.stderr).toContain('--ints needs --target ts');
        }));
    test('test does not take the TypeScript target yet', () =>
        withSource((file) => {
            const result = runCli('test', file, '--target', 'ts');
            expect(result.status).toBe(1);
            expect(result.stderr).toContain('Unknown target ts');
        }));
});

describe('the shared corpus can select the TypeScript backend', () => {
    test('a record lens program', async () => {
        await expectRun(
            'ts',
            'fn inc(~c) {c := c + 1}\n{let r = {y: 10, x: 1}\n inc(~r.x)\n r.x := r.x + 5\n r}',
            { expected: [7, 10] },
        );
    }, 120_000);
    test('host output', async () => {
        await expectRun(
            'ts',
            '// laminar: dual\nfn recordOutput(text) {try {print(text)} catch {IoError(_) -> ()}}\nrecordOutput("hi")\n1',
            { expected: 1, output: 'hi\n' },
        );
    }, 120_000);
    test('an integer-range trap', async () => {
        await expectRun('ts', '9007199254740991 + 2', { expected: null, trap: 'int-range' });
    }, 120_000);
});
