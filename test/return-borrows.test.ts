/**
 * Return borrow clauses: see `docs/done/return-borrow-annotations-plan.md`. The checker, the IR
 * verifier, the reference evaluator and the TypeScript, C, Go, Wasm and linear backends end a
 * released argument as the call returns; only Lean extraction refuses a releasing function. Each fixture
 * is checked as written, and without its clause, which shows that it is the clause that makes
 * the difference.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { checkSource, firstCode, startsTasks } from './backend/checked-source.ts';
import { backendAvailable, canonical, runsAsync } from './backend/backends.ts';
import { checkedEntry, returned } from './backend/checked-entry.ts';
import {
    compileLeanSource,
    compileLinearProgram,
    compileProgram,
    compileWasmProgram,
} from '../src/compiler-core.ts';
import { runJs } from '../src/backends/js/emit.ts';
import { verifyLinearProgram } from '../src/linear-ir/verify-linear.ts';
import { goTarget } from '../src/backend/target.ts';
import { detectTarget } from '../src/backend/host.ts';
import { buildAndRun } from '../src/backends/c/build.ts';
import { buildAndRunGo } from '../src/backends/go/build.ts';
import { runWasm } from '../src/backends/wasm/run.ts';
import type { TypedProgram } from '../src/typed-ir/typed-ir.ts';
import { buildTs, type TsBuild } from '../src/backends/ts/build.ts';
import { compileTs } from '../src/compiler.ts';
import { internalOutputBindings } from './backend/internal-output.ts';
import { referenceRun } from './backend/reference-run.ts';
import { returnBorrowFixtures, withoutBorrows } from './backend/return-borrow-samples.ts';
import { boundaryTypeKey } from '../src/boundary/function-types.ts';
import { importScheme } from '../src/core/ir-scheme.ts';
import { freshEffect } from '../src/effects.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import {
    con,
    flow,
    fn,
    mapEffects,
    mapType,
    OWN_LENS,
    plain,
    printType,
    READ_LENS,
    rebuildFn,
    REPLACEABLE,
    Solver,
    WRITE_LENS,
    type Ty,
} from '../src/frontend/types.ts';
import { checkProgram, MemoryModuleHost } from './module-check.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { interfaceFingerprint } from '../src/runtime/fingerprint.ts';
import { lowerImportNeeds } from '../src/specialize/lower-needs.ts';
import {
    irCon,
    mapSemantic,
    ownershipFits,
    ownershipKey,
    typeKey,
} from '../src/typed-ir/typed-ir.ts';
import type { SemanticType } from '../src/frontend/elaborated.ts';

describe('return borrow fixtures, without their clauses', () => {
    for (const { name, source, today } of returnBorrowFixtures)
        it(name, () => {
            const program = withoutBorrows(source);
            if ('rejects' in today) expect(firstCode(program)).toBe(today.rejects);
            else {
                const checked = checkSource(program, {
                    serviceBindings: internalOutputBindings(),
                });
                expect(referenceRun(checked).output).toBe(today.output);
            }
        });
});

describe('return borrow fixtures, as written', () => {
    for (const { name, source, feature } of returnBorrowFixtures)
        it(name, () => {
            if ('rejects' in feature) expect(firstCode(source)).toBe(feature.rejects);
            else {
                const checked = checkSource(source, {
                    serviceBindings: internalOutputBindings(),
                });
                expect(referenceRun(checked).output).toBe(feature.output);
            }
        });
});

/** The first diagnostic of a program that only declares a signature of `written`. */
const declared = (written: string) => firstCode(`apply :: (${written}) => ()\nfn apply(f) ()\n0`);

describe('return borrow clauses', () => {
    it.each([
        ['(x: mut ~Int) => mut ~Int borrows [y]', 'invalid-borrows'],
        ['(mut ~Int) => mut ~Int borrows [x]', 'invalid-borrows'],
        ['(x: mut ~Int, x: mut ~Int) => mut ~Int', 'invalid-borrows'],
        ['(x: mut ~Int) => mut ~Int borrows [x, x]', 'invalid-borrows'],
        ['(x: Int, y: mut ~Int) => mut ~Int borrows [x]', 'invalid-borrows'],
        ['(x: own ~Int) => own ~Int borrows [x]', 'invalid-borrows'],
        ['(x: mut ~Int) => Int borrows []', 'invalid-borrows'],
        ['(x: mut ~Int) => mut Vector(Int) borrows []', 'invalid-borrows'],
        // A label of an outer type cannot be named in an inner one.
        ['(x: mut ~Int) => (mut ~Int) => mut ~Int borrows [x]', 'invalid-borrows'],
        ['(mut ~Int) => mut ~Int borrows []', 'lens-ownership-mismatch'],
        ['(mut ~Int) => own ~Int', 'lens-ownership-mismatch'],
        ['(x: mut ~Int) => own ~Int borrows [x]', 'lens-ownership-mismatch'],
    ])('refuses %s', (written, code) => {
        expect(declared(written)).toBe(code);
    });

    it.each([
        '(x: mut ~Int) => mut ~Int borrows [x]',
        '(x: ~Int, y: own ~Int) => ~Int borrows [x]',
        '() => own ~Int borrows []',
        '(x: own ~Int) => own ~Int borrows []',
        '(count: Int) => Int',
        '(mut ~Int) => own ~Int borrows []',
        '(x: mut ~Int, y: mut ~Int) => mut ~Int borrows [y]',
    ])('accepts %s', (written) => {
        expect(declared(written)).toBe('accepted');
    });

    it('refuses a clause outside a function type', () => {
        expect(firstCode('alias L = mut ~Int borrows []\n0')).toBe('invalid-borrows');
    });
});

/** A function type from one borrowed lens to another, releasing what `released` says. */
const solverType = (released?: number[]) => {
    const lens = flow(con('Int'), con('Int'), REPLACEABLE, WRITE_LENS);
    return fn([lens], lens, undefined, undefined, undefined, freshEffect(), released) as Ty & {
        tag: 'fn';
    };
};
const irType = (released?: number[]): SemanticType & { tag: 'fn' } => {
    const lens = { tag: 'flow' as const, read: irCon('Int'), write: irCon('Int') };
    return { tag: 'fn', args: [lens], result: lens, ...(released ? { released } : {}) };
};

describe('the released set of a function type', () => {
    it('is absent when empty', () => {
        expect(solverType([])).not.toHaveProperty('released');
    });

    it('survives rebuilding', () => {
        const type = solverType([0]);
        for (const rebuilt of [
            mapType(type, () => undefined),
            mapEffects(type, (id) => id),
            rebuildFn(type, { capture: 'linear' }),
        ])
            expect(rebuilt).toHaveProperty('released', [0]);
    });

    it('has to be equal for two function types to be one', () => {
        const solver = new Solver();
        expect(() => solver.unify(solverType([0]), solverType([0]), 0)).not.toThrow();
        expect(() => solver.unify(solverType([0]), solverType(), 0)).toThrow(
            expect.objectContaining({ code: 'borrow-contract-mismatch' }),
        );
    });

    it('is part of semantic identity and ownership', () => {
        const released = irType([0]);
        const retaining = irType();
        const scheme = (type: SemanticType) => ({ quantified: [], type });
        expect(typeKey(released)).not.toBe(typeKey(retaining));
        expect(ownershipKey(released)).not.toBe(ownershipKey(retaining));
        expect(boundaryTypeKey(released)).not.toBe(boundaryTypeKey(retaining));
        expect(interfaceFingerprint(scheme(released))).not.toBe(
            interfaceFingerprint(scheme(retaining)),
        );
        expect(ownershipFits(released, retaining)).toBe(false);
        expect(ownershipFits(retaining, released)).toBe(false);
        expect(ownershipFits(released, irType([0]))).toBe(true);
        expect(mapSemantic(released, () => undefined)).toEqual(released);
    });

    it('is imported into the typed IR', () => {
        expect(importScheme('f', { quantified: [], body: solverType([0]) }).type).toHaveProperty(
            'released',
            [0],
        );
    });

    it('moves with the arguments when needs become the first one', () => {
        const type: SemanticType = {
            ...irType([0]),
            needs: { tag: 'needs', entries: [{ name: 'n', type: irCon('Int') }] },
        };
        const [lowered] = lowerImportNeeds([{ definition: 'f', quantified: [], type }]);
        expect(lowered!.type).toHaveProperty('released', [1]);
    });
});

/** A function type as it is printed, and whether that text is accepted back as a type. */
describe('printing the contract of a function type', () => {
    const int = con('Int');
    const borrowed = flow(int, int, REPLACEABLE, WRITE_LENS);
    const read = flow(int, int, REPLACEABLE, READ_LENS);
    const owned = flow(int, int, REPLACEABLE, OWN_LENS);

    it('labels the parameters a lens result keeps borrowed', () => {
        expect(printType(fn([borrowed, plain(int)], borrowed))).toBe(
            '(arg1: mut ~Int, mut Int) => mut ~Int borrows [arg1]',
        );
        expect(printType(fn([read, borrowed], read))).toBe(
            '(arg1: ~Int, arg2: mut ~Int) => ~Int borrows [arg1, arg2]',
        );
    });

    it('says so for an owned result with nothing kept', () => {
        expect(printType(fn([plain(int)], owned))).toBe('(mut Int) => own ~Int borrows []');
    });

    it('says nothing about a plain result', () => {
        expect(printType(fn([borrowed], plain(int)))).toBe('(mut ~Int) => mut Int');
    });

    it('omits the labels of released parameters', () => {
        const released = fn(
            [borrowed, borrowed],
            borrowed,
            undefined,
            undefined,
            undefined,
            undefined,
            [0],
        );
        expect(printType(released)).toBe('(mut ~Int, arg2: mut ~Int) => mut ~Int borrows [arg2]');
    });

    it('prints clauses that are read back as the same contract', () => {
        for (const type of [
            fn([borrowed], borrowed),
            fn([plain(int)], owned),
            fn([read], read),
            fn([plain(fn([borrowed], borrowed))], owned),
        ]) {
            const printed = printType(type);
            expect(declared(printed)).toBe('accepted');
        }
    });

    it('reads a released contract back', () => {
        const released = fn([borrowed], owned, undefined, undefined, undefined, undefined, [0]);
        expect(declared(printType(released))).toBe('accepted');
    });
});

const prints = `fn record(text) {try {print(text)} catch {IoError(_) -> ()}}
`;
/** An input read only to set the lens up, with a cleanup that shows when the lens ends. */
const producer = `open :: (db: mut ~Int) => own ~Int borrows []
fn open(mut ~db) ~{
    let n = dup(~db)
    record("open \${dup(~n)}")
    {
        lens stmt <- n + 100
        record("close \${dup(~stmt)}")
    }
}
`;
/** A computed argument, whose cleanup shows when the argument is restored. */
const logged = `fn logged(name, mut ~x) ~{
    lens v <- x
    record("restore \${name} \${dup(~v)}")
    x := v
}
`;
const mix = `mix :: (a: mut ~Int, b: mut ~Int, c: mut ~Int) => mut ~Int borrows [b]
fn mix(mut ~a, mut ~b, mut ~c) ~b
`;

/** `producer` with a cleanup that says nothing. */
const quiet = `open :: (db: mut ~Int) => own ~Int borrows []
fn open(mut ~db) ~{
    let n = dup(~db)
    {
        lens stmt <- n + 100
        ()
    }
}
`;

const outputOf = (source: string) =>
    referenceRun(
        checkSource(prints + source, { serviceBindings: internalOutputBindings() }),
    ).output.split('\n');

/** Programs, and the lines that they print. */
const completions: [string, string, string[]][] = [
    [
        'a released input reused in each pass of a loop',
        `${producer}{ let mut db = 1
  for i in 0..3 {
    let h = ~open(~db)
    db := dup(~db) + i
    record("\${dup(~db)} \${dup(~h)}") } }`,
        [
            'open 1',
            '1 101',
            'close 101',
            'open 1',
            '2 101',
            'close 101',
            'open 2',
            '4 102',
            'close 102',
        ],
    ],
    [
        'a released element of a lens loop',
        `${producer}{ let mut xs = [:1, 2:]
  for mut ~x in ~xs {
    let h = ~open(~x)
    x := dup(~x) * 10
    record("\${dup(~x)} \${dup(~h)}") } }`,
        ['open 1', '10 101', 'close 101', 'open 2', '20 102', 'close 102'],
    ],
    [
        'a loop over a lens that released its input',
        `copy :: (xs: mut ~Vector(Int)) => own ~Vector(Int) borrows []
fn copy(mut ~xs) ~{
    lens v <- dup(~xs)
    record("copy ended")
}
{ let mut xs = [:1, 2:]
  for ~x in ~copy(~xs) {
    xs := [:9:]
    record("\${x}") }
  record("\${Vector.size(~xs)}") }`,
        ['1', '2', 'copy ended', '1'],
    ],
    [
        'recursion',
        `walk :: (x: mut ~Int, y: mut ~Int, Int) => mut ~Int borrows [y]
fn walk(mut ~x, mut ~y, n) ~{match n {0 -> y; _ -> walk(~x, ~y, n - 1)}}
{ let mut a = 1
  let mut b = 2
  { let s = ~walk(~a, ~b, 3)
    a := 5
    record("\${dup(~a)} \${dup(~s)}") } }`,
        ['5 2'],
    ],
    [
        'mutual recursion',
        `${producer}even :: (x: mut ~Int, Int) => own ~Int borrows []
fn even(mut ~x, n) ~{match n {0 -> open(~x); _ -> odd(~x, n - 1)}}
odd :: (x: mut ~Int, Int) => own ~Int borrows []
fn odd(mut ~x, n) ~even(~x, n)
{ let mut a = 1
  { let s = ~even(~a, 3)
    a := 5
    record("\${dup(~a)} \${dup(~s)}") } }`,
        ['open 1', '5 101', 'close 101'],
    ],
    [
        'a method, directly and through a where clause',
        `type Box = Int
impl Box {
    rel :: (Box, x: mut ~Int) => own ~Int borrows []
    fn rel(Box.(k), mut ~x) ~{
        let n = dup(~x)
        {
            lens v <- n + k
            ()
        }
    }
}
use :: (a, mut ~Int) => () where [a.rel : (a, x: mut ~Int) => own ~Int borrows []]
fn use(k, mut ~x) {
    let s = ~k.rel(~x)
    x := 9
    record("\${dup(~x)} \${dup(~s)}")
}
{ let mut d = 1
  let k = Box.(100)
  { let s = ~k.rel(~d)
    d := 2
    record("\${dup(~d)} \${dup(~s)}") }
  use(Box.(200), ~d) }`,
        ['2 101', '9 202'],
    ],
    [
        'a contract written as an alias, on a definition and a callback',
        `${producer}alias Producer = (db: mut ~Int) => own ~Int borrows []
made :: Producer
fn made(mut ~db) ~open(~db)
use :: ((Producer, Int), mut ~Int) => ()
fn use(pair, mut ~db) {
    let (make, _) = pair
    let s = ~make(~db)
    db := 9
    record("\${dup(~db)} \${dup(~s)}")
}
{ let mut d = 1
  use((made, 0), ~d) }`,
        ['open 1', '9 101', 'close 101'],
    ],
    [
        'a released owned lens stays owned by the caller',
        `${producer}fn consume(own ~h) {record("consume \${dup(~h)}")}
{ let mut d = 1
  let h = ~open(~d)
  { let s = ~open(~h)
    consume(~h)
    record("s \${dup(~s)}") } }`,
        ['open 1', 'open 101', 'consume 101', 'close 101', 's 201', 'close 201'],
    ],
    [
        'a released temporary owned lens ends at the call',
        `${producer}{ let mut d = 1
  { let s = ~open(~open(~d))
    d := 7
    record("\${dup(~d)} \${dup(~s)}") } }`,
        ['open 1', 'open 101', 'close 101', '7 201', 'close 201'],
    ],
    [
        'computed and case arguments before and after a retained one',
        `${logged}${mix}{ let mut a = 1
  let mut b = 2
  let mut c = 3
  { let m = ~mix(~{let t = ~a
      logged("a", ~t)}, ~{match dup(~b) {2 -> logged("b", ~b); _ -> b}}, ~logged("c", ~c))
    a := 10
    c := 30
    record("held \${dup(~a)} \${dup(~c)} \${dup(~m)}") }
  record("\${dup(~a)} \${dup(~b)} \${dup(~c)}") }`,
        ['restore c 3', 'restore a 1', 'held 10 30 2', 'restore b 2', '10 2 30'],
    ],
    [
        'a released tuple argument',
        `${logged}second :: (a: mut ~(Int, Int), b: mut ~Int) => mut ~Int borrows [b]
fn second(mut ~a, mut ~b) ~b
{ let mut a = 1
  let mut c = 3
  let mut b = 2
  { let m = ~second(~(a, logged("c", ~c)), ~b)
    a := 10
    c := 30
    record("\${dup(~a)} \${dup(~c)} \${dup(~m)}") } }`,
        ['restore c 3', '10 30 2'],
    ],
    [
        'a throw before the yield restores every argument',
        `${logged}alias Err = [Bad]
fn refuse(n) { if n > 0 { throw Bad } else { () } }
t :: (a: mut ~Int, b: mut ~Int, c: mut ~Int) ={Err}> mut ~Int borrows [b]
fn t(mut ~a, mut ~b, mut ~c) ~{
    let _ = refuse(dup(~a))
    b
}
fn main() {
    let mut a = 1
    let mut b = 2
    let mut c = 3
    try {
        let m = ~t(~logged("a", ~a), ~logged("b", ~b), ~logged("c", ~c))
        record("got \${dup(~m)}")
    } catch {
        Bad -> record("caught")
    }
    record("\${dup(~a)} \${dup(~b)} \${dup(~c)}")
}
main()`,
        ['restore c 3', 'restore b 2', 'restore a 1', 'caught', '1 2 3'],
    ],
    [
        'computed arguments of a self tail call, released and retained',
        `${logged}walk :: (x: mut ~Int, y: mut ~Int, Int) => mut ~Int borrows [y]
fn walk(mut ~x, mut ~y, n) ~{match dup(~n) {0 -> y; _ -> walk(~logged("x\${dup(~n)}", ~x), ~logged("y\${dup(~n)}", ~y), n - 1)}}
{ let mut a = 1
  let mut b = 2
  { let s = ~walk(~a, ~b, 3)
    a := 5
    record("\${dup(~a)} \${dup(~s)}") }
  record("done \${dup(~a)} \${dup(~b)}") }`,
        [
            'restore x1 1',
            'restore x2 1',
            'restore x3 1',
            '5 2',
            'restore y1 2',
            'restore y2 2',
            'restore y3 2',
            'done 5 2',
        ],
    ],
    [
        'a self tail call with a scope to end after the result',
        `${producer}${logged}again :: (x: mut ~Int, Int) => own ~Int borrows []
fn again(mut ~x, n) ~{
    let t = ~{
        lens v <- dup(~n)
        record("end scope \${dup(~v)}")
    }
    match dup(~t) {0 -> open(~x); _ -> again(~logged("x\${dup(~t)}", ~x), dup(~t) - 1)}
}
{ let mut a = 1
  { let s = ~again(~a, 2)
    a := 5
    record("\${dup(~a)} \${dup(~s)}") } }`,
        [
            'open 1',
            'restore x1 1',
            'restore x2 1',
            '5 101',
            'close 101',
            'end scope 0',
            'end scope 1',
            'end scope 2',
        ],
    ],
    [
        'a throw at the end of a chain of self tail calls',
        `${logged}alias Err = [Bad]
fn refuse() { throw Bad }
walk :: (x: mut ~Int, y: mut ~Int, Int) ={Err}> mut ~Int borrows [y]
fn walk(mut ~x, mut ~y, n) ~{match dup(~n) {0 -> { let _ = refuse()
  y }; _ -> walk(~logged("x\${dup(~n)}", ~x), ~logged("y\${dup(~n)}", ~y), n - 1)}}
fn main() {
  let mut a = 1
  let mut b = 2
  try { let s = ~walk(~a, ~b, 2)
    record("got \${dup(~s)}") } catch { Bad -> record("caught") }
  record("\${dup(~a)} \${dup(~b)}") }
main()`,
        ['restore y1 2', 'restore x1 1', 'restore y2 2', 'restore x2 1', 'caught', '1 2'],
    ],
    [
        'a failure while the result is in use',
        `${producer}${logged}alias Err = [Bad]
fn refuse() { throw Bad }
${mix}fn main() {
  let mut a = 1
  let mut b = 2
  let mut c = 3
  try { let m = ~mix(~logged("a", ~a), ~logged("b", ~b), ~logged("c", ~c))
    let s = ~open(~a)
    record("held \${dup(~m)} \${dup(~s)}")
    refuse() } catch { Bad -> record("caught") }
  record("\${dup(~a)} \${dup(~b)} \${dup(~c)}") }
main()`,
        [
            'restore c 3',
            'restore a 1',
            'open 1',
            'held 2 101',
            'close 101',
            'restore b 2',
            'caught',
            '1 2 3',
        ],
    ],
    [
        'a forwarded result, from either arm of a match',
        `${logged}two :: (a: mut ~Int, b: mut ~Int) => mut ~Int borrows [b]
fn two(mut ~a, mut ~b) ~b
forward :: (a: mut ~Int, b: mut ~Int, Int) => mut ~Int borrows [b]
fn forward(mut ~a, mut ~b, k) ~{match dup(~k) {
    1 -> two(~logged("t", ~a), ~b)
    _ -> two(~logged("a", ~a), ~logged("b", ~b))
}}
{ let mut a = 1
  let mut b = 2
  { let m = ~forward(~logged("oa", ~a), ~b, 1)
    a := 10
    record("held \${dup(~a)} \${dup(~m)}") }
  { let m = ~forward(~a, ~logged("ob", ~b), 0)
    a := 20
    record("held \${dup(~a)} \${dup(~m)}") }
  record("\${dup(~a)} \${dup(~b)}") }`,
        [
            'restore t 1',
            'restore oa 1',
            'held 10 2',
            'restore a 10',
            'held 20 2',
            'restore b 2',
            'restore ob 2',
            '20 2',
        ],
    ],
    [
        'a result that is assigned and not kept',
        `${logged}two :: (a: mut ~(Int, Int), b: mut ~Int) => mut ~Int borrows [b]
fn two(mut ~a, mut ~b) ~b
{ let mut a = 1
  let mut c = 3
  let mut b = 2
  { let old = two(~(logged("a", ~a), logged("c", ~c)), ~logged("b", ~b)) := 7
    record("old \${old} \${dup(~a)} \${dup(~b)}") }
  record("\${dup(~a)} \${dup(~b)}") }`,
        ['restore c 3', 'restore a 1', 'restore b 7', 'old 2 1 7', '1 7'],
    ],
    [
        'tasks whose released arguments wait as they are restored',
        `${producer}fn slow(name, mut ~x) ~{
    lens v <- x
    sleep(1)
    record("restore \${name} \${dup(~v)}")
    x := v
}
two :: (x: mut ~Int, y: mut ~Int) => mut ~Int borrows [y]
fn two(mut ~x, mut ~y) ~y
walk :: (x: mut ~Int, y: mut ~Int, Int) => mut ~Int borrows [y]
fn walk(mut ~x, mut ~y, n) ~{match dup(~n) {0 -> y; _ -> walk(~slow("w", ~x), ~y, n - 1)}}
fn job(k) {
    let mut a = k
    let mut b = k + 1
    { let m = ~two(~slow("a", ~a), ~slow("b", ~b))
      let s = ~open(~slow("o", ~a))
      record("held \${dup(~a)} \${dup(~m)} \${dup(~s)}") }
    { let m = ~walk(~a, ~b, 2)
      record("walked \${dup(~a)} \${dup(~m)}") }
    record("job \${dup(~a)} \${dup(~b)}")
}
{ let t = ~async job(1)
  Task.await(~t)
  job(10) }`,
        [
            ...['1 2 101', '10 11 110'].flatMap((held) => {
                const [a, b, s] = held.split(' ');
                return [
                    `restore a ${a}`,
                    `open ${a}`,
                    `restore o ${a}`,
                    `held ${held}`,
                    `close ${s}`,
                    `restore b ${b}`,
                    `restore w ${a}`,
                    `restore w ${a}`,
                    `walked ${a} ${b}`,
                    `job ${a} ${b}`,
                ];
            }),
        ],
    ],
    [
        'writes to a released parameter before the yield, which the caller then replaces',
        `bump :: (x: mut ~Int, y: mut ~Int) => mut ~Int borrows [y]
fn bump(mut ~x, mut ~y) ~{ let _ = x := dup(~x) + 1
  y }
computed :: (x: mut ~Int, y: mut ~Int) => mut ~Int borrows [y]
fn computed(mut ~x, mut ~y) ~{
  let _ = x := dup(~x) + 1
  { lens v <- dup(~y)
    y := v + 1 } }
{ let mut a = 1
  let mut b = 2
  { let s = ~bump(~a, ~b)
    record("\${dup(~a)} \${dup(~s)}")
    a := 50 }
  { let s = ~computed(~a, ~b)
    record("\${dup(~a)} \${dup(~s)}")
    a := 70 }
  record("\${dup(~a)} \${dup(~b)}") }`,
        ['2 2', '51 2', '70 3'],
    ],
    [
        'writes to released tuple and union parameters in the arms of a forwarding match',
        `${logged}fn shown(v) {match v {None -> "none"; Some(n) -> "some \${n}"}}
two :: (a: mut ~(Int, Int), b: mut ~Option(Int), c: mut ~Int) => mut ~Int borrows [c]
fn two(mut ~(p, q), mut ~b, mut ~c) ~{
  let _ = p := dup(~p) + 10
  match dup(~c) {
    1 -> { let _ = b := Some(100)
      { lens v <- 7
        c := v } }
    _ -> { let _ = q := dup(~q) + 20
      c }
  } }
{ let mut a = (1, 2)
  let mut b = None
  let mut c = 1
  { let s = ~two(~a, ~b, ~c)
    record("\${dup(~a)} \${shown(dup(~b))} \${dup(~s)}")
    a := (3, 4)
    b := Some(5) }
  record("\${dup(~a)} \${shown(dup(~b))} \${dup(~c)}")
  { let s = ~two(~logged("a", ~a), ~b, ~c)
    record("\${dup(~a)} \${shown(dup(~b))} \${dup(~s)}")
    a := (6, 8) }
  record("\${dup(~a)} \${shown(dup(~b))} \${dup(~c)}") }`,
        [
            '(11, 2) some 100 7',
            '(3, 4) some 5 7',
            'restore a (13, 24)',
            '(13, 24) some 5 7',
            '(6, 8) some 5 7',
        ],
    ],
    [
        'a releasing function with needs of its own',
        `${logged}type Box = Int
impl Box {
    fn key(Box.(k)) k
}
gen :: (a, x: mut ~Int, y: mut ~Int) => mut ~Int borrows [y] where [a.key : (a) => Int]
fn gen(k, mut ~x, mut ~y) ~{
    let _ = x := dup(~x) + k.key()
    y
}
use :: (a, mut ~Int, mut ~Int) => () where [a.key : (a) => Int]
fn use(k, mut ~x, mut ~y) {
    let s = ~gen(k, ~logged("x", ~x), ~logged("y", ~y))
    record("\${dup(~x)} \${dup(~s)}")
}
{ let mut a = 1
  let mut b = 2
  { let s = ~gen(Box.(100), ~logged("a", ~a), ~logged("b", ~b))
    record("\${dup(~a)} \${dup(~s)}") }
  use(Box.(200), ~a, ~b) }`,
        ['restore a 101', '101 2', 'restore b 2', 'restore x 301', '301 2', 'restore y 2'],
    ],
    [
        'strings lent to released and retained parameters',
        `${logged}pick :: (a: mut ~(String, String), b: mut ~String) => mut ~String borrows [b]
fn pick(mut ~a, mut ~b) ~{
    let _ = a := (dup(~b), "set")
    b
}
{ let mut a = ("x", "w")
  let mut b = "y\${1}"
  { let s = ~pick(~logged("a", ~a), ~logged("b", ~b))
    record("\${dup(~a)} \${dup(~s)}")
    a := ("z", "v") }
  record("\${dup(~a)} \${dup(~b)}") }`,
        ['restore a ("y1", "set")', '("y1", "set") y1', 'restore b y1', '("z", "v") y1'],
    ],
    [
        'released fields, elements and match lenses',
        `logged :: (String, mut ~String) => mut ~String
fn logged(name, mut ~x) ~{
    lens v <- x
    record("restore \${name} \${dup(~v)}")
    x := v
}
two :: (a: mut ~String, b: mut ~String) => mut ~String borrows [b]
fn two(mut ~a, mut ~b) ~{
    let _ = a := "\${dup(~a)}*"
    b
}
show :: (String, String, String) => ()
fn show(a, b, c) { record("\${a} \${b} \${c}") }
go :: (mut ~{x: String, y: String}, mut ~Vector(String), Int) => ()
fn go(mut ~r, mut ~v, k) {
    {
        let m = ~two(~r.x, ~r.y)
        let _ = r.x := "\${dup(~r.x)}x"
        show(dup(~r.x), dup(~m), "f")
    }
    record("\${dup(~r.x)} \${dup(~r.y)}")
    {
        let i = dup(~k)
        let m = ~two(~v[i], ~r.y)
        let _ = v[0] := "\${dup(~v[0])}v"
        show(dup(~v[0]), dup(~v[1]), dup(~m))
    }
    record("\${dup(~v[0])} \${dup(~v[1])}")
    {
        let m = ~two(~{match dup(~k) { 1 -> logged("one", ~r.x); _ -> logged("other", ~r.x) }}, ~logged("y", ~r.y))
        let _ = r.x := "\${dup(~r.x)}m"
        show(dup(~r.x), dup(~m), "m")
    }
    record("\${dup(~r.x)} \${dup(~r.y)}")
    {
        let _ = two(~logged("s", ~r.x), ~r.y) := "assigned"
        show(dup(~r.x), dup(~r.y), "a")
    }
}
fn main() {
    let mut r = {x: "x\${1}", y: "y\${2}"}
    let mut v = [:"v\${0}", "w\${1}":]
    go(~r, ~v, 1)
    record("\${dup(~r.x)} \${dup(~r.y)} \${dup(~v[0])}")
}
try { main() } catch { IndexOutOfBounds(_) -> record("oob") }`,
        [
            'x1*x y2 f',
            'x1*x y2',
            'v0v w1* y2',
            'v0v w1*',
            'restore one x1*x*',
            'x1*x*m y2 m',
            'restore y y2',
            'x1*x*m y2',
            'restore s x1*x*m*',
            'x1*x*m* assigned a',
            'x1*x*m* assigned v0v',
        ],
    ],
    [
        'shared values read around calls that write them as they return',
        `type L = [Nil, Cons(String, L)]

len :: (L) => Int
fn len(l) { match l { L.Nil -> 0; L.Cons(_, t) -> 1 + len(t) } }
grow :: (x: mut ~L, y: mut ~Int) => mut ~Int borrows [y]
fn grow(mut ~x, mut ~y) ~{
    let _ = x := L.Cons("g", dup(~x))
    y
}
two :: (L, Int, L) => ()
fn two(a, n, b) { record("\${len(a)} \${n} \${len(b)}") }
keep :: (L) => L
fn keep(a) { a }
fn go(mut ~l, mut ~n) {
    two(dup(~l), dup(~grow(~l, ~n)), dup(~l))
    let before = keep(dup(~l))
    two(before, dup(~grow(~l, ~n)), before)
    let x = keep(dup(~l))
    match x {
        L.Cons(h, t) -> {
            let m = ~grow(~l, ~n)
            record("\${h} \${len(t)} \${len(dup(~l))} \${dup(~m)}")
        }
        L.Nil -> record("nil")
    }
    match dup(~l) {
        L.Cons(h, t) -> {
            let g = ~grow(~l, ~n)
            record("\${h} \${len(t)} \${len(dup(~l))} \${dup(~g)}")
        }
        L.Nil -> record("nil")
    }
}
fn main() {
    let mut l = L.Cons("a\${1}", L.Nil)
    let mut n = 1
    go(~l, ~n)
    record("\${len(dup(~l))}")
}
main()`,
        ['1 1 2', '2 1 2', 'g 2 4 1', 'g 3 5 1', '5'],
    ],
];

/** A program that calls a releasing function of another module, and gives [3, 101, 102]. */
function importing() {
    const files = {
        '/app/Lib.lm': `type Lib = [Lib]
impl Lib {
  open :: (db: mut ~Int) => own ~Int borrows []
  fn open(mut ~db) ~{
    let n = dup(~db)
    { lens v <- n + 100
      () }
  }
}
`,
    };
    return checkProgram(
        {
            id: '/app/main.lm',
            path: '/app/main.lm',
            text: `import Lib
{ let mut d = 1
  let a = ~Lib.open(~d)
  d := 2
  let b = ~Lib.open(~d)
  d := 3
  (dup(~d), dup(~a), dup(~b)) }`,
        },
        { host: new MemoryModuleHost(files) },
    );
}

describe('completing released arguments', () => {
    it.each(completions)('%s', (_, source, expected) => {
        expect(outputOf(source)).toEqual([...expected, '']);
    });

    it('keeps the contract of an imported function', () => {
        expect(executeTypedProgram(importing()) as unknown).toEqual([3, 101, 102]);
    });
});

/** Ways a body might hide that its result still needs `x`, which the clause leaves out. */
describe('a dishonest clause', () => {
    const helpers = `fn id(mut ~n) ~n
fn second(mut ~n, mut ~m) ~m
fn bump(mut ~n) {n := dup(~n) + 1}
`;
    const claim = (body: string, result = 'mut ~Int', x = 'Int') =>
        firstCode(`${helpers}f :: (x: mut ~${x}, y: mut ~Int) => ${result} borrows [y]
fn f(mut ~x, mut ~y) ${body}
0`);

    it.each<[string, string, string?, string?]>([
        ['the input itself', '~x'],
        ['an alias', '~{let m = ~x\n m}'],
        ['a borrow nothing uses', '~{let m = ~x\n y}'],
        ['a borrow of an alias', '~{let m = ~x\n let n = ~m\n y}'],
        ['a tuple', '~(x, y)', 'mut ~(Int, Int)'],
        ['a constructor', '~Some(x)', 'mut ~Option(Int)'],
        ['a field', '~x.a', 'mut ~Int', '{a: Int}'],
        ['a record pattern', '~{let {a} = ~x\n a}', 'mut ~Int', '{a: Int}'],
        ['a tuple pattern', '~{let (p, q) = ~x\n y}', 'mut ~Int', '(Int, Int)'],
        ['an index', '~x[0]', 'mut ~Int', 'Vector(Int)'],
        ['a forwarded lens', '~id(~x)'],
        ['a retained argument of a call', '~second(~y, ~x)'],
        ['a computed argument of a call', '~id(~{\n lens v <- 0\n x := v\n })'],
        ['a cleanup that writes', '~{\n lens v <- 0\n x := v\n }'],
        ['a cleanup that reads', '~{\n lens v <- 0\n let _ = "\${dup(~x)}"\n ()\n }'],
        ['a cleanup that calls', '~{\n lens v <- 0\n bump(~x)\n }'],
        ['a cleanup of an alias', '~{let n = ~x\n {\n lens v <- 0\n n := v\n }}'],
        ['a borrow within a cleanup', '~{\n lens v <- 0\n let n = ~x\n n := v\n }'],
        ['a lens scoped in a \`let\`', '~{let m = ~{\n lens v <- 0\n x := v\n }\n y}'],
        ['a match on the value', '~{match dup(~x) {1 -> x; _ -> y}}'],
        ['a cleanup that loops', '~{\n lens v <- 0\n for i in 0..2 { x := v + i }\n }'],
        [
            'a cleanup that walks the input',
            '~{\n lens v <- 0\n for mut ~e in ~x { bump(~e) }\n }',
            'mut ~Int',
            'Vector(Int)',
        ],
        ['a matched lens', '~{match ~x {n -> y}}'],
        ['a name of the matched lens', '~{match ~x {n -> n}}'],
        [
            'a lens matched over a cleanup',
            '~{match ~{\n lens v <- (1, 2)\n x := v\n } {(a, b) -> y}}',
        ],
        ['one arm of a lens', '~{match dup(~y) {2 -> {\n lens v <- 0\n x := v\n }; _ -> y}}'],
        ['a borrow in one arm', '~{match dup(~y) {2 -> {let m = ~x\n y}; _ -> y}}'],
        ['a self-call with the inputs swapped', '~{match dup(~y) {2 -> f(~y, ~x); _ -> y}}'],
    ])('is refused through %s', (...row) => {
        // Bun passes `done` after a short row, so only the strings are the row's.
        const [, body, result, x] = row.filter((v) => typeof v === 'string');
        expect(claim(body!, result, x)).toBe('unlisted-borrow');
    });

    it.each([
        ['a copy taken during setup', '~{\n let n = dup(~x)\n {\n lens v <- n\n y := v\n }\n }'],
        ['a call that releases it', '~{\n lens v <- id_(~x)\n y := v\n }'],
    ])('is not one that only needs %s', (_, body) => {
        expect(
            firstCode(`fn id_(mut ~n) {dup(~n)}
f :: (x: mut ~Int, y: mut ~Int) => mut ~Int borrows [y]
fn f(mut ~x, mut ~y) ${body}
0`),
        ).toBe('accepted');
    });

    it.each([
        ['a read-only input', 'f :: (x: ~Int) => own ~Int borrows []\nfn f(~x) ~x'],
        [
            'a lens built with an owned one',
            'f :: (h: own ~Int, x: mut ~Int) => own ~(Int, Int) borrows []\nfn f(own ~h, mut ~x) ~(h, x)',
        ],
        [
            'a mutual recursion',
            `even :: (x: mut ~Int, y: mut ~Int, Int) => mut ~Int borrows [y]
fn even(mut ~x, mut ~y, n) ~{match n {0 -> y; _ -> odd(~y, ~x, n - 1)}}
odd :: (x: mut ~Int, y: mut ~Int, Int) => mut ~Int borrows [y]
fn odd(mut ~x, mut ~y, n) ~even(~x, ~y, n)`,
        ],
    ])('is refused for %s', (_, source) => {
        expect(firstCode(`${source}\n0`)).toBe('unlisted-borrow');
    });

    it('cannot be carried by a callback or a method with another contract', () => {
        expect(
            firstCode(`held :: (mut ~Int) => mut ~Int
fn held(mut ~db) ~db
use :: ((db: mut ~Int) => own ~Int borrows []) => ()
fn use(f) ()
use(held)`),
        ).toBe('borrow-contract-mismatch');
        expect(
            firstCode(`type Box = Int
impl Box {
    fn rel(Box.(k), mut ~x) ~x
}
use :: (a, mut ~Int) => () where [a.rel : (a, x: mut ~Int) => own ~Int borrows []]
fn use(k, mut ~x) {
    let s = ~k.rel(~x)
    ()
}
{ let mut d = 1
  use(Box.(1), ~d) }`),
        ).toBe('unsatisfied-method');
    });
});

describe('forged contracts', () => {
    /** \`value\` with the released set of every function type replaced. */
    const forge = <T>(value: T, released: number[]): T => {
        const copy = structuredClone(value);
        const seen = new Set<object>();
        const visit = (node: unknown) => {
            if (!node || typeof node !== 'object' || seen.has(node)) return;
            seen.add(node);
            const fn = node as { tag?: string; released?: number[] };
            if (fn.tag === 'fn' && fn.released) fn.released = [...released];
            for (const child of node instanceof Map ? node.values() : Object.values(node))
                visit(child);
        };
        visit(copy);
        return copy;
    };

    it.each([
        ['its focus', '~x'],
        ['its cleanup', '~{\n lens v <- 0\n x := v\n }'],
        ['a borrow it closes', '~{let m = ~x\n y}'],
        ['a lens it scopes', '~{let m = ~{\n lens v <- 0\n x := v\n }\n y}'],
        ['one arm', '~{match dup(~y) {2 -> x; _ -> y}}'],
    ])('are rejected where the result needs a released input for %s', (_, body) => {
        // Honest with \`y\` released; then said to release \`x\`, which the body keeps.
        const retained = body.includes('~y') || /\by\b/.test(body) ? '[x, y]' : '[x]';
        const honest =
            checkSource(`f :: (x: mut ~Int, y: mut ~Int, z: mut ~Int) => mut ~Int borrows ${retained}
fn f(mut ~x, mut ~y, mut ~z) ${body}
0`);
        verifyTypedProgram(structuredClone(honest));
        expect(() => verifyTypedProgram(forge(honest, [0]))).toThrow(
            /releases|while exclusively borrowed/,
        );
    });

    it('are rejected where a call keeps what it says it releases', () => {
        const program = checkSource(`${quiet}{ let mut d = 1
  let s = ~open(~d)
  d := 2
  dup(~s) }`);
        verifyTypedProgram(structuredClone(program));
        const broken = structuredClone(program);
        const entry = broken.units.find((u) => !u.definition)!;
        const strip = (node: unknown) => {
            if (!node || typeof node !== 'object') return;
            delete (node as { released?: unknown }).released;
            Object.values(node).forEach(strip);
        };
        strip(entry);
        expect(() => verifyTypedProgram(broken)).toThrow();
    });

    it('are rejected where they name what cannot be released', () => {
        const program = checkSource(`${quiet}0`);
        expect(() => verifyTypedProgram(forge(program, [1]))).toThrow('Released arguments');
    });
});

describe('return borrows on the TypeScript backend', () => {
    const programs = [
        ...returnBorrowFixtures.flatMap(({ name, source, feature }) =>
            'output' in feature ? [{ name, source }] : [],
        ),
        ...completions.map(([name, source]) => ({ name, source: prints + source })),
    ];

    for (const debug of [false, true])
        describe(debug ? 'in a debug build' : 'in a release build', () => {
            let build: TsBuild;
            let expected: string[];
            beforeAll(() => {
                const checked = programs.map(({ source }) =>
                    checkSource(source, { serviceBindings: internalOutputBindings() }),
                );
                expected = checked.map((program) => referenceRun(program).output);
                build = buildTs(
                    [...checked, importing()].map((program, n) => ({
                        name: `borrows${n}`,
                        source: compileTs(program, { debug }).code,
                    })),
                    ['bun'],
                );
            }, 120_000);
            afterAll(() => build?.cleanup());

            it.each(programs.map(({ name }, n) => [name, n] as const))(
                'prints what the reference does: %s',
                (_, n) => {
                    expect(build.runs[n]!.stdout).toBe(expected[n]!);
                    expect(build.runs[n]!.result).toHaveProperty('result');
                },
            );

            it('keeps the contract of an imported function', () => {
                expect(build.runs[programs.length]!.result).toEqual({ result: [3, 101, 102] });
            });
        });
});

/**
 * C runs under ASan and UBSan, which find a use after free or a leak, on the program as it is
 * lowered and as it is optimized, and then at `-O2`.
 */
describe.each(['native', 'go', 'wasm'] as const)('return borrows on the %s backend', (backend) => {
    const programs = [
        ...returnBorrowFixtures.flatMap(({ name, source, feature }) =>
            'output' in feature ? [[name, source] as const] : [],
        ),
        ...completions.map(([name, source]) => [name, prints + source] as const),
        // Of these backends, only Go runs tasks. The others refuse `async` before this matters.
    ].filter(([, source]) => runsAsync(backend) || !startsTasks(source));
    const run = backendAvailable(backend) ? it : it.skip;
    const serviceBindings = internalOutputBindings();

    const execute = async (
        program: TypedProgram,
        source: string,
        optimize: boolean,
        expected: { result: unknown; output: string },
    ) => {
        const results = canonical([expected.result]);
        if (backend === 'wasm') {
            const { bytes } = compileWasmProgram(program, source, {
                optimization: { optimize },
            });
            const got = runWasm(bytes);
            expect(got.output).toBe(expected.output);
            expect(canonical(got.results)).toEqual(results);
            return;
        }
        const target = backend === 'go' ? goTarget('test') : detectTarget('native');
        const { code } = compileProgram(program, source, {
            target,
            optimization: { optimize },
        });
        const options = { target, expected: [expected.result], output: expected.output };
        if (backend === 'go') await buildAndRunGo(code, options);
        else {
            await buildAndRun(code, { compiler: 'clang', sanitize: true, ...options });
            if (optimize)
                await buildAndRun(code, { compiler: 'clang', optimize: true, ...options });
        }
    };

    for (const optimize of [false, true])
        describe(optimize ? 'optimized' : 'unoptimized', () => {
            run.each(programs)(
                'prints what the reference does: %s',
                async (_, written) => {
                    const source = checkedEntry(written);
                    const program = checkSource(source, { serviceBindings });
                    const { output } = referenceRun(program);
                    const expected = { result: returned(null), output };
                    await execute(program, source, optimize, expected);
                },
                120_000,
            );

            run(
                'keeps the contract of an imported function',
                () => {
                    const expected = { result: [3, 101, 102], output: '' };
                    return execute(importing(), '', optimize, expected);
                },
                120_000,
            );
        });
});

/** The linear IR, printed as JavaScript: as the program is lowered, and optimized first. */
describe('return borrows on the linear backend', () => {
    const programs = [
        ...returnBorrowFixtures.flatMap(({ name, source, feature }) =>
            'output' in feature ? [[name, source] as const] : [],
        ),
        ...completions.map(([name, source]) => [name, prints + source] as const),
        // Linear does not run tasks.
    ].filter(([, source]) => !startsTasks(source));
    const serviceBindings = internalOutputBindings();

    it.each(programs)('prints what the reference does: %s', (_, written) => {
        const source = checkedEntry(written);
        const program = checkSource(source, { serviceBindings });
        const { output } = referenceRun(program);
        for (const optimize of [false, true]) {
            const linear = compileLinearProgram(program, source, { optimization: { optimize } });
            verifyLinearProgram(linear, { typed: true });
            let got = '';
            expect(runJs(linear, { stdout: (text) => (got += text) })).toEqual(returned(null));
            expect(got).toBe(output);
        }
    });

    it('keeps the contract of an imported function', () => {
        expect(runJs(compileLinearProgram(importing(), '')) as unknown).toEqual([3, 101, 102]);
    });

    it('is still refused by Lean extraction', () => {
        expect(() => compileLeanSource(prints + producer, 'open', { serviceBindings })).toThrow(
            expect.objectContaining({ code: 'unsupported-borrows' }),
        );
    });
});
