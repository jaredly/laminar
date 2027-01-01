import { expect, test } from 'bun:test';
import { buildTs } from '@/src/backends/ts/build.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import { resultProtocol } from '@/src/backends/ts/runtime.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { canonical, expectRun } from '../backend/backends.ts';
import { tableLoopSamples } from '../backend/table-loop-samples.ts';

const cases = {
    'table-operations': `try {
    let mut scores = Map.fromList([("Ada", 7), ("Lin", 2), ("Ada", 8)])
    let insert = Map.insert
    let removed = Map.remove(~scores, "Lin")
    let old = insert(~scores, "Ada", 9)
    let items = Map.entries(~scores)
    let keys = Map.keys(~scores)
    let values = Map.values(~scores)
    let present = Map.contains(~scores, "Ada")
    let defaulted = Map.getOr(~scores, "Missing", 3)
    let mut seen = Set.fromList(["Ada", "Ada"])
    let mut another = Set.fromList(["Lin"])
    let mut all = Set.union(~seen, ~another)
    let mut both = Set.intersection(~seen, ~all)
    let mut extra = Set.difference(~all, ~both)
    let added = Set.insert(~both, "Ada")
    let deleted = Set.remove(~extra, "Lin")
    let mut holder = {m: scores, s: all}
    let mut rows = [:holder:]
    let _ = Map.insert(~rows[0].m, "Lin", 5)
    let erased = Set.remove(~rows[0].s, "Ada")
    let checked = Map.getOr(~rows[0].m, "Lin", 0)
    Map.clear(~rows[0].m)
    Set.clear(~rows[0].s)
    (items, keys, values, present, defaulted, added, deleted, erased, checked,
     Map.size(~rows[0].m), Set.toList(~rows[0].s),
     removed == Option.Some(2), old == Option.Some(8))
} catch { _ -> ([], [], [], false, 0, true, false, false, 0, -1, [], false, false) }`,
    'hash-evidence': `type Tree(a) = [Leaf(a), Branch(Tree(a), Tree(a))]
fn keyed(a, b) {
    let fresh = Set.empty
    let mut keys = fresh()
    let _ = Set.insert(~keys, {tail: [dup(~a)], mark: "é🙂"})
    let _ = Set.insert(~keys, {tail: [dup(~b)], mark: "abc"})
    Set.toList(~keys)
}
fn forward(a, b) { keyed(a, b) }
(
    forward(2, 4),
    forward(U8.fromInteger(2), U8.fromInteger(4)),
    forward(U32.fromInteger(2), U32.fromInteger(4)),
    forward(U64.fromInteger(2), U64.fromInteger(4)),
    forward('é', '🙂'),
    forward(Option.Some(2), Option.None),
    forward(Tree.Branch(Tree.Leaf(1), Tree.Leaf(2)), Tree.Leaf(3))
)`,
    'open-record-key': `fn collect(a: {x: Int, ...rest}, b: {x: Int, ...rest}) {
    let mut keys = Set.empty()
    let _ = Set.insert(~keys, dup(~a))
    let _ = Set.insert(~keys, dup(~b))
    Set.toList(~keys)
}
collect({x: 4, alpha: 'a', z: "a"}, {z: "b", alpha: 'b', x: 2})`,
    'table-churn': `{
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
    (Map.entries(~m), Set.toList(~s))
}`,
    'nested-copies': `{
    let mut inner = Map.fromList([("a", 1)])
    let mut outer = Map.fromList([(1, inner)])
    let mut cloned = dup(~outer)
    let mut got = match Map.get(~outer, 1) {
        mut Option.Some(x) -> x
        Option.None -> Map.empty()
    }
    let _ = Map.insert(~got, "b", 2)
    let mut replacement = Map.fromList([("a", 1), ("b", 2)])
    let _ = Map.insert(~cloned, 1, replacement)
    let independent = outer != dup(~cloned)
    let gotContents = Map.entries(~got)
    let mut other = Map.fromList([(1, Map.fromList([("b", 2), ("a", 1)]))])
    let equal = cloned == other
    (independent, equal, gotContents)
}`,
    'linear-values': `type linear Ticket = Int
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
}`,
    'table-assertion': `try {
    let mut m = Map.fromList([("é", Set.fromList(['x']))])
    let empty = Map.empty()
    assertEqual(m, empty)
    ""
} catch { AssertionFailed(message) -> message }`,
};

test.each(Object.entries(cases))(
    '%s agrees with reference in the browser JavaScript embedding',
    (_name, source) => {
        const program = checkSource(source);
        const actual = compileTsJavaScript(program, { debug: true }).program.main();
        expect(canonical(resultProtocol(actual))).toEqual(canonical(executeTypedProgram(program)));
    },
);

test('Map and Set emit a standalone type-checked TypeScript module', () => {
    const samples = Object.entries(cases).map(([name, source]) => {
        const program = checkSource(source);
        const { code } = compileTs(program, { debug: true });
        return { name, source: code, expected: canonical(executeTypedProgram(program)) };
    });
    const build = buildTs(samples, ['bun']);
    try {
        for (const run of build.runs)
            expect({
                name: run.name,
                value: canonical((run.result as { result: unknown }).result),
            }).toEqual({
                name: run.name,
                value: samples.find((sample) => sample.name === run.name)!.expected,
            });
    } finally {
        build.cleanup();
    }
}, 60_000);

// Loops over the slots of a table, the samples that the other targets run too (phase 9).
for (const sample of tableLoopSamples)
    test(
        `walks the slots on TypeScript: ${sample.name}`,
        () => expectRun('ts', sample.source, sample),
        180_000,
    );

for (const sample of tableLoopSamples)
    test(`walks the slots in the browser JavaScript embedding: ${sample.name}`, () => {
        const program = checkSource(checkedEntry(sample.source));
        const actual = compileTsJavaScript(program, { debug: true }).program.main();
        expect(canonical(resultProtocol(actual))).toEqual(canonical(executeTypedProgram(program)));
    });

test('a loop over a table waits in each pass, on TypeScript and the reference', async () => {
    const source = `fn feed(out, n: Int) { for i in 0..n { chanSend(out, i)
    sleep(1) } }
{
    let numbers = chanNew()
    let task = ~async feed(numbers, 5)
    let mut m = Map.fromList([(1, 10), (2, 20)])
    let mut s = Set.fromList([5])
    for _, mut ~v in ~m { v = dup(~v) + chanRecv(numbers) }
    let mut total = 0
    for k, v in dup(~m) { total = dup(~total) + v + chanRecv(numbers) }
    for x in dup(~s) { total = dup(~total) + x + chanRecv(numbers) }
    Task.await(~task)
    total
}`;
    // The first loop adds what the sender sent, 0 and 1, to the values 10 and 20 in either order.
    // The second adds the values, 31, and 2 and 3. The set adds 5 and 4.
    const expected = 31 + 5 + 9;
    await expectRun('reference', source, { expected });
    await expectRun('ts', source, { expected });
}, 60_000);

test('TypeScript and its JavaScript embedding lower a loop over a table to a walk over its slots', () => {
    const source = `{ let mut m = Map.empty()
    let _ = Map.insert(~m, "a", "b")
    for k, mut ~v in ~m { v = dup(~k) }
    let mut n = 0
    for mut v in m { n = dup(~n) + String.byteCount(v) }
    n }`;
    for (const code of [
        lowerTs(checkSource(source), {}).code,
        lowerTs(checkSource(source), { javascript: true }).code,
    ]) {
        expect(code).toContain('.take(');
        expect(code).toContain('rt.tableSlot');
    }
});
