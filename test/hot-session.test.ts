import { expect, it } from 'bun:test';
import { testPlatformSelection } from './platforms/test-platform.ts';
import { checkedEntry } from '../src/entry-boundary.ts';
import type { ForeignOperation } from '../src/eval-typed.ts';
import { checkSourceWithItems } from './backend/checked-source.ts';
import { createHotSession } from '../src/hot/session.ts';
import type { HotSession, HotStep } from '../src/hot/session-core.ts';
import type { ReplCheckedResult, ReplChecker, ReplFragment, ReplOutcome } from '../src/repl.ts';
import type { SourceRegistry } from '../src/sources.ts';
import { printSemanticType } from '../src/typed-ir/print-typed.ts';
import type { TypedProgram } from '../src/typed-ir/typed-ir.ts';
import {
    testFiles,
    testHostForeign,
    testHostProject,
    testNetwork,
    type TestFiles,
    type TestNetwork,
} from './platforms/test-host.ts';

/**
 * A document loader for the in-repo test platform. Each load rebuilds the project so checking is
 * real, but the file and network stores and the foreign hooks are shared, so a later load (or a
 * cell) sees state the running program wrote.
 */
function hostLoader() {
    const files: TestFiles = testFiles();
    const network: TestNetwork = testNetwork();
    const seed = 1234;
    const foreign = new Map<string, ForeignOperation>();
    return {
        files,
        network,
        foreign,
        loadDocument(source: string) {
            try {
                const project = testHostProject(source);
                const loaded = testHostForeign(project, files, seed, network);
                foreign.clear();
                for (const [id, operation] of loaded) foreign.set(id, operation);
                return {
                    ok: true as const,
                    info: {
                        program: project.program,
                        platform: 'test:host',
                        hosted: { platform: 'test:host', operations: project.operations },
                    },
                };
            } catch (error) {
                return {
                    ok: false as const,
                    message: error instanceof Error ? error.message : String(error),
                };
            }
        },
    };
}

/**
 * A document-aware cell checker for the test platform. The cell is checked on top of the
 * document, like the playground's prompt checker, and only the cell's expression is executable.
 */
function hostChecker(document: string): ReplChecker {
    return (request): ReplCheckedResult => {
        // The document's own entry is checked with its metrics wrapper, exactly as the loader
        // checked it. A trailing `()` keeps the test harness's wrapper off the cell expression,
        // so the cell's value comes back unwrapped; the decoy unit is dropped below.
        const project = testHostProject(`${checkedEntry(document)}\n${request.source}\n()`);
        const units = project.program.units;
        const expressions = units.filter((unit) => !unit.definition);
        const cellExpression = expressions.at(-2);
        const program: TypedProgram = {
            ...project.program,
            units: units.filter((unit) => unit.definition || unit === cellExpression),
        };
        return {
            program,
            items: cellExpression
                ? [
                      {
                          name: 'entry',
                          kind: 'entry',
                          type: printSemanticType(
                              cellExpression.signature.type,
                              cellExpression.signature.quantified,
                          ),
                          loc: Number.MAX_SAFE_INTEGER,
                      },
                  ]
                : [],
            diagnostics: [],
            sources: project.checked.graph.sources as SourceRegistry,
            hosted: { platform: 'test:host', operations: project.operations },
        };
    };
}

/** Load a source as plain single-file Laminar. */
function standaloneLoader(source: string) {
    try {
        const checked = checkSourceWithItems(source, { platform: testPlatformSelection() });
        if (checked.diagnostics.length)
            return {
                ok: false as const,
                message: checked.diagnostics.map((one) => one.message).join('\n'),
            };
        return { ok: true as const, info: { program: checked.program } };
    } catch (error) {
        return {
            ok: false as const,
            message: error instanceof Error ? error.message : String(error),
        };
    }
}

/** Check the cell against the document, like a host prompt checker, using the standalone check. */
function standaloneDocumentChecker(source: string): ReplChecker {
    return (request) => {
        const checked = checkSourceWithItems(`${source}\n${request.source}`, {
            platform: testPlatformSelection(),
        });
        return {
            program: checked.program,
            items: [],
            diagnostics: checked.diagnostics.map((one) => ({
                stage: one.stage,
                code: one.code,
                message: one.message,
                related: [],
                help: [...one.help],
            })),
        };
    };
}

type Suspended = Extract<HotStep, { kind: 'suspended' }>;

/** Advance until something other than a poll happens, counting safe points. */
function toStop(session: HotSession, answer?: unknown): { step: HotStep; polls: number } {
    let step = answer === undefined ? session.advance() : session.advance(answer);
    let polls = 0;
    while (step.kind === 'poll') {
        polls++;
        step = session.advance();
    }
    return { step, polls };
}

/** Resume a suspension and keep advancing to the next non-poll step. */
function resumeToStop(
    session: HotSession,
    request: number,
    value: unknown,
): { step: HotStep; polls: number } {
    let step = session.resume(request, value);
    let polls = 0;
    while (step.kind === 'poll') {
        polls++;
        step = session.advance();
    }
    return { step, polls };
}

function suspended(step: HotStep): Suspended {
    if (step.kind !== 'suspended')
        throw new Error(`expected a suspension, got ${JSON.stringify(step)}`);
    return step;
}

function value(outcome: ReplOutcome): string {
    if (outcome.kind !== 'value')
        throw new Error(`expected a value, got ${JSON.stringify(outcome)}`);
    return outcome.value;
}

function codes(outcome: ReplOutcome): string[] {
    return outcome.kind === 'error' ? outcome.diagnostics.map((one) => one.code) : [];
}

const tick = (text: string) => `fn tick(count) {
    Console.print("${text} \${!count}")
    Console.waitKey(0)
    tick(count + 1)
}
tick(0)`;

it('keeps a running frame and its locals across a compatible body swap', () => {
    const loader = hostLoader();
    let output = '';
    const session = createHotSession({
        loadDocument: loader.loadDocument,
        foreign: loader.foreign,
        stdout: (text) => {
            output += text;
        },
    });

    expect(session.start(tick('count')).ok).toBe(true);
    const first = suspended(toStop(session).step);
    expect(first.suspension.kind).toBe('key');
    expect(output).toBe('count 0\n');

    const checked = session.checkSwap(tick('step'), undefined, []);
    expect(checked.ok).toBe(true);
    if (!checked.ok) throw new Error(checked.message);
    expect(checked.disagreements).toEqual([]);
    const applied = session.applySwap(checked.token);
    expect(applied.ok).toBe(true);

    output = '';
    const next = suspended(resumeToStop(session, first.request, 'x').step);
    expect(output).toBe('step 1\n');
    expect(next.suspension.kind).toBe('key');
});

it('lets a cell observe live platform state and defines a function for a later cell', () => {
    const loader = hostLoader();
    let output = '';
    const session = createHotSession({
        loadDocument: loader.loadDocument,
        makeCellChecker: (source) => hostChecker(source),
        foreign: loader.foreign,
        stdout: (text) => {
            output += text;
        },
    });

    const source = `fn setup() {
    File.writeFile("note", [:104, :105:])
    Console.waitKey(0)
}
setup()`;
    expect(session.start(source).ok).toBe(true);
    const paused = suspended(toStop(session).step);
    expect(paused.suspension.kind).toBe('key');

    const printed = session.evalCell([], {
        id: 'print',
        text: 'try { Console.print("from cell") } catch { IoError(_) -> () }',
    });
    expect(printed.kind).toBe('value');
    expect(output.endsWith('from cell\n')).toBe(true);

    const ledger: ReplFragment[] = [];
    const declared = session.evalCell([], { id: 'twice', text: 'fn twice(n) { n * 2 }' });
    expect(declared.kind).toBe('declared');
    if (declared.kind === 'declared') ledger.push(declared.fragment);
    expect(value(session.evalCell(ledger, { id: 'call', text: 'twice(21)' }))).toBe('42');

    const read = session.evalCell([], {
        id: 'read',
        text: 'try { File.readBytes("note") } catch { IoError(_) -> [:U8.fromInteger(0):] }',
    });
    expect(read.kind).toBe('value');
    expect(value(read)).toContain('104');
});

it('refuses a signature change, keeps the old program, and full-reloads on request', () => {
    const loader = hostLoader();
    let output = '';
    const session = createHotSession({
        loadDocument: loader.loadDocument,
        foreign: loader.foreign,
        stdout: (text) => {
            output += text;
        },
    });

    const ints = tick('count');
    const floats = `fn tick(count: Float) {
    Console.print("float \${!count}")
    Console.waitKey(0)
    tick(count + 1.0)
}
tick(0.0)`;
    expect(session.start(ints).ok).toBe(true);
    const paused = suspended(toStop(session).step);
    const status = session.status();
    expect(status.kind).toBe('key');

    const checked = session.checkSwap(floats, undefined, []);
    expect(checked.ok).toBe(true);
    if (!checked.ok) throw new Error(checked.message);
    expect(checked.disagreements).toContainEqual(
        expect.objectContaining({ kind: 'definition', name: 'tick' }),
    );
    // Nothing was mutated: same status, same suspended frame, same old output.
    expect(session.status()).toEqual(status);
    output = '';
    const next = suspended(resumeToStop(session, paused.request, 'x').step);
    expect(output).toBe('count 1\n');
    expect(next.suspension.kind).toBe('key');

    const reloaded = session.fullReload(floats, undefined, []);
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) throw new Error(reloaded.message);
    expect(reloaded.status.kind).toBe('running');

    output = '';
    expect(suspended(toStop(session).step).suspension.kind).toBe('key');
    expect(output).toBe('float 0\n');
});

it('reports REPL fragments that no longer check against a candidate', () => {
    const session = createHotSession({
        loadDocument: standaloneLoader,
        makeCellChecker: (source) => standaloneDocumentChecker(source),
    });
    expect(session.start('fn f(n) { n + 1 }').ok).toBe(true);

    const declared = session.evalCell([], { id: 'use-f', text: 'fn useF(n) { f(n) }' });
    expect(declared.kind).toBe('declared');
    if (declared.kind !== 'declared') return;

    const checked = session.checkSwap('fn g(n) { n + 1 }', undefined, [declared.fragment]);
    expect(checked.ok).toBe(true);
    if (!checked.ok) throw new Error(checked.message);
    expect(checked.drops).toHaveLength(1);
    expect(checked.drops[0]!.cell).toBe('use-f');
    expect(checked.drops[0]!.names).toEqual(['useF']);
    expect(checked.survivors).toEqual([]);
});

it('reports a cell fault and keeps the session usable', () => {
    const session = createHotSession({ loadDocument: standaloneLoader });
    expect(session.start('fn f(n) { n + 1 }').ok).toBe(true);

    const faulted = session.evalCell([], { id: 'boom', text: 'panic("boom")' });
    expect(faulted.kind).toBe('error');
    expect(value(session.evalCell([], { id: 'after', text: '1 + 1' }))).toBe('2');
});

it('refuses a cell that would wait for input instead of hanging', () => {
    const loader = hostLoader();
    const session = createHotSession({
        loadDocument: loader.loadDocument,
        makeCellChecker: (source) => hostChecker(source),
        foreign: loader.foreign,
        stdout: () => {},
    });
    expect(session.start('fn idle() { () }').ok).toBe(true);

    const outcome = session.evalCell([], {
        id: 'input',
        text: 'try { Console.getInput("") } catch { IoError(_) -> "" }',
    });
    expect(outcome.kind).toBe('error');
    expect(codes(outcome)).toContain('hot-cell-suspends');
});

it('yields poll safe points before a suspension', () => {
    const loader = hostLoader();
    const session = createHotSession({
        loadDocument: loader.loadDocument,
        foreign: loader.foreign,
        stdout: () => {},
        pollEvery: 2,
    });
    expect(session.start(tick('count')).ok).toBe(true);

    const { step, polls } = toStop(session);
    expect(polls).toBeGreaterThan(0);
    expect(step.kind).toBe('suspended');
    expect(session.status().kind).toBe('key');
});

it('swaps the body of a function with a where clause, and of the member it calls', () => {
    const loader = hostLoader();
    let output = '';
    const session = createHotSession({
        loadDocument: loader.loadDocument,
        makeCellChecker: (source) => hostChecker(source),
        foreign: loader.foreign,
        stdout: (text) => {
            output += text;
        },
    });
    const source = (before: string, name: string) => `type Name := String
impl Name { fn show(Name.(text)) { "\${text}${name}" } }
render :: (a) => String where [a.show : (a) => String]
fn render(x) { "${before}\${x.show()}" }
fn loop() {
    Console.print(render(Name.("ada")))
    Console.waitKey(0)
    loop()
}
loop()`;
    expect(session.start(source('', '')).ok).toBe(true);
    let paused = suspended(toStop(session).step);
    expect(output).toBe('ada\n');
    for (const [before, name, shown] of [
        ['hi ', '', 'hi ada\n'],
        ['hi ', '!', 'hi ada!\n'],
    ] as const) {
        const checked = session.checkSwap(source(before, name), undefined, []);
        if (!checked.ok) throw new Error(checked.message);
        expect(checked.disagreements).toEqual([]);
        // Neither edit changes an interface, that of the instance of `render` included.
        const applied = session.applySwap(checked.token);
        expect(applied).toMatchObject({ ok: true, changed: [] });
        output = '';
        paused = suspended(resumeToStop(session, paused.request, 'x').step);
        expect(output).toBe(shown);
    }
    const cell = session.evalCell([], { id: 'c', text: 'render(Name.("bo"))' });
    expect(value(cell)).toBe('"hi bo!"');
});
