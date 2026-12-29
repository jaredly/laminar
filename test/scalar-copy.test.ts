import { expect, it } from 'bun:test';
import { checkedEntry } from './backend/checked-entry.ts';
import { CompileError, checkSource } from './backend/checked-source.ts';

// Reading a scalar copies it: docs/done/scalar-copy-plan.md. What runs is in
// `backend/scalar-copy-samples.ts`; this is what is still refused.

const errorCode = (source: string): string => {
    try {
        checkSource(checkedEntry(source));
    } catch (error) {
        if (error instanceof CompileError) return error.code;
        throw error;
    }
    return 'ok';
};

/** `body` as the lines of one definition. */
const lines = (...body: string[]) => body.join('\n');

it('moves a generic value, however often it is read', () => {
    expect(errorCode('fn f(mut x) {(x, x)}\nf(1)')).toBe('use-after-move');
});

it('moves what turns out to be a vector, a `String` or linear after it was read', () => {
    const twice = (rest: string) =>
        lines('fn f(mut x) {', 'let mut a = x', 'let mut b = x', rest, '}');
    expect(errorCode(`${twice('(Vector.size(~a), b)')}\nf([:1:])`)).toBe('use-after-move');
    expect(errorCode(`fn s(x: String) {x}\n${twice('(s(a), b)')}\nf("a")`)).toBe('use-after-move');
    const token = lines('type linear Token = Int', 'fn done(mut t) {match t {mut Token.(n) -> n}}');
    expect(errorCode(`${token}\n${twice('(done(a), done(b))')}\nf(Token.(1))`)).toBe(
        'use-after-move',
    );
});

it('refuses a branch that retypes a place another branch only read', () => {
    const match = lines(
        'fn f(c: Bool) {',
        'let mut x = 1',
        'match c {',
        'true -> {',
        'let a = x',
        '()',
        '}',
        'false -> {x := "s"',
        '()',
        '}',
        '}',
        'x',
        '}',
        'f(true)',
    );
    expect(errorCode(match)).toBe('branch-state');
    const lens = lines(
        'fn f(c: Bool) {',
        'let mut p = (1, true)',
        'match ~p {',
        'mut (x, true) -> {',
        'let a = x',
        '()',
        '}',
        'mut (x, false) -> {x := "s"',
        '()',
        '}',
        '}',
        'p',
        '}',
        'f(true)',
    );
    expect(errorCode(lens)).toBe('branch-state');
    const caught = lines(
        'fn g(n: Int) {if n == 0 {throw Zero(n)}}',
        'fn f(mut y) {',
        'let mut x = 1',
        'try {',
        'let a = x',
        'g(y)',
        '} catch {_ -> {x := "s"',
        '()',
        '}}',
        'x',
        '}',
        'f(1)',
    );
    expect(errorCode(caught)).toBe('branch-state');
});

it('keeps a captured binding from being written', () => {
    expect(errorCode('fn f() {let mut x = 1\nlet g = fn () {x = 2}\ng()\nx}\nf()')).toBe(
        'borrowed-capture',
    );
});

it('refuses `dup` of a `mut` binding only when the value is not a scalar', () => {
    expect(errorCode('{let mut m = (1, 2)\n let mut c = dup(m)\n c}')).toBe('dup-of-owned');
    expect(errorCode('fn f(mut x) {dup(x)}\nf(1)')).toBe('dup-of-owned');
    expect(errorCode('{let mut m = 1\n (dup(m), m)}')).toBe('ok');
});

it('lets a shared scalar into `mut` storage, alone or inside a value', () => {
    expect(errorCode('fn f(c: Int) {let mut p = c\np = p + 1\np}\nf(1)')).toBe('ok');
    expect(errorCode('fn f(c: Int) {let mut p = (1, c)\np}\nf(1)')).toBe('ok');
    expect(errorCode('fn own(mut x) {x}\nfn f(c: Int) {own((1, c))}\nf(1)')).toBe('ok');
    expect(errorCode('fn f(c: String) {let mut p = (1, c)\np}\nf("a")')).toBe('shared-into-mut');
});

it('refuses the old value of a generic place, until the type is written', () => {
    const swapped = (param: string) =>
        lines(`fn swapped(mut ${param}) {`, 'let before = n', 'n := 5', '}', 'swapped(1)');
    expect(errorCode(swapped('n'))).toBe('generic-old-value');
    expect(errorCode(swapped('n: Int'))).toBe('ok');
});

it('says to write `=` where the old number comes out in place of `()`', () => {
    let help = '';
    try {
        checkSource(checkedEntry('fn inc(mut n: Int) {if true {n := n + 1}}'));
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        help = error.diagnostics[0]!.help.join(' ');
    }
    expect(help).toContain('write `=`');
});
