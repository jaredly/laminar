// Platform unions 07 stage 2: `Option(t)` across the TypeScript profiles' boundary. `Option` is an
// ordinary declared nominal sum (`type Option(a) := [Some(a), None]`), so on ABI 1 a host passes
// and receives the public tagged form (`{ tag: 'None' }` and `{ tag: 'Some', items: [t] }`) and the
// program converts it in the same generated adapters as any other nominal sum. The corpus covers
// round trips of `Some` and `None` for `Option(String)` and a record payload, `Some(None)` against
// `None` for `Option(Option(String))`, options in lists, records, unions and checked-error
// payloads, `Option(Tree)` at and over the depth cap (`Tree` is the recursive union from
// ts-recursive), malformed host input and results with their paths, copying in both directions,
// the emitted declarations under `tsc --strict` (narrowing on `tag`), and a built artifact on
// `ts-node` and `ts-browser` for ABI 1 and ABI 2. ABI 3 (the reference interface) is covered by
// emission, a strict typecheck of the host, and an in-process run on both profiles; its values are
// passed by reference, so its malformed-input rules are the trusted-host contract, not a runtime
// check, and are not asserted here.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
    assembleArtifact,
    emitBoundary,
    localToolchainResolver,
    memoryInputMaterializer,
    runArtifact,
    type EmittedBoundary,
} from '@/src/boundary/index.ts';
import {
    defaultAssemblyDrivers,
    defaultBoundaryTargets,
    hostInterpreterSource,
} from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';
import { tsTarget } from '@/src/backend/target.ts';

setDefaultTimeout(120_000);

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = (prefix: string): string => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    return root;
};

const CAP = LM_WIRE_MAX_DEPTH;
const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

const OPTION_MODULE = `alias Err = [Failed(Option(String))]
type Lookup = {}
impl Lookup {
    type Tree = [Leaf(Int), Branch(List(Tree))]
    type Rec = {name: String, note: Option(String)}
    type Pick = [Hit(Option(String)), Miss(Option(Int))]
    lookup :: (mut Option(String)) => mut Option(String)
    fn lookup(mut o) { o }
    failing :: (Int) ={Err}> Int
    fn failing(n) { n }
}
echoOpt :: (mut Option(String)) => mut Option(String)
fn echoOpt(mut o) { o }
appOpt :: (mut Option(String)) => mut Option(String)
fn appOpt(mut o) { Lookup.lookup(o) }
echoNested :: (mut Option(Option(String))) => mut Option(Option(String))
fn echoNested(mut o) { o }
echoRec :: (mut Lookup.Rec) => mut Lookup.Rec
fn echoRec(mut r) { r }
echoList :: (mut List(Option(String))) => mut List(Option(String))
fn echoList(mut l) { l }
echoPick :: (mut Lookup.Pick) => mut Lookup.Pick
fn echoPick(mut p) { p }
echoTreeOpt :: (mut Option(Lookup.Tree)) => mut Option(Lookup.Tree)
fn echoTreeOpt(mut o) { o }
appFailing :: (Int) => [Ok(Int), Missing(Option(String))]
fn appFailing(n) {
    try { Ok(Lookup.failing(n)) } catch {
        mut Failed(note) -> Missing(note)
    }
}
`;

const OPTION_HOSTED = ['lookup', 'failing'];
const OPTION_EXPORTS = [
    'appOpt',
    'echoOpt',
    'echoNested',
    'echoRec',
    'echoList',
    'echoPick',
    'echoTreeOpt',
    'appFailing',
];

type Profile = 'ts-node' | 'ts-browser';
type Abi = 1 | 2 | 3;

function emitOptions(
    profile: Profile,
    abi: Abi = 1,
    optimize = true,
    module = OPTION_MODULE,
    hosted: readonly string[] = OPTION_HOSTED,
    exported: readonly string[] = OPTION_EXPORTS,
): EmittedBoundary {
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': module },
        operations: hosted.map((name) => ({
            module: '/Lookup.lm',
            name: `Lookup.${name}`,
            ownerId: 'fixture',
        })),
        exports: exported.map((name) => ({ name })),
        profile,
        abiVersion: abi,
        ownerId: 'fixture',
        target: tsTarget('options', profile === 'ts-browser' ? { features: ['browser'] } : {}),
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
            hosted: fixture.operations.map((operation, n) => ({
                operation: operation.id,
                symbol: `host${pascal(hosted[n]!)}`,
            })),
            exports: fixture.exports.map((entry, n) => ({
                definition: entry.definition,
                symbol: exported[n]!,
            })),
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    return emitBoundary(checked.value, defaultBoundaryTargets, {
        optimization: { optimize },
        hostInterpreterSource,
    });
}

const fileText = (emitted: EmittedBoundary, path: string): string =>
    emitted.files.find((file) => file.path === path)?.text ??
    (() => {
        throw Error(`No emitted file ${path}`);
    })();

// The host and driver. The host implements `lookup` (it appends '!' to a `Some`) and `failing`
// (it throws a declared `Failed` error whose payload is an option); `control.mode` selects a
// malformed host result. Values are the public tagged form on ABI 1 and 2.
const HOST = String.raw`
import { LaminarThrow } from './laminar_generated/program.js';

export const control = { mode: 'normal' };
export const stats = { calls: 0, given: undefined as any, kept: undefined as any };

export function hostLookup(a0: any): any {
    stats.calls++;
    stats.given = a0;
    switch (control.mode) {
        case 'badTag': return { tag: 'Maybe' };
        case 'noneWithItems': return { tag: 'None', items: [] };
        case 'wrongPayload': return { tag: 'Some', items: [3] };
        case 'arity': return { tag: 'Some', items: [] };
        case 'nestedBad': return { tag: 'Some', items: [{ tag: 'Some', items: [7] }] };
        case 'keep': stats.kept = { tag: 'Some', items: ['kept'] }; return stats.kept;
    }
    return a0.tag === 'Some' ? { tag: 'Some', items: [a0.items[0] + '!'] } : { tag: 'None' };
}

export function hostFailing(n: number): any {
    stats.calls++;
    if (control.mode === 'failed') throw new LaminarThrow({ tag: 'Failed', items: [{ tag: 'Some', items: ['boom' + n] }] });
    if (control.mode === 'failedNone') throw new LaminarThrow({ tag: 'Failed', items: [{ tag: 'None' }] });
    if (control.mode === 'failedBad') throw new LaminarThrow({ tag: 'Failed', items: [{ tag: 'Some', items: [n] }] });
    return n + 1;
}
`;

const DRIVER = String.raw`
import * as program from './laminar_generated/program.js';

declare const console: { log(text: string): void };

const out: Record<string, unknown> = {};
out.some = program.appOpt({ tag: 'Some', items: ['a'] });
out.none = program.appOpt({ tag: 'None' });
out.nested = program.echoNested({ tag: 'Some', items: [{ tag: 'None' }] });
out.failed = program.appFailing(3);
out.rec = program.echoRec({ name: 'n', note: { tag: 'Some', items: ['x'] } });
console.log(JSON.stringify(out));
`;

const EXPECTED_DRIVER_OUTPUT = {
    some: { tag: 'Some', items: ['a!'] },
    none: { tag: 'None' },
    nested: { tag: 'Some', items: [{ tag: 'None' }] },
    failed: { tag: 'Ok', items: [4] },
    rec: { name: 'n', note: { tag: 'Some', items: ['x'] } },
};

function stage(emitted: EmittedBoundary, host = HOST, driver = DRIVER): string {
    const root = temp('boundary-ts-options-');
    const files: Record<string, string> = {
        'host/ts/host.ts': host,
        'host/ts/driver.ts': driver,
    };
    for (const file of emitted.files) files[file.path] = file.text;
    for (const [path, text] of Object.entries(files)) {
        const target = join(root, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text);
    }
    return root;
}

type Program = Record<string, (...args: unknown[]) => any> & {
    LifecycleError: new (message: string) => Error;
};
type Host = {
    control: { mode: string };
    stats: { calls: number; given?: any; kept?: any };
};

type Json = { tag: string; items?: unknown[] };
const some = (value: unknown): Json => ({ tag: 'Some', items: [value] });
const none: Json = { tag: 'None' };
const leaf = (n: number): Json => ({ tag: 'Leaf', items: [n] });
const branch = (...kids: Json[]): Json => ({ tag: 'Branch', items: [kids] });
/** A tree with exactly `levels` nested `Tree` values on its longest path. */
function treeOfDepth(levels: number): Json {
    let out = leaf(0);
    for (let level = 1; level < levels; level++) out = branch(out);
    return out;
}
const treeDepth = (tree: Json): number => {
    // Iterative, so measuring a deep result does not itself overflow.
    let best = 0;
    const stack: [Json, number][] = [[tree, 1]];
    while (stack.length) {
        const [node, level] = stack.pop()!;
        best = Math.max(best, level);
        if (node.tag === 'Branch')
            for (const kid of node.items![0] as Json[]) stack.push([kid, level + 1]);
    }
    return best;
};
const thrown = (call: () => unknown): Error => {
    try {
        call();
    } catch (error) {
        return error as Error;
    }
    throw Error('expected the call to throw');
};

const run = (command: string, args: string[], cwd: string) => {
    const out = spawnSync(command, args, { cwd, encoding: 'utf8' });
    if (out.status !== 0) throw Error(`${command}: ${out.status}\n${out.stdout}\n${out.stderr}`);
    return out.stdout;
};

async function load(optimize: boolean) {
    const root = stage(emitOptions('ts-node', 1, optimize));
    const program = (await import(join(root, 'host/ts/laminar_generated/program.ts'))) as Program;
    const host = (await import(join(root, 'host/ts/host.ts'))) as unknown as Host;
    return { root, program, host };
}

for (const optimize of [true, false])
    describe(`ts-node Option across the ABI 1 boundary (optimization ${optimize ? 'on' : 'off'})`, () => {
        let ctx!: Awaited<ReturnType<typeof load>>;
        const reset = () => {
            ctx.host.control.mode = 'normal';
        };
        const invalid = (call: () => unknown, pattern: RegExp) => {
            const before = ctx.host.stats.calls;
            const error = thrown(call);
            expect(error.name).toBe('LaminarTrap');
            expect((error as Error & { code?: string }).code).toBe('invalid-value');
            expect(error.message).toMatch(pattern);
            // A validation failure never reaches the host, and the entry guard is released.
            expect(ctx.host.stats.calls).toBe(before);
            expect(ctx.program.echoOpt!(some('ok'))).toEqual(some('ok'));
        };
        const badResult = (mode: string, call: () => unknown, pattern: RegExp) => {
            ctx.host.control.mode = mode;
            const error = thrown(call);
            expect(error.name).toBe('LaminarTrap');
            expect((error as Error & { code?: string }).code).toBe('invalid-value');
            expect(error.message).toMatch(pattern);
            reset();
            expect(ctx.program.echoOpt!(some('ok'))).toEqual(some('ok'));
        };

        it('loads the generated program and host', async () => {
            ctx = await load(optimize);
        });

        it('round trips Some and None for Option(String), through a host and without one', () => {
            reset();
            expect(ctx.program.echoOpt!(some('a'))).toEqual(some('a'));
            expect(ctx.program.echoOpt!(none)).toEqual(none);
            expect(Object.hasOwn(ctx.program.echoOpt!(none), 'items')).toBe(false);
            // The host sees the tagged public form and its answer converts back into the program.
            expect(ctx.program.appOpt!(some('a'))).toEqual(some('a!'));
            expect(ctx.host.stats.given).toEqual(some('a'));
            expect(ctx.program.appOpt!(none)).toEqual(none);
            expect(ctx.host.stats.given).toEqual(none);
            expect(Object.getPrototypeOf(ctx.program.echoOpt!(some('a')))).toBe(Object.prototype);
        });

        it('keeps Some(None) distinct from None for Option(Option(String))', () => {
            reset();
            const someNone = some(none);
            expect(ctx.program.echoNested!(someNone)).toEqual(someNone);
            expect(ctx.program.echoNested!(none)).toEqual(none);
            expect(ctx.program.echoNested!(someNone)).not.toEqual(ctx.program.echoNested!(none));
            expect(ctx.program.echoNested!(some(some('deep')))).toEqual(some(some('deep')));
            const deepNone = ctx.program.echoNested!(some(none));
            expect(deepNone.tag).toBe('Some');
            expect(deepNone.items[0].tag).toBe('None');
        });

        it('carries options in a record field, a list element and a union payload', () => {
            reset();
            const rec = { name: 'a', note: some('x') };
            expect(ctx.program.echoRec!(rec)).toEqual(rec);
            expect(ctx.program.echoRec!({ name: 'b', note: none })).toEqual({
                name: 'b',
                note: none,
            });
            const list = [some('a'), none, some('c')];
            expect(ctx.program.echoList!(list)).toEqual(list);
            expect(ctx.program.echoList!([])).toEqual([]);
            expect(ctx.program.echoPick!({ tag: 'Hit', items: [some('h')] })).toEqual({
                tag: 'Hit',
                items: [some('h')],
            });
            expect(ctx.program.echoPick!({ tag: 'Hit', items: [none] })).toEqual({
                tag: 'Hit',
                items: [none],
            });
            expect(ctx.program.echoPick!({ tag: 'Miss', items: [some(3)] })).toEqual({
                tag: 'Miss',
                items: [some(3)],
            });
        });

        it('carries an option in a checked-error payload through a hosted throw', () => {
            reset();
            expect(ctx.program.appFailing!(3)).toEqual({ tag: 'Ok', items: [4] });
            ctx.host.control.mode = 'failed';
            expect(ctx.program.appFailing!(3)).toEqual({
                tag: 'Missing',
                items: [some('boom3')],
            });
            ctx.host.control.mode = 'failedNone';
            expect(ctx.program.appFailing!(3)).toEqual({ tag: 'Missing', items: [none] });
            ctx.host.control.mode = 'failedBad';
            const error = thrown(() => ctx.program.appFailing!(3));
            expect(error.name).toBe('LaminarTrap');
            expect((error as Error & { code?: string }).code).toBe('invalid-value');
            expect(error.message).toMatch(
                /hosted hostFailing error\.Failed\.items\[0\]\.Some\.items\[0\]: expected a string/,
            );
            reset();
            expect(ctx.program.echoOpt!(some('ok'))).toEqual(some('ok'));
        });

        it('wraps a recursive Tree in an option at and over the depth cap', () => {
            reset();
            // The depth counter advances at recursive nodes only, so the option wrapper adds no level:
            // `Some(t)` accepts exactly the trees a bare `Tree` accepts.
            const atCap = some(treeOfDepth(CAP));
            expect(treeDepth(ctx.program.echoTreeOpt!(atCap).items[0])).toBe(CAP);
            expect(ctx.program.echoTreeOpt!(atCap)).toEqual(atCap);
            expect(ctx.program.echoTreeOpt!(none)).toEqual(none);
            invalid(
                () => ctx.program.echoTreeOpt!(some(treeOfDepth(CAP + 1))),
                new RegExp(
                    `parameter 0\\.Some\\.items\\[0\\].*: nesting is deeper than ${CAP} levels`,
                ),
            );
            invalid(
                () => ctx.program.echoTreeOpt!(some(treeOfDepth(CAP * 3))),
                /nesting is deeper than 1000 levels/,
            );
        });

        it('rejects malformed option input at its path before the program or host runs', () => {
            reset();
            invalid(
                () => ctx.program.echoOpt!({ tag: 'Maybe' }),
                /parameter 0: unknown case "Maybe"/,
            );
            invalid(
                () => ctx.program.echoOpt!({ tag: 'None', items: [] }),
                /a case without a payload must omit items/,
            );
            invalid(
                () => ctx.program.echoOpt!({ tag: 'Some', items: [3] }),
                /parameter 0\.Some\.items\[0\]: expected a string/,
            );
            invalid(
                () => ctx.program.echoOpt!({ tag: 'Some', items: [] }),
                /parameter 0\.Some: expected 1 payload item\(s\), got 0/,
            );
            invalid(
                () => ctx.program.echoOpt!({ tag: 'Some', items: ['a', 'b'] }),
                /parameter 0\.Some: expected 1 payload item\(s\), got 2/,
            );
            invalid(() => ctx.program.echoOpt!(null), /parameter 0: expected an object/);
            invalid(
                () =>
                    ctx.program.echoNested!({ tag: 'Some', items: [{ tag: 'Some', items: [1] }] }),
                /parameter 0\.Some\.items\[0\]\.Some\.items\[0\]: expected a string/,
            );
            invalid(
                () => ctx.program.echoRec!({ name: 'a', note: { tag: 'Some', items: [true] } }),
                /parameter 0\.note\.Some\.items\[0\]: expected a string/,
            );
            invalid(
                () => ctx.program.echoRec!({ name: 'a' }),
                /parameter 0: missing property note/,
            );
            invalid(
                () => ctx.program.echoList!([some('a'), { tag: 'Nope' }]),
                /parameter 0\[1\]: unknown case "Nope"/,
            );
            invalid(
                () => ctx.program.echoPick!({ tag: 'Miss', items: [some('not an int')] }),
                /parameter 0\.Miss\.items\[0\]\.Some\.items\[0\]: expected a safe integer/,
            );
        });

        it('rejects malformed hosted results as invalid-value, before use', () => {
            reset();
            badResult(
                'badTag',
                () => ctx.program.appOpt!(some('a')),
                /result: unknown case "Maybe"/,
            );
            badResult(
                'noneWithItems',
                () => ctx.program.appOpt!(some('a')),
                /a case without a payload must omit items/,
            );
            badResult(
                'wrongPayload',
                () => ctx.program.appOpt!(some('a')),
                /result\.Some\.items\[0\]: expected a string/,
            );
            badResult(
                'arity',
                () => ctx.program.appOpt!(some('a')),
                /result\.Some: expected 1 payload item\(s\), got 0/,
            );
            badResult(
                'nestedBad',
                () => ctx.program.appOpt!(some('a')),
                /hosted hostLookup result\.Some\.items\[0\]: expected a string/,
            );
        });

        it('copies in both directions: neither side aliases the other', () => {
            reset();
            const input: any = some('abc');
            const result = ctx.program.echoOpt!(input);
            expect(result).not.toBe(input);
            // Mutating the host input after the call does not reach the result.
            input.items[0] = 'changed';
            expect(result).toEqual(some('abc'));
            // A second call does not change the first result.
            ctx.program.echoOpt!(some('other'));
            expect(result).toEqual(some('abc'));
            // Host-side copies: the host got its own object, and mutating it leaves the result alone.
            ctx.host.control.mode = 'keep';
            const hosted = ctx.program.appOpt!(some('x'));
            expect(hosted).toEqual(some('kept'));
            expect(hosted).not.toBe(ctx.host.stats.kept);
            ctx.host.stats.kept.items[0] = 'mutated';
            expect(hosted).toEqual(some('kept'));
            reset();
            const before = ctx.host.stats.given;
            ctx.program.appOpt!(some('y'));
            expect(ctx.host.stats.given).not.toBe(before);
        });
    });

describe('ts-node Option: generated program and staging', () => {
    const emitted = emitOptions('ts-node');
    const program = fileText(emitted, 'host/ts/laminar_generated/program.ts');
    const bindings = fileText(emitted, 'host/ts/laminar_generated/bindings.ts');

    it('publishes Option as the nominal sum in code-point case order, with no Option-named type', () => {
        // The public form is the union of the cases in code-point order: None (tag 1), Some (tag 2).
        expect(bindings).toMatch(
            /export type (LmU_[0-9a-f]{64}) =\n    \| \{ readonly tag: "None" \}\n    \| \{ readonly tag: "Some"; readonly items: readonly \[string\] \};/,
        );
        expect(bindings).not.toMatch(/export type Option\b/);
    });

    it('emits identical programs for the Node and browser profiles', () => {
        const browser = emitOptions('ts-browser');
        expect(fileText(browser, 'host/ts/laminar_generated/program.ts')).toBe(program);
        expect(fileText(browser, 'host/ts/laminar_generated/bindings.ts')).toBe(bindings);
    });

    it('generates no Option-specific adapter; the nominal-sum adapter is the one used', () => {
        expect(program).not.toMatch(/function [\w$]*Option/);
        expect(program).not.toMatch(/['"]Option['"]/);
        expect(program).toMatch(/function __lm_int_[0-9a-f]{64}\(/);
    });
});

const tscBin = join(
    dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
    'bin',
    'tsc',
);

const configure = (root: string, profile: Profile) => {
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
                declaration: true,
                outDir: 'dist',
                rootDir: '.',
                types: [],
            },
            include: ['host/ts'],
        }),
    );
};

// The declarations narrow on `tag` and reject a wrong payload or a read of `items` on `None`.
const NARROW = String.raw`import * as program from './laminar_generated/program.js';
type Opt = Parameters<typeof program.echoOpt>[0];
type Nested = Parameters<typeof program.echoNested>[0];
type Pick = Parameters<typeof program.echoPick>[0];
export function text(o: Opt): string {
    if (o.tag === 'Some') return o.items[0];
    return 'none';
}
export function nested(o: Nested): string {
    if (o.tag === 'None') return 'none';
    const inner = o.items[0];
    return inner.tag === 'Some' ? inner.items[0] : 'inner-none';
}
export function pick(p: Pick): string {
    switch (p.tag) {
        case 'Hit': return p.items[0].tag === 'Some' ? p.items[0].items[0] : 'miss';
        case 'Miss': return p.items[0].tag === 'Some' ? String(p.items[0].items[0]) : 'none';
    }
}
export const built: Opt = { tag: 'Some', items: ['x'] };
export const empty: Opt = { tag: 'None' };
`;

const BAD = String.raw`import * as program from './laminar_generated/program.js';
type Opt = Parameters<typeof program.echoOpt>[0];
export function read(o: Opt): string[] {
    return o.items;
}
export const wrongPayload: Opt = { tag: 'Some', items: [3] };
export const wrongArity: Opt = { tag: 'Some', items: [] };
`;

describe('ts Option: emitted declarations', () => {
    for (const profile of ['ts-node', 'ts-browser'] as const)
        it(`typechecks under tsc --strict, narrows on tag and rejects misuse for ${profile}`, () => {
            const root = stage(emitOptions(profile));
            writeFileSync(join(root, 'host/ts/narrow.ts'), NARROW);
            configure(root, profile);
            run(process.execPath, [tscBin, '--project', join(root, 'tsconfig.json')], root);
            const declarations = readFileSync(
                join(root, 'dist/host/ts/laminar_generated/program.d.ts'),
                'utf8',
            );
            expect(declarations).toMatch(
                /export declare function echoOpt\(\w+: LmU_[0-9a-f]{64}\): LmU_[0-9a-f]{64};/,
            );
            // Misuse is a compile error: an `items` read on the `None` case, a wrong payload type,
            // and a wrong arity, each reported in the file that makes it.
            writeFileSync(join(root, 'host/ts/bad.ts'), BAD);
            const result = spawnSync(
                process.execPath,
                [
                    tscBin,
                    '--noEmit',
                    '--ignoreConfig',
                    '--strict',
                    '--module',
                    profile === 'ts-browser' ? 'ES2022' : 'NodeNext',
                    '--moduleResolution',
                    profile === 'ts-browser' ? 'Bundler' : 'NodeNext',
                    '--target',
                    'ES2022',
                    '--skipLibCheck',
                    '--types',
                    '',
                    join(root, 'host/ts/bad.ts'),
                ],
                { cwd: root, encoding: 'utf8' },
            );
            expect(result.status).not.toBe(0);
            const diagnostics = result.stdout;
            expect(diagnostics).toMatch(/bad\.ts\(\d+,\d+\): error TS2339.*items/);
            expect(diagnostics).toMatch(/bad\.ts\(\d+,\d+\): error TS2322/);
            expect(diagnostics.match(/bad\.ts\(\d+,/g)?.length).toBe(3);
        }, 120000);
});

// ABI 1 and 2 built artifacts. ts-node runs the driver under Node; ts-browser stages the modules and
// imports the built program. ABI 2 differs from ABI 1 only in the resource and borrow surface, so
// Option crosses the same way.
const encoder = new TextEncoder();
function assemble(profile: Profile, abi: Abi) {
    const emitted = emitOptions(profile, abi);
    const inputs = memoryInputMaterializer({
        files: [
            { path: 'host/ts/host.ts', bytes: encoder.encode(HOST) },
            { path: 'host/ts/driver.ts', bytes: encoder.encode(DRIVER) },
        ],
    });
    const destination = join(temp('boundary-ts-options-artifact-'), 'artifact');
    const result = assembleArtifact(
        emitted,
        {
            destination,
            inputs,
            resolver: localToolchainResolver,
            environment: {
                PATH: process.env.PATH ?? '',
                HOME: process.env.HOME ?? '',
                TMPDIR: process.env.TMPDIR ?? tmpdir(),
            } as NodeJS.ProcessEnv,
        },
        defaultAssemblyDrivers,
    );
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return { result: result.value, destination };
}

for (const abi of [1, 2] as const) {
    describe(`ts Option: built artifact under ABI ${abi}`, () => {
        it('builds and runs under Node (ts-node)', () => {
            const { result } = assemble('ts-node', abi);
            const paths = result.files.map((file) => file.path);
            expect(paths).toContain('dist/host/ts/laminar_generated/program.js');
            const outcome = runArtifact(result, { environment: process.env });
            if (!outcome.ok) throw Error(JSON.stringify(outcome.diagnostics, null, 2));
            expect(outcome.status).toBe(0);
            expect(JSON.parse(outcome.stdout)).toEqual(EXPECTED_DRIVER_OUTPUT);
        });

        it('builds the staged browser module and runs it (ts-browser)', async () => {
            const { result, destination } = assemble('ts-browser', abi);
            const paths = result.files.map((file) => file.path);
            expect(paths).toContain('dist/host/ts/laminar_generated/program.js');
            expect(paths).toContain('dist/host/ts/host.js');
            const programJs = readFileSync(
                join(destination, 'dist/host/ts/laminar_generated/program.js'),
                'utf8',
            );
            expect(programJs).not.toMatch(/\bnode:/);
            const built = (await import(
                join(destination, 'dist/host/ts/laminar_generated/program.js')
            )) as Program;
            expect(built.appOpt!(some('a'))).toEqual(some('a!'));
            expect(built.appOpt!(none)).toEqual(none);
            expect(built.echoNested!(some(none))).toEqual(some(none));
            expect(treeDepth(built.echoTreeOpt!(some(treeOfDepth(CAP))).items[0])).toBe(CAP);
            expect(() => built.echoTreeOpt!(some(treeOfDepth(CAP + 1)))).toThrow(
                /nesting is deeper than 1000 levels/,
            );
        });
    });
}

// ABI 3, the reference interface. Values cross by reference: an option is the program's own
// `{ tag, items }` value, built with the generated `Option` constructors, and a host operation
// receives and returns the same objects. Both profiles are typechecked under `--strict` and run in
// process.
// Several instantiations of `Option` get fingerprinted names (`Option_<fp>`), so the host and driver
// build values as the layout the declarations describe: `{ tag, items }`, `items` present for `None`.
const OPTION_HOST_3 = String.raw`import type { LmHostOperations } from './laminar_generated/bindings.js';

export const hostOperations: LmHostOperations = {
    hostLookup: (a0) => a0,
    hostFailing: (n) => n + 1,
};
`;

const DRIVER_3 = String.raw`import type { LmProgramExports } from './laminar_generated/bindings.js';
import { createProgram } from './laminar_generated/program.js';
import { hostOperations } from './host.js';

const program = createProgram(hostOperations);
export const echo: LmProgramExports['echoOpt'] = program.echoOpt;
export const sample = program.appOpt({ tag: 'Some', items: ['a'] });
export const nothing = program.appOpt({ tag: 'None', items: [] });
`;

describe('ts Option: ABI 3 reference interface', () => {
    for (const profile of ['ts-node', 'ts-browser'] as const) {
        it(`emits, typechecks the host and runs in process for ${profile}`, async () => {
            const emitted = emitOptions(profile, 3);
            const root = stage(emitted, OPTION_HOST_3, DRIVER_3);
            configure(root, profile);
            run(process.execPath, [tscBin, '--project', join(root, 'tsconfig.json')], root);
            // Several instantiations of `Option` in this corpus, so the sum is named `Option_<fp>`.
            const declarations = readFileSync(
                join(root, 'dist/host/ts/laminar_generated/bindings.d.ts'),
                'utf8',
            );
            expect(declarations).toMatch(/echoOpt\(a0: (Option_[0-9a-f]{8})\): \1;/);
            const module = (await import(
                join(root, 'host/ts/laminar_generated/program.ts')
            )) as Program;
            const host = (await import(join(root, 'host/ts/host.ts'))) as {
                hostOperations: Record<string, (...args: unknown[]) => unknown>;
            };
            const instance = module.createProgram(host.hostOperations);
            // The layout has `items` present for `None` too.
            const engineNone = { tag: 'None', items: [] };
            expect(instance.echoOpt(some('a'))).toEqual(some('a'));
            // By reference: the program returns the value the host passed in, not a copy.
            const given = some('ref');
            expect(instance.echoOpt(given)).toBe(given);
            // The host operation is the identity, so the value is not rebuilt on the way back.
            expect(instance.appOpt(some('a'))).toEqual(some('a'));
            expect(instance.appOpt(engineNone)).toEqual(engineNone);
            const nestedNone = { tag: 'Some', items: [engineNone] };
            expect(instance.echoNested(nestedNone)).toBe(nestedNone);
            expect(instance.echoNested(engineNone)).toEqual(engineNone);
        }, 120000);
    }
});
