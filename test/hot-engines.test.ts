// What the reference and compiled TypeScript hot sessions share, and where they differ on purpose
// or by accident: failures, and the state that each leaves behind.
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
        // The reference engine throws; the compiled engine refuses.
        if (engine === 'reference') expect(() => session.applySwap(checked.token)).toThrow();
        else expect(session.applySwap(checked.token)).toMatchObject({ ok: false });
        expect(session.source).toBe(plus(1));
        expect(session.status().kind).toBe('idle');
        expect(session.evalCell([], callF)).toMatchObject({ value: '2' });
        // The candidate is spent.
        expect(session.applySwap(checked.token)).toMatchObject({
            message: `No checked candidate ${checked.token} to apply`,
        });
    });

    it('has adopted the document, but not its cells, when a survivor cannot be loaded', () => {
        // Prompt fragments normally hold only declarations, which need no loading. This one has an
        // expression, and its program is broken once the swap has been checked.
        let breaks = false;
        const survivor = { id: 'late', text: 'fn lateF(x) { x }\nlateF(1)' };
        const { session } = sessionOf(engine, {
            makeCellChecker: (source, at) => {
                const inner = playgroundPromptChecker(source, { typeErrors: 'defer', path: at });
                return (request) => {
                    const result = inner(request);
                    return breaks ? { ...result, program: breakProgram(result.program) } : result;
                };
            },
        });
        session.start(plus(1), path);
        const candidate = `${plus(2)}f(1)\n`;
        const checked = check(session, candidate, [survivor]);
        expect(checked.survivors).toEqual([survivor]);
        breaks = true;
        expect(() => session.applySwap(checked.token)).toThrow();
        expect(session.source).toBe(candidate);
        expect(session.status().kind).toBe('idle');
        expect(session.advance()).toEqual({ kind: 'idle' });

        // A full reload has started the document by then.
        expect(() => session.fullReload(candidate, path, [survivor])).toThrow();
        expect(session.source).toBe(candidate);
        expect(session.status().kind).toBe('running');
    });

    it('registers the definitions of a survivor again over the new document', () => {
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
});

describe('where the hot engines differ', () => {
    it('a document that cannot be loaded: reference throws, compiled reports it', () => {
        const source = `${broken + plus(1)}f(1)\n`;
        const reference = sessionOf('reference', { edit: breakMarked }).session;
        expect(() => reference.start(source, path)).toThrow();
        expect(reference.status()).toEqual({ kind: 'idle', entry: false });
        expect(reference.source).toBe(source);

        const compiled = sessionOf('ts', { edit: breakMarked }).session;
        const started = compiled.start(source, path);
        if (started.ok) throw new Error('the broken document started');
        expect(compiled.status()).toMatchObject({
            kind: 'failed',
            entry: true,
            detail: started.message,
        });
        expect(compiled.source).toBe(source);
        expect(compiled.fullReload(source, path, [])).toEqual(started);
        // There is no runtime to run a cell on, or to swap against.
        expect(compiled.advance()).toEqual({ kind: 'idle' });
        expect(compiled.evalCell([], callF)).toMatchObject({
            kind: 'error',
            diagnostics: [{ message: 'No REPL runtime is loaded' }],
        });
        const checked = check(compiled, plus(1));
        expect(compiled.applySwap(checked.token)).toEqual({
            ok: false,
            message: 'No running document to swap against',
        });
        expect(compiled.source).toBe(source);
    });

    it('before a document is started: only the reference engine evaluates and swaps', () => {
        const cell = { id: 'sum', text: '1 + 1' };
        const reference = sessionOf('reference').session;
        expect(reference.evalCell([], cell)).toMatchObject({ value: '2' });
        expect(reference.applySwap(check(reference, plus(1)).token).ok).toBe(true);
        expect(reference.evalCell([], callF)).toMatchObject({ value: '2' });

        const compiled = sessionOf('ts').session;
        expect(compiled.evalCell([], cell)).toMatchObject({
            diagnostics: [{ message: 'No REPL runtime is loaded' }],
        });
        expect(compiled.applySwap(check(compiled, plus(1)).token)).toEqual({
            ok: false,
            message: 'No running document to swap against',
        });
    });

    it('a survivor that no longer checks: reference skips it, compiled refuses', () => {
        const apply = (engine: Engine) => {
            let refuses = false;
            const { session } = sessionOf(engine, {
                makeCellChecker: (source, at) => {
                    const inner = playgroundPromptChecker(source, {
                        typeErrors: 'defer',
                        path: at,
                    });
                    return (request) => {
                        if (refuses) throw new Error('no longer checks');
                        return inner(request);
                    };
                },
            });
            session.start(plus(1), path);
            const candidate = `${plus(2)}f(1)\n`;
            const checked = check(session, candidate, [{ id: 'g', text: 'fn g(x) { x }' }]);
            refuses = true;
            const applied = session.applySwap(checked.token);
            // Either way, the document has been adopted.
            expect(session.source).toBe(candidate);
            return { applied, status: session.status().kind };
        };
        expect(apply('reference')).toMatchObject({
            applied: { ok: true, cells: { resumed: true } },
            status: 'running',
        });
        // Its cells have not.
        expect(apply('ts')).toEqual({
            applied: { ok: false, message: 'no longer checks' },
            status: 'idle',
        });
    });

    it('a removed definition: reference allows it unless it is live, compiled disagrees', () => {
        const disagreements = (engine: Engine) => {
            const { session } = sessionOf(engine);
            session.start(`${plus(1)}fn g(x) { x }\n`, path);
            return check(session, plus(1)).disagreements;
        };
        expect(disagreements('reference')).toEqual([]);
        expect(disagreements('ts')).toMatchObject([{ kind: 'definition', name: 'g' }]);
    });

    it('two removed operations that read the same: only the reference engine reports one', () => {
        const disagreements = (engine: Engine) => {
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
            return check(session, `//\n${plus(1)}`).disagreements;
        };
        expect(disagreements('reference')).toHaveLength(1);
        expect(disagreements('ts')).toHaveLength(2);
    });

    it('whether there is an entry: reference keeps the answer from the start of the run', () => {
        const entryAfter = (engine: Engine, from: string, to: string) => {
            const { session } = sessionOf(engine);
            session.start(from, path);
            session.stop();
            expect(session.applySwap(check(session, to).token).ok).toBe(true);
            session.stop();
            return session.status();
        };
        const withMain = `${plus(1)}fn main() { Console.print("hi") }\n`;
        expect(entryAfter('reference', withMain, plus(1))).toMatchObject({
            kind: 'exited',
            entry: true,
        });
        expect(entryAfter('ts', withMain, plus(1))).toMatchObject({ kind: 'idle', entry: false });
        expect(entryAfter('reference', plus(1), withMain)).toMatchObject({ entry: false });
        expect(entryAfter('ts', plus(1), withMain)).toMatchObject({ entry: true });
    });

    it('host operations a candidate does not name: compiled uses those of the running document', () => {
        const { session, output } = sessionOf('ts', {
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

    it('the step limit: only the reference engine stops a long prompt cell', () => {
        const count = 'fn count(mut n) { if dup(~n) == 0 then 0 else count(n - 1) }\n';
        const evaluate = (engine: Engine) => {
            const { session } = sessionOf(engine, { limits: { maxSteps: 2_000 } });
            session.start(`${count}count(5000)\n`, path);
            // A cell of the document has no limit in either engine.
            expect(next(session)).toMatchObject({ kind: 'cell', outcome: { value: '0' } });
            return session.evalCell([], { id: 'long', text: 'count(5000)' });
        };
        expect(evaluate('reference')).toMatchObject({ kind: 'error' });
        expect(evaluate('ts')).toMatchObject({ kind: 'value', value: '0' });
    });
});
