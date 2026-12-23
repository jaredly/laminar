import { executionEnabled } from '../backend/backends.ts';
import { expect, it } from 'bun:test';
import { compileSource } from '../backend/checked-source.ts';
import { goTarget } from '@/src/backend/target.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';
const emit = (source: string) => compileSource(source, { target: goTarget('test') }).code;
const execute = executionEnabled('go') ? it : it.skip;

it('gives capture-free bodies ordinary signatures and direct calls', () => {
    const code = emit('fn add(mut a, mut b) {a + b}\nadd(1, 2)');
    expect(code).toContain('func add(a int64, b int64) int64');
    expect(code).toContain('return add(int64(1), int64(2))');
    expect(code).toContain('func entry() int64');
    expect(code).not.toContain('func add_callable');
    expect(code).not.toContain('.environment');
});
it('uses a typed ABI thunk when a capture-free function becomes a value', () => {
    const code = emit('fn inc(mut n) {n + 1}\nfn apply(mut f, mut x) {f(x)}\napply(inc, 2)');
    expect(code).toContain('func inc(n int64) int64');
    expect(code).toContain('func inc_callable(_ any, arg0 int64) int64');
    expect(code).toContain('return inc(arg0)');
    expect(code).toMatch(/invoke\d+: inc_callable/);
});
it('preserves opaque environments on captured closure bodies', () => {
    const code = emit('fn maker(mut n) {let mut add = fn (mut x) {n + x}\n add}\nmaker(2)(3)');
    expect(code).toContain('func maker(n int64)');
    expect(code).toContain('func maker_add(environment any, x int64) int64');
    expect(code).not.toContain('func maker_add_callable');
    expect(code).toContain('.environment');
});
it('keeps wrapper names distinct from source functions', () => {
    const code = emit(
        'fn inc(mut n) {n + 1}\nfn inc_callable(mut n) {n + 2}\nfn apply(mut f, mut x) {f(x)}\n(apply(inc, 2), inc_callable(2))',
    );
    expect(code).toContain('func inc_callable(n int64) int64');
    expect(code).toContain('func inc_callable_2(_ any, arg0 int64) int64');
});

for (const [name, source, expected, output] of [
    ['ordinary call', 'fn add(mut a, mut b) {a + b}\nadd(1, 2)', 3, ''],
    ['zero arguments', 'fn value() 7\nvalue()', 7, ''],
    ['generic specialization', 'fn id(mut x) x\n(id(1), id(true))', [1, true], ''],
    [
        'recursive ordinary calls',
        'fn down(mut n) {match dup(~n) {0 -> 0; _ -> down(n - 1)}}\ndown(3)',
        0,
        '',
    ],
    [
        'first-class function',
        'fn inc(mut n) {n + 1}\nfn apply(mut f, mut x) {f(x)}\napply(inc, 2)',
        3,
        '',
    ],
    [
        'joined callable entries',
        'fn inc(mut n) {n + 1}\nfn twice(mut n) {n * 2}\nfn pick(mut flag) {match flag {true -> inc; false -> twice}}\n(pick(true)(3), pick(false)(3))',
        [4, 6],
        '',
    ],
    [
        'captured function',
        'fn maker(mut n) {let mut add = fn (mut x) {n + x}\n add}\nmaker(2)(3)',
        5,
        '',
    ],
    [
        'mixed captured and ordinary entries',
        'fn inc(mut n) {n + 1}\nfn pick(mut flag, mut n) {match flag {true -> inc; false -> fn (mut x) {n + x}}}\n(pick(true, 10)(3), pick(false, 10)(3))',
        [4, 13],
        '',
    ],
    [
        'lens ABI thunk',
        'fn change(mut ~x) {x := true}\nfn apply(mut f, mut ~x) {f(~x)}\n{let mut x = 1\n apply(change, ~x)\n x}',
        true,
        '',
    ],
    [
        'returned lens adapter',
        'fn pass(mut ~x) ~x\nfn choose(mut flag) {match flag {true -> pass; false -> fn (mut ~x) ~x}}\n{let mut x = 1\n let mut selected = choose(true)\n selected(~x) := 9\n x}',
        9,
        '',
    ],
    [
        'effect order',
        'fn first() {print("first")\n 1}\nfn second() {print("second")\n 2}\nfn add(mut a, mut b) {a + b}\nadd(first(), second())',
        3,
        'first\nsecond\n',
    ],
    [
        'wrapper name collision',
        'fn inc(mut n) {n + 1}\nfn inc_callable(mut n) {n + 2}\nfn apply(mut f, mut x) {f(x)}\n(apply(inc, 2), inc_callable(2))',
        [3, 4],
        '',
    ],
] as const)
    execute(
        `direct-call Go: ${name}`,
        async () => {
            expect(await buildAndRunGo(emit(checkedEntry(source)), { output })).toEqual([
                returned(expected),
            ]);
        },
        60000,
    );
