import { checkedEntry, successfulValue } from './backend/checked-entry.ts';
/**
 * Self tail calls are loops on both compiled targets. The programs run with a count small
 * enough for the reference evaluator, which every backend must agree with, and again with one
 * far past what a stack holds: native code at `-O0` under the sanitizers overflows its stack
 * long before it, and Go's stack limit of 1 GB cannot hold that many frames either.
 */
import { describe, expect, it } from 'bun:test';
import { detectTarget } from '../src/backend/host.ts';
import type { Statement } from '../src/backend/imperative/statements.ts';
import { goTarget } from '../src/backend/target.ts';
import { loopSelfTailCalls } from '../src/backends/c/tail-calls.ts';
import { checkSource, compileSource } from './backend/checked-source.ts';
import { expectRun, executionEnabled } from './backend/backends.ts';
import { referenceRun } from './backend/reference-run.ts';

const execution = (name: 'native' | 'go') => (executionEnabled(name) ? it : it.skip);
const dual = (source: string) => `${source}`;
const small = 30;
const large = 30_000_000;

type Program = {
    name: string;
    /** The function that must become a loop. */
    loops: string;
    source: (n: number) => string;
    expected: (n: number) => unknown;
    output?: (n: number) => string;
};

const programs: Program[] = [
    {
        name: 'an accumulator',
        loops: 'sum',
        source: (n) => `fn sum(n, acc) { if n == 0 { acc } else { sum(n - 1, acc + n) } }
{sum(${n}, 0)}`,
        expected: (n) => (n * (n + 1)) / 2,
    },
    {
        // Every argument is another parameter's value, so none may be stored early.
        name: 'permuted arguments',
        loops: 'permute',
        source: (
            n,
        ) => `fn permute(n, a, b, c) { if n == 0 { (a, b, c) } else { permute(n - 1, c, a, b) } }
{permute(${n}, 1, 2, 3)}`,
        expected: (n) =>
            [
                [1, 2, 3],
                [3, 1, 2],
                [2, 3, 1],
            ][n % 3],
    },
    {
        name: 'owned arguments that trade places',
        loops: 'trade',
        source: (
            n,
        ) => `fn trade(n, mut a, mut b) { if n == 0 { (a, b) } else { trade(n - 1, b, a) } }
{trade(${n}, [:1:], [:2, 3:])}`,
        expected: (n) => (n % 2 ? [[2, 3], [1]] : [[1], [2, 3]]),
    },
    {
        // Each pass drops the buffer it replaces, once: the leak guard and ASan check it.
        name: 'an owned argument replaced on each pass',
        loops: 'replace',
        source: (n) => `fn replace(n, mut v) {
    if n == 0 { v } else {
        v := Vector.array(2, dup(n))
        replace(n - 1, v)
    }
}
{replace(${n}, [::])}`,
        expected: () => [1, 1],
    },
    {
        name: 'a lens parameter passed along',
        loops: 'fill',
        source: (n) => `fn fill(i, mut ~v) {
    if i == Vector.size(~v) { () } else {
        v[i] := dup(i)
        fill(i + 1, ~v)
    }
}
{
    let mut v = Vector.array(${n}, 0)
    fill(0, ~v)
    (dup(~v[0]), dup(~v[Vector.size(~v) - 1]))
}`,
        expected: (n) => [0, n - 1],
    },
    {
        // The error passes through the loop, and what the last pass owns is dropped.
        name: 'an error thrown after many passes',
        loops: 'search',
        source: (n) => `fn search(n, mut seen) {
    if n == 0 { throw Done(Vector.size(~seen)) } else { search(n - 1, seen) }
}
{try { search(${n}, [:1, 2, 3:]) } catch { Done(count) -> count }}`,
        expected: () => 3,
    },
    {
        name: 'a unit function that prints a string it builds',
        loops: 'countdown',
        source: (n) => `fn countdown(n) {
    if n == 0 { () } else {
        if n % 10000000 == 0 { print("at \${n}") } else { () }
        countdown(n - 1)
    }
}
{countdown(${n})}`,
        expected: () => null,
        output: (n) => (n === large ? 'at 30000000\nat 20000000\nat 10000000\n' : ''),
    },
    {
        // Each branch gives its value to a variable of its own, copied out to the result.
        name: 'calls in nested branches',
        loops: 'collatz',
        source: (n) => `fn collatz(n, x, most) {
    if n == 0 { most } else {
        let top = if x > most { x } else { most }
        if x == 1 { collatz(n - 1, 27, top) } else {
            let half = x / 2
            if half * 2 == x { collatz(n - 1, half, top) } else { collatz(n - 1, x * 3 + 1, top) }
        }
    }
}
{try { collatz(${n}, 27, 0) } catch { _ -> -1 }}`,
        expected: (n) => {
            let [x, most] = [27, 0];
            // The sequence from 27 is back at 1 after 111 steps.
            for (let i = 0; i < Math.min(n, 200); i++) {
                most = Math.max(most, x);
                x = x === 1 ? 27 : x % 2 ? x * 3 + 1 : x / 2;
            }
            return most;
        },
    },
    {
        name: 'throwing unit calls in nested branches',
        loops: 'mark',
        source: (n) => `fn mark(i, mut ~v) {
    if i == ${n} { () } else {
        let at = i % 2
        if at == 0 {
            v[at] := dup(i)
            mark(i + 1, ~v)
        } else {
            v[at] := 0 - i
            mark(i + 1, ~v)
        }
    }
}
{try {
    let mut v = [:0, 0:]
    mark(0, ~v)
    (dup(~v[0]), dup(~v[1]))
} catch { _ -> (-1, -1) }}`,
        expected: (n) => [n - 2, 1 - n],
    },
    {
        name: 'a call in a nested match, with an error thrown after many passes',
        loops: 'scan',
        source: (n) => `fn scan(n, acc) {
    if n < 0 { acc } else {
        if n == 0 { throw Found(acc) } else {
            let odd = n % 2
            match odd {
                0 -> scan(n - 1, acc + n)
                _ -> scan(n - 1, acc)
            }
        }
    }
}
{try { scan(${n}, 0) } catch {
    Found(total) -> 0 - total
    _ -> 1
}}`,
        expected: (n) => -((n / 2) * (n / 2 + 1)),
    },
];

/**
 * Programs whose self call must stay a call on the targets listed, which are the ones that
 * still have something to do after it.
 */
const calls: {
    name: string;
    function: string;
    targets: readonly ('native' | 'go')[];
    source: string;
    expected: unknown;
}[] = [
    {
        targets: ['native', 'go'],
        name: 'its result is used',
        function: 'sum',
        source: dual('fn sum(n) { if n == 0 { 0 } else { dup(n) + sum(n - 1) } }\n{sum(30)}'),
        expected: 465,
    },
    {
        targets: ['native', 'go'],
        name: 'the value of the branch it ends is used',
        function: 'depth',
        source: `fn depth(n) {
    if n == 0 { 0 } else {
        let below = if n % 2 == 0 { depth(n - 1) } else { depth(n - 1) }
        below + 1
    }
}
{try { depth(30) } catch { _ -> -1 }}`,
        expected: 30,
    },
    {
        // Go has no drop to run, so there the call is the last thing and is a jump.
        targets: ['native'],
        name: 'it has a value to drop afterwards',
        function: 'say',
        source: dual(`fn say(n, mut text) { if n == 0 { text } else { say(n - 1, "n=\${n}") } }
{say(30, "")}`),
        expected: 'n=1',
    },
    {
        targets: ['native', 'go'],
        name: 'it has a view to end afterwards',
        function: 'shrink',
        source: dual(`fn shrink(mut ~v) {
    if Vector.size(~v) == 1 { dup(~v[0]) } else { shrink(~Vector.slice(1, Vector.size(~v), ~v)) }
}
{
    let mut v = [:1, 2, 3, 4:]
    shrink(~Vector.slice(0, Vector.size(~v), ~v))
}`),
        expected: 4,
    },
];
/**
 * A lens on a local points into the frame in C, which a loop would reuse. Go's local
 * outlives its pass, so there the call is a jump.
 */
const frameLens = dual(`fn chain(n, mut ~last) {
    if n == 0 { dup(~last) } else {
        let mut next = dup(n) * 10 + dup(~last)
        chain(n - 1, ~next)
    }
}
{
    let mut start = 0
    chain(5, ~start)
}`);

/** The text of one function in emitted C or Go. */
const body = (code: string, name: string) => {
    const at = new RegExp(`^(?:func ${name}\\(|[A-Za-z].* \\*?${name}\\(void .*\\{$)`, 'm').exec(
        code,
    );
    if (!at) throw Error(`No function ${name}`);
    return code.slice(at.index, code.indexOf('\n}', at.index));
};
const emitted = (source: string, name: string, target: 'native' | 'go') =>
    body(
        compileSource(checkedEntry(source), {
            target: target === 'go' ? goTarget('test') : detectTarget('native'),
        }).code,
        name,
    );

describe('pointers into the frame in C', () => {
    /** Whether a function that passes `argument` to itself becomes a loop. */
    const loops = (argument: string) => {
        const body: Statement[] = [
            { kind: 'local', name: 'v', type: 'int64_t', value: '0' },
            {
                kind: 'if',
                arms: [
                    {
                        condition: 'p.read',
                        body: [
                            { kind: 'local', name: 'lens', type: 'Lens', value: argument },
                            { kind: 'set', name: 'v', value: 'f(NULL, lens)' },
                        ],
                    },
                    { body: [] },
                ],
            },
            'return v;',
        ];
        const fn = { name: 'f', parameters: [{ name: 'p', type: 'Lens' }], unit: '(Unit){0}' };
        return loopSelfTailCalls(fn, body) !== body;
    };
    it('keeps a call given the address of a local, however it is written', () => {
        for (const address of [
            '&local',
            '&local.read0',
            '&(local).read0',
            '&((local)).read0',
            '&p',
            '&p.read',
            '&(Backing){0}',
            '&local.items[0]',
        ])
            expect([address, loops(`(Lens){.read=${address}}`)]).toEqual([address, false]);
    });
    it('loops a call given a pointer that leads out of the frame', () => {
        for (const address of [
            '&p.read->item0',
            '&(p.read)->item0',
            '&box->item1',
            '&(*box).item1',
            'p.read',
        ])
            expect([address, loops(`(Lens){.read=${address}}`)]).toEqual([address, true]);
    });
});

describe('self tail calls', () => {
    for (const p of programs) {
        it(`loops ${p.name} on both targets`, () => {
            for (const target of ['native', 'go'] as const) {
                const text = emitted(dual(p.source(small)), p.loops, target);
                expect(text).toContain('continue');
                // The signature is the one place the function is still named.
                expect(text.split(`${p.loops}(`)).toHaveLength(2);
            }
        });
        it(`runs ${p.name} in the reference evaluator`, () => {
            const run = referenceRun(checkSource(checkedEntry(dual(p.source(small)))));
            expect(successfulValue(run.result)).toEqual(p.expected(small) as never);
        });
        for (const name of ['native', 'go'] as const)
            execution(name)(
                `runs ${p.name} on ${name} in a bounded stack`,
                async () => {
                    for (const n of [small, large])
                        await expectRun(name, dual(p.source(n)), {
                            expected: p.expected(n),
                            output: p.output?.(n),
                        });
                },
                240000,
            );
    }
    for (const c of calls) {
        it(`keeps a call when ${c.name}`, () => {
            for (const target of c.targets) {
                const text = emitted(c.source, c.function, target);
                expect(text).not.toContain('continue');
                expect(text.split(`${c.function}(`).length).toBeGreaterThan(2);
            }
            expect(
                successfulValue(referenceRun(checkSource(checkedEntry(c.source))).result),
            ).toEqual(c.expected as never);
        });
        for (const name of ['native', 'go'] as const)
            execution(name)(
                `runs on ${name} when ${c.name}`,
                () => expectRun(name, c.source, { expected: c.expected }),
                120000,
            );
    }
    it('keeps a call in C that is given a lens on a local', () => {
        expect(emitted(frameLens, 'chain', 'native')).not.toContain('continue');
        expect(emitted(frameLens, 'chain', 'go')).toContain('continue');
        expect(successfulValue(referenceRun(checkSource(checkedEntry(frameLens))).result)).toBe(
            150 as never,
        );
    });
    for (const name of ['native', 'go'] as const)
        execution(name)(
            `gives each pass its own local on ${name}`,
            () => expectRun(name, frameLens, { expected: 150 }),
            120000,
        );
});

it('distinguishes closure environment fields from the current C frame environment', () => {
    const fn = { name: 'walk', parameters: [{ name: 'n', type: 'int64_t' }], unit: '(Unit){0}' };
    const body = (effect: string): Statement[] => [
        effect,
        { kind: 'local', name: 'result', type: 'int64_t' },
        { kind: 'set', name: 'result', value: 'walk(NULL, n - 1)' },
        'return result;',
    ];
    expect(JSON.stringify(loopSelfTailCalls(fn, body('forget(other.environment);')))).toContain(
        'continue;',
    );
    expect(JSON.stringify(loopSelfTailCalls(fn, body('forget(environment);')))).not.toContain(
        'continue;',
    );
});

for (const backend of ['native', 'go'] as const)
    execution(backend)(
        `keeps checked unit recursion in a bounded stack on ${backend}`,
        async () => {
            const source = dual(`fn fill(i, mut ~v) {
    if i == Vector.size(~v) { () } else {v[i] := dup(i)\n fill(i + 1, ~v)}
}
fn countdown(n) {
    if n == 0 { () } else {
        if n % 10000000 == 0 { print("at") } else { () }
        countdown(n - 1)
    }
}
try {
    let mut values = Vector.array(100000, 0)
    fill(0, ~values)
    countdown(100000)
    Vector.size(~values)
} catch {_ -> -1}`);
            await expectRun(backend, source, { expected: 100000 });
        },
        60000,
    );

describe('dropping a long chain', () => {
    const chains = [
        {
            name: 'a list',
            layout: 'List_Int',
            // The one mention is the signature: nothing in the function calls it.
            mentions: 1,
            source: (n: number) => `fn build(n, mut acc) {
    if n == 0 { acc } else {
        let mut next = [dup(n), ...acc]
        build(n - 1, next)
    }
}
{
    let mut end = []
    let xs = build(${n}, end)
    match xs {
        [] -> 0
        [first, ..._] -> dup(first)
    }
}`,
        },
        {
            // The left side is dropped by a call, along with the string beside it.
            name: 'a tree down its right side',
            layout: 'Tree',
            mentions: 2,
            source: (n: number) => `type Tree = [Leaf(Int), Node(Tree, String, Tree)]
fn right(n, mut acc) {
    if n == 0 { acc } else {
        let mut next = Tree.Node(Tree.Leaf(dup(n)), "n=\${n}", acc)
        right(n - 1, next)
    }
}
{
    let mut end = Tree.Leaf(0)
    let tree = right(${n}, end)
    match tree {
        Tree.Leaf(_) -> 0
        Tree.Node(_, _, _) -> 1
    }
}`,
        },
        {
            // Two lists end in the same cells, which must outlive the first one dropped.
            name: 'a list whose end is shared',
            layout: 'List_Int',
            mentions: 1,
            source: (n: number) => `fn build(n, mut acc) {
    if n == 0 { acc } else {
        let mut next = [dup(n), ...acc]
        build(n - 1, next)
    }
}
{
    let mut end = []
    let xs = build(${n}, end)
    let first = {
        let longer = [7, 8, ...xs]
        match longer {
            [] -> 0
            [x, ..._] -> dup(x)
        }
    }
    match xs {
        [] -> 0
        [x, ..._] -> first + x
    }
}`,
        },
    ];
    const results = [1, 1, 8];
    chains.forEach((chain, i) => {
        it(`loops over ${chain.name} in C`, () => {
            const { code } = compileSource(checkedEntry(chain.source(5)), {
                target: detectTarget('native'),
            });
            const name = `drop_${chain.layout}`;
            const at = code.lastIndexOf(`Unit ${name}(${chain.layout} value) {`);
            const text = code.slice(at, code.indexOf('\n}', at));
            expect(text).toContain('continue;');
            expect(text.split(`${name}(`)).toHaveLength(chain.mentions + 1);
        });
        it(`agrees on ${chain.name} in the reference evaluator`, () => {
            const run = referenceRun(checkSource(checkedEntry(chain.source(5))));
            expect(successfulValue(run.result)).toEqual(results[i] as never);
        });
        for (const name of ['native', 'go'] as const)
            execution(name)(
                `drops ${chain.name} on ${name} in a bounded stack`,
                async () => {
                    for (const n of [5, 1_000_000])
                        await expectRun(name, chain.source(n), { expected: results[i] });
                },
                120000,
            );
    });
});
