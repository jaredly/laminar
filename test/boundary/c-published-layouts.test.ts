// Phase 4 of docs/done/c-go-abi3-plan.md: the C layouts, helpers and spans that a host of ABI 3
// compiles against. The host calls the program's functions; `c-reference-entries.test.ts` has entries.
//
//   1. a host       every shape, built, read, counted and copied, with warnings as errors
//   2. names        stable, readable, and apart from each other and from the program's
//   3. fingerprint  the interface's, with the layouts in it
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { emitCBoundarySource, emitCReferenceSource } from '@/src/backends/c/boundary.ts';
import {
    createBoundaryTargets,
    emitBoundary,
    validateBoundary,
    type AssemblyRecipe,
    type BoundaryTarget,
    type ValidatedBoundary,
} from '@/src/boundary/index.ts';
import { backendAvailable } from '../backend/backends.ts';
import { C_HOST, C_PROBE } from './c-published-layouts-host.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { boundaryEffectAliases, cNativeTarget } from './helpers.ts';

setDefaultTimeout(120_000);

type Interface = {
    /** Module `Probe`, without `type Probe`. */
    probe: string;
    hosted?: readonly string[];
    /** Entries by the public symbol of each. */
    entries: Readonly<Record<string, string>>;
};

function boundary(input: Interface, abiVersion = 3): ValidatedBoundary {
    const built = buildBoundaryFixture({
        root: '/main.lm',
        modules: {
            '/main.lm': 'import Probe\n()',
            '/Probe.lm': `type Probe = {}\n${input.probe}\n`,
        },
        operations: (input.hosted ?? []).map((name) => ({
            module: '/Probe.lm',
            name: `Probe.${name}`,
            ownerId: 'fixture',
        })),
        exports: Object.values(input.entries).map((name) => ({ name })),
        profile: 'c-native',
        target: cNativeTarget,
        abiVersion,
        ownerId: 'fixture',
        effectAliases: boundaryEffectAliases,
    });
    const symbols = Object.keys(input.entries);
    const result = validateBoundary(built.program, {
        ...built.spec,
        bindings: {
            kind: 'parsed',
            file: {
                schemaVersion: 1,
                abiVersion,
                hosted: built.operations.map(({ id }, n) => ({
                    operation: id,
                    symbol: `Host${n}`,
                })),
                exports: built.exports.map(({ definition }, n) => ({
                    definition,
                    symbol: symbols[n]!,
                })),
            },
        },
    });
    if (!result.ok) throw Error(result.diagnostics.map((d) => d.message).join('\n'));
    return result.value;
}

const SHAPES: Interface = {
    probe: `impl Probe {
    type Id = {n: Int}
    type Pos = {x: Float, y: Float}
    type Msg = [Add(String), Done, Move(Int, Pos), Remove(Int)]
    type View(m) = [Text(String), Column(List(View(m))), Button(String, m)]
    type opaque Token = String
    type opaque Secret = [Hidden(List(Int)), Shown]
    type Tree = [Leaf, Node(Tree, Int, Tree)]
    type Color = [Red, Green, EOF]
    type Model = {
        at: Pos, color: Color, double: Bool, items: Vector(Int), note: Option(Id),
        pair: (Int, String), raw: Vector(U8), tags: List(String), token: Token, tree: Tree,
    }
    alias Err = [Bad(Model), Worse]
    step :: (mut ~Model, Msg, mut Model) ={Err}> mut Model
    fn step(mut ~m, g, mut o) { o }
    pick :: (Secret, {left: Int, right: String}, {b: [A(Int), B]}) => Option((Int, Pos))
    fn pick(g, h, i) { None }
}
sum :: (Probe.Tree) => Int
fn sum(tree) {
    match tree {
        Leaf -> 0
        Node(left, n, right) -> sum(left) + n + sum(right)
    }
}
join :: (List(String)) => String
fn join(xs) {
    match xs {
        [] -> "."
        [x, ...rest] -> "\${x}\${join(rest)}"
    }
}
count :: (List(Probe.View(Probe.Msg))) => Int
fn count(xs) {
    match xs {
        [] -> 0
        [x, ...rest] -> sizeOf(x) + count(rest)
    }
}
sizeOf :: (Probe.View(Probe.Msg)) => Int
fn sizeOf(view) {
    match view {
        Column(children) -> 1 + count(children)
        _ -> 1
    }
}
sample :: () => Probe.Model
fn sample() {
    {
        at: {x: 1.5, y: 2.5}, color: EOF, double: true, items: [:3, 4, 5:], note: Some({n: 7}),
        pair: (8, "eight"), raw: [:U8.fromInteger(0), U8.fromInteger(255):], tags: ["a", "b"], token: Probe.Token.("t"),
        tree: Node(Node(Leaf, 1, Leaf), 2, Leaf),
    }
}
show :: (Probe.Model) => String
fn show(m) {
    let color = match m.color { Red -> "red"
      Green -> "green"
      EOF -> "eof" }
    let note = match m.note { Some(id) -> id.n
      None -> 0 }
    let (n, name) = m.pair
    "\${m.at.x} \${m.at.y} \${color} \${m.double} \${Vector.size(~m.items)} \${note} \${n} \${name} \${Vector.size(~m.raw)} \${join(m.tags)} \${sum(m.tree)}"
}`,
    hosted: ['step', 'pick'],
    entries: { ShowModel: 'show', Sample: 'sample', SizeOf: 'sizeOf' },
};

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
/** A new directory with `files`. */
function stage(files: Readonly<Record<string, string>>): string {
    const root = mkdtempSync(join(tmpdir(), 'c-published-layouts-'));
    roots.push(root);
    mkdirSync(join(root, 'laminar_generated'));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
    return root;
}
const generated = (emitted: ReturnType<typeof emitCReferenceSource>) => ({
    'laminar_generated/bindings.h': emitted.header,
    'laminar_generated/bindings_internal.h': emitted.internalHeader,
    'laminar_generated/bindings.c': emitted.bindings,
    'laminar_generated/program.c': emitted.program,
});
const run = (root: string, command: string, args: string[]) =>
    spawnSync(command, args, {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, ASAN_OPTIONS: 'detect_stack_use_after_return=1' },
    });
const STRICT = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic'];
function checked(root: string, command: string, args: string[]): void {
    const out = run(root, command, args);
    if (out.status !== 0) throw Error(`${command}: ${out.status}\n${out.stderr}`);
}
const native = backendAvailable('native') && process.platform !== 'win32';

for (const optimize of [false, true])
    describe.skipIf(!native)(`a C host with only the header (optimized=${optimize})`, () => {
        let root: string;
        beforeAll(() => {
            root = stage({
                ...generated(
                    emitCReferenceSource(boundary(SHAPES), { optimization: { optimize } }),
                ),
                'host.c': C_HOST,
                'probe.c': C_PROBE,
            });
            // AddressSanitizer turns the pool off, so what depends on the pool runs apart.
            for (const [name, sanitizers] of [
                ['address', 'address,undefined'],
                ['pooled', 'undefined'],
            ] as const)
                checked(root, 'clang', [
                    ...STRICT,
                    optimize ? '-O2' : '-O0',
                    `-fsanitize=${sanitizers}`,
                    '-fno-sanitize-recover=all',
                    'host.c',
                    'probe.c',
                    'laminar_generated/program.c',
                    'laminar_generated/bindings.c',
                    '-pthread',
                    '-lm',
                    '-o',
                    name,
                ]);
        });
        const scenarios = {
            reads: 'eight\n',
            shows: [
                '1.5 2.5 eof true 3 7 8 eight 2 ab. 3\n',
                '1.5 2.5 red true 3 0 8 eight 2 az. 12\n',
                '1.5 2.5 eof true 3 7 8 eight 2 ab. 3\n',
            ].join(''),
            views: 'go\nright\n',
            lengths: '1000000\n',
            spans: '',
        };
        for (const build of ['address', 'pooled'] as const) {
            for (const [scenario, printed] of Object.entries(scenarios))
                it(`${scenario} (${build})`, () => {
                    const out = run(root, join(root, build), [scenario]);
                    expect([out.stderr, out.status, out.stdout]).toEqual(['', 0, printed]);
                });
            it(`ends the process when a helper runs out of memory (${build})`, () => {
                const out = run(root, join(root, build), ['exhausted']);
                expect(out.signal).toBe('SIGABRT');
                expect(out.stderr).toStartWith('laminar: allocation: ');
            });
        }
    });

const header = (input: Interface): string => emitCReferenceSource(boundary(input)).header;
/** The published types, in order. */
const types = (text: string): string[] =>
    [...text.matchAll(/^typedef struct (lm_\w+) \1;$/gm)].map((m) => m[1]!);

describe('names', () => {
    const entry = (type: string, probe = ''): Interface => ({
        probe: `${probe}\nf :: (${type}) => Int\nfn f(x) { 0 }`,
        entries: { App: 'f' },
    });

    it('follow from the types, whatever else the program has', () => {
        const model = 'impl Probe {\n    type M = {a: Int, s: String}\n}';
        const alone = types(header(entry('Probe.M', model)));
        expect(alone).toEqual(['lm_instance', 'lm_Tuple_Int_String', 'lm_Probe_M']);
        const crowded = header(
            entry(
                'Probe.M',
                `type Other = {b: Bool}
                type Tuple_Int_String = [Clash]
                ${model}
                lm_Probe_M :: (Other, Tuple_Int_String) => Int
                fn lm_Probe_M(m, t) { 1 }
                g :: () => Int
                fn g() { lm_Probe_M({b: true}, Clash) }`,
            ),
        );
        expect(types(crowded)).toEqual(alone);
    });

    it('tell apart types that would share one, and keep the built-in names', () => {
        const names = types(
            header(
                entry(
                    '(Unit, List(()), A_B, A(B))',
                    'type Unit = [Tank, Ship]\ntype A(b) = [A(b)]\ntype B = [B]\ntype A_B = [C]',
                ),
            ),
        );
        expect(new Set(names).size).toBe(names.length);
        expect(names).toContain('lm_Unit');
        expect(names.filter((name) => /^lm_Unit_[0-9a-f]{8}$/.test(name))).toHaveLength(1);
        expect(names.filter((name) => /^lm_A_B_[0-9a-f]{8}$/.test(name))).toHaveLength(2);
    });

    it('are not taken from what C or the header uses', () => {
        const emitted = emitCReferenceSource(
            boundary(
                entry(
                    'Probe.R',
                    `impl Probe {
                        type R = {drop: Int, double: Int, make: Int, value: T}
                        type T = [EOF(Int), NULL, NAN(String, Int)]
                    }`,
                ),
            ),
        );
        expect(emitted.header).toContain('*lm_Probe_R_at_drop(');
        if (!native) return;
        const root = stage({
            ...generated(emitted),
            'host.c':
                '#include <math.h>\n#include <stdio.h>\n#include "./laminar_generated/bindings.h"\n',
        });
        checked(root, 'clang', [
            ...STRICT,
            '-c',
            'host.c',
            'laminar_generated/program.c',
            'laminar_generated/bindings.c',
        ]);
    });

    it('are for the layouts that entries take, give and throw', () => {
        const input = boundary({
            probe: `type Pair = {a: Int, b: String}
f :: (mut ~Pair, mut ~(Int, String), List(Int)) ={[Worse, Bad(Pair)]}> Pair
fn f(mut ~p, mut ~t, xs) { throw Bad(dup(~p)) }`,
            entries: { App: 'f' },
        });
        const { concrete, header } = emitCReferenceSource(input);
        const code = concrete.code.find((c) => c.id === concrete.entries[0])!;
        const abi = concrete.abis.find((a) => a.id === code.abi)!;
        const [pair, tuple, list, result, thrown] = concrete.published!;
        const lent = abi.arguments.slice(0, 2).map((id) => {
            const read = concrete.layouts.find((l) => l.id === id)!.fields[0]!;
            return read.kind === 'pointer' ? read.layout : read;
        });
        expect([...lent, abi.arguments[2], abi.result, abi.error]).toEqual([
            pair,
            tuple,
            list,
            result,
            thrown,
        ]);
        expect(header).toContain(' lm_Union_Bad_Pair_Worse_make_Worse(void)');
    });

    it('publish what an opaque type holds by value, with no way to make it', () => {
        const text = header(SHAPES);
        expect(text).toContain('struct lm_Probe_Secret {');
        expect(text).toContain('void lm_Probe_Secret_drop(lm_Probe_Secret value);');
        expect(text).not.toContain('lm_Probe_Secret_make');
        // Only the opaque type holds one, so a host never has one apart.
        expect(text).toContain('struct lm_List_Int {');
        expect(text).not.toContain('lm_List_Int_drop');
    });

    it('publish a function, but only the record of one that an opaque type hides', () => {
        const hidden = 'impl Probe {\n    type opaque F = [F((Int) ={![]}> Int)]\n}';
        expect(header(entry('(Int) ={![]}> Int'))).toContain('lm_status lm_Fn_Int_to_Int_call(');
        const text = header(entry('Probe.F', hidden));
        expect(text).toContain('struct lm_Hidden_Fn_Int_to_Int {');
        expect(text).not.toContain('Fn_Int_to_Int_call(');
    });

    it.skipIf(!native)('let an export have the name of its own function, on every ABI', () => {
        const same: Interface = {
            probe: 'drive :: (Int) => Int\nfn drive(n) { if n == 0 { 0 } else { drive(n - 1) } }',
            entries: { drive: 'drive' },
        };
        for (const emitted of [
            emitCBoundarySource(boundary(same, 2)),
            emitCReferenceSource(boundary(same)),
        ])
            checked(stage(generated(emitted as ReturnType<typeof emitCReferenceSource>)), 'clang', [
                ...STRICT,
                '-c',
                'laminar_generated/program.c',
            ]);
    });
});

describe('the interface fingerprint', () => {
    const token = (backing: string): Interface => ({
        probe: `impl Probe {\n    type opaque Token = ${backing}\n}\nf :: (Probe.Token) => Int\nfn f(x) { 0 }`,
        entries: { App: 'f' },
    });

    it('has the layouts, which validation does not know', () => {
        const [int, text] = [boundary(token('Int')), boundary(token('String'))];
        expect(int.abiFingerprint).toBe(text.abiFingerprint);
        const prints = [int, text].map((b) => emitCReferenceSource(b));
        expect(prints[0]!.abiFingerprint).not.toBe(prints[1]!.abiFingerprint);
        for (const { header, abiFingerprint } of prints) {
            expect(abiFingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
            expect(header).toContain(`#define LM_ABI_FINGERPRINT "${abiFingerprint}"`);
        }
    });

    it('and the header do not depend on how the program is compiled', () => {
        const [plain, optimized] = [false, true].map((optimize) =>
            emitCReferenceSource(boundary(SHAPES), { optimization: { optimize } }),
        );
        expect(plain!.header).toBe(optimized!.header);
        expect(plain!.program).not.toBe(optimized!.program);
    });

    it('is what a target that publishes layouts gives the build', () => {
        const input = boundary(token('Int'));
        const target = (abiFingerprint?: string): BoundaryTarget => ({
            profiles: ['c-native'],
            emit: () => ({
                files: [],
                recipe: { generated: [] as string[] } as unknown as AssemblyRecipe,
                ...(abiFingerprint ? { abiFingerprint } : {}),
            }),
        });
        const emit = (abiFingerprint?: string) =>
            emitBoundary(input, createBoundaryTargets([target(abiFingerprint)])).abiFingerprint;
        expect(emit()).toBe(input.abiFingerprint);
        expect(emit('sha256:published')).toBe('sha256:published');
    });
});
