// Platform unions 04 stage 4: recursive types and nominal sums across the TypeScript profiles'
// boundary. A host passes and receives ordinary nested JavaScript values (a discriminated object
// tree for a recursive union, a plain object for a recursive record); the program converts them in
// generated named adapter functions that call each other at a back-reference, copy every node and
// count the nesting depth against `LM_WIRE_MAX_DEPTH`. The corpus covers a recursive union through
// a list (`Tree`), direct recursion (`Chain`), a recursive record, mutual recursion, a generic
// recursive sum (`Node(Msg)`, tea-ui's shape), depth at and over the cap, a cyclic host object,
// aliasing, shared substructure, malformed input in both directions, a recursive value in a
// checked-error payload, staging for Node and browsers, the emitted declarations, and that the C
// and Go profiles accept a recursive boundary too. `Option(t)` is an ordinary nominal sum here, not
// a special case: its public TypeScript form and the copy, depth and malformed-input rules for it
// are covered in ts-options.test.ts.
import { afterAll, describe, expect, it } from 'bun:test';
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
import { defaultAssemblyDrivers, defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';
import { buildFixture, validateFixture } from './helpers.ts';
import { tsTarget } from '@/src/backend/target.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = (prefix: string): string => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    return root;
};

const HOST_MODULE = `alias HostError = [Broken(String), Bad(Lookup.Tree)]
type Lookup = {}
impl Lookup {
    type Tree = [Leaf(Int), Branch(List(Tree))]
    type Chain = [End, Link(Int, Chain)]
    type Dir = {name: String, size: Int, kids: List(Dir)}
    type A = [X(Int), Y(B)]
    type B = [Z, W(A)]
    type Msg = [Add(String), Done, Remove(Int)]
    type Node(m) = [Text(String), Column(List(Node(m))), Button(String, m)]
    type Cell = {value: Int, next: [Nothing, Next(Cell)]}
    tree :: (mut Tree) => mut Tree
    fn tree(mut t) { t }
    chain :: (mut Chain) => mut Chain
    fn chain(mut c) { c }
    dir :: (mut Dir) => mut Dir
    fn dir(mut d) { d }
    mutual :: (mut A) => mut B
    fn mutual(mut a) { Z }
    view :: (mut Node(Msg)) => mut Node(Msg)
    fn view(mut n) { n }
    cell :: (mut Cell) => mut Cell
    fn cell(mut c) { c }
    msg :: (mut Msg) => mut Msg
    fn msg(mut m) { m }
    failing :: (mut Int) ={HostError}> mut Tree
    fn failing(mut n) { Leaf(n) }
    plain :: (mut Int) => mut Int
    fn plain(mut n) { n }
    type Spot = {x: Int, y: Int}
    type Figure = {at: Spot, label: Option(String)}
}

appTree :: (mut Lookup.Tree) => mut Lookup.Tree
fn appTree(mut t) { Lookup.tree(t) }
appChain :: (mut Lookup.Chain) => mut Lookup.Chain
fn appChain(mut c) { Lookup.chain(c) }
appDir :: (mut Lookup.Dir) => mut Lookup.Dir
fn appDir(mut d) { Lookup.dir(d) }
appMutual :: (mut Lookup.A) => mut Lookup.B
fn appMutual(mut a) { Lookup.mutual(a) }
appView :: (mut Lookup.Node(Lookup.Msg)) => mut Lookup.Node(Lookup.Msg)
fn appView(mut n) { Lookup.view(n) }
appCell :: (mut Lookup.Cell) => mut Lookup.Cell
fn appCell(mut c) { Lookup.cell(c) }
appMsg :: (mut Lookup.Msg) => mut Lookup.Msg
fn appMsg(mut m) { Lookup.msg(m) }
appFailing :: (mut Int) => mut [Ok(Lookup.Tree), Broke(String), Bad(Lookup.Tree)]
fn appFailing(mut n) {
    try { Ok(Lookup.failing(n)) } catch {
        mut Broken(message) -> Broke(message)
        mut Bad(tree) -> Bad(tree)
    }
}
appPlain :: (mut Int) => mut Int
fn appPlain(mut n) { Lookup.plain(n) }
appShape :: (mut Lookup.Figure) => mut Lookup.Figure
fn appShape(mut s) { Lookup.Figure.{at: Lookup.Spot.{x: s.at.x + 1, y: s.at.y}, label: s.label} }
appOption :: (mut Option(Int)) => mut Option(Int)
fn appOption(mut o) {
    match o {
        mut Some(n) -> Some(n + 1)
        None -> None
    }
}
echoTree :: (mut Lookup.Tree) => mut Lookup.Tree
fn echoTree(mut t) { t }
echoChain :: (mut Lookup.Chain) => mut Lookup.Chain
fn echoChain(mut c) { c }
echoDir :: (mut Lookup.Dir) => mut Lookup.Dir
fn echoDir(mut d) { d }
`;

const HOSTED = ['tree', 'chain', 'dir', 'mutual', 'view', 'cell', 'msg', 'failing', 'plain'];
const EXPORTS = [
    'appTree',
    'appChain',
    'appDir',
    'appMutual',
    'appView',
    'appCell',
    'appMsg',
    'appFailing',
    'appPlain',
    'appShape',
    'appOption',
    'echoTree',
    'echoChain',
    'echoDir',
];
const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

type Profile = 'ts-node' | 'ts-browser';

function emitCorpus(
    profile: Profile,
    optimize = true,
    module = HOST_MODULE,
    hosted: readonly string[] = HOSTED,
    exported: readonly string[] = EXPORTS,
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
        target: tsTarget('recursive', profile === 'ts-browser' ? { features: ['browser'] } : {}),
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
            abiVersion: 1,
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
    return emitBoundary(checked.value, defaultBoundaryTargets, { optimization: { optimize } });
}

const fileText = (emitted: EmittedBoundary, path: string): string =>
    emitted.files.find((file) => file.path === path)?.text ??
    (() => {
        throw Error(`No emitted file ${path}`);
    })();

type Json = { tag: string; items?: unknown[] };

const HOST = String.raw`
import { LaminarThrow } from './laminar_generated/program.js';

export const control = { mode: 'normal' };
export const stats = {
    calls: 0,
    tree: undefined as any,
    given: undefined as any,
    reenter: undefined as (() => unknown) | undefined,
};

const bump = (t: any): any =>
    t.tag === 'Leaf'
        ? { tag: 'Leaf', items: [t.items[0] + 1] }
        : { tag: 'Branch', items: [t.items[0].map(bump)] };

const chainOf = (links: number): any => {
    let out: any = { tag: 'End' };
    for (let i = links; i > 0; i--) out = { tag: 'Link', items: [i, out] };
    return out;
};

export function hostTree(a0: any): any {
    stats.calls++;
    stats.tree = a0;
    if (control.mode === 'reenter') stats.reenter!();
    if (control.mode === 'cyclic') {
        const loop: any = { tag: 'Branch', items: [[]] };
        loop.items[0].push(loop);
        return loop;
    }
    if (control.mode === 'badTag') return { tag: 'Branch', items: [[{ tag: 'Leaf', items: [1] }, { tag: 'Nope' }]] };
    if (control.mode === 'badLeaf') return { tag: 'Branch', items: [[{ tag: 'Branch', items: [[{ tag: 'Leaf', items: ['x'] }]] }]] };
    if (control.mode === 'badArity') return { tag: 'Branch', items: [[{ tag: 'Leaf', items: [] }]] };
    if (control.mode === 'notArray') return { tag: 'Branch', items: [3] };
    if (control.mode === 'sparse') {
        const sparse: any[] = [];
        sparse.length = 1;
        return { tag: 'Branch', items: [sparse] };
    }
    if (control.mode === 'nullChild') return { tag: 'Branch', items: [[null]] };
    if (control.mode === 'tooDeep') {
        let out: any = { tag: 'Leaf', items: [0] };
        for (let i = 1; i < ${LM_WIRE_MAX_DEPTH} + 1; i++) out = { tag: 'Branch', items: [[out]] };
        return out;
    }
    if (control.mode === 'atCap') {
        let out: any = { tag: 'Leaf', items: [0] };
        for (let i = 1; i < ${LM_WIRE_MAX_DEPTH}; i++) out = { tag: 'Branch', items: [[out]] };
        return out;
    }
    const out = bump(a0);
    stats.given = out;
    return out;
}

export function hostChain(a0: any): any {
    stats.calls++;
    if (control.mode === 'tooDeep') return chainOf(${LM_WIRE_MAX_DEPTH});
    if (control.mode === 'atCap') return chainOf(${LM_WIRE_MAX_DEPTH} - 1);
    return a0;
}

export function hostDir(a0: any): any {
    stats.calls++;
    if (control.mode === 'badKids') return { name: 'x', size: 1, kids: [{ name: 'y', size: 'z', kids: [] }] };
    if (control.mode === 'missingKids') return { name: 'x', size: 1 };
    const rename = (d: any): any => ({ name: d.name + '!', size: d.size + 1, kids: d.kids.map(rename) });
    return rename(a0);
}

export function hostMutual(a0: any): any {
    stats.calls++;
    return { tag: 'W', items: [a0] };
}

export function hostView(a0: any): any {
    stats.calls++;
    return {
        tag: 'Column',
        items: [[a0, { tag: 'Text', items: ['footer'] }, { tag: 'Button', items: ['go', { tag: 'Add', items: ['made'] }] }]],
    };
}

export function hostCell(a0: any): any {
    stats.calls++;
    return { value: a0.value + 1, next: a0.next };
}

export function hostMsg(a0: any): any {
    stats.calls++;
    if (control.mode === 'badMsg') return { tag: 'Remove', items: ['one'] };
    return a0;
}

export function hostFailing(a0: number): any {
    stats.calls++;
    if (control.mode === 'broken') throw new LaminarThrow({ tag: 'Broken', items: ['boom'] });
    if (control.mode === 'bad')
        throw new LaminarThrow({ tag: 'Bad', items: [{ tag: 'Branch', items: [[{ tag: 'Leaf', items: [a0] }, { tag: 'Leaf', items: [a0 + 1] }]] }] });
    if (control.mode === 'badBad')
        throw new LaminarThrow({ tag: 'Bad', items: [{ tag: 'Branch', items: [[{ tag: 'Leaf', items: ['no'] }]] }] });
    return { tag: 'Leaf', items: [a0] };
}

export function hostPlain(n: number): number {
    stats.calls++;
    return n + 1;
}
`;

const DRIVER = String.raw`
import * as program from './laminar_generated/program.js';

declare const console: { log(text: string): void };

type Tree = Parameters<typeof program.appTree>[0];

const out: Record<string, unknown> = {};
const input: Tree = { tag: 'Branch', items: [[{ tag: 'Leaf', items: [1] }, { tag: 'Branch', items: [[{ tag: 'Leaf', items: [2] }]] }]] };
out.tree = program.appTree(input);
out.echo = program.echoTree(input);
out.chain = program.echoChain({ tag: 'Link', items: [1, { tag: 'Link', items: [2, { tag: 'End' }] }] });
out.dir = program.echoDir({ name: 'root', size: 1, kids: [{ name: 'leaf', size: 2, kids: [] }] });
out.plain = program.appPlain(41);
// Nesting at the cap converts under Node's default stack, and one more level is a clean failure.
const nest = (levels: number): Tree => {
    let value: Tree = { tag: 'Leaf', items: [0] };
    for (let level = 1; level < levels; level++) value = { tag: 'Branch', items: [[value]] };
    return value;
};
const measure = (tree: Tree): number => {
    let levels = 1;
    for (let node = tree; node.tag === 'Branch'; node = node.items[0][0]!) levels++;
    return levels;
};
out.atCap = measure(program.appTree(nest(${LM_WIRE_MAX_DEPTH})));
try {
    program.appTree(nest(${LM_WIRE_MAX_DEPTH} + 1));
    out.overCap = 'accepted';
} catch (error) {
    out.overCap = (error as Error).message.replace(/^[^:]*: /, '');
}
console.log(JSON.stringify(out));
`;

const EXPECTED_DRIVER_OUTPUT = {
    tree: {
        tag: 'Branch',
        items: [
            [
                { tag: 'Leaf', items: [2] },
                { tag: 'Branch', items: [[{ tag: 'Leaf', items: [3] }]] },
            ],
        ],
    },
    echo: {
        tag: 'Branch',
        items: [
            [
                { tag: 'Leaf', items: [1] },
                { tag: 'Branch', items: [[{ tag: 'Leaf', items: [2] }]] },
            ],
        ],
    },
    chain: { tag: 'Link', items: [1, { tag: 'Link', items: [2, { tag: 'End' }] }] },
    dir: { name: 'root', size: 1, kids: [{ name: 'leaf', size: 2, kids: [] }] },
    plain: 42,
    atCap: LM_WIRE_MAX_DEPTH,
    overCap: `nesting is deeper than ${LM_WIRE_MAX_DEPTH} levels`,
};

function stage(emitted: EmittedBoundary, host = HOST): string {
    const root = temp('boundary-ts-recursive-');
    const files: Record<string, string> = {
        'host/ts/host.ts': host,
        'host/ts/driver.ts': DRIVER,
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
    stats: { calls: number; tree?: any; given?: any; reenter?: () => unknown };
};

async function load(optimize: boolean) {
    const root = stage(emitCorpus('ts-node', optimize));
    const program = (await import(join(root, 'host/ts/laminar_generated/program.ts'))) as Program;
    const host = (await import(join(root, 'host/ts/host.ts'))) as unknown as Host;
    return { root, program, host };
}

const run = (command: string, args: string[], cwd: string) => {
    const out = spawnSync(command, args, { cwd, encoding: 'utf8' });
    if (out.status !== 0) throw Error(`${command}: ${out.status}\n${out.stdout}\n${out.stderr}`);
    return out.stdout;
};

const thrown = (call: () => unknown): Error => {
    try {
        call();
    } catch (error) {
        return error as Error;
    }
    throw Error('expected the call to throw');
};

const leaf = (n: number): Json => ({ tag: 'Leaf', items: [n] });
const branch = (...kids: Json[]): Json => ({ tag: 'Branch', items: [kids] });
/** A tree with exactly `levels` nested `Tree` values on its longest path (one leaf at the bottom). */
function treeOfDepth(levels: number): Json {
    let out = leaf(0);
    for (let level = 1; level < levels; level++) out = branch(out);
    return out;
}
/** A chain of `links` links ending in `End`: `links + 1` levels. */
function chainOf(links: number): Json {
    let out: Json = { tag: 'End' };
    for (let i = links; i > 0; i--) out = { tag: 'Link', items: [i, out] };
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
const bumped = (tree: Json): Json =>
    tree.tag === 'Leaf'
        ? leaf((tree.items![0] as number) + 1)
        : branch(...(tree.items![0] as Json[]).map(bumped));

const CAP = LM_WIRE_MAX_DEPTH;

for (const optimize of [true, false])
    describe(`ts-node recursive types (optimization ${optimize ? 'on' : 'off'})`, () => {
        let ctx!: Awaited<ReturnType<typeof load>>;
        const reset = () => {
            ctx.host.control.mode = 'normal';
            ctx.host.stats.reenter = undefined;
        };
        const invalid = (call: () => unknown, pattern: RegExp) => {
            const before = ctx.host.stats.calls;
            const error = thrown(call);
            expect(error.name).toBe('LaminarTrap');
            expect((error as Error & { code?: string }).code).toBe('invalid-value');
            expect(error.message).toMatch(pattern);
            // A validation failure never reaches the host, and the entry guard is released.
            expect(ctx.host.stats.calls).toBe(before);
            expect(ctx.program.appPlain!(1)).toBe(2);
        };
        const badResult = (mode: string, call: () => unknown, pattern: RegExp) => {
            ctx.host.control.mode = mode;
            const error = thrown(call);
            expect(error.name).toBe('LaminarTrap');
            expect((error as Error & { code?: string }).code).toBe('invalid-value');
            expect(error.message).toMatch(pattern);
            expect(error.name).not.toBe('LaminarThrow');
            reset();
            expect(ctx.program.appPlain!(1)).toBe(2);
        };

        it('loads the generated program and host', async () => {
            ctx = await load(optimize);
        });

        it('round trips a recursive union through a list as an ordinary object tree', () => {
            reset();
            const input = branch(leaf(1), branch(leaf(2), branch()), leaf(3));
            const result = ctx.program.appTree!(input);
            expect(result).toEqual(bumped(input));
            expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
            expect(Array.isArray(result.items[0])).toBe(true);
            // The host saw plain nested objects and arrays, never a cons chain or a box.
            expect(ctx.host.stats.tree).toEqual(input);
            expect(ctx.program.echoTree!(input)).toEqual(input);
            expect(ctx.program.echoTree!(leaf(7))).toEqual(leaf(7));
            expect(ctx.program.echoTree!(branch())).toEqual(branch());
        });

        it('converts a declared nominal record through its box and Option as a tagged sum', () => {
            reset();
            // The program reads the fields of the records it was given (`s.at.x`), so the conversion has to
            // unbox on the way in and box on the way out.
            const shape = { at: { x: 1, y: 2 }, label: { tag: 'Some', items: ['a'] } };
            expect(ctx.program.appShape!(shape)).toEqual({
                at: { x: 2, y: 2 },
                label: { tag: 'Some', items: ['a'] },
            });
            expect(ctx.program.appShape!({ at: { x: 5, y: 0 }, label: { tag: 'None' } })).toEqual({
                at: { x: 6, y: 0 },
                label: { tag: 'None' },
            });
            expect(ctx.program.appOption!({ tag: 'Some', items: [41] })).toEqual({
                tag: 'Some',
                items: [42],
            });
            expect(ctx.program.appOption!({ tag: 'None' })).toEqual({ tag: 'None' });
            invalid(
                () => ctx.program.appShape!({ at: { x: 1 }, label: { tag: 'None' } }),
                /missing property y/,
            );
            invalid(
                () =>
                    ctx.program.appShape!({
                        at: { x: 1, y: 1 },
                        label: { tag: 'Some', items: [3] },
                    }),
                /expected a string/,
            );
            invalid(() => ctx.program.appOption!({ tag: 'Maybe' }), /unknown case "Maybe"/);
        });

        it('round trips direct recursion, a recursive record and mutual recursion', () => {
            reset();
            const chain = chainOf(5);
            expect(ctx.program.appChain!(chain)).toEqual(chain);
            expect(ctx.program.echoChain!({ tag: 'End' })).toEqual({ tag: 'End' });
            expect(Object.hasOwn(ctx.program.echoChain!({ tag: 'End' }), 'items')).toBe(false);
            const dir = {
                name: 'root',
                size: 1,
                kids: [
                    { name: 'a', size: 2, kids: [] },
                    { name: 'b', size: 3, kids: [{ name: 'c', size: 4, kids: [] }] },
                ],
            };
            expect(ctx.program.echoDir!(dir)).toEqual(dir);
            expect(ctx.program.appDir!(dir)).toEqual({
                name: 'root!',
                size: 2,
                kids: [
                    { name: 'a!', size: 3, kids: [] },
                    { name: 'b!', size: 4, kids: [{ name: 'c!', size: 5, kids: [] }] },
                ],
            });
            const a = {
                tag: 'Y',
                items: [{ tag: 'W', items: [{ tag: 'Y', items: [{ tag: 'Z' }] }] }],
            };
            expect(ctx.program.appMutual!(a)).toEqual({ tag: 'W', items: [a] });
            const cell = {
                value: 1,
                next: { tag: 'Next', items: [{ value: 2, next: { tag: 'Nothing' } }] },
            };
            expect(ctx.program.appCell!(cell)).toEqual({
                value: 2,
                next: { tag: 'Next', items: [{ value: 2, next: { tag: 'Nothing' } }] },
            });
        });

        it('crosses a generic recursive sum and a plain nominal sum', () => {
            reset();
            const view = {
                tag: 'Column',
                items: [
                    [
                        { tag: 'Button', items: ['ok', { tag: 'Remove', items: [3] }] },
                        { tag: 'Text', items: ['hi'] },
                    ],
                ],
            };
            expect(ctx.program.appView!(view)).toEqual({
                tag: 'Column',
                items: [
                    [
                        view,
                        { tag: 'Text', items: ['footer'] },
                        { tag: 'Button', items: ['go', { tag: 'Add', items: ['made'] }] },
                    ],
                ],
            });
            for (const msg of [
                { tag: 'Add', items: ['x'] },
                { tag: 'Done' },
                { tag: 'Remove', items: [9] },
            ])
                expect(ctx.program.appMsg!(msg)).toEqual(msg);
            invalid(() => ctx.program.appMsg!({ tag: 'Nope' }), /parameter 0: unknown case "Nope"/);
            invalid(
                () =>
                    ctx.program.appView!({
                        tag: 'Column',
                        items: [[{ tag: 'Button', items: ['ok', { tag: 'Add', items: [1] }] }]],
                    }),
                /parameter 0\.Column\.items\[0\]\[0\]\.Button\.items\[1\]\.Add\.items\[0\]: expected a string/,
            );
            badResult(
                'badMsg',
                () => ctx.program.appMsg!({ tag: 'Done' }),
                /result\.Remove\.items\[0\]: expected a safe integer/,
            );
        });

        it('converts deep and wide trees', () => {
            reset();
            const deep = treeOfDepth(500);
            expect(treeDepth(ctx.program.echoTree!(deep))).toBe(500);
            expect(treeDepth(ctx.program.appTree!(deep))).toBe(500);
            const wide = branch(...Array.from({ length: 20_000 }, (_, i) => leaf(i)));
            const result = ctx.program.appTree!(wide);
            expect(result.items[0]).toHaveLength(20_000);
            expect(result.items[0][19_999]).toEqual(leaf(20_000));
            // A complete binary tree: many nodes, shallow.
            const complete = (levels: number): Json =>
                levels === 1 ? leaf(levels) : branch(complete(levels - 1), complete(levels - 1));
            const tree = complete(12);
            expect(ctx.program.echoTree!(tree)).toEqual(tree);
        });

        it('accepts a value exactly at the depth cap and rejects one level more', () => {
            reset();
            const atCap = treeOfDepth(CAP);
            expect(treeDepth(ctx.program.echoTree!(atCap))).toBe(CAP);
            expect(treeDepth(ctx.program.appTree!(atCap))).toBe(CAP);
            invalid(
                () => ctx.program.echoTree!(treeOfDepth(CAP + 1)),
                new RegExp(`parameter 0.*: nesting is deeper than ${CAP} levels`),
            );
            invalid(
                () => ctx.program.appTree!(treeOfDepth(CAP + 1)),
                /nesting is deeper than 1000 levels/,
            );
            invalid(
                () => ctx.program.appTree!(treeOfDepth(CAP * 20)),
                /nesting is deeper than 1000 levels/,
            );
            // The same rule for direct recursion: `n` links are `n + 1` levels.
            expect(ctx.program.echoChain!(chainOf(CAP - 1))).toEqual(chainOf(CAP - 1));
            invalid(
                () => ctx.program.echoChain!(chainOf(CAP)),
                /nesting is deeper than 1000 levels/,
            );
        });

        it('converts chains of 900 and rejects 1100 links', () => {
            reset();
            expect(ctx.program.echoChain!(chainOf(900))).toEqual(chainOf(900));
            expect(ctx.program.appChain!(chainOf(900))).toEqual(chainOf(900));
            invalid(
                () => ctx.program.echoChain!(chainOf(1100)),
                /parameter 0.*: nesting is deeper than 1000 levels/,
            );
            invalid(
                () => ctx.program.appChain!(chainOf(1100)),
                /nesting is deeper than 1000 levels/,
            );
        });

        it('applies the cap to hosted results as well', () => {
            reset();
            ctx.host.control.mode = 'atCap';
            expect(treeDepth(ctx.program.appTree!(leaf(1)))).toBe(CAP);
            expect(ctx.program.appChain!({ tag: 'End' })).toEqual(chainOf(CAP - 1));
            reset();
            badResult(
                'tooDeep',
                () => ctx.program.appTree!(leaf(1)),
                /result.*: nesting is deeper than 1000 levels/,
            );
            badResult(
                'tooDeep',
                () => ctx.program.appChain!({ tag: 'End' }),
                /result.*: nesting is deeper than 1000 levels/,
            );
        });

        it('rejects a cyclic host object instead of looping', () => {
            reset();
            const loop: any = { tag: 'Branch', items: [[]] };
            loop.items[0].push(loop);
            invalid(
                () => ctx.program.echoTree!(loop),
                /parameter 0.*: nesting is deeper than 1000 levels/,
            );
            invalid(() => ctx.program.appTree!(loop), /nesting is deeper than 1000 levels/);
            const chain: any = { tag: 'Link', items: [1, undefined] };
            chain.items[1] = chain;
            invalid(() => ctx.program.echoChain!(chain), /nesting is deeper than 1000 levels/);
            const dir: any = { name: 'x', size: 1, kids: [] };
            dir.kids.push(dir);
            invalid(() => ctx.program.echoDir!(dir), /nesting is deeper than 1000 levels/);
            badResult(
                'cyclic',
                () => ctx.program.appTree!(leaf(1)),
                /result.*: nesting is deeper than 1000 levels/,
            );
        });

        it('copies in both directions: neither side aliases the other', () => {
            reset();
            const input: any = branch(leaf(1), branch(leaf(2)));
            const result = ctx.program.appTree!(input);
            const { tree, given } = ctx.host.stats;
            expect(tree).not.toBe(input);
            expect(tree.items[0]).not.toBe(input.items[0]);
            expect(tree.items[0][1]).not.toBe(input.items[0][1]);
            expect(result).not.toBe(given);
            expect(result.items[0][1]).not.toBe(given.items[0][1]);
            // Mutating either side later is invisible to the other.
            input.items[0][0].items[0] = 100;
            input.items[0].push(leaf(9));
            given.items[0][0].items[0] = 200;
            expect(tree).toEqual(branch(leaf(1), branch(leaf(2))));
            expect(result).toEqual(branch(leaf(2), branch(leaf(3))));
            // A second call is independent of the first call's result.
            expect(ctx.program.appTree!(leaf(5))).toEqual(leaf(6));
            expect(result).toEqual(branch(leaf(2), branch(leaf(3))));
            // The program's own value does not alias the host's input either.
            const echoed = ctx.program.echoTree!(input);
            expect(echoed).not.toBe(input);
            expect(echoed.items[0][0]).not.toBe(input.items[0][0]);
        });

        it('accepts shared substructure (a DAG) and returns independent copies', () => {
            reset();
            const shared = leaf(4);
            const inner = branch(shared, shared);
            const input = branch(inner, inner, shared);
            const result = ctx.program.echoTree!(input);
            expect(result).toEqual(input);
            expect(result.items[0][0]).not.toBe(result.items[0][1]);
            expect(result.items[0][0].items[0][0]).not.toBe(result.items[0][0].items[0][1]);
            expect(ctx.program.appTree!(input)).toEqual(bumped(input));
        });

        it('carries a recursive value in a checked-error payload next to a real declared error', () => {
            reset();
            expect(ctx.program.appFailing!(3)).toEqual({ tag: 'Ok', items: [leaf(3)] });
            ctx.host.control.mode = 'broken';
            expect(ctx.program.appFailing!(3)).toEqual({ tag: 'Broke', items: ['boom'] });
            ctx.host.control.mode = 'bad';
            expect(ctx.program.appFailing!(3)).toEqual({
                tag: 'Bad',
                items: [branch(leaf(3), leaf(4))],
            });
            ctx.host.control.mode = 'badBad';
            const error = thrown(() => ctx.program.appFailing!(3));
            expect(error.name).toBe('LaminarTrap');
            expect((error as Error & { code?: string }).code).toBe('invalid-value');
            expect(error.message).toMatch(
                /hosted hostFailing error\.Bad\.items\[0\]\.Branch\.items\[0\]\[0\]\.Leaf\.items\[0\]: expected a safe integer/,
            );
            reset();
            expect(ctx.program.appPlain!(1)).toBe(2);
        });

        it('rejects malformed exported-wrapper input at a path before the program or host runs', () => {
            reset();
            invalid(
                () => ctx.program.appTree!({ tag: 'Nope' }),
                /parameter 0: unknown case "Nope"/,
            );
            invalid(
                () => ctx.program.appTree!(branch(leaf(1), { tag: 'Nope' })),
                /parameter 0\.Branch\.items\[0\]\[1\]: unknown case "Nope"/,
            );
            invalid(
                () => ctx.program.appTree!(branch(branch({ tag: 'Leaf', items: ['x'] }))),
                /parameter 0\.Branch\.items\[0\]\[0\]\.Branch\.items\[0\]\[0\]\.Leaf\.items\[0\]: expected a safe integer/,
            );
            invalid(
                () => ctx.program.appTree!(branch({ tag: 'Leaf', items: [] })),
                /\.Leaf: expected 1 payload item\(s\), got 0/,
            );
            invalid(
                () => ctx.program.appTree!({ tag: 'Branch', items: [3] }),
                /parameter 0\.Branch\.items\[0\]: expected an array/,
            );
            invalid(
                () => ctx.program.appTree!(branch(null as never)),
                /parameter 0\.Branch\.items\[0\]\[0\]: expected an object/,
            );
            invalid(() => ctx.program.appTree!(null), /parameter 0: expected an object/);
            invalid(
                () =>
                    ctx.program.appChain!({
                        tag: 'Link',
                        items: [1, { tag: 'Link', items: [2, 3] }],
                    }),
                /parameter 0\.Link\.items\[1\]\.Link\.items\[1\]: expected an object/,
            );
            invalid(
                () => ctx.program.appDir!({ name: 'a', size: 1, kids: [{ name: 'b', size: 1 }] }),
                /parameter 0\.kids\[0\]: missing property kids/,
            );
            invalid(
                () =>
                    ctx.program.appDir!({
                        name: 'a',
                        size: 1,
                        kids: [{ name: 'b', size: '1', kids: [] }],
                    }),
                /parameter 0\.kids\[0\]\.size: expected a safe integer/,
            );
            const accessor: any = { tag: 'Leaf' };
            Object.defineProperty(accessor, 'items', { get: () => [1] });
            invalid(() => ctx.program.appTree!(branch(accessor)), /property items is an accessor/);
            invalid(
                () => ctx.program.appChain!({ tag: 'End', items: [1] }),
                /a case without a payload must omit items/,
            );
        });

        it('rejects malformed hosted results as invalid-value, before use', () => {
            reset();
            badResult(
                'badTag',
                () => ctx.program.appTree!(leaf(1)),
                /result\.Branch\.items\[0\]\[1\]: unknown case "Nope"/,
            );
            badResult(
                'badLeaf',
                () => ctx.program.appTree!(leaf(1)),
                /result\.Branch\.items\[0\]\[0\]\.Branch\.items\[0\]\[0\]\.Leaf\.items\[0\]: expected a safe integer/,
            );
            badResult(
                'badArity',
                () => ctx.program.appTree!(leaf(1)),
                /expected 1 payload item\(s\), got 0/,
            );
            badResult(
                'notArray',
                () => ctx.program.appTree!(leaf(1)),
                /result\.Branch\.items\[0\]: expected an array/,
            );
            badResult(
                'sparse',
                () => ctx.program.appTree!(leaf(1)),
                /result\.Branch\.items\[0\]\[0\]|missing property 0/,
            );
            badResult(
                'nullChild',
                () => ctx.program.appTree!(leaf(1)),
                /result\.Branch\.items\[0\]\[0\]: expected an object/,
            );
            badResult(
                'badKids',
                () => ctx.program.appDir!({ name: 'a', size: 1, kids: [] }),
                /result\.kids\[0\]\.size: expected a safe integer/,
            );
            badResult(
                'missingKids',
                () => ctx.program.appDir!({ name: 'a', size: 1, kids: [] }),
                /result: missing property kids/,
            );
        });

        it('keeps the entry guard: a hosted call may not re-enter the program', () => {
            reset();
            ctx.host.control.mode = 'reenter';
            ctx.host.stats.reenter = () => ctx.program.echoTree!(leaf(1));
            const error = thrown(() => ctx.program.appTree!(leaf(1)));
            expect(error.name).toBe('LifecycleError');
            expect(error.message).toBe('entry is not available');
            reset();
            expect(ctx.program.appTree!(leaf(1))).toEqual(leaf(2));
        });

        it('leaves operations without recursive values untouched', () => {
            expect(ctx.program.appPlain!(41)).toBe(42);
        });
    });

describe('ts-node recursive types: generated program and staging', () => {
    const emitted = emitCorpus('ts-node');
    const program = fileText(emitted, 'host/ts/laminar_generated/program.ts');
    const bindings = fileText(emitted, 'host/ts/laminar_generated/bindings.ts');

    it('generates named adapters that call each other and carry the depth', () => {
        expect(program).toContain(`const LM_WIRE_MAX_DEPTH = ${CAP};`);
        expect(program).toContain('function __lm_deep(');
        expect(program).toMatch(
            /function __lm_int_[0-9a-f]{64}\(v: unknown, path: string, d: number\): any \{\n    __lm_deep\(d, path\);/,
        );
        expect(program).toMatch(
            /function __lm_pub_[0-9a-f]{64}\(v: any, d: number\): any \{\n    __lm_deep\(d, 'internal value'\);/,
        );
        // A back-reference is a call with the depth one deeper, never an inline expansion.
        expect(program).toMatch(
            /__lm_int_[0-9a-f]{64}\(__lm_prop\(items, 1, path \+ "\.Link"\), path \+ "\.Link" \+ "\.items\[1\]", d \+ 1\)/,
        );
        // One function per recursive node, whatever the signature position.
        const treeFingerprint = bindings.match(/Wire union ([0-9a-f]{16}): Branch \| Leaf/)![1]!;
        expect(
            program.match(new RegExp(`function __lm_int_${treeFingerprint}[0-9a-f]*\\(`, 'g')),
        ).toHaveLength(1);
        expect(
            program.match(new RegExp(`function __lm_pub_${treeFingerprint}[0-9a-f]*\\(`, 'g')),
        ).toHaveLength(1);
    });

    it('publishes recursive aliases that name themselves', () => {
        expect(bindings).toMatch(
            /export type (LmT_[0-9a-f]{64}) = \{ readonly kids: \1\[\]; readonly name: string; readonly size: number \};/,
        );
        expect(bindings).toMatch(
            /export type (LmU_[0-9a-f]{64}) =\n    \| \{ readonly tag: "End" \}\n    \| \{ readonly tag: "Link"; readonly items: readonly \[number, \1\] \};/,
        );
        expect(bindings).toMatch(
            /\{ readonly tag: "Branch"; readonly items: readonly \[(LmU_[0-9a-f]{64})\[\]\] \}/,
        );
    });

    it('emits identical programs for the Node and browser profiles', () => {
        const browser = emitCorpus('ts-browser');
        expect(fileText(browser, 'host/ts/laminar_generated/program.ts')).toBe(program);
        expect(fileText(browser, 'host/ts/laminar_generated/bindings.ts')).toBe(bindings);
    });

    it('is independent of the order of declarations in the signatures', () => {
        const reordered = emitCorpus(
            'ts-node',
            true,
            HOST_MODULE.replace(
                'appChain :: (mut Lookup.Chain) => mut Lookup.Chain\nfn appChain(mut c) { Lookup.chain(c) }\n',
                '',
            ) +
                'appChain :: (mut Lookup.Chain) => mut Lookup.Chain\nfn appChain(mut c) { Lookup.chain(c) }\n',
        );
        // Same boundary content, so the same recursive adapters (modulo position in the file).
        const names = (text: string) =>
            [...text.matchAll(/function (__lm_(?:int|pub)_\w+)\(/g)].map((m) => m[1]!).sort();
        expect(names(fileText(reordered, 'host/ts/laminar_generated/program.ts'))).toEqual(
            names(program),
        );
    });

    it('changes the lowering and the recipe when the recursive type changes', () => {
        const other = emitCorpus(
            'ts-node',
            true,
            HOST_MODULE.replace('Link(Int, Chain)', 'Link(Float, Chain)'),
        );
        expect(other.abiFingerprint).not.toBe(emitted.abiFingerprint);
        expect(other.loweringFingerprint).not.toBe(emitted.loweringFingerprint);
    });

    it('adds no depth machinery to a boundary without recursion', () => {
        const plain = emitCorpus(
            'ts-node',
            true,
            `type Lookup = {}
impl Lookup {
    type Msg = [Add(String), Done, Remove(Int)]
    msg :: (mut Msg) => mut Msg
    fn msg(mut m) { m }
}
echoMsg :: (mut Lookup.Msg) => mut Lookup.Msg
fn echoMsg(mut m) { Lookup.msg(m) }
`,
            ['msg'],
            ['echoMsg'],
        );
        const text = fileText(plain, 'host/ts/laminar_generated/program.ts');
        expect(text).toContain('function __lm_int_');
        expect(text).not.toContain('__lm_deep');
        expect(text).not.toContain('LM_WIRE_MAX_DEPTH');
    });
});

describe('recursive types: the C and Go profiles accept them', () => {
    const fixture = () =>
        buildFixture({
            modules: {
                '/app/Lookup.lm': `type Lookup = {}
impl Lookup {
    type Tree = [Leaf(Int), Branch(List(Tree))]
    tree :: (mut Tree) => mut Tree
    fn tree(mut t) { t }
}
`,
                '/app/main.lm': 'import Lookup\nfn main() { () }\n()',
            },
            operations: [{ module: '/app/Lookup.lm', name: 'Lookup.tree', ownerId: 'cli' }],
        });

    it('every profile accepts nominal sums and recursion; an explicit false restores the rejection', () => {
        const accepted = validateFixture(fixture());
        expect(accepted.ok).toBe(true);
        const forcedOff = fixture();
        forcedOff.spec.allowNominalSums = false;
        const rejected = validateFixture(forcedOff);
        expect(rejected.ok).toBe(false);
        if (!rejected.ok)
            expect(rejected.diagnostics.map((d) => d.code)).toContain(
                'boundary/unsupported-nominal',
            );
    });

    it('emission accepts a recursive boundary on the C and Go profiles', () => {
        const accepted = validateFixture(fixture());
        if (!accepted.ok) throw Error(JSON.stringify(accepted.diagnostics));
        for (const profile of ['c-native', 'go-native'] as const)
            expect(() =>
                emitBoundary({ ...accepted.value, profile }, defaultBoundaryTargets),
            ).not.toThrow();
    });
});

const encoder = new TextEncoder();

function assemble(profile: Profile) {
    const emitted = emitCorpus(profile);
    const inputs = memoryInputMaterializer({
        files: [
            { path: 'host/ts/host.ts', bytes: encoder.encode(HOST) },
            { path: 'host/ts/driver.ts', bytes: encoder.encode(DRIVER) },
        ],
    });
    const destination = join(temp('boundary-ts-recursive-artifact-'), 'artifact');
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
    return { emitted, result: result.value, destination };
}

describe('ts-node recursive types: built artifact', () => {
    it('builds, inventories the generated modules and runs under Node', () => {
        const { result } = assemble('ts-node');
        const paths = result.files.map((file) => file.path);
        expect(paths).toContain('host/ts/laminar_generated/program.ts');
        expect(paths).toContain('host/ts/laminar_generated/bindings.ts');
        expect(paths).toContain('dist/host/ts/laminar_generated/program.js');
        expect(paths).toContain('dist/host/ts/host.js');
        const outcome = runArtifact(result, { environment: process.env });
        if (!outcome.ok) throw Error(JSON.stringify(outcome.diagnostics, null, 2));
        expect(outcome.status).toBe(0);
        expect(JSON.parse(outcome.stdout)).toEqual(EXPECTED_DRIVER_OUTPUT);
    }, 120000);
});

describe('ts-browser recursive types: staged build', () => {
    it('resolves host imports from staged paths and runs the built modules', async () => {
        const { result, destination } = assemble('ts-browser');
        const paths = result.files.map((file) => file.path);
        expect(paths).toContain('dist/host/ts/laminar_generated/program.js');
        expect(paths).toContain('dist/host/ts/host.js');
        const programJs = readFileSync(
            join(destination, 'dist/host/ts/laminar_generated/program.js'),
            'utf8',
        );
        expect(programJs).toContain('"../host.js"');
        expect(programJs).not.toMatch(/\bnode:/);
        const built = (await import(
            join(destination, 'dist/host/ts/laminar_generated/program.js')
        )) as Program;
        expect(built.appTree!(branch(leaf(1)))).toEqual(branch(leaf(2)));
        expect(built.echoChain!(chainOf(3))).toEqual(chainOf(3));
        expect(() => built.echoChain!(chainOf(CAP))).toThrow(/nesting is deeper than 1000 levels/);
    }, 120000);
});

describe('ts recursive types: emitted declarations', () => {
    const tsc = join(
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

    for (const profile of ['ts-node', 'ts-browser'] as const)
        it(`typechecks the host and driver, narrows a recursive union and emits declarations for ${profile}`, () => {
            const root = stage(emitCorpus(profile));
            // Narrowing on the discriminant must work through the recursive alias.
            writeFileSync(
                join(root, 'host/ts/narrow.ts'),
                `import * as program from './laminar_generated/program.js';
type Tree = Parameters<typeof program.appTree>[0];
type Chain = Parameters<typeof program.appChain>[0];
type Dir = Parameters<typeof program.appDir>[0];
type Node = Parameters<typeof program.appView>[0];
export function leaves(tree: Tree): number {
    if (tree.tag === 'Leaf') return tree.items[0];
    let total = 0;
    for (const kid of tree.items[0]) total += leaves(kid);
    return total;
}
export function links(chain: Chain): number {
    return chain.tag === 'End' ? 0 : 1 + links(chain.items[1]);
}
export function size(dir: Dir): number {
    return dir.size + dir.kids.reduce((sum, kid) => sum + size(kid), 0);
}
export function texts(node: Node): string[] {
    switch (node.tag) {
        case 'Text': return [node.items[0]];
        case 'Column': return node.items[0].flatMap(texts);
        case 'Button': return [node.items[0]];
    }
}
export const built: Tree = { tag: 'Branch', items: [[{ tag: 'Leaf', items: [1] }]] };
`,
            );
            configure(root, profile);
            run(process.execPath, [tsc, '--project', join(root, 'tsconfig.json')], root);
            const declarations = readFileSync(
                join(root, 'dist/host/ts/laminar_generated/program.d.ts'),
                'utf8',
            );
            expect(declarations).toMatch(
                /export declare function appTree\(\w+: LmU_[0-9a-f]{64}\): LmU_[0-9a-f]{64};/,
            );
            expect(declarations).toMatch(
                /export declare function appDir\(\w+: LmT_[0-9a-f]{64}\): LmT_[0-9a-f]{64};/,
            );
            expect(declarations).not.toContain('__lm_');
            const published = readFileSync(
                join(root, 'dist/host/ts/laminar_generated/bindings.d.ts'),
                'utf8',
            );
            expect(published).toMatch(
                /export type (LmT_[0-9a-f]{64}) = \{\s+readonly kids: \1\[\];/,
            );
        }, 120000);

    it('rejects ill-typed callers against the generated declarations', () => {
        const root = stage(emitCorpus('ts-node'));
        writeFileSync(
            join(root, 'host/ts/bad.ts'),
            `import * as program from './laminar_generated/program.js';\n` +
                `export const a = program.appTree({ tag: 'Leaf', items: ['1'] });\n` +
                `export const b = program.appTree({ tag: 'Branch', items: [[{ tag: 'Nope' }]] });\n` +
                `export const c = program.appChain({ tag: 'Link', items: [1] });\n` +
                `export const d = program.appDir({ name: 'a', size: 1 });\n` +
                `export const e: string = program.appChain({ tag: 'End' });\n`,
        );
        writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
        const result = spawnSync(
            process.execPath,
            [
                tsc,
                '--noEmit',
                '--strict',
                '--module',
                'NodeNext',
                '--moduleResolution',
                'NodeNext',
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
        expect(result.stdout.match(/bad\.ts\(\d+,/g)?.length).toBe(5);
    }, 120000);
});
