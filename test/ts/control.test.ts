import { expect, test } from 'bun:test';
import { checkSource } from '../backend/checked-source.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { printExpression, type Expression } from '@/src/backends/ts/syntax.ts';
import { gate } from './phase6-gate.ts';

const code = (source: string) => lowerTs(checkSource(source)).code;
const tagged =
    'type Choice = [Left(Int), Right(Int)]\nfn choose(mut x) {match x {mut Left(n) -> n; mut Right(n) -> n}}\n(choose(Left(1)),choose(Right(2)))';
const strings =
    'fn choose(mut x) {match x {"a" -> 1; "b" -> 2; _ -> 3}}\n(choose("a"),choose("b"),choose("c"))';
const guarded =
    'type Choice = [Left(Int), Right(Int)]\nfn choose(mut x) {match x {Left(1) -> 10; mut Left(n) -> n; mut Right(n) -> n}}\n(choose(Left(1)),choose(Left(2)),choose(Right(3)))';

test('Boolean and exhaustive tag/string matches have source-shaped control flow', () => {
    const boolean = code('fn choose(mut x) {if x { 1 } else { 2 }}\n(choose(true),choose(false))');
    expect(boolean).toContain('if (x)');
    expect(boolean).toContain('else');
    expect(boolean).toContain('return 1;');
    expect(boolean).not.toContain('unmatched-case');
    expect(boolean).not.toContain('const result');
    for (const source of [tagged, strings]) {
        const emitted = code(source);
        expect(emitted).toContain('switch (matched');
        expect(emitted).not.toContain('unmatched-case');
        expect(emitted).not.toContain('const result=');
    }
    expect(code('match true {_ -> 1}')).not.toContain('switch');
    expect(code('match (1,2) {mut (a,b) -> (a,b)}')).not.toContain('switch');
    const ordered = code(guarded);
    expect(ordered).not.toContain('switch');
    expect(ordered).toContain('else if');
    expect(ordered).toContain('unmatched-case');
    // A non-tail branch assigns its destination without an expression IIFE.
    const assigned = code(
        'fn choose(mut x) {let mut a = if x { 1 } else { 2 }\n(a,3)}\nchoose(true)',
    );
    expect(assigned).toContain('if (matched)');
    expect(assigned).not.toContain('(()=>');
    expect(assigned.indexOf('function program')).toBeLessThan(
        assigned.indexOf('function disposalCount'),
    );
});

test('structured matches preserve guarded order, branch effects and deferred lens completion', () => {
    gate(
        [
            { name: 'tags', source: tagged },
            { name: 'strings', source: strings },
            { name: 'ordered payload guards', source: guarded },
            {
                name: 'branch effect',
                source: 'fn tick(mut x) {try {print(x)} catch {IoError(_) -> ()}\n()}\nfn choose(mut x) {if x { tick("yes") } else { tick("no") }}\n(choose(false),choose(true))',
            },
            {
                name: 'non-tail branch tuple',
                source: 'fn choose(mut x) {let mut a = if x { (1,2) } else { (3,4) }\n(a,5)}\n(choose(true),choose(false))',
            },
            {
                name: 'deferred focus lens',
                source: 'type Box(a) = [Box(a)]\nfn first(mut ~x) ~{match ~x {Box((a,b)) -> a}}\n{let mut x = Box((1,2))\nfirst(~x) := 9\nx}',
            },
        ],
        'readability_stage5',
        [false, true],
    );
}, 180_000);

test('block expressions flatten without changing shadowing, mutation or closure capture', () => {
    gate(
        [
            {
                name: 'shadowed bindings and mutation',
                source: 'fn f(x) {let a = 1\nlet mut m = 10\nlet r = {let a = 100\nlet mut m = 20\nm = m + x\na + m}\nlet s = {let m = 5\nm + a}\nlet t = {let b = a + 1\nlet a = 50\n(b, a)}\nm = m + 2\n(a, m, r, s, t)}\nf(3)',
            },
            {
                name: 'sequential call-argument blocks',
                source: 'fn id(v) {v}\nfn f(x) {let a = id({let y = x + 1\ny * 2})\nlet b = id({let y = x + 3\ny * 4})\n(a, b)}\nf(2)',
            },
            {
                name: 'closures capture shadowed bindings',
                source: 'fn f() {let a = 1\nlet inner = {let a = 2\nfn () {a + 10}}\nlet outer = fn () {a}\n(inner(), outer())}\nf()',
            },
            {
                name: 'try and case inside a call argument',
                source: 'fn id(v) {v}\nfn f(i) {id({let v = [:10, 20:]\nlet a = try {v[i]} catch {IndexOutOfBounds(_) -> -1}\nif a < 0 {a} else {a + 1}})}\n(f(0), f(5))',
            },
        ],
        'block_expression_scoping',
        [false, true],
    );
}, 180_000);

test('expression parentheses preserve member, call and binary binding', () => {
    const name = (name: string): Expression => ({ kind: 'name', name });
    const binary = (
        operator: '+' | '-' | '*',
        left: Expression,
        right: Expression,
    ): Expression => ({ kind: 'binary', operator, left, right });
    expect(printExpression(binary('*', binary('+', name('a'), name('b')), name('c')))).toBe(
        '(a + b) * c',
    );
    expect(printExpression(binary('-', name('a'), binary('-', name('b'), name('c'))))).toBe(
        'a - (b - c)',
    );
    expect(printExpression(binary('+', name('a'), binary('*', name('b'), name('c'))))).toBe(
        'a + b * c',
    );
    const arrow: Expression = { kind: 'arrow', parameters: [{ name: 'x' }], body: name('x') };
    expect(
        printExpression({ kind: 'call', callee: arrow, args: [{ kind: 'literal', value: 7 }] }),
    ).toBe('((x) => x)(7)');
    const member: Expression = {
        kind: 'member',
        object: binary('+', name('a'), name('b')),
        key: 'length',
    };
    expect(printExpression(member)).toBe('(a + b)["length"]');
    expect(
        printExpression({
            kind: 'member',
            object: { kind: 'literal', value: -1 },
            key: 'toString',
        }),
    ).toBe('(-1)["toString"]');
    // Stage 2 spells a supported native directly, so the binary is not behind an arrow.
    const native = code('fn add(mut x: Float, mut y: Float) {x + y}\nadd(1.5,2.5)');
    expect(native).toContain('x + y');
    expect(native).not.toContain('=>');
    // A native that is used as a value, not only called, keeps its first-class wrapper.
    const wrapped = code('fn apply(mut f: (mut Int) => Float) {f(3)}\napply(Float.fromInt)');
    expect(wrapped).toContain('=> Number(a0)');
    expect(
        new Function(
            `return ${printExpression({ kind: 'call', callee: arrow, args: [{ kind: 'literal', value: 7 }] })}`,
        )(),
    ).toBe(7);
});
