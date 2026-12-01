/**
 * What may happen between making a lens and using it, which decides when the lowering may
 * make a put-back function. A `direct` lens takes nothing until it is used. A computed or
 * joined lens holds its owners from the moment it is made, so the lowering relies on nothing
 * else being able to read or write them first. These programs say what typed IR allows.
 */
import { describe, expect, it } from 'bun:test';
import { runJs } from '../src/backends/js/emit.ts';
import { checkSource, compileLinear, CompileError } from '../src/compiler.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import type { Instruction, IRBlock, TypedProgram } from '../src/typed-ir/typed-ir.ts';
import { nestedBlocks } from '../src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { normalize } from './backend/backends.ts';
import { referenceRun } from './backend/reference-run.ts';

const first = 'fn first(~(x, y)) ~x\n';

/** A computed or joined lens guards its owners until it is used. */
const rejected: [name: string, source: string, code: string][] = [
    [
        'copying the whole owner of a lens that a call returned',
        `${first}{let p = (1, 2)\n first(~p) := {let q = dup(~p)\n 5}\n p}`,
        'alias-conflict',
    ],
    [
        'copying an owner the selected arm did not borrow',
        '{let x = 1\n let y = 2\n {match true {true -> x; false -> y}} := dup(~y)\n (x, y)}',
        'alias-conflict',
    ],
    [
        'writing an owner of a joined lens',
        '{let x = 1\n let y = 2\n {match true {true -> x; false -> y}} := {y := 3\n 4}\n (x, y)}',
        'alias-conflict',
    ],
    [
        'a later argument reading an owner of a joined lens',
        'fn set(~a, v) {a := v}\n{let x = 1\n let y = 2\n set(~{match true {true -> x; false -> y}}, dup(~y))\n (x, y)}',
        'alias-conflict',
    ],
    [
        'reading what the cleanup of a temporary lens holds',
        '{let seen = 100\n {lens v <- 1\n seen := seen + v} := dup(~seen)\n seen}',
        'alias-conflict',
    ],
    [
        'reading what a temporary lens in one arm of a joined lens holds',
        '{let seen = 100\n {match true {true -> {lens v <- 1\n seen := seen + v}; false -> {lens w <- 2\n seen := w}}} := dup(~seen)\n seen}',
        'alias-conflict',
    ],
    [
        'reading an owner while a computed lens is bound to a name',
        `${first}{let p = (1, 2)\n {let f = ~first(~p)\n let q = dup(~p)\n f := 3}\n p}`,
        'use-while-borrowed',
    ],
];

/**
 * What is legal in between: anything that does not touch an owner, including a sibling of
 * one, and, for a `direct` lens or the cleanup of a temporary lens that nothing joins,
 * reads that the later put-back sees.
 */
const allowed: Record<string, string> = {
    'reading a direct lens before it is written': '{let x = 1\n x := x + 1\n x}',
    'reading each place of a tuple of direct lenses':
        '{let x = 1\n let z = 3\n (x, z) := (z + 10, x + 1)\n (x, z)}',
    'reading a place that a joined lens does not own':
        '{let x = 1\n let y = 2\n let z = 5\n {match true {true -> x; false -> y}} := dup(~z) + 10\n (x, y, z)}',
    'refilling a place that a joined lens does not own':
        '{let x = 1\n let y = 2\n let z = 5\n {match false {true -> x; false -> y}} := {z := z + 1\n dup(~z)}\n (x, y, z)}',
    'writing a sibling of the owners of a joined lens':
        '{let p = (1, 2, 3)\n {let (a, b, c) = ~p\n {match true {true -> a; false -> b}} := {c := c + 1\n 4}}\n p}',
    'reading a sibling of the owner of a lens that a call returned': `${first}{let p = ((1, 2), 3)\n {let (a, b) = ~p\n first(~a) := dup(~b) + 10}\n p}`,
    'writing a sibling while a computed lens is bound to a name':
        '{let p = (1, 2, 3)\n {let (a, b, c) = ~p\n {let f = ~{match true {true -> a; false -> b}}\n c := c + 1\n f := 10}}\n p}',
    'a joined lens used while another is open':
        '{let x = 1\n let y = 2\n let z = 0\n let w = 0\n {match true {true -> x; false -> y}} := {{match false {true -> z; false -> w}} := 9\n 5}\n (x, y, z, w)}',
    'writing what a temporary lens holds before the lens is made':
        '{let s = 0\n {lens v <- {s := 7\n 1}\n s := s + v} := 4\n s}',
    'a temporary lens beside an unrelated read':
        '{let s = 100\n let t = 1\n {lens v <- 1\n s := s + v} := dup(~t)\n (s, t)}',
};

const rejection = (source: string): string | undefined => {
    try {
        checkSource(source);
    } catch (error) {
        return (error as CompileError).code;
    }
    return undefined;
};

describe('what may happen before a lens is used', () => {
    for (const [name, source, code] of rejected)
        it(`rejects ${name}`, () => expect(rejection(source)).toBe(code));

    for (const [name, source] of Object.entries(allowed))
        it(`allows ${name}`, () => {
            expect(normalize(runJs(compileLinear(source)))).toEqual(
                normalize(executeTypedProgram(checkSource(source))),
            );
        });

    // The lowering relies on typed IR itself, not only on the checker: moving a copy of an
    // owner between a joined lens and its use makes verified IR invalid.
    it('has a typed verifier that guards the owners of a joined lens', () => {
        const source =
            '{let x = 1\n let y = 2\n {match true {true -> x; false -> y}} := 5\n let c = dup(~y)\n (c, x, y)}';
        const program = structuredClone(checkSource(source)) as TypedProgram;
        const blocks = (b: IRBlock): IRBlock[] => [
            b,
            ...b.instructions.flatMap((i) => nestedBlocks(i).flatMap(blocks)),
        ];
        const all = program.units.flatMap((u) => blocks(u.entry));
        const copies = (i: Instruction) =>
            i.op === 'global' && i.instance.definition === 'native/dup';
        const from = all.find((b) => b.instructions.some(copies))!;
        const into = all.find((b) => b.instructions.some((i) => i.op === 'swap'))!;
        const at = from.instructions.findIndex(copies);
        // The global, the lens on `y` and the call, which then go before the swap.
        const moved = from.instructions.splice(at - 1, 3);
        expect(moved.map((i) => i.op).sort()).toEqual(['acquire', 'call', 'global']);
        into.instructions.splice(
            into.instructions.findIndex((i) => i.op === 'swap'),
            0,
            ...moved,
        );
        expect(() => verifyTypedProgram(program)).toThrow(/owner changed|Undefined|borrowed/);
    });
});

/**
 * One read is legal that the lowering cannot place. An arm of a lens-valued `case` may
 * leave a computed loan open, in a scope whose lens focuses something else. The loan's
 * storage is put back with the lens, but typed IR protects only what the lens focuses, so
 * it may be used in between. The joined `back` is made at the `case`, and holds that
 * storage already. Making it later would take a second `match`, so such a program is
 * rejected. One that leaves the storage alone runs.
 */
describe('storage held only by a loan that an arm of a joined lens leaves open', () => {
    const program = (held: string, rhs: string) => `{
    let a = 1
    let b = 2
    let w = 3
    {match true {
        true -> {
            let m = ~${held}
            w
        }
        false -> w
    }} := ${rhs}
    (a, b, w)
}`;
    const places = '(a, b)',
        temporary = '{lens v <- 1\n a := a + v}';
    for (const [name, source] of Object.entries({
        'reading a place of a loan over places': program(places, 'dup(~a)'),
        'writing a place of a loan over places': program(places, '{a := 100\n 5}'),
        'reading what the cleanup of a loaned temporary lens holds': program(temporary, 'dup(~a)'),
        'writing what the cleanup of a loaned temporary lens holds': program(
            temporary,
            '{a := 100\n 5}',
        ),
    }))
        it(`is legal, and rejected: ${name}`, () => {
            expect(() => executeTypedProgram(checkSource(source))).not.toThrow();
            expect(() => compileLinear(source)).toThrow(
                'does not support early access to what an open loan',
            );
        });

    for (const [name, source] of Object.entries({
        'a loan over places': program(places, '10'),
        'a loaned temporary lens': program(temporary, '10'),
        'a direct loan, which holds nothing': program('a', '{a := 100\n 5}'),
    }))
        it(`runs when nothing uses it early: ${name}`, () => {
            expect(normalize(runJs(compileLinear(source)))).toEqual(
                normalize(executeTypedProgram(checkSource(source))),
            );
        });
});

/**
 * A cleanup cannot throw, so one that prints catches the error. Nothing can catch yet: a
 * `try` that ends a cleanup is lowered as its body, as one that ends an entry is.
 */
describe('a temporary lens whose cleanup prints', () => {
    const logged = (name: string) => `{lens v <- ${name}
 try { print("done \${v}") } catch { _ -> () }}`;
    const programs: Record<string, string> = {
        'used once': `{\n let s = ${logged('1')} := 2\n s\n}`,
        'never written': `{\n {\n let f = ~${logged('1')}\n ()\n }\n 3\n}`,
        'around one another': `fn temp(n) ~${logged('n')}\n{\n let a = temp(1) := {temp(2) := 3\n 4}\n a\n}`,
        'in a joined lens': `fn pick(c) ~{match c {true -> ${logged('1')}; false -> ${logged('2')}}}\n{\n pick(true) := 10\n pick(false) := 20\n ()\n}`,
        'as two arguments': `fn both(~a, ~b) {\n a := 10\n b := 20\n ()\n}\nfn temp(n) ~${logged('n')}\nboth(~temp(1), ~temp(2))`,
    };
    for (const [name, source] of Object.entries(programs))
        it(`prints as the reference does: ${name}`, () => {
            const reference = referenceRun(checkSource(source));
            let output = '';
            const result = runJs(compileLinear(source), { stdout: (text) => (output += text) });
            expect(reference.output).toContain('done');
            expect(output).toBe(reference.output);
            expect(normalize(result)).toEqual(normalize(reference.result));
        });
});
