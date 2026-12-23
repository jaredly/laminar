import { checkedEntry, caughtEntry, successfulValue } from './backend/checked-entry.ts';
import { describe, expect, it } from 'bun:test';
import { goTarget } from '../src/backend/target.ts';
import { checkSource, compileSource } from './backend/checked-source.ts';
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

// Elements that own buffers move without being copied, within a vector and within a view.
const swaps = dual(`fn reverse(i, j, mut ~v) {
    if i >= j then () else {
        Vector.swapElements(i, j, ~v)
        reverse(i + 1, j - 1, ~v)
    }
}
{
    let mut rows = [:[:1:], [:2, 2:], [:3, 3, 3:], [:4:]:]
    reverse(0, 3, ~rows)
    Vector.swapElements(1, 1, ~rows)
    Vector.swapElements(0, 1, ~Vector.slice(2, 4, ~rows))
    let mut numbers = [:10, 20, 30:]
    // A value read before a swap is the one that was there then.
    let before = dup(~numbers[0])
    Vector.swapElements(0, 2, ~numbers)
    let mut grid = Vector.array(2, [:5, 6:])
    Vector.swapElements(0, 1, ~grid[1])
    let kept = dup(~grid)
    Vector.swapElements(0, 1, ~grid)
    (rows, before, numbers, kept, grid)
}`);
const swapsOutput = [
    [[4], [3, 3, 3], [1], [2, 2]],
    10,
    [30, 20, 10],
    [
        [5, 6],
        [6, 5],
    ],
    [
        [6, 5],
        [5, 6],
    ],
];

// Assignment gives back the value it replaces, which is owned, so nothing needs copying to
// move an element out. `replace` is that as a function.
const replacing = dual(`fn replace(mut ~place, mut value) { place := value }
fn exchange(mut ~a, mut ~b) {
    let mut held = replace(~a, [::])
    a := replace(~b, held)
    ()
}
{
    let mut rows = [:[:1, 2:], [:3:]:]
    let mut first = replace(~rows[0], [::])
    first[0] := 9
    let last = replace(~rows[1], first)
    let direct = rows[0] := [:7:]
    let mut x = [:4:]
    let mut y = [:5, 6:]
    exchange(~x, ~y)
    let mut n = 1
    let was = replace(~n, 2)
    (rows, last, direct, x, y, n, was)
}`);
const replacingOutput = [[[7], [9, 2]], [3], [], [5, 6], [4], 2, 1];

// Linear elements, which cannot be copied at all, can still be moved both ways.
const linear = dual(`type linear Token := [Token(Int)]
fn replace(mut ~place, mut value) { place := value }
fn spend(mut token) {
    match token {
        Token.Token(n) -> n
    }
}
{
    let mut tokens = [:Token.Token(1), Token.Token(2):]
    Vector.swapElements(0, 1, ~tokens)
    let mut old = replace(~tokens[0], Token.Token(3))
    let spent = spend(old)
    let mut second = replace(~tokens[0], Token.Token(4))
    let mut third = replace(~tokens[1], Token.Token(5))
    (spent, spend(second), spend(third))
}`);

const programs = [
    ['swaps of owned elements', swaps, swapsOutput],
    ['replacement of owned values', replacing, replacingOutput],
] as const;

const outside = (i: number, j: number) =>
    dual(`fn swap(i, j, mut ~v) { Vector.swapElements(i, j, ~v) }
{
    let mut v = [:1, 2:]
    swap(${i}, ${j}, ~v)
    v
}`);
const traps = [outside(0, 2), outside(2, 0), outside(-1, 0), outside(0, -1), outside(2, 2)];

describe('container operation execution', () => {
    for (const [label, source, expected] of programs) {
        it(`runs ${label} in the reference evaluator`, () => {
            expect(successfulValue(referenceRun(checkSource(checkedEntry(source))).result)).toEqual(
                expected as never,
            );
        });
        for (const name of ['native', 'go'] as const)
            execution(name)(
                `runs ${label} on ${name}`,
                () => expectRun(name, source, { expected }),
                120000,
            );
    }
    it('catches checked bounds failures in the reference evaluator', () => {
        for (const source of traps)
            expect(
                referenceRun(checkSource(caughtEntry(source, 'IndexOutOfBounds(_)'))).result,
            ).toBe(true);
    });
    for (const name of ['native', 'go'] as const)
        execution(name)(
            `catches checked bounds failures on ${name}`,
            async () => {
                for (const source of traps)
                    await expectRun(name, caughtEntry(source, 'IndexOutOfBounds(_)'), {
                        expected: true,
                    });
            },
            180000,
        );
    it('moves owned elements without copying a buffer', () => {
        const emitted = compileSource(checkedEntry(replacing), { target: goTarget('test') }).code;
        expect(emitted).not.toContain('vector_dup');
    });
});

describe('container operation types', () => {
    it('borrows the vector it swaps in', () => {
        expect(
            code(
                dual(`{
    let mut v = [:[:1:], [:2:]:]
    let first = ~v[0]
    Vector.swapElements(0, 1, ~v)
    Vector.size(~first)
}`),
            ),
        ).toBe('use-while-borrowed');
        expect(code(dual('fn f(v) { Vector.swapElements(0, 1, ~v) }\n1'))).toBe('plain-lens');
    });
});
