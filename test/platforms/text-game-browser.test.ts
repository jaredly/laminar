// Phase 4 of docs/done/text-game-platform.md: the browser host for `local:text-game` and its
// dedicated pane. The pure pieces (key mapping, reducer, both host factories) are unit-tested;
// the snake app then runs through the in-process worker bundles, with scripted frame replies in
// place of the pane's timer. The DOM timer itself is verified by hand in the playground; the rules
// it follows are pinned here. Live-edit swap coverage is deferred to phases 5-6 (see the note at
// the end of this file).
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostRequest } from '@/src/eval-tasks.ts';
import type { Argument, ForeignOperation, Raised } from '@/src/eval-typed.ts';
import type { HotEvent, HotRequest } from '@/src/hot/protocol.ts';
import type { ReplWorkerMessage, ReplWorkerRequest } from '@/web/repl-protocol.ts';
import type { HotDriverWorker } from '@/web/hot-driver.ts';
import type { ReplDriverWorker } from '@/web/repl-driver.ts';
import { ReplSession } from '@/web/repl-session.ts';
import { inProcessChecker } from '../web-checker-support.ts';
import { createBrowserHostAdapter } from '@/src/browser-host-adapter.ts';
import { LaminarThrow } from '@/src/backends/ts/runtime.ts';
import { hostedDefinitions } from '@/src/browser-platform.ts';
import { lists } from '@/src/runtime-values.ts';
import type { WordValue } from '@/src/typed-ir/typed-ir.ts';
import {
    frameMilliseconds,
    textGameKey,
    textGameOperations,
    textGamePlatformId,
} from '@/examples/platforms/text-game/host/browser/host.ts';
import { browserPlatformReducer } from '@/web/browser-platforms.ts';
import { checkPlaygroundSource } from '@/web/platform.ts';
import {
    textGameFrame,
    textGamePlatformReducer,
    type TextGamePlatformState,
} from '@/examples/platforms/text-game/host/browser/state.ts';
// Registers the bundled platforms the main-thread strict check and both workers resolve.
import '@/web/bundled-platform-files.ts';

setDefaultTimeout(120_000);

const repoRoot = join(import.meta.dir, '../..');
/** A reference hook whose operations are all generators, as the text-game host writes them. */
type GeneratorForeign = (
    ...args: Parameters<ForeignOperation>
) => Generator<HostRequest, Argument | Raised, unknown>;
const snakePath = '/playground/platforms/text-game/apps/snake-game.lm';
const snakeSource = readFileSync(
    join(repoRoot, 'examples/platforms/text-game/apps/snake-game.lm'),
    'utf8',
);

/** The one-shot worker bundle: the run path for an explicit Run. */
const replBundle = Bun.build({
    entrypoints: [new URL('../../web/repl.worker.ts', import.meta.url).pathname],
    target: 'browser',
    format: 'iife',
}).then((build) => {
    if (!build.success) throw new Error('the REPL worker bundle failed to build');
    return build.outputs[0]!.text();
});

/** The persistent worker bundle: the live program. */
const hotBundle = Bun.build({
    entrypoints: [new URL('../../web/hot.worker.ts', import.meta.url).pathname],
    target: 'browser',
    format: 'iife',
}).then((build) => {
    if (!build.success) throw new Error('the hot worker bundle failed to build');
    return build.outputs[0]!.text();
});

/** A one-shot worker executed in-process: replies arrive as microtasks, like a real one's. */
function simulatedReplWorker(bundle: string) {
    let stopped = false;
    const messages: ReplWorkerMessage[] = [];
    const requests: ReplWorkerRequest[] = [];
    const worker: ReplDriverWorker = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage(request) {
            requests.push(request);
            if (!stopped) self.onmessage?.({ data: structuredClone(request) });
        },
        terminate() {
            stopped = true;
        },
    };
    const self = {
        onmessage: null as ((event: { data: ReplWorkerRequest }) => void) | null,
        postMessage(message: ReplWorkerMessage) {
            const cloned = structuredClone(message);
            messages.push(cloned);
            queueMicrotask(() => worker.onmessage?.({ data: cloned }));
        },
    };
    new Function('self', bundle)(self);
    return { worker, messages, requests, terminated: () => stopped };
}

/** A persistent hot worker executed in-process, with the same delivery rules. */
function simulatedHotWorker(bundle: string) {
    let stopped = false;
    const messages: HotEvent[] = [];
    const requests: HotRequest[] = [];
    const worker: HotDriverWorker = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage(request) {
            requests.push(request);
            if (!stopped) self.onmessage?.({ data: structuredClone(request) });
        },
        terminate() {
            stopped = true;
        },
    };
    const self = {
        onmessage: null as ((event: { data: HotRequest }) => void) | null,
        postMessage(message: HotEvent) {
            const cloned = structuredClone(message);
            messages.push(cloned);
            queueMicrotask(() => worker.onmessage?.({ data: cloned }));
        },
    };
    new Function('self', bundle)(self);
    return { worker, messages, requests, terminated: () => stopped };
}

async function waitFor(condition: () => boolean, message: string, timeoutMs = 20_000) {
    const start = Date.now();
    while (!condition()) {
        if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${message}`);
        await Bun.sleep(1);
    }
}

const sessionFor = async () => {
    const repl = await replBundle;
    const hot = await hotBundle;
    const session = new ReplSession({
        createPreparer: inProcessChecker().createPreparer,
        createWorker: () => simulatedReplWorker(repl).worker,
        createHotWorker: () => simulatedHotWorker(hot).worker,
        debounceMs: 0,
        timeoutMs: 5_000,
    });
    return session;
};

const frameOf = (session: ReplSession) => textGameFrame(session.getState().platformState);
const pendingFrame = (session: ReplSession) => {
    const suspension = session.getState().suspension;
    return suspension?.kind === 'frame' ? suspension : undefined;
};
const lines = (frame: string) => frame.split('\n');
/** Food is randomly placed, so rows are compared with its glyph normalized to a dot. */
const withoutFood = (row: string) => row.replaceAll('*', '.');

const runSnake = async (engine: 'reference' | 'ts') => {
    const session = await sessionFor();
    session.setDocumentPath(snakePath);
    expect(await session.runDocument(snakeSource, { engine })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await waitFor(() => pendingFrame(session) !== undefined, `the first ${engine} frame`);
    return session;
};

describe('the browser key mapping', () => {
    it('keeps named keys and every single character, including space', () => {
        const named = [
            'ArrowUp',
            'ArrowDown',
            'ArrowLeft',
            'ArrowRight',
            'Enter',
            'Escape',
            'Tab',
            'Backspace',
            'Delete',
            'Home',
            'End',
            'PageUp',
            'PageDown',
        ];
        for (const key of named) expect(textGameKey({ key })).toBe(key);
        expect(textGameKey({ key: 'a' })).toBe('a');
        expect(textGameKey({ key: 'Q' })).toBe('Q');
        expect(textGameKey({ key: ' ' })).toBe(' ');
        expect(textGameKey({ key: '1' })).toBe('1');
    });

    it('ignores modifier-only events, Ctrl/Alt/Meta chords and named non-game keys', () => {
        for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'F1', 'Unidentified'])
            expect(textGameKey({ key })).toBeUndefined();
        expect(textGameKey({ key: 'a', ctrlKey: true })).toBeUndefined();
        expect(textGameKey({ key: 'ArrowDown', altKey: true })).toBeUndefined();
        expect(textGameKey({ key: 'x', metaKey: true })).toBeUndefined();
    });

    it('delivers auto-repeat: a repeated keydown maps the same way', () => {
        expect(textGameKey({ key: 'w', repeat: true })).toBe('w');
        expect(textGameKey({ key: 'ArrowLeft', repeat: true })).toBe('ArrowLeft');
    });
});

describe('the text-game platform reducer', () => {
    it('holds the last complete frame and the exit status', () => {
        const initial = textGamePlatformReducer.initial();
        expect(initial).toEqual({ frame: '' });
        const framed = textGamePlatformReducer.reduce(initial, { kind: 'frame', text: 'one' });
        expect(framed.frame).toBe('one');
        const exited = textGamePlatformReducer.reduce(framed, { kind: 'exit', status: 0 });
        expect(exited).toEqual({ frame: 'one', exitStatus: 0 });
        expect(textGamePlatformReducer.reduce(exited, { kind: 'frame', text: 'two' })).toEqual({
            frame: 'two',
            exitStatus: 0,
        });
    });

    it('begin and snapshot keep no transient frame; no terminal timer exists', () => {
        const state: TextGamePlatformState = { frame: 'stale', exitStatus: 1 };
        expect(textGamePlatformReducer.begin!(state)).toEqual({ frame: '' });
        expect(textGamePlatformReducer.snapshot!(state)).toEqual({});
        expect(textGamePlatformReducer.terminal).toBeUndefined();
        expect(browserPlatformReducer(textGamePlatformId)).toBe(textGamePlatformReducer);
    });
});

describe('the text-game host operations', () => {
    // The checked snake app supplies the hosted signatures the adapter reads.
    const snake = checkPlaygroundSource(snakeSource, { path: snakePath });
    const idOf = (name: string) => hostedDefinitions(snake.hosted!.operations).get(name)!;
    const showId = idOf('Screen.show');
    const waitId = idOf('Input.wait');
    const belowId = idOf('Random.below');
    const suspend = (kind: string, payload?: unknown) => ({
        op: 'platform' as const,
        kind,
        payload,
    });
    const adapterFor = (show: (text: string) => void, seed?: number) =>
        createBrowserHostAdapter(
            textGameOperations(show, suspend, seed === undefined ? undefined : { seed }),
            { hosted: snake.hosted, program: snake.program },
        );
    const fps = (value: bigint) => ({ kind: 'word', type: 'U32', value }) satisfies WordValue;

    it('frameMilliseconds follows decision 4', () => {
        expect(frameMilliseconds(0)).toBe(0);
        expect(frameMilliseconds(8)).toBe(125);
        expect(frameMilliseconds(4)).toBe(250);
        expect(frameMilliseconds(60)).toBe(17);
        expect(frameMilliseconds(100_000)).toBe(1);
    });

    it('the reference engine shows frames and yields a frame request for input', () => {
        const shown: string[] = [];
        const foreign = adapterFor((text) => shown.push(text)).foreign;
        const show = foreign.get(showId)!;
        expect(show(['frame one'], { stdout: () => {} })).toBeNull();
        expect(shown).toEqual(['frame one']);

        const wait = foreign.get(waitId)! as GeneratorForeign;
        const running = wait([fps(8n)], { stdout: () => {} });
        expect(running.next()).toEqual({
            done: false,
            value: { op: 'platform', kind: 'frame', payload: { milliseconds: 125 } },
        });
        const reply = running.next(['ArrowUp', 'a']);
        expect(reply.done).toBe(true);
        expect(reply.value).toEqual(['ArrowUp', 'a']);
        expect(lists.has(reply.value as unknown[])).toBe(true);
    });

    it('the reference engine treats fps 0 as 0 ms and fails on a malformed reply', () => {
        const wait = adapterFor(() => {}).foreign.get(waitId)! as GeneratorForeign;
        const eventDriven = wait([fps(0n)], { stdout: () => {} });
        expect(eventDriven.next()).toEqual({
            done: false,
            value: { op: 'platform', kind: 'frame', payload: { milliseconds: 0 } },
        });
        expect(eventDriven.next(['q'])).toMatchObject({ done: true, value: ['q'] });

        // Not end of input and not a key list: the view failed, so this is not a declared error.
        const malformed = wait([fps(8n)], { stdout: () => {} });
        malformed.next();
        expect(() => malformed.next({ keys: ['a'] })).toThrow('not a list of key names');
    });

    it('raises the declared Closed when the view reports that input has ended', () => {
        const wait = adapterFor(() => {}).foreign.get(waitId)! as GeneratorForeign;
        const running = wait([fps(8n)], { stdout: () => {} });
        running.next();
        // The evaluator turns this thrown `LaminarThrow` into `Raised` at the yield.
        const failure = (() => {
            try {
                running.next(null);
            } catch (thrown) {
                return thrown;
            }
        })();
        expect(failure).toBeInstanceOf(LaminarThrow);
        expect((failure as LaminarThrow).value).toEqual({ tag: 'Closed', items: [] });
    });

    it('the compiled engine resumes with the runtime list and computes the same deadline', () => {
        const shown: string[] = [];
        const suspended: { kind: string; payload?: unknown }[] = [];
        const adapter = createBrowserHostAdapter(
            textGameOperations(
                (text) => shown.push(text),
                (kind, payload) => {
                    suspended.push({ kind, payload });
                    return { op: 'platform', kind, payload };
                },
            ),
            { hosted: snake.hosted, program: snake.program },
        );
        const symbol = (id: string) => snake.hosted!.hostOperations!.get(id)!;
        const show = adapter.hostOperations[symbol(showId)] as (text: string) => unknown;
        expect(show('frame one')).toBeNull();
        expect(shown).toEqual(['frame one']);

        const wait = adapter.hostOperations[symbol(waitId)] as (
            fps: number,
        ) => Generator<HostRequest, unknown, unknown>;
        const running = wait(8);
        expect(running.next()).toEqual({
            done: false,
            value: { op: 'platform', kind: 'frame', payload: { milliseconds: 125 } },
        });
        // The compiled program matches the runtime's tagged list, built by the adapter.
        const tagged = (keys: readonly string[]): unknown =>
            keys.length === 0
                ? { tag: 'nil', items: [] }
                : { tag: 'cons', items: [keys[0], tagged(keys.slice(1))] };
        expect(running.next(['ArrowUp', 'a'])).toEqual({
            done: true,
            value: tagged(['ArrowUp', 'a']),
        });
        expect(suspended).toEqual([{ kind: 'frame', payload: { milliseconds: 125 } }]);
    });

    it('Random.below draws the seeded xorshift32 sequence on both engines', () => {
        const expected = [583, 255, 507];
        const reference = adapterFor(() => {}, 7).foreign.get(belowId)!;
        const drawn = expected.map((_, index) => reference([1000n], { stdout: () => {} }));
        expect(drawn).toEqual(expected.map((value) => BigInt(value)));

        const compiled = createBrowserHostAdapter(
            textGameOperations(
                () => {},
                (kind, payload) => ({ op: 'platform', kind, payload }),
                { seed: 7 },
            ),
            { hosted: snake.hosted, program: snake.program },
        );
        const below = compiled.hostOperations[snake.hosted!.hostOperations!.get(belowId)!] as (
            bound: number,
        ) => number;
        expect(expected.map(() => below(1000))).toEqual(expected);
    });

    it('Random.below raises InvalidRandomBound out of range on both engines', () => {
        const reference = adapterFor(() => {}).foreign.get(belowId)!;
        let failure: unknown;
        try {
            reference([0n], { stdout: () => {} });
        } catch (thrown) {
            failure = thrown;
        }
        expect(failure).toBeInstanceOf(LaminarThrow);
        expect((failure as LaminarThrow).value).toEqual({ tag: 'InvalidRandomBound', items: [0n] });

        const compiled = createBrowserHostAdapter(
            textGameOperations(
                () => {},
                (kind, payload) => ({ op: 'platform', kind, payload }),
            ),
            { hosted: snake.hosted, program: snake.program },
        );
        const below = compiled.hostOperations[snake.hosted!.hostOperations!.get(belowId)!] as (
            bound: number,
        ) => number;
        expect(() => below(0)).toThrow(LaminarThrow);
        try {
            below(0);
        } catch (thrown) {
            expect((thrown as LaminarThrow).value).toEqual({
                tag: 'InvalidRandomBound',
                items: [0],
            });
        }
    });
});

describe('the snake app in the browser host', () => {
    for (const engine of ['reference', 'ts'] as const) {
        it(`plays scripted frames and exits on q (${engine})`, async () => {
            const session = await runSnake(engine);
            // The initial frame is published before the first clock request. Food is random, so
            // its single glyph is normalized out of the row; the body is deterministic.
            expect(frameOf(session)).toContain('score: 0');
            expect(frameOf(session).split('*')).toHaveLength(2);
            expect(withoutFood(lines(frameOf(session))[6]!)).toBe('...ooO..............');

            // w turns up; the reply ends the frame, so one step moves the head from (5, 5) up.
            session.send(pendingFrame(session)!, ['w']);
            await waitFor(
                () =>
                    withoutFood(lines(frameOf(session))[5]!) === '.....O..............' &&
                    pendingFrame(session) !== undefined,
                `the stepped ${engine} frame`,
            );

            // q ends the game without changing the body; the done frame is the last one.
            const finalFrame = frameOf(session);
            session.send(pendingFrame(session)!, ['q']);
            await waitFor(() => session.getState().status === 'idle', 'the game to exit');
            expect(frameOf(session)).toBe(finalFrame);
            expect((session.getState().platformState as TextGamePlatformState).exitStatus).toBe(0);
            expect(session.getState().platform).toBe(textGamePlatformId);
            session.dispose();
        });
    }

    // Decision 13: the loop is linked into the application root, so a same-type edit is read on
    // the next iteration. Both edits keep the running State and change the next frame.
    for (const engine of ['reference', 'ts'] as const) {
        it(`hot-swaps display and fps while keeping State (${engine})`, async () => {
            const session = await runSnake(engine);
            const edited = snakeSource.replace('score: ${state.score}', 'SCORE: ${state.score}');
            expect(edited).not.toBe(snakeSource);
            session.setEditorSource(edited, engine);
            await waitFor(
                () => session.getState().activeSource === edited,
                `the ${engine} display swap to apply`,
            );

            // The swap did not restart the game: the head is still advancing from (5, 5).
            let framed = false;
            for (let frame = 0; frame < 5 && !framed; frame++) {
                session.send(pendingFrame(session)!, []);
                await waitFor(
                    () => pendingFrame(session) !== undefined,
                    `a ${engine} frame after the display swap`,
                );
                framed = frameOf(session).includes('SCORE:');
            }
            expect(framed).toBe(true);
            // Row y is line y + 1 (line 0 is the score header); the head is still on row 5.
            const rows = lines(frameOf(session)).slice(1);
            expect(rows.findIndex((line) => line.includes('O'))).toBe(5);
            expect(lines(frameOf(session))[6]!.indexOf('O')).toBeGreaterThanOrEqual(6);

            // Turning still works, so the body and direction came through the swap.
            session.send(pendingFrame(session)!, ['w']);
            await waitFor(
                () => pendingFrame(session) !== undefined,
                `a ${engine} frame after turning`,
            );
            expect(lines(frameOf(session))[5]).toContain('O');

            // fps is re-read each frame: 8 -> 4 doubles the next requested window to 250 ms.
            const fpsEdited = edited.replace('const fps = 8', 'const fps = 4');
            session.setEditorSource(fpsEdited, engine);
            await waitFor(
                () => session.getState().activeSource === fpsEdited,
                `the ${engine} fps swap to apply`,
            );
            let milliseconds: number | undefined;
            for (let frame = 0; frame < 5; frame++) {
                const suspension = pendingFrame(session)!;
                milliseconds = (suspension.payload as { milliseconds?: number } | undefined)
                    ?.milliseconds;
                if (milliseconds === 250) break;
                session.send(suspension, []);
                await waitFor(
                    () => pendingFrame(session) !== undefined,
                    `a ${engine} frame after the fps swap`,
                );
            }
            expect(milliseconds).toBe(250);
            session.dispose();
        });
    }
});
