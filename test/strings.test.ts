import { expect, it } from 'bun:test';
import { typedProgram } from './backend/typed-program.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';
import { emitC } from '../src/backends/c/emit.ts';
import { emitGo } from '../src/backends/go/emit.ts';
import { cBytes } from '../src/backends/c/strings.ts';
import { goBytes } from '../src/backends/go/strings.ts';
import { readLines } from '../parser-generator/lexer.ts';
import { captureSyntax } from '../parser-generator/highlight.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { syntax } from '../src/frontend/laminar-syntax.ts';
import { referenceRun } from './backend/reference-run.ts';

const compile = (source: string, target = cTestTarget('test')) => {
    const p = typedProgram(source);
    return compileConcreteProgram(p, target, [{ unit: p.units.at(-1)!.id, arguments: [] }]);
};

it('gives String a primitive physical layout', () => {
    const concrete = compile('"a"');
    expect(concrete.layouts.map((l) => l.kind)).toContain('string');
    const c = emitC(concrete);
    expect(c).toMatch(/typedef laminar_string \*String;/);
    expect(c).toContain('string_new("a", 1)');
    expect(c).toContain('print_string(result0);');
    expect(c).toContain('string_drop(result0);');
    expect(emitGo(compile('"a"', goTarget('test')))).toContain('func entry() string');
});

it('emits the string runtime only for programs that reach a string layout', () => {
    const c = emitC(compile('(1, true)'));
    expect(c).not.toContain('#include <string.h>');
    expect(c).not.toContain('laminar_string');
    expect(emitGo(compile('(1, true)', goTarget('test')))).not.toMatch(/_display_u40_display/);
});

it('encodes literal bytes exactly', () => {
    // `?` is escaped so no trigraph forms; octal escapes never absorb a following digit.
    expect(cBytes('a"\\?\n\u00001é')).toEqual({
        literal: '"a\\042\\134\\077\\012\\0001\\303\\251"',
        length: 9,
    });
    expect(goBytes('a"\\\n\u0000é')).toBe('"a\\x22\\x5c\\x0a\\x00\\xc3\\xa9"');
    expect(() => cBytes('\ud800')).toThrow('unpaired surrogate');
});

it('builds interpolation in source order and consumes string parts', () => {
    const c = emitC(compile('{let s = "x"\n "a${1}b${true}c${s}"}'));
    const order = ['builder_bytes', 'builder_int', 'builder_bool', 'builder_string'].map((call) =>
        c.indexOf(`${call}(&`),
    );
    expect(order.every((n, i) => n > 0 && (!i || n > order[i - 1]!))).toBe(true);
    expect(emitGo(compile('{let s = "x"\n "a${1}b${true}c${s}"}', goTarget('test')))).toMatch(
        /"a" \+ strconv\.FormatInt\(int64\(1\), 10\) \+ "b" \+ strconv\.FormatBool\(true\) \+ "c" \+ s(?:_\d+)?/,
    );
});

it('compares string literal patterns by content and drops the matched string', () => {
    const c = emitC(compile('match "ab" {"a" -> 1; _ -> 2}'));
    expect(c).toMatch(/string_equals\(v\d+, "a", 1\)/);
    expect(c).toMatch(/string_drop\(v\d+\);/);
});

it('reads a reserved word inside a string as its letters', () => {
    expect(syntax.reserved).not.toContain('then');
    expect(syntax.reserved).toContain('else');
    for (const word of syntax.reserved) {
        const run = (source: string) => referenceRun(typedProgram(source), '').result;
        expect(run(`{"${word}"}`)).toBe(word);
        expect(run(`{if true { "${word}" } else { "" }}`)).toBe(word);
        // The head and the tail of an interpolation are string text too.
        expect(run(`{let x = "-"\n let y = "+"\n "${word}\${x}${word}\${y}${word}"}`)).toBe(
            `${word}-${word}+${word}`,
        );
        expect(run(`{match "${word}" {"${word}" -> 1; _ -> 2}}`)).toBe(1);

        const top = (source: string) => grammar.parse('TopItem', readLines(source).nodes[0]!);
        for (const source of [
            `test "${word}" {()}`,
            `rejects "${word}" {()}`,
            `rejects "type-mismatch" "${word}" {()}`,
        ])
            expect(top(source).type).toBe('success');
        expect(captureSyntax(syntax, readLines(`test "${word}" {()}`).nodes).complete).toBe(true);
    }
});
