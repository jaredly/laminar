// Phase 2 of docs/plans/ts-browser-shared-host-ops.md: an ABI 3 TypeScript product with hosted
// operations gets `laminar_generated/host-adapter.ts`, which converts a host written over plain
// values (keyed by Laminar qualified name) into the program's `LmHostOperations`. The file carries
// the codec plans as data plus the verbatim `src/browser-host-interpreter.ts`, so it needs
// nothing from the compiler and recognizes only the classes its own program module exports.
//
//   1. emission     file present only for ABI 3, embeds the interpreter verbatim, has no `@/` imports
//   2. execution    plain operations run through `createProgram`; a declared throw and a bad value
//   3. typecheck    the production TypeScript compiler accepts the product for both TS profiles
import { afterAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { tsTarget } from '@/src/backend/target.ts';
import {
    emitBoundary,
    type EmittedBoundary,
    type ValidatedBoundary,
} from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { hostInterpreterSource } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from '@/test/boundary/fixture.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const HOST = `type Host = {}
impl Host {
    echo :: (Int, String, List(String), {a: Int, ok: Bool}) => {n: Int, s: String, xs: List(String), r: {a: Int, ok: Bool}}
    fn echo(n, s, xs, r) { {n: n, s: s, xs: xs, r: r} }
    maybe :: (Int) => Option(Int)
    fn maybe(n) { None }
}
`;
const PROBE = `import Host
type Probe = {}
go :: (Int) => {n: Int, s: String, xs: List(String), r: {a: Int, ok: Bool}}
fn go(n) { Host.echo(n, "ab", ["x", "y"], {a: n, ok: true}) }
other :: (Int) => Option(Int)
fn other(n) { Host.maybe(n) }
`;
const HOSTED = [
    ['echo', 'hostEcho'],
    ['maybe', 'hostMaybe'],
] as const;
const EXPORTS = ['go', 'other'];

function validated(abi: number, profile: 'ts-node' | 'ts-browser'): ValidatedBoundary {
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Probe\n()', '/Host.lm': HOST, '/Probe.lm': PROBE },
        operations: HOSTED.map(([name]) => ({
            module: '/Host.lm',
            name: `Host.${name}`,
            ownerId: 'fixture',
        })),
        exports: EXPORTS.map((name) => ({ name })),
        profile,
        target: tsTarget('host-adapter', profile === 'ts-browser' ? { features: ['browser'] } : {}),
        abiVersion: abi,
        ownerId: 'fixture',
        assembly: {
            root: '/assembly',
            profile,
            declaration: { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
        },
    });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: abi,
            hosted: fixture.operations.map((operation, index) => ({
                operation: operation.id,
                symbol: HOSTED[index]![1],
            })),
            exports: fixture.exports.map((entry, index) => ({
                definition: entry.definition,
                symbol: EXPORTS[index]!,
            })),
        },
    };
    const result = fixture.validate();
    if (!result.ok)
        throw Error(JSON.stringify(result.diagnostics.map((d) => `${d.code}: ${d.message}`)));
    return result.value;
}

const emit = (abi = 3, profile: 'ts-node' | 'ts-browser' = 'ts-browser'): EmittedBoundary =>
    emitBoundary(validated(abi, profile), defaultBoundaryTargets, { hostInterpreterSource });

const fileText = (emitted: EmittedBoundary, path: string): string | undefined =>
    emitted.files.find((file) => file.path === path)?.text;

function stage(emitted: EmittedBoundary, extra: Record<string, string> = {}): string {
    const root = mkdtempSync(join(tmpdir(), 'host-adapter-emit-'));
    roots.push(root);
    const files: Record<string, string> = {
        'host/ts/host.ts': 'export {};\n',
        'host/ts/driver.ts': 'export {};\n',
        ...extra,
    };
    for (const file of emitted.files) files[file.path] = file.text;
    for (const [path, text] of Object.entries(files)) {
        const target = join(root, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text);
    }
    return root;
}

describe('host-adapter.ts emission', () => {
    it('is emitted for ABI 3 with hosted operations, embedding the interpreter verbatim', () => {
        const text = fileText(emit(), 'host/ts/laminar_generated/host-adapter.ts')!;
        expect(text).toBeDefined();
        const interpreter = readFileSync(
            join(import.meta.dir, '../../src/browser-host-interpreter.ts'),
            'utf8',
        );
        expect(text).toContain(interpreter.trimEnd());
        // Nothing from the compiler: only the product's own program and bindings.
        expect([...text.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1])).toEqual([
            './program.js',
            './bindings.js',
        ]);
        expect(text).toContain('export function createHostOperations');
        expect(text).toContain('"name": "Host.echo"');
        expect(text).toContain('"symbol": "hostEcho"');
    });

    it('records declared sum operations with a union plan', () => {
        const text = fileText(emit(), 'host/ts/laminar_generated/host-adapter.ts')!;
        expect(text).toContain('"k": "union"');
        expect(text).toContain('"name": "Option"');
        expect(text).not.toContain('"unsupported"');
    });

    it('is not emitted for ABI 2, which imports an operations module', () => {
        expect(fileText(emit(2), 'host/ts/laminar_generated/host-adapter.ts')).toBeUndefined();
    });

    it('is keyed into the inventory, so a plan or interpreter change invalidates the cache', () => {
        const entry = emit().inventory.find(
            (item) => item.path === 'host/ts/laminar_generated/host-adapter.ts',
        );
        expect(entry?.sha256).toBeTruthy();
        expect(entry?.role).toBe('source');
    });
});

describe('createHostOperations', () => {
    async function load() {
        const root = stage(emit());
        const adapter = (await import(
            join(root, 'host/ts/laminar_generated/host-adapter.ts')
        )) as any;
        const program = (await import(join(root, 'host/ts/laminar_generated/program.ts'))) as any;
        return { adapter, program };
    }

    it('runs plain operations through createProgram', async () => {
        const { adapter, program } = await load();
        const seen: unknown[][] = [];
        const instance = program.createProgram({
            ...adapter.createHostOperations({
                'Host.echo': (
                    n: number,
                    s: string,
                    xs: string[],
                    r: { a: number; ok: boolean },
                ) => {
                    seen.push([n, s, xs, r]);
                    return { n: n + 1, s: s + '!', xs: [...xs, 'z'], r: { a: r.a * 2, ok: !r.ok } };
                },
            }),
            // An operation the plain mapping cannot express is written against engine values.
            hostMaybe: () => ({ tag: 'None', items: [] }),
        });
        const result = instance.go(4);
        expect(seen).toEqual([[4, 'ab', ['x', 'y'], { a: 4, ok: true }]]);
        expect(result.n).toBe(5);
        expect(result.s).toBe('ab!');
        const list: string[] = [];
        for (let cell = result.xs; cell.tag === 'cons'; cell = cell.items[1])
            list.push(cell.items[0]);
        expect(list).toEqual(['x', 'y', 'z']);
        expect(result.r).toEqual({ a: 8, ok: false });
    });

    it('names a badly typed result', async () => {
        const { adapter, program } = await load();
        const instance = program.createProgram({
            ...adapter.createHostOperations({ 'Host.echo': () => ({ n: 1.5 }) }),
            hostMaybe: () => ({ tag: 'None', items: [] }),
        });
        expect(() => instance.go(1)).toThrow(/hosted operation Host\.echo, result/);
    });

    it('rejects an operation the platform does not declare', async () => {
        const { adapter } = await load();
        expect(() => adapter.createHostOperations({ 'Host.nope': () => 0 })).toThrow(
            /implements `Host\.nope`/,
        );
    });

    it('converts declared sum results between plain and engine values', async () => {
        const { adapter, program } = await load();
        const build = (maybe: () => unknown) =>
            program.createProgram({
                ...adapter.createHostOperations({
                    'Host.echo': (n: number) => ({
                        n,
                        s: 's',
                        xs: [],
                        r: { a: n, ok: true },
                    }),
                    'Host.maybe': maybe,
                }),
            });
        expect(build(() => ({ tag: 'Some', items: [7] })).other(1)).toEqual({
            tag: 'Some',
            items: [7],
        });
        expect(build(() => ({ tag: 'None' })).other(1)).toEqual({ tag: 'None', items: [] });
        expect(() => build(() => ({ tag: 'Nope' })).other(1)).toThrow(
            /hosted operation Host\.maybe, result/,
        );
    });

    it('binds nothing for operations the host omits (createProgram then names them)', async () => {
        const { adapter, program } = await load();
        const operations = adapter.createHostOperations({});
        expect(Object.keys(operations)).toEqual([]);
        expect(() => program.createProgram(operations)).toThrow(/hosted operation hostEcho/);
    });
});

describe('host-adapter.ts typechecks', () => {
    const tsc = join(
        dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
        'bin',
        'tsc',
    );
    for (const profile of ['ts-node', 'ts-browser'] as const)
        it(`under the production compiler options (${profile})`, () => {
            const root = stage(emit(3, profile), {
                'host/ts/use.ts': `import { createProgram } from './laminar_generated/program.js';
import { createHostOperations } from './laminar_generated/host-adapter.js';
export const program = createProgram(
    createHostOperations({ 'Host.echo': (n: number, s: string) => ({ n, s, xs: [], r: { a: n, ok: true } }) }),
);
`,
            });
            writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
            writeFileSync(
                join(root, 'tsconfig.json'),
                JSON.stringify({
                    compilerOptions: {
                        target: 'ES2022',
                        module: profile === 'ts-browser' ? 'ES2022' : 'NodeNext',
                        moduleResolution: profile === 'ts-browser' ? 'Bundler' : 'NodeNext',
                        ...(profile === 'ts-browser' ? { lib: ['ES2022', 'DOM'] } : {}),
                        strict: true,
                        noImplicitReturns: true,
                        skipLibCheck: true,
                        noEmit: true,
                        rootDir: '.',
                        types: [],
                    },
                    include: ['host/ts'],
                }),
            );
            const out = spawnSync(process.execPath, [tsc, '--project', 'tsconfig.json'], {
                cwd: root,
                encoding: 'utf8',
            });
            if (out.status !== 0) throw Error(`${out.stdout}\n${out.stderr}`);
        }, 120000);
});
