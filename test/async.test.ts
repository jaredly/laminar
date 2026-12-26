/** `!Async` and the reserved case it puts in what a function throws (docs/plans/async-plan.md). */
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
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import { checkSource, checkSourceWithItems, CompileError } from './backend/checked-source.ts';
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
        ['making a task', 'fn f() { spawn(fn () { sleep(1) }) }'],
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
                writeFileSync(path, readFileSync(path, 'utf8').replaceAll(from, to));
            };
            edit('Console.lm', /!Stdout}>/g, '!Stdout, !Async}>');
            edit('Driver.lm', /!Console\.Stdout}>/g, '!Console.Stdout, !Async}>');
            edit('entry.lm', /!Console\.Stdout}>/g, '!Console.Stdout, !Async}>');
            edit('platform.lm', /!Console\.Stdout}>/g, requires);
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
    it.each(['ts', 'go', 'native'] as const)('discharge it at the entry: %s', (target) => {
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

/** Nothing can be cancelled yet, so all of these run as they would without the reserved case. */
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
        'fn open(n, c) ~{\n lens v <- n + 0\n sleep(1)\n chanSend(c, dup(~v))\n }\n{ let c = chanNew()\n spawn(fn () { let a = ~open(1, c)\n let b = ~open(2, c)\n sleep(1) })\n let first = chanRecv(c)\n (first, chanRecv(c)) }',
        [2, 1],
    ],
    [
        'a cleanup that waits on the way out of a throw',
        'fn open(c) ~{\n lens v <- 1\n sleep(1)\n chanSend(c, 9)\n }\nfn work(c) { let v = ~open(c)\n sleep(1)\n throw Boom }\n{ let c = chanNew()\n spawn(fn () { try { work(c) } catch { Boom -> chanSend(c, 10) } })\n let first = chanRecv(c)\n (first, chanRecv(c)) }',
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
// C and Wasm have no tasks.
for (const backend of selectedBackends().filter((b) => ['reference', 'ts', 'go'].includes(b)))
    for (const [name, source, expected] of samples)
        (backendAvailable(backend) ? it : it.skip)(
            `${backend} runs: ${name}`,
            async () => {
                await expectRun(backend, source, { expected });
            },
            60_000,
        );
