// Phase 9 of docs/plans/unify-browser-host-adapters.md: each bundled platform's real browser
// operations record runs through `createBrowserHostAdapter` on both the reference evaluator and the
// compiled TypeScript engine, and the two agree on output, host events, suspension requests, exit
// status and failures. Error paths are included. The hand-written operations in
// `test/browser-host-adapter.test.ts` cover the mapping itself; this file covers the platforms.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { browserHost as demoIo } from '../examples/platforms/demo-io/host/browser/host.ts';
import { browserHost as imageDraw } from '../examples/platforms/image-draw/host/browser/host.ts';
import { browserHost as portableCli } from '../examples/platforms/portable-cli/host/browser/host.ts';
import { browserHost as textGame } from '../examples/platforms/text-game/host/browser/host.ts';
import { createBrowserHostAdapter } from '../src/browser-host-adapter.ts';
import type { BrowserPlatformHost, BrowserPlatformRun } from '../src/browser-platform.ts';
import { compileTsJavaScript } from '../src/backends/ts/javascript.ts';
import { LaminarTrap } from '../src/backends/ts/runtime.ts';
import { startTypedProgram } from '../src/eval-typed.ts';
import { registerPlaygroundFiles } from '../web/bundled-platforms.ts';
import { checkPlaygroundSource } from '../web/platform.ts';
// Registers the bundled platforms the strict check and the runners resolve.
import '../web/bundled-platform-files.ts';
import { MAIN, MODE, SETTINGS } from './platforms/image-draw-fixtures.ts';
import { baseConfig, validCases } from './platforms/image-draw-corpus.ts';

setDefaultTimeout(60_000);

const examples = (...parts: string[]) => join(import.meta.dir, '../examples/platforms', ...parts);
const playground = (...parts: string[]) => `/playground/platforms/${parts.join('/')}`;

type Engine = 'reference' | 'ts';
type Checked = ReturnType<typeof checkPlaygroundSource>;

/** Everything one run exposes to the browser: what the console, the pane and the driver see. */
type Outcome = {
    output: string;
    events: unknown[];
    requests: unknown[];
    exit?: number;
    failure?: string;
};

type RunOptions = {
    /** Scripted answers to each suspension, in order (`undefined` once they run out). */
    replies?: unknown[];
    /** Replaces the default stdout, which collects into `output`. */
    stdout?: (text: string) => void;
    /** The application's arguments, as the view passes them to a run. */
    args?: Uint8Array;
    /** Compares `output` after this normalization, for lines whose content is not fixed. */
    normalize?: (output: string) => string;
    /** Compares `events` after this normalization, for frames whose content is not fixed. */
    normalizeEvents?: (events: unknown[]) => unknown[];
};

/** A thrown value in a stable, engine-independent form. */
function failureOf(thrown: unknown): string {
    if (thrown instanceof LaminarTrap) return `trap ${thrown.code}`;
    if (thrown instanceof Error) return `${thrown.constructor.name}: ${thrown.message}`;
    return String(thrown);
}

/**
 * Run one checked program on one engine, through a fresh host run of `host` and the shared
 * adapter. The engine is driven to completion, answering suspensions from `replies`.
 */
function execute(
    checked: Checked,
    engine: Engine,
    host: Omit<BrowserPlatformHost, 'id'>,
    options: RunOptions,
): Outcome {
    const output: string[] = [];
    const events: unknown[] = [];
    const requests: unknown[] = [];
    const stdout = options.stdout ?? ((text: string) => void output.push(text));
    const run: BrowserPlatformRun = host.createHost({
        stdout,
        emit: (event) => void events.push(event),
        suspend: (kind, payload) => ({ op: 'platform', kind, payload }),
        operations: checked.hosted!.operations,
        snapshot: undefined,
        args: options.args,
    });
    const adapter = createBrowserHostAdapter(run.operations!, {
        hosted: checked.hosted,
        program: checked.program,
    });
    const replies = [...(options.replies ?? [])];
    const outcome: Outcome = { output: '', events, requests };
    try {
        const execution =
            engine === 'reference'
                ? startTypedProgram(checked.program, {
                      foreign: adapter.foreign,
                      stdout,
                      maxSteps: Infinity,
                  })
                : compileTsJavaScript(
                      checked.program,
                      { suspending: true, hostOperations: checked.hosted!.hostOperations },
                      adapter.hostOperations,
                  ).program.startProgram({ stdout });
        let step = execution.next();
        while (!step.done) {
            requests.push(step.value);
            step = execution.next(replies.shift());
        }
        run.finishDocument!(step.value, true);
        outcome.exit = Number(step.value);
    } catch (thrown) {
        outcome.failure = failureOf(thrown);
    }
    outcome.output = output.join('');
    return outcome;
}

/**
 * Check `source`, run it on both engines, and require identical outcomes. Returns the reference
 * outcome so a test can also pin the expected values.
 */
function parity(
    source: string,
    path: string,
    host: Omit<BrowserPlatformHost, 'id'>,
    options: RunOptions = {},
) {
    const checked = checkPlaygroundSource(source, { path, args: options.args });
    expect(checked.diagnostics).toEqual([]);
    expect(checked.hosted?.platform).toBeDefined();
    const normalize = options.normalize ?? ((output: string) => output);
    const normalizeEvents = options.normalizeEvents ?? ((events: unknown[]) => events);
    const reference = execute(checked, 'reference', host, options);
    const compiled = execute(checked, 'ts', host, options);
    expect({
        ...compiled,
        output: normalize(compiled.output),
        events: normalizeEvents(compiled.events),
    }).toEqual({
        ...reference,
        output: normalize(reference.output),
        events: normalizeEvents(reference.events),
    });
    return reference;
}

// ---------------------------------------------------------------------------------------------
// demo-io

const conformance = readFileSync(examples('demo-io/apps/conformance.lm'), 'utf8');
const conformancePath = playground('demo-io/apps/conformance.lm');
const demoApp = (name: string) => ({
    source: readFileSync(examples(`demo-io/apps/${name}.lm`), 'utf8'),
    path: playground(`demo-io/apps/${name}.lm`),
});

/** The conformance app draws from a clock-seeded generator, so only its random line varies. */
const withoutRandomDraws = (output: string) => output.replace(/random \d+ \d+ \d+/, 'random N N N');

describe('demo-io', () => {
    it('runs every operation identically, with scripted input and key replies', () => {
        const outcome = parity(conformance, conformancePath, demoIo, {
            replies: ['Ada', 'Bee', 'x'],
            normalize: withoutRandomDraws,
        });
        expect(outcome.exit).toBe(0);
        expect(outcome.failure).toBeUndefined();
        expect(outcome.output).toMatch(
            /^first\? second\? \[Ada\]\[Bee\]\[x\]\nno newline\nread 3 bytes\ncopied 3 bytes\nrandom \d+ \d+ \d+\n$/,
        );
        expect(outcome.requests).toEqual([
            { op: 'platform', kind: 'input', payload: { prompt: 'first? ' } },
            { op: 'platform', kind: 'input', payload: { prompt: 'second? ' } },
            { op: 'platform', kind: 'key', payload: { milliseconds: 100 } },
        ]);
        // Each file write is published to the file pane as bytes.
        expect(outcome.events.filter((event: any) => event.kind === 'file')).toEqual([
            { kind: 'file', path: 'demo.bin', bytes: Uint8Array.of(65, 66, 67) },
            { kind: 'file', path: 'demo2.bin', bytes: Uint8Array.of(65, 66, 67) },
        ]);
        expect(outcome.events.at(-1)).toEqual({ kind: 'exit', status: 0 });
    });

    it('raises a bad reply to getInput as the declared IoError, on both engines', () => {
        const outcome = parity(conformance, conformancePath, demoIo, { replies: [42] });
        expect(outcome.exit).toBe(74);
        expect(outcome.output).toBe('first? ');
        expect(outcome.events).toEqual([{ kind: 'exit', status: 74 }]);
    });

    it.each([
        ['a missing file', 'missing-file', 74],
        ['an invalid byte', 'bad-byte', 65],
        ['an invalid random bound', 'bad-bound', 64],
    ])('exits with the driver status for %s', (_label, name, status) => {
        const { source, path } = demoApp(name);
        const outcome = parity(source, path, demoIo);
        expect(outcome.exit).toBe(status);
        expect(outcome.events).toEqual([{ kind: 'exit', status }]);
    });
});

// ---------------------------------------------------------------------------------------------
// demo-io under `ints exact`: the compiled engine passes `bigint` Ints across the boundary, and the
// adapter must still hand the host plain numbers and convert the result back.

const exactPath = playground('demo-io/apps/exact.lm');
const exactApp = (body: string) => `// laminar: ints exact
// laminar: dual
app { pf: platform "../" }
import pf.Console
import pf.Random

fn main() {
${body}
}
`;

describe('demo-io with `ints exact`', () => {
    it('passes Int arguments and results across the boundary identically', () => {
        const outcome = parity(
            exactApp('    Console.print("n=${Random.below(1)} sum=${40 + 2}")'),
            exactPath,
            demoIo,
        );
        expect(outcome.exit).toBe(0);
        expect(outcome.output).toBe('n=0 sum=42\n');
    });

    it('raises the declared error from an exact Int argument identically', () => {
        const outcome = parity(exactApp('    Random.below(0)\n    ()'), exactPath, demoIo);
        expect(outcome.exit).toBe(64);
        expect(outcome.events).toEqual([{ kind: 'exit', status: 64 }]);
    });
});

// ---------------------------------------------------------------------------------------------
// text-game

const snake = readFileSync(examples('text-game/apps/snake-game.lm'), 'utf8');
const smoke = readFileSync(examples('text-game/apps/smoke.lm'), 'utf8');
const smokePath = playground('text-game/apps/smoke.lm');

describe('text-game', () => {
    it('shows each frame and exits when the game is done, identically', () => {
        const outcome = parity(smoke, smokePath, textGame, {
            replies: [['a'], ['b'], ['c']],
        });
        expect(outcome.exit).toBe(0);
        // `fps = 0` waits for keys: every request is event-driven.
        expect(outcome.requests).toEqual([
            { op: 'platform', kind: 'frame', payload: { milliseconds: 0 } },
            { op: 'platform', kind: 'frame', payload: { milliseconds: 0 } },
            { op: 'platform', kind: 'frame', payload: { milliseconds: 0 } },
        ]);
        expect(outcome.events.at(-2)).toEqual({ kind: 'frame', text: 'count: 3' });
        expect(outcome.events.at(-1)).toEqual({ kind: 'exit', status: 0 });
    });

    it('treats end of input as the declared Closed, which the game handles', () => {
        const outcome = parity(smoke, smokePath, textGame, { replies: [null] });
        expect(outcome.exit).toBe(0);
        expect(outcome.failure).toBeUndefined();
    });

    it('fails the same way when the view sends a reply that is not a key list', () => {
        const outcome = parity(smoke, smokePath, textGame, { replies: [{ keys: ['a'] }] });
        expect(outcome.failure).toBe(
            'Error: Input.wait: the frame reply is not a list of key names',
        );
        expect(outcome.exit).toBeUndefined();
    });

    it('runs the snake game to its q exit identically', () => {
        // Food placement is clock-seeded in the browser host, so the two runs may place it
        // differently; every other glyph, and the exit status, must match.
        const withoutFood = (events: unknown[]) =>
            events.map((event) =>
                event && typeof event === 'object' && (event as { kind?: unknown }).kind === 'frame'
                    ? {
                          ...(event as { kind: 'frame'; text: string }),
                          text: (event as { text: string }).text.replaceAll('*', '.'),
                      }
                    : event,
            );
        const outcome = parity(snake, playground('text-game/apps/snake-game.lm'), textGame, {
            replies: [['w'], ['q']],
            normalizeEvents: withoutFood,
        });
        expect(outcome.exit).toBe(0);
        expect(outcome.events.at(-1)).toEqual({ kind: 'exit', status: 0 });
    });
});

// ---------------------------------------------------------------------------------------------
// portable-cli

const hello = readFileSync(examples('portable-cli/apps/hello.lm'), 'utf8');
const helloPath = playground('portable-cli/apps/hello.lm');

describe('portable-cli', () => {
    it('writes the greeting and publishes exit 0, identically', () => {
        const outcome = parity(hello, helloPath, portableCli);
        expect(outcome.output).toBe('hello from Laminar — C and Go\n');
        expect(outcome.events).toEqual([{ kind: 'exit', status: 0 }]);
    });

    it('maps a failed stdout write to the declared OutputFailed, exiting 74', () => {
        const outcome = parity(hello, helloPath, portableCli, {
            stdout: () => {
                throw new Error('stdout closed');
            },
        });
        expect(outcome.exit).toBe(74);
        expect(outcome.output).toBe('');
        expect(outcome.events).toEqual([{ kind: 'exit', status: 74 }]);
    });
});

// ---------------------------------------------------------------------------------------------
// image-draw

const imageDrawPath = '/playground/apps/image-draw/main.lm';
registerPlaygroundFiles({
    '/playground/apps/image-draw/Settings.lm': SETTINGS,
    '/playground/apps/image-draw/Mode.lm': MODE,
});
const imageDrawSource = `// laminar: dual\n${MAIN.replace(
    'app { pf: platform "../pf" }',
    'app { pf: platform "../../platforms/image-draw" }',
)}`;

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** The generated codec for the application's `Config`, as the view encodes a form. */
const configCodec = (() => {
    const schema = checkPlaygroundSource(imageDrawSource, { path: imageDrawPath }).schemas.find(
        (one) => one.name === 'Config',
    )!;
    return (
        new Function(`${schema.runtime}\nreturn { encodeInput };`)() as {
            encodeInput: (value: unknown) => { ok: boolean; bytes?: Uint8Array };
        }
    ).encodeInput;
})();

const configBytes = (config: unknown): Uint8Array => {
    const encoded = configCodec(config);
    expect(encoded.ok).toBe(true);
    return encoded.bytes!;
};

const pixelHashOf = (outcome: Outcome) => {
    const pixels = outcome.events.find((event: any) => event.kind === 'pixels') as
        | { rgba: Uint8Array }
        | undefined;
    return pixels && sha(pixels.rgba);
};

describe('image-draw', () => {
    it('draws the corpus defaults pixel for pixel on both engines', () => {
        const expected = validCases.find((one) => one.name === 'defaults')!;
        const outcome = parity(imageDrawSource, imageDrawPath, imageDraw, {
            args: configBytes(baseConfig),
        });
        expect(pixelHashOf(outcome)).toBe(expected.pixelHash);
        expect(outcome.events.at(-1)).toEqual({ kind: 'exit', status: 0 });
    });

    it('handles an out-of-bounds putPixel in the application, identically', () => {
        const expected = validCases.find((one) => one.name === 'out of bounds handled')!;
        const outcome = parity(imageDrawSource, imageDrawPath, imageDraw, {
            args: configBytes({ ...baseConfig, width: 200 }),
        });
        expect(pixelHashOf(outcome)).toBe(expected.pixelHash);
        expect(outcome.exit).toBe(0);
    });

    it('reports the schema error for an empty configuration and exits 2, identically', () => {
        const outcome = parity(imageDrawSource, imageDrawPath, imageDraw);
        expect(outcome.events.some((event: any) => event.kind === 'pixels')).toBe(false);
        expect(outcome.events).toContainEqual({ kind: 'report', text: 'transport-truncated:' });
        expect(outcome.events.at(-1)).toEqual({ kind: 'exit', status: 2 });
    });
});
