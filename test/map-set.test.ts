import { expect, test } from 'bun:test';
import { CompileError } from '../src/compiler-core.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { analyzeProgram } from './backend/checked-source.ts';
import { OpenTable } from '../src/open-table.ts';
import { formatReplValue } from '../src/repl.ts';
import type { SemanticType } from '../src/core/semantic.ts';
import {
    checkSource,
    compileLeanSource,
    compileLinear,
    compileSource,
    compileWasmSource,
    firstCode,
} from './backend/checked-source.ts';
import { expectRun } from './backend/backends.ts';
import { tableLoopSamples } from './backend/table-loop-samples.ts';
import { printTypedProgram } from '../src/typed-ir/print-typed.ts';
import { bundledMembers } from '../src/bundled-members.ts';
import { builtinInfoByName } from '../src/frontend/builtin-docs.ts';
import { compileTs } from '../src/compiler.ts';
import { detectTarget } from '../src/backend/host.ts';
import { goTarget } from '../src/backend/target.ts';

const run = (source: string) => executeTypedProgram(checkSource(source));
const some = (item: number) => ({ kind: 'variant' as const, name: 'Some', items: [item] });
const none = { kind: 'variant' as const, name: 'None', items: [] };

test('uses receiver-first reference natives for lookup, replacement, iteration and removal', () => {
    expect(
        run(`{
    let mut m = Map.empty()
    let first = Map.insert(~m, "Ada", 7)
    let replaced = Map.insert(~m, "Ada", 9)
    let found = Map.get(~m, "Ada")
    let absent = Map.get(~m, "Bob")
    let contents = (Map.keys(~m), Map.values(~m), Map.entries(~m))
    let removed = Map.remove(~m, "Ada")
    let missing = Map.remove(~m, "Ada")
    (first, replaced, found, absent, contents, removed, missing, Map.size(~m))
}`),
    ).toEqual([none, some(7), some(9), none, [['Ada'], [9], [['Ada', 9]]], some(9), none, 0]);
    expect(
        run(`{
    let mut s = Set.empty()
    let first = Set.insert(~s, "Ada")
    let duplicate = Set.insert(~s, "Ada")
    let absent = Set.contains(~s, "Bob")
    let items = Set.toList(~s)
    let size = Set.size(~s)
    let removed = Set.remove(~s, "Ada")
    let missing = Set.remove(~s, "Ada")
    let _ = Set.insert(~s, "Bob")
    Set.clear(~s)
    (first, duplicate, absent, items, size, removed, missing, Set.size(~s))
}`),
    ).toEqual([true, false, false, ['Ada'], 1, true, false, 0]);
});

test('accepts the structural key families and compares records in field order', () => {
    expect(
        run(`type Named = {letter: Char}
fn absent(): Option(Int) { Option.None }
fn success(): Result(Int, String) { Result.Ok(1) }
fn present(a, b) {
    let mut s = Set.empty()
    let _ = Set.insert(~s, dup(~a))
    Set.contains(~s, b)
}
(
    present(-9223372036854775808, -9223372036854775808),
    present(U8.fromInteger(255), U8.fromInteger(255)),
    present(U32.fromInteger(4294967295), U32.fromInteger(4294967295)),
    present(U64.fromInteger(-1), U64.fromInteger(-1)),
    present(true, true),
    present('é', 'é'),
    present("é😀", "é😀"),
    present((), ()),
    present((1, "hi"), (1, "hi")),
    present({x: 1, y: [2, 3]}, {y: [2, 3], x: 1}),
    present(Option.Some(success()), Option.Some(success())),
    present(absent(), absent()),
    present(Named.({letter: 'x'}), Named.({letter: 'x'}))
)`),
    ).toEqual([true, true, true, true, true, true, true, true, true, true, true, true, true]);
});

test('moves linear values through a first-class insert and remove', () => {
    expect(
        run(`type linear Ticket = Int
fn read(mut value: Option(Ticket)) {
    match value {
        mut Option.Some(ticket) -> match ticket { mut Ticket.(n) -> n }
        Option.None -> 0
    }
}
{
    let mut m = Map.empty()
    let insert = Map.insert
    let remove = Map.remove
    let before = read(insert(~m, "id", Ticket.(7)))
    let previous = read(insert(~m, "id", Ticket.(9)))
    let after = read(remove(~m, "id"))
    (before, previous, after, m)
}`),
    ).toEqual([0, 7, 9, []]);
});

test('copies nested maps independently and compares collections by contents', () => {
    expect(
        run(`{
    let mut inner = Map.empty()
    let _ = Map.insert(~inner, 1, 10)
    let mut outer = Map.empty()
    let _ = Map.insert(~outer, 4, inner)
    let mut cloned = dup(~outer)
    let mut got = match Map.get(~outer, 4) { mut Option.Some(x) -> x
        Option.None -> Map.empty() }
    let _ = Map.insert(~got, 1, 20)
    let mut moved = match Map.remove(~cloned, 4) { mut Option.Some(x) -> x
        Option.None -> Map.empty() }
    let _ = Map.insert(~moved, 1, 30)
    let mut other = Map.empty()
    let mut ref = Map.empty()
    let _ = Map.insert(~ref, 1, 10)
    let _ = Map.insert(~other, 8, dup(~ref))
    let _ = Map.insert(~other, 4, dup(~ref))
    let _ = Map.remove(~other, 8)
    let mut a = Set.empty()
    let mut b = Set.empty()
    for i in 0..8 { let _ = Set.insert(~a, i)
        let _ = Set.insert(~b, 7 - i)
        () }
    (dup(~outer) == other, a == b, Map.entries(~ref), Map.entries(~got), Map.entries(~moved), outer)
}`),
    ).toEqual([true, true, [[1, 10]], [[1, 20]], [[1, 30]], [[4, [[1, 10]]]]]);
});

test('reports maps and sets in slot order', () => {
    expect(
        run(`try {
    let mut m = Map.empty()
    let empty = dup(~m)
    let _ = Map.insert(~m, 1, "v")
    assertEqual(m, empty)
    ""
} catch { AssertionFailed(message) -> message }`),
    ).toBe('assertEqual failed\n  actual:   Map([(1, "v")])\n  expected: Map([])');
    const con = (name: string, ...args: SemanticType[]): SemanticType => ({
        tag: 'con',
        name,
        args,
    });
    const type: SemanticType = {
        tag: 'tuple',
        items: [con('Map', con('Int'), con('String')), con('Set', con('Char'))],
    };
    expect(formatReplValue([[[1, 'v']], ['é']], type).text).toBe('(Map([(1, "v")]), Set([\'é\']))');
});

test('probes through a wrapped cluster, shifts on removal and moves on growth', () => {
    const table = new OpenTable<number, object>(
        () => 7n,
        (a, b) => a === b,
    );
    const values = Array.from({ length: 80 }, () => ({}));
    for (let key = 0; key < 6; key++) expect(table.insert(key, values[key]!)).toBeUndefined();
    expect(Array.from(table, ({ key }) => key)).toEqual([1, 2, 3, 4, 5, 0]);
    expect(table.remove(0)?.value).toBe(values[0]);
    expect(Array.from(table, ({ key }) => key)).toEqual([2, 3, 4, 5, 1]);

    for (let key = 6; key < values.length; key++) table.insert(key, values[key]!);
    for (let key = 3; key < values.length; key += 2)
        expect(table.remove(key)?.value).toBe(values[key]);
    for (let key = 2; key < values.length; key += 2)
        expect(table.get(key)?.value).toBe(values[key]);
    expect(table.size).toBe(40);
    expect(table.remove(3)).toBeUndefined();
    const next = {};
    expect(table.insert(4, next)?.value).toBe(values[4]);
    expect(table.get(4)?.value).toBe(next);
    expect(table.size).toBe(40);
    table.clear();
    expect([...table]).toEqual([]);
    expect(table.size).toBe(0);
});

test('grows both collections and preserves survivors across churn', () => {
    expect(
        run(`{
    let mut m = Map.empty()
    let mut s = Set.empty()
    for i in 0..96 {
        let _ = Map.insert(~m, i, i + 1)
        let _ = Set.insert(~s, i)
        ()
    }
    for i in 0..39 {
        let _ = Map.remove(~m, i * 2)
        let _ = Set.remove(~s, i * 2)
        ()
    }
    (Map.size(~m), Set.size(~s), Map.get(~m, 33), Map.get(~m, 34), Set.contains(~s, 31), Set.contains(~s, 32))
}`),
    ).toEqual([57, 57, some(34), none, true, false]);
});

test('disposes entries exactly once when clearing or dropping a map', () => {
    const program = checkSource(`fn capture(mut n) { fn (()) n }
{
    let mut m = Map.empty()
    for i in 0..16 {
        let _ = Map.insert(~m, i, capture(i))
        ()
    }
    let _ = Map.insert(~m, 0, capture(100))
    let _ = Map.remove(~m, 1)
    Map.clear(~m)
    let size = Map.size(~m)
    let _ = Map.insert(~m, 42, capture(42))
    size
}`);
    let drops = 0;
    expect(executeTypedProgram(program, { onDisposeClosure: () => drops++ })).toBe(0);
    expect(drops).toBe(18);
});

test('requires Hashable keys and correct ownership and display capabilities', () => {
    expect(firstCode('fn bad(): Set(Float) { Set.empty() }')).toBe('not-hashable');
    expect(firstCode('fn bad(): Map(Vector(Int), Int) { Map.empty() }')).toBe('not-hashable');
    expect(firstCode('fn show(~s: ~Set(Int)) { "SET: ${dup(~s)}" }')).toBe('not-displayable');
    const prefix = 'type linear Ticket = Int\n';
    expect(firstCode(prefix + 'fn peek(~m: ~Map(Int, Ticket)) { Map.get(~m, 1) }')).toBe(
        'dup-linear',
    );
    expect(firstCode(prefix + 'fn clear(mut ~m: mut ~Map(Int, Ticket)) { Map.clear(~m) }')).toBe(
        'linear-unconsumed',
    );
    expect(firstCode(prefix + 'fn copy(~m: ~Map(Int, Ticket)) { dup(~m) }')).toBe('dup-linear');
});

/** The first diagnostic of checking alone, since a table loop is not lowered yet. */
function checked(source: string): { code: string; message: string } {
    try {
        analyzeProgram({ id: '<source>', path: '<source>.lm', text: source });
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        return error.diagnostics[0]!;
    }
    return { code: 'accepted', message: '' };
}
const accepts = (source: string) => expect(checked(source)).toMatchObject({ code: 'accepted' });
const refused = (source: string, code: string, says = '') => {
    const found = checked(source);
    expect({ source, code: found.code }).toEqual({ source, code });
    expect(found.message).toContain(says);
};

/** Functions that hold what a loop binds to a type. */
const typed = `fn isChar(_: Char) { () }
fn isString(_: String) { () }
fn isInt(_: Int) { () }
`;

const mapHeaders = [
    ['m: Map(String, Char)', 'x in m', 'k, x in m'],
    ['mut m: Map(String, Char)', 'mut x in m', 'k, mut x in m'],
    ['~m: ~Map(String, Char)', '~x in ~m', 'k, ~x in ~m'],
    ['mut ~m: mut ~Map(String, Char)', 'mut ~x in ~m', 'k, mut ~x in ~m'],
] as const;

test('binds the value of a map in every mode, and its key before it', () => {
    for (const [parameter, plain, keyed] of mapHeaders) {
        const use = (header: string, body: string) =>
            `${typed}fn f(${parameter}) { for ${header} { ${body} } }`;
        accepts(use(plain, 'isChar(dup(~x))\n ()'));
        accepts(use(keyed, 'isString(dup(~k))\n isChar(dup(~x))\n ()'));
        refused(use(plain, 'isString(dup(~x))\n ()'), 'type-mismatch');
        refused(use(keyed, 'isChar(dup(~k))\n ()'), 'type-mismatch');
    }
});

test('binds the key of a set as its element, in every mode but a write', () => {
    for (const [parameter, header] of [
        ['s: Set(Char)', 'x in s'],
        ['mut s: Set(Char)', 'mut x in s'],
        ['~s: ~Set(Char)', '~x in ~s'],
    ]) {
        accepts(`${typed}fn f(${parameter}) { for ${header} { isChar(dup(~x))\n () } }`);
        refused(
            `${typed}fn f(${parameter}) { for ${header} { isInt(dup(~x))\n () } }`,
            'type-mismatch',
        );
    }
});

test('says why a set has no write loop and no key', () => {
    refused(
        'fn f(mut ~s: mut ~Set(Int)) { for mut ~x in ~s { () } }',
        'unsatisfied-method',
        'The elements of a `Set` are its keys, which are never written, so no loop lends one to be written: write `for ~x in ~...`',
    );
    for (const source of [
        'fn f(s: Set(Int)) { for k, x in s { () } }',
        'fn f(mut ~s: mut ~Set(Int)) { for k, mut ~x in ~s { () } }',
    ])
        refused(
            source,
            'unsatisfied-method',
            'The elements of a `Set` are its keys, so a loop over it binds one name',
        );
    refused(
        `fn f(mut ~c) { for mut ~x in ~c { () } }
{ let mut s = Set.empty()
    let _ = Set.insert(~s, 1)
    f(~s) }`,
        'unsatisfied-method',
        'The elements of a `Set` are its keys, which are never written',
    );
});

test('needs the keys of a table that a loop goes over to be Hashable', () => {
    refused(
        `fn f(m: Map(k, Int)) { for x in m { () } }
fn g(m: Map(Float, Int)) { f(m) }`,
        'not-hashable',
    );
});

test('refuses a change of structure while a lens loop has the table', () => {
    const changes = (place: string) => [
        `let _ = Map.insert(~${place}, 1, 2)\n ()`,
        `let _ = Map.remove(~${place}, 1)\n ()`,
        `Map.clear(~${place})`,
    ];
    for (const [type, place] of [
        ['Map(Int, Int)', 'r'],
        ['{map: Map(Int, Int)}', 'r.map'],
        ['Vector(Map(Int, Int))', 'r[0]'],
    ])
        for (const header of ['~x', 'mut ~x', 'k, ~x', 'k, mut ~x'])
            for (const change of changes(place!)) {
                const source = `fn f(mut ~r: mut ~${type}) { for ${header} in ~${place} { ${change} } }`;
                expect({ source, code: checked(source).code }).not.toEqual({
                    source,
                    code: 'accepted',
                });
                accepts(
                    `fn f(mut ~r: mut ~${type}) { for ${header} in ~${place} { () }\n ${change} }`,
                );
            }
    for (const change of ['insert(~s, 1)', 'remove(~s, 1)'])
        refused(
            `fn f(mut ~s: mut ~Set(Int)) { for ~x in ~s { let _ = Set.${change}\n () } }`,
            'use-while-borrowed',
        );
    refused('fn f(mut ~s: mut ~Set(Int)) { for ~x in ~s { Set.clear(~s) } }', 'use-while-borrowed');
});

test('writes a value only through a write loop over mut storage', () => {
    accepts('fn f(mut ~m: mut ~Map(Int, Int)) { for mut ~x in ~m { x = 1 } }');
    refused('fn f(mut ~m: mut ~Map(Int, Int)) { for ~x in ~m { x = 1 } }', 'readonly-lens-write');
    refused('fn f(m: Map(Int, Int)) { for mut ~x in ~m { () } }', 'plain-lens');
    refused('fn f(mut ~m: mut ~Map(Int, Int)) { for k, mut ~x in ~m { k = 1 } }', 'plain-lens');
});

test('consumes a mut table that a loop is given plainly', () => {
    for (const [collection, insert, size] of [
        ['Map.empty()', 'Map.insert(~c, 1, 2)', 'Map.size(~c)'],
        ['Set.empty()', 'Set.insert(~c, 1)', 'Set.size(~c)'],
    ])
        for (const header of ['x', 'mut x'])
            refused(
                `{ let mut c = ${collection}\n let _ = ${insert}\n for ${header} in c { () }\n ${size} }`,
                'type-mismatch',
                // What is left of a consumed `mut` place is `()`.
                'but it is `()`',
            );
});

test('refuses a throw that would lose the linear values a move loop has not come to', () => {
    const source = (body: string) => `type linear Ticket = Int
fn spend(mut t: Ticket) { match t { mut Ticket.(_) -> () } }
fn f(mut m: Map(Int, Ticket)) { for mut t in m { ${body} } }`;
    accepts(source('spend(t)'));
    refused(source('spend(t)\n throw Stop'), 'linear-live-at-throw', 'what is left of its source');
    accepts(`fn f(mut m: Map(Int, Int)) { for mut t in m { throw Stop } }`);
});

const walkersOf = {
    Map: [
        'walkShared',
        'walkOwned',
        'walk',
        'walkMut',
        'walkKeyedShared',
        'walkKeyedOwned',
        'walkKeyed',
        'walkKeyedMut',
    ],
    Set: ['walkShared', 'walkOwned', 'walk'],
};

test('ships walkers of Map and Set, each of which needs Hashable keys', () => {
    const { bindings } = bundledMembers();
    for (const [owner, members] of Object.entries(walkersOf)) {
        expect(
            [...bindings.keys()].filter((name) => name.startsWith(`${owner}.walk`)),
        ).toHaveLength(members.length);
        for (const member of members) {
            const name = `${owner}.${member}`;
            // The first quantified type is that of the keys.
            expect(bindings.get(name)!.scheme.bounds).toContainEqual(
                expect.objectContaining({ predicate: 'Hashable', parameter: 0 }),
            );
            expect(builtinInfoByName(name)?.description).toContain(`over a \`${owner}\``);
        }
    }
});

test('says why a generic function cannot be given a set to write or to key', () => {
    const set = (body: string, call: string) =>
        `${body}\n{ let mut s = Set.empty()\n  let _ = Set.insert(~s, 1)\n  ${call} }`;
    refused(
        set('fn f(mut ~c) { for mut ~x in ~c { x = 2 } }', 'f(~s)'),
        'unsatisfied-method',
        'never written',
    );
    refused(
        set('fn f(c) { for k, x in c { () } }', 'f(s)'),
        'unsatisfied-method',
        'binds one name',
    );
});

const lowered = (source: string) =>
    checkSource(source).units.flatMap((u) => {
        const found = u.definition?.match(
            /laminar%3Awalkers.*?((?:Range|Vector|List|Map|Set)\.\w+)/,
        );
        return found ? [found[1]!] : [];
    });

// A walker of a table is a loop over one, which most backends refuse, so it must not come along
// with the walkers of other types.
test('lowers only the walkers that a program refers to', () => {
    const source = `type Row = [Row(Vector(Int))]
impl Row { fn walkShared(r: Row, mut ~env, ~view, visit) { match r {
    Row.Row(v) -> Vector.walkShared(v, ~env, ~view, visit) } } }
{ let mut n = 0\n for x in Row.Row([:1, 2:]) { n = dup(~n) + x }\n n }`;
    expect(lowered(source)).toEqual(['Vector.walkShared']);
    expect(() => compileTs(checkSource(source))).not.toThrow();
    expect(() => compileLinear(source)).not.toThrow();
    expect(() => compileWasmSource(source)).not.toThrow();
});

test('refuses on compiled backends a generic function that is given a table', () => {
    const source = `fn f(c) { for x in c { () } }\n{ f(Set.fromList([1])) }`;
    expect(() => compileWasmSource(source)).toThrow('does not yet compile a loop over a');
    expect(() => compileTs(checkSource(source))).toThrow('does not yet compile a loop over a');
});

for (const sample of tableLoopSamples)
    test(`reference: ${sample.name}`, () => expectRun('reference', sample.source, sample));

test('lowers a loop over a table to a `loop` that walks its slots', () => {
    const program = checkSource(`fn f(mut ~m: mut ~Map(Int, Int), mut s: Set(Int)) {
    for k, mut ~v in ~m { v = dup(~v) + k }
    for mut x in s { () }
}`);
    const text = printTypedProgram(program);
    expect(text).toMatch(/loop each key .* value .* of/);
    expect(text).toMatch(/loop take key .* of/);
});

// No compiled target walks the slots of a table yet. Each says so, naming itself.
const walk = `{ let mut m = Map.empty()
  let _ = Map.insert(~m, 1, 2)
  for mut ~v in ~m { v = dup(~v) + 1 }
  Map.size(~m) }`;
const parameterWalk = 'fn f(s: Set(Int)) { for x in s { () } }';

for (const [backend, compile] of [
    ['C', () => compileSource(walk, { target: detectTarget('native') })],
    ['Go', () => compileSource(walk, { target: goTarget('go1.22') })],
    ['Wasm', () => compileWasmSource(walk)],
    ['TypeScript', () => compileTs(checkSource(walk))],
] as const)
    test(`the ${backend} backend refuses a loop over a table`, () => {
        expect(compile).toThrow(`The ${backend} backend does not yet compile a loop over a`);
    });

test('the linear and Lean backends refuse a loop over a table', () => {
    for (const compile of [
        () => compileLinear(walk),
        () => compileLinear(parameterWalk),
        () => compileLeanSource(parameterWalk, 'f'),
    ])
        expect(compile).toThrow(/has no linear implementation/);
});
