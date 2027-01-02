import { expect, test } from 'bun:test';
import { encodeWasm } from '@/src/backends/wasm/encode.ts';
import { Builder } from '@/src/backends/wasm/lower/builder.ts';
import { keyHash } from '@/src/backends/wasm/lower/hash.ts';
import { checkOptions, finishModule, startModule, text } from '@/src/backends/wasm/lower/module.ts';
import { func, i64 } from '@/src/backends/wasm/syntax.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { lowerWasm } from '@/src/backends/wasm/lower.ts';
import { printWasm } from '@/src/backends/wasm/print.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';
import { checkSource, compileWasmSource } from '../backend/checked-source.ts';
import { tableLoopSamples } from '../backend/table-loop-samples.ts';

function compare(source: string, expected?: unknown) {
    const reference = executeTypedProgram(checkSource(source));
    if (expected !== undefined) expect(reference as unknown).toEqual(expected);
    for (const optimize of [false, true]) {
        const { bytes } = compileWasmSource(source, { optimization: { optimize } });
        expect(runWasm(bytes).results).toEqual([reference]);
    }
}

test('Wasm Map and Set preserve reference slot order through growth and deletion', () => {
    compare(`{
        let mut m = Map.empty()
        let mut s = Set.empty()
        for i in 0..97 {
            let _ = Map.insert(~m, i, i * i)
            let _ = Set.insert(~s, i)
            ()
        }
        for i in 0..73 {
            let _ = Map.remove(~m, i * 3)
            let _ = Set.remove(~s, i * 3)
            ()
        }
        let mut copy = dup(~m)
        let equal = dup(~m) == dup(~copy)
        Map.clear(~copy)
        (equal, Map.entries(~copy), Map.entries(~m), Set.toList(~s))
    }`);
});

test('Wasm hashes structural key encodings into the reference slots', () => {
    compare(`type Key = {a: Int, b: U8, c: U32, d: U64, flag: Bool, letter: Char, text: String, payload: List(((), Option(Result(Int, String))))}
    fn sample(i) {
        let code = i + 97
        let mut letter = try { Char.fromCode(code) } catch { _ -> 'a' }
        let mut result = if i % 2 == 0 { Result.Ok(dup(~i)) } else { Result.Err("é😀") }
        Key.({a: 0 - i, b: U8.fromInteger(i), c: U32.fromInteger(i), d: U64.fromInteger(0 - i),
              flag: i % 2 == 0, letter: letter, text: "é😀",
              payload: [((), Option.Some(result)), ((), Option.None)]})
    }
    {
        let mut map = Map.empty()
        for i in 0..24 { let _ = Map.insert(~map, sample(i), i)
            () }
        let _ = Map.remove(~map, sample(6))
        let retained = Map.contains(~map, sample(9))
        let removed = Map.contains(~map, sample(6))
        (retained, removed, Map.values(~map))
    }`);
});

test('Wasm matches the full 64-bit structural hash goldens', () => {
    const concrete = compileWasmSource('(1, "string")').concrete();
    const options = {};
    const low = startModule(concrete, options, checkOptions(concrete, options));
    low.module.functions.push(func('main', 0, []));
    const cases = [
        {
            kind: 'i64',
            value: (b: Builder) => b.scalar(i64(-1n), 'i64'),
            expected: 0xbace073f66231a00n,
        },
        {
            kind: 'string',
            value: (b: Builder) => text(low, b, 'é\0🙂'),
            expected: 0x8099261dd1a5ea56n,
        },
    ];
    for (const { kind, value } of cases) {
        const test = func(kind, 0, ['i64']);
        const b = new Builder(test);
        const layout = concrete.layouts.find((item) => item.kind === kind)!;
        const input = value(b);
        b.emit(keyHash(low, b, layout.id, input));
        low.module.functions.push(test);
        low.module.exports.push({ name: kind, kind: 'function', value: kind });
    }
    // The standalone entry normally starts the arena beyond the static strings.
    low.module.globals.find((g) => g.name === 'heap')!.value = Math.ceil(low.dataEnd / 8) * 8;
    const { instance } = runWasm(encodeWasm(finishModule(low)));
    for (const { kind, expected } of cases) {
        const hash = instance.exports[kind] as () => bigint;
        expect(BigInt.asUintN(64, hash())).toBe(expected);
    }
});

test('Wasm moves linear values through first-class Map members on projected fields', () => {
    compare(
        `type linear Ticket = Int
    fn redeem(mut option: Option(Ticket)) {
        match option { mut Option.Some(t) -> match t { mut Ticket.(n) -> n }
            Option.None -> 0 }
    }
    {
        let mut m = Map.empty()
        let mut row = {scores: m}
        let insert = Map.insert
        let remove = Map.remove
        let _ = redeem(insert(~row.scores, "id", Ticket.(7)))
        let old = redeem(insert(~row.scores, "id", Ticket.(9)))
        let moved = redeem(remove(~row.scores, "id"))
        (old, moved, row)
    }`,
        [7, 9, [[]]],
    );
});

test('Wasm grows a table through a vector index projection', () => {
    compare(
        `try {
    let mut table = Map.empty()
    let mut rows = [:{scores: table}:]
    for i in 0..32 {
        let _ = Map.insert(~rows[0].scores, i, i + 1)
        ()
    }
    let count = Map.size(~rows[0].scores)
    let _ = Map.remove(~rows[0].scores, 7)
    (count, Map.size(~rows[0].scores))
} catch { _ -> (-1, -1) }`,
        [32, 31],
    );
});

test('Wasm copies nested tables and renders failed assertions with typed members', () => {
    compare(`try {
        let mut inner = Set.empty()
        let _ = Set.insert(~inner, {name: "original"})
        let mut outer = Map.empty()
        let _ = Map.insert(~outer, 1, inner)
        let mut duplicate = dup(~outer)
        let mut child = match Map.remove(~duplicate, 1) {
            mut Option.Some(found) -> found
            Option.None -> Set.empty()
        }
        let _ = Set.insert(~child, {name: "extra"})
        let _ = Map.insert(~duplicate, 1, child)
        assertEqual(outer, duplicate)
        ""
    } catch { AssertionFailed(message) -> message }`);
});

test('Wasm Map and Set reuse backing buffers through long insertion and removal churn', () => {
    const { bytes } = compileWasmSource(
        `{
        let mut m = Map.empty()
        let mut s = Set.empty()
        let before = heapsize()
        for i in 0..1024 {
            let _ = Map.insert(~m, i, i)
            let _ = Set.insert(~s, i)
            let _ = Map.remove(~m, i)
            let _ = Set.remove(~s, i)
            ()
        }
        (Map.size(~m), Set.size(~s), heapsize() - before)
    }`,
        { optimization: { optimize: true } },
    );
    const [result] = runWasm(bytes).results as [number[]];
    expect(result?.slice(0, 2)).toEqual([0, 0]);
    // The arena retains boxed arguments, results, and lenses. The bound covers
    // those plus one backing buffer per container, with room for alignment.
    expect(result?.[2]).toBeLessThan(256 * 1024);
});

// Nothing is freed on this target, and what a pass of a loop made is given back only where nothing
// can reach it. A build that overwrites what is given back finds a pass that was wrong about that.
const runPoisoned = (source: string, expected: unknown) => {
    for (const optimize of [false, true]) {
        const { bytes } = compileWasmSource(checkedEntry(source), {
            optimization: { optimize },
            poisonReclaimed: true,
        });
        expect(runWasm(bytes).results).toEqual([returned(expected)]);
    }
};

// Direct Wasm goes out of bounds, with or without a table, where a user walker lends what `match ~b`
// focuses and the body writes it and then reads it again.
const focusedWrite = 'a user type that wraps a map and a set, and calls their walkers';

for (const { name, source, expected } of tableLoopSamples)
    (name === focusedWrite ? test.failing : test)(
        `Wasm walks the slots: ${name}`,
        () => runPoisoned(source, expected),
        120_000,
    );

test('Wasm walks the slots through the walkers of a user type', () => {
    runPoisoned(
        `type Bag = [Bag(Map(String, Int), Set(Int))]
impl Bag {
    fn walkKeyedMut(mut ~b: mut ~Bag, mut ~env, ~view, visit) {
        match ~b { Bag.Bag(m, _) -> Map.walkKeyedMut(~m, ~env, ~view, visit) }
    }
    fn walkShared(b: Bag, mut ~env, ~view, visit) {
        match b { Bag.Bag(_, s) -> Set.walkShared(s, ~env, ~view, visit) }
    }
}
{
    let mut m = Map.empty()
    let _ = Map.insert(~m, "ab", 1)
    let mut s = Set.empty()
    let _ = Set.insert(~s, 9)
    let mut bag = Bag.Bag(m, s)
    for k, mut ~v in ~bag { v = dup(~v) + String.byteCount(dup(~k)) }
    let mut total = 0
    for k, mut ~v in ~bag { total = dup(~total) + dup(~v) }
    for x in bag { total = dup(~total) * 10 + x }
    total
}`,
        39,
    );
});

test('Wasm keeps what a loop over a table writes into older storage', () => {
    compare(
        `{
        let mut m = Map.empty()
        for i in 0..20 { let _ = Map.insert(~m, i, "")
            () }
        let mut seen = []
        for k, mut ~v in ~m { v = "v\${k}"
            let noise = "\${k}\${k}\${k}"
            () }
        for ~v in ~m { seen = [dup(~v), ...dup(~seen)] }
        let mut taken = ""
        for k, mut v in m { taken = "\${dup(~taken)}\${k}\${v}" }
        (seen, taken)
    }`,
    );
});

test('a long read loop over a table of scalars needs no more storage than one pass', () => {
    const count = 100_000;
    const source = `{
    let mut m = Map.empty()
    let mut s = Set.empty()
    for i in 0..${count} { let _ = Map.insert(~m, i, 1)
        let _ = Set.insert(~s, i)
        () }
    let before = heapsize()
    let mut n = 0
    for _ in 0..10 {
        for k, ~v in ~m { n = n + k + dup(~v) }
        for ~x in ~s { n = n + x }
    }
    (n, heapsize() - before)
}`;
    for (const optimize of [false, true]) {
        const { bytes } = compileWasmSource(source, {
            optimization: { optimize },
            maxMemoryPages: 4096,
        });
        const [[n, used]] = runWasm(bytes).results as [[number, number]];
        const keys = (count * (count - 1)) / 2;
        expect(n).toBe(10 * (2 * keys + count));
        // One pass that was not given back would take more than this many times over.
        expect(used).toBeLessThan(64 * 1024);
    }
});

test('Wasm walks a table with a `loop` over its slots', () => {
    const { concrete } = compileWasmSource(
        `{ let mut m = Map.empty()
        let _ = Map.insert(~m, 1, 2)
        for mut ~v in ~m { v = dup(~v) + 1 }
        Map.size(~m) }`,
    );
    const code = printWasm(lowerWasm(concrete()));
    expect(code).toMatch(/\(loop \$slots\d+/);
});
