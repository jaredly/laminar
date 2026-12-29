/**
 * `!Async`, the reserved case it puts in what a function throws, and the tasks that `async` starts
 * (docs/done/async-plan.md).
 */
import { describe, expect, it } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CANCELLED } from '@/src/core/semantic.ts';
import { emitProject, prepareProject } from '@/src/platform-project.ts';
import { contractCheckTarget } from '@/src/platform-target.ts';
import { specializeProgram } from '@/src/specialize/specialize.ts';
import { cancelledIn } from '@/src/typed-ir/cancellation.ts';
import type { TypedProgram } from '@/src/typed-ir/typed-ir.ts';
import { goTarget } from '@/src/backend/target.ts';
import { compileConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { asyncSamples, orderedSamples } from './backend/async-samples.ts';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import {
    checkSource,
    checkSourceWithItems,
    CompileError,
    compileSource,
    compileWasmSource,
} from './backend/checked-source.ts';
import { checkedEntry, returned } from './backend/checked-entry.ts';
import { referenceRun } from './backend/reference-run.ts';
import { cTestTarget } from './backend/test-target.ts';

const linear = `type linear Conn = Int
fn finish(mut c) { match c { mut Conn.(n) -> n } }
`;
/** The first diagnostic of a source, or `ok`. */
const refusal = (source: string): { code: string; message: string } => {
    try {
        checkSource(source);
    } catch (error) {
        if (error instanceof CompileError) return error.diagnostics[0]!;
        throw error;
    }
    return { code: 'ok', message: '' };
};
const code = (source: string) => refusal(source).code;
/** The published type of the definition `name`, as it is shown. */
const type = (source: string, name = 'f') =>
    checkSourceWithItems(source).items.find((i) => i.name === name)!.type;
const signature = (program: TypedProgram, name: string) => {
    const found = program.units.find((u) =>
        u.bindings.some((b) => b.definition === u.definition && b.name.endsWith(name)),
    )!.signature.type;
    if (found.tag !== 'fn') throw Error(`${name} is not a function`);
    return found;
};
/** Whether a call of `name` may be cancelled: yes, no, or as its callbacks decide. */
const waits = (source: string, name = 'f') => {
    const presence = cancelledIn(signature(checkSource(`${source}\n0`), name).throws);
    return presence === undefined ? 'no' : presence.tag === 'variable' ? 'generic' : 'yes';
};

describe('a call that waits may be cancelled there', () => {
    it.each([
        ['a direct call', 'fn f() { sleep(1) }'],
        ['one through another function', 'fn g() { sleep(1) }\nfn f() { g() }'],
        [
            'one in a recursion group',
            'fn g(n) { f(n) }\nfn f(n) { if n == 0 { sleep(1) } else { g(n - 1) } }',
        ],
        ['one to a channel', 'fn f(c) { chanSend(c, 1) }'],
        ['one from a channel', 'fn f(c) { chanRecv(c) + 1 }'],
        ['one inside a catch-all', 'fn f() { try { sleep(1) } catch { _ -> () } }'],
        ['one inside a short `try`', 'fn f() { try { sleep(1) } }'],
        ['one in an arm', 'fn f() { try { throw Boom } catch { Boom -> sleep(1) } }'],
        ['one that a signature says', 'f :: () ={!Async}> ()\nfn f() { () }'],
        ['one whose effects a signature leaves out', 'f :: () ={[Boom]}> ()\nfn f() { sleep(1) }'],
    ])('%s', (_, source) => expect(waits(source)).toBe('yes'));

    it.each([
        ['making a task', 'fn f() { Task.detach(~async sleep(1)) }'],
        ['making a closure', 'fn f() { fn () { sleep(1) } }'],
        ['making a channel', 'fn f() { let c = chanNew()\n chanSend\n c }'],
        [
            'ending a lens whose cleanup waits',
            'fn l() ~{\n lens v <- 1\n sleep(1)\n }\nfn f() { let v = ~l()\n dup(~v) }',
        ],
    ])('but not %s', (_, source) => expect(waits(source)).toBe('no'));

    it('is as a callback decides in a generic function', () => {
        expect(waits('fn f(g) { try { g() } }')).toBe('generic');
        expect(waits('fn f(g) { sleep(1)\n g() }')).toBe('yes');
        // What a dependency does is known where it is injected.
        expect(waits('fn f() { #log(1) }')).toBe('generic');
        const inject = (log: string) =>
            `fn go() { #log(1) }\nfn f() {\n inject log = ${log}\n go()\n }`;
        expect(waits(inject('sleep'))).toBe('yes');
        expect(waits(inject('fn (n) { () }'))).toBe('no');
    });

    it('says so in a function type only where it is there', () => {
        const program = checkSource(
            'fn attempt(g) { try { g() } }\n{ let a = attempt(fn () { sleep(1) })\n let b = attempt(fn () { 1 })\n 0 }',
        );
        const { instances } = specializeProgram(program, cTestTarget('test'), [
            { unit: program.units.at(-1)!.id, arguments: [] },
        ]);
        const rows = instances
            .filter((i) => i.source.endsWith('40attempt'))
            .map((i) => i.type.tag === 'fn' && !!i.type.throws);
        expect(rows.sort()).toEqual([false, true]);
    });
});

describe('a linear value live across an async call', () => {
    it('is refused, and told of being cancelled rather than of a throw', () => {
        const { code, message } = refusal(
            `${linear}fn f() { let mut c = Conn.(1)\n sleep(1)\n finish(c) }\n0`,
        );
        expect(code).toBe('linear-live-at-throw');
        expect(message).toBe(
            '`sleep` waits, so this may be cancelled here, and that would lose `c`, which is still live. Finish with it first, or hold it in an owned lens, whose cleanup runs on the way out',
        );
    });
    it.each([
        [
            'received before another wait',
            'fn f(jobs) { let mut c = chanRecv(jobs)\n sleep(1)\n finish(c) }\n{ let jobs = chanNew()\n chanSend(jobs, Conn.(1))\n f(jobs) }',
        ],
        [
            'built before it in one expression',
            'fn f() { let mut p = (Conn.(1), sleep(1))\n match p { mut (c, _) -> finish(c) } }\n0',
        ],
        // A `catch` does not see it, so none can be held across one either.
        [
            'around a catch-all',
            'fn f() { let mut c = Conn.(1)\n try { sleep(1) } catch { _ -> () }\n finish(c) }\n0',
        ],
        [
            'around a short `try`',
            'fn f() { let mut c = Conn.(1)\n let r = (try { sleep(1) })\n finish(c) }\n0',
        ],
    ])('also when %s', (_, source) => expect(code(linear + source)).toBe('linear-live-at-throw'));

    it('is fine when it is finished with first, or held in an owned lens', () => {
        expect(
            code(`${linear}fn f() { let mut c = Conn.(1)\n let n = finish(c)\n sleep(n) }\nf()`),
        ).toBe('ok');
        const held = `fn open(n) ~{\n lens c <- Conn.(n)\n finish(c)\n ()\n }`;
        expect(code(`${linear}${held}\nfn f() { let c = ~open(1)\n sleep(1) }\nf()`)).toBe('ok');
        // Nor does ending a lens leave the scope, whatever its cleanup waits for.
        const slow = 'fn slow() ~{\n lens v <- 1\n sleep(1)\n }';
        expect(
            code(
                `${linear}${slow}\nfn f() { let mut c = Conn.(1)\n { let v = ~slow()\n () }\n finish(c) }\nf()`,
            ),
        ).toBe('ok');
    });

    it('leaves nothing to restore where a lens is empty', () => {
        const { code, message } = refusal('fn f(mut ~x) { let mut y = x\n sleep(1)\n x := y }\n0');
        expect(code).toBe('unrestored-lens-on-throw');
        expect(message).toStartWith('`sleep` waits, so this may be cancelled here');
        expect(message).not.toContain('throw');
    });

    it('still speaks of the errors where there are some', () => {
        const { message } = refusal(
            `${linear}fn both() { sleep(1)\n throw Boom }\nfn f() { let mut c = Conn.(1)\n both()\n finish(c) }\n0`,
        );
        expect(message).toContain('`both` can throw Boom');
    });
});

describe('a generic callback', () => {
    const hold = 'fn hold(mut x, g) { g()\n x }\n';
    const quiet = 'fn () { () }',
        slow = 'fn () { sleep(1) }';

    it('may wait where a function is inferred', () => {
        const each = 'fn twice(g) { g()\n g() }\n';
        expect(waits(`${each}fn f() { twice(${slow}) }`)).toBe('yes');
        expect(waits(`${each}fn f() { twice(${quiet}) }`)).toBe('no');
        // The two need not agree.
        const pair = 'fn pair(g, h) { sleep(1)\n try { g() } catch { _ -> () }\n h() }\n';
        expect(code(`${pair}pair(${slow}, ${quiet})`)).toBe('ok');
        expect(code(`${pair}pair(${quiet}, ${slow})`)).toBe('ok');
    });

    it('may not where a signature promises never to unwind', () => {
        const strict = `hold :: (mut a, () ={!e, []}> ()) ={!e}> mut a\n${hold}`;
        expect(code(`${strict}${linear}finish(hold(Conn.(1), ${quiet}))`)).toBe('ok');
        const { code: refused, message } = refusal(
            `${strict}${linear}finish(hold(Conn.(1), ${slow}))`,
        );
        expect(refused).toBe('throws-mismatch');
        expect(message).toContain('waits (`!Async`), so it may be cancelled');
        // The signature is the promise, whatever is held.
        expect(code(`${strict}hold(1, ${slow})`)).toBe('throws-mismatch');
        expect(code(`${hold}hold(1, ${slow})`)).toBe('ok');
    });

    it.each(['!Sleep, !Async', '!e, [...r]', 'e', '[...r]'])(
        'may where its type says so, or leaves its errors open: ={%s}>',
        (allowed) => {
            const run = `run :: (() ={${allowed}}> ()) => ()\nfn run(g) { try { g() } catch { _ -> () } }\n`;
            expect(code(`${run}run(${quiet})`)).toBe('ok');
            expect(code(`${run}run(${slow})`)).toBe('ok');
        },
    );

    it('prints as one that promises more than it asks for, since the case is not shown', () => {
        expect(type(`fn f(g) { try { g() } catch { _ -> 1 } }`)).toBe(
            '(() ={a, [], !e}> mut Int) ={a, !e}> mut Int where Droppable(b)',
        );
    });
});

describe('`catch` does not see it', () => {
    it('gives nothing to catch', () => {
        expect(type('fn f() { try { sleep(1) } }')).toContain('mut [Err([]), Ok(())');
        // So a `match` that takes every error it could give is total.
        expect(
            code(
                'fn nap() { sleep(1)\n throw Boom }\nfn f() { try { nap()\n 1 } }\nmatch f() { Ok(n) -> n\n Err(Boom) -> 2 }',
            ),
        ).toBe('ok');
    });
    it('is no reason to keep an arm, and cannot be named', () => {
        for (const name of ['Cancelled', 'Async']) {
            const { code, message } = refusal(`try { sleep(1) } catch { ${name} -> () }`);
            expect(code).toBe('unreachable-catch');
            expect(message).toBe(`Nothing in this \`try\` throws ${name}`);
        }
    });
    it('keeps it out of a union that a callback shares its errors with', () => {
        // `v` and what `g` throws are of one row, so passing what waits must not add to `v`.
        const source = 'fn f(v, g) { g()\n throw v }\nfn h(v: [A]) { f(v, fn () { sleep(1) }) }\n0';
        expect(code(source)).toBe('ok');
        expect(waits(source, 'h')).toBe('yes');
    });
    it('passes it through generic code that catches everything', () => {
        const attempt =
            'attempt :: (() ={[...r]}> mut a) => mut [Ok(a), Err([...r])]\nfn attempt(g) { try { g() } }\n';
        expect(type(`${attempt}fn f() { attempt(fn () { sleep(1)\n 1 }) }`)).not.toContain(
            CANCELLED,
        );
        expect(waits(`${attempt}fn f() { attempt(fn () { sleep(1)\n 1 }) }`)).toBe('yes');
        expect(waits(`${attempt}fn f() { attempt(fn () { 1 }) }`)).toBe('no');
    });
});

describe('a lens cleanup', () => {
    it('may wait, and is not itself cancelled', () => {
        const source = 'fn f(g) ~{\n lens v <- 1\n g()\n }';
        expect(waits(source)).toBe('no');
        expect(code(`${source}\n{ let v = ~f(fn () { sleep(1) })\n dup(~v) }`)).toBe('ok');
    });
    it('still cannot throw', () => {
        expect(code('fn f() ~{\n lens v <- 1\n sleep(1)\n throw Boom\n }\n0')).toBe(
            'throw-in-cleanup',
        );
    });
    it('makes who ends the lens `!Async`', () => {
        const lens = 'fn slow() ~{\n lens v <- 1\n sleep(1)\n }\n';
        expect(
            checkSourceWithItems(`${lens}fn f() { let v = ~slow()\n dup(~v) }`).items.at(-1)!
                .effects,
        ).toContain('Async');
        expect(code(`${lens}f :: () ={![]}> Int\nfn f() { let v = ~slow()\n dup(~v) }\n0`)).toBe(
            'undeclared-effect',
        );
    });
});

describe('signatures', () => {
    it('hold a body to `!Async` as to any effect', () => {
        const { code, message } = refusal('f :: () ={!Sleep}> ()\nfn f() { sleep(1) }\n0');
        expect(code).toBe('undeclared-effect');
        expect(message).toContain('`Async`, which is not among the effects allowed here: `!Sleep`');
        expect(refusal('f :: () ={![]}> ()\nfn f() { sleep(1) }\n0').code).toBe(
            'undeclared-effect',
        );
    });
    it('count it in a declared type and in an alias', () => {
        const job =
            'type Job = [Job(() ={!Sleep, !Async}> ())]\nfn f(j) { match j { Job.Job(g) -> g() } }';
        expect(waits(job)).toBe('yes');
        expect(code(`${job}\n{ f(Job.Job(fn () { sleep(1) }))\n f(Job.Job(fn () { () })) }`)).toBe(
            'ok',
        );
        expect(waits('alias Io = [Sleep, Async]\nf :: () ={!Io}> ()\nfn f() { () }')).toBe('yes');
    });
    it('leave nothing undecided in a `try` where the signature says that nothing waits', () => {
        const source = `exec :: () ={[Bad], !Sleep}> ()
fn exec() { () }
tx :: (() ={[Bad], [...x], !e}> a) ={[Bad], [...x], !e}> a
fn tx(body) { body() }
f :: () ={!Sleep}> Int
fn f() { try { tx(fn () { exec()\n 10 / 2 }) } catch { _ -> 0 } }
f()`;
        expect(waits(source)).toBe('no');
        expect(executeTypedProgram(checkSource(source))).toBe(5);
    });
    it('keep it out of a constant', () => {
        expect(code('const c = { sleep(1)\n 1 }\nc')).toBe('effect-in-constant');
    });
});

it('is never shown', () => {
    const sources = [
        'fn f() { sleep(1) }',
        'fn f() { sleep(1)\n throw Boom }',
        'fn f(g) { sleep(1)\n g() }',
        'fn f(g) { try { g() } catch { Boom -> 1 } }',
        'fn f(v, g) { g()\n throw v }',
        'fn f() { #log(1) }',
        'f :: (() ={e}> a) ={e}> a\nfn f(g) { g() }',
        'f :: () ={[Boom], !Sleep, !Async}> ()\nfn f() { sleep(1) }',
        'fn f() { [:sleep, fn (n) { throw Boom }:] }',
    ];
    for (const source of sources) {
        const found = checkSourceWithItems(`${source}\n0`);
        const shown = JSON.stringify([found.items, found.throwProvenance, found.effectProvenance]);
        expect(shown).toContain('"f"');
        expect(shown).not.toContain(CANCELLED);
        expect(shown).not.toContain('ancelled');
    }
    // Nor in a message about two functions that differ, or one that a type does not allow.
    for (const source of [
        'fn f(g: () ={[A]}> ()) { g() }\nf(fn () { sleep(1)\n throw B })',
        'fn f(g: () ={[A], !Async, !Sleep}> ()) { g() }\nf(fn () { sleep(1)\n throw B })',
        'fn f() { sleep(1)\n throw A }\nfn g() { throw A(1) }\n[:f, g:]',
        'fn f() { sleep(1) }\nf + 1',
        'fn f() { sleep(1) }\nmatch f { 1 -> 2 }',
    ]) {
        const { code, message } = refusal(source);
        expect([source, code]).not.toEqual([source, 'ok']);
        expect(message).not.toContain(CANCELLED);
    }
});

describe('platforms', () => {
    /** The portable platform, whose one operation is also said to wait. */
    const project = (target: 'ts' | 'go' | 'native', requires: string) => {
        const directory = mkdtempSync(join(realpathSync(tmpdir()), 'laminar-async-'));
        try {
            const platform = join(directory, 'pf');
            cpSync(
                new URL('../examples/platforms/portable-cli', import.meta.url).pathname,
                platform,
                {
                    recursive: true,
                },
            );
            const edit = (name: string, from: RegExp, to: string) => {
                const path = join(platform, name);
                writeFileSync(
                    path,
                    readFileSync(path, 'utf8').replaceAll(new RegExp(from, 'g'), to),
                );
            };
            edit('Console.lm', /!Stdout}>/g, '!Stdout, !Async}>');
            edit('Driver.lm', /!Console\.Stdout}>/g, '!Console.Stdout, !Async}>');
            edit('entry.lm', /!Console\.Stdout}>/g, '!Console.Stdout, !Async}>');
            edit('platform.lm', /!Console\.Stdout}>/g, requires);
            edit('platform.json', /"go-native": \{/, '"go-native": {"scheduler": true');
            const file = join(directory, 'main.lm');
            writeFileSync(
                file,
                'app { pf: platform "./pf" }\nimport pf.Console\nfn main() { Console.line("hi") }\n',
            );
            const prepared = prepareProject({
                file,
                text: readFileSync(file, 'utf8'),
                sourceId: file,
                target,
                typeErrors: 'strict',
                resolveTarget: contractCheckTarget,
            });
            return { prepared, emitted: emitProject(prepared) };
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    };
    it('need something that schedules what waits', () => {
        expect(() => project('native', '!Console.Stdout, !Async}>')).toThrow(
            'platformRun performs `!Async`, and the c-native profile has no scheduler',
        );
    });
    it.each(['ts', 'go'] as const)('discharge it at the entry: %s', (target) => {
        const { prepared, emitted } = project(target, '!Console.Stdout, !Async}>');
        const entry = prepared.exports[0]!.definition;
        const type = prepared.program.units.find((u) => u.definition === entry)!.signature.type;
        expect(type.tag === 'fn' && type.throws).toBeFalsy();
        // Neither is it the host's to know of in what an operation throws.
        const checked = prepared.validate();
        if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
        expect(checked.value.operations.map((o) => o.errors.cases.map((c) => c.name))).toEqual([
            ['OutputFailed'],
        ]);
        expect(emitted).toBeTruthy();
    });
    it('must list `!Async` in what they require', () => {
        expect(() => project('ts', '!Console.Stdout}>')).toThrow('Async');
    });
});

describe('`async`', () => {
    const f = 'fn f(n) { sleep(1)\n n }\n';
    /** The message of the first syntax or type error. */
    const said = (source: string) => refusal(source).message;

    it('is an owned lens on a task, wherever a lens is written', () => {
        for (const use of [
            'Task.await(~async f(1))',
            '{ let t = ~async f(1)\n Task.await(~t) }',
            'fn go() ~{ async f(1) }\nTask.await(~go())',
            'fn go() { ~async f(1) }\nTask.await(~go())',
            'fn go() ~{\n let n = 1\n async f(n)\n }\nTask.await(~go())',
            'fn end(own ~t) { () }\nend(~(async f(1), async f(2)))',
            'fn end(own ~t) { () }\nend(~[async f(1), async f(2)])',
            'fn end(own ~t) { () }\nend(~Some(async f(1)))',
            'type P = Int\nimpl P { fn m(p: P, n) { n } }\n{ let p = P.(1)\n Task.await(~async p.m(2)) }',
            'type P = Int\nimpl P { fn m(p: P, n) { n } }\nTask.await(~async P.(1).m(2))',
            'Task.await(~async (fn () { 1 })())',
        ])
            expect([use, code(f + use)]).toEqual([use, 'ok']);
        expect(type(`${f}fn g() ~{ async f("a") }`, 'g')).toBe(
            '() ={[2 Effects]}> own ~Task(String, [...a])!Async borrows [] where Droppable(a)',
        );
    });

    it('is refused as a value, with the `~` it needs', () => {
        const value = '`async` gives a lens on a task, not a value; write `~async`';
        expect(said('fn g() { let t = async f()\n t }')).toContain(value);
        expect(said('fn g() { f(async g()) }')).toContain(value);
        expect(said('fn g() {\n ~async f()\n 1 }')).toContain(
            'name it with `let task = ~async f()`',
        );
    });

    it('takes a call, and is no name', () => {
        for (const operand of ['f', '1', 'f() + 1', 'Some(1)', '!x', 'try f()'])
            expect(said(`fn g() { ~async ${operand} }`)).toContain('`async` starts a call');
        expect(code('fn async() { 1 }\n1')).not.toBe('ok');
        expect(code('fn g(async) { 1 }\n1')).not.toBe('ok');
    });

    it('lends nothing to the task', () => {
        const { code: refused, message } = refusal(
            'fn put(mut ~x) { x := 2\n () }\n{ let mut n = 1\n let t = ~async put(~n)\n Task.await(~t) }',
        );
        expect(refused).toBe('borrowed-capture');
        expect(message).toStartWith('A task cannot borrow `n`');
        expect(
            code(
                'fn put(mut ~x) { x := 2\n () }\nfn go(mut ~n) { let t = ~async put(~n)\n Task.await(~t) }\n0',
            ),
        ).toBe('borrowed-capture');
        // What nothing can change is only read.
        const sum = 'fn sum(~v) { dup(~v.x) }\n';
        expect(code(`${sum}{ let v = {x: 1}\n Task.await(~async sum(~v)) }`)).toBe('ok');
    });

    it('moves an argument, or shares it', () => {
        const eat = 'fn eat(mut v) { sleep(1)\n v }\n';
        expect(
            code(`${eat}{ let mut v = [:1:]\n let t = ~async eat(v)\n Task.cancel(~t)\n v }`),
        ).toBe('use-after-move');
        expect(code(`${eat}{ let v = [:1:]\n let t = ~async eat(v)\n Task.cancel(~t) }`)).toBe(
            'shared-into-mut',
        );
        // The same where the argument has to be evaluated before the task starts.
        expect(
            code(`${eat}fn same(v) { v }\n{ let t = ~async eat(same([:1:]))\n Task.cancel(~t) }`),
        ).toBe('shared-into-mut');
        expect(code(`${f}{ let v = [:1:]\n let t = ~async f(v)\n Task.cancel(~t)\n v }`)).toBe(
            'ok',
        );
        // A linear value goes with the call, which has to finish with it.
        const spend = 'fn spend(mut c) { let n = finish(c)\n sleep(n) }\n';
        expect(
            code(`${linear}${spend}{ let mut c = Conn.(1)\n Task.await(~async spend(c)) }`),
        ).toBe('ok');
    });

    it('gives nothing linear, which a cancel would lose', () => {
        const open = 'fn open(n) { sleep(n)\n Conn.(n + 0) }\n';
        const { code: refused, message } = refusal(
            `${linear}${open}{ let t = ~async open(1)\n Task.cancel(~t) }`,
        );
        expect(refused).toBe('linear-unconsumed');
        expect(message).toContain('would be lost if the task is cancelled');
        expect(
            code(`${linear}fn boom() { throw Lost(Conn.(1)) }\nTask.cancel(~async boom())`),
        ).toBe('linear-unconsumed');
        // Generic code passes the demand on.
        expect(type('fn start(g) ~{ async g() }', 'start')).toContain('Droppable');
        expect(
            code(
                `${linear}${open}fn start(g) ~{ async g() }\nTask.cancel(~start(fn () { open(1) }))`,
            ),
        ).toBe('linear-unconsumed');
    });

    it('merges the errors of tasks, and gives a Result where asked', () => {
        const both =
            'fn a() { throw A }\nfn b() { throw B(1) }\nfn both() { let x = ~async a()\n let y = ~async b()\n (Task.await(~x), Task.await(~y)) }';
        const { throws } = checkSourceWithItems(`${both}\n0`).items.find((i) => i.name === 'both')!;
        expect(throws!.map((t) => t.type)).toEqual(['A', 'B(Int)']);
        expect(
            code(`${both}\nmatch (try both()) { Ok(_) -> 1\n Err(A) -> 2\n Err(B(n)) -> n }`),
        ).toBe('ok');
    });

    it('is performed where the task starts, and may not be cancelled there', () => {
        const start = `${f}fn go() ~{ async f(1) }`;
        expect(waits(start, 'go')).toBe('no');
        expect(
            code(`${f}go :: () ={![]}> own ~Task(Int, [])!Async\nfn go() ~{ async f(1) }\n0`),
        ).toBe('undeclared-effect');
        // Neither is ending a task a point where its holder may be cancelled, but waiting is.
        expect(waits(`${f}fn go() { Task.cancel(~async f(1)) }`, 'go')).toBe('no');
        expect(waits(`${f}fn go() { Task.await(~async f(1)) }`, 'go')).toBe('yes');
        expect(code(`${f}go :: () ={!Sleep}> ()\nfn go() { Task.cancel(~async f(1)) }\n0`)).toBe(
            'undeclared-effect',
        );
    });

    it('is not in pure syntax', () => {
        try {
            checkSource('fn f() { 1 }\nfn g() { ~async f() }\n0', { pure: true });
            throw Error('accepted');
        } catch (error) {
            if (!(error instanceof CompileError)) throw error;
            expect(error.code).toBe('pure-syntax');
            expect(error.message).toContain('`async`');
        }
    });
});

describe('`Task`', () => {
    const start = 'fn f() { sleep(1) }\n{ let t = ~async f()\n ';

    it('is awaited, cancelled or detached once', () => {
        for (const first of ['await', 'cancel', 'detach'])
            for (const second of ['await', 'cancel', 'detach'])
                expect(code(`${start}Task.${first}(~t)\n Task.${second}(~t) }`)).toBe(
                    'use-after-move',
                );
    });
    it('is opaque and linear', () => {
        expect(code(`${start}dup(~t) }`)).toBe('dup-linear');
        expect(code(`${start}let Task.(n) = ~t\n () }`)).toBe('opaque-representation');
        expect(code('taskStart(fn () { [Ok(1), Err(Boom)] })')).toBe('unbound-name');
    });
    it('is a name that a program may take for its own type', () => {
        const own = 'type Task = {title: String}\nimpl Task { fn show(t: Task) { t.title } }\n';
        expect(code(`${own}Task.{title: "a"}.show()`)).toBe('ok');
        // `async` still means what it does.
        expect(
            code(`${own}fn f() { 1 }\nfn end(own ~t) { () }\n{ let t = ~async f()\n end(~t) }`),
        ).toBe('ok');
    });
});

describe('a group of tasks', () => {
    const fails =
        'fn a() { sleep(1)\n throw A }\nfn b(n) { sleep(n)\n throw B(n) }\nfn n() { sleep(1)\n 1 }\n';
    const thrown = (source: string, name = 'f') =>
        checkSourceWithItems(`${fails}${source}\n0`)
            .items.find((i) => i.name === name)!
            .throws?.map((t) => t.type);

    it('is one lens, built where it is used or by a function', () => {
        for (const group of ['all', 'race']) {
            const start =
                'fn start(k) ~{ match k { 0 -> []\n _ -> [async n(), ...start(k - 1)] } }\n';
            for (const use of [
                `Task.${group}(~[async n(), async n()])`,
                `Task.${group}(~start(3))`,
                `Task.${group}(~[async n(), ...start(3)])`,
                `{ let ts = ~start(3)\n Task.${group}(~ts) }`,
                `fn wait(own ~ts) { Task.${group}(~ts) }\nwait(~start(3))`,
            ])
                expect([use, code(fails + start + use)]).toEqual([use, 'ok']);
            // It ends the tasks, so none is left to wait for again.
            expect(
                code(`${fails}${start}{ let ts = ~start(3)\n Task.${group}(~ts)\n Task.all(~ts) }`),
            ).toBe('use-after-move');
        }
    });
    it('throws what any of its tasks may, and nothing else', () => {
        for (const group of ['all', 'race']) {
            const f = (tasks: string) => thrown(`fn f() { Task.${group}(~[${tasks}]) }`);
            expect(f('async a(), async b(1), async n()')).toEqual(['A', 'B(Int)']);
            expect(f('async n(), async a()')).toEqual(['A']);
            expect(f('async n()') ?? []).toEqual([]);
        }
        // So does one that a function starts, or that is given to it.
        const more = 'fn start() ~{ [async a()] }\nfn f() { Task.all(~[async b(1), ...start()]) }';
        expect(thrown(more)).toEqual(['A', 'B(Int)']);
        const within =
            'fn f(work) { Task.race(~[async work(), async a()]) }\nfn g() { f(fn () { b(1) }) }\nfn h() { f(n) }';
        expect(thrown(within, 'g')).toEqual(['A', 'B(Int)']);
        expect(thrown(within, 'h')).toEqual(['A']);
    });
    it('does not open what one task throws where it is caught', () => {
        const wait = `${fails}fn f() { let t = ~async a()\n try { Task.await(~t) } catch `;
        expect(code(`${wait}{ A -> 1 } }\nf()`)).toBe('ok');
        expect(refusal(`${wait}{ B -> 1 } }\nf()`).message).toBe('Nothing in this `try` throws B');
        expect(
            code(
                `${fails}fn f() { let t = ~async a()\n try Task.await(~t) }\nmatch f() { Ok(n) -> n\n Err(A) -> 1 }`,
            ),
        ).toBe('ok');
    });
    it('gives one type of result, which can be dropped', () => {
        expect(code(`${fails}fn s() { "a" }\nTask.race(~[async n(), async s()])`)).not.toBe('ok');
        expect(
            code(
                `${linear}fn open(n) { sleep(n)\n Conn.(n + 0) }\nTask.race(~[async open(1), async open(2)])`,
            ),
        ).toBe('linear-unconsumed');
        // An error that is dropped, because another came first, neither.
        expect(
            code(
                `${linear}fn lose() { sleep(1)\n throw Lost(Conn.(1)) }\nTask.all(~[async lose(), async lose()])`,
            ),
        ).toBe('linear-unconsumed');
    });
    it('may be cancelled as it waits, and performs `!Async`', () => {
        expect(waits(`${fails}fn f() { Task.all(~[async n()]) }`)).toBe('yes');
        expect(waits(`${fails}fn f() { Task.race(~[async n()]) }`)).toBe('yes');
        expect(code(`${fails}f :: () ={!Sleep}> Int\nfn f() { Task.race(~[async n()]) }\n0`)).toBe(
            'undeclared-effect',
        );
    });
});

it('`Task.race` of no tasks waits for ever', () => {
    const race = '{ let n = Task.race(~[])\n n + 1 }';
    expect(() => executeTypedProgram(checkSource(race))).toThrow('Every task is blocked');
});

it('`Task.all` takes work in proportion to the number of tasks', () => {
    // When it took the square of it, this ran past the evaluator's limit on steps.
    const all =
        'fn work(i) { i }\nfn startAll(n) ~{ match n { 0 -> []\n _ -> [async work(n), ...startAll(n - 1)] } }\n{ match Task.all(~startAll(2000)) { [first, ..._] -> first\n [] -> 0 } }';
    expect(executeTypedProgram(checkSource(all))).toBe(2000);
});

describe('a task that nothing uses', () => {
    const f = 'fn f() { sleep(1)\n 1 }\n';
    it.each([
        ['a name never mentioned', '{ let t = ~async f()\n 2 }'],
        ['one of several', '{ let a = ~async f()\n let b = ~async f()\n Task.await(~a) }'],
        ['one that is made and dropped', '{ let _ = ~async f()\n 2 }'],
        ['part of a pair', '{ let (a, b) = ~(async f(), async f())\n let c = ~a\n 2 }'],
        ['a list of them', '{ let ts = ~[async f(), async f()]\n 2 }'],
        ['one from a function', 'fn go() ~{ async f() }\n{ let t = ~go()\n 2 }'],
        ['a name that another hides', '{ let t = ~async f()\n let t = 1\n t }'],
        ['one in a lens body', 'fn go() ~{\n let t = ~async f()\n async f()\n }\n0'],
    ])('is an error: %s', (_, source) => {
        const { code, message } = refusal(f + source);
        expect(code).toBe('unused-task');
        for (const way of ['Task.await(~', 'Task.cancel(~', 'Task.detach(~'])
            expect(message).toContain(way);
    });
    it.each([
        [
            'one used on some paths',
            '{ let t = ~async f()\n if false { Task.await(~t) } else { 0 } }',
        ],
        [
            'one a closure takes',
            '{ let t = ~async f()\n let mut g = fn () { Task.await(~t) }\n g() }',
        ],
        ['a parameter', 'fn end(own ~t) { () }\nend(~async f())'],
        ['a lens that is no task', 'fn l() ~{\n lens x <- 1\n ()\n }\n{ let x = ~l()\n 2 }'],
    ])('but not %s', (_, source) => expect(code(f + source)).toBe('ok'));
});

/** Programs without a cancelled task, which run as they would without the reserved case. */
const samples: [string, string, unknown][] = [
    [
        'a catch-all around a call that waits',
        'fn nap(n) { sleep(1)\n if n == 0 { throw Zero } else { n } }\n(try { nap(0) } catch { _ -> 7 }, try { nap(3) } catch { _ -> 7 })',
        [7, 3],
    ],
    [
        'an arm for one error, and the rest thrown on',
        'fn nap(n) { sleep(1)\n if n == 0 { throw Zero } else { throw Other(n) } }\nfn some(n) { try { nap(n) } catch { Zero -> 1 } }\n(some(0), try { some(5) } catch { Other(n) -> n })',
        [1, 5],
    ],
    [
        'a short `try` in generic code, of what waits and what does not',
        'fn attempt(g) { let r = (try { g() })\n match r { Ok(n) -> n\n Err(_) -> 0 - 1 } }\n(attempt(fn () { sleep(1)\n 4 }), attempt(fn () { 5 }), attempt(fn () { sleep(1)\n throw Boom }))',
        [4, 5, -1],
    ],
    [
        'a cleanup that waits, and hands on what it held',
        'fn open(n, c) ~{\n lens v <- n + 0\n sleep(1)\n chanSend(c, dup(~v))\n }\n{ let c = chanNew()\n Task.detach(~async (fn () { let a = ~open(1, c)\n let b = ~open(2, c)\n sleep(1) })())\n let first = chanRecv(c)\n (first, chanRecv(c)) }',
        [2, 1],
    ],
    [
        'a cleanup that waits on the way out of a throw',
        'fn open(c) ~{\n lens v <- 1\n sleep(1)\n chanSend(c, 9)\n }\nfn work(c) { let v = ~open(c)\n sleep(1)\n throw Boom }\n{ let c = chanNew()\n Task.detach(~async (fn () { try { work(c) } catch { Boom -> chanSend(c, 10) } })())\n let first = chanRecv(c)\n (first, chanRecv(c)) }',
        [9, 10],
    ],
    [
        'a generic cleanup, given what waits and what does not',
        'fn open(g) ~{\n lens v <- 1\n g()\n }\nfn use(g) { let v = ~open(g)\n dup(~v) }\n(use(fn () { sleep(1) }), use(fn () { () }))',
        [1, 1],
    ],
    [
        'a loop that waits',
        'fn count(n, sum) { sleep(0)\n if n == 0 { sum } else { count(n - 1, sum + n) } }\ncount(100, 0)',
        5050,
    ],
    [
        'a function that waits kept in data',
        'type Job = [Job(() ={!Sleep, !Async}> Int)]\nfn run(j) { match j { Job.Job(g) -> g() } }\n(run(Job.Job(fn () { sleep(1)\n 1 })), run(Job.Job(fn () { 2 })))',
        [1, 2],
    ],
    [
        'an injected function that waits',
        'fn go() { #rest(1)\n 3 }\n{\n inject rest = sleep\n go()\n }',
        3,
    ],
];
/** The others have no channels and no `sleep`, so they have nothing for a task to do. */
const backends = selectedBackends().filter((b) => ['reference', 'ts', 'go'].includes(b));
for (const backend of backends)
    for (const [name, source, expected] of samples)
        (backendAvailable(backend) ? it : it.skip)(
            `${backend} runs: ${name}`,
            async () => {
                await expectRun(backend, source, { expected });
            },
            60_000,
        );

describe('tasks', () => {
    for (const backend of backends)
        for (const { name, source, expected, output } of [
            ...asyncSamples,
            // Go runs tasks in parallel, so it has no one order.
            ...(backend === 'go' ? [] : orderedSamples),
        ])
            it.skipIf(!backendAvailable(backend))(
                `${backend} runs: ${name}`,
                () => expectRun(backend, source, { expected, output }),
                60_000,
            );
});

it('means the same once optimized, and tells every target which cleanups are masked', () => {
    let masked = 0;
    for (const { name, source, expected, output } of [...asyncSamples, ...orderedSamples]) {
        const program = checkSource(checkedEntry(source));
        const { body } = prepareProgram(program, { optimize: true });
        const run = referenceRun(body);
        expect<unknown[]>([name, run.result, run.output]).toEqual([
            name,
            returned(expected),
            output,
        ]);
        const concrete = compileConcreteProgram(program, goTarget('test'), [
            { unit: program.units.at(-1)!.id, arguments: [] },
        ]);
        const says = (ir: unknown) => JSON.stringify(ir).includes('"masked":true');
        expect([name, says(concrete)]).toEqual([name, says(body)]);
        if (says(body)) masked++;
    }
    expect(masked).toBeGreaterThan(0);
}, 180_000);

it('stops when a cancelled task never finishes with its cleanup', () => {
    const stuck =
        'fn stuck() ~{\n lens x <- 1\n let never = chanNew()\n chanSend(never, dup(~x))\n }\nfn hold() { let x = ~stuck()\n sleep(1) }\n{ let t = ~async hold()\n Task.cancel(~t) }';
    expect(() => executeTypedProgram(checkSource(stuck))).toThrow('Every task is blocked');
});

it('waits for ever to send what cannot be dropped, if nothing receives it', () => {
    const give = (value: string) =>
        `type linear Job = Int\nfn give(c) { chanSend(c, ${value}) }\n{ let c = chanNew()\n let t = ~async give(c)\n sleep(1)\n Task.cancel(~t)\n 1 }`;
    expect(executeTypedProgram(checkSource(give('2')))).toBe(1);
    expect(() => executeTypedProgram(checkSource(give('Job.(2)')))).toThrow(
        'Every task is blocked',
    );
});

it('says which targets do not run tasks', () => {
    const source = 'fn f() { 1 }\n{ let t = ~async f()\n Task.await(~t) }';
    expect(() => compileSource(source, { target: cTestTarget('test') })).toThrow(
        'which the C target does not support yet',
    );
    expect(() => compileWasmSource(source)).toThrow('which the Wasm target does not support yet');
});
