import { isTypeDecl } from '../src/frontend/ast.ts';
import { describe, expect, it } from 'bun:test';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import type { Decl, FlatItem } from '../src/frontend/ast.ts';
import { firstCode } from './backend/checked-source.ts';
import { Checker } from '../src/frontend/check.ts';
import { TypeDiagnostic, printScheme } from '../src/frontend/types.ts';
import { legacyTaskSelection, needsLegacyTaskBindings } from './platforms/test-host.ts';

/** The scheme of the last definition or expression. */
const scheme = (source: string) => {
    const checker = new Checker(
        undefined,
        undefined,
        undefined,
        needsLegacyTaskBindings(source) ? legacyTaskSelection() : undefined,
    );
    let declaration: Decl | undefined,
        last = '';
    for (const node of readLines(source).nodes) {
        const parsed = grammar.parse<FlatItem>('FileItem', node);
        if (parsed.type === 'failure') throw new Error(`Parse failed: ${source}`);
        const item = parsed.value;
        if (item.type === 'decl') declaration = item;
        else if (isTypeDecl(item)) checker.addType(item);
        else {
            const checked = checker.check(item, declaration);
            declaration = undefined;
            last = printScheme(checked.scheme);
            if (item.type === 'fn' && item.name) checker.publish(checked);
        }
    }
    return last;
};
const code = (source: string) => {
    try {
        scheme(source);
    } catch (e) {
        if (e instanceof TypeDiagnostic) return e.code;
        throw e;
    }
    return 'accepted';
};

const errors = 'alias HttpError = [NotFound(Int), Unauthorized(String)]\n';
const both = '[NotFound(Int), Unauthorized(String)]';

describe('throws: signatures', () => {
    it.each([
        [`${errors}f :: (Int) ={HttpError}> Int\nfn f(x) { x }`, `(Int) ={${both}, ![]}> Int`],
        ['f :: (Int) ={}> Int\nfn f(x) { x }', '(Int) ={![]}> Int'],
        ['f :: (Int) ={[]}> Int\nfn f(x) { x }', '(Int) ={![]}> Int'],
        // A row only the signature's own arrow mentions brings nothing.
        ['f :: (Int) ={[Timeout, ...r]}> Int\nfn f(x) { x }', '(Int) ={[Timeout], ![]}> Int'],
    ])('%s', (source, expected) => expect(scheme(source)).toBe(expected));

    it('lists needs and errors together', () => {
        const source = `${errors}alias Clock = {now: () => Int}\nf :: (Int) ={Clock, HttpError}> Int\nfn f(x) { x + #now() }`;
        expect(scheme(source)).toBe(`(Int) ={now: () ={!e}> Int, ...a, ${both}, !e}> Int`);
    });
    it('merges unions, which may share no case', () => {
        expect(scheme(`${errors}f :: () ={HttpError, [Gone]}> Int\nfn f() { 1 }`)).toBe(
            '() ={[Gone, NotFound(Int), Unauthorized(String)], ![]}> Int',
        );
        expect(code(`${errors}f :: () ={HttpError, [NotFound]}> Int\nfn f() { 1 }`)).toBe(
            'duplicate-case',
        );
        expect(code('f :: () ={[...a], [...b]}> Int\nfn f() { 1 }')).toBe('invalid-needs');
    });
});

describe('throws: calls', () => {
    it('adds what a callee throws to what its caller does', () => {
        expect(scheme('f :: (() ={[A]}> Int) => Int\nfn f(g) { g() }')).toBe(
            '(() ={[A], !e}> Int) ={[A], !e}> Int',
        );
    });
    it('lets a caller throw more than what it calls', () => {
        const source = 'f :: (() ={[A]}> Int, () ={[B]}> Int) => Int\nfn f(g, h) { g() + h() }';
        expect(scheme(source)).toBe(
            '(() ={[A], !e}> Int, () ={[B], !f}> Int) ={[A, B], ![...e, ...f]}> Int',
        );
    });
    it('holds a body to the errors its signature lists', () => {
        expect(code('f :: (() ={[A]}> Int) ={}> Int\nfn f(g) { g() }')).toBe('undeclared-throw');
        expect(code('f :: (() ={[A]}> Int) ={[A, B]}> Int\nfn f(g) { g() }')).toBe('accepted');
    });
    it('catches nothing at the top of the program', () => {
        expect(code('f :: () ={[A]}> Int\nfn f() { 1 }\nf()')).toBe('uncaught-error');
    });
    it('passes a definition that throws less where more may be thrown', () => {
        const apply = 'apply :: (() ={[A, B]}> Int) => Int\nfn apply(g) { 1 }\n';
        expect(code(`${apply}fn one() { 1 }\nfn go() { apply(one) }`)).toBe('accepted');
        expect(code(`${apply}two :: () ={[A]}> Int\nfn two() { 1 }\nfn go() { apply(two) }`)).toBe(
            'accepted',
        );
    });
});

describe('throws: printed types', () => {
    it.each([
        // A lone variable links what is needed and what is thrown.
        [
            'f :: (() ={e}> a) ={e}> a\nfn f(g) { g() }',
            '(() ={a, !e}> b) ={a, !e}> b where Copyable(b)',
        ],
        // The callback may need anything, and throws nothing.
        [
            'f :: (() ={e, []}> a) ={e}> a\nfn f(g) { g() }',
            '(() ={a, [], !e}> b) ={a, !e}> b where Copyable(b)',
        ],
        [
            'f :: (() ={e, [...x]}> a) ={e, [A, ...x]}> a\nfn f(g) { g() }',
            '(() ={a, [...b], !e}> c) ={a, [A, ...b], !e}> c where Copyable(c)',
        ],
    ])('%s', (source, expected) => {
        expect(scheme(source)).toBe(expected);
        // What is printed means the same when it is written. `where` clauses do not parse.
        const [name, definition] = ['f', source.slice(source.indexOf('\n') + 1)];
        const [written] = expected.split(' where ');
        expect(scheme(`${name} :: ${written}\n${definition}`)).toBe(expected);
    });
});

const example = `${errors}someFn :: (Int) ={HttpError}> Int
fn someFn(input) {
    if input < 12 { throw NotFound(23) } else { () }
    15
}
`;
const handled = `try {
    someFn(5)
} catch {
    NotFound(value) -> 10
    Unauthorized(value) -> 14
}`;
/** A function that throws `A` or `B`. */
const two = `fn two(n) {
    if n < 1 { throw A } else { throw B }
}
`;

describe('throws: throw', () => {
    it.each([
        ['fn f() { throw A }', '() ={[A], ![]}> mut a'],
        [
            'fn f(x) { if x { throw NotFound(23) } else { 1 } }',
            '(Bool) ={[NotFound(Int)], ![]}> mut Int',
        ],
        [
            'fn f(x, y) {\n if x { throw A } else { () }\n if y { throw B("no") } else { 2 }\n }',
            '(Bool, Bool) ={[A, B(String)], ![]}> mut Int',
        ],
        // Creating a closure throws nothing: calling it does.
        ['fn f() { fn () { throw A } }', '() ={![]}> mut () ={[A], ![]}> mut a'],
        ['fn f(g) { g() }\nfn go() { f(fn () { throw A }) }', '() ={[A], ![]}> mut a'],
    ])('%s', (source, expected) => expect(scheme(source)).toBe(expected));

    it('takes a union held in a variable', () => {
        const source = 'f :: ([A, B]) => Int\nfn f(e) { throw e }';
        expect(code(source)).toBe('accepted');
        expect(scheme('fn f(e) { throw e }')).toBe(
            '([...a]) ={[...a], ![]}> mut b where Copyable(a)',
        );
    });
    it('takes only structural unions', () => {
        expect(code('fn f() { throw 1 }')).toBe('throw-not-union');
        expect(code('type E = [Gone]\nfn f() { throw E.Gone }')).toBe('throw-not-union');
        expect(code('type E = [Gone]\nfn f() { throw Gone }')).toBe('accepted');
        expect(code('type E = [Gone]\nfn f() { throw Failed(Gone) }')).toBe('accepted');
    });
    it('gives one name one payload', () => {
        expect(code('fn f(x) { if x { throw A(1) } else { throw A("a") } }')).toBe('type-mismatch');
    });
    it('holds a body to its signature', () => {
        expect(code('f :: () ={[A]}> Int\nfn f() { throw B }')).toBe('undeclared-throw');
        expect(code('f :: () ={}> Int\nfn f() { throw B }')).toBe('undeclared-throw');
        expect(code('f :: () => Int\nfn f() { throw B }')).toBe('accepted');
    });
    it('reserves the three words', () => {
        expect(code('fn f(throw) { 1 }')).toBe('reserved-word');
        expect(code('fn catch() { 1 }')).toBe('reserved-word');
    });
});

describe('throws: try and catch', () => {
    it('checks the example at the top of the plan', () => {
        expect(scheme(`${example}${handled}`)).toBe('Int');
    });
    it('knows without a signature that Unauthorized is never thrown', () => {
        const unsigned = example.replace(/someFn ::.*\n/, '');
        expect(code(`${unsigned}${handled}`)).toBe('unreachable-catch');
    });
    it('rejects a call that nothing catches', () => {
        expect(code(`${example}someFn(5)`)).toBe('uncaught-error');
        expect(code('throw A')).toBe('uncaught-error');
    });
    it('throws on what no arm matches', () => {
        const source = `${two}fn f(n) {
    try {
        two(n)
    } catch {
        A -> 0
    }
}`;
        expect(scheme(source)).toBe('(Int) ={[B], ![]}> mut Int');
    });
    it('keeps a case that an arm only takes sometimes', () => {
        const source = `fn f(x) {
    try {
        if x { throw A(1) } else { 2 }
    } catch {
        A(1) -> 0
    }
}`;
        expect(scheme(source)).toBe('(Bool) ={[A(Int)], ![]}> mut Int');
    });
    it('narrows a `...rest` arm and rethrows it', () => {
        const source = `${two}fn f(n) {
    try {
        two(n)
    } catch {
        A -> 0
        ...rest -> throw rest
    }
}`;
        expect(scheme(source)).toBe('(Int) ={[B], ![]}> mut Int');
    });
    it('catches everything with a catch-all', () => {
        expect(scheme(`${two}fn f(n) {\n try { two(n) } catch {\n _ -> 0\n }\n }`)).toBe(
            '(Int) ={![]}> mut Int',
        );
    });
    it('sends a throw in an arm outward', () => {
        const source = `fn f() {
    try {
        throw A
    } catch {
        A -> throw B
    }
}`;
        expect(scheme(source)).toBe('() ={[B], ![]}> mut a');
    });
    it('catches what a callback throws, and passes on the rest', () => {
        const source = `fn safe(g) {
    try {
        g()
    } catch {
        A -> 0
    }
}
`;
        expect(scheme(source)).toBe('(() ={a, [A, ...b], !e}> mut Int) ={a, [...b], !e}> mut Int');
        expect(scheme(`${source}fn go() { safe(fn () { throw B }) }`)).toBe(
            '() ={[B], ![]}> mut Int',
        );
        expect(scheme(`${source}safe(fn () { 1 })`)).toBe('Int');
    });
    it('joins the types of the body and the arms', () => {
        expect(code('try { if true { throw A } else { 1 } } catch {\n A -> "no"\n }')).toBe(
            'type-mismatch',
        );
    });
    it('cannot throw from the cleanup of a lens', () => {
        const source = `fn held(n) ~{
    lens x <- n
    throw A
}`;
        expect(code(source)).toBe('throw-in-cleanup');
    });
});

const conn = `type linear Conn = Int
fn finish(mut c) {
    match c {
        Conn.(_) -> ()
    }
}
fn mightThrow(n) { if n < 1 { throw Bad } else { () } }
fn parse(mut n) {
    match n {
        [] -> { throw Bad }
        mut [h, ...t] -> [h, ...t]
    }
}
`;
// `parse` takes a list, which a read moves: a number would only be copied.
const rule = (source: string) => code(`${conn}${source}`);

describe('throws: lenses that end are ended', () => {
    it('rejects a hole in a borrowed lens parameter', () => {
        expect(rule('fn update(mut ~x) { x := parse(x) }')).toBe('unrestored-lens-on-throw');
    });
    it('accepts it once the lens is full whenever a throw can happen', () => {
        expect(
            rule('fn update(mut ~x) {\n let mut next = parse(dup(~x))\n x := next\n ()\n }'),
        ).toBe('accepted');
    });
    it('requires a callback that would find a hole to throw nothing', () => {
        const source = 'fn mapInPlace(mut ~x, mut f) { x := f(x)\n () }';
        expect(scheme(`${conn}fn mapInPlace(mut ~x, f) { x = f(x) }`)).toMatch(
            /\(mut a\) =\{c, \[\], !e\}> mut b\) =\{c, !e\}>/,
        );
        expect(
            rule(
                `${source}\nfn go() {\n let mut n = [1]\n mapInPlace(~n, fn (mut v) { parse(v) })\n }`,
            ),
        ).toBe('throws-mismatch');
    });
    it('lets a signature leave such a callback open to throwing nothing only', () => {
        const signed = (arrow: string) =>
            code(
                `mapInPlace :: (mut ~a, (mut a) ${arrow} mut a) ={e}> ()\nfn mapInPlace(mut ~x, f) {\n x := f(x)\n () }`,
            );
        expect(signed('={e}>')).toBe('unrestored-lens-on-throw');
        expect(signed('={e, []}>')).toBe('accepted');
    });
    it('lets a callback signed to throw nothing use any dependency', () => {
        const source = `alias Clock = {now: () => Int}
m :: (mut ~Int, (mut Int) ={e, []}> mut Int) ={e}> ()
fn m(mut ~x, f) {
    x := f(x)
    ()
}
fn go() {
    let mut n = 1
    m(~n, CALLBACK)
    n
}`;
        const passing = (callback: string) => code(source.replace('CALLBACK', callback));
        expect(passing('fn (mut v) { v + #now() }')).toBe('accepted');
        expect(passing('fn (mut v) { throw Bad }')).toBe('throws-mismatch');
    });
    it('checks the same hole inside a `try` that catches everything', () => {
        // `x` outlives the `try`, so the arm may fill it.
        expect(
            rule(
                'fn f(mut ~x) {\n try { x := parse(x)\n () } catch {\n Bad -> { x := [0]\n () }\n }\n }',
            ),
        ).toBe('accepted');
        // Left empty by the arm, it is empty when the function returns.
        expect(
            rule('fn f(mut ~x) {\n try { x := parse(x)\n () } catch {\n Bad -> ()\n }\n }'),
        ).not.toBe('accepted');
        // A borrow made inside the `try` would end on the way out.
        expect(
            rule(
                'fn f() {\n let mut a = [1]\n try {\n let b = ~a\n b := parse(b)\n ()\n } catch {\n Bad -> ()\n }\n }',
            ),
        ).toBe('unrestored-lens-on-throw');
    });
    it('rebuilds a borrowed match on the way out', () => {
        const source = `fn f(mut ~pair, n) {
    match ~pair {
        (a, b) -> {
            mightThrow(n)
            a := 1
            ()
        }
    }
}`;
        expect(rule(source)).toBe('accepted');
        const hole = `type Box = List(Int)
fn f(mut ~box) {
    match ~box {
        Box.(n) -> {
            n := parse(n)
            ()
        }
    }
}`;
        expect(rule(hole)).toBe('unrestored-lens-on-throw');
    });
    it('rules out the throw before it narrows a lens that may change type', () => {
        const apply = 'fn apply(f, mut ~p) ~f(~p)';
        // The callback must throw nothing, and may still hand back a lens of another type.
        expect(scheme(apply)).toBe(
            '((arg1: mut a/b) ={c, [], !e}> mut d/e!f borrows [arg1], arg2: mut a/b) ={c, !e}> mut d/e!f borrows [arg2]',
        );
    });
    it('ends a captured lens at the type its holder expects', () => {
        const source = (rest: string) => `fn f(own ~c, n) {
    let mut task = fn () {
        mightThrow(n)
        ${rest}
    }
    task()
}`;
        expect(rule(source('()'))).toBe('accepted');
        expect(rule(source('c := "${dup(~c) + 1}"\n ()'))).toBe('unrestored-lens-on-throw');
    });
    it('keeps the caller’s storage at one type', () => {
        const source = `fn f(mut ~x, n) {
    mightThrow(n)
    x := "\${dup(~x) + 1}"
    ()
}`;
        expect(rule(source)).toBe('unrestored-lens-on-throw');
    });
});

describe('throws: nothing linear is lost', () => {
    it('rejects a linear value live where a call throws', () => {
        expect(rule('fn f(n) {\n let mut c = Conn.(1)\n mightThrow(n)\n finish(c)\n }')).toBe(
            'linear-live-at-throw',
        );
        expect(rule('fn f(mut c) {\n finish(c)\n throw Bad\n }')).toBe('accepted');
    });
    it('rejects a linear temporary', () => {
        expect(rule('fn f(n) { (Conn.(1), mightThrow(n)) }')).toBe('linear-live-at-throw');
        expect(rule('fn g(mut c, n) { finish(c) }\nfn f(mut n) { g(Conn.(1), parse(n)) }')).toBe(
            'linear-live-at-throw',
        );
    });
    it('leaves a value already given away to the callee', () => {
        expect(
            rule('fn g(mut c, n) {\n finish(c)\n mightThrow(n)\n }\nfn f(n) { g(Conn.(1), n) }'),
        ).toBe('accepted');
    });
    it('lets the arms finish what the body did not', () => {
        const body = (arm: string) => `fn f(n) {
    let mut c = Conn.(1)
    try {
        mightThrow(n)
        finish(c)
    } catch {
        _ -> ${arm}
    }
}`;
        expect(rule(body('finish(c)'))).toBe('accepted');
        expect(rule(body('()'))).toBe('linear-unconsumed');
    });
    it('rejects a value one throw leaves and another took', () => {
        const source = `fn f(n) {
    let mut c = Conn.(1)
    try {
        mightThrow(n)
        finish(c)
        mightThrow(n)
    } catch {
        _ -> ()
    }
}`;
        expect(rule(source)).toBe('linear-live-at-throw');
    });
});

describe('throws: generic functions', () => {
    const after = 'fn after(mut value, f) {\n f()\n value\n }\n';
    it('requires a generic value held across a call to be droppable', () => {
        expect(scheme(after)).toBe(
            '(mut a, () ={b, !e}> mut c) ={b, !e}> mut a where Droppable(c), Droppable(a)',
        );
    });
    it('says what to write to hold a linear value', () => {
        expect(rule(`${after}fn go() { finish(after(Conn.(1), fn () { () })) }`)).toBe(
            'linear-live-at-throw',
        );
        const strict = `after :: (mut a, () ={e, []}> ()) ={e}> mut a\n${after}`;
        expect(rule(`${strict}fn go() { finish(after(Conn.(1), fn () { () })) }`)).toBe('accepted');
        expect(rule(`${strict}fn go() { finish(after(Conn.(1), fn () { throw Bad })) }`)).toBe(
            'throws-mismatch',
        );
    });
    it('does not think a function that throws nothing might, because it recurses', () => {
        expect(
            scheme('fn count(value, n) {\n if n < 1 { value } else { count(value, n - 1) }\n }'),
        ).not.toContain('Droppable');
        expect(
            rule(
                'fn spin(n) {\n let mut c = Conn.(1)\n if n < 1 { finish(c) } else {\n spin(n - 1)\n finish(c)\n }\n }',
            ),
        ).toBe('accepted');
    });
    it('adds no bound where nothing is held', () => {
        expect(scheme('fn run(f) { f() }')).not.toContain('where');
    });
    it('does not promise to call a closure that a throw could skip', () => {
        const source = `fn run(mut f, g) {
    g()
    f()
}
fn go() {
    let mut c = Conn.(1)
    run(fn () { finish(c) }, fn () { () })
}`;
        expect(rule(source)).toBe('linear-unconsumed');
    });
});

describe('throws: tasks', () => {
    it('cannot be detached if they may throw, as nothing could catch it', () => {
        expect(firstCode('fn go() { Task.detach(~async (fn () { throw A })()) }')).toBe(
            'type-mismatch',
        );
        expect(
            firstCode(
                'fn go() { Task.detach(~async (fn () { try { throw A } catch {\n A -> ()\n } })()) }',
            ),
        ).toBe('accepted');
    });
});

const message = (source: string) => {
    try {
        scheme(source);
    } catch (e) {
        if (e instanceof TypeDiagnostic) return e.message;
        throw e;
    }
    return 'accepted';
};

describe('throws: a catch around a recursive call', () => {
    const looped = `fn f(n) {
    try {
        if n > 0 { f(n - 1) } else { 1 }
    } catch {
        A -> 0
    }
}
`;
    const hint = 'A may be listed only because `f` catches it around a call of itself';
    it.each([
        ['at the top level', 'f(1)'],
        ['through a caller', 'fn g() { f(1) }\ng()'],
        ['under a signature', 'g :: () ={[]}> Int\nfn g() { f(1) }'],
    ])('says why the error is listed %s', (_, use) => {
        expect(message(looped + use)).toContain(hint);
    });
    it('says nothing of an error that is thrown, or that a signature lists', () => {
        const thrown = `fn f(n) {
    if n > 0 {
        try { f(n - 1) } catch {
            A -> 0
        }
    } else { throw A }
}
f(1)`;
        expect(message(thrown)).not.toContain('may be listed');
        expect(message(`f :: (Int) ={[A]}> Int\n${looped}f(1)`)).not.toContain('may be listed');
        expect(message('fn h(n) { if n > 0 { throw A } else { 1 } }\nh(1)')).not.toContain(
            'may be listed',
        );
    });
    const mixed = `fn f(n) {
    try {
        if n > 5 { throw B } else { () }
        if n > 0 { f(n - 1) } else { throw A }
    } catch {
        A -> 0
    }
}`;
    it('suggests a signature where the two cannot be told apart', () => {
        expect(code(mixed)).toBe('throws-lacks');
        expect(message(mixed)).toContain('a signature that lists what `f` throws fixes that');
        expect(code(`f :: (Int) ={[B]}> Int\n${mixed}`)).toBe('accepted');
    });
});

describe('throws: a callback that must throw nothing says why', () => {
    const mapInPlace = 'fn mapInPlace(mut ~x, mut f) {\n    x := f(x)\n    ()\n}\n';
    const given = (callee: string) =>
        `fn go() {\n    let mut n = [1]\n    ${callee}(~n, fn (mut v) { match v { [] -> { throw Big }\n mut [h, ...t] -> [h, ...t] } })\n}`;
    it('after a lens that would be left empty', () => {
        expect(message(mapInPlace + given('mapInPlace'))).toContain(
            '`mapInPlace` requires a function it is given to throw nothing: `x` is empty',
        );
    });
    it('through a function that passes its own parameter on', () => {
        const wrap = 'fn wrap(mut ~y, mut g) { mapInPlace(~y, g) }\n';
        expect(message(mapInPlace + wrap + given('wrap'))).toContain(
            '`wrap` requires a function it is given to throw nothing: in `mapInPlace`, `x` is empty',
        );
    });
    it('for a detached task', () => {
        const later = 'fn later(f) {\n    Task.detach(~async f())\n}\n';
        expect(firstCode(`${later}later(fn () { throw Big })`)).toBe('throws-mismatch');
        expect(firstCode(`${later}later(fn () { sleep(1) })`)).toBe('accepted');
    });
    it('for the cleanup of a lens', () => {
        const held = 'fn held(f, mut n) ~{\n    lens x <- n\n    f()\n}\n';
        const use = 'fn go() {\n    let mut a = ~held(fn () { throw Big }, 1)\n    dup(~a)\n}';
        expect(message(held + use)).toContain('it is called in the cleanup of a lens');
    });
    it('adds nothing where a signature is what says so', () => {
        const quiet = 'quiet :: (() ={[]}> ()) => ()\nfn quiet(f) { f() }\n';
        expect(message(`${quiet}quiet(fn () { throw Big })`)).not.toContain('requires a function');
    });
});

describe('throws: declared unions', () => {
    it('takes what a function it holds throws as a parameter, alone', () => {
        expect(code('type Job(x) = [Job(() ={[...x], ![]}> Int)]\n1')).toBe('accepted');
        expect(code('type Job(x) = [Job(() ={[Extra, ...x], ![]}> Int)]\n1')).toBe(
            'open-throws-in-union',
        );
    });
});
