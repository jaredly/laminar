/**
 * Loops on TypeScript and JavaScript (docs/plans/for-loops-plan.md, Phase 11). The debug build of
 * each sample is run by test/ts/phase6-corpus.test.ts, in both integer modes.
 */
import { describe, expect, it } from 'bun:test';
import { emitJsBody } from '../src/backends/js/emit.ts';
import { lowerTs } from '../src/backends/ts/lower.ts';
import { compileHotTs, createTsRuntime } from '../src/hot/ts-runtime.ts';
import { boundVars, type Block, type Expr } from '../src/linear-ir/linear-ir.ts';
import { printLinearProgram } from '../src/linear-ir/print-linear.ts';
import { verifyLinearProgram } from '../src/linear-ir/verify-linear.ts';
import { expectRun, linearRejection } from './backend/backends.ts';
import { checkSource, compileLinear } from './backend/checked-source.ts';
import {
    builtInLoopSamples,
    cancelledBuiltInLoop,
    cancelledWalkerLoop,
    chainWalks,
    lastCallWalks,
    longLoops,
    walkerSamples,
} from './backend/for-loop-samples.ts';
import { gate } from './ts/phase6-gate.ts';

const occurrences = (text: string, part: string) => text.split(part).length - 1;

describe('TypeScript', () => {
    it('runs each sample in a release build', () => {
        gate([...walkerSamples, ...builtInLoopSamples], 'for_loops', [false]);
    }, 180_000);
    it('cancels a wait in a loop, ending the lenses of the pass and of the source', async () => {
        await expectRun('ts', cancelledBuiltInLoop.source, cancelledBuiltInLoop);
        await expectRun('ts', cancelledWalkerLoop.source, cancelledWalkerLoop);
    }, 60_000);
    it('waits in each pass, of loops over a counter, a list, a vector and a type of the user', async () => {
        const source = `type Two = {a: Int, b: Int}
impl Two { fn walkShared(t: Two, mut ~env, ~view, visit) { visit(t.a, ~env, ~view)
   visit(t.b, ~env, ~view) } }
fn feed(out, n: Int) { for i in 0..n { chanSend(out, i)
    sleep(1) } }
{ let numbers = chanNew()
  let task = ~async feed(numbers, 9)
  let mut log = ""
  let mut l = [10, 20]
  let mut v = [:100, 200:]
  for _ in 0..3 { log = "\${dup(~log)}\${chanRecv(numbers) + 0}," }
  for mut ~x in ~l { x = dup(~x) + chanRecv(numbers) }
  for mut ~x in ~v { x = dup(~x) + chanRecv(numbers) }
  for x in Two.{a: 1000, b: 2000} { log = "\${dup(~log)}\${x + chanRecv(numbers)}," }
  Task.await(~task)
  (log, l, v) }`;
        const expected = ['0,1,2,1007,2008,', [13, 24], [105, 206]];
        await expectRun('reference', source, { expected });
        await expectRun('ts', source, { expected });
    }, 60_000);
    it('makes a million passes, and walks a million elements', async () => {
        // It has no copies of walkers, and needs none: a call of itself that comes last is a jump.
        for (const { source, expected } of [
            ...longLoops(1_000_000),
            ...lastCallWalks(1_000_000),
            ...chainWalks(1_000_000),
        ])
            await expectRun('ts', source, { expected });
    }, 180_000);

    const source = `fn f(mut ~l: mut ~List(Int)) { let mut n = 0
  for i in 0..3 { n = dup(~n) + i }
  for mut ~x in ~l { x = dup(~x) + 1 }
  n }
{ let mut l = [1, 2]
  let n = f(~l)
  (n, l) }`;
    it('is a `for (;;)` in the function itself, also in a generator', () => {
        const direct = lowerTs(checkSource(source), {}).code;
        const waiting = lowerTs(checkSource(source), { suspending: true }).code;
        for (const code of [direct, waiting]) {
            const body = code.slice(code.search(/function\*? f\b/));
            expect(occurrences(body, 'for (;;) {')).toBe(2);
            // A list ends the loop itself, so only the counted one asks a pass whether to go on.
            expect(occurrences(body, 'if (!again) break;')).toBe(1);
        }
        expect(waiting).toMatch(/function\* f\b/);
    });
    it('stops at a safe point in each pass of a hot session', () => {
        let steps = 0;
        const compiled = compileHotTs(checkSource('{ for i in 0..50 { () }\n 1 }'), {
            rt: createTsRuntime(),
            defs: Object.create(null),
            step: () => void steps++,
        });
        const run = compiled.startProgram!({});
        for (let step = run.next(); !step.done; step = run.next());
        expect(steps).toBeGreaterThanOrEqual(50);
    });
});

describe('JavaScript', () => {
    for (const sample of [...walkerSamples, ...builtInLoopSamples])
        it(sample.name, async () => {
            const rejected = linearRejection(sample.source);
            // It has no dependencies, in a loop or out of one.
            if (sample.name === 'a dependency that the body reads')
                expect(rejected).toContain('does not support dependencies');
            else await expectRun('linear', sample.source, sample);
        });
    it('makes a million passes', () => {
        const [{ source, expected }] = longLoops(1_000_000) as [ReturnType<typeof longLoops>[0]];
        return expectRun('linear', source, { expected });
    }, 60_000);
    it('calls a walker for each element, which takes stack for each', async () => {
        for (const { source, expected } of [...lastCallWalks(1000), ...chainWalks(1000)])
            await expectRun('linear', source, { expected });
    }, 60_000);

    const text = (source: string) => {
        const program = compileLinear(source);
        verifyLinearProgram(program, { typed: true });
        return printLinearProgram(program);
    };
    it('hands on from pass to pass only what a pass uses', () => {
        expect(
            text(`{ let mut n = 1
 let mut kept = [3]
 let mut l = [1, 2]
 for mut ~x in ~l { n = dup(~x) * 2 }
 (n, l, kept) }`),
        ).toMatchInlineSnapshot(`
          "entry =
              let n = 1
              let l = cons(1, cons(2, nil))
              let (l1, n1) = loop (x in l, n1 = n) {
                  let (r, x1) = dup(x)
                  let n2 = r * 2
                  drop n1
                  (true, x1, n2)
              }
              let (r, n2) = dup(n1)
              drop n2
              (r, l1, cons(3, nil))"
        `);
    });
    it('gives the error, the list and what a pass changed when a pass throws', () => {
        expect(
            text(`fn f(mut ~l: mut ~List(Int)) { let mut n = 0
 for mut ~x in ~l { n = dup(~x) * 2
  if dup(~n) > 2 { throw Stop(n) } else { () } } }`),
        ).toMatchInlineSnapshot(`
          "fn f(l) =
              let n = 0
              let t = loop (x in l, n1 = n) {
                  let (r, x1) = dup(x)
                  let n2 = r * 2
                  drop n1
                  let (r1, n3) = dup(n2)
                  let t = match r1 > 2 {
                      true -> {
                          let (r2, n4) = dup(n3)
                          Raised(Stop(r2), n4)
                      }
                      false -> Ok(n3)
                  }
                  let n4 = try{+x1, =n5} t
                  Ok(true, x1, n4)
              }
              let (l1, n1) = try{-n2, =l2} t
              drop n1
              Ok((), l1)"
        `);
    });
    it('gives a function a view of what others read too, and copies nothing for it', () => {
        expect(
            text(`fn both(~a: ~List(Int), ~b: ~List(Int)) { match ~a { [_, ...rest] -> 1
   [] -> 2 } }
fn f(l: List(Int)) both(~l, ~l)`),
        ).toMatchInlineSnapshot(`
          "fn both(a, b) =
              let (a1, a2) = view a
              let t = match a1 {
                  cons(t, rest) -> {
                      drop t
                      drop rest
                      1
                  }
                  nil -> 2
              }
              (t, a2, b)

          fn f(l) =
              let (l1, l2) = view l
              let (l3, l4) = view l2
              let (r, l5, l6) = both(l1, l3)
              drop l6
              drop l5
              drop l4
              r"
        `);
    });
    it('is a `for (;;)` that ends where a list does', () => {
        const code = emitJsBody(
            compileLinear(`{ let mut l = [1, 2]\n for mut ~x in ~l { x = 5 }\n l }`),
        );
        expect(occurrences(code, 'for (;;) {')).toBe(1);
        expect(code).not.toContain('slice');
    });

    describe('the verifier refuses', () => {
        const loopIn = (block: Block): Expr & { op: 'loop' } => {
            for (const s of block.statements)
                if (s.op === 'let' && s.value.op === 'loop') return s.value;
            throw new Error('Expected a loop');
        };
        const change = (edit: (loop: Expr & { op: 'loop' }, entry: Block) => void) => {
            const program = compileLinear(
                `{ let mut n = 1\n let k = 2\n for i in 0..3 { n = dup(~n) + i }\n (n, k) }`,
            );
            const { entry } = program.units[0]!;
            edit(loopIn(entry), entry);
            return () => verifyLinearProgram(program);
        };
        it('a pass that uses what is outside the loop, which the next would use again', () => {
            expect(change(() => {})).not.toThrow();
            expect(
                change((loop, entry) => {
                    const k = boundVars(entry).find((v) => v.hint === 'k')!;
                    loop.body.statements.unshift({ op: 'drop', value: k });
                }),
            ).toThrow('used out of scope');
        });
        it('a loop that is given too few values', () => {
            expect(change((loop) => void loop.initial.pop())).toThrow('its passes take');
        });
    });
});

describe('read-only lenses on JavaScript', () => {
    const run = (name: string, source: string, expected: unknown) =>
        it(name, async () => {
            await expectRun('reference', source, { expected });
            await expectRun('linear', source, { expected });
        });
    run(
        'of two elements of one vector, and of a part of one while the vector is read',
        `fn f(~a: ~Int, ~b: ~Int) { dup(~a) * 10 + dup(~b) }
fn g(~a: ~Int, ~v: ~Vector(Int)) { dup(~a) * 10 + Vector.size(~v) }
try { let v = [:[:1, 2:], [:3:]:]
  let e = ~v[0][1]
  let r = (f(~v[0][0], ~v[1][0]), g(~e, ~v[0]), dup(~e), Vector.size(~v))
  Ok(r) } catch { IndexOutOfBounds(_) -> Err(0) }`,
        { kind: 'variant', name: 'Ok', items: [[13, 22, 2, 2]] },
    );
    run(
        'that a throw ends, leaving what they are of as it was',
        `fn g(~v: ~Vector(Int), i: Int) { if dup(~v[i]) > 1 { throw Big(Vector.size(~v)) } else { () } }
{ let v = [:1, 2:]
  let mut w = [:5:]
  let f = fn (~v, i) { try { g(~v, 0)
   g(~v, i)
   0 } catch { Big(n) -> n
    IndexOutOfBounds(_) -> 9 } }
  (f(~v, 1), f(~v, 7), f(~w, 0), Vector.size(~v), Vector.size(~w)) }`,
        [2, 9, 1, 2, 1],
    );
    run(
        'of storage that is written again once they end',
        `fn first(~v: ~Vector(Int)) { try { dup(~v[0]) } catch { IndexOutOfBounds(_) -> 0 } }
{ let mut v = [:1:]
  let a = first(~v)
  try { v[0] = 7 } catch { IndexOutOfBounds(_) -> () }
  let mut kept = dup(~v)
  try { v[0] = 8 } catch { IndexOutOfBounds(_) -> () }
  (a, first(~v), first(~kept)) }`,
        [1, 8, 7],
    );
});
