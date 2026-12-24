// The reference and compiled TypeScript hot sessions behave the same, also in failures and the state
// that each leaves behind. The one difference is on purpose, and is at the end.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { checkSource } from '../src/compiler.ts';
import { defaultPlatformSelection } from '../src/default-platform.ts';
import { createHotSession } from '../src/hot/session.ts';
import type { HotProgramInfo, HotSession, HotStep } from '../src/hot/session-core.ts';
import { createTsHotSession } from '../src/hot/ts-session.ts';
import type { ReplChecker, ReplHosted, ReplLimits } from '../src/repl.ts';
import { createBrowserHostAdapter } from '../src/browser-host-adapter.ts';
import type { ForeignOperation } from '../src/eval-typed.ts';
import { demoIoOperations } from '../examples/platforms/demo-io/host/browser/host.ts';
import type { TypedProgram } from '../src/typed-ir/typed-ir.ts';
import { checkPlaygroundSource, playgroundPromptChecker } from '../web/platform.ts';
// Registers the bundled platforms the playground checker resolves.
import '../web/bundled-platform-files.ts';

setDefaultTimeout(60_000);

type Engine = 'reference' | 'ts';
const engines: Engine[] = ['reference', 'ts'];
const path = '/playground/main.lm';

type Setup = {
    /** Changes what the loader returns for a source. */
    edit?: (info: HotProgramInfo, source: string) => HotProgramInfo;
    makeCellChecker?: (source: string, path?: string) => ReplChecker;
    limits?: Partial<ReplLimits>;
};

function sessionOf(engine: Engine, setup: Setup = {}): { session: HotSession; output: string[] } {
    const output: string[] = [];
    const stdout = (text: string) => output.push(text);
    // The operations of demo-io, bound when a document first asks for them.
    const foreign = new Map<string, ForeignOperation>();
    const hostOperations: Record<string, (...args: any[]) => unknown> = {};
    const bind = (hosted: NonNullable<HotProgramInfo['hosted']>, program: TypedProgram) => {
        if (foreign.size) return;
        const files = { read: () => undefined, write: () => {} };
        const adapter = createBrowserHostAdapter(demoIoOperations(stdout, files), {
            hosted: hosted as ReplHosted,
            program,
        });
        for (const [id, operation] of adapter.foreign) foreign.set(id, operation);
        Object.assign(hostOperations, adapter.hostOperations);
    };
    const options = {
        loadDocument: (source: string, at?: string) => {
            const checked = checkPlaygroundSource(source, {
                path: at,
                typeErrors: 'defer',
                cells: true,
            });
            if (checked.diagnostics.length)
                return {
                    ok: false as const,
                    message: checked.diagnostics.map((one) => one.message).join('\n'),
                };
            if (checked.hosted) bind(checked.hosted, checked.program);
            const info: HotProgramInfo = {
                program: checked.program,
                sources: checked.sources,
                ...(checked.hosted ? { hosted: checked.hosted } : {}),
                entry: checked.cells.length > 0 || source.includes('fn main'),
                cells: checked.cells,
                checkSource: checked.checkSource,
            };
            return { ok: true as const, info: setup.edit?.(info, source) ?? info };
        },
        makeCellChecker:
            setup.makeCellChecker ??
            ((source: string, at?: string) =>
                playgroundPromptChecker(source, { typeErrors: 'defer', path: at })),
        stdout,
        ...(setup.limits ? { limits: setup.limits } : {}),
    };
    const session =
        engine === 'ts'
            ? createTsHotSession({ ...options, hostOperations })
            : createHotSession({ ...options, foreign });
    return { session, output };
}

/** Advance past polls. */
function next(session: HotSession): HotStep {
    for (;;) {
        const step = session.advance();
        if (step.kind !== 'poll') return step;
    }
}

function check(session: HotSession, source: string, accepted: { id: string; text: string }[] = []) {
    const checked = session.checkSwap(source, path, accepted);
    if (!checked.ok) throw new Error(checked.message);
    return checked;
}

const plus = (n: number) => `fn f(x) { x + ${n} }\n`;
const callF = { id: 'call', text: 'f(1)' };
const broken = '// broken\n';

/** A program that no engine can load: one of its definitions has no code. */
const breakProgram = (program: TypedProgram): TypedProgram => ({
    ...program,
    units: program.units.map((unit) =>
        unit.definition?.endsWith('f') ? { ...unit, entry: undefined as never } : unit,
    ),
});
const breakMarked = (info: HotProgramInfo, source: string): HotProgramInfo =>
    source.startsWith(broken) ? { ...info, program: breakProgram(info.program) } : info;

const demoIo = 'app { pf: platform "./platforms/demo-io" }\nimport pf.Console\n';

/** Read the cells from the document's comments: the playground makes none on this platform. */
const listedCells = (info: HotProgramInfo, source: string): HotProgramInfo => ({
    ...info,
    cells: [...source.matchAll(/^\/\/ (.*)$/gm)].map((match, index) => ({
        id: `doc-${index}`,
        text: match[1]!,
        span: { start: match.index, end: match.index + match[0].length },
    })),
});

describe.each(engines)('both hot engines (%s)', (engine) => {
    it('drops the result of a running cell that a swap edits', () => {
        const { session } = sessionOf(engine, { edit: listedCells });
        session.start(
            `${demoIo + plus(1)}fn main() { () }\n// Console.getInput("")\n// f(1)\n`,
            path,
        );
        const waiting = next(session);
        if (waiting.kind !== 'suspended') throw new Error(`unexpected ${waiting.kind}`);
        expect(session.status().kind).toBe('input');
        expect(session.resume(waiting.request + 1, '')).toEqual({
            kind: 'error',
            message: `No pending request ${waiting.request + 1}; the program is not waiting for it`,
        });

        const checked = check(session, `${demoIo + plus(1)}fn main() { () }\n// f(10)\n// f(1)\n`);
        expect(session.applySwap(checked.token)).toMatchObject({ cells: { stale: ['doc-0'] } });
        let step = session.resume(waiting.request, 'typed');
        while (step.kind === 'poll') step = session.advance();
        expect(step).toMatchObject({ kind: 'cell', cell: { id: 'doc-2' } });
        expect(next(session)).toMatchObject({ kind: 'cell', cell: { id: 'doc-1' } });
        expect(next(session)).toEqual({ kind: 'complete', value: undefined });
        expect(next(session)).toEqual({ kind: 'idle' });
    });

    it('applies a checked candidate once, and only the last one', () => {
        const { session } = sessionOf(engine);
        session.start(plus(1), path);
        const first = check(session, plus(2));
        const second = check(session, plus(3));
        const refused = (token: number) => ({
            ok: false as const,
            message: `No checked candidate ${token} to apply`,
        });
        expect(session.applySwap(first.token)).toEqual(refused(first.token));
        expect(session.applySwap(second.token).ok).toBe(true);
        expect(session.applySwap(second.token)).toEqual(refused(second.token));
        expect(session.evalCell([], callF)).toMatchObject({ value: '4' });
    });

    it('keeps the running document when the candidate cannot be loaded', () => {
        const { session } = sessionOf(engine, { edit: breakMarked });
        session.start(plus(1), path);
        const checked = check(session, broken + plus(2));
        expect(session.applySwap(checked.token)).toMatchObject({ ok: false });
        expect(session.source).toBe(plus(1));
        expect(session.status().kind).toBe('idle');
        expect(session.evalCell([], callF)).toMatchObject({ value: '2' });
        // The candidate is spent.
        expect(session.applySwap(checked.token)).toMatchObject({
            message: `No checked candidate ${checked.token} to apply`,
        });
    });

    it('adopts a candidate whole, whatever becomes of a survivor', () => {
        // The checker refuses the survivor once the swap has been checked. The next cell that
        // includes it says so.
        let refuses = false;
        const survivor = { id: 'g', text: 'fn g(x) { x }' };
        const { session } = sessionOf(engine, {
            makeCellChecker: (source, at) => {
                const inner = playgroundPromptChecker(source, { typeErrors: 'defer', path: at });
                return (request) => {
                    if (refuses) throw new Error('no longer checks');
                    return inner(request);
                };
            },
        });
        session.start(plus(1), path);
        const candidate = `${plus(2)}f(1)\n`;
        const checked = check(session, candidate, [survivor]);
        refuses = true;
        expect(session.applySwap(checked.token)).toMatchObject({
            ok: true,
            survivors: [survivor],
            cells: { resumed: true },
        });
        expect(session.source).toBe(candidate);
        expect(session.status().kind).toBe('running');
        expect(session.evalCell([survivor], { id: 'c', text: 'g(1)' })).toMatchObject({
            kind: 'error',
            diagnostics: [{ message: 'no longer checks' }],
        });
    });

    it('runs the definitions of a survivor over the new document', () => {
        const { session } = sessionOf(engine);
        const survivor = { id: 'g', text: 'fn g(x) { f(x) * 10 }\ng(1)' };
        session.start(plus(1), path);
        const checked = check(session, plus(2), [survivor]);
        expect(session.applySwap(checked.token)).toMatchObject({
            ok: true,
            survivors: [survivor],
        });
        const ledger = [{ id: 'g', text: 'fn g(x) { f(x) * 10 }' }];
        expect(session.evalCell(ledger, { id: 'c', text: 'g(1)' })).toMatchObject({ value: '30' });
    });

    it('prints from a prompt definition, before and after a swap', () => {
        const { session, output } = sessionOf(engine);
        session.start(plus(1), path);
        const ledger = [{ id: 'say', text: 'fn say(x) { Console.print("say ${!x}") }' }];
        const cell = { id: 'call', text: 'say(f(1))' };
        expect(session.evalCell(ledger, cell)).toMatchObject({ kind: 'value' });
        const checked = check(session, plus(2), ledger);
        expect(session.applySwap(checked.token)).toMatchObject({ ok: true, survivors: ledger });
        expect(session.evalCell(ledger, cell)).toMatchObject({ kind: 'value' });
        expect(output.join('')).toBe('say 2\nsay 3\n');
    });

    it('forgets everything on reset', () => {
        const { session } = sessionOf(engine);
        session.start(`${plus(1)}f(1)\n`, path);
        const checked = check(session, plus(2));
        session.reset();
        expect(session.status()).toEqual({ kind: 'idle', entry: false });
        expect(session.source).toBeUndefined();
        expect(session.program).toBeUndefined();
        expect(session.advance()).toEqual({ kind: 'idle' });
        expect(session.applySwap(checked.token).ok).toBe(false);
    });

    it('reports a document that cannot be loaded, and can go on from there', () => {
        const source = `${broken + plus(1)}f(1)\n`;
        const { session } = sessionOf(engine, { edit: breakMarked });
        const started = session.start(source, path);
        if (started.ok) throw new Error('the broken document started');
        expect(session.status()).toMatchObject({
            kind: 'failed',
            entry: true,
            detail: started.message,
        });
        expect(session.source).toBe(source);
        expect(session.fullReload(source, path, [])).toEqual(started);
        expect(session.advance()).toEqual({ kind: 'idle' });
        expect(session.evalCell([], { id: 'sum', text: '1 + 1' })).toMatchObject({ value: '2' });
        expect(session.applySwap(check(session, plus(2)).token).ok).toBe(true);
        expect(session.evalCell([], callF)).toMatchObject({ value: '3' });
    });

    it('evaluates and swaps before a document is started', () => {
        const { session } = sessionOf(engine);
        expect(session.evalCell([], { id: 'sum', text: '1 + 1' })).toMatchObject({ value: '2' });
        expect(session.applySwap(check(session, `${plus(1)}f(5)\n`).token).ok).toBe(true);
        expect(session.evalCell([], callF)).toMatchObject({ value: '2' });
        expect(next(session)).toMatchObject({ kind: 'cell', outcome: { value: '6' } });
    });

    it('reports two removed operations that read the same once', () => {
        const { session } = sessionOf(engine, {
            edit: (info, source) => {
                const twins = ['a/definition/ping', 'b/definition/ping'].map((definition) => ({
                    ...info.program.imports.find((one) => !one.quantified.length)!,
                    definition,
                }));
                return {
                    ...info,
                    program: { ...info.program, imports: [...info.program.imports, ...twins] },
                    hosted: {
                        platform: 'twins',
                        operations: source.startsWith('//')
                            ? []
                            : twins.map((twin) => ({ id: twin.definition })),
                    },
                };
            },
        });
        session.start(plus(1), path);
        expect(check(session, `//\n${plus(1)}`).disagreements).toHaveLength(1);
    });

    it('has an entry after a swap when the new document has one', () => {
        const entryAfter = (from: string, to: string) => {
            const { session } = sessionOf(engine);
            session.start(from, path);
            session.stop();
            expect(session.applySwap(check(session, to).token).ok).toBe(true);
            session.stop();
            return session.status();
        };
        const withMain = `${plus(1)}fn main() { Console.print("hi") }\n`;
        expect(entryAfter(withMain, plus(1))).toMatchObject({ kind: 'idle', entry: false });
        expect(entryAfter(plus(1), withMain)).toMatchObject({ kind: 'exited', entry: true });
    });

    it('calls the host from a candidate that does not name its operations', () => {
        const { session, output } = sessionOf(engine, {
            edit: (info, source) =>
                source.startsWith(broken)
                    ? { ...info, hosted: { ...info.hosted!, hostOperations: undefined } }
                    : info,
        });
        const document = (text: string) => `${demoIo}fn say() { Console.print("${text}") }
fn main() {
    say()
    Console.waitKey(0)
    say()
}
`;
        session.start(document('one'), path);
        const waiting = next(session);
        if (waiting.kind !== 'suspended') throw new Error(`unexpected ${waiting.kind}`);
        const checked = check(session, `${broken}${document('two')}`);
        expect(session.applySwap(checked.token).ok).toBe(true);
        expect(session.resume(waiting.request, 'x').kind).toBe('complete');
        expect(output.join('')).toBe('one\ntwo\n');
    });

    it('stops a prompt cell at the step limit, and nothing else', () => {
        const count = 'fn count(mut n) { if dup(~n) == 0 then 0 else count(n - 1) }\n';
        const { session } = sessionOf(engine, { limits: { maxSteps: 2_000 } });
        session.start(`${count}count(5000)\ncount(5001)\n`, path);
        // A cell of the document has no limit.
        expect(next(session)).toMatchObject({ kind: 'cell', outcome: { value: '0' } });
        const stopped = {
            kind: 'error',
            diagnostics: [
                {
                    code: 'reference-step-limit',
                    help: ['the cell ran past its budget of 2000 steps and was stopped'],
                },
            ],
        };
        // In the document's code, in the cell's own, and in a cycle of calls.
        expect(session.evalCell([], { id: 'a', text: 'count(5000)' })).toMatchObject(stopped);
        const spin = 'fn spin(n) { spin(n + 1) }\nspin(0)';
        expect(session.evalCell([], { id: 'b', text: spin })).toMatchObject(stopped);
        const cycle = 'fn ping(n) { pong(n) }\nfn pong(n) { ping(n) }\nping(0)';
        expect(session.evalCell([], { id: 'c', text: cycle })).toMatchObject({ kind: 'error' });
        // Each cell has the whole limit, and the document still has none.
        expect(session.evalCell([], { id: 'd', text: 'count(50)' })).toMatchObject({ value: '0' });
        expect(next(session)).toMatchObject({ kind: 'cell', outcome: { value: '0' } });
    });
});

/** A session over plain sources with an entry, stopped at a safe point inside its calls. */
function startedPlain(engine: Engine, source: string, polls = 4): HotSession {
    const options = {
        loadDocument: (text: string) => ({
            ok: true as const,
            info: { program: checkSource(text, { platform: defaultPlatformSelection() }) },
        }),
    };
    const session =
        engine === 'ts'
            ? createTsHotSession({ ...options, hostOperations: {} })
            : createHotSession({ ...options, pollEvery: 5 });
    expect(session.start(source, path).ok).toBe(true);
    // Compiled code has no polls: there the program runs to its end.
    if (engine === 'ts') expect(session.advance().kind).toBe('complete');
    else for (let i = 0; i < polls; i++) expect(session.advance().kind).toBe('poll');
    return session;
}

describe.each(engines)('a changed nominal declaration (%s)', (engine) => {
    /** A loop that holds a `P`, and what makes and reads one. */
    const program = (types: string, made: string, shown: string) => `${types}
fn make(): P { ${made} }
fn show(p: P): Int { ${shown} }
fn go(p: P, n: Int): Int { if n == 0 then { show(p) } else { go(p, n - 1) } }
go(make(), 3)
`;
    const before = program('type P := {a: Int}', 'P.{a: 1}', 'p.a');

    it('is a disagreement that shows both declarations', () => {
        const session = startedPlain(engine, before);
        const after = program('type P := {a: String, b: Int}', 'P.{a: "x", b: 7}', 'p.b');
        expect(check(session, after).disagreements).toContainEqual({
            kind: 'definition',
            name: 'go',
            oldType: expect.stringMatching(/P.* with @source@P := {a: Int}$/),
            newType: expect.stringMatching(/P.* with @source@P := {a: String, b: Int}$/),
        });
    });

    it('still swaps a body, and a type that nothing uses', () => {
        const extra = (held: string) => `type P := {a: Int}\ntype Unused := ${held}`;
        const session = startedPlain(engine, program(extra('Int'), 'P.{a: 1}', 'p.a'));
        const checked = check(session, program(extra('String'), 'P.{a: 1}', 'p.a + 10'));
        expect(checked.disagreements).toEqual([]);
        expect(session.applySwap(checked.token)).toMatchObject({ ok: true, changed: [] });
        if (engine === 'reference') expect(next(session)).toEqual({ kind: 'complete', value: 11 });
    });

    it.each([
        [
            'nested',
            (t: string) => `type Inner := {x: ${t}}\ntype P := {inner: Inner}`,
            (v: string) => `P.{inner: Inner.{x: ${v}}}`,
            '@source@Inner := {x: Int}',
        ],
        [
            'nested in a type argument',
            (t: string) => `type Inner := {x: ${t}}\ntype P := {inner: List(Inner)}`,
            (v: string) => `P.{inner: [Inner.{x: ${v}}]}`,
            '@source@Inner := {x: Int}',
        ],
        [
            'recursive',
            (t: string) => `type P := [End, More(${t}, P)]`,
            (v: string) => `P.More(${v}, P.End)`,
            '@source@P := [End, More(Int, @source@P)]',
        ],
        [
            'opaque',
            (t: string) => `type opaque P := ${t}`,
            (v: string) => `P.(${v})`,
            '@source@P := Int',
        ],
        [
            'generic',
            (t: string) => `type Box(a) := {held: a, tag: ${t}}\ntype P := {box: Box(Int)}`,
            (v: string) => `P.{box: Box.{held: 1, tag: ${v}}}`,
            '@source@Box(a) := {held: a, tag: Int}',
        ],
    ])('is seen when it is %s', (_name, types, made, declared) => {
        const source = (type: string, value: string, shown = '1') =>
            program(types(type), made(value), shown);
        const session = startedPlain(engine, source('Int', '1'));
        expect(check(session, source('Int', '2', '2')).disagreements).toEqual([]);
        const found = check(session, source('String', '"x"')).disagreements;
        expect(found.find((one) => one.name === 'go')?.oldType).toEndWith(`, with ${declared}`);
    });
});

describe('a changed nominal declaration (reference)', () => {
    const types = ['type P := {a: Int}', 'type P := {a: String, b: Int}'] as const;

    it('is a disagreement when only a value inside a live body has the type', () => {
        const source = (type: string, made: string, read: string) => `${type}
fn wait(n: Int): Int { if n == 0 then { 0 } else { wait(n - 1) } }
fn run(n: Int): Int {
    let p = ${made}
    let waited = wait(n)
    p.${read} + waited
}
run(20)
`;
        const session = startedPlain('reference', source(types[0], 'P.{a: 1}', 'a'), 6);
        const { disagreements } = check(session, source(types[1], 'P.{a: "x", b: 7}', 'b'));
        expect(disagreements).toContainEqual({
            kind: 'type',
            name: 'run',
            oldType: '@source@P, with @source@P := {a: Int}',
            newType: '@source@P, with @source@P := {a: String, b: Int}',
        });
        expect(disagreements.every((one) => one.kind === 'type')).toBe(true);
    });

    it('leaves an old entry on the definitions that read its values', () => {
        // Nothing has called `show` when the swap comes, so it is not live.
        const source = (type: string, made: string, read: string) => `${type}
fn wait(n: Int): Int { if n == 0 then { 0 } else { wait(n - 1) } }
fn show(p: P): Int { p.${read} }
{
    let p = ${made}
    let waited = wait(20)
    show(p) + waited
}
`;
        const session = startedPlain('reference', source(types[0], 'P.{a: 1}', 'a'), 6);
        const checked = check(session, source(types[1], 'P.{a: "x", b: 7}', 'b'));
        expect(checked.disagreements).toEqual([]);
        expect(session.applySwap(checked.token)).toMatchObject({ ok: true, changed: ['show'] });
        expect(next(session)).toEqual({ kind: 'complete', value: 1 });
    });
});

describe('where the hot engines differ', () => {
    it('a removed definition: reference allows it unless it is live, compiled disagrees', () => {
        const disagreements = (engine: Engine) => {
            const { session } = sessionOf(engine);
            session.start(`${plus(1)}fn g(x) { x }\n`, path);
            return check(session, plus(1)).disagreements;
        };
        expect(disagreements('reference')).toEqual([]);
        expect(disagreements('ts')).toMatchObject([{ kind: 'definition', name: 'g' }]);
    });
});
