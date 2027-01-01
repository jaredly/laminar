/**
 * One broken program per mistake, with everything the compiler says about it. After a change
 * to the messages, `UPDATE_DIAGNOSTICS=1 bun test test/diagnostics.test.ts` rewrites them,
 * to be reviewed in the diff.
 */
import { expect, it } from 'bun:test';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// The low-level wrapper binds the former ambient scheduler names from the test platform, so
// fixtures can still exercise task/channel diagnostics. Production `checkSource` rejects them.
import { CompileError, checkSource } from './backend/checked-source.ts';

const directory = join(import.meta.dir, 'diagnostics');

/** What `laminar check` prints for a source file. */
function report(source: string, file: string): string {
    try {
        checkSource(source, { source: { id: file, path: file } });
    } catch (error) {
        if (error instanceof CompileError) return error.render(file) + '\n';
        return `${file}: ${(error as Error).message}\n`;
    }
    return `${file}: ok\n`;
}

const programs = (readdirSync(directory, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.lm'))
    .map((f) => f.replaceAll('\\', '/'))
    .sort();

for (const file of programs) {
    it(file, () => {
        const found = report(readFileSync(join(directory, file), 'utf8'), file),
            expected = join(directory, file.replace(/\.lm$/, '.txt'));
        if (process.env.UPDATE_DIAGNOSTICS || !existsSync(expected)) writeFileSync(expected, found);
        expect(found).toBe(readFileSync(expected, 'utf8'));
        // Every mismatch says what was expected, and why.
        expect(found).not.toContain('Cannot unify');
        expect(found).not.toContain('type mismatch between');
    });
}

it('rejects a mistake deep in nested code quickly', () => {
    // Without the matcher's memory of failures, each level costs several times the last.
    let body = 'let b 2\n b';
    for (let depth = 0; depth < 8; depth++) body = `match x {\n A -> {\n ${body}\n }\n }`;
    const source = `fn f(x) {\n ${body}\n }\n`;
    const started = performance.now();
    expect(report(source, 'deep.lm')).toContain('parse error');
    expect(performance.now() - started).toBeLessThan(1000);
});

const errors = (source: string) => {
    try {
        checkSource(source);
    } catch (error) {
        if (error instanceof CompileError) return error;
        throw error;
    }
    throw Error('Expected a compile error');
};

it('reports each independent mistake once', () => {
    const three = errors('fn a() { zzz }\nfn b() { 1 + true }\nfn c() { "x" + 1 }\n');
    expect(three.diagnostics.map((d) => d.code)).toEqual([
        'unbound-name',
        'type-mismatch',
        'type-mismatch',
    ]);
    const callers = Array.from({ length: 10 }, (_, i) => `fn c${i}() { broken(${i}) }`);
    // One caller uses another, and a test uses one of those.
    const chain = 'fn d() { c0() }\ntest "d" { d() }';
    const one = errors(`fn broken(x) { x + missing }\n${callers.join('\n')}\n${chain}\n`);
    expect(one.diagnostics.map((d) => d.code)).toEqual(['unbound-name']);
});

it('keeps at most twenty errors, and says how many more there are', () => {
    const many = errors(Array.from({ length: 23 }, (_, i) => `fn f${i}() { nope }`).join('\n'));
    expect([many.diagnostics.length, many.omitted]).toEqual([20, 3]);
    expect(many.format('a.lm').split('\n')).toHaveLength(21);
    expect(many.format('a.lm')).toEndWith('...and 3 more errors');
    expect(many.render('a.lm')).toEndWith('\n\n...and 3 more errors');
});

it('forgets what a failed item did', () => {
    // The failed definition may be written again, and its type variables bind nothing.
    const again = errors('fn f(x) { x + nope }\nfn g() { "a" + 1 }\n');
    expect(again.diagnostics.map((d) => d.code)).toEqual(['unbound-name', 'type-mismatch']);
});
