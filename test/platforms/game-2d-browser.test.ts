// Touch controls (docs/done/game-2d-touch-controls.md) in a real touch-emulated browser:
// Pong's platform-drawn virtual keys render as accessible buttons below the canvas, holding ▲
// moves the left paddle, releasing it stops the paddle, and touching the controls or the
// Keys-mode canvas produces no mouse button events. A Native-mode app receives canvas touches
// without emulated mouse buttons and without scrolling the page.
//
// Uses the built playground and the Chromium that `test/browser/chromium.ts` finds. A missing build
// or Chromium is a visible skip; `LAMINAR_REQUIRE_BROWSER=1` and `LAMINAR_REQUIRE_BUILD=1` make
// either one a failure.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import {
    chromium,
    type Browser,
    type BrowserContext,
    type CDPSession,
    type Page,
} from 'playwright-core';
import { findChromium } from '../browser/chromium.ts';

const dist = fileURLToPath(new URL('../../dist/web/', import.meta.url));
const requiredBrowser = process.env.LAMINAR_REQUIRE_BROWSER === '1';
const requiredBuild = process.env.LAMINAR_REQUIRE_BUILD === '1';
const built = existsSync(join(dist, 'index.html'));
const lookup = findChromium();
const runnable = built && lookup.status === 'found';
if (!built)
    console.warn(
        `[game-2d-browser] no built playground in ${dist}: run \`bun run web:build\`. The browser cases did not run.`,
    );
if (lookup.status === 'UNAVAILABLE')
    console.warn(`[game-2d-browser] UNAVAILABLE chromium: ${lookup.reason}.`);
const suite = runnable || requiredBrowser || requiredBuild ? describe : describe.skip;

if ((requiredBrowser || requiredBuild) && !runnable)
    test('LAMINAR_REQUIRE_BROWSER / LAMINAR_REQUIRE_BUILD need a build and a Chromium', () => {
        throw Error(
            `required, but ${built ? '' : 'dist/web is not built; '}${lookup.status === 'UNAVAILABLE' ? lookup.reason : ''}`,
        );
    });

setDefaultTimeout(120_000);

/** Reads the white left paddle's center Y from the 800x600 Pong canvas bitmap. */
function leftPaddleCenter(): number {
    const canvas = document.querySelector<HTMLCanvasElement>(
        'canvas[aria-label="Pong game screen"]',
    );
    if (!canvas) return -1;
    const context = canvas.getContext('2d');
    if (!context) return -1;
    const pixels = context.getImageData(24, 0, 12, canvas.height).data;
    let min = canvas.height;
    let max = -1;
    for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < 12; x++) {
            const offset = (y * 12 + x) * 4;
            if (
                pixels[offset]! >= 250 &&
                pixels[offset + 1]! >= 250 &&
                pixels[offset + 2]! >= 250 &&
                pixels[offset + 3]! > 0
            ) {
                if (y < min) min = y;
                if (y > max) max = y;
            }
        }
    }
    return max < 0 ? -1 : (min + max) / 2;
}

function leftPaddleMoved(args: { initial: number; direction: number }): boolean {
    const canvas = document.querySelector<HTMLCanvasElement>(
        'canvas[aria-label="Pong game screen"]',
    );
    if (!canvas) return false;
    const context = canvas.getContext('2d');
    if (!context) return false;
    const pixels = context.getImageData(24, 0, 12, canvas.height).data;
    let min = canvas.height;
    let max = -1;
    for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < 12; x++) {
            const offset = (y * 12 + x) * 4;
            if (
                pixels[offset]! >= 250 &&
                pixels[offset + 1]! >= 250 &&
                pixels[offset + 2]! >= 250 &&
                pixels[offset + 3]! > 0
            ) {
                if (y < min) min = y;
                if (y > max) max = y;
            }
        }
    }
    const center = max < 0 ? -1 : (min + max) / 2;
    if (center < 0) return false;
    return args.direction < 0 ? center < args.initial - 20 : center > args.initial + 20;
}

const NATIVE_PROBE_APP = `app { pf: platform "../platform" }

type State = {
    touchDown: Bool,
    sawPressed: Bool,
    sawReleased: Bool,
    sawMouse: Bool,
    ticks: Int,
}

width :: U32
const width = 800
height :: U32
const height = 600
title :: String
const title = "Native Touch Probe"
fps :: U32
const fps = 60
touch :: Input.TouchMode
const touch = Input.TouchMode.Native

fn hasTouch(touches: List(Input.Touch)): Bool {
    match touches {
        [] -> false
        [_, ...rest] -> true
    }
}

fn init(): State {
    State.{touchDown: false, sawPressed: false, sawReleased: false, sawMouse: false, ticks: 0}
}

fn step(mut ~state: mut ~State, input: Input) {
    state.touchDown = hasTouch(input.touchesDown)
    if hasTouch(input.touchesPressed) { state.sawPressed = true } else { () }
    if hasTouch(input.touchesReleased) { state.sawReleased = true } else { () }
    let mouse = Input.mouseHeld(input, "left") || Input.buttonPressed(input, "left") || Input.buttonReleased(input, "left")
    if mouse { state.sawMouse = true } else { () }
    state.ticks = state.ticks + 1
    ()
}

fn block(on: Bool, x: Float) {
    if on { Draw.rect(x, 20.0, 40.0, 40.0, true, Draw.white()) } else { () }
}

fn draw(~state: ~State) {
    Draw.clear(Draw.black())
    block(state.touchDown, 20.0)
    block(state.sawPressed, 80.0)
    block(state.sawReleased, 140.0)
    block(state.sawMouse, 200.0)
}

fn done(~_state: ~State): Bool { false }
`;

type NativeProbeState = {
    down: boolean;
    pressed: boolean;
    released: boolean;
    mouse: boolean;
};

function nativeProbeState(): NativeProbeState | undefined {
    const canvas = document.querySelector<HTMLCanvasElement>(
        'canvas[aria-label="Native Touch Probe game screen"]',
    );
    if (!canvas) return undefined;
    const context = canvas.getContext('2d');
    if (!context) return undefined;
    const white = (x: number) => {
        const data = context.getImageData(x + 20, 40, 1, 1).data;
        return data[0]! >= 250 && data[1]! >= 250 && data[2]! >= 250;
    };
    return { down: white(20), pressed: white(80), released: white(140), mouse: white(200) };
}

suite('game-2d touch input in a touch-emulated browser', () => {
    let server: ReturnType<typeof Bun.serve> | undefined;
    let browser: Browser | undefined;
    let context: BrowserContext | undefined;
    let page: Page;
    let cdp: CDPSession;
    let origin = '';

    beforeAll(async () => {
        if (!runnable) return;
        server = Bun.serve({
            port: 0,
            hostname: '127.0.0.1',
            fetch(request) {
                const { pathname } = new URL(request.url);
                const relative =
                    pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
                const file = join(dist, relative);
                const isFile =
                    !relative.split('/').includes('..') &&
                    existsSync(file) &&
                    statSync(file).isFile();
                return isFile
                    ? new Response(Bun.file(file))
                    : new Response('not found', { status: 404 });
            },
        });
        origin = `http://127.0.0.1:${server.port}`;
        browser = await chromium.launch({
            executablePath: (lookup as { executable: string }).executable,
            headless: true,
        });
        context = await browser.newContext({
            hasTouch: true,
            viewport: { width: 1100, height: 900 },
        });
        page = await context.newPage();
        cdp = await context.newCDPSession(page);
    });

    afterAll(async () => {
        await context?.close();
        await browser?.close();
        server?.stop(true);
    });

    const asteroids = 'examples/platforms/game-2d/apps/asteroids.lm';
    const shipped = readFileSync(
        new URL('../../examples/platforms/game-2d/platform/host/browser/host.ts', import.meta.url),
        'utf8',
    );
    const draftMarker = '// Rebuilt clear color';

    const hostButton = () => page.getByRole('button', { name: 'host/browser/host.ts' });
    const hostEditor = () => page.getByRole('textbox', { name: 'TypeScript source code' });
    const rebuild = () => page.getByRole('button', { name: 'Rebuild host and run' });
    const stop = () => page.getByRole('button', { name: 'Stop', exact: true });

    async function editHost(text: string) {
        await hostEditor().focus();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.insertText(text);
    }

    async function waitForAsteroidsColor(rgb: [number, number, number]) {
        await page.waitForFunction(
            (rgb) => {
                const canvas = document.querySelector<HTMLCanvasElement>(
                    'canvas[aria-label="Asteroids game screen"]',
                );
                const pixel = canvas?.getContext('2d')?.getImageData(4, 4, 1, 1).data;
                return pixel && rgb.every((value, channel) => pixel[channel] === value);
            },
            rgb,
            { timeout: 45_000 },
        );
    }

    const clearColor = (source: string, rgb: [number, number, number]) =>
        draftMarker +
        '\n' +
        source.replace(
            "commands.push(['clear', ...args]);",
            `commands.push(['clear', { ...args[0], r: ${rgb[0]}, g: ${rgb[1]}, b: ${rgb[2]} }]);`,
        );

    test('rebuilds the Asteroids host on TypeScript and Direct Wasm', async () => {
        await page.goto(`${origin}/?example=${encodeURIComponent(asteroids)}`, {
            waitUntil: 'load',
        });
        await hostButton().click();
        const draft = clearColor(shipped, [25, 165, 95]);
        await editHost(draft);
        await rebuild().click();
        await waitForAsteroidsColor([25, 165, 95]);
        await page.getByText('Rebuilt host revision 1', { exact: true }).waitFor();
        await stop().click();
        await page.locator('iframe[title="Isolated game worker"]').waitFor({ state: 'detached' });

        await page.getByLabel('Backend').selectOption({ label: 'Direct Wasm' });
        await rebuild().click();
        await waitForAsteroidsColor([25, 165, 95]);
        await page.getByText('Rebuilt host revision 2', { exact: true }).waitFor();
        await stop().click();
        await page.getByRole('button', { name: 'Revert file' }).click();
        await page.getByRole('button', { name: 'Run', exact: true }).click();
        await waitForAsteroidsColor([8, 8, 18]);
        await page.getByText('Shipped host', { exact: true }).waitFor();
        await stop().click();
    });

    test('keeps the current game on invalid and superseded host builds and persists source only', async () => {
        await page.goto(`${origin}/?example=${encodeURIComponent(asteroids)}`, {
            waitUntil: 'load',
        });
        await page.getByRole('button', { name: 'Run', exact: true }).click();
        await waitForAsteroidsColor([8, 8, 18]);
        await hostButton().click();
        await editHost(shipped + '\nconst broken: number = "typed error";');
        await rebuild().click();
        await page
            .getByRole('button', { name: /host.ts:.*string.*not assignable to type.*number/ })
            .waitFor();
        await waitForAsteroidsColor([8, 8, 18]);

        await editHost('export const browserHost = { createHost: 42 };');
        await rebuild().click();
        await page.getByText(/Export browserHost with a callable createHost/).waitFor();
        await waitForAsteroidsColor([8, 8, 18]);

        // An unresponsive module load must be disposable without touching the running game.
        await editHost(shipped + '\nwhile (true) {}');
        await rebuild().click();
        await page.getByRole('button', { name: 'Stop host build' }).waitFor();
        const draft = clearColor(shipped, [140, 30, 75]);
        await editHost(draft);
        await rebuild().click();
        await waitForAsteroidsColor([140, 30, 75]);

        await page.reload({ waitUntil: 'load' });
        expect(await hostEditor().innerText()).toContain(draftMarker);
        expect(await page.locator('iframe[title="Isolated game worker"]').count()).toBe(0);
        await page.getByText(/Shipped host.+Host edits pending rebuild/).waitFor();
        await page.getByRole('button', { name: 'Run', exact: true }).click();
        await waitForAsteroidsColor([8, 8, 18]);

        await page.getByRole('button', { name: 'Browse examples' }).click();
        await page.getByRole('button', { name: /Pong/ }).click();
        await page.getByRole('button', { name: 'Discard and open' }).click();
        await hostButton().click();
        expect(await hostEditor().innerText()).not.toContain(draftMarker);
        expect(await page.getByRole('button', { name: 'Revert file' }).isDisabled()).toBe(true);
        await page.getByRole('button', { name: 'Run', exact: true }).click();
        await page.getByLabel('Pong game screen', { exact: true }).waitFor({ state: 'visible' });
        await stop().click();
    });

    test('renders ordered buttons, moves Pong through them, and produces no mouse fire', async () => {
        const example = 'examples/platforms/game-2d/apps/pong.lm';
        await page.goto(`${origin}/?example=${encodeURIComponent(example)}`, { waitUntil: 'load' });
        await page.getByRole('button', { name: 'Run', exact: true }).click();
        const canvas = page.locator('canvas[aria-label="Pong game screen"]');
        await canvas.waitFor({ state: 'visible', timeout: 60_000 });
        await canvas.scrollIntoViewIfNeeded();

        await page.evaluate(() => {
            const events: string[] = [];
            const state = window as unknown as { __game2dMouseEvents?: string[] };
            state.__game2dMouseEvents = events;
            const record = (event: MouseEvent) => {
                events.push(`${event.type}:${(event.target as Element | null)?.tagName ?? '?'}`);
            };
            document.addEventListener('mousedown', record, true);
            document.addEventListener('mouseup', record, true);
            document.addEventListener(
                'mousemove',
                (event) => {
                    if (event.target instanceof HTMLCanvasElement) record(event);
                },
                true,
            );
        });

        // Touching the Keys-mode canvas reveals the bar on hybrid devices and must not be taken as
        // a game touch or a compatibility mouse event.
        const canvasBox = await canvas.boundingBox();
        if (!canvasBox) throw new Error('the Pong canvas has no layout box');
        const canvasX = canvasBox.x + canvasBox.width / 2;
        const canvasY = canvasBox.y + canvasBox.height / 2;
        const scrollBefore = await page.evaluate(() => window.scrollY);
        await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [{ x: canvasX, y: canvasY, id: 1 }],
        });
        await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            touchPoints: [{ x: canvasX, y: canvasY - 50, id: 1 }],
        });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);

        const controls = page.getByRole('group', { name: 'Touch controls' });
        await controls.waitFor({ state: 'visible', timeout: 5_000 });
        const buttons = controls.locator('button');
        expect(await buttons.allTextContents()).toEqual(['▲', '▼']);
        expect(
            await buttons.evaluateAll((items) =>
                items.map((item) => item.getAttribute('aria-label')),
            ),
        ).toEqual(['ArrowUp', 'ArrowDown']);

        const up = controls.getByRole('button', { name: 'ArrowUp', exact: true });
        const down = controls.getByRole('button', { name: 'ArrowDown', exact: true });
        await up.scrollIntoViewIfNeeded();
        const upBox = await up.boundingBox();
        if (!upBox) throw new Error('the ArrowUp button has no layout box');
        expect(upBox.width).toBeGreaterThanOrEqual(44);
        expect(upBox.height).toBeGreaterThanOrEqual(44);

        const initial = await page.evaluate(leftPaddleCenter);
        expect(initial).toBeGreaterThan(0);

        await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [{ x: upBox.x + upBox.width / 2, y: upBox.y + upBox.height / 2, id: 2 }],
        });
        let held = 0;
        try {
            await page.waitForFunction(
                leftPaddleMoved,
                { initial, direction: -1 },
                { timeout: 5_000 },
            );
            held = await page.evaluate(leftPaddleCenter);
        } finally {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        }
        await page.waitForTimeout(150);
        const released = await page.evaluate(leftPaddleCenter);
        expect(Math.abs(released - held)).toBeLessThanOrEqual(12);

        const beforeDown = await page.evaluate(leftPaddleCenter);
        await down.scrollIntoViewIfNeeded();
        const downBox = await down.boundingBox();
        if (!downBox) throw new Error('the ArrowDown button has no layout box');
        await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [
                { x: downBox.x + downBox.width / 2, y: downBox.y + downBox.height / 2, id: 3 },
            ],
        });
        try {
            await page.waitForFunction(
                leftPaddleMoved,
                { initial: beforeDown, direction: 1 },
                { timeout: 5_000 },
            );
        } finally {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        }

        const mouseEvents = await page.evaluate(
            () => (window as unknown as { __game2dMouseEvents: string[] }).__game2dMouseEvents,
        );
        expect(mouseEvents).toEqual([]);
    });

    test('Native mode delivers canvas touches without mouse buttons or page scroll', async () => {
        const base = 'examples/platforms/game-2d/apps/pong.lm';
        await page.goto(`${origin}/`, { waitUntil: 'load' });
        // Wait for the first document to mount and clear its unedited scratchpad before injecting
        // a Native-mode source under the Pong example path.
        await page.getByRole('button', { name: 'Run', exact: true }).waitFor({ timeout: 30_000 });
        await page.waitForTimeout(100);
        await page.evaluate(
            ({ base, code }) => {
                localStorage.setItem(
                    'laminar-playground-scratchpad',
                    JSON.stringify({ base, code }),
                );
            },
            { base, code: NATIVE_PROBE_APP },
        );
        await page.goto(`${origin}/?example=${encodeURIComponent(base)}`, { waitUntil: 'load' });
        await page.getByRole('button', { name: 'Run', exact: true }).click();

        const canvas = page.locator('canvas[aria-label="Native Touch Probe game screen"]');
        await canvas.waitFor({ state: 'visible', timeout: 60_000 });
        await canvas.scrollIntoViewIfNeeded();
        expect(
            await page.evaluate(
                () =>
                    getComputedStyle(
                        document.querySelector<HTMLCanvasElement>(
                            'canvas[aria-label="Native Touch Probe game screen"]',
                        )!,
                    ).touchAction,
            ),
        ).toBe('none');

        await page.evaluate(() => {
            const events: string[] = [];
            const state = window as unknown as { __game2dMouseEvents?: string[] };
            state.__game2dMouseEvents = events;
            const record = (event: MouseEvent) => {
                events.push(`${event.type}:${(event.target as Element | null)?.tagName ?? '?'}`);
            };
            document.addEventListener('mousedown', record, true);
            document.addEventListener('mouseup', record, true);
            document.addEventListener(
                'mousemove',
                (event) => {
                    if (event.target instanceof HTMLCanvasElement) record(event);
                },
                true,
            );
        });

        const waitForProbe = async (want: Partial<NativeProbeState>) => {
            const deadline = Date.now() + 5_000;
            for (;;) {
                const state = await page.evaluate(nativeProbeState);
                if (
                    state &&
                    Object.entries(want).every(
                        ([key, value]) => state[key as keyof NativeProbeState] === value,
                    )
                )
                    return state;
                if (Date.now() > deadline)
                    throw new Error(
                        `Native probe did not reach ${JSON.stringify(want)}: ${JSON.stringify(state)}`,
                    );
                await page.waitForTimeout(25);
            }
        };

        const initial = await waitForProbe({
            down: false,
            pressed: false,
            released: false,
            mouse: false,
        });
        expect(initial).toEqual({ down: false, pressed: false, released: false, mouse: false });

        const box = await canvas.boundingBox();
        if (!box) throw new Error('the Native probe canvas has no layout box');
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        const scrollBefore = await page.evaluate(() => window.scrollY);
        try {
            await cdp.send('Input.dispatchTouchEvent', {
                type: 'touchStart',
                touchPoints: [{ x, y, id: 11 }],
            });
            await waitForProbe({ down: true, pressed: true, mouse: false });
            await cdp.send('Input.dispatchTouchEvent', {
                type: 'touchMove',
                touchPoints: [{ x, y: y - 120, id: 11 }],
            });
            await waitForProbe({ down: true, mouse: false });
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            const ended = await waitForProbe({ down: false, released: true, mouse: false });
            expect(ended.pressed).toBe(true);
        } finally {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        }

        expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
        expect(
            await page.evaluate(
                () => (window as unknown as { __game2dMouseEvents: string[] }).__game2dMouseEvents,
            ),
        ).toEqual([]);
    });
});
