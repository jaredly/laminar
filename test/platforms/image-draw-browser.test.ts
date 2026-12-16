// Phase 6a of docs/plans/browser-platform-general.md: the `image-draw` browser host and reducer.
// The corpus application runs on both in-process engines through one host: the host sees plain
// values (number Int, bare bigint handle, `{r, g, b, a}` record) through the browser host
// adapter, and both engines emit the corpus's 32x24 RGBA surface. The view and form are phase 6b; this test builds the canonical bytes with the
// compiler's generated codec.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { createHash } from 'node:crypto';
import { browserHost } from '../../examples/platforms/image-draw/host/browser/host.ts';
import {
    imageDrawPlatformReducer,
    type ImageDrawPlatformEvent,
    type ImageDrawPlatformState,
} from '../../examples/platforms/image-draw/host/browser/state.ts';
import { createBrowserHostAdapter } from '../../src/browser-host-adapter.ts';
import { compileTsJavaScript } from '../../src/backends/ts/javascript.ts';
import { startTypedProgram } from '../../src/eval-typed.ts';
import { browserPlatform, browserPlatformReducer } from '../../web/browser-platforms.ts';
import { registerPlaygroundFiles } from '../../web/bundled-platforms.ts';
import { checkPlaygroundSource } from '../../web/platform.ts';
// Registers the bundled platforms the strict check and the runners resolve.
import '../../web/bundled-platform-files.ts';
import { MAIN, MODE, SETTINGS } from './image-draw-fixtures.ts';
import { baseConfig, validCases } from './image-draw-corpus.ts';

// The application lives beside the package, not inside it: an application and a platform must
// have separate package roots, and ordinary relative imports are only allowed inside the
// application's root. This mirrors the native corpus (`app/` next to `pf/`).
const appPath = '/playground/apps/image-draw/main.lm';
registerPlaygroundFiles({
    '/playground/apps/image-draw/Settings.lm': SETTINGS,
    '/playground/apps/image-draw/Mode.lm': MODE,
});
const appSource = `// laminar: dual\n${MAIN.replace(
    'app { pf: platform "../pf" }',
    'app { pf: platform "../../platforms/image-draw" }',
)}`;

// A full check plus a lowering of the corpus application takes well over the default 5 s on a
// loaded machine.
setDefaultTimeout(60_000);

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** The generated codec's result for a form value. */
type Encoded = {
    ok: boolean;
    bytes?: Uint8Array;
    errors?: readonly { code: string; path: readonly string[] }[];
};

/** Evaluate the compiler's generated codec once, as the phase-6b view will. */
function encoderFor(runtime: string): (value: unknown) => Encoded {
    return (
        new Function(`${runtime}\nreturn { encodeInput };`)() as {
            encodeInput: (value: unknown) => Encoded;
        }
    ).encodeInput;
}

type Captured = { name: string; args: readonly unknown[] };
type Event = ImageDrawPlatformEvent;

/**
 * Run one engine through the playground host and the browser host adapter. The host's operations
 * are wrapped so the test can pin the plain values both engines hand it; the pixels and exit
 * events are what the view folds.
 */
function run(
    source: string,
    engine: 'reference' | 'ts',
    args: Uint8Array | undefined,
): { events: Event[]; captured: Captured[]; step: unknown } {
    const checked = checkPlaygroundSource(source, { path: appPath, args });
    expect(checked.diagnostics).toEqual([]);
    const events: Event[] = [];
    const captured: Captured[] = [];
    const host = browserHost.createHost({
        stdout: () => {},
        emit: (event) => events.push(event as Event),
        suspend: (kind, payload) => ({ op: 'platform', kind, payload }),
        operations: checked.hosted!.operations,
        snapshot: undefined,
        args,
    });
    const recording = Object.fromEntries(
        Object.entries(host.operations!).map(([name, operation]) => [
            name,
            (...values: any[]) => {
                captured.push({ name, args: values });
                return (operation as (...values: any[]) => unknown)(...values);
            },
        ]),
    );
    const adapter = createBrowserHostAdapter(recording, {
        hosted: checked.hosted,
        program: checked.program,
    });
    if (engine === 'reference') {
        const execution = startTypedProgram(checked.program, {
            foreign: adapter.foreign,
            stdout: () => {},
            maxSteps: Infinity,
        });
        const step = execution.next();
        host.finishDocument!(step.value, true);
        return { events, captured, step };
    }
    const compiled = compileTsJavaScript(
        checked.program,
        { suspending: true, hostOperations: checked.hosted!.hostOperations },
        adapter.hostOperations,
    );
    const execution = compiled.program.startProgram({ stdout: () => {} });
    const step = execution.next();
    host.finishDocument!(step.value, true);
    return { events, captured, step };
}

/** The `defaults` corpus case: the canonical bytes every adapter agrees on. */
function defaultsBytes(): Uint8Array {
    const checked = checkPlaygroundSource(appSource, { path: appPath });
    const schema = checked.schemas.find((one) => one.name === 'Config')!;
    const encoded = encoderFor(schema.runtime)(baseConfig);
    expect(encoded.ok).toBe(true);
    expect(encoded.bytes).toBeInstanceOf(Uint8Array);
    return encoded.bytes!;
}

const expected = validCases.find((one) => one.name === 'defaults')!;

describe('the image-draw browser host', () => {
    it('registers on Reference and TypeScript with the generated reducer', () => {
        const host = browserPlatform('local:image-draw');
        expect(host).toBeDefined();
        expect(host?.engines).toEqual(['reference', 'ts']);
        expect(browserPlatformReducer('local:image-draw')).toBe(imageDrawPlatformReducer);
    });

    it('checks the corpus application against the bundled package', () => {
        const checked = checkPlaygroundSource(appSource, { path: appPath });
        expect(checked.diagnostics).toEqual([]);
        expect(checked.platform).toBe(true);
        expect(checked.linkedEntry).toBe(true);
        expect(checked.hosted?.platform).toBe('local:image-draw');
        // The schema descriptor crosses for the phase-6b form.
        expect(checked.schemas.map((schema) => schema.name)).toEqual(['Config']);
    });

    it('writes the view bytes into a decimal byte-vector entry call', () => {
        const bytes = Uint8Array.of(0, 7, 255);
        expect(browserHost.entryCall!(bytes)).toBe('platformRunInput([:0, 7, 255:])');
        // An editor check or an argument-free reload gets the empty, harmless call.
        expect(browserHost.entryCall!(undefined)).toBe('platformRunInput([::])');
        // Both calls parse and type-check; the empty one only fails when decoded.
        expect(
            checkPlaygroundSource(appSource, { path: appPath, args: bytes }).diagnostics,
        ).toEqual([]);
        expect(checkPlaygroundSource(appSource, { path: appPath }).diagnostics).toEqual([]);
    });

    for (const engine of ['reference', 'ts'] as const) {
        it(`draws the corpus defaults pixel for pixel (${engine})`, () => {
            const outcome = run(appSource, engine, defaultsBytes());
            const pixels = outcome.events.filter(
                (event): event is Extract<Event, { kind: 'pixels' }> => event.kind === 'pixels',
            );
            expect(pixels).toHaveLength(1);
            expect([pixels[0]!.width, pixels[0]!.height]).toEqual([32, 24]);
            expect(sha(pixels[0]!.rgba)).toBe(expected.pixelHash);
            // One complete RGBA surface, never a per-pixel event.
            expect(pixels[0]!.rgba).toHaveLength(32 * 24 * 4);
            expect(outcome.events.filter((event) => event.kind === 'exit')).toEqual([
                { kind: 'exit', status: 0 },
            ]);
        });
    }

    for (const engine of ['reference', 'ts'] as const) {
        it(`hands the host the same plain values (${engine})`, () => {
            const outcome = run(appSource, engine, defaultsBytes());
            const call = (name: string) => outcome.captured.find((one) => one.name === name)!;

            // Int is a number, a canvas is a bare bigint handle, and `Rgb` is a plain record.
            expect(call('Canvas.create').args).toEqual([32, 24]);
            expect(call('Canvas.putPixel').args).toEqual([
                1n,
                0,
                0,
                { r: 200, g: 180, b: 160, a: 255 },
            ]);
            expect(call('Canvas.present').args).toEqual([1n]);
            expect(call('Canvas.release').args).toEqual([1n]);
        });
    }

    it('reports the schema error for the empty call and exits 2', () => {
        for (const engine of ['reference', 'ts'] as const) {
            const outcome = run(appSource, engine, undefined);
            expect(outcome.events.some((event) => event.kind === 'pixels')).toBe(false);
            const reports = outcome.events.flatMap((event) =>
                event.kind === 'report' ? [event.text] : [],
            );
            // `Schema.errorsText` renders `code:path`; the empty vector is truncated transport.
            expect(reports.some((text) => /^[a-z][a-z-]*:/.test(text))).toBe(true);
            expect(reports).toContain('transport-truncated:');
            expect(outcome.events.at(-1)).toEqual({ kind: 'exit', status: 2 });
        }
    });
});

describe('the image-draw platform reducer', () => {
    const pixels = {
        kind: 'pixels',
        width: 32,
        height: 24,
        rgba: Uint8Array.of(1, 2, 3, 4),
    } as const;

    it('folds the frame, reports and exit status', () => {
        let state: ImageDrawPlatformState = imageDrawPlatformReducer.initial();
        expect(state).toEqual({ reports: [] });
        state = imageDrawPlatformReducer.reduce(state, { kind: 'report', text: 'first' });
        state = imageDrawPlatformReducer.reduce(state, pixels);
        state = imageDrawPlatformReducer.reduce(state, { kind: 'report', text: 'second' });
        state = imageDrawPlatformReducer.reduce(state, { kind: 'exit', status: 0 });
        expect(state).toEqual({
            pixels: { width: 32, height: 24, rgba: Uint8Array.of(1, 2, 3, 4) },
            reports: ['first', 'second'],
            exitStatus: 0,
        });
    });

    it('Begin clears the transient frame, reports and exit status; nothing is snapshotted', () => {
        const state: ImageDrawPlatformState = {
            pixels: { width: 32, height: 24, rgba: Uint8Array.of(1) },
            reports: ['stale'],
            exitStatus: 1,
        };
        expect(imageDrawPlatformReducer.begin!(state)).toEqual({ reports: [] });
        expect(imageDrawPlatformReducer.snapshot).toBeUndefined();
        expect(imageDrawPlatformReducer.terminal).toBeUndefined();
    });

    it('folds a rejected run: one code:path report and exit 2, with no frame', () => {
        const outcome = run(appSource, 'reference', undefined);
        let state = imageDrawPlatformReducer.initial();
        for (const event of outcome.events) state = imageDrawPlatformReducer.reduce(state, event);
        expect(state.pixels).toBeUndefined();
        expect(state.reports).toHaveLength(1);
        expect(state.reports[0]).toMatch(/^[a-z][a-z-]*:/);
        expect(state.reports[0]).toBe('transport-truncated:');
        expect(state.exitStatus).toBe(2);
        // A new run clears the old report and status before its own events arrive.
        expect(imageDrawPlatformReducer.begin!(state)).toEqual({ reports: [] });
    });
});
