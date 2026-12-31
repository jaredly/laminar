import { expect, test } from 'bun:test';
import { compileSource } from '../backend/checked-source.ts';
import { expectRun, executionEnabled } from '../backend/backends.ts';
import { cTestTarget } from '../backend/test-target.ts';
import { runC } from '../../src/backends/c/build.ts';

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
