import { executionEnabled } from '../backend/backends.ts';
import { expect, it } from 'bun:test';
import { compileSource } from '../backend/checked-source.ts';
import { goTarget } from '@/src/backend/target.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';
import { GoLocals } from '@/src/backends/go/locals.ts';
import { printGoStatements, type Statement } from '@/src/backends/go/syntax.ts';
const emit = (source: string) => compileSource(source, { target: goTarget('test') }).code;
const execute = executionEnabled('go') ? it : it.skip;
const print = (l: GoLocals, body: Statement[]) => printGoStatements(l.place(body)).join('\n');

it('uses implicit zero initialization for fresh cells', () => {
    const l = new GoLocals();
    const x = l.reference('x');
    expect(
        print(l, [
            l.declaration(x, 'float64', '0.0', { zeroInitial: true }),
            l.template`use(${x})`,
        ]),
    ).toBe('var x float64\nuse(x)');
});
it('retains zero resets when a cell is shared across closure invocations', () => {
    const l = new GoLocals();
    const x = l.reference('x');
    const code = print(l, [
        {
            head: 'reset := func()',
            body: [l.declaration(x, 'float64', '0.0', { zeroInitial: true }), l.assign(x, '9.0')],
        },
        l.template`use(${x})`,
    ]);
    expect(code).toStartWith('var x float64\nreset := func() {\n\tx = 0.0');
    expect(code).toContain('x = 9.0');
});
it('does not treat signed negative zero as default initialization', () => {
    const code = emit('fn keep(mut ~x) {()}\n{let mut x = -0.0\n keep(~x)\n x}');
    expect(code).toContain('math.Copysign(0, -1)');
});
it('omits unchanged incoming lens restoration', () => {
    const code = emit(
        'fn observe(mut ~(a, b)) {dup(~a) + dup(~b)}\n{let mut p = (1, 2)\n (observe(~p), p)}',
    );
    expect(code).not.toMatch(/^\s*(\*[^\n]+) = \1$/m);
});
it('retains writes to changed owners', () => {
    const code = emit('fn change(mut ~x) {x := 9}\n{let mut x = 1\n change(~x)\n x}');
    expect(code).toMatch(/\.read = /);
});
it('uses freshly zeroed backing fields without separate zero writes', () => {
    const code = emit('fn change(mut ~x) {x := true}\n{let mut x = 0\n change(~x)\n x}');
    expect(code).not.toMatch(/\.write\d+ = false/);
    expect(code).not.toMatch(/\.read\d+ = 0\.0/);
});

for (const [name, source, expected, output] of [
    [
        'unchanged thin',
        'fn observe(mut ~(a, b)) {dup(~a) + dup(~b)}\n{let mut p = (1, 2)\n (observe(~p), p)}',
        [3, [1, 2]],
        '',
    ],
    [
        'unchanged scattered',
        'fn observe(mut ~(a, b)) {dup(~a) + dup(~b)}\n{let mut a = 1\n let mut b = 2\n (observe(~(a, b)), (a, b))}',
        [3, [1, 2]],
        '',
    ],
    ['changed owner', 'fn change(mut ~x) {x := 9}\n{let mut x = 1\n change(~x)\n x}', 9, ''],
    [
        'type changing replacement',
        'fn change(mut ~x) {x := true}\n{let mut x = 1\n change(~x)\n x}',
        true,
        '',
    ],
    [
        'untouched field after call',
        'fn change(mut ~x) {x := 9}\nfn observe(mut ~(a, b)) {change(~a)\n dup(~b)}\n{let mut p = (1, 2)\n (observe(~p), p)}',
        [2, [9, 2]],
        '',
    ],
    [
        'snapshot restored after change',
        'fn change(mut ~x) {let mut old = dup(~x)\n x := 9\n x := old}\n{let mut x = 1\n change(~x)\n x}',
        1,
        '',
    ],
    [
        'temporary cleanup',
        '{let mut x = 1\n let mut old = dup(~{{lens finalFocus <- x\nx := finalFocus\n{try {print("cleanup")} catch {IoError(_) -> ()}}}})\n (old, x)}',
        [1, 1],
        'cleanup\n',
    ],
    [
        'repeated type changing calls',
        'fn change(mut ~x) {x := true}\n{let mut x = 1\n change(~x)\n let mut y = 2\n change(~y)\n (x, y)}',
        [true, true],
        '',
    ],
] as const)
    execute(
        `redundant-write Go: ${name}`,
        async () => {
            expect(await buildAndRunGo(emit(checkedEntry(source)), { output })).toEqual([
                returned(expected),
            ]);
        },
        60000,
    );
