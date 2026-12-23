import { checkedEntry, caughtEntry, successfulValue } from './backend/checked-entry.ts';
import { describe, expect, it } from 'bun:test';
import { checkSource } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { expectRun, executionEnabled } from './backend/backends.ts';
import { referenceRun } from './backend/reference-run.ts';

const execution = (name: 'native' | 'go') => (executionEnabled(name) ? it : it.skip);
const code = (source: string) => {
    try {
        checkSource(source);
    } catch (e) {
        return (e as { code: string }).code;
    }
    return 'ok';
};
const dual = (source: string) => `// laminar: dual\n${source}`;

/** A heap's exchange, as written and with its read held in a temporary of its own. */
const exchange = (second: string) =>
    dual(`fn exchange(i, j, mut ~buf) {
    let x = dup(~buf[i])
    ${second}
    buf[j] := dup(x)
    ()
}
{
    let mut v = [:10, 20, 30:]
    exchange(0, 2, ~v)
    exchange(1, 1, ~v)
    v
}`);
const direct = exchange('buf[i] := dup(~buf[j])');
const explicit = exchange('let y = dup(~buf[j])\n    buf[i] := dup(y)');

// Effects run in order: the destination's indexes left to right, once each, then the value.
const ordered = dual(`fn trace(label, mut value) {
    print(label)
    value
}
{
    let mut v = [:30, 20, 10:]
    v[trace("destination", 2)] := trace("value", dup(~v[trace("source", 0)]) + Vector.size(~v))
    let mut grid = Vector.array(2, Vector.array(2, 1))
    grid[1][0] := dup(~grid[0][1]) + 5
    grid[trace("outer", 0)][trace("inner", 1)] := trace("last", Vector.size(~grid[1])) * 10
    let mut rows = Vector.array(2, [:1, 2:])
    rows[1][0] := 9
    rows[0] := dup(~rows[1])
    let old = rows[1] := [:Vector.size(~rows[0]):]
    (v, grid, rows, old)
}`);
const orderedOutput = [
    [30, 20, 33],
    [
        [1, 20],
        [6, 1],
    ],
    [[9, 2], [2]],
    [9, 2],
];
const orderedText = 'destination\nsource\nvalue\nouter\ninner\nlast\n';

// A vector held in a field, whose index and value read the vector too.
const field = dual(`type Queue = {items: Vector(Int), head: Int}
{
    let mut q = {items: [:2, 0, 7:], head: 0}
    q.items[dup(~q.items[0])] := dup(~q.items[2]) + Vector.size(~q.items)
    q
}`);
const fieldOutput = [0, [2, 0, 10]];

// The pure language assigns the same way, here from an owned result of a read.
const pure = `{
    let v = [:1, 2, 3:]
    v[0] := dup(~v[2]) + Vector.size(~v)
    v
}`;

// An index runs before anything borrows the vector, so it may even replace it.
const replacing = dual(`fn replace(mut ~w) { w := [:5, 6, 7:]
    2 }
{
    let mut v = [:1:]
    v[replace(~v)] := dup(~v[0]) + 1
    v
}`);

const programs = [
    ['an exchange', direct, [30, 20, 10], ''],
    ['the explicit temporary', explicit, [30, 20, 10], ''],
    ['an index that replaces the vector', replacing, [5, 6, 6], ''],
    ['effects in order', ordered, orderedOutput, orderedText],
    ['a vector in a field', field, fieldOutput, ''],
    ['the pure language', pure, [6, 2, 3], ''],
] as const;

const trapping = (destination: number, source: number) =>
    dual(`fn copy(i, j, mut ~v) { v[i] := dup(~v[j]) }
{
    let mut v = [:1, 2:]
    copy(${destination}, ${source}, ~v)
    v
}`);
const traps = [trapping(0, 2), trapping(2, 0), trapping(-1, 0)];
/** The value runs before the destination is checked, as it does with a temporary. */
const late = dual(`fn trace(mut value) {
    print("value")
    value
}
{
    let mut v = [:1, 2:]
    v[5] := trace(dup(~v[0]))
    v
}`);

describe('indexed assignment execution', () => {
    for (const [label, source, expected, output] of programs) {
        it(`runs ${label} in the reference evaluator`, () => {
            const run = referenceRun(checkSource(checkedEntry(source)));
            expect(successfulValue(run.result)).toEqual(expected as never);
            expect(run.output).toBe(output);
        });
        for (const name of ['native', 'go'] as const)
            execution(name)(
                `runs ${label} on ${name}`,
                () => expectRun(name, source, { expected, output }),
                120000,
            );
    }
    it('reads the value before it checks the destination', () => {
        let output = '';
        expect(
            executeTypedProgram(checkSource(caughtEntry(late, 'IndexOutOfBounds(_)')), {
                stdout: (text) => (output += text),
            }),
        ).toBe(true);
        expect(output).toBe('value\n');
    });
    it('catches checked bounds failures in the reference evaluator', () => {
        for (const source of [...traps, late])
            expect(
                referenceRun(checkSource(caughtEntry(source, 'IndexOutOfBounds(_)'))).result,
            ).toBe(true);
    });
    for (const name of ['native', 'go'] as const)
        execution(name)(
            `catches checked bounds failures on ${name}`,
            async () => {
                for (const source of [...traps, late])
                    await expectRun(name, caughtEntry(source, 'IndexOutOfBounds(_)'), {
                        expected: true,
                        output: source === late ? 'value\n' : '',
                    });
            },
            180000,
        );
});

describe('indexed assignment checking', () => {
    const body = (statement: string, extra = '') =>
        code(
            dual(`${extra}
{
    let mut v = [:1, 2:]
    ${statement}
    v
}`),
        );
    it('keeps refusing a value that might replace, move or change the owner', () => {
        expect(body('v[0] := f(~v)', 'fn f(mut ~w) { w := [::]\n    1 }')).toBe('alias-conflict');
        expect(body('v[0] := first(~v)', 'fn first(mut ~w) { dup(~w[0]) }')).toBe('alias-conflict');
        expect(body('v[0] := { v := [:3:]\n        4 }')).toBe('alias-conflict');
        expect(body('v[0] := { v[1] := 5\n        4 }')).toBe('alias-conflict');
    });
    it('does not rewrite when `dup` or `size` means something else', () => {
        expect(
            body('v[0] := { let size = fn (mut ~w) { w := [::]\n        1 }\n        size(~v) }'),
        ).toBe('alias-conflict');
    });
    it('still refuses a plain value in `mut` storage', () => {
        expect(
            code(
                dual(`fn put(x, mut ~v) { v[0] := if dup(~v[1]) > 0 then x else x }
{
    let mut v = [:1, 2:]
    put(3, ~v)
}`),
            ),
        ).toBe('shared-into-mut');
    });
});
