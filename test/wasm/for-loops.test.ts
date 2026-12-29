/**
 * Loops on direct Wasm (docs/plans/for-loops-plan.md, Phase 12). Nothing is freed on this target, so
 * what a pass allocates is given back at its end only where nothing can reach it. A build that
 * overwrites what is given back finds a pass that was wrong about that.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { lowerWasm } from '@/src/backends/wasm/lower.ts';
import { printWasm } from '@/src/backends/wasm/print.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';
import { compileWasmSource } from '../backend/checked-source.ts';
import {
    builtInLoopSamples,
    chainWalks,
    lastCallWalks,
    longLoops,
} from '../backend/for-loop-samples.ts';

setDefaultTimeout(120_000);

type Options = NonNullable<Parameters<typeof compileWasmSource>[1]>;
const compile = (source: string, options?: Options) =>
    compileWasmSource(checkedEntry(source), options);
const run = (source: string, options?: Options) => runWasm(compile(source, options).bytes).results;
const settings = [true, false].map((optimize) => ({ optimization: { optimize } }));

/** What a pass puts somewhere that outlives it, by each way there is to do that. */
const kept = [
    {
        name: 'text and lists that go into places outside, straight or through a call',
        source: `fn push(mut ~l: mut ~List(String), s: String) { l = ["\${s}", ...dup(~l)] }
{ let mut log = []
  let mut last = ("", [0])
  let mut v = [:"", "", "":]
  for i in 0..3 { let s = "s\${i}"
    push(~log, "\${s}!")
    last = ("\${s}", [i, i + 1])
    try { v[2 - i] = "\${s}?" } catch { IndexOutOfBounds(_) -> () }
    let t = "noise\${i}\${s}"
    if String.byteCount(t) > 99 { log = [] } else { () } }
  (log, last, v) }`,
        expected: [
            ['s2!', 's1!', 's0!'],
            ['s2', [2, 3]],
            ['s2?', 's1?', 's0?'],
        ],
    },
    {
        name: 'what an inner loop puts in a place of the outer pass, which ends with that pass',
        source: `{ let mut n = 0
  for i in 0..4 { let mut text = "a\${i}"
    for j in 0..3 { let more = "\${j}"
      text = "\${dup(~text)}\${more}" }
    let mut parts = [text]
    for j in 0..2 { parts = ["\${j}", ...dup(~parts)] }
    for ~p in ~parts { n = n * 3 + String.byteCount(dup(~p)) } }
  n }`,
        expected: [0, 1, 2, 3].reduce((n) => ((n * 3 + 1) * 3 + 1) * 3 + 5, 0),
    },
    {
        name: 'an error with text in it, thrown out of a pass',
        source: `{ let mut n = 0
  let r = try { for i in 0..9 { let s = "e\${i}"
      n = n + String.byteCount(s)
      if i == 5 { throw Stop("\${s}\${n}") } else { () } }
    "end" } catch { Stop(s) -> s }
  for i in 0..9 { let s = "over\${i}"
    n = n + String.byteCount(s) }
  (r, n) }`,
        expected: ['e512', 57],
    },
    {
        name: 'numbers that are moved out of their places and put back',
        source: `{ let mut n = 1
  let mut m = 10
  let mut f = 0.5
  let mut flag = false
  for i in 0..5 { let mut saved = n
    if i % 2 == 0 { n = m } else { n = saved + i }
    m := saved
    f = f * 2.0
    flag = f > 8.0 }
  (n, m, f, flag) }`,
        expected: [10, 13, 16, true],
    },
    {
        name: 'lists of which parts are lenses, in loops that write',
        source: `fn bump(mut ~(n, l)) { for mut ~x in ~l { x = x + n } }
{ let mut n = 1
  let mut a = 2
  let mut b = 3
  let mut rest = [4, 5]
  bump(~(n, rest))
  for mut ~x in ~[a, b, ...rest] { x = x * 10 }
  let mut pair = (7, [1, 2, 3])
  bump(~pair)
  let mut one = [1]
  match ~one { [_, ...t] -> for mut ~x in ~t { x = 0 }
    [] -> () }
  for mut ~x in ~[b, ...one] { x = x * 10 }
  (n, a, b, rest, pair, one) }`,
        expected: [1, 20, 300, [50, 60], [7, [8, 9, 10]], [10]],
    },
    {
        name: 'the elements of vectors of each kind of storage, taken out in order',
        source: `{ let mut out = ""
  for mut x in [::] { out = "\${dup(~out)}\${x + 0}" }
  for mut x in [:1:] { out = "\${dup(~out)}\${x}," }
  for mut x in [:1, 2, 3, 4:] { out = "\${dup(~out)}\${x}," }
  for mut x in [:true, false, false:] { out = "\${dup(~out)}\${x}," }
  for mut (a, b) in [:(1, 2.5), (3, 4.5), (5, 6.5):] { out = "\${dup(~out)}\${a}/\${b}," }
  for mut x in [:"p", "q", "r":] { out = "\${dup(~out)}\${x}," }
  out }`,
        expected: '1,1,2,3,4,true,false,false,1/2.5,3/4.5,5/6.5,p,q,r,',
    },
];

describe('a program means the same where what passes made is overwritten', () => {
    for (const { name, source, expected } of [...builtInLoopSamples, ...kept])
        it(name, () => {
            for (const options of settings)
                expect(run(source, { ...options, poisonReclaimed: true })).toEqual([
                    returned(expected),
                ]);
        });
});

describe('a long loop needs no more storage than a short one', () => {
    const passes = 1_000_000;
    // Each of these would need at least 16 MiB if a pass left as much as one box behind.
    for (const [name, source, expected] of [
        [
            'that adds up its counter',
            `{ let mut n = 0\n for i in 0..${passes} { n = n + i }\n n }`,
            (passes * (passes - 1)) / 2,
        ],
        [
            'in another loop, in a function that a third calls',
            `fn f(m: Int) { let mut n = 0
 for i in 0..m { for j in 0..10 { n = n + j - i } }
 n }
{ let mut n = 0
 for i in 0..${passes / 100} { n = n + f(10) }
 n }`,
            0,
        ],
        [
            'that makes text and lists in each pass, and calls',
            `fn f(i: Int) { let l = [i, i + 1]
 match l { [a, ..._] -> a + 1
  [] -> 0 } }
{ let mut n = 0
 for i in 0..${passes} { let s = "\${i % 7}ab"
  n = n + String.byteCount(s) + f(i) - i }
 n }`,
            passes * 4,
        ],
    ] as const)
        it(name, () => {
            for (const options of settings)
                expect(run(source, { ...options, maxMemoryPages: 2 })).toEqual([
                    returned(expected),
                ]);
        });
    it('over a vector, with each header', () => {
        const count = 100_000;
        const source = `{ let mut v = try { Vector.array(${count}, 7) } catch { InvalidArrayLength(_) -> [::]
 ResourceLimit(_) -> [::] }
 let mut n = 0
 for x in dup(~v) { n = n + x }
 for ~x in ~v { n = n + x }
 for mut ~x in ~v { x = x + 1 }
 for mut x in v { n = n + x }
 n }`;
        // The two vectors, and the copies of one that making it takes.
        const pages = Math.ceil((3 * 8 * count) / 65536) + 2;
        // Without the optimizer a lens on an element is a value, so vectors hold their numbers in
        // boxes of their own, and each write to an element leaves a new box behind.
        expect(run(source, { maxMemoryPages: pages })).toEqual([returned(22 * count)]);
    });
});

describe('long walks', () => {
    // A walk that makes a value for each element runs out of arena and not of stack: at 1,000,000 of
    // them these take up to 2 GiB. The bound here is the most that a program can ask for.
    for (const { name, source, expected } of [
        ...longLoops(100_000),
        ...lastCallWalks(100_000),
        chainWalks(50_000)[0]!,
    ])
        it(name, () => {
            for (const options of settings)
                expect(run(source, { ...options, maxMemoryPages: 32_767 })).toEqual([
                    returned(expected),
                ]);
        });
});

describe('the code of a loop', () => {
    const text = (source: string) => printWasm(lowerWasm(compile(source).concrete()));
    const count = (code: string, part: string) => code.split(part).length - 1;
    it('is one `loop` that `br_if` runs again, with its counter in a local', () => {
        const code = text(`fn f(m: Int) { let mut n = 0\n for i in 0..m { n = n + i }\n n }\nf(3)`);
        const body = code
            .split('\n  (func ')
            .find((one) => one.startsWith('$code') && one.includes('(loop $for'))!;
        expect(count(body, '(loop ')).toBe(1);
        expect(body).toMatch(/\(br_if \$for\d+ /);
        const pass = body.slice(body.indexOf('(loop $for'), body.indexOf('(br_if $for'));
        // All it calls is the trap for a condition that is neither `true` nor `false`.
        expect(pass.match(/call \$(?!trap)\w+/g)).toBeNull();
    });
    it('gives back what a pass made only where nothing keeps it', () => {
        const rewinds = (body: string) =>
            count(
                text(`{ let mut s = ""\n let mut n = 0\n for i in 0..3 { ${body} }\n (s, n) }`),
                '(global.set $heap (local.get $v',
            );
        const none = rewinds('n = i');
        expect(rewinds('n = String.byteCount("a${i}")')).toBe(none);
        expect(rewinds('s = "a${i}"')).toBe(none - 1);
    });
});
