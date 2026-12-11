// Stage 1 of docs/done/ts-shared-reads-plan.md: a shared read of a plain value is an alias.
// Only an owned read (an explicit `dup`, or `!`) emits `rt.copy`; the cons-list copy that used
// to recurse once per element is gone.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { lowerTs } from '../../src/backends/ts/lower.ts';
import { buildTs } from '../../src/backends/ts/build.ts';
import { gate } from './phase6-gate.ts';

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

// Stages 3–4: dependency reads alias, and aliasing is not observable. Each sample runs through
// the reference evaluator and compiled TypeScript (Bun and Node, debug and release).
describe('aliasing is not observable', () => {
    const samples = [
        {
            name: 'a plain nested value shared by two readers',
            source: '// laminar: dual\nfn sum(xs: List(Int)): Int {match xs {[] -> 0\n[x, ...rest] -> x + sum(rest)}}\nfn first(t: (List(Int), List(Int))): Int {match t {(a, b) -> sum(a) + sum(b)}}\n{let t = ([1, 2], [3, 4])\n(first(t), first(t), t)}',
        },
        {
            name: 'shared strings and vectors read twice',
            source: '// laminar: dual\n{let s = "abc"\nlet v = [:1, 2, 3:]\n(s, s, v, v, v[1] + v[2])}',
        },
        {
            name: 'dup of a plain vector then an update leaves the original',
            source: '// laminar: dual\n{let v = [:1, 2, 3:]\nlet mut w = dup(v)\nw[0] := 9\n(v, w)}',
        },
        {
            name: 'Vector.array gives each element its own copy',
            source: '// laminar: dual\n{let e = [:0:]\nlet mut v = Vector.array(2, dup(e))\nv[0][0] := 5\n(e, v)}',
        },
        {
            name: 'a closure capturing a plain value, read twice and called twice',
            source: '// laminar: dual\nfn apply(f, x) { f(x) }\n{let k = [1, 2]\nlet f = fn (x) { x + 1 }\nlet g = fn (x) { x + 2 }\n(apply(f, 1), apply(f, 2), apply(g, 1), k)}',
        },
        {
            name: 'a dependency read of a plain value is shared and dup copies it',
            source: '// laminar: dual\nfn read(): List(Int) {#v}\nfn edit(): Vector(Int) {let mut x = dup(#w)\nx[0] := 8\nx}\n{inject v = [1, 2, 3]\ninject w = [:7:]\n(read(), read(), edit(), #w)}',
        },
    ];
    it('matches the reference evaluator in debug and release', () => {
        gate(samples, 'sr', [true, false]);
    });
});

it('does not copy a plain dependency read, and still copies dup of one', () => {
    const shared = lowerTs(dual('fn f(): List(Int) {#v}\n{inject v = [1, 2]\nf()}')).code;
    expect(functionBody(shared, 'f')).toContain('rt.need<List<number>>("v", true)');
    const copied = lowerTs(dual('fn f(): List(Int) {dup(#v)}\n{inject v = [1, 2]\nf()}')).code;
    expect(functionBody(copied, 'f')).toContain('rt.copy');
});
