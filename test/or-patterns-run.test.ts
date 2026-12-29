/**
 * What an arm with several patterns does when run (docs/plans/catch-or-patterns-plan.md):
 * the reference evaluator, the typed IR it runs, and the targets, which are held to the same results.
 * `bun run test:native` and `bun run test:go` run the samples there, and test/ts/or-patterns.test.ts
 * on generated TypeScript.
 */
import { describe, expect, it } from 'bun:test';
import { compileTs } from '../src/compiler.ts';
import { goTarget } from '../src/backend/target.ts';
import { compileLeanSource } from '../src/compiler-core.ts';
import { emitJsBody } from '../src/backends/js/emit.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { prepareProgram } from '../src/optimized-ir/optimize.ts';
import { printTypedProgram } from '../src/typed-ir/print-typed.ts';
import {
    armPatterns,
    nestedBlocks,
    type IRBlock,
    type Instruction,
    type TypedProgram,
} from '../src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import {
    checkSource,
    compileLinear,
    compileSource,
    compileWasmSource,
} from './backend/checked-source.ts';
import {
    backendAvailable,
    executionEnabled,
    expectRun,
    linearRejection,
    selectedBackends,
    type BackendName,
} from './backend/backends.ts';
import { asOneArm, orPatternSamples, writtenOut } from './backend/or-pattern-samples.ts';
import { referenceRun } from './backend/reference-run.ts';
import { resourceMetrics } from './backend/resource-metrics.ts';
import { cTestTarget } from './backend/test-target.ts';

/** A value with every `Int` as a number, so that it compares with what a test writes. */
const plain = (value: unknown): unknown =>
    JSON.parse(JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? Number(v) : v)));
const run = (source: string) => {
    let disposed = 0,
        output = '';
    const result = executeTypedProgram(checkSource(source), {
        onDisposeClosure: () => disposed++,
        stdout: (text) => (output += text),
    });
    return { result: plain(result), disposed, output };
};
type Match = Instruction & { op: 'case' | 'case-focus' };
/** The matches of a program that have an arm of several patterns. */
const grouped = (program: TypedProgram): Match[] => {
    const walk = (b: IRBlock): Instruction[] =>
        b.instructions.flatMap((i) => [i, ...nestedBlocks(i).flatMap(walk)]);
    return program.units
        .flatMap((u) => [u.entry, ...u.functions.map((f) => f.body)].flatMap(walk))
        .filter((i): i is Match => i.op === 'case' || i.op === 'case-focus')
        .filter((i) => i.cases.some((arm) => arm.pattern.kind === 'or'));
};

describe('an arm with several patterns does what an arm for each does', () => {
    for (const { name, source, expected, disposed = 0, output = '', nested } of orPatternSamples)
        it(name, () => {
            const one = asOneArm(source),
                each = writtenOut(source);
            expect(grouped(checkSource(one)).length).toBeGreaterThan(0);
            if (!nested) expect(grouped(checkSource(each))).toEqual([]);
            expect({ from: 'one arm', ...run(one) }).toEqual({
                from: 'one arm',
                result: expected,
                disposed,
                output,
            });
            expect({ from: 'an arm for each', ...run(each) }).toEqual({
                from: 'an arm for each',
                result: expected,
                disposed,
                output,
            });
        });

    it('in a `catch` of a task that is cancelled, which it does not catch', async () => {
        const source = `fn say(text) { try { print(text) } catch { IoError(_) -> () } }
fn risky(n, ready) { if n == 0 { throw A(1) } else if n == 1 { throw B(2) } else { () }
    chanSend(ready, 1)
    sleep(100000) }
fn job(n, ready) { try { risky(n, ready)
 0 } catch { «A(x) | B(x)» -> { say("caught \${x}")
 x };; } }
{ let ready = chanNew()
    let a = { let t = ~async job(0, ready)
 Task.await(~t) }
    let b = { let t = ~async job(1, ready)
 Task.await(~t) }
    { let t = ~async job(2, ready)
 let _ = chanRecv(ready) + 1
 Task.cancel(~t) }
    a + b }`;
        for (const made of [asOneArm(source), writtenOut(source)]) {
            const { result, output } = referenceRun(checkSource(made));
            expect({ result: plain(result), output }).toEqual({
                result: 3,
                output: 'caught 1\ncaught 2\n',
            });
        }
        if (executionEnabled('go'))
            await expectRun('go', asOneArm(source), {
                expected: 3,
                output: 'caught 1\ncaught 2\n',
            });
    });
});

const VALUE = `fn f(v: [A(Int, String), B(String, Int), C]) { match v { A(n, s) | B(s, n) -> (n, s); C -> (0, "") } }
f(A(1, "a"))`;
const BORROWED = `type T<a, b> = [A(a, b), B(b, Bool, a)]
{ let mut v = T.A(1, "a")
 match ~v { A(n, s) | B(s, _, n) -> { n = 2 } }
 v }`;

describe('the typed IR of an arm with several patterns', () => {
    it('has one body, reached with the same places whichever pattern matched', () => {
        const [match] = grouped(checkSource(VALUE)) as [Match];
        expect(match.cases.length).toBe(2);
        const [arm] = match.cases;
        const slots = armPatterns(arm!.pattern).map((p) =>
            ('items' in p ? p.items : []).map((q) => (q.kind === 'bind' ? q.slot : undefined)),
        );
        const [n, s] = slots[0]!;
        expect(slots).toEqual([
            [n, s],
            [s, n],
        ]);
        expect([n!.path, s!.path]).toEqual([[], []]);
        // Each place is dropped once as the body ends.
        const dropped = arm!.body.cleanup.map((c) => c.kind === 'drop-place' && c.slot.place);
        expect(dropped).toEqual([n!.place, s!.place]);
    });

    it('says where in the view each pattern of a borrowed match has its parts', () => {
        const [match] = grouped(checkSource(BORROWED));
        if (match?.op !== 'case-focus') throw new Error('expected a borrowed match');
        const { pattern, written, place, loan } = match.cases[0]!;
        const at = (path: number[]) => ({ place, path, permit: loan });
        for (const p of [pattern, written])
            expect(
                armPatterns(p).map((q) =>
                    ('items' in q ? q.items : []).map((part) =>
                        part.kind === 'bind' ? part.slot : part.kind,
                    ),
                ),
            ).toEqual([
                [at([0]), at([1])],
                [at([1]), 'drop', at([0])],
            ]);
    });

    it('prints every pattern', () => {
        expect(printTypedProgram(checkSource(VALUE))).toMatch(/A\([^)]*\) \| B\([^)]*\)\s+->/);
        expect(printTypedProgram(checkSource(BORROWED))).toMatch(
            /A\([^\n]* \| B\([^\n]*writes\s+A\([^\n]* \| B\(/,
        );
    });

    /** Verify `source` after `change` has had its arm of several patterns. */
    const forged = (source: string, change: (arm: any, match: any) => void) => () => {
        const program = structuredClone(checkSource(source));
        const [match] = grouped(program) as any[];
        change(match.cases[0], match);
        verifyTypedProgram(program);
    };
    const drop = (p: any) => ({ kind: 'drop', type: p.type });

    it('is accepted as lowering makes it', () => {
        forged(VALUE, () => {})();
        forged(BORROWED, () => {})();
    });
    const rejected: Record<string, [string, (arm: any, match: any) => void, string]> = {
        'a later pattern that leaves a place unset': [
            VALUE,
            ({ pattern }) =>
                (pattern.alternatives[1].items[0] = drop(pattern.alternatives[1].items[0])),
            'bind different places',
        ],
        'a later pattern that sets another place': [
            VALUE,
            ({ pattern }) => (pattern.alternatives[1].items[0].slot.place = 'elsewhere'),
            'bind different places',
        ],
        'patterns that set a place at different types': [
            VALUE,
            ({ pattern }) => {
                const { items } = pattern.alternatives[1];
                [items[0].slot, items[1].slot] = [items[1].slot, items[0].slot];
            },
            'mismatch',
        ],
        'one pattern in a list': [
            VALUE,
            ({ pattern }) => pattern.alternatives.pop(),
            'needs several patterns',
        ],
        'a list of patterns within a pattern': [
            VALUE,
            ({ pattern }) => (pattern.alternatives[1] = structuredClone(pattern)),
            'A pattern among several',
        ],
        'a case that only a pattern it lost took': [
            VALUE,
            ({ pattern }) => (pattern.alternatives[1] = pattern.alternatives[0]),
            'Non-exhaustive',
        ],
        'a body that does not dispose of what was bound': [
            VALUE,
            ({ body }) => body.cleanup.pop(),
            'no disposal',
        ],
        'a borrowed pattern without a part of the view': [
            BORROWED,
            ({ pattern, written }) => {
                for (const p of [pattern, written])
                    p.alternatives[1].items[2] = drop(p.alternatives[1].items[2]);
            },
            'different parts of its view',
        ],
        'a borrowed pattern that has one part of the view twice': [
            BORROWED,
            ({ pattern, written }) => {
                for (const p of [pattern, written]) p.alternatives[1].items[2].slot.path = [1];
            },
            'different parts of its view',
        ],
        'a borrowed pattern that binds a place of its own': [
            BORROWED,
            ({ pattern, written }) => {
                for (const p of [pattern, written])
                    p.alternatives[1].items[0].slot.place = 'elsewhere';
            },
            'besides its view',
        ],
        'a view put back through the patterns in another order': [
            BORROWED,
            ({ written }) => written.alternatives.reverse(),
            'changes the shape',
        ],
        'parts of a view put back in each other’s place': [
            BORROWED,
            ({ written }) => {
                const { items } = written.alternatives[1];
                [items[0].slot, items[2].slot] = [items[2].slot, items[0].slot];
            },
            'changes the shape',
        ],
        'a borrowed match that is not released': [BORROWED, ({ body }) => (body.cleanup = []), ''],
    };
    for (const [name, [source, change, message]] of Object.entries(rejected))
        it(`rejects ${name}`, () => {
            expect(forged(source, change)).toThrow(message);
        });
});

/** What the samples do on a target that the lane has chosen, besides the two that need no tools. */
describe('an arm with several patterns does the same when compiled', () => {
    const backends = new Set<BackendName>([
        'linear',
        'wasm',
        ...selectedBackends().filter((name) => name !== 'reference'),
    ]);
    for (const backend of backends) {
        const run = backendAvailable(backend) ? it : it.skip;
        for (const { name, source, expected, output } of orPatternSamples) {
            const one = asOneArm(source);
            // What this target cannot do of a sample, it cannot do with an arm for each either.
            const refused = backend === 'linear' && linearRejection(one);
            run(`${backend}: ${name}`, async () => {
                if (refused) expect(linearRejection(writtenOut(source))).toBe(refused);
                else await expectRun(backend, one, { expected, output });
            });
        }
    }
    const tailCall = (n: number) => `fn next(n: Int, sum: Int) {
    if n > 7 { A(n, sum) } else if n > 0 { B(sum + 1, n) } else { Done(sum) } }
fn go(n: Int, sum: Int) { match next(n, sum) { «A(m, s) | B(s, m)» -> go(m - 1, s + 1);; Done(s) -> s } }
go(${n}, 0)`;
    // Deeper than each could recurse. A module of direct Wasm never frees what the calls allocate.
    for (const [backend, depth] of [
        ['native', 3_000_000],
        ['go', 30_000_000],
        ['wasm', 100_000],
    ] as const)
        (backend === 'wasm' || executionEnabled(backend) ? it : it.skip)(
            `${backend}: a tail call from the one body is a jump`,
            () => expectRun(backend, asOneArm(tailCall(depth)), { expected: depth + 7 }),
        );
    (executionEnabled('native') ? it : it.skip)(
        'native: frees all that the patterns took apart, passed over or bound',
        async () => {
            const owned = orPatternSamples.filter((s) => s.disposed !== undefined);
            expect(owned.length).toBeGreaterThan(3);
            for (const { source } of owned) {
                const [one, each] = [
                    await resourceMetrics(asOneArm(source)),
                    await resourceMetrics(writtenOut(source)),
                ];
                expect(one.metrics.allocations).toBeGreaterThan(0);
                expect(one.metrics.liveBlocks).toBe(0);
                expect(one.metrics).toEqual(each.metrics);
            }
        },
    );
});

describe('what is emitted for an arm with several patterns', () => {
    const emitted: Record<string, (source: string) => string> = {
        C: (source) => compileSource(source, { target: cTestTarget() }).code,
        Go: (source) => compileSource(source, { target: goTarget('test') }).code,
        TypeScript: (source) => compileTs(checkSource(source)).code,
        JavaScript: (source) => emitJsBody(compileLinear(source)),
    };
    const count = (code: string, text: string) => code.split(text).length - 1;
    const cases = (n: number) => Array.from({ length: n }, (_, k) => `K${k}`);
    /** `lines` that each hold text found nowhere else. */
    const long = (lines: number, line: (k: number) => string) =>
        Array.from({ length: lines }, (_, k) => line(k)).join('\n');
    const matched = (n: number, lines = 8) => `fn f(v: [${cases(n)
        .map((k) => `${k}(Int, String)`)
        .join(', ')}]) { match v {
    «${cases(n)
        .map((k) => `${k}(n, s)`)
        .join(' | ')}» -> { let mut out = ""
${long(lines, (k) => ` out = "\${out}, body line ${k}: \${n}"`)}
 out };; } }
(${cases(n)
        .map((k) => `f(${k}(1, "a"))`)
        .join(', ')})`;
    const borrowed = (n: number) => `type T = [${cases(n)
        .map((k) => `${k}(Int, String)`)
        .join(', ')}]
fn f(mut ~v: mut ~T) { match ~v { «${cases(n)
        .map((k) => `${k}(n, s)`)
        .join(' | ')}» -> {
${long(8, (k) => ` s = "\${!s}, body line ${k}: \${!n}"`)}
 };; } }
{ let mut v = T.K0(1, "a")
 f(~v)
 v }`;

    it('has the body of a value match once, on each target that can jump to it', () => {
        for (const target of ['C', 'Go', 'TypeScript'])
            expect([target, count(emitted[target]!(asOneArm(matched(4))), 'body line 7')]).toEqual([
                target,
                1,
            ]);
        const size = (source: string) => compileWasmSource(source).bytes.length;
        // Of a direct Wasm module, how much longer a longer body makes it says how often it is there.
        const grows = (form: (source: string) => string) =>
            size(form(matched(4, 24))) - size(form(matched(4, 8)));
        expect(grows(asOneArm) * 3).toBeLessThan(grows(writtenOut));
    });

    it('has the body of a borrowed match, and any body in JavaScript, once for each pattern', () => {
        for (const n of [2, 4]) {
            for (const target of Object.keys(emitted))
                expect([
                    target,
                    count(emitted[target]!(asOneArm(borrowed(n))), 'body line 7'),
                ]).toEqual([target, n]);
            expect(count(emitted.JavaScript!(asOneArm(matched(n))), 'body line 7')).toBe(n);
        }
    });

    it('is no longer than an arm for each pattern', () => {
        for (const source of [matched(4), borrowed(4)])
            for (const [target, emit] of Object.entries(emitted)) {
                const [one, each] = [emit(asOneArm(source)), emit(writtenOut(source))];
                // Names differ a little, as in `s_or2` for `s_2`.
                expect([target, one.length <= each.length * 1.02]).toEqual([target, true]);
            }
    });

    it('chooses between patterns again only to bind what the body reads', () => {
        const source = `type T = [A(String), B(Int, String), C]
fn unread(v: T) { match v { A(s) | B(_, s) -> 1; C -> 0 } }
fn read(v: T) { match v { A(s) | B(_, s) -> s; C -> "" } }
(unread(T.C), read(T.C))`;
        const body = (code: string, start: RegExp) => {
            const at = code.search(start);
            expect(at).toBeGreaterThan(0);
            return code.slice(at, code.indexOf('\n}\n', at));
        };
        for (const [target, start] of [
            [
                'C',
                (name: string) => new RegExp(`^\\S+ ${name}\\(void \\*environment[^;]*\\{$`, 'm'),
            ],
            ['Go', (name: string) => new RegExp(`^func ${name}\\(`, 'm')],
        ] as const) {
            const code = emitted[target]!(source);
            expect(count(body(code, start('unread')), 'switch')).toBe(1);
            expect(count(body(code, start('read')), 'switch')).toBe(2);
        }
    });

    it('is the same program for the target that writes Lean', () => {
        const source = (form: (source: string) => string) =>
            form(`type T = [A(Bool, Bool), B(Bool), C]
fn f(v: T): Bool { match v { «A(_, x) | B(x)» -> x;; C -> false } }`);
        expect(compileLeanSource(source(asOneArm), 'f')).toEqual(
            compileLeanSource(source(writtenOut), 'f'),
        );
    });
});

describe('an arm with several patterns written out as an arm for each', () => {
    const optimized = (source: string) => prepareProgram(checkSource(source), { optimize: false });
    it('is what optimized IR has of a borrowed match, and of no other', () => {
        const { body } = optimized(BORROWED);
        expect(grouped(body)).toEqual([]);
        verifyTypedProgram(body);
        expect(grouped(optimized(VALUE).body).length).toBe(1);
    });
    it('leaves the program it is given as it was', () => {
        const program = checkSource(BORROWED);
        const before = structuredClone(program);
        prepareProgram(program);
        expect(program).toEqual(before);
    });
    it('gives each copy names of its own, for functions that it makes too', () => {
        const { source } = orPatternSamples.find((s) => s.name.startsWith('functions made in'))!;
        const program = checkSource(asOneArm(source));
        const [before, after] = [program, prepareProgram(program, { optimize: false }).body].map(
            (p) => p.units.map((u) => u.functions.map((f) => f.id)),
        );
        const added = after!.map((ids, n) => ids.length - before![n]!.length);
        // Those that the arm makes: `add`, `twice` and, in it, `inner`.
        expect(added.filter(Boolean)).toEqual([3]);
        for (const ids of after!) expect(new Set(ids).size).toBe(ids.length);
    });
});
