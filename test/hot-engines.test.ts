// The reference and compiled TypeScript hot sessions behave the same, also in failures and the state
// that each leaves behind. The one difference is on purpose, and is at the end.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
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

    it('runs tasks from a prompt cell and from a definition of the document', () => {
        const { session } = sessionOf(engine);
        session.start(
            `${plus(1)}fn hold(own ~t) { Task.await(~t) }
fn both(n) { let a = ~async f(n)\n let b = ~async f(n * 10)\n (Task.await(~b), Task.await(~a)) }
fn slow() ~{\n lens n <- 1\n let t = ~async f(n)\n let _ = Task.await(~t)\n ()\n }
fn stopped() { let t = ~async (fn () { let x = ~slow()\n dup(~x) })()\n Task.cancel(~t)\n 4 }
`,
            path,
        );
        const cell = (text: string) => session.evalCell([], { id: 'cell', text });
        expect(cell('Task.await(~async f(1))')).toMatchObject({ value: '2' });
        expect(cell('both(2)')).toMatchObject({ value: '(21, 3)' });
        expect(cell('hold(~async both(1))')).toMatchObject({ value: '(11, 2)' });
        expect(cell('stopped()')).toMatchObject({ value: '4' });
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
        const count = 'fn count(mut n) { if dup(~n) == 0 { 0 } else { count(n - 1) } }\n';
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
