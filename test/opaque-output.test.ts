import { expect, it } from 'bun:test';
import { checkSource, CompileError } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { formatReports } from '../src/test-runner.ts';
import { runTests } from './backend/checked-source.ts';
import { compileLinear, compileSource } from './backend/checked-source.ts';
import { runJs } from '../src/backends/js/emit.ts';
import { wasm32Emscripten } from '../src/backend/target.ts';
import {
    moduleOptions,
    tokenModule,
    resourceModule,
    opaqueSentinel,
} from './backend/module-fixtures.ts';
const options = moduleOptions({ '/app/Token.lm': tokenModule });
const source = (body: string) => `import Token as T\n${body}`;
const run = (body: string) => executeTypedProgram(checkSource(source(body), options));
it('redacts same-file values, including inferred generic assertion messages', () => {
    const text = `${tokenModule}\nfn compare(a,b) { try { assertEqual(a,b)\n"ok" } catch { AssertionFailed(s) -> s } }\n(Token.make("${opaqueSentinel}"), compare(Token.make("${opaqueSentinel}"),Token.make("other")))`;
    const result = executeTypedProgram(checkSource(text));
    expect(result).toEqual([
        '<Token>',
        'assertEqual failed\n  actual:   <Token>\n  expected: <Token>',
    ]);
    expect(JSON.stringify(result)).not.toContain(opaqueSentinel);
});
it('redacts nested vectors, lists, records, tuples and structural error payloads', () => {
    const result = run(
        `{ let t = T.make("${opaqueSentinel}")\n([:!t,!t:], {value: [!t]}, (!t, 4), try { throw Wrapped(t) } catch { Wrapped(value) -> value }) }`,
    );
    expect(result).toEqual([['<Token>', '<Token>'], [['<Token>']], ['<Token>', 4], '<Token>']);
    expect(JSON.stringify(result)).not.toContain(opaqueSentinel);
});
it('keeps comparison and explicit public reveal on raw values', () => {
    expect(
        run(
            `(T.make("${opaqueSentinel}") == T.make("${opaqueSentinel}"),T.reveal(T.make("${opaqueSentinel}")))`,
        ),
    ).toEqual([true, opaqueSentinel]);
});
it('redacts before a caught assertion string is printed', () => {
    let stdout = '';
    const result = executeTypedProgram(
        checkSource(
            source(
                `try { assertEqual([T.make("${opaqueSentinel}")], [T.make("other")]) } catch { AssertionFailed(s) -> try { print(s) } catch { IoError(_) -> () } }`,
            ),
            options,
        ),
        { stdout: (text) => (stdout += text) },
    );
    expect(result).toBe(null);
    expect(stdout).toContain('<Token>');
    expect(stdout).not.toContain(opaqueSentinel);
});
it('redacts test failure messages and report output', () => {
    const reports = runTests(
        source(`test "hidden" { assertEqual(T.secret(), T.make("other")) }`),
        options,
    );
    expect(reports[0]!.failure?.message).toContain('<Token>');
    expect(reports[0]!.failure?.message).not.toContain(opaqueSentinel);
    expect(formatReports(reports, 'main.lm')).toContain('<Token>');
    expect(formatReports(reports, 'main.lm')).not.toContain(opaqueSentinel);
});
it('retains redaction after whole-value borrowing and private borrowed pattern restoration', () => {
    const body = `{ let t = T.make("${opaqueSentinel}")\n T.touch(~t)\n t }`;
    expect(run(body)).toBe('<Token>');
    expect(runJs(compileLinear(source(body), options))).toBe('<Token>');
});
it('disambiguates equal public names without filesystem identities', () => {
    const opts = moduleOptions({
        '/app/left/Token.lm': tokenModule,
        '/app/right/Token.lm': tokenModule,
    });
    const text = `import left/Token as A\nimport right/Token as B\n(A.make("${opaqueSentinel}"),B.make("${opaqueSentinel}"))`;
    const result = executeTypedProgram(checkSource(text, opts));
    expect(result).toEqual(['<Token#1>', '<Token#2>']);
    expect(JSON.stringify(result)).not.toContain('/app');
});
it('redacts nested public names', () => {
    const text = `type Ast := []\nimpl Ast { type opaque Token := String\nfn make() { Token.("${opaqueSentinel}") } }\nAst.make()`;
    expect(executeTypedProgram(checkSource(text))).toBe('<Ast.Token>');
});
const resourceOptions = {
    ...moduleOptions({ '/app/Resource.lm': resourceModule }),
    mode: 'dual' as const,
};
for (const [name, body, code] of [
    ['destructure', '{ let mut R.{payload} = R.make()\npayload }', 'opaque-representation'],
    ['move field', '{ let mut r = R.make()\nr.payload }', 'opaque-representation'],
    ['drop', '{ let mut r = R.make()\n0 }', 'linear-unconsumed'],
    ['copy', '{ let mut r = R.make()\ndup(~r) }', 'dup-linear'],
    [
        'abandon closure',
        '{ let mut r = R.make()\nlet mut f = fn () { R.close(r) }\n0 }',
        'linear-unconsumed',
    ],
    [
        'throw abandonment',
        '{ let mut r = R.make()\ntry { throw Bad(1) } catch { Bad(_) -> 0 } }',
        'linear-unconsumed',
    ],
] as const)
    it(`resource protocol refuses ${name}`, () => {
        try {
            checkSource(`import Resource as R\n${body}`, resourceOptions);
            throw Error('Accepted forbidden operation');
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            expect((error as CompileError).diagnostics.map((d) => d.code)).toContain(code);
        }
    });
it('consumes a captured resource by invoking the closure and closes before throwing', () => {
    for (const body of [
        '{ let mut r = R.make()\nlet mut f = fn () { R.close(r) }\nf() }',
        '{ let mut r = R.make()\ntry { let mut n = R.close(r)\nthrow Done(n) } catch { Done(n) -> n } }',
    ]) {
        const text = `import Resource as R\n${body}`;
        const program = checkSource(text, resourceOptions);
        verifyTypedProgram(program);
        expect(executeTypedProgram(program)).toBe(5);
        expect(
            compileSource(text, { ...resourceOptions, target: wasm32Emscripten('test') }).code
                .length,
        ).toBeGreaterThan(0);
    }
});
