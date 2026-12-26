// Stages 2 to 4 of docs/done/deferred-type-errors-plan.md: what fails to check traps where it
// is reached, signed definitions that cannot be partly checked are published as trapping stubs,
// and what has no interface poisons its users. Compiled backends run when selected, as in the corpus
// (`LAMINAR_BACKENDS=reference,linear,native,go,ts`); the reference always runs.
import { describe, expect, it, spyOn } from 'bun:test';
import { executionEnabled, runsAsync, selectedBackends, whereAsync } from './backend/backends.ts';
import { detectTarget } from '../src/backend/host.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';
import { buildAndRun } from '../src/backends/c/build.ts';
import { buildAndRunGo } from '../src/backends/go/build.ts';
import { runJs } from '../src/backends/js/emit.ts';
import { buildTs } from '../src/backends/ts/build.ts';
import { runTests, checkTests } from './backend/checked-source.ts';
import {
    CompileError,
    analyzeProgram,
    checkSource,
    checkSourceWithItems,
    compileLibrary,
    compileLinear,
    compileLinearWithDiagnostics,
    compileProgram,
    compileSource,
    compileTs,
    startsTasks,
} from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { Checker } from '../src/frontend/check.ts';

import { MemoryModuleHost } from '../src/modules.ts';

type Case = {
    source: string;
    /** Codes of the retained diagnostics, in order. */
    diagnostics: string[];
    /** The code of the trap the program reaches, if it reaches one. */
    trap?: string;
    /** What it prints before it ends. */
    output?: string;
    /** Definitions that have no interface, so the program holds nothing under their names. */
    absent?: string[];
    /** The linear backend has no dependencies. */
    linear?: false;
    /** C has no tasks. */
    native?: false;
};

const bad = `bad :: (mut Int) => mut Int
fn bad(mut x) { "no" }
`;
const badNullary = `bad :: () ={x: Int}> mut Int
fn bad() { "no" }
`;
/** A mutual group in which only `odd` is wrong. */
const parity = `even :: (mut Int) => mut Bool
fn even(mut n) {
    match !n {
        0 -> true
        _ -> odd(n - 1)
    }
}
odd :: (mut Int) => mut Bool
fn odd(mut n) {
    match !n {
        0 -> "x"
        _ -> even(n - 1)
    }
}
`;
const mismatch = ['type-mismatch'];

const cases: Record<string, Case> = {
    'unused broken function': { source: `${bad}1`, diagnostics: mismatch },
    'called broken function': {
        source: `${bad}bad(1)`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'arguments run before the stub traps': {
        source: `${bad}fn arg() {
    try { print("arg") } catch { _ -> () }
    1
}
bad(arg())`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
        output: 'arg\n',
    },
    'function value that is never called': {
        source: `${bad}fn get() { bad }
{
    let mut f = get()
    3
}`,
        diagnostics: mismatch,
    },
    'function value that is called': {
        source: `${bad}fn use(mut f) { f(1) }
use(bad)`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'broken higher-order function': {
        source: `bad :: (mut (mut Int) => mut Int) => mut Int
fn bad(mut f) { "no" }
fn inc(mut x) { x + 1 }
bad(inc)`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'refutable parameters are not inspected': {
        source: `bad :: (mut (Int, Int)) => mut Int
fn bad(mut (a, b)) { "no" }
bad((1, 2))`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'unused generic': {
        source: `bad :: (mut a, mut b) => mut a\nfn bad(mut x, mut y) { y }\n1`,
        diagnostics: mismatch,
    },
    'called generic at two types': {
        source: `bad :: (mut a) => mut a
fn bad(mut x) { 1 + true }
fn go() {
    match false {
        true -> {
            let mut s = bad("s")
            bad(1)
        }
        false -> 2
    }
}
go()`,
        diagnostics: mismatch,
    },
    'declared throws': {
        source: `bad :: (mut Int) ={[Boom]}> mut Int
fn bad(mut x) { "no" }
fn go() {
    try { bad(1) } catch { Boom -> 2 }
}
go()`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'declared needs, held by a caller with more': {
        source: `${badNullary}fn use(mut f) { #y + f() }
fn go() {
    inject x = 1
    inject y = 2
    use(bad)
}
go()`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
        linear: false,
    },
    'lens argument': {
        source: `bad :: (mut ~String) => mut Int
fn bad(mut ~x) { "no" }
fn go() {
    let mut a = "a"
    bad(~a)
}
go()`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'lens result': {
        source: `bad :: (mut ~String) => mut ~String
fn bad(mut ~x) { ~{ let mut y = 1 + true
    x } }
fn go() {
    let mut a = "a"
    {
        let m = ~bad(~a)
        m := "z"
        ()
    }
    a
}
go()`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'self recursion': {
        source: `f :: (mut Int) => mut Int
fn f(mut n) {
    match !n {
        0 -> "x"
        _ -> f(n - 1)
    }
}
f(1)`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'valid member of a recursive group': {
        source: `${parity}even(0)`,
        diagnostics: mismatch,
    },
    'broken member of a recursive group': {
        source: `${parity}even(1)`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
};

type Trapped = { message: string; source: { file: string; span: { start: number } } };

const stdoutOf = (work: () => void) => {
    try {
        work();
        return undefined;
    } catch (error) {
        return error as { code?: string; diagnostic?: { code: string }; message: string };
    }
};

function inProcess(run: (stdout: (text: string) => void) => void, expected: Case) {
    let output = '';
    const error = stdoutOf(() => run((text) => (output += text)));
    expect(error?.diagnostic?.code ?? error?.code).toBe(expected.trap);
    expect(output).toBe(expected.output ?? '');
}

// Stage 3: what has no interface is poisoned, and whatever uses it recovers.
const inferred = `fn bad() { 1 + true }
`;
const badType = `type Bad = Missing
`;
const missing: Record<string, Case> = {
    'unused inferred definition': {
        source: `${inferred}1`,
        diagnostics: mismatch,
        absent: ['bad'],
    },
    'called inferred definition': {
        source: `${inferred}bad()`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
        absent: ['bad'],
    },
    'poison reaches the users of the users': {
        source: `${inferred}fn user() { bad() }
fn other() { user() }
fn fine() { 2 }
fine()`,
        diagnostics: mismatch,
        absent: ['bad', 'user', 'other'],
    },
    'signed user of a poisoned definition is a stub': {
        source: `${inferred}user :: () => mut Int
fn user() { bad() }
fn go() {
    match false {
        true -> user()
        false -> 3
    }
}
go()`,
        diagnostics: mismatch,
        absent: ['bad'],
    },
    'calling that stub reports the original cause': {
        source: `${inferred}user :: () => mut Int
fn user() { bad() }
user()`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'recursive group without signatures': {
        source: `fn ping(mut n) {
    match !n {
        0 -> 1 + true
        _ -> pong(n - 1)
    }
}
fn pong(mut n) { ping(n) }
2`,
        diagnostics: mismatch,
        absent: ['ping', 'pong'],
    },
    'recursive group with one signature': {
        source: `ping :: (mut Int) => mut Int
fn ping(mut n) {
    match !n {
        0 -> 1 + true
        _ -> pong(n - 1)
    }
}
fn pong(mut n) { ping(n) }
ping(1)`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'unused failed type': { source: `${badType}1`, diagnostics: ['unknown-type'] },
    'definitions that mention a failed type': {
        source: `${badType}type Holds = Bad
fn make(mut x) { Bad.(x) }
take :: (mut Holds) => mut Int
fn take(mut x) { 1 }
body :: () => mut Int
fn body() {
    let mut x = Bad.(1)
    2
}
fn fine() { 4 }
fine()`,
        diagnostics: ['unknown-type'],
        absent: ['make', 'take'],
    },
    'entry that uses a failed type': {
        source: `${badType}Bad.(1)`,
        diagnostics: ['unknown-type'],
        trap: 'unknown-type',
    },
    'unknown type in a signature': {
        source: `bad :: (mut Nope) => mut Int\nfn bad(mut x) { 1 }\nbad(1)`,
        diagnostics: ['unknown-type'],
        trap: 'unknown-type',
        absent: ['bad'],
    },
    'signature of the wrong arity': {
        source: `bad :: (mut Int) => mut Int\nfn bad(mut x, mut y) { 1 }\n1`,
        diagnostics: ['arity-mismatch'],
        absent: ['bad'],
    },
    'duplicate definition, unused': {
        source: `fn a() { 1 }\nfn a() { 2 }\n3`,
        diagnostics: ['duplicate-definition'],
        absent: ['a'],
    },
    'duplicate definition, used before the second': {
        source: `a :: () => mut Int\nfn a() { 1 }\nfn use() { a() }\na :: () => mut Int\nfn a() { 2 }\nuse()`,
        diagnostics: ['duplicate-definition'],
        trap: 'duplicate-definition',
        absent: ['a', 'use'],
    },
    'a definition named as a builtin': {
        source: `fn fst(mut x) { x }\n1`,
        diagnostics: ['duplicate-definition'],
    },
    'failing entry expression': {
        source: `1 + true`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'unknown name in the entry': {
        source: `nothing(1)`,
        diagnostics: ['unbound-name'],
        trap: 'unbound-name',
    },
    'member of an impl that is refused': {
        source: `type T = Int
impl T {
    const Big = 1
    fn two() { 2 }
}
T.two()`,
        diagnostics: ['constant-name'],
    },
    'refused zero-argument function that is used': {
        source: `fn f() { 1 }\nfn c() { f() + true }\nc()`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
        absent: ['c'],
    },
};
Object.assign(cases, missing);

/** Stage 4: only the expression that is wrong traps. */
const say = `fn say(mut s) {
    try { print(s) } catch { _ -> () }
}
`;
const dual = `type linear Tok = Int
${say}fn close(mut t) {
    let Tok.(_) = t
    ()
}
`;
const unbound = ['unbound-name'];
const expressions: Record<string, Case> = {
    'valid arm of a broken function': {
        source: `${say}pick :: (mut Bool) => mut String
fn pick(mut b) { if b { "ok" } else { 1 } }
say(pick(true))`,
        diagnostics: mismatch,
        output: 'ok\n',
    },
    'invalid arm after a valid prefix': {
        source: `${say}pick :: (mut Bool) => mut String
fn pick(mut b) {
    say("pre")
    if b { "ok" } else { 1 }
}
{
    say(pick(true))
    say(pick(false))
}`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
        output: 'pre\nok\npre\n',
    },
    'the arm that disagrees with the signature, not the one before it': {
        source: `${say}pick :: (mut Bool) => mut String
fn pick(mut b) { if b { 1 } else { "ok" } }
say(pick(false))`,
        diagnostics: mismatch,
        output: 'ok\n',
    },
    'unsigned function with a bad arm': {
        source: `${say}fn pick(mut b) { if b { 1 } else { missing } }
say("\${pick(true)}")
pick(false)`,
        diagnostics: unbound,
        trap: 'unbound-name',
        output: '1\n',
    },
    'generic function with a bad arm': {
        source: `${say}pick :: (mut Bool, mut a) => mut a
fn pick(mut b, mut x) { if b { x } else { missing } }
say(pick(true, "g"))
say("\${pick(true, 2)}")`,
        diagnostics: unbound,
        output: 'g\n2\n',
    },
    'operands of an invalid operator are not evaluated': {
        source: `${say}fn arg() {
    say("arg")
    1
}
fn f() {
    say("pre")
    arg() + "x"
    say("post")
}
f()`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
        output: 'pre\n',
    },
    'operands before an invalid one are evaluated': {
        source: `${say}fn arg(mut s) {
    say(s)
    1
}
fn two(mut a, mut b) { () }
fn f() {
    two(arg("first"), missing)
    say("post")
}
f()`,
        diagnostics: unbound,
        trap: 'unbound-name',
        output: 'first\n',
    },
    'bad condition': {
        source: `${say}fn f() {
    say("pre")
    if 1 { say("a") } else { say("b") }
}
f()`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
        output: 'pre\n',
    },
    'prefix of a top-level expression': {
        source: `${say}say("one")
{
    say("two")
    missing
    say("never")
}`,
        diagnostics: unbound,
        trap: 'unbound-name',
        output: 'one\ntwo\n',
    },
    'closure is made, and traps only when called': {
        source: `${say}fn f(mut b) {
    let mut g = fn () {
        say("in g")
        1 + "x"
        ()
    }
    say("made")
    if b { g() } else { () }
    say("done")
}
{
    f(false)
    f(true)
}`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
        output: 'made\ndone\nmade\nin g\n',
    },
    'use of a poisoned definition in one arm': {
        source: `${say}fn broke() { missing }
fn f(mut b) {
    if b {
        broke()
        ()
    } else { say("good") }
}
{
    f(false)
    f(true)
}`,
        diagnostics: unbound,
        trap: 'unbound-name',
        output: 'good\n',
    },
    'closure that captures a poisoned definition': {
        source: `${say}fn broke() { missing }
fn f() {
    let mut g = fn () { broke() }
    say("made")
    g()
    ()
}
f()`,
        diagnostics: unbound,
        trap: 'unbound-name',
        output: 'made\n',
    },
    'try body that traps after throwing': {
        source: `${say}fn risky() { throw Boom }
fn f() {
    try {
        say("t")
        risky()
        missing
    } catch { Boom -> say("caught") }
}
f()`,
        diagnostics: unbound,
        output: 't\ncaught\n',
    },
    'trap is not caught, and the catch needs nothing thrown': {
        source: `${say}fn f() {
    try {
        say("t")
        missing
    } catch { Boom -> say("caught") }
}
f()`,
        diagnostics: unbound,
        trap: 'unbound-name',
        output: 't\n',
    },
    'invalid catch arm': {
        source: `${say}fn f(mut b) {
    try {
        if b { throw Boom }
        say("fine")
    } catch {
        Boom -> {
            say("caught")
            1 + "x"
            ()
        }
    }
}
{
    f(false)
    f(true)
}`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
        output: 'fine\ncaught\n',
    },
    'mutual group keeps what is valid': {
        source: `${say}${parity}if even(2) { say("two") }
odd(0)`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
        output: 'two\n',
    },
    'separate mistakes are all reported': {
        source: `f :: (mut Bool) => mut Int
fn f(mut b) { if b { 1 + "x" } else { 2 + true } }
1`,
        diagnostics: ['type-mismatch', 'type-mismatch'],
    },
    'setup of a temporary lens': {
        source: `${say}{
    say("pre")
    let f = ~{lens v <- 1 + "x"
        say("restore") }
    say("no")
}`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
        output: 'pre\n',
        linear: false,
    },
    'restore body of a temporary lens': {
        source: `${say}fn use(mut ~x) {
    say("use")
    x := 3
}
{
    say("pre")
    use(~{lens v <- 1
        say("restore")
        1 + "x"
        () })
    say("no")
}`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
        output: 'pre\nuse\nrestore\n',
    },
    'value used after it moved': {
        source: `${say}fn eat(mut v) { () }
fn f() {
    let mut v = [1, 2]
    eat(v)
    say("between")
    eat(v)
}
f()`,
        diagnostics: ['use-after-move'],
        trap: 'use-after-move',
        output: 'between\n',
        linear: false,
    },
    'linear value that one arm leaves behind': {
        source: `${dual}fn f(b) {
    say("pre")
    let mut r = Tok.(1)
    if b { close(r) } else { say("leak") }
    say("post")
}
f(true)`,
        diagnostics: ['linear-unconsumed'],
        trap: 'linear-unconsumed',
        output: 'pre\n',
        linear: false,
    },
    'linear value never consumed in one arm': {
        source: `${dual}fn f(b) {
    say("pre")
    if b {
        let mut r = Tok.(1)
        say("in")
    } else { say("ok") }
}
{
    f(false)
    f(true)
}`,
        diagnostics: ['linear-unconsumed'],
        trap: 'linear-unconsumed',
        output: 'pre\nok\npre\n',
        linear: false,
    },
    'arm that traps leaves nothing for the join': {
        source: `${dual}f :: (mut Tok, Bool) => ()
fn f(mut t, b) { if b { close(t) } else { missing } }
{
    f(Tok.(1), true)
    say("one")
    f(Tok.(1), false)
}`,
        diagnostics: unbound,
        trap: 'unbound-name',
        output: 'one\n',
        linear: false,
    },
};
const color = `type Color = [Red, Green(Int), Blue]
fn pick(mut c) {
    match c {
        Color.Red -> 1
        mut Color.Green(n) -> n
        Color.Blue -> missing
    }
}
`;
Object.assign(expressions, {
    'match arms on a nominal union that are not taken': {
        source: `${color}pick(Color.Red) + pick(Color.Green(2))`,
        diagnostics: unbound,
    },
    'match arm on a nominal union that is reached': {
        source: `${say}${color}{
    say("one")
    pick(Color.Blue)
}`,
        diagnostics: unbound,
        trap: 'unbound-name',
        output: 'one\n',
    },
    'error reached inside a task': {
        source: `${dual}{
    let ch = chanNew()
    Task.detach(~async (fn () {
        say("task")
        try { chanSend(ch, missing) } catch { _ -> say("caught") }
    })())
    let mut x = chanRecv(ch)
    say("got")
    0
}`,
        diagnostics: unbound,
        trap: 'unbound-name',
        output: 'task\n',
        linear: false,
        native: false,
    },
} satisfies Record<string, Case>);
Object.assign(cases, expressions);

describe('expression recovery', () => {
    const defer = (source: string) => checkSourceWithItems(source, { typeErrors: 'defer' });

    it('traps at the span of the expression, keeping the rest of the definition', () => {
        const source = `fn f(mut b) { if b { 1 } else { 2 + "x" } }
f(true)`;
        const { program, diagnostics } = defer(source);
        const traps = JSON.stringify(program).match(/"op":"trap"/g);
        expect(traps).toHaveLength(1);
        expect(diagnostics[0]!.primary!.span.start).toBeGreaterThanOrEqual(source.indexOf('2 +'));
    });

    it('poisons an unsigned function that only a trap could give a result', () => {
        const { program } = defer(`fn f() { missing }
fn g(mut x) {
    print(x)
    missing
}
1`);
        expect(JSON.stringify(program)).not.toMatch(/definition\/[fg]"/);
    });

    it('reports one mistake once, however many uses it has', () => {
        const { diagnostics } = defer(`fn broke() { missing }
fn a(mut b) { if b { broke() } else { 1 } }
fn c(mut b) { if b { broke() } else { 2 } }
1`);
        expect(diagnostics.map((d) => d.code)).toEqual(unbound);
    });

    it('keeps its own mistake when a function that uses poison is poisoned too', () => {
        const { diagnostics } = defer(`fn broke() { missing }
fn f() {
    let mut x = other
    broke()
}
1`);
        expect(diagnostics).toHaveLength(2);
    });

    it('checks a function that uses poison for its own mistakes', () => {
        const { diagnostics } = defer(`fn broke() { missing }
f :: (mut Bool) => mut Int
fn f(mut b) { if b { broke() } else { 1 + "x" } }
1`);
        expect(diagnostics.map((d) => d.code)).toEqual(['unbound-name', 'type-mismatch']);
    });

    it('keeps a failed attempt out of what is checked after it', () => {
        const valid = `fn id(mut x) { x }
fn use() { id(1) }
use()`;
        const broken = `fn id(mut x) { x }
fn bad(mut b) { if b { id("s") + 1 } else { 0 } }
fn use() { id(1) }
use()`;
        const names = (source: string) =>
            defer(source)
                .items.filter((i) => i.name !== 'bad')
                .map((i) => i.type);
        expect(names(broken)).toEqual(names(valid));
    });

    it('does not guess past parse errors', () => {
        expect(() => defer('fn f( {')).toThrow(CompileError);
    });

    it('recovers inside a test, which fails only where it is reached', () => {
        const results = checkTests(
            `test "prefix" {
    let mut a = 1
    a + "x"
}
test "untaken" { if false { missing } }`,
            { typeErrors: 'defer' },
        );
        const traps = results.map((result) => {
            if (!('program' in result)) throw new Error('Expected a test');
            try {
                executeTypedProgram(result.program);
                return false;
            } catch {
                return true;
            }
        });
        expect(traps).toEqual([true, false]);
        for (const result of results)
            if ('program' in result)
                for (const target of [detectTarget('native'), goTarget('test')])
                    compileProgram(result.program, '', { target });
    });

    it('reports a trap inside a module in the file that has it', () => {
        const { program } = checkSourceWithItems('import Lib\nLib.fine(false)', {
            typeErrors: 'defer',
            host: new MemoryModuleHost({
                '/app/Lib.lm': `type Lib = Int
impl Lib {
    fn fine(mut b) { if b { missing } else { 2 } }
}`,
            }),
            source: { id: '/app/main.lm', path: '/app/main.lm' },
        });
        expect(JSON.stringify(program)).toContain('"file":"/app/Lib.lm"');
        executeTypedProgram(program);
    });
});

describe('signed stubs', () => {
    for (const [name, expected] of Object.entries(cases)) {
        describe(name, () => {
            it('is rejected by strict checking', () => {
                expect(() => checkSourceWithItems(expected.source)).toThrow(CompileError);
            });
            it('runs in the reference evaluator', () => {
                const checked = checkSourceWithItems(expected.source, { typeErrors: 'defer' });
                expect(checked.diagnostics.map((d) => d.code)).toEqual(expected.diagnostics);
                for (const name of expected.absent ?? [])
                    expect(JSON.stringify(checked.program)).not.toContain(`/definition/${name}"`);
                inProcess((stdout) => executeTypedProgram(checked.program, { stdout }), expected);
            });
            it.skipIf(expected.linear === false)('runs in the linear backend', () => {
                const compiled = compileLinearWithDiagnostics(expected.source, {
                    typeErrors: 'defer',
                });
                expect(compiled.diagnostics.map((d) => d.code)).toEqual(expected.diagnostics);
                inProcess((stdout) => runJs(compiled.program, { stdout }), expected);
            });
            const compiled = (target: ReturnType<typeof detectTarget>) =>
                compileSource(expected.source, { target, typeErrors: 'defer' });
            // Its C is not tried, so only Go and TypeScript have to run tasks for it.
            const tasks = startsTasks(expected.source);
            it('emits C and Go', async () => {
                const targets = [
                    ...(expected.native === false ? [] : [detectTarget('native')]),
                    goTarget('test'),
                ];
                const emit = () => {
                    for (const target of targets)
                        expect(compiled(target).diagnostics.map((d) => d.code)).toEqual(
                            expected.diagnostics,
                        );
                };
                await (tasks ? whereAsync('go', emit) : emit());
            });
            const native = async (work: Promise<unknown>) => {
                if (!expected.trap) await work;
                else await expect(work).rejects.toThrow(`laminar trap [${expected.trap}]`);
            };
            for (const [level, build] of [
                ['with sanitizers', { sanitize: true }],
                ['optimized', { optimize: true }],
            ] as const)
                it.skipIf(!executionEnabled('native') || expected.native === false)(
                    `runs natively ${level}`,
                    () => {
                        const target = detectTarget('native');
                        return native(
                            buildAndRun(compiled(target).code, {
                                compiler: 'clang',
                                target,
                                ...build,
                            }),
                        );
                    },
                    90_000,
                );
            it.skipIf(!executionEnabled('go') || (tasks && !runsAsync('go')))(
                'runs as Go',
                () => native(buildAndRunGo(compiled(goTarget('test')).code)),
                90_000,
            );
        });
    }

    it.skipIf(!selectedBackends().includes('ts')).each(['default', 'exact'] as const)(
        'runs as TypeScript with %s integers',
        (ints) => {
            const runnable = Object.values(cases).filter(
                (c) => runsAsync('ts') || !startsTasks(c.source),
            );
            const samples = runnable.map((c, i) => ({
                name: `case${i}`,
                source: compileTs(checkSourceWithItems(c.source, { typeErrors: 'defer' }).program, {
                    ints,
                }).code,
            }));
            const build = buildTs(samples, ['bun']);
            try {
                expect(build.runs.map((r) => (r.result as { trap?: string })?.trap)).toEqual(
                    runnable.map((c) => c.trap),
                );
            } finally {
                build.cleanup();
            }
        },
        180_000,
    );

    it('keeps dual-mode ownership contracts', () => {
        const source = `type linear Token = Int
bad :: (mut Token) => Int
fn bad(mut t) { "no" }
shared :: (a) => a
fn shared(x) { 1 + true }
fn go() { bad(Token.(1)) }
go()`;
        const checked = checkSourceWithItems(source, { typeErrors: 'defer' });
        expect(checked.diagnostics.map((d) => d.code)).toEqual(['type-mismatch', 'type-mismatch']);
        inProcess((stdout) => executeTypedProgram(checked.program, { stdout }), {
            source,
            diagnostics: [],
            trap: 'type-mismatch',
        });
        compileSource(source, { target: detectTarget('native'), typeErrors: 'defer' });
    });

    it('reports where the trap came from', () => {
        const { program } = checkSourceWithItems(`${bad}bad(1)`, { typeErrors: 'defer' });
        const error = stdoutOf(() => executeTypedProgram(program)) as unknown as Trapped;
        expect(error.message).toContain('the result of `bad` must be `Int`');
        expect(error.source.span.start).toBe(bad.indexOf('"no"'));
    });

    it('lists each member of a group that is wrong, and describes every item', () => {
        const source = `${parity.replace('0 -> true', '0 -> 1')}1`;
        const checked = checkSourceWithItems(source, { typeErrors: 'defer' });
        expect(checked.diagnostics).toHaveLength(2);
        expect(checked.items.map((i) => [i.name, i.type])).toEqual([
            ['even', '(mut Int) ={![]}> mut Bool'],
            ['odd', '(mut Int) ={![]}> mut Bool'],
            ['entry', 'Int'],
        ]);
    });

    it('does not change how a valid program checks', () => {
        const source = parity.replace('0 -> "x"', '0 -> false') + 'even(3)';
        expect(checkSourceWithItems(source, { typeErrors: 'defer' }).program).toEqual(
            checkSourceWithItems(source).program,
        );
    });

    it('exports a trapping host function for a valid signature', () => {
        const library = compileLibrary(`${bad}1`, {
            target: cTestTarget('test'),
            exports: [{ name: 'bad' }],
            typeErrors: 'defer',
        });
        expect(library.diagnostics.map((d) => d.code)).toEqual(mismatch);
        expect(library.header).toContain('bad');
    });

    it('keeps recovered definitions in test programs, and rejects blocks strict', () => {
        const source = `${bad}test "unrelated" { () }
rejects "type-mismatch" {
    fn other() { 1 + true }
}`;
        const results = checkTests(source, { typeErrors: 'defer' });
        expect(results).toHaveLength(2);
        const [test, rejection] = results;
        expect('program' in test!).toBe(true);
        if ('program' in test!) executeTypedProgram(test.program);
        expect((rejection as { failure?: unknown }).failure).toBeUndefined();
    });
});

describe('a constant that failed to check', () => {
    // Constants are evaluated when the program is compiled, used or not, so a type error in one
    // cannot be left for the run to trap on: reaching it stops the compilation.
    it.each([
        ['unused', `bad :: Int\nconst bad = "no"\n1`],
        ['used', `bad :: Int\nconst bad = "no"\nbad + 1`],
    ])('stops the compilation when it is %s', (_, source) => {
        expect(() => checkSourceWithItems(source)).toThrow(CompileError);
        try {
            checkSourceWithItems(source, { typeErrors: 'defer' });
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            expect((error as CompileError).diagnostics.map((d) => d.code)).toEqual([
                'constant-trap',
            ]);
            return;
        }
        throw Error('The program was compiled');
    });
});

describe('modules', () => {
    const lib = `type Lib = Int
impl Lib {
    broken :: (mut Int) => mut Lib
    fn broken(mut x) { x }
    fn fine(mut x) { x + 1 }
}`;
    const options = () => ({
        host: new MemoryModuleHost({ '/app/Lib.lm': lib }),
        source: { id: '/app/main.lm', path: '/app/main.lm' },
    });

    it('keeps valid exports beside a recovered one', () => {
        const source = 'import Lib\nLib.fine(1)';
        expect(() => checkSourceWithItems(source, options())).toThrow(CompileError);
        const checked = checkSourceWithItems(source, { ...options(), typeErrors: 'defer' });
        expect(checked.diagnostics.map((d) => d.code)).toEqual(mismatch);
        expect(String(executeTypedProgram(checked.program))).toBe('2');
        inProcess(
            (stdout) =>
                runJs(compileLinear(source, { ...options(), typeErrors: 'defer' }), { stdout }),
            { source, diagnostics: [] },
        );
    });

    it('builds test programs that include a recovered import', () => {
        const [test] = checkTests('import Lib\ntest "unrelated" { () }', {
            ...options(),
            typeErrors: 'defer',
        });
        expect('program' in test!).toBe(true);
        if ('program' in test!) executeTypedProgram(test.program);
    });

    it('traps in the imported file, in the names diagnostics use', () => {
        const source = 'import Lib\n{\n    let mut x = Lib.broken(1)\n    2\n}';
        const checked = checkSourceWithItems(source, { ...options(), typeErrors: 'defer' });
        const error = stdoutOf(() => executeTypedProgram(checked.program)) as unknown as Trapped;
        expect(error.message).toBe(checked.diagnostics[0]!.message);
        expect(error.message).not.toContain('@');
        expect(error.source.file).toBe('/app/Lib.lm');
        compileSource(source, {
            ...options(),
            target: detectTarget('native'),
            typeErrors: 'defer',
        });
    });
});

describe('missing interfaces', () => {
    const defer = (source: string) => checkSourceWithItems(source, { typeErrors: 'defer' });
    const run = (program: Parameters<typeof executeTypedProgram>[0]) =>
        stdoutOf(() => executeTypedProgram(program)) as unknown as Trapped | undefined;

    it('traps every recovery beyond the limit of what is reported', () => {
        const broken = Array.from({ length: 30 }, (_, i) => `fn bad${i}() { ${i} + true }\n`);
        const source = `${broken.join('')}bad29()`;
        const checked = defer(source);
        expect(checked.diagnostics).toHaveLength(30);
        const error = run(checked.program)!;
        expect(error.source.span.start).toBe(checked.diagnostics[29]!.primary!.span.start);
        try {
            checkSourceWithItems(source);
        } catch (strict) {
            expect((strict as CompileError).diagnostics).toHaveLength(20);
            expect((strict as CompileError).omitted).toBe(10);
        }
    });

    it('reports what strict checking reports, with no cascade', () => {
        const source = `${inferred}fn user() { bad() }\n${badType}fn make() { Bad.(1) }\nuser()`;
        let strict: readonly string[] = [];
        try {
            checkSourceWithItems(source);
        } catch (error) {
            strict = (error as CompileError).diagnostics.map((d) => d.code);
        }
        expect(strict).toEqual(['type-mismatch', 'unknown-type']);
        expect(defer(source).diagnostics.map((d) => d.code)).toEqual([...strict]);
    });

    it('keeps the effects of the expressions before a trapped one', () => {
        const checked = defer(`fn hi() {
    try { print("hi") } catch { _ -> () }
}
hi()
1 + true`);
        let output = '';
        expect(() =>
            executeTypedProgram(checked.program, { stdout: (text) => (output += text) }),
        ).toThrow('must be');
        expect(output).toBe('hi\n');
    });

    it('describes only what has a type', () => {
        const checked = defer(`${inferred}fn fine() { 1 }\nbad()`);
        expect(checked.items.map((i) => i.name)).toEqual(['fine', 'entry']);
    });

    it('runs independent tests beside broken ones', () => {
        const results = checkTests(
            `${inferred}test "good" { () }
test "broken" { 1 + true }
test "uses poison" { bad() }
test "good" { () }
test "also good" { () }`,
            { typeErrors: 'defer' },
        );
        expect(
            results.map((result) => {
                if (!('program' in result)) throw new Error('Expected a test');
                return [result.name, !run(result.program)?.source];
            }),
        ).toEqual([
            ['good', true],
            ['broken', false],
            ['uses poison', false],
            ['good', false],
            ['also good', true],
        ]);
    });

    it('compiles a trapped test for every target', () => {
        const source = `test "broken" { 1 + true }`;
        const [test] = checkTests(source, { typeErrors: 'defer' });
        if (!test || !('program' in test)) throw new Error('Expected a test');
        for (const target of [detectTarget('native'), goTarget('test')])
            compileProgram(test.program, source, { target });
        compileTs(test.program);
    });

    it('traps a test that was left out before checking', () => {
        const [first, second] = checkTests(
            `const c = 1\ntest "assigns" { c := 2 }\ntest "fine" { () }`,
            { typeErrors: 'defer' },
        );
        expect([first!.name, second!.name]).toEqual(['assigns', 'fine']);
        if ('program' in first!) expect(run(first.program)).toBeDefined();
        if ('program' in second!) expect(run(second.program)?.source).toBeUndefined();
    });
});

describe('missing interfaces between modules', () => {
    const files = {
        '/app/Lib.lm': `type Lib = Int
impl Lib {
    fn broken() { 1 + true }
    fn fine() { 2 }
    take :: (mut Nope) => mut Int
    fn take(mut x) { 1 }
}`,
        '/app/Mid.lm': `import Lib
type Mid = Int
impl Mid {
    fn through() { Lib.broken() }
    fn fine() { Lib.fine() }
}`,
        '/app/Leak.lm': `type Secret = Int
type Leak = Int
impl Leak {
    fn leak() { Secret.(1) }
    fn fine() { 5 }
}`,
        '/app/Hollow.lm': `type Hollow = Missing
impl Hollow {
    fn one() { 1 }
    self :: (mut Hollow) => mut Int
    fn self(mut x) { 1 }
}`,
    };
    const options = () => ({
        host: new MemoryModuleHost(files),
        source: { id: '/app/main.lm', path: '/app/main.lm' },
        typeErrors: 'defer' as const,
    });
    const check = (source: string, codes: string[]) => {
        const checked = checkSourceWithItems(source, options());
        expect(checked.diagnostics.map((d) => d.code)).toEqual(codes);
        return checked.program;
    };
    const value = (source: string, codes: string[]) => {
        expect(String(executeTypedProgram(check(source, codes)))).toBeDefined();
        expect(() => checkSourceWithItems(source, { ...options(), typeErrors: 'strict' })).toThrow(
            CompileError,
        );
        compileSource(source, { ...options(), target: detectTarget('native') });
        return String(executeTypedProgram(check(source, codes)));
    };
    const trap = (source: string, codes: string[], file: string, code = codes[0]) => {
        const program = check(source, codes);
        const error = stdoutOf(() => executeTypedProgram(program)) as unknown as Trapped;
        expect(error.source.file).toBe(file);
        expect(error.message).not.toContain('@');
        compileSource(source, { ...options(), target: detectTarget('native') });
        inProcess((stdout) => runJs(compileLinear(source, options()), { stdout }), {
            source,
            diagnostics: [],
            trap: code,
        });
    };
    const lib = ['type-mismatch', 'unknown-type'];

    it('keeps the valid exports of a file with failed ones', () => {
        expect(value('import Lib\nLib.fine()', lib)).toBe('2');
    });

    it('traps a use of a poisoned export where its cause is', () => {
        trap('import Lib\nLib.broken()', lib, '/app/Lib.lm');
        trap('import Lib exposing [broken]\nbroken()', lib, '/app/Lib.lm');
    });

    it('carries poison through a second module', () => {
        expect(value('import Mid\nMid.fine()', lib)).toBe('2');
        trap('import Mid\nMid.through()', lib, '/app/Lib.lm');
    });

    it('withdraws an export that leaks a private type', () => {
        expect(value('import Leak\nLeak.fine()', ['private-type-leak'])).toBe('5');
        trap('import Leak\nLeak.leak()', ['private-type-leak'], '/app/Leak.lm');
    });

    it('keeps what does not need a failed type', () => {
        expect(value('import Hollow\nHollow.one()', ['unknown-type'])).toBe('1');
        const signed = `import Hollow
f :: (mut Hollow) => mut Int
fn f(mut x) { 1 }
3`;
        expect(value(signed, ['unknown-type'])).toBe('3');
    });

    it('recovers refused imports', () => {
        expect(
            value('import Lib exposing [nothing]\nLib.fine()', [...lib, 'unknown-exposure']),
        ).toBe('2');
        trap(
            'import Lib exposing [nothing]\nnothing()',
            [...lib, 'unknown-exposure'],
            '/app/main.lm',
            'unknown-exposure',
        );
        trap(
            'import Lib\nimport Mid as Lib\nLib.fine()',
            [...lib, 'import-conflict'],
            '/app/main.lm',
            'import-conflict',
        );
        const local = `import Lib exposing [fine]
fn fine() { 9 }
fn other() { 3 }
other()`;
        expect(value(local, [...lib, 'import-conflict'])).toBe('3');
    });

    it('recovers a declaration named as a built-in', () => {
        const source = 'type Int = Bool\n1';
        expect(
            String(executeTypedProgram(check('fn fst(mut x) { x }\n2', ['duplicate-definition']))),
        ).toBe('2');
        expect(checkSourceWithItems(source, options()).diagnostics.map((d) => d.code)).toContain(
            'duplicate-type',
        );
    });

    it('traps a broken test of an imported file, and no other', () => {
        const results = checkTests('import Lib\ntest "mine" { () }', {
            ...options(),
            host: new MemoryModuleHost({
                '/app/Lib.lm': 'type Lib = Int\ntest "theirs" { 1 + true }\n',
            }),
            dependencies: true,
        });
        expect(
            results.map((result) => {
                if (!('program' in result)) throw new Error('Expected a test');
                const trapped = stdoutOf(() => executeTypedProgram(result.program));
                return [result.name, !!(trapped as unknown as Trapped | undefined)?.source];
            }),
        ).toEqual([
            ['theirs', true],
            ['mine', false],
        ]);
    });

    it('exports no host function for a poisoned member', () => {
        expect(() =>
            compileLibrary(`type main = Int\n1`, {
                ...options(),
                target: cTestTarget('test'),
                exports: [{ name: 'nothing' }],
            }),
        ).toThrow(CompileError);
    });
});

// Phase 1 of docs/done/allow-toplevel-errors.md: in defer mode a top-level expression may throw
// beyond the entry's empty row. Checking accepts it, and the reference evaluator runs it as an
// uncaught error that names the case and payload. Strict mode and `rejects` still refuse it.
describe('top-level uncaught errors', () => {
    const source = `type Gone = [Gone]
fn f() { throw Gone }
f()`;
    const payload = `type Failed = [Failed(Int)]
fn f() { throw Failed(2) }
f()`;

    it('strict checking rejects a top-level throw with uncaught-error', () => {
        let failure: CompileError | undefined;
        try {
            checkSourceWithItems(source);
        } catch (error) {
            failure = error as CompileError;
        }
        expect(failure).toBeInstanceOf(CompileError);
        expect(failure!.diagnostics.map((d) => d.code)).toEqual(['uncaught-error']);
        expect(failure!.diagnostics[0]!.message).toBe('Nothing catches Gone, thrown here');
        const codes = (work: () => unknown) => {
            try {
                work();
            } catch (error) {
                return (error as CompileError).diagnostics.map((d) => d.code);
            }
            return [];
        };
        expect(codes(() => checkSource(source))).toEqual(['uncaught-error']);
        expect(codes(() => checkSourceWithItems(source, { typeErrors: 'strict' }))).toEqual([
            'uncaught-error',
        ]);
    });

    it('defer accepts a top-level throw, which aborts the run when reached', () => {
        const checked = checkSourceWithItems(source, { typeErrors: 'defer' });
        expect(checked.diagnostics).toEqual([]);
        const error = stdoutOf(() => executeTypedProgram(checked.program));
        expect(error?.code).toBe('uncaught-error');
        expect(error?.message).toBe('Gone');
    });

    it('names the payload of an uncaught case', () => {
        const checked = checkSourceWithItems(payload, { typeErrors: 'defer' });
        expect(checked.diagnostics).toEqual([]);
        const error = stdoutOf(() => executeTypedProgram(checked.program));
        expect(error?.code).toBe('uncaught-error');
        expect(error?.message).toBe('Failed(2)');
    });

    it('still reports other deferred type errors beside an accepted throw', () => {
        const checked = checkSourceWithItems(
            `type Gone = [Gone]
fn f() { throw Gone }
fn bad() { 1 + true }
f()`,
            { typeErrors: 'defer' },
        );
        expect(checked.diagnostics.map((d) => d.code)).toEqual(['type-mismatch']);
        const error = stdoutOf(() => executeTypedProgram(checked.program));
        expect(error?.code).toBe('uncaught-error');
        expect(error?.message).toBe('Gone');
    });

    it('a caught top-level throw still works and runs', () => {
        const checked = checkSourceWithItems(
            `type E = [Gone]
fn f() { throw Gone }
try { f() } catch { Gone -> 0 }`,
            { typeErrors: 'defer' },
        );
        expect(checked.diagnostics).toEqual([]);
        expect(String(executeTypedProgram(checked.program))).toBe('0');
    });

    it('a rejects block still rejects an uncaught top-level throw', () => {
        const [rejection] = checkTests(
            `rejects "uncaught-error" {
    type E = [Gone]
    fn f() { throw Gone }
    f()
}`,
            { typeErrors: 'defer' },
        );
        expect((rejection as { failure?: unknown }).failure).toBeUndefined();
    });

    it('a test body that throws is a failing test, not a compile error', () => {
        const reports = runTests(
            `type E = [Gone]
test "throws" { throw Gone }`,
            { typeErrors: 'defer' },
        );
        expect(reports.map((report) => report.failure?.code)).toEqual(['uncaught-error']);
    });

    it('a definition that throws still infers its throws row', () => {
        const checked = checkSourceWithItems(
            `type E = [Gone]
fn f() { throw Gone }
1`,
            { typeErrors: 'defer' },
        );
        expect(checked.diagnostics).toEqual([]);
        expect(checked.items.find((item) => item.name === 'f')?.throws).toEqual([
            { name: 'Gone', type: 'Gone' },
        ]);
    });

    it('reports an uncaught error after the output before it', () => {
        const checked = checkSourceWithItems(
            `fn say(mut s) {
    try { print(s) } catch { _ -> () }
}
type E = [Failed(Int)]
fn f() { throw Failed(2) }
say("before")
f()`,
            { typeErrors: 'defer' },
        );
        expect(checked.diagnostics).toEqual([]);
        let output = '';
        const error = stdoutOf(() =>
            executeTypedProgram(checked.program, { stdout: (text) => (output += text) }),
        );
        expect(output).toBe('before\n');
        expect(error?.code).toBe('uncaught-error');
        expect(error?.message).toBe('Failed(2)');
    });
});

describe('what still blocks emission', () => {
    const defer = (source: string) => () => checkSourceWithItems(source, { typeErrors: 'defer' });
    const code = (work: () => unknown) => {
        try {
            work();
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            return (error as CompileError).diagnostics.map((d) => d.code);
        }
        return [];
    };

    it('parse and import failures', () => {
        expect(code(defer(`${bad}1 +`))).toContain('syntax');
        expect(code(defer(`import Missing\n${bad}1`))).toEqual(['import-loader-required']);
        expect(
            code(() =>
                checkSourceWithItems('import Missing\n1', {
                    typeErrors: 'defer',
                    host: new MemoryModuleHost({}),
                    source: { id: '/app/main.lm', path: '/app/main.lm' },
                }),
            ),
        ).not.toEqual([]);
    });

    it('a host export of a definition with no valid signature', () => {
        for (const source of [
            'fn bad() { 1 + true }\n1',
            `bad :: (mut Nope) => mut Int\nfn bad(mut x) { 1 }\n1`,
        ])
            expect(
                code(() =>
                    compileLibrary(source, {
                        target: cTestTarget('test'),
                        exports: [{ name: 'bad' }],
                        typeErrors: 'defer',
                    }),
                ),
            ).toEqual(['unknown-export']);
    });

    it('compiler invariant failures, even beside a type error', () => {
        for (const method of ['checkGroup', 'addTypes', 'checkTest'] as const) {
            const spy = spyOn(Checker.prototype, method).mockImplementation(() => {
                throw new Error('invariant');
            });
            try {
                const source = { checkGroup: bad, addTypes: 'type T = Int\n', checkTest: '' };
                expect(code(defer(`${source[method]}test "t" { () }\n1 + true`))).toContain(
                    'internal',
                );
            } finally {
                spy.mockRestore();
            }
        }
    });

    it('strict compilation, which is the default', () => {
        expect(code(() => compileSource(`${bad}1`, { target: detectTarget('native') }))).toEqual(
            mismatch,
        );
        expect(code(() => compileLinear(`${bad}1`))).toEqual(mismatch);
    });
});

// Phase 4 of docs/done/allow-toplevel-errors.md: in defer a callback may throw cases its
// parameter's row does not name. Cases both rows name must have the same payload; everything
// else about the function type still has to fit, and strict mode is unchanged.
describe('a function argument that throws beyond its parameter', () => {
    // Most cases stay at the analysis stage; the last few run the lowered adapter on reference.
    let next = 0;
    const analyze = (source: string, typeErrors: 'strict' | 'defer' = 'defer') => {
        const id = `/coerce-${next++}.lm`;
        return analyzeProgram({ id, path: id, text: source }, { typeErrors });
    };
    const defer = (source: string) => analyze(source).diagnostics.map((d) => d.code);
    const strict = (source: string) => {
        try {
            analyze(source, 'strict');
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            return (error as CompileError).diagnostics.map((d) => d.code);
        }
        return [];
    };

    it('accepts the extra error in defer and records the coercion', () => {
        const source = `apply :: (mut () ={[A]}> mut Int) => mut Int
fn apply(mut g) { 1 }
fn thing() { throw B
0 }
fn go() { apply(thing) }`;
        const checked = analyze(source);
        expect(checked.diagnostics).toEqual([]);
        expect(strict(source)).toEqual(['throws-mismatch']);

        const coercions = checked.elaborations.flatMap((e) =>
            'throwsCoercions' in e && e.throwsCoercions ? e.throwsCoercions : [],
        );
        expect(coercions).toHaveLength(1);
        expect(coercions[0]!.expected).toMatchObject({
            tag: 'fn',
            throws: { tag: 'record', fields: [{ name: 'A' }] },
        });
        expect(coercions[0]!.actual).toMatchObject({
            tag: 'fn',
            throws: { tag: 'record', fields: [{ name: 'B' }] },
        });
    });

    it('records nothing when the value throws within the parameter row', () => {
        const source = `apply :: (mut () ={[A, B]}> mut Int) => mut Int
fn apply(mut g) { 1 }
fn thing() { throw A
0 }
fn go() { apply(thing) }`;
        const checked = analyze(source);
        expect(checked.diagnostics).toEqual([]);
        expect(
            checked.elaborations.flatMap((e) =>
                'throwsCoercions' in e && e.throwsCoercions ? e.throwsCoercions : [],
            ),
        ).toHaveLength(0);
    });

    it('rejects a shared case with a different payload type', () => {
        expect(
            defer(`apply :: (mut () ={[A(Int)]}> mut Int) => mut Int
fn apply(mut g) { 1 }
fn thing() { throw A("x")
0 }
fn go() { apply(thing) }`),
        ).toContain('throws-mismatch');
    });

    it('rejects a different result type', () => {
        expect(
            defer(`apply :: (mut () ={[A]}> mut Int) => mut Int
fn apply(mut g) { 1 }
fn thing() { throw B
"x" }
fn go() { apply(thing) }`),
        ).toContain('type-mismatch');
    });

    it('rejects a different parameter type', () => {
        expect(
            defer(`apply :: (mut (mut Int) ={[A]}> mut Int) => mut Int
fn apply(mut g) { 1 }
thing :: (mut String) ={[B]}> mut Int
fn thing(mut x) { throw B
1 }
fn go() { apply(thing) }`),
        ).toContain('type-mismatch');
    });

    it('rejects an effect the parameter does not allow', () => {
        expect(
            defer(`apply :: (mut () ={[A], ![]}> mut Int) => mut Int
fn apply(mut g) { 1 }
fn thing() { sleep(1)
 throw B
1 }
fn go() { apply(thing) }`),
        ).toContain('undeclared-effect');
    });

    it('rejects a dependency the parameter does not provide', () => {
        expect(
            defer(`alias Clock = {now: () => mut Int}
apply :: (mut () ={[A]}> mut Int) => mut Int
fn apply(mut g) { 1 }
fn thing() { #now()
 throw B
1 }
fn go() { apply(thing) }`),
        ).toContain('needs-mismatch');
    });

    // Phase 5 lowers the recorded coercion to an adapter closure. The reference evaluator runs
    // the typed IR directly, so these exercise the adapter without a platform.
    const lower = (source: string) => checkSourceWithItems(source, { typeErrors: 'defer' }).program;
    const run = (source: string) => executeTypedProgram(lower(source), { stdout: () => {} });
    const escaped = (source: string) => {
        try {
            run(source);
            return undefined;
        } catch (error) {
            return error;
        }
    };

    it('lowers: a shared case passes through and the consumer handles it', () => {
        expect(
            run(`apply :: (mut () ={[A]}> mut Int) => mut Int
fn apply(mut g) { try { g() } catch { A -> 7 } }
fn thing() { throw A
0 }
apply(thing)`),
        ).toEqual(7);
    });

    it('lowers: a shared payload reaches the consumer intact', () => {
        expect(
            run(`apply :: (mut () ={[A(Int)]}> mut Int) => mut Int
fn apply(mut g) { try { g() } catch { mut A(n) -> n } }
fn thing() { throw A(42)
0 }
apply(thing)`),
        ).toEqual(42);
    });

    it('lowers: a case only the value throws escapes uncaught', () => {
        expect(
            escaped(`apply :: (mut () ={[A]}> mut Int) => mut Int
fn apply(mut g) { try { g() } catch { A -> 7 } }
fn thing() { throw B
0 }
apply(thing)`),
        ).toMatchObject({ code: 'uncaught-error', message: 'B' });
    });
});
