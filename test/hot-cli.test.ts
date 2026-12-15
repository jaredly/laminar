import { expect, it } from 'bun:test';
import { checkedEntry } from '../src/entry-boundary.ts';
import type { ForeignOperation } from '../src/eval-typed.ts';
import { checkSourceWithItems } from '../src/frontend.ts';
import {
    runHotCli,
    type HotCliHost,
    type HotCliInput,
    type HotCliOutput,
    type HotCliOptions,
} from '../src/hot/cli.ts';
import type { ReplCheckedResult, ReplChecker } from '../src/repl.ts';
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

/** The watched file: its text and a version a test bumps when it edits the text. */
type Watched = { text: string; version: number };

/**
 * A document loader over the in-repo test platform. Each load re-checks the project, but the
 * file and network stores and the foreign hooks are shared, so a later load (or a cell) sees
 * state the running program wrote. The watched text is what hot reload reads.
 */
function hostLoader(watched: Watched) {
    const files: TestFiles = testFiles();
    const network: TestNetwork = testNetwork();
    const seed = 1234;
    const foreign = new Map<string, ForeignOperation>();
    return {
        files,
        network,
        foreign,
        watched,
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
        readSource: () => watched.text,
        sourceVersion: () => watched.version,
    } satisfies HotCliHost & { files: TestFiles; network: TestNetwork; watched: Watched };
}

/**
 * A document-aware cell checker for the test platform: the cell is checked on top of the
 * document, like the playground's prompt checker, and only the cell's expression is executable.
 */
function hostChecker(document: string): ReplChecker {
    return (request): ReplCheckedResult => {
        // A trailing `()` keeps the harness's checked-entry wrapper off the cell expression, so
        // the cell's value comes back unwrapped; that decoy unit is dropped below.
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
        const checked = checkSourceWithItems(source);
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

/** One scripted read: a literal value, end of input, or a callback that may edit the file. */
type Scripted = string | undefined | (() => string | undefined);

/**
 * Scripted terminal input. Lines and keys have separate queues. A callback runs when its slot is
 * read, so a test can edit the watched file at a chosen safe point. An empty queue is end of
 * input. Calls are recorded for tests that care about how often input was requested.
 */
function scriptedInput(script: { lines?: Scripted[]; keys?: Scripted[] }): HotCliInput & {
    calls: string[];
} {
    const lines = [...(script.lines ?? [])];
    const keys = [...(script.keys ?? [])];
    const calls: string[] = [];
    const next = (queue: Scripted[], kind: string): string | undefined => {
        const value = queue.shift();
        const resolved = typeof value === 'function' ? value() : value;
        calls.push(`${kind}:${resolved === undefined ? 'eof' : resolved}`);
        return resolved;
    };
    return { calls, line: () => next(lines, 'line'), key: () => next(keys, 'key') };
}

/** Output that keeps everything written, in order, across both channels. */
function capture(): { text(): string; output: HotCliOutput } {
    let text = '';
    return {
        text: () => text,
        output: {
            write: (chunk) => {
                text += chunk;
            },
            error: (chunk) => {
                text += chunk;
            },
        },
    };
}

const tickText = (text: string) => `fn tick(count) {
    Console.print("${text} \${!count}")
    Console.waitKey(0)
    tick(count + 1)
}
tick(0)`;

const floats = `fn tick(count: Float) {
    Console.print("float \${!count}")
    Console.waitKey(0)
    tick(count + 1.0)
}
tick(0.0)`;

/** A program that waits for keys forever, for cells submitted at a safe point. */
const hold = `fn hold() {
    Console.waitKey(0)
    hold()
}
hold()`;

function run(
    options: Omit<HotCliOptions, 'file' | 'repl' | 'hotReload'> &
        Partial<Pick<HotCliOptions, 'repl' | 'hotReload'>>,
): number {
    return runHotCli({
        file: '/app/main.lm',
        repl: false,
        hotReload: true,
        ...options,
    });
}

it('keeps the suspended frame and its state across a compatible body edit', () => {
    const watched: Watched = { text: tickText('tick'), version: 0 };
    const loader = hostLoader(watched);
    const input = scriptedInput({
        keys: [
            () => {
                watched.text = tickText('step');
                watched.version += 1;
                return 'a';
            },
            'a',
            undefined,
        ],
    });
    const { text, output } = capture();

    const status = run({
        source: watched.text,
        host: loader,
        input,
        output,
        reloadIntervalMs: 0,
        pollEvery: 1,
    });

    expect(status).toBe(0);
    expect(text()).toContain('tick 0');
    expect(text()).toContain('step 1');
    // The suspended frame resolved the edited body: it did not run the old `tick` at count 1.
    expect(text()).not.toContain('tick 1');
});

it('appends REPL cells at a key safe point without disturbing the program', () => {
    const watched: Watched = { text: hold, version: 0 };
    const loader = hostLoader(watched);
    const input = scriptedInput({
        keys: [':', ':', undefined],
        lines: ['fn twice(n) { n * 2 }', 'twice(21)'],
    });
    const { text, output } = capture();

    const status = run({
        source: watched.text,
        host: { ...loader, makeCellChecker: (source: string) => hostChecker(source) },
        input,
        output,
        repl: true,
    });

    expect(status).toBe(0);
    expect(text()).toContain('twice');
    expect(text()).toContain('42 : Int');
    expect(text()).not.toContain('runtime error');
});

it('refuses a type change and keeps the old program when the restart is declined', () => {
    const watched: Watched = { text: tickText('tick'), version: 0 };
    const loader = hostLoader(watched);
    const input = scriptedInput({
        keys: [
            () => {
                watched.text = floats;
                watched.version += 1;
                return 'a';
            },
            'a',
            undefined,
        ],
        lines: ['n'],
    });
    const { text, output } = capture();

    const status = run({
        source: watched.text,
        host: loader,
        input,
        output,
        reloadIntervalMs: 0,
        pollEvery: 1,
    });

    expect(status).toBe(0);
    expect(text()).toContain('tick:');
    expect(text()).toContain('changed to');
    expect(text()).toContain('kept the running program and its old definitions');
    // The old program keeps running with its state.
    expect(text()).toContain('tick 1');
});

it('restarts on confirmation, discarding state and running the new program', () => {
    const watched: Watched = { text: tickText('tick'), version: 0 };
    const loader = hostLoader(watched);
    const input = scriptedInput({
        keys: [
            () => {
                watched.text = floats;
                watched.version += 1;
                return 'a';
            },
            undefined,
        ],
        lines: ['y'],
    });
    const { text, output } = capture();

    const status = run({
        source: watched.text,
        host: loader,
        input,
        output,
        reloadIntervalMs: 0,
        pollEvery: 1,
    });

    expect(status).toBe(0);
    expect(text()).toContain('hot reload applied');
    expect(text()).toContain('float 0');
});

it('reports a cell fault and keeps the session usable', () => {
    const watched: Watched = { text: hold, version: 0 };
    const loader = hostLoader(watched);
    const input = scriptedInput({
        keys: [':', ':', undefined],
        lines: ['panic("boom")', '1 + 1'],
    });
    const { text, output } = capture();

    const status = run({
        source: watched.text,
        host: { ...loader, makeCellChecker: (source: string) => hostChecker(source) },
        input,
        output,
        repl: true,
    });

    expect(status).toBe(0);
    expect(text()).toContain('Panic');
    expect(text()).toContain('2 : Int');
});

it('accepts definitions in the prompt loop when the document has no entry', () => {
    const input = scriptedInput({ lines: ['fn f(n) { n + 1 }', 'f(41)', ':quit'] });
    const { text, output } = capture();

    const status = run({
        source: 'fn unused() { () }',
        host: { loadDocument: standaloneLoader, readSource: () => '', sourceVersion: () => 0 },
        input,
        output,
        repl: true,
    });

    expect(status).toBe(0);
    expect(text()).toContain('hot> ');
    expect(text()).toContain('42 : Int');
});

it('runs a plain program to completion and returns its status', () => {
    const { text, output } = capture();
    const status = run({
        source: '1 + 2',
        host: { loadDocument: standaloneLoader, readSource: () => '', sourceVersion: () => 0 },
        input: scriptedInput({}),
        output,
        hotReload: false,
    });

    expect(status).toBe(3);
    expect(text()).toContain('exit status 3');
});
