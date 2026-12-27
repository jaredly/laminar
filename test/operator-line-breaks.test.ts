// Line breaks next to binary operators continue the expression. Precedence, associativity and
// statement separation are unchanged; blank lines and comments do not end a continuation.
import { expect, it } from 'bun:test';
import { parseSource } from '../src/parse.ts';
import { formatSource } from '../web/format-source.ts';
import { referenceRun } from './backend/reference-run.ts';
import type { ReferenceValue } from '../src/eval-typed.ts';
import { typedProgram } from './backend/typed-program.ts';

const evaluate = (source: string) => referenceRun(typedProgram(source), '').result;

const trailing: [string, ReferenceValue][] = [
    ['{1 +\n 2}', 3],
    ['{5 -\n 2}', 3],
    ['{6 *\n 7}', 42],
    ['{try {8 /\n 2} catch { DivisionByZero -> 0 }}', 4],
    ['{try {7 %\n 3} catch { DivisionByZero -> 0 }}', 1],
    ['{2 ==\n 2}', true],
    ['{2 !=\n 3}', true],
    ['{2 <\n 3}', true],
    ['{2 <=\n 2}', true],
    ['{3 >\n 2}', true],
    ['{3 >=\n 3}', true],
    ['{true &&\n false}', false],
    ['{true ||\n false}', true],
];

const leading: [string, ReferenceValue][] = [
    ['{1\n + 2}', 3],
    ['{6\n * 7}', 42],
    ['{try {8\n / 2} catch { DivisionByZero -> 0 }}', 4],
    ['{try {7\n % 3} catch { DivisionByZero -> 0 }}', 1],
    ['{2\n == 2}', true],
    ['{2\n != 3}', true],
    ['{2\n < 3}', true],
    ['{2\n <= 2}', true],
    ['{3\n > 2}', true],
    ['{3\n >= 3}', true],
    ['{true\n && false}', false],
    ['{true\n || false}', true],
];

it('continues after a trailing binary operator for every operator', () => {
    for (const [source, result] of trailing)
        expect({ source, result: evaluate(source) }).toEqual({ source, result });
});

it('continues before a leading binary operator for every operator except unary minus', () => {
    for (const [source, result] of leading)
        expect({ source, result: evaluate(source) }).toEqual({ source, result });
});

it('keeps operator precedence and left associativity across breaks', () => {
    expect(evaluate('{1 +\n 2 * 3}')).toBe(7);
    expect(evaluate('{1 *\n 2 + 3}')).toBe(5);
    expect(evaluate('{1 + 2\n * 3}')).toBe(7);
    expect(evaluate('{10 -\n 3 -\n 2}')).toBe(5);
    expect(evaluate('{true ||\n false && false}')).toBe(true);
    expect(evaluate('{false &&\n true || true}')).toBe(true);
});

it('accepts not after a trailing logical operator and blank lines/comments in a continuation', () => {
    expect(evaluate('{true &&\n not false}')).toBe(true);
    expect(evaluate('{false ||\n not false}')).toBe(true);
    expect(evaluate('{1 +\n\n 2}')).toBe(3);
    expect(evaluate('{false || // why\n true}')).toBe(true);
    expect(evaluate('{1\n // leading comment\n + 2}')).toBe(3);
    expect(evaluate('{1 +\n /* block */ 2}')).toBe(3);
});

it('keeps a line-leading - or not as its own statement', () => {
    expect(evaluate('{5\n-2}')).toBe(-2);
    expect(evaluate('{5 -\n2}')).toBe(3);
    expect(evaluate('{true\nnot false}')).toBe(true);
});

it('continues in function bodies, if conditions and match arms', () => {
    const source = `fn both(a: Bool, b: Bool): Bool { a &&
    b }
fn sign(x: Int): Int {
    match x {
        0 -> 0
        n -> if n >
            0 { 1 } else { -1 }
    }
}
fn either(a: Bool, b: Bool): Bool { if a
    || b { true } else { false } }
{either(both(true,
 true), false) && sign(2) == 1 && sign(-2) == -1 && sign(0) == 0}`;
    expect(parseSource(source).diagnostics).toEqual([]);
    expect(evaluate(source)).toBe(true);
});

it('reports a trailing operator with no operand clearly', () => {
    for (const [source, op] of [
        ['fn f() {\n    let a = true\n    let ok = a ||\n}\n', '||'],
        ['fn f() {\n    let a = 1\n    let ok = a +\n}\n', '+'],
    ]) {
        const messages = parseSource(source).diagnostics.map((diagnostic) => diagnostic.message);
        expect(messages).toContain(`an operand is missing after \`${op}\``);
    }
});

it('formatter keeps deliberate operator breaks', () => {
    const trailingSource = 'fn f(a, b) {\n    a ||\n        b\n}\n';
    const leadingSource = 'fn g(a, b) {\n    a\n        && b\n}\n';
    const formattedTrailing = formatSource(trailingSource);
    expect(formattedTrailing).toContain('a ||\n');
    expect(formattedTrailing).not.toContain('a || b');
    expect(formatSource(formattedTrailing)).toBe(formattedTrailing);
    expect(parseSource(formattedTrailing).diagnostics).toEqual([]);
    const formattedLeading = formatSource(leadingSource);
    expect(formattedLeading).toContain('\n    && b');
    expect(formatSource(formattedLeading)).toBe(formattedLeading);
    expect(parseSource(formattedLeading).diagnostics).toEqual([]);
});
