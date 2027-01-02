import { executionEnabled } from '../backend/backends.ts';
import { expect, it } from 'bun:test';
import { checkedEntry, caughtEntry, returned } from '../backend/checked-entry.ts';
import { compileSource } from '../backend/checked-source.ts';
import { goTarget } from '@/src/backend/target.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';

const emit = (source: string) => compileSource(source, { target: goTarget('test') }).code;
const execute = executionEnabled('go') ? it : it.skip;

it('does not materialize unused pure values or their dependencies', () => {
    const code = emit('{let mut dead = (12345, 6.0 * 2.0)\n 7}');
    expect(code).not.toContain('12345');
    expect(code).not.toContain(' / ');
    expect(code).not.toMatch(/(?:\bvar v\d+\b|\bv\d+ :=)/);
    expect(code).not.toMatch(/^\s*_ = (?!v1$)/m);
});

it('does not demand a discarded match scrutinee or constructor payload', () => {
    const code = emit('match [12345, 67890] {_ -> 7}');
    expect(code).not.toContain('12345');
    expect(code).not.toContain('67890');
    expect(code).not.toContain(' = new(');
    expect(code).not.toMatch(/^\s*_ = (?!v1$)/m);
});

it('keeps unused calls as statements without result locals, including unit entries', () => {
    const code = emit(
        checkedEntry(
            'fn effect() {print("before")\n 8}\n{let mut unused = effect()\n print("after")}',
        ),
    );
    expect(code).toMatch(/if raised\d+_failed/);
    expect(code).not.toMatch(/\bunused(?:_\d+)? (?:=|:=) effect\(/);
    expect(code).not.toMatch(/\bvar result\d+\b/);
    expect(code).toContain('"before"');
    expect(code).toContain('"after"');
});

const forwarding =
    'fn inc(mut ~x) {x := dup(~x) + 1}\nfn twice(mut ~x) {inc(~x)\n inc(~x)}\n{let mut x = 1\n twice(~x)\n x}';
it('reborrows compatible incoming storage without private backing or copy-back cells', () => {
    const code = emit(forwarding);
    // Only the owned entry value needs call backing. Both calls inside twice
    // reborrow the incoming address, rather than staging another private copy.
    expect(code.match(/^type Backing_[A-Za-z_0-9]+ struct/gm)).toHaveLength(1);
    expect(code).not.toMatch(/^\s*_ = (?!v1$)/m);
});

for (const [name, source, expected, output] of [
    // Go rejects an import that only the discarded value named.
    ['discarded negative zero', '{let _ = "${-0.0}"\n 7}', 7, ''],
    ['discarded square root', '{let _ = Float.sqrt(2.0)\n 7}', 7, ''],
    ['discarded high product', '{let _ = U64.mulHigh(3, 4)\n 7}', 7, ''],
    ['discarded division', '{let mut dead = 1.0 / 0.0\n 7}', 7, ''],
    [
        'effect order',
        'fn effect() {print("before")\n 8}\n{let mut unused = effect()\n print("after")\n 7}',
        7,
        'before\nafter\n',
    ],
    ['unit entry', 'print("unit")', null, 'unit\n'],
    ['tuple of units', '((), ())', [null, null], ''],
    [
        'load before mutation',
        'fn change(mut ~x) {x := 2}\n{let mut x = 1\n let mut saved = dup(~x)\n change(~x)\n (saved, x)}',
        [1, 2],
        '',
    ],
    [
        'load before branch writes',
        'fn choose(mut b, mut ~x) {match b {true -> x := 2; false -> x := 3}}\n{let mut x = 1\n let mut old = choose(true, ~x)\n (old, x)}',
        [1, 2],
        '',
    ],
    ['forwarded writes', forwarding, 3, ''],
    [
        'type-changing backing',
        'fn change(mut ~x) {x := true}\n{let mut x = 1\n change(~x)\n x}',
        true,
        '',
    ],
    [
        'runtime floating arithmetic',
        '(1.0 / 0.0, 0.0 / 0.0, 0.0 / (0.0 - 1.0))',
        [{ number: 'Infinity' }, { number: 'NaN' }, { number: '-0' }],
        '',
    ],
    ['boxed constructor sequencing', '[1, 2, 3]', [1, 2, 3], ''],
] as const) {
    execute(
        `demand-driven Go: ${name}`,
        async () => {
            const code = emit(checkedEntry(source));
            expect(code).not.toMatch(/^\s*_ = (?!v1$)/m);
            expect(await buildAndRunGo(code, { output })).toEqual([returned(expected)]);
        },
        60000,
    );
}

execute(
    'preserves a checked error in a call whose result is discarded',
    async () => {
        const source = 'fn fail(mut x) {1 / x}\n{let mut unused = fail(0)\n 7}';
        expect(await buildAndRunGo(emit(caughtEntry(source, 'DivisionByZero')))).toEqual([true]);
    },
    60000,
);

execute(
    'drops a checked success component after its only pure consumer disappears',
    async () => {
        const source = caughtEntry(
            '{let mut v = Vector.array(-1, 0)\n Vector.size(~v)}',
            'InvalidArrayLength(_)',
        );
        const code = emit(source);
        expect(code).not.toMatch(/\braised\d+_value\b/);
        expect(code).toMatch(/_, raised\d+_error, raised\d+_failed :=/);
        expect(await buildAndRunGo(code)).toEqual([true]);
    },
    60000,
);
