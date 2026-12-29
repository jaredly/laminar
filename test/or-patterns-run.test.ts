/**
 * What an arm with several patterns does when run (docs/plans/catch-or-patterns-plan.md, phase 3):
 * the reference evaluator, the typed IR it runs, and the targets that refuse one until phase 4.
 */
import { describe, expect, it, test } from 'bun:test';
import { compileTs } from '../src/compiler.ts';
import { goTarget } from '../src/backend/target.ts';
import { compileLeanSource } from '../src/compiler-core.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { lowerLinearProgram } from '../src/linear-ir/lower-linear.ts';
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
    CompileError,
    compileLinear,
    compileSource,
    compileWasmSource,
} from './backend/checked-source.ts';
import { asOneArm, orPatternSamples, writtenOut } from './backend/or-pattern-samples.ts';
import { referenceRun } from './backend/reference-run.ts';
import { cTestTarget } from './backend/test-target.ts';

/** A value with every `Int` as a number, so that it compares with what a test writes. */
const plain = (value: unknown): unknown =>
    JSON.parse(JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? Number(v) : v)));
const run = (source: string) => {
    let disposed = 0;
    const result = executeTypedProgram(checkSource(source), {
        onDisposeClosure: () => disposed++,
    });
    return { result: plain(result), disposed };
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
    for (const { name, source, expected, disposed = 0 } of orPatternSamples)
        it(name, () => {
            const one = asOneArm(source),
                each = writtenOut(source);
            expect(grouped(checkSource(one)).length).toBeGreaterThan(0);
            expect(grouped(checkSource(each))).toEqual([]);
            expect({ from: 'one arm', ...run(one) }).toEqual({
                from: 'one arm',
                result: expected,
                disposed,
            });
            expect({ from: 'an arm for each', ...run(each) }).toEqual({
                from: 'an arm for each',
                result: expected,
                disposed,
            });
        });

    it('in a `catch` of a task that is cancelled, which it does not catch', () => {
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

// Phase 4 of the plan replaces this with the samples above, run on each of these.
describe('a target that does not run an arm with several patterns yet refuses it', () => {
    const targets: Record<string, (source: string) => unknown> = {
        C: (source) => compileSource(source, { target: cTestTarget() }),
        Go: (source) => compileSource(source, { target: goTarget('test') }),
        Wasm: (source) => compileWasmSource(source),
        TypeScript: (source) => compileTs(checkSource(source)),
        JavaScript: (source) => compileLinear(source),
        'the optimized IR without its passes': (source) =>
            prepareProgram(checkSource(source), { optimize: false }),
        'the linear IR on its own': (source) => lowerLinearProgram(checkSource(source)),
        Lean: (source) => compileLeanSource(source, 'f'),
    };
    const sources: Record<string, string> = {
        match: VALUE,
        catch: `fn g(n) { if n == 0 { throw A(1) } else { throw B(2) } }
fn f(n) { try { g(n) } catch { A(x) | B(x) -> x } }
f(0)`,
        'borrowed match': `type T = [A(Int), B(Int)]
fn f(mut ~v: mut ~T) { match ~v { A(x) | B(x) -> { x = 1 } } }
{ let mut v = T.A(0)
 f(~v)
 v }`,
        'lens match': `type T = [A(Int), B(Int)]
fn f(mut ~v: mut ~T) ~{ match ~v { A(x) | B(x) -> x } }
{ let mut v = T.A(0)
 f(~v) = 1
 v }`,
    };
    for (const [target, compile] of Object.entries(targets))
        for (const [what, source] of Object.entries(sources))
            it(`${target}: a ${what}`, () => {
                let error: any;
                try {
                    compile(source);
                } catch (caught) {
                    error = caught;
                }
                expect(error).toBeInstanceOf(Error);
                expect((error as CompileError).diagnostics?.[0]?.code ?? error.code).toBe(
                    'unsupported-or-pattern',
                );
            });
    test('and says where it is', () => {
        try {
            compileSource(VALUE, { target: cTestTarget() });
            throw new Error('expected a refusal');
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            const [found] = (error as CompileError).diagnostics;
            expect(found!.message).toContain('Only the reference target');
            expect(found!.primary?.span.start).toBe(VALUE.indexOf('match v'));
        }
    });
});
