import { executionEnabled } from './backend/backends.ts';
import { checkedEntry, caughtEntry, successfulValue } from './backend/checked-entry.ts';
import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCompiled, checkSource, compileSource } from './backend/checked-source.ts';
import { detectTarget } from '../src/backend/host.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';

const least = '-9223372036854775808';
const most = '9223372036854775807';

/** Each is run as written, where it can be folded, and through a function, where it cannot. */
const arithmetic: [op: string, a: string, b: string, expected: string][] = [
    ['+', most, '1', least],
    ['-', least, '1', most],
    ['*', most, '2', '-2'],
    ['*', '9007199254740993', '1', '9007199254740993'],
    ['/', '-7', '2', '-3'],
    ['/', '7', '-2', '-3'],
    ['%', '-7', '2', '-1'],
    ['%', '7', '-2', '1'],
    ['/', least, '-1', least],
    ['%', least, '-1', '0'],
];
const comparisons: [a: string, b: string, expected: string][] = [
    [least, most, 'true'],
    ['9007199254740993', '9007199254740992', 'false'],
];

const folded = `{(${[
    ...arithmetic.map(([op, a, b]) => `${a} ${op} ${b}`),
    ...comparisons.map(([a, b]) => `${a} < ${b}`),
].join(', ')})}`;
const called = `fn add(a, b) { a + b }
fn sub(a, b) { a - b }
fn mul(a, b) { a * b }
fn div(a, b) { a / b }
fn rem(a, b) { a % b }
fn less(a, b) { a < b }
{(${[
    ...arithmetic.map(
        ([op, a, b]) =>
            `${{ '+': 'add', '-': 'sub', '*': 'mul', '/': 'div', '%': 'rem' }[op]}(${a}, ${b})`,
    ),
    ...comparisons.map(([a, b]) => `less(${a}, ${b})`),
].join(', ')})}`;
const arithmeticOutput = `[${[...arithmetic.map((c) => c[3]), ...comparisons.map((c) => c[2])].join(',')}]`;

// Negation, both zeros, conversions with their halves, generics at both types, vectors,
// interpolation, literal patterns and equality.
const mixed = `// laminar: dual
fn flip(x) { -x }
fn twice(x) { x + x }
fn name(n) {
    match n {
        ${most} -> "most"
        3 -> "three"
        _ -> "other"
    }
}
{
    let mut v = [:10, 20, 30:]
    let n = Vector.size(~v)
    let third = dup(~v[2])
    let edges = "\${flip(${least})} \${flip(5)} \${twice(21)} \${twice(1.5)} \${Float.fromInt(7) / 2.0}"
    let rounding = "\${Float.round(2.5)} \${Float.round(-2.5)} \${Float.floor(-1.5)} \${Float.ceil(-1.5)} \${Float.trunc(-1.5)}"
    let zeros = "\${flip(0.0)} \${1.0 / flip(0.0)} \${name(3)} \${name(${most})} \${name(4)}"
    (edges, rounding, zeros, n, third, flip(2) == -2, twice(2.5) == 5.0)
}`;
const mixedOutput = `["${least} -5 42 3 3.5","3 -2 -2 -1 -1","0 -Infinity three most other",3,30,true,true]`;

const traps = [
    'fn div(a, b) { a / b }\n{div(1, 0)}',
    'fn rem(a, b) { a % b }\n{rem(1, 0)}',
    // The result is not used, which must not remove the trap.
    'fn div(a, b) { a / b }\n{let unused = div(1, 0)\n 2}',
    '{let unused = 1 % 0\n 2}',
    'fn f(x) { Float.trunc(x) }\n{f(1.0 / 0.0)}',
    'fn f(x) { Float.round(x) }\n{f(0.0 / 0.0)}',
    `fn f(x) { Float.floor(x) }\n{f(${most}.0)}`,
    'fn f(x) { let unused = Float.ceil(x)\n 1 }\n{f(1.0 / 0.0)}',
    '{let v = [:1:]\n dup(~v[-1])}',
    '{let v = Vector.array(-1, 0)\n Vector.size(~v)}',
];

const execute = (source: string, name: 'native' | 'go') => {
    const target = detectTarget(name);
    const compiled = compileSource(checkedEntry(source), { target });
    const directory = mkdtempSync(join(tmpdir(), 'laminar-int-'));
    try {
        const { command, args } = buildCompiled(compiled, target, {
            directory,
            sanitize: name === 'native',
        });
        return spawnSync(command, args, { encoding: 'utf8' });
    } finally {
        rmSync(directory, { recursive: true });
    }
};

const printed = (value: unknown): string =>
    Array.isArray(value)
        ? `[${value.map(printed).join(',')}]`
        : typeof value === 'string'
          ? JSON.stringify(value)
          : String(value);

const programs = { folded, called, mixed };
const outputs = { folded: arithmeticOutput, called: arithmeticOutput, mixed: mixedOutput };

describe('Int execution', () => {
    for (const [label, source] of Object.entries(programs)) {
        const expected = outputs[label as keyof typeof outputs];
        it(`runs ${label} arithmetic in the reference evaluator`, () => {
            expect(
                printed(successfulValue(executeTypedProgram(checkSource(checkedEntry(source))))),
            ).toBe(expected);
        });
        for (const name of ['native', 'go'] as const)
            (executionEnabled(name) ? it : it.skip)(
                `runs ${label} arithmetic on ${name}`,
                () => {
                    const run = execute(source, name);
                    expect(run.stderr).toBe('');
                    expect(run.stdout.trim()).toBe(
                        `{"kind":"variant","name":"CorpusReturned","items":[${expected}]}`,
                    );
                },
                60000,
            );
    }

    it('catches numeric domain failures in the reference evaluator', () => {
        for (const [i, source] of traps.entries())
            expect(
                executeTypedProgram(
                    checkSource(
                        caughtEntry(
                            source,
                            i < 4
                                ? 'DivisionByZero'
                                : i < 8
                                  ? 'IntConversion(_)'
                                  : i === 8
                                    ? 'IndexOutOfBounds(_)'
                                    : 'InvalidArrayLength(_)',
                        ),
                    ),
                ),
            ).toBe(true);
    });
    for (const name of ['native', 'go'] as const)
        (executionEnabled(name) ? it : it.skip)(
            `catches numeric domain failures on ${name}`,
            () => {
                for (const [i, source] of traps.entries()) {
                    const run = execute(
                        caughtEntry(
                            source,
                            i < 4
                                ? 'DivisionByZero'
                                : i < 8
                                  ? 'IntConversion(_)'
                                  : i === 8
                                    ? 'IndexOutOfBounds(_)'
                                    : 'InvalidArrayLength(_)',
                        ),
                        name,
                    );
                    expect(run.status).toBe(0);
                    expect(run.stdout.trim()).toBe(
                        '{"kind":"variant","name":"CorpusReturned","items":[true]}',
                    );
                }
            },
            180000,
        );
});

// Literals of every width and each escape, in constants, patterns, comparisons, conversions,
// interpolation, `charList` and printed results.
const characters = `fn name(c) {
    match c {
        'a' -> "a"
        '\\n' -> "newline"
        '\\'' -> "quote"
        '(' -> "open"
        'é' -> "e acute"
        '😀' -> "grin"
        _ -> "other"
    }
}
fn less(a, b) { a < b }
fn same(a, b) { a == b }
fn code(c) { Char.code(c) }
fn from(n) { Char.fromCode(n) }
fn spell(l) {
    match l {
        [] -> ""
        [c, ...rest] -> "\${c}.\${spell(rest)}"
    }
}
{
    let names = "\${name('a')},\${name('\\n')},\${name('\\'')},\${name('(')},\${name('é')},\${name('😀')},\${name(')')}"
    let compared = "\${less('a', 'b')} \${less('é', 'z')} \${less('\\uE000', '😀')} \${same('x', 'x')} \${'a' < 'b'}"
    let codes = "\${code('a')} \${code('é')} \${code('€')} \${code('😀')} \${Char.code('z') + 1}"
    let spelled = spell(String.charList("aé€😀 \\"\\\\"))
    (names, compared, codes, spelled, from(233), from(128512), '"', '\\\\', '\\t', 'u')
}`.replace("'\\uE000'", "'\uE000'");
const charactersOutput = JSON.stringify([
    'a,newline,quote,open,e acute,grin,other',
    'true false true true true',
    '97 233 8364 128512 123',
    'a.é.€.😀. .".\\.',
    'é',
    '😀',
    '"',
    '\\',
    '\t',
    'u',
]);

const badCodes = ['-1', '55296', '57343', '1114112'].map(
    (code) => `fn from(n) { Char.fromCode(n) }\n{from(${code})}`,
);

describe('Char execution', () => {
    it('runs in the reference evaluator', () => {
        expect(
            printed(successfulValue(executeTypedProgram(checkSource(checkedEntry(characters))))),
        ).toBe(charactersOutput);
        for (const source of badCodes)
            expect(
                executeTypedProgram(checkSource(caughtEntry(source, 'InvalidCharCode(_)'))),
            ).toBe(true);
    });
    for (const name of ['native', 'go'] as const) {
        (executionEnabled(name) ? it : it.skip)(
            `runs on ${name}`,
            () => {
                const run = execute(characters, name);
                expect(run.stderr).toBe('');
                expect(successfulValue(JSON.parse(run.stdout))).toEqual(
                    JSON.parse(charactersOutput),
                );
            },
            60000,
        );
        (executionEnabled(name) ? it : it.skip)(
            `catches invalid character codes on ${name}`,
            () => {
                for (const source of badCodes) {
                    const run = execute(caughtEntry(source, 'InvalidCharCode(_)'), name);
                    expect(run.status).toBe(0);
                    expect(successfulValue(JSON.parse(run.stdout))).toBe(true);
                }
            },
            120000,
        );
    }
});

describe('Char types', () => {
    const code = (source: string) => {
        try {
            checkSource(source);
        } catch (e) {
            return (e as { code: string }).code;
        }
        return 'ok';
    };
    it('is neither a String nor a number', () => {
        expect(code('{\'a\' == "a"}')).toBe('type-mismatch');
        expect(code("{'a' == 97}")).toBe('type-mismatch');
        expect(code("fn add(a, b) { a + b }\n{add('a', 'b')}")).toBe('not-numeric');
    });
    it('holds exactly one character', () => {
        for (const literal of ["''", "'ab'", "'a"]) expect(code(`{${literal}}`)).toBe('lex');
    });
    it("leaves `'` usable after the start of a name", () => {
        expect(code("{let x' = 1\n x'}")).toBe('ok');
    });
});
