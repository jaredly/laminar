import { expect, test } from 'bun:test';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { OpenTable } from '../src/open-table.ts';
import { formatReplValue } from '../src/repl.ts';
import type { SemanticType } from '../src/core/semantic.ts';
import { checkSource, firstCode } from './backend/checked-source.ts';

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
