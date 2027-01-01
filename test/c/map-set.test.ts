import { expect, test } from 'bun:test';
import { compileSource } from '../backend/checked-source.ts';
import { expectRun, executionEnabled } from '../backend/backends.ts';
import { cTestTarget } from '../backend/test-target.ts';
import { runC } from '../../src/backends/c/build.ts';
import { printConcreteProgram } from '../../src/concrete-ir/print-concrete.ts';
import { resourceMetrics } from '../backend/resource-metrics.ts';
import { tableLoopSamples } from '../backend/table-loop-samples.ts';
import { checkedEntry } from '../backend/checked-entry.ts';

const source = `{
    let mut m = Map.empty()
    let mut s = Set.empty()
    for i in 0..96 {
        let _ = Map.insert(~m, {part: i, suffix: ["é", "😀"]}, i)
        let _ = Set.insert(~s, i)
        ()
    }
    for i in 0..39 {
        let _ = Map.remove(~m, {part: i * 2, suffix: ["é", "😀"]})
        let _ = Set.remove(~s, i * 2)
        ()
    }
    let mut copy = dup(~m)
    let _ = Map.insert(~copy, {part: 33, suffix: ["é", "😀"]}, 99)
    let size = Map.size(~copy)
    Map.clear(~copy)
    (Map.size(~m), Set.size(~s), Map.get(~m, {suffix: ["é", "😀"], part: 33}), size, Map.size(~copy))
}`;

test('lowers hash tables, compound key hashing, and table ownership to C', () => {
    const result = compileSource(source, { target: cTestTarget('map-set') });
    expect(result.code).toContain('table_probe');
    expect(result.code).toContain('table_hash_feed');
    expect(result.code).toContain('table_copy');
    expect(result.code).toContain('table_drop');
});

const native = executionEnabled('native') ? test : test.skip;
native('grows, deletes and copies hash tables under C sanitizers', async () => {
    await expectRun('native', source, {
        expected: [57, 57, { kind: 'variant', name: 'Some', items: [33] }, 57, 0],
    });
});

// `for` loops over the slots of a table. Each key and value of these that owns memory is to be
// released once: the sanitizers see a release too many, and the counters one too few.
for (const sample of tableLoopSamples)
    native(
        `walks the slots: ${sample.name}`,
        async () => {
            await expectRun('native', sample.source, sample);
            const { metrics } = await resourceMetrics(checkedEntry(sample.source));
            expect(metrics).toMatchObject({ liveBlocks: 0, liveBytes: 0 });
        },
        60000,
    );

test('lowers a loop over a table to a walk over its slots', () => {
    const { code, concrete } = compileSource(
        `{ let mut m = Map.empty()
    let _ = Map.insert(~m, "a", "b")
    for k, mut ~v in ~m { v = dup(~k) }
    let mut n = 0
    for mut v in m { n = dup(~n) + String.byteCount(v) }
    n }`,
        { target: cTestTarget('map-set-walk') },
    );
    const printed = printConcreteProgram(concrete());
    expect(printed).toMatch(/loop key .+ value .+ of /);
    expect(printed).toMatch(/loop take key .+ value .+ of /);
    expect(code).toContain('.occupied = false;');
});

native(
    'walks a table of many entries in every mode at -O0',
    async () => {
        const count = 100000;
        const source = `fn build() { let mut m = Map.empty()
    for i in 0..${count} { let _ = Map.insert(~m, i, "v")
        () }
    m }
{
    let mut m = build()
    let mut n = 0
    for k, v in dup(~m) { n = dup(~n) + String.byteCount(v) }
    for ~v in ~m { n = dup(~n) + String.byteCount(dup(~v)) }
    for mut ~v in ~m { v = "ww" }
    for mut v in m { n = dup(~n) + String.byteCount(v) }
    let mut seen = 0
    let caught = try { for mut v in build() { seen = dup(~seen) + 1
        if dup(~seen) == ${count - 10} { throw Stop } else { () } }
        0 } catch { Stop -> 1 }
    (n, caught, seen)
}`;
        const { code } = compileSource(source, { target: cTestTarget('map-set-long') });
        const { results } = await runC(code, { compiler: 'clang' });
        expect(results).toEqual([[4 * count, 1, count - 10]]);
    },
    60000,
);

const structured = `type Key = [Named({name: String, trail: List(Int)}), Missing]
type linear Ticket = Int
fn consume(mut value: Option(Ticket)): Int {
    match value {
        Option.None -> 0
        mut Option.Some(ticket) -> match ticket { mut Ticket.(n) -> n }
    }
}
try {
    let mut holder = {maps: [:Map.empty():]}
    let insert = Map.insert
    let removed = Map.remove
    let key = Key.Named({name: "é", trail: [3, 9]})
    let _ = insert(~holder.maps[0], dup(~key), 1)
    let _ = removed(~holder.maps[0], dup(~key))
    let mut a = Map.empty()
    let mut b = Map.empty()
    let _ = Map.insert(~a, "a", 1)
    let _ = Map.insert(~b, "b", 2)
    let message = try { assertEqual(a, b)
        ""
    } catch { AssertionFailed(text) -> text }
    let mut c = Map.empty()
    let _ = Map.insert(~c, "🔑", 6)
    let mut tickets = Map.empty()
    let dropped = consume(Map.insert(~tickets, dup(~key), Ticket.(7)))
    let number = consume(Map.remove(~tickets, key))
    (dropped + number, message, Map.keys(~c), Map.values(~c), Map.entries(~c), holder, tickets)
} catch { _ -> (0, "", [], [], [], {maps: [:Map.empty():]}, Map.empty()) }`;

test('lowers first-class mutations of nested places and collection display to C', () => {
    const result = compileSource(structured, { target: cTestTarget('map-set-structured') });
    expect(result.code).toContain('Map([');
    expect(result.code).toContain('table_hash_feed');
});

native('moves a linear value through a nested place and renders failed equality', async () => {
    await expectRun('native', structured, {
        expected: [
            7,
            'assertEqual failed\n  actual:   Map([("a", 1)])\n  expected: Map([("b", 2)])',
            ['🔑'],
            [6],
            [['🔑', 6]],
            [[[]]],
            [],
        ],
    });
});

const goldens = `{
    let mut numbers = Set.empty()
    let mut strings = Set.empty()
    let _ = Set.insert(~numbers, -1)
    let _ = Set.insert(~strings, "é\u0000🙂")
    (Set.size(~numbers), Set.size(~strings))
}`;

native('C key hashes match the full 64-bit goldens', async () => {
    const target = cTestTarget('map-set-goldens');
    const { code } = compileSource(goldens, { target });
    const instrumented = code.replaceAll(
        'return hash ^ (hash >> 31);',
        'fprintf(stderr, "%016llx\\n", (unsigned long long)(hash ^ (hash >> 31)));\n    return hash ^ (hash >> 31);',
    );
    const result = await runC(instrumented, { compiler: 'clang', sanitize: true });
    expect(result.stderr.trim().split(/\r?\n/)).toEqual(['bace073f66231a00', '8099261dd1a5ea56']);
});
