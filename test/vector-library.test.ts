/**
 * Phase 6 of docs/done/growable-vectors.md: the `Vector` members written in the bundled
 * `laminar:vector` library, on every backend.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
    checkSource,
    compileLinear,
    compileProgram,
    compileWasmSource,
    CompileError,
} from './backend/checked-source.ts';
import { canonical, executionEnabled } from './backend/backends.ts';
import { checkedEntry, returned, successfulValue } from './backend/checked-entry.ts';
import { resourceMetrics } from './backend/resource-metrics.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { runWasm } from '../src/backends/wasm/run.ts';
import { compileTs } from '../src/compiler.ts';
import { runJs } from '../src/backends/js/emit.ts';
import { buildTs } from '../src/backends/ts/build.ts';
import { buildAndRun } from '../src/backends/c/build.ts';
import { buildAndRunGo } from '../src/backends/go/build.ts';
import { detectTarget } from '../src/backend/host.ts';
import { goTarget } from '../src/backend/target.ts';

setDefaultTimeout(300_000);

const helpers = `fn orNeg(o) { match o { Option.None -> 0 - 1
 Option.Some(x) -> x } }
fn insertAt(mut ~v: mut ~Vector(Int), i: Int) {
    try {
        v.insert(i, 9)
        0
    } catch { IndexOutOfBounds({index, length}) -> index * 100 + length }
}
fn removeAt(mut ~v: mut ~Vector(Int), i: Int) {
    try { v.remove(i) } catch { IndexOutOfBounds({index, length}) -> index * 100 + length }
}
`;

const cases = [
    [
        'pop',
        `{let mut v = [:1, 2:]
 let a = orNeg(v.pop())
 let b = orNeg(v.pop())
 let c = orNeg(v.pop())
 (a, b, c, v)}`,
        [2, 1, -1, []],
    ],
    [
        'unshift',
        `{let mut v = [:1, 2:]
 v.unshift(0)
 let mut e = [::]
 e.unshift(9)
 (v, e)}`,
        [[0, 1, 2], [9]],
    ],
    [
        'shift',
        `{let mut v = [:1, 2, 3:]
 let a = orNeg(v.shift())
 let mut one = [:7:]
 let b = orNeg(one.shift())
 let c = orNeg(one.shift())
 (a, v, b, c, one)}`,
        [1, [2, 3], 7, -1, []],
    ],
    [
        'insert',
        `{let mut v = [:1, 2:]
 let a = insertAt(~v, 0)
 let b = insertAt(~v, 2)
 let c = insertAt(~v, 4)
 let d = insertAt(~v, 6)
 let e = insertAt(~v, 0 - 1)
 let mut empty = [::]
 let f = insertAt(~empty, 0)
 (a, b, c, d, e, v, f, empty)}`,
        [0, 0, 0, 605, -95, [9, 1, 9, 2, 9], 0, [9]],
    ],
    [
        'remove',
        `{let mut v = [:1, 2, 3, 4, 5:]
 let a = removeAt(~v, 0)
 let b = removeAt(~v, 1)
 let c = removeAt(~v, 2)
 let d = removeAt(~v, 2)
 let e = removeAt(~v, 0 - 1)
 let mut empty = [::]
 let f = removeAt(~empty, 0)
 (a, b, c, d, e, v, f)}`,
        [1, 3, 5, 202, -98, [2, 4], 0],
    ],
    [
        'append',
        `{let mut v = [:1, 2:]
 v.append([:3, 4:])
 v.append([::])
 let mut e = [::]
 e.append([:5, 6:])
 (v, e)}`,
        [
            [1, 2, 3, 4],
            [5, 6],
        ],
    ],
    [
        'truncate',
        `{let mut v = [:1, 2, 3:]
 v.truncate(5)
 let a = v.size()
 v.truncate(3)
 let b = v.size()
 v.truncate(1)
 let mut w = [:1, 2:]
 w.truncate(0 - 4)
 let mut e = [::]
 e.truncate(0)
 (a, b, v, w, e)}`,
        [3, 3, [1], [], []],
    ],
    [
        'clear',
        `{let mut v = [:1, 2, 3:]
 v.clear()
 let a = v.size()
 v.clear()
 v.push(4)
 (a, v)}`,
        [0, [4]],
    ],
    [
        'strings',
        `{let mut v = [:"b", "c":]
 v.unshift("a")
 v.append([:"e":])
 try { v.insert(3, "d") } catch { _ -> () }
 let first = match v.shift() { Option.None -> "none"
 Option.Some(s) -> s }
 let second = try { v.remove(0) } catch { _ -> "none" }
 v.truncate(2)
 (first, second, v)}`,
        ['a', 'b', ['c', 'd']],
    ],
    [
        'a vector inside a vector',
        `{let mut grid = [:[:1, 2:]:]
 let a = orNeg(grid[0].pop())
 grid[0].unshift(0)
 (a, grid)}`,
        [2, [[0, 1]]],
    ],
    [
        'members used as values',
        `{let mut pop = Vector.pop
 let mut unshift = Vector.unshift
 let mut remove = Vector.remove
 let mut append = Vector.append
 let mut v = [:1, 2:]
 unshift(~v, 0)
 let a = orNeg(pop(~v))
 let b = try { remove(~v, 0) } catch { _ -> 0 - 1 }
 append(~v, [:8:])
 (a, b, v)}`,
        [2, 0, [1, 8]],
    ],
] as const;

const errorCode = (source: string): string => {
    try {
        checkSource(source);
    } catch (error) {
        if (error instanceof CompileError) return error.code;
        throw error;
    }
    return 'ok';
};

const program = (source: string) => checkedEntry(helpers + source);

describe('laminar:vector members', () => {
    for (const [name, source, expected] of cases) {
        it(`${name} in the reference evaluator`, () => {
            const run = executeTypedProgram(checkSource(program(source)));
            expect(canonical(successfulValue(run))).toEqual(expected);
        });
        it(`${name} through linear IR and the js runtime`, () => {
            expect(canonical(successfulValue(runJs(compileLinear(program(source)))))).toEqual(
                expected,
            );
        });
        it(`${name} in direct Wasm`, () => {
            const run = runWasm(compileWasmSource(program(source)).bytes);
            expect(canonical(successfulValue(run.results[0]))).toEqual(expected);
        });
    }

    it('matches in compiled TypeScript', () => {
        const entries = cases.flatMap(([name, source, expected]) => {
            const typed = checkSource(program(source));
            return (['default', 'exact'] as const).map((ints) => ({
                name: `library_${name.replaceAll(/[^a-z0-9]+/gi, '_')}_${ints}`,
                source: compileTs(typed, { ints, debug: true }).code,
                expected,
            }));
        });
        const build = buildTs(entries, ['bun']);
        try {
            for (const run of build.runs) {
                const entry = entries.find((candidate) => candidate.name === run.name)!;
                const outcome = run.result as { result?: unknown };
                expect([run.name, canonical(outcome.result)]).toEqual([
                    run.name,
                    canonical(returned(entry.expected)),
                ]);
            }
        } finally {
            build.cleanup();
        }
    });

    for (const backend of ['native', 'go'] as const) {
        for (const [name, source, expected] of cases) {
            (executionEnabled(backend) ? it : it.skip)(`${name} on ${backend}`, async () => {
                const text = program(source);
                const target =
                    backend === 'native'
                        ? detectTarget('native')
                        : goTarget(
                              spawnSync('go', ['version'], { encoding: 'utf8' }).stdout.trim(),
                          );
                const { code } = compileProgram(checkSource(text), text, { target });
                const wanted = [returned(expected)];
                if (backend === 'go') await buildAndRunGo(code, { target, expected: wanted });
                else
                    await buildAndRun(code, {
                        compiler: 'clang',
                        sanitize: true,
                        target,
                        expected: wanted,
                    });
            });
        }
    }

    (executionEnabled('native') ? it : it.skip)('leaks nothing on C', async () => {
        const source = `fn tag(n) {"n=\${n}"}
{let mut v = [:tag(1), tag(2), tag(3):]
 v.unshift(tag(0))
 v.append([:tag(4):])
 try { v.insert(2, tag(5)) } catch { _ -> () }
 let _ = v.pop()
 let _ = v.shift()
 try { let _ = v.remove(0)
 () } catch { _ -> () }
 v.truncate(1)
 v.clear()}`;
        const { metrics } = await resourceMetrics(source);
        expect(metrics.allocations).toBeGreaterThan(0);
        expect(metrics.frees).toBe(metrics.allocations);
    });
});

const ticket = `type linear Ticket = {name: String}
fn unwrap(mut t: Ticket): String { let mut Ticket.{name} = t
 name }
`;

const linearProgram = () =>
    checkedEntry(`${ticket}{let mut v = [::]
 v.unshift(Ticket.{name: "a"})
 v.append([:Ticket.{name: "b"}, Ticket.{name: "c"}:])
 let first = try { unwrap(v.remove(1)) } catch { _ -> "none" }
 let mut names = [::]
 for mut t in v { names.push(unwrap(t)) }
 (first, names)}`);
const linearExpected = ['b', ['a', 'c']];

describe('laminar:vector checking', () => {
    it('infers no errors for pop and shift', () => {
        expect(
            errorCode(
                'f :: (mut ~Vector(Int)) ={[], ![]}> ()\nfn f(mut ~v) { let _ = v.pop()\n let _ = v.shift()\n () }\n1',
            ),
        ).toBe('ok');
    });

    for (const [name, body] of [
        [
            'pop',
            'match v.pop() { mut Option.None -> ()\n mut Option.Some(t) -> { unwrap(t)\n () } }',
        ],
        [
            'shift',
            'match v.shift() { mut Option.None -> ()\n mut Option.Some(t) -> { unwrap(t)\n () } }',
        ],
        ['unshift', 'v.unshift(Ticket.{name: "a"})'],
        ['append', 'v.append([:Ticket.{name: "b"}:])'],
        ['remove', 'try { unwrap(v.remove(0))\n () } catch { _ -> () }'],
    ] as const) {
        it(`lets ${name} move linear elements`, () => {
            expect(errorCode(`${ticket}fn f(mut ~v: mut ~Vector(Ticket)) { ${body} }\n1`)).toBe(
                'ok',
            );
        });
    }

    for (const [name, call, code] of [
        ['truncate', 'v.truncate(0)', 'linear-unconsumed'],
        ['clear', 'v.clear()', 'linear-unconsumed'],
        ['insert', 'v.insert(0, Ticket.{name: "a"})', 'linear-live-at-throw'],
    ] as const) {
        it(`rejects ${name} on linear elements, naming it`, () => {
            const source = `${ticket}fn f(mut ~v: mut ~Vector(Ticket)) { ${call} }\n1`;
            expect(errorCode(source)).toBe(code);
            expect(() => checkSource(source)).toThrow(`Vector.${name}`);
        });
    }

    it('moves linear elements through the library at run time', () => {
        const source = linearProgram();
        const expected = linearExpected;
        const run = executeTypedProgram(checkSource(source));
        expect(canonical(successfulValue(run))).toEqual(expected);
        expect(canonical(successfulValue(runJs(compileLinear(source))))).toEqual(expected);
        const bytes = compileWasmSource(source).bytes;
        expect(canonical(successfulValue(runWasm(bytes).results[0]))).toEqual(expected);
    });

    for (const backend of ['native', 'go'] as const) {
        (executionEnabled(backend) ? it : it.skip)(
            `moves linear elements through the library on ${backend}`,
            async () => {
                const source = linearProgram();
                const target =
                    backend === 'native'
                        ? detectTarget('native')
                        : goTarget(
                              spawnSync('go', ['version'], { encoding: 'utf8' }).stdout.trim(),
                          );
                const { code } = compileProgram(checkSource(source), source, { target });
                const wanted = [returned(linearExpected)];
                if (backend === 'go') await buildAndRunGo(code, { target, expected: wanted });
                else
                    await buildAndRun(code, {
                        compiler: 'clang',
                        sanitize: true,
                        target,
                        expected: wanted,
                    });
            },
        );
    }

    it('moves linear elements through the library in compiled TypeScript', () => {
        const sample = {
            name: 'library_linear',
            source: compileTs(checkSource(linearProgram()), { debug: true }).code,
            expected: linearExpected,
        };
        const build = buildTs([sample], ['bun']);
        try {
            for (const run of build.runs)
                expect(canonical((run.result as { result?: unknown }).result)).toEqual(
                    canonical(returned(linearExpected)),
                );
        } finally {
            build.cleanup();
        }
    });

    it('leaves the library out of a program that does not use it', () => {
        const source = checkedEntry('{let mut v = [:1:]\n v.push(2)\n v}');
        const code = compileProgram(checkSource(source), source, {
            target: detectTarget('native'),
        }).code;
        expect(code).not.toContain('drainToList');
        expect(code).not.toContain('dropFrom');
    });
});
