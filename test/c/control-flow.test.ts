import { checkedEntry, successfulValue } from '../backend/checked-entry.ts';
/**
 * C control flow and dead values: matches take the simplest structure that keeps their
 * semantics, calls whose results nothing reads are plain statements, unread values
 * vanish, and direct calls of code with no captures pass NULL. Execution cases run
 * natively (under ASan/UBSan at -O0, and at -O2) against the reference interpreter.
 */
import { expect, it } from 'bun:test';
import { checkSource, compileSource } from '../backend/checked-source.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { cTestTarget } from '@/test/backend/test-target.ts';
import { expectRun, executionEnabled } from '../backend/backends.ts';

const compile = (source: string) => compileSource(source, { target: cTestTarget('test') }).code;
const execute = executionEnabled('native') ? it : it.skip;
const body = (code: string, name: string) => {
    const start = code.search(new RegExp(`^\\S+ ${name}\\(void \\*environment[^;]*\\{$`, 'm'));
    return code.slice(start, code.indexOf('\n}\n', start));
};

const catchAll = 'fn pick(mut x) {match x {1 -> 10; 2 -> 20; _ -> 30}}\npick(2)';
const leadingCatchAll = 'fn only(mut x) {match x {_ -> 7; 1 -> 8}}\nonly(1)';
const partial = 'fn pick(mut x) {match x {1 -> 10; 2 -> 20}}\npick(2)';
const bool = 'fn flip(mut b) {match b {true -> 1; false -> 0}}\nflip(true)';
const boolFirstFalse = 'fn flip(mut b) {match b {false -> 0; true -> 1}}\nflip(false)';
const complete = 'fn t(mut o) {match o {mut Some(x) -> x; None -> 0}}\nt(Some(1))';
// Every case is named, and a literal still leaves a way to miss.
const incomplete = 'fn t(mut o) {match o {Some(1) -> 1; None -> 0}}\nt(Some(1))';
const discarded = '{print("hi")\n 1}';
const unread = '{let mut (a, _) = (1, 2)\n a}';
const direct = 'fn inc(mut n) {n + 1}\ninc(1)';
const captured = 'fn maker(mut n) {let mut add = fn (mut x) {n + x}\n add}\nmaker(1)(2)';

it('makes a catch-all the else, with no trap after it', () => {
    const code = body(compile(catchAll), 'pick');
    expect(code).toMatch(/if \(x == 1\)[\s\S]*else if \(x == 2\)[\s\S]*else \{\s*v\d+ = 30;/);
    expect(code).not.toContain('abort();');
    expect(code).not.toContain('else if (1)');
});

it('emits a leading catch-all directly and rejects partial matches', () => {
    const code = body(compile(leadingCatchAll), 'only');
    expect(code).not.toMatch(/\bif\b|abort/);
    expect(() => compile(partial)).toThrow('These patterns do not cover every value');
});

it('tests a Bool once', () => {
    for (const source of [bool, boolFirstFalse]) {
        const code = body(compile(source), 'flip');
        expect(code).not.toMatch(/== 1|== 0|abort/);
        expect(code).toMatch(/if \(!?\(?b\)?\)/);
        expect(code).toContain('else {');
    }
});

it('switches over complete constructors and rejects incomplete matches', () => {
    const done = body(compile(complete), 't');
    expect(done).toMatch(/switch \(o\.tag\)/);
    expect(done).toMatch(/case \w+_Some:/);
    expect(done).toMatch(/case \w+_None:/);
    expect(done).not.toMatch(/abort|default:/);
    expect(() => compile(incomplete)).toThrow('These patterns do not cover every value');
});

it('runs a call whose result nothing reads as a statement', () => {
    const code = body(compile(checkedEntry(discarded)), 'entry');
    expect(code).toMatch(/Outcome\d+ raised\d+ = native\d+\(NULL,/);
    expect(code).toContain('.failed');
    expect(code).not.toMatch(/Unit v\d+ = host_print_Unit/);
    expect(code).not.toMatch(/\(void\)v\d+;/);
});

it('drops values nothing reads, without keeping a (void) for them', () => {
    const code = body(compile(unread), 'entry');
    expect(code).not.toMatch(/\(void\)v\d+;/);
    // The discarded component is never read into a local of its own.
    expect(code.match(/^\s+\S.*;$/gm)?.length).toBeLessThanOrEqual(3);
});

it('passes NULL when the callee has no captures, and its environment when it does', () => {
    expect(compile(direct)).toMatch(/\binc\(NULL, 1\)/);
    expect(compile(direct)).not.toMatch(/Callable_\w+\)\{0\}\)\.environment/);
    // A captured closure is called through its record's own environment.
    expect(compile(captured)).toMatch(/\w+\.invoke\d+\(\w+\.environment, 2\)/);
});

for (const [name, source] of [
    ['catch-all arm', catchAll],
    ['leading catch-all', leadingCatchAll],
    ['Bool match', bool],
    ['Bool match, false first', boolFirstFalse],
    ['complete constructor match', complete],
    ['discarded call result', discarded],
    ['unread tuple component', unread],
    ['direct call', direct],
    ['captured closure call', captured],
] as const)
    execute(
        `C control flow: ${name}`,
        () =>
            expectRun('native', source, {
                // What the reference prints is checked below, on the compiled program.
                expected: successfulValue(
                    executeTypedProgram(checkSource(checkedEntry(source)), { stdout: () => {} }),
                ),
                // The host's print appends a newline; the entry's result follows a separator.
                ...(source === discarded ? { output: 'hi\n' } : {}),
            }),
        60000,
    );
