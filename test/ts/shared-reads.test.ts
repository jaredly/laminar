// Stage 1 of docs/plans/ts-shared-reads-plan.md: a shared read of a plain value is an alias.
// Only an owned read (an explicit `dup`, or `!`) emits `rt.copy`; the cons-list copy that used
// to recurse once per element is gone.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { checkSource, compileTs } from '../../src/compiler.ts';
import { lowerTs } from '../../src/backends/ts/lower.ts';
import { buildTs } from '../../src/backends/ts/build.ts';

setDefaultTimeout(180_000);

const dual = (source: string) => checkSource(source, { mode: 'dual' });

const sumProgram = `
fn sum(xs: List(Int)): Int {
    match xs {
        [] -> 0
        [x, ...rest] -> x + sum(rest)
    }
}
sum([1, 2, 3])
`;

const dupProgram = `
fn go(): List(Int) {
    let xs = [1, 2, 3]
    dup(xs)
}
go()
`;

const functionBody = (code: string, name: string): string => {
    const start = code.indexOf(`function ${name}`);
    if (start < 0) throw Error(`Missing ${name} in emitted code`);
    const next = code.indexOf('\nfunction ', start + 1);
    return code.slice(start, next < 0 ? undefined : next);
};

describe('shared reads alias', () => {
    it('does not copy a plain list parameter when matching or passing it on', () => {
        const body = functionBody(lowerTs(dual(sumProgram)).code, 'sum');
        expect(body).not.toContain('rt.copy');
        expect(body).toContain('rt.scalarRead');
    });

    it('still copies an explicit dup', () => {
        const body = functionBody(lowerTs(dual(dupProgram)).code, 'go');
        expect(body).toContain('rt.copy');
    });

    it('runs a list well past the old copy-stack limit through compiled TypeScript', () => {
        const count = 20_000;
        const expected = (count * (count + 1)) / 2;
        const program = dual(`
fn build(i: Int, acc: List(Int)): List(Int) {
    if i <= 0 then { acc } else { build(i - 1, [i, ...acc]) }
}
fn total(xs: List(Int), acc: Int): Int {
    match xs {
        [] -> acc
        [x, ...rest] -> total(rest, acc + x)
    }
}
total(build(${count}, []), 0)
`);
        const build = buildTs([
            { name: 'shared_read_big', source: compileTs(program).code, stdin: '' },
        ]);
        try {
            expect(build.runs.length).toBeGreaterThan(0);
            for (const run of build.runs) {
                const outcome = run.result as {
                    result?: unknown;
                    trap?: string;
                    runtimeFailure?: string;
                };
                expect([run.runtime, outcome.runtimeFailure, outcome.trap]).toEqual([
                    run.runtime,
                    undefined,
                    undefined,
                ]);
                expect([run.runtime, outcome.result]).toEqual([run.runtime, expected]);
            }
        } finally {
            build.cleanup();
        }
    });
});
