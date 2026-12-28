import { expect, it } from 'bun:test';
import { testPlatformSelection } from './platforms/test-platform.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkedEntry } from '../src/entry-boundary.ts';
import type { ForeignOperation } from '../src/eval-typed.ts';
import { checkSourceWithItems } from './backend/checked-source.ts';
import {
    renderDisagreements,
    runHotCli,
    type HotCliHost,
    type HotCliInput,
    type HotCliOutput,
    type HotCliOptions,
    type HotReplLink,
} from '../src/hot/cli.ts';
import type { ReplCheckedResult, ReplChecker } from '../src/repl.ts';
import type { SourceRegistry } from '../src/sources.ts';
import { printSemanticType } from '../src/typed-ir/print-typed.ts';
import type { TypedProgram } from '../src/typed-ir/typed-ir.ts';
import { registerPlaygroundFiles } from '../web/bundled-platforms.ts';
import { bundledPlaygroundFiles } from '../web/bundled-platform-files.ts';
import { hotConstants, mountNumbers, observeInitializers } from './hot-constants.ts';
import { checkPlaygroundSource, playgroundPromptChecker } from '../web/platform.ts';
import { textGameOperations } from '../examples/platforms/text-game/host/browser/host.ts';
import { createBrowserHostAdapter } from '../src/browser-host-adapter.ts';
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

/** The snake acceptance app, mounted at the virtual path its platform header resolves against. */
const snakePath = '/playground/platforms/text-game/apps/snake-game.lm';
const snakeSource = readFileSync(
    join(import.meta.dir, '../examples/platforms/text-game/apps/snake-game.lm'),
    'utf8',
);

/**
 * A loader for the `local:text-game` snake app, mirroring `src/hot/cli-runner.ts`: the bundled
 * playground tree is mounted, the document is checked through the playground's platform path,
 * and the reference foreign hooks come from the shared `textGameOperations` through the adapter. `show` appends
 * frames instead of writing a terminal, so a test can inspect what the game rendered.
 */
function textGameLoader(watched: Watched) {
    registerPlaygroundFiles(bundledPlaygroundFiles);
    const foreign = new Map<string, ForeignOperation>();
    const frames: string[] = [];
    return {
        foreign,
        frames,
        watched,
        loadDocument(source: string) {
            const checked = checkPlaygroundSource(
                source,
                { path: snakePath, typeErrors: 'defer' },
                true,
            );
            if (checked.diagnostics.length)
                return {
                    ok: false as const,
                    message: checked.diagnostics.map((one) => one.message).join('\n'),
                };
            const hosted = checked.hosted;
            if (!hosted)
                return {
                    ok: false as const,
                    message: 'the text-game app did not resolve its bundled platform',
                };
            foreign.clear();
            const adapter = createBrowserHostAdapter(
                textGameOperations(
                    (text) => frames.push(text),
                    (kind, payload) => ({ op: 'platform', kind, payload }),
                    // The food's place decides the score, so it cannot come from the clock.
                    { seed: 1234 },
                ),
                { hosted, program: checked.program },
            );
            for (const [id, operation] of adapter.foreign) foreign.set(id, operation);
            return {
                ok: true as const,
                info: {
                    program: checked.program,
                    sources: checked.sources,
                    platform: hosted.platform,
                    hosted: { platform: hosted.platform, operations: hosted.operations },
                },
            };
        },
        readSource: () => watched.text,
        sourceVersion: () => watched.version,
    } satisfies HotCliHost & { frames: string[]; watched: Watched };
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

/** One scripted read: a literal value, end of input, or a callback that may edit the file. */
type Scripted = string | undefined | (() => string | undefined);

/** One scripted frame: its keys, end of input, or a callback that may edit the file. */
type ScriptedFrame = string[] | undefined | (() => string[] | undefined);

/**
 * Scripted terminal input. Lines, keys and frames have separate queues. A callback runs when its
 * slot is read, so a test can edit the watched file at a chosen safe point. An empty queue is end
 * of input. Calls are recorded for tests that care about how often input was requested.
 */
function scriptedInput(script: {
    lines?: Scripted[];
    keys?: Scripted[];
    frames?: ScriptedFrame[];
}): HotCliInput & {
    calls: string[];
} {
    const lines = [...(script.lines ?? [])];
    const keys = [...(script.keys ?? [])];
    const frames = [...(script.frames ?? [])];
    const calls: string[] = [];
    const next = (queue: Scripted[], kind: string): string | undefined => {
        const value = queue.shift();
        const resolved = typeof value === 'function' ? value() : value;
        calls.push(`${kind}:${resolved === undefined ? 'eof' : resolved}`);
        return resolved;
    };
    const frame = (milliseconds: number): string[] | undefined => {
        const value = frames.shift();
        const resolved = typeof value === 'function' ? value() : value;
        calls.push(`frame:${milliseconds}${resolved === undefined ? ':eof' : ''}`);
        return resolved;
    };
    return {
        calls,
        line: () => next(lines, 'line'),
        key: () => next(keys, 'key'),
        frame,
    };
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
    expect(text()).toContain('tick\n  prev: ');
    expect(text()).toContain('\n  new:  ');
    expect(text()).toContain('kept the running program and its old definitions');
    // The old program keeps running with its state.
    expect(text()).toContain('tick 1');
});

it('stacks prev and new types so arrows inside signatures stay readable', () => {
    expect(
        renderDisagreements([
            {
                kind: 'definition',
                name: 'main',
                oldType: '() -> ()',
                newType: '() -> () throws {Hie: ()}',
            },
            { kind: 'type', name: 'Gone', oldType: '{a: Int}' },
            { kind: 'definition', name: 'Added', newType: 'Int' },
            { kind: 'platform', name: 'Clock', oldType: 'Int', newType: 'Float' },
        ]),
    ).toBe(
        [
            'main',
            '  prev: () -> ()',
            '  new:  () -> () throws {Hie: ()}',
            'Gone',
            '  prev: {a: Int}',
            '  new:  —',
            'Added',
            '  prev: —',
            '  new:  Int',
            'platform Clock',
            '  prev: Int',
            '  new:  Float',
        ].join('\n'),
    );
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

it('animates a text game, hot-swaps display and fps, and ends on q', () => {
    const watched: Watched = { text: snakeSource, version: 0 };
    const loader = textGameLoader(watched);
    const displayEdited = snakeSource.replace('score: ${state.score}', 'SCORE: ${state.score}');
    const fpsEdited = displayEdited.replace('const fps = 8', 'const fps = 4');
    expect(displayEdited).not.toBe(snakeSource);
    expect(fpsEdited).not.toBe(displayEdited);

    const input = scriptedInput({
        frames: [
            // Two empty frames: the head advances right from (5, 5) while the game runs.
            [],
            [],
            // A same-type display edit applies at a safe point; the next frame reads it.
            () => {
                watched.text = displayEdited;
                watched.version += 1;
                return [];
            },
            [],
            [],
            // fps is re-read every iteration (decision 13), so the next window doubles.
            () => {
                watched.text = fpsEdited;
                watched.version += 1;
                return [];
            },
            [],
            [],
            // q sets `over`; the done frame is the last one and the entry returns 0.
            ['q'],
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
    const frames = loader.frames;
    // The initial frame is published before the first clock request.
    expect(frames[0]).toContain('score: 0');

    // The display edit reached a later frame without restarting the game: the head is still
    // advancing along row 5 (line 6, after the score header), not back at (5, 5).
    const swapped = frames.findIndex((frame) => frame.includes('SCORE:'));
    expect(swapped).toBeGreaterThan(0);
    const row = frames[swapped]!.split('\n')[6]!;
    expect(row.indexOf('O')).toBeGreaterThanOrEqual(6);

    // fps 8 -> 4: the recorded frame calls switch from 125 ms to 250 ms.
    expect(input.calls).toContain('frame:125');
    expect(input.calls).toContain('frame:250');

    // q ends it; the final rendered frame is the done frame and still shows the score.
    expect(frames.at(-1)).toContain('SCORE: 0');
    expect(text()).toContain('hot reload applied');
    expect(text()).not.toContain('runtime error');
});

/** A REPL in another terminal whose lines are submitted by the test, mid-run. */
function scriptedLink(answers: string[] = []) {
    const lines: string[] = [];
    let text = '';
    const link: HotReplLink = {
        poll: () => lines.shift(),
        line: () => lines.shift(),
        ask: (question) => {
            text += question;
            return answers.shift();
        },
        write: (chunk) => void (text += chunk),
        error: (chunk) => void (text += chunk),
    };
    return { link, submit: (line: string) => void lines.push(line), text: () => text };
}

it('serves a linked REPL while a text game waits, leaving the terminal to the game', () => {
    // `fps = 0` waits for a key, which must not keep the REPL waiting too.
    const watched: Watched = {
        text: snakeSource.replace('const fps = 8', 'const fps = 0'),
        version: 0,
    };
    const loader = textGameLoader(watched);
    const repl = scriptedLink();
    const terminal = capture();
    const input = scriptedInput({
        frames: [
            () => {
                repl.submit('width() + 1');
                return [];
            },
            [],
            // The game's own key, not a way into the REPL.
            [':'],
            () => {
                repl.submit(':quit');
                return [];
            },
        ],
    });
    const status = run({
        source: watched.text,
        host: {
            ...loader,
            makeCellChecker: (source) =>
                playgroundPromptChecker(source, { path: snakePath, typeErrors: 'defer' }),
        },
        input,
        output: terminal.output,
        link: repl.link,
        repl: true,
    });
    expect(status).toBe(0);
    expect(repl.text()).toBe('21 : Int\n');
    expect(terminal.text()).toBe('');
    // The first frame, and the one the `:` key advanced to.
    expect(loader.frames.length).toBe(2);
    expect(input.calls).toEqual(['frame:50', 'frame:50', 'frame:50', 'frame:50']);
});

it('asks a linked REPL before a restart, and tells both terminals how the program ended', () => {
    const watched: Watched = { text: snakeSource, version: 0 };
    const loader = textGameLoader(watched);
    const repl = scriptedLink(['y']);
    const terminal = capture();
    const retyped = snakeSource
        .replace('    over: Bool,', '    extra: Int,\n    over: Bool,')
        .replace('over: false}', 'extra: 1, over: false}');
    expect(retyped).not.toBe(snakeSource);
    let clock = 0;
    const input = scriptedInput({
        frames: [
            () => {
                watched.text = retyped;
                watched.version += 1;
                repl.submit(':reload');
                clock += 125;
                return [];
            },
            () => {
                clock += 125;
                return ['q'];
            },
        ],
    });
    const status = run({
        source: watched.text,
        host: loader,
        input,
        output: terminal.output,
        link: repl.link,
        repl: true,
        now: () => clock,
        reloadIntervalMs: Infinity,
    });
    expect(status).toBe(0);
    expect(repl.text()).toContain('Restart and discard state? [y/N] ');
    expect(repl.text()).toContain('hot reload applied');
    expect(repl.text()).toEndWith('exit status 0\n');
    expect(terminal.text()).toBe('exit status 0\n');
});

it('reuses computed constants across CLI reloads and prompt checks', () => {
    registerPlaygroundFiles(bundledPlaygroundFiles);
    mountNumbers(5);
    let source = hotConstants(0);
    const options = { path: '/playground/hot-cli.lm', typeErrors: 'defer' as const, cells: true };
    const { text, output } = capture();
    observeInitializers((take) => {
        const input = scriptedInput({
            lines: [
                'pair',
                () => {
                    expect(take()).toEqual(['pair', 'sibling']);
                    source = hotConstants(10);
                    return ':reload';
                },
                'pair',
                () => {
                    expect(text()).toContain('hot reload applied');
                    expect(take()).toEqual([]);
                    mountNumbers(9);
                    source += '\n';
                    return ':reload';
                },
                'pair',
                ':quit',
            ],
        });
        const status = run({
            source,
            input,
            output,
            repl: true,
            host: {
                loadDocument(document) {
                    const checked = checkPlaygroundSource(document, options);
                    return { ok: true, info: { program: checked.program, entry: false } };
                },
                makeCellChecker: (document) => playgroundPromptChecker(document, options),
                readSource: () => source,
                sourceVersion: () => source.length,
            },
        });
        expect(status).toBe(0);
        expect(text()).toContain('(5, 6)');
        expect(text()).toContain('(9, 6)');
        expect(take()).toEqual(['pair']);
    });
});
