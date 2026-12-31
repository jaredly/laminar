/**
 * What a body may do with a read-only lens (`~A` in dual mode): read and copy through it, and
 * nothing else. Each rejection is checked by its exact code, and each way to write or move
 * through a place that the language has has a program of its own.
 */
import { describe, expect, it } from 'bun:test';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { checkSource } from './backend/checked-source.ts';

const dual = (body: string) => `${body}\n`;

/** The first diagnostic a program gets, or `ok`. */
function outcome(
    source: string,
    mode: 'dual' | 'pure' = 'dual',
): { code: string; message: string } {
    try {
        checkSource(source, { pure: mode === 'pure' });
        return { code: 'ok', message: '' };
    } catch (error) {
        const found = (error as { diagnostics?: { code: string; message: string }[] }).diagnostics;
        if (!found?.length) throw error;
        return { code: found[0]!.code, message: found[0]!.message };
    }
}

const run = (source: string) => executeTypedProgram(checkSource(source)) as unknown;

describe('what a read-only lens may do', () => {
    const accepted: [string, string][] = [
        [
            'step and draw, as a game loop',
            `fn step(mut ~s: mut ~Int) { s = s + 1 }
fn draw(~s: ~Int) { dup(~s) }
fn go() { let mut s = 1
  step(~s)
  draw(~s) }`,
        ],
        [
            'copies of elements and the size of a vector',
            `fn at(~v: ~Vector(Int)) { dup(~v[0]) + Vector.size(~v) }
fn go() { let mut v = [:1, 2:]
  at(~v) }`,
        ],
        [
            'copies of fields',
            `fn at(~r: ~{a: Int, b: Int}) { dup(~r.a) + dup(~r.b) }
fn go() { let mut r = {a: 1, b: 2}
  at(~r) }`,
        ],
        [
            'forwarding to another read-only parameter',
            `fn inner(~s: ~Int) { dup(~s) }
fn outer(~s: ~Int) { inner(~s) }
fn go() { let mut s = 1
  outer(~s) }`,
        ],
        [
            'a read-only projection passed on',
            `fn draw(~s: ~Int) { dup(~s) }
fn f(~r: ~{a: Int}) { draw(~r.a) }
fn g(~v: ~Vector(Int)) { draw(~v[0]) }`,
        ],
        [
            'a writable lens weakened at the call',
            `fn draw(~s: ~Int) { dup(~s) }
fn f(mut ~r: mut ~{a: Int}) { draw(~r.a) + dup(~r.a) }`,
        ],
        [
            'an alias',
            `fn f(~s: ~Int) { let a = ~s
  dup(~a) }`,
        ],
        [
            'a destructured pair',
            `fn f(~p: ~(Int, Int)) { let (a, b) = ~p
  dup(~a) + dup(~b) }`,
        ],
        ['a parameter pattern', 'fn f(~(a, b): ~(Int, Int)) { dup(~a) + dup(~b) }'],
        [
            'a borrowed match of a constructor',
            `fn f(~o: ~Option(Int)) { match ~o { Some(v) -> dup(~v)
  None -> 0 } }`,
        ],
        [
            'a borrowed match of a list, recursively',
            `fn sum(~xs: ~List(Int)) { match ~xs { [h, ...t] -> dup(~h) + sum(~t)
  [] -> 0 } }`,
        ],
        [
            'a copy that is then written',
            `fn f(~s: ~Int) { let mut y = dup(~s)
  y = y + 1
  y }`,
        ],
        [
            'a qualified method that only reads',
            `type T = {a: Int}
impl T { fn get(~c: ~T) { dup(~c.a) } }
fn f(~r: ~T) { T.get(~r) }`,
        ],
        [
            'a lens result of a read-only parameter, as a read-only lens',
            `fn pick(~a: ~Int, ~b: ~Int) ~b
fn f() { let mut x = 1
  let mut y = 2
  dup(~pick(~x, ~y)) }`,
        ],
        ['a read-only lens in a try', 'fn f(~s: ~Int) { try { dup(~s) } catch { _ -> 0 } }'],
        [
            'a writable parameter still writes',
            `fn f(mut ~r: mut ~{a: Int}) { r.a = 1
  let x = ~r
  x.a := 2 }`,
        ],
    ];
    for (const [name, body] of accepted)
        it(`accepts ${name}`, () => {
            expect(outcome(dual(body))).toEqual({ code: 'ok', message: '' });
        });

    it('reads without changing the owner', () => {
        expect(
            run(
                dual(`fn step(mut ~s: mut ~Int) { s = s + 1 }
fn draw(~s: ~Int) { dup(~s) * 10 }
{ let mut s = 1
  step(~s)
  let seen = draw(~s)
  (seen, dup(~s)) }`),
            ),
        ).toEqual([20, 2]);
    });
});

describe('writing through a read-only lens', () => {
    const rejected: [string, string][] = [
        ['assigning to it', 'fn f(~s: ~Int) { s := 1 }'],
        ['assigning to a field', 'fn f(~r: ~{a: Int}) { r.a := 1 }'],
        ['assigning to an element', 'fn f(~v: ~Vector(Int)) { v[0] := 1 }'],
        [
            'assigning through an alias',
            `fn f(~s: ~Int) { let a = ~s
  a := 1 }`,
        ],
        [
            'assigning through an alias of a field',
            `fn f(~r: ~{a: Int}) { let a = ~r.a
  a := 1 }`,
        ],
        [
            'assigning to a part of a destructured pair',
            `fn f(~p: ~(Int, Int)) { let (a, b) = ~p
  a := 1 }`,
        ],
        ['assigning to a part of a parameter pattern', 'fn f(~(a, b): ~(Int, Int)) { a := 1 }'],
        [
            'assigning to what a borrowed match names',
            `fn f(~o: ~Option(Int)) { match ~o { Some(v) -> v := 1
  None -> () } }`,
        ],
        [
            'assigning to what a borrowed list match names',
            `fn f(~xs: ~List(Int)) { match ~xs { [h, ...t] -> h := 1
  [] -> () } }`,
        ],
        [
            'assigning through the lens a read-only function gives',
            `fn first(~(x, y): ~(Int, Int)) ~x
fn f(~p: ~(Int, Int)) { let a = ~first(~p)
  a := 1 }`,
        ],
        [
            'assigning through a computed alias of a tuple lens',
            `fn f(~p: ~(Int, Int)) { let (a, b) = ~p
  let q = ~(a, b)
  q := (1, 2) }`,
        ],
        [
            'assigning through a constructor lens',
            `fn f(~o: ~Option(Int)) { let q = ~Some(o)
  q := Some(1) }`,
        ],
        [
            'a computed lens that cleans up through it',
            `fn f(~s: ~Int) { let l = ~{lens v <- 1
  s := v }
  0 }`,
        ],
    ];
    for (const [name, body] of rejected)
        it(`rejects ${name}`, () => {
            const found = outcome(dual(body));
            expect(found.code).toBe('readonly-lens-write');
        });

    it('names the lens and says how to allow it', () => {
        const found = outcome(dual('fn draw(~state: ~Int) { state := 1 }'));
        expect(found.message).toContain('`state`');
        expect(found.message).toContain('read-only');
        expect(found.message).toContain('`mut ~`');
    });

    it('names the lens a part belongs to', () => {
        const found = outcome(dual('fn f(~r: ~{a: Int}) { r.a := 1 }'));
        expect(found.message).toContain('`r.a`');
        expect(found.message).toContain('`r` is a read-only lens');
    });
});

describe('moving out of a read-only lens', () => {
    // Strings throughout: a number would only be copied out of the lens.
    const rejected: [string, string][] = [
        ['reading it by name', 'fn f(~s: ~String) { s + "a" }'],
        ['reading a field by name', 'fn f(~r: ~{a: String}) { r.a }'],
        [
            'binding it by name',
            `fn f(~s: ~String) { let y = s
  0 }`,
        ],
        [
            'matching it as a value',
            `fn f(~s: ~String) { match s { "a" -> 1
  _ -> 2 } }`,
        ],
        ['interpolating it', 'fn f(~s: ~String) { "${s}" }'],
        ['throwing it', 'fn f(~s: ~String) { throw s }'],
        [
            'passing it to a function by value',
            `fn g(x: String) { 0 }
fn f(~s: ~String) { g(s) }`,
        ],
        [
            'returning what a borrowed match names',
            `fn f(~o: ~Option(String)) { match ~o { Some(v) -> v
  None -> "a" } }`,
        ],
        ['spreading it into an update', 'fn f(~r: ~{a: Int, b: String}) { {...r, a: 1} }'],
        [
            'calling a method that takes the receiver by value',
            `type T = {a: String}
impl T { fn get(self) { self.a } }
fn f(~r: ~T) { r.get() }`,
        ],
        [
            'handing it to an effect injection',
            `fn f(~s: ~String) {
    inject log = s
    0
}`,
        ],
        ['using it as the value of a try', 'fn f(~s: ~String) { try { s } catch { _ -> "a" } }'],
        ['calling a function it holds', 'fn f(~g) { g(1) }'],
    ];
    for (const [name, body] of rejected)
        it(`rejects ${name}`, () => {
            const found = outcome(dual(body));
            expect(found.code).toBe('readonly-lens-write');
            expect(found.message).toContain('move out of');
        });

    it('says to copy it', () => {
        expect(outcome(dual('fn f(~s: ~String) { s + "a" }')).message).toContain('dup(~');
    });
});

describe('capturing a read-only lens', () => {
    it('rejects a closure that borrows it', () => {
        const found = outcome(
            dual(`fn f(~s: ~Int) { let h = fn () { dup(~s) }
  0 }`),
        );
        expect(found.code).toBe('borrowed-capture');
    });

    it('rejects a closure that captures a part of it by value', () => {
        const found = outcome(
            dual(`fn f(~s: ~Int) { let h = fn () { s }
  0 }`),
        );
        expect(found.code).toBe('borrowed-capture');
        expect(found.message).toContain('read-only');
    });
});

describe('passing a read-only lens where it may be written', () => {
    const step = 'fn step(mut ~s: mut ~Int) { s := 1 }\n';
    const rejected: [string, string][] = [
        ['to a writable parameter', `${step}fn f(~s: ~Int) { step(~s) }`],
        [
            'to an owned parameter',
            `fn take(own ~s: own ~Int) { () }
fn f(~s: ~Int) { take(~s) }`,
        ],
        ['a field of it', `${step}fn f(~r: ~{a: Int}) { step(~r.a) }`],
        ['an element of it', `${step}fn f(~v: ~Vector(Int)) { step(~v[0]) }`],
        [
            'an alias of it',
            `${step}fn f(~r: ~Int) { let a = ~r
  step(~a) }`,
        ],
        [
            'a part of a destructured pair',
            `${step}fn f(~p: ~(Int, Int)) { let (a, b) = ~p
  step(~b) }`,
        ],
        [
            'what a borrowed match names',
            `${step}fn f(~o: ~Option(Int)) { match ~o { Some(v) -> step(~v)
  None -> () } }`,
        ],
        [
            'the lens a read-only function gives',
            `fn first(~(x, y): ~(Int, Int)) ~x
${step}fn f() { let mut p = (1, 2)
  step(~first(~p)) }`,
        ],
        [
            'as the receiver of a qualified method',
            `type T = {a: Int}
impl T { fn bump(mut ~c: mut ~T) { c.a := 1 } }
fn f(~r: ~T) { T.bump(~r) }`,
        ],
        [
            'to a local function that writes',
            'fn f(~s: ~Int) { let w = fn (mut ~t: mut ~Int) { t := 1 }\n  w(~s) }',
        ],
        ['to `fst`, which gives a writable lens', 'fn f(~p: ~(Int, Int)) { dup(~fst(~p)) }'],
        ['to `Vector.swapElements`', 'fn f(~v: ~Vector(Int)) { Vector.swapElements(~v, 0, 1) }'],
        [
            'to `Vector.slice`, which gives a writable lens',
            'fn f(~v: ~Vector(Int)) { dup(~Vector.slice(~v, 0, 1)) }',
        ],
    ];
    for (const [name, body] of rejected)
        it(`rejects ${name}`, () => {
            const found = outcome(dual(body));
            expect(found.code).toBe('lens-access-mismatch');
            expect(found.message).toContain('read-only');
        });

    it('names the lens and the parameter that must change', () => {
        const found = outcome(dual(`${step}fn f(~r: ~{a: Int}) { step(~r.a) }`));
        expect(found.message).toContain('`r.a`');
        expect(found.message).toContain('Declare `r` `mut ~`');
    });

    it('rejects returning a lens of a read-only parameter as a writable one', () => {
        const found = outcome(dual('fn pick(mut ~a: mut ~Int, ~b: ~Int) ~b'));
        expect(found.code).toBe('lens-access-mismatch');
    });

    it('rejects a lens parameter that two read-only views of one place overlap', () => {
        const found = outcome(
            dual(`fn two(~a: ~Int, ~b: ~Int) { dup(~a) + dup(~b) }
fn f(~s: ~Int) { two(~s, ~s) }`),
        );
        expect(found.code).toBe('alias-conflict');
    });
});

describe('where a read-only lens comes from', () => {
    // What a lens of a shared value may do is in test/shared-lenses.test.ts.
    it('takes a shared value where a reader does, and not where a writer does', () => {
        const draw = 'fn draw(~s: ~Int) { dup(~s) }\n';
        const step = 'fn step(mut ~s: mut ~Int) { s = s + 1 }\n';
        const local = (name: string) => `fn f() { let x = 1\n  ${name}(~x) }`;
        expect(outcome(dual(`${draw}fn f(x: Int) { draw(~x) }`)).code).toBe('ok');
        expect(outcome(dual(draw + local('draw'))).code).toBe('ok');
        expect(outcome(dual(`${step}fn f(x: Int) { step(~x) }`)).code).toBe('plain-lens');
        expect(outcome(dual(step + local('step'))).code).toBe('plain-lens');
    });
});

describe('pure mode', () => {
    it('keeps `~` writable', () => {
        expect(
            outcome(
                `fn bump(~s) { s = s + 1 }
fn go() { let s = 1
  bump(~s)
  s }`,
                'pure',
            ),
        ).toEqual({ code: 'ok', message: '' });
    });
});

describe('what a borrowed match lends', () => {
    it('lends the owner it names and no more of the scrutinee', () => {
        // The scrutinee of a user-written match is checked as written, whatever it nests.
        for (const scrutinee of ['(s, 1)', 'id(s)', '{ s }', '"${s}"'])
            expect(
                outcome(
                    dual(`fn id(x: String) { x }
fn f(~s: ~String) { match ${scrutinee} { _ -> 0 } }`),
                ),
            ).toMatchObject({ code: 'readonly-lens-write' });
    });

    it('still refuses to move the owner out from inside an arm', () => {
        const found = outcome(
            dual(`fn f(~o: ~Option(Int)) { match ~o { Some(v) -> { let y = o
  0 }
  None -> 0 } }`),
        );
        expect(found.code).toBe('readonly-lens-write');
    });
});
