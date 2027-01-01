// The swap key (docs/done/browser-dev-server.md, phase 4): what a page may keep across a new
// build. Every case checks two versions of an application on a copy of a platform's example, in
// one session, and compares their keys. `retained-values` is used where the application's type is
// one the platform cannot see into, `tea-ui` for a model, its messages and generated schemas, and
// `async-cli` for tasks.
import { afterAll, describe, expect, it } from 'bun:test';
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { tsTarget } from '@/src/backend/target.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import type { ValidatedBoundary } from '@/src/boundary/types.ts';
import type { SemanticType } from '@/src/core/semantic.ts';
import { swapKey } from '@/src/dev/swap-key.ts';
import { EmitCache } from '@/src/emit-cache.ts';
import { ItemCache, sessionOf } from '@/src/item-cache.ts';
import { prepareProject, schemaArtifactFiles } from '@/src/platform-project.ts';
import { irCon, type IRNominalType, type IRScheme } from '@/src/typed-ir/typed-ir.ts';

const examples = join(import.meta.dir, '../../examples/platforms');
const temporary = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-swap-key-')));
afterAll(() => rmSync(temporary, { recursive: true, force: true }));
for (const name of ['retained-values', 'tea-ui', 'async-cli'])
    cpSync(join(examples, name), join(temporary, name), { recursive: true });

const session = sessionOf(new ItemCache({ version: 'swap-key-test' }));

type Files = Record<string, string>;

/** Checks the application at `main` after writing `files`, all relative to the platform's copy. */
function build(platform: string, main: string, files: Files, target: 'ts' | 'ts-browser') {
    const root = join(temporary, platform);
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    }
    const file = join(root, main);
    const project = prepareProject({
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target,
        typeErrors: 'strict',
        writeGeneratedSources: false,
        resolveTarget: () =>
            tsTarget('swap-key', target === 'ts-browser' ? { features: ['browser'] } : {}),
        session,
    });
    const validated = project.validate();
    if (!validated.ok) throw new Error(validated.diagnostics.map((d) => d.message).join('\n'));
    const boundary = validated.value;
    const schemas = schemaArtifactFiles(project.profile, project.resolvedSchemas);
    return { boundary, key: swapKey({ boundary, suspending: false, files: schemas }) };
}

// --- An application whose `State` the platform cannot see into -------------------------------

const keeperMain = (extra = '') => `app { pf: platform "../../platform" }
import ./State

start :: () ={![]}> State
fn start() { State.make() }

advance :: (State, Int) ={![]}> State
fn advance(state, input) { state }

summary :: (State) ={![]}> String
fn summary(state) { "state" }
${extra}`;

/** The boundary and key of an application whose State.lm is `state`. */
const keeper = (state: string, files: Files = {}) =>
    build(
        'retained-values',
        'apps/swap/main.lm',
        { 'apps/swap/main.lm': keeperMain(), 'apps/swap/State.lm': state, ...files },
        'ts-browser',
    );

/** `keeper` for each of two versions of State.lm. */
const keys = (before: string, after: string) => [keeper(before).key, keeper(after).key] as const;

function expectSame([before, after]: readonly [string, string]) {
    expect(after).toBe(before);
}
function expectDifferent([before, after]: readonly [string, string]) {
    expect(after).not.toBe(before);
}

const opaqueState = `type opaque State = {total: Int}
impl State {
    fn make(): State { State.{total: 1} }
}
`;

describe('the same key', () => {
    const before = keeper(opaqueState).key;

    it('for the same program', () => {
        expect(keeper(opaqueState).key).toBe(before);
    });

    it('for a changed body', () => {
        expect(keeper(opaqueState.replace('total: 1', 'total: 2')).key).toBe(before);
        const main = keeperMain().replace('"state"', '"another state"');
        expect(keeper(opaqueState, { 'apps/swap/main.lm': main }).key).toBe(before);
    });

    it('for a new, changed, reordered or removed helper', () => {
        const withHelper = (helper: string) =>
            keeper(opaqueState, { 'apps/swap/main.lm': keeperMain(helper) }).key;
        expect(withHelper('fn one(n: Int): Int { n }')).toBe(before);
        expect(withHelper('fn one(n: String, m: Int): String { n }')).toBe(before);
        expect(withHelper('fn two(n: Int): Int { n }\nfn one(n: Int): Int { two(n) }')).toBe(
            before,
        );
        expect(withHelper('')).toBe(before);
    });

    it('for a file in another order', () => {
        const types = `type A = {x: Int, y: B}\ntype B = [C(Int), D]\n`;
        const state = `type State = {a: Other.A}
impl State { fn make(): State { State.{a: Other.A.{x: 1, y: Other.B.D}} } }
`;
        const versions = [types, types.trim().split('\n').reverse().join('\n') + '\n'].map(
            (other) =>
                keeper(`import ./Other\n${state}`, {
                    'apps/swap/Other.lm': `type Other = []\nimpl Other {\n${other}}\n`,
                }).key,
        );
        expect(versions[1]).toBe(versions[0]!);
    });

    it('for a nominal type that no signature reaches', () => {
        const local = (fields: string) =>
            keeper(opaqueState, {
                'apps/swap/main.lm': keeperMain(`type Local = ${fields}`),
            }).key;
        expect(local('{a: Int}')).toBe(before);
        expect(local('{a: String, b: Int}')).toBe(before);
    });

    it('for an alias in place of what it stands for', () => {
        expectSame(
            keys(
                `type State = {at: (Int, Int)}
impl State { fn make(): State { State.{at: (1, 2)} } }`,
                `type State = {at: Pair}
alias Pair = (Int, Int)
impl State { fn make(): State { State.{at: (1, 2)} } }`,
            ),
        );
    });

    it('for a renamed type parameter', () => {
        const state = (parameter: string) => `type opaque State = {box: Box(Int)}
type Box(${parameter}) = {held: ${parameter}, more: List(Box(${parameter}))}
impl State { fn make(): State { State.{box: Box.{held: 1, more: []}} } }`;
        expectSame(keys(state('a'), state('element')));
    });
});

describe('a different key', () => {
    it('for the type arguments of a collection inside opaque state', () => {
        const state = (
            key: string,
            value: string,
        ) => `type opaque State = {entries: Map(${key}, Set(${value}))}
impl State { fn make(): State { State.{entries: Map.empty()} } }`;
        const before = keeper(state('String', 'Int'));
        const keyChanged = keeper(state('Int', 'Int'));
        const valueChanged = keeper(state('String', 'String'));
        expect(keyChanged.boundary.abiFingerprint).toBe(before.boundary.abiFingerprint);
        expect(valueChanged.boundary.abiFingerprint).toBe(before.boundary.abiFingerprint);
        expect(keyChanged.key).not.toBe(before.key);
        expect(valueChanged.key).not.toBe(before.key);
    });

    it('for a string builder inside opaque state', () => {
        const state = (type: string, made: string) => `type opaque State = {text: ${type}}
impl State { fn make(): State { State.{text: ${made}} } }`;
        expectDifferent(
            keys(state('String', '""'), state('StringBuilder', 'StringBuilder.empty()')),
        );
    });

    it('for a field of an opaque type, which the ABI fingerprint leaves out', () => {
        const before = keeper(opaqueState);
        const after = keeper(
            opaqueState
                .replace('{total: Int}', '{total: Int, more: Int}')
                .replace('total: 1', 'total: 1, more: 2'),
        );
        expect(after.boundary.abiFingerprint).toBe(before.boundary.abiFingerprint);
        expect(after.key).not.toBe(before.key);
    });

    it('for a type nested in an opaque type', () => {
        const state = (field: string, value: string) => `type opaque State = {all: List(Item)}
type Item = {${field}}
impl State { fn make(): State { State.{all: [Item.{${value}}]} } }`;
        expectDifferent(keys(state('a: Int', 'a: 1'), state('a: String', 'a: "1"')));
    });

    it('for a case of an opaque union', () => {
        const state = (cases: string) => `type opaque State = [One(Int)${cases}]
impl State { fn make(): State { State.One(1) } }`;
        expectDifferent(keys(state(''), state(', Two')));
        expectDifferent(keys(state(', Two'), state(', Two(Int)')));
    });

    it('for a type that becomes opaque', () => {
        expectDifferent(keys(opaqueState, opaqueState.replace('opaque ', '')));
    });

    it('for the argument, or the declaration, of a generic type', () => {
        const state = (argument: string, value: string, box = '{held: a}', extra = '') =>
            `type opaque State = {box: Box(${argument})}
type Box(a) = ${box}
impl State { fn make(): State { State.{box: Box.{held: ${value}${extra}}} } }`;
        const before = keeper(state('Int', '1')).key;
        expect(keeper(state('String', '"1"')).key).not.toBe(before);
        expect(keeper(state('Int', '1', '{held: a, n: Int}', ', n: 1')).key).not.toBe(before);
    });

    it('for a recursive type', () => {
        const state = (leaf: string, value: string) => `type opaque State = {tree: Tree(Int)}
type Tree(a) = [Leaf(${leaf}), Branch(Forest(a))]
type Forest(a) = {trees: List(Tree(a))}
impl State { fn make(): State { State.{tree: Tree.Branch(Forest.{trees: [Tree.Leaf(${value})]})} } }`;
        const before = state('a', '1');
        expectSame(keys(before, before));
        expectDifferent(keys(before, state('Option(a)', 'Some(1)')));
    });

    describe('for a type reached only through a function type', () => {
        /** A state that holds a function of the type `type`, and the declaration it mentions. */
        const holding = (
            type: string,
            body: string,
            extra: string,
        ) => `type opaque State = {f: ${type}}
type Extra = ${extra}
impl State { fn make(): State { State.{f: ${body}} } }`;
        const cases = {
            argument: ['(Extra) ={![]}> Int', 'fn (_) { 1 }'],
            lens: ['(mut ~Extra) ={![]}> Int', 'fn (mut ~x) { 1 }'],
            result: ['() ={![]}> List(Extra)', 'fn () { [] }'],
            error: ['(Int) ={[Bad(Extra)], ![]}> Int', 'fn (n) { n }'],
            dependency: ['() ={extra: () ={![]}> Extra, ![]}> Int', 'fn () { 1 }'],
        } as const;
        for (const [name, [type, body]] of Object.entries(cases))
            it(`as its ${name}`, () => {
                expectDifferent(
                    keys(holding(type, body, '{a: Int}'), holding(type, body, '{a: Int, b: Int}')),
                );
            });
    });

    it('for the errors and effects of a held function', () => {
        const state = (row: string) => `import pf.Host
type opaque State = {f: (Int) ={${row}}> Int}
impl State { fn make(): State { State.{f: fn (n) { n }} } }`;
        const before = keeper(state('![]')).key;
        expect(keeper(state('[Bad(Int)], ![]')).key).not.toBe(before);
        expect(keeper(state('!Host.Observe')).key).not.toBe(before);
    });

    it('for whether a held function takes its argument to keep', () => {
        const state = (argument: string) => `type opaque State = {f: (${argument}) ={![]}> Int}
impl State { fn make(): State { State.{f: fn (_) { 1 }} } }`;
        expectDifferent(keys(state('Int'), state('mut Int')));
    });
});

// --- The platform's own side of the boundary ------------------------------------------------

/** What a file of the platform holds, with `from` replaced by `to`. */
function edited(path: string, ...edits: [from: string, to: string][]): Files {
    let text = readFileSync(join(examples, 'retained-values/platform', path), 'utf8');
    for (const [from, to] of edits) {
        expect(text).toContain(from);
        text = text.replaceAll(from, to);
    }
    return { [`platform/${path}`]: text };
}
const original = Object.assign(
    {},
    ...['Host.lm', 'Driver.lm', 'entry.lm', 'platform.json'].map((path) => edited(path)),
) as Files;

describe('a changed boundary has a different key', () => {
    const before = keeper(opaqueState).key;
    const platform = (...changes: Files[]) => {
        const after = keeper(opaqueState, Object.assign({}, original, ...changes)).key;
        expect(keeper(opaqueState, original).key).toBe(before);
        return after;
    };

    it('for a new or changed export', () => {
        const start = 'fn platformStart()';
        const extra = platform(
            edited('entry.lm', [start, `fn platformExtra(): Int { 1 }\n${start}`]),
            edited('platform.json', ['["platformStart",', '["platformStart", "platformExtra",']),
        );
        const changed = platform(edited('entry.lm', ['input: Int', 'input: Int, more: String']));
        expect(new Set([before, extra, changed]).size).toBe(3);
    });

    it('for a new or changed hosted operation', () => {
        const note = 'hosted note';
        const extra = platform(
            edited('Host.lm', [note, `hosted more :: (Int) ={!Observe}> Int\n    ${note}`]),
        );
        const changed = platform(
            edited('Host.lm', ['seq: Int', 'seq: Int, more: Int']),
            edited('Driver.lm', ['seq: input', 'seq: input, more: 1']),
        );
        expect(new Set([before, extra, changed]).size).toBe(3);
    });

    it('for the opaque payload of an error that an operation throws', () => {
        const refusing = (detail: string) =>
            platform(
                edited(
                    'Host.lm',
                    ['effect Observe', `effect Observe\n    type opaque Detail = {${detail}}`],
                    ['={!Observe}>', '={[Refused(Detail)], !Observe}>'],
                ),
                edited(
                    'Driver.lm',
                    ['let acked = Host.note(', 'let acked = try { Host.note('],
                    ['text]})', 'text]}) } catch { Refused(_) -> 0 }'],
                ),
            );
        const one = refusing('a: Int');
        expect(new Set([before, one, refusing('a: Int, b: Int')]).size).toBe(3);
        expect(refusing('a: Int')).toBe(one);
    });
});

// --- A model, its messages and their generated schemas --------------------------------------

const teaMain = readFileSync(join(examples, 'tea-ui/apps/counter/main.lm'), 'utf8');
const teaModel = readFileSync(join(examples, 'tea-ui/apps/counter/Model.lm'), 'utf8');
const teaMsg = readFileSync(join(examples, 'tea-ui/apps/counter/Msg.lm'), 'utf8');
const swap = (text: string, from: string, to: string) => {
    expect(text).toContain(from);
    return text.replaceAll(from, to);
};
const counter = (main = teaMain, model = teaModel, msg = teaMsg, files: Files = {}) =>
    build(
        'tea-ui',
        'apps/counter/main.lm',
        {
            'apps/counter/main.lm': main,
            'apps/counter/Model.lm': model,
            'apps/counter/Msg.lm': msg,
            ...files,
        },
        'ts-browser',
    );

describe('tea-ui', () => {
    const { key: before, boundary } = counter();

    it('keeps its key when only bodies change', () => {
        const view = swap(teaMain, '"count: ', '"COUNT: ');
        expect(counter(swap(view, 'model.count * 2', 'model.count * 3')).key).toBe(before);
    });

    it('changes its key with the fields of Model and the cases of Msg', () => {
        const field = swap(teaModel, 'handled: Int = 0,', 'handled: Int = 0,\n    extra: Int = 5,');
        expect(counter(teaMain, field).key).not.toBe(before);
        // `Msg` is also what the view holds.
        const main = swap(
            teaMain,
            'Msg.Reset ->',
            'Msg.Add(n) -> accepted(model, n)\n        Msg.Reset ->',
        );
        const added = (payload: string) =>
            counter(main, teaModel, swap(teaMsg, 'Reset', `Reset\n    Add(${payload})`)).key;
        expect(added('Int')).not.toBe(before);
    });

    it('changes its key with a type nested in Model', () => {
        const nested = (field: string, value: string) =>
            counter(
                swap(teaMain, 'handled: ', `inner: Inner.{${value}}, handled: `).replace(
                    'import ./Msg',
                    'import ./Inner\nimport ./Msg',
                ),
                `import ./Inner\n${swap(teaModel, 'count: Int,', 'count: Int,\n    inner: Inner,')}`,
                teaMsg,
                {
                    'apps/counter/Inner.lm': `type Inner = {${field}}\nimpl Inner { derive schema }\n`,
                },
            ).key;
        const one = nested('a: Int', 'a: 1');
        expect(one).not.toBe(before);
        expect(nested('a: Int, b: Int', 'a: 1, b: 2')).not.toBe(one);
    });

    it('changes its key with the text of a generated file, in any order', () => {
        const files = [
            { path: 'a.ts', text: '1' },
            { path: 'b.ts', text: '2' },
        ];
        const key = (given: typeof files) => swapKey({ boundary, suspending: false, files: given });
        expect(key([...files].reverse())).toBe(key(files));
        const others = [
            key([]),
            key([files[0]!]),
            key([files[0]!, { path: 'b.ts', text: '3' }]),
            key([files[0]!, { path: 'c.ts', text: '2' }]),
        ];
        expect(new Set([key(files), ...others]).size).toBe(5);
        expect(() => key([files[0]!, files[0]!])).toThrow('same path');
    });
});

// The contracts of the synchronous platforms leave no way to use the scheduler, so this is on one
// whose application may, and whose signature is the same whether it does.
it('has a different key once the program uses the scheduler', () => {
    const app = (body: string) => {
        const { boundary } = build(
            'async-cli',
            'apps/swap/main.lm',
            {
                'apps/swap/main.lm': `app { pf: platform "../.." }

main :: () => ()
fn main() { ${body} }
`,
            },
            'ts',
        );
        // The second is from the cache, which must hold the mode with the text.
        const emitCache = new EmitCache();
        lowerTs(boundary.program, { emitCache });
        const { suspending } = lowerTs(boundary.program, { emitCache });
        expect(emitCache.stats.hits).toBe(1);
        return { suspending, key: swapKey({ boundary, suspending, files: [] }) };
    };
    const without = app('Console.line("a")');
    const using = app('Clock.pause(1)');
    expect(without.suspending).toBe(false);
    expect(using.suspending).toBe(true);
    expect(using.key).not.toBe(without.key);
    expect(app('Console.line("b")').key).toBe(without.key);
});

// --- Types built by hand, which no program can bring to the key ------------------------------

describe('types built by hand', () => {
    const { boundary } = keeper(opaqueState);
    /** The key of a program whose one export takes a value of `type`. */
    const keyOf = (type: SemanticType, program: Partial<ValidatedBoundary['program']> = {}) =>
        swapKey({
            boundary: {
                ...boundary,
                program: { ...boundary.program, ...program },
                roots: [{ ...boundary.roots[0]!, signature: type }],
                operations: [],
            },
            suspending: false,
            files: [],
        });
    const int = irCon('Int');
    /** `type P(v) = held`, and that is all the program declares. */
    const generic = (held: SemanticType, name = 'P') => ({
        nominalTypes: [{ name, parameters: 1, cases: [name] }] satisfies IRNominalType[],
        imports: [
            {
                definition: `constructor/${name}/${name}`,
                quantified: ['v'],
                type: {
                    tag: 'fn',
                    args: [{ tag: 'plain', value: held }],
                    result: {
                        tag: 'plain',
                        value: irCon(name, { tag: 'variable', id: 'v', rigid: false }),
                    },
                },
            },
        ] satisfies IRScheme[],
    });

    it('throws for an unknown nominal type, wherever it is', () => {
        const strange = irCon('Strange');
        expect(() => keyOf(strange)).toThrow('Strange is unknown');
        expect(() => keyOf({ tag: 'tuple', items: [irCon('Vector', strange)] })).toThrow();
        expect(() => keyOf(irCon('P', int), generic(strange))).toThrow('Strange is unknown');
    });

    it('throws for a nominal type whose constructors are missing', () => {
        const { nominalTypes } = generic(int);
        expect(() => keyOf(irCon('P', int), { nominalTypes, imports: [] })).toThrow(
            'does not say what the cases of P hold',
        );
    });

    it('throws for an unknown shape of type or position', () => {
        const odd = { tag: 'odd' } as unknown as SemanticType;
        expect(() => keyOf(odd)).toThrow('Unknown type');
        expect(() => keyOf({ tag: 'fn', args: [], result: odd as never })).toThrow(
            'Unknown position',
        );
    });

    it('describes a type that holds itself at ever larger arguments', () => {
        // The checker refuses this one, so it is built here: `P(a)` holds a `P((a, a))`.
        const a: SemanticType = { tag: 'variable', id: 'v', rigid: false };
        const pair: SemanticType = { tag: 'tuple', items: [a, a] };
        const nested = keyOf(irCon('P', int), generic(irCon('P', pair)));
        expect(nested).not.toBe(keyOf(irCon('P', int), generic(irCon('P', a))));
        expect(nested).toBe(keyOf(irCon('P', int), generic(irCon('P', pair))));
    });

    it('describes open records and unions', () => {
        const row: SemanticType = { tag: 'variable', id: 'r', rigid: false };
        const field = (type: SemanticType) => [{ name: 'a', type }];
        const all = [
            keyOf({ tag: 'record', fields: field(int) }),
            keyOf({ tag: 'record', fields: field(int), rest: row }),
            keyOf({ tag: 'record', fields: field(irCon('String')), rest: row }),
            keyOf({ tag: 'union', row }),
            keyOf({ tag: 'union', row: { tag: 'record', fields: field(int), rest: row } }),
        ];
        expect(new Set(all).size).toBe(all.length);
        expect(keyOf({ tag: 'union', row: { ...row, id: 'renamed' } })).toBe(all[3]!);
    });
});
