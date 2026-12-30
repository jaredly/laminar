// `laminar dev` in a real browser (docs/done/browser-dev-server.md): pages of the counter are opened
// from a dev server, clicked and edited on disk, and each edit swaps the code or reloads the page. A
// swap repaints the counter from the model it holds, so new text shows without a click. Each step
// waits for the page's own load event or for a state it expects, never for a fixed time.
//
// A missing Chromium is a visible skip; the browser CI job sets LAMINAR_REQUIRE_BROWSER=1, which
// makes it a failure (see test/platforms/wasm-direct-browser.test.ts).
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { DevSession } from '@/src/dev/session.ts';
import { startDevServer, type DevServer } from '@/cli/dev/server.ts';
import { findChromium } from '../browser/chromium.ts';
import {
    declarativeUiIn,
    sharedSession,
    teaUiIn,
    teaUiMain,
    temporaryDirectory,
} from './helpers.ts';

const required = process.env.LAMINAR_REQUIRE_BROWSER === '1';
const lookup = findChromium();
if (lookup.status === 'UNAVAILABLE')
    console.warn(
        `[dev-browser] UNAVAILABLE chromium: ${lookup.reason}. The browser cases did not run.`,
    );
const suite = lookup.status === 'found' ? describe : describe.skip;

if (required && lookup.status !== 'found')
    test('LAMINAR_REQUIRE_BROWSER needs a Chromium', () => {
        throw Error(
            `LAMINAR_REQUIRE_BROWSER=1 but ${lookup.status === 'UNAVAILABLE' ? lookup.reason : ''}`,
        );
    });

setDefaultTimeout(120_000);

const temporary = temporaryDirectory();
const cache = sharedSession();

/** Waits for something in this process, such as a line in the server's log. */
async function until(condition: () => boolean): Promise<void> {
    const deadline = Date.now() + 30_000;
    while (!condition()) {
        if (Date.now() > deadline) throw new Error(`Never came true: ${condition}`);
        await Bun.sleep(5);
    }
}

suite('laminar dev in Chromium', () => {
    let browser: Browser;
    const servers: DevServer[] = [];

    beforeAll(async () => {
        browser = await chromium.launch({
            executablePath: (lookup as { executable: string }).executable,
            headless: true,
        });
    });
    afterAll(async () => {
        for (const server of servers.splice(0)) await server.close();
        await browser?.close();
        rmSync(temporary, { recursive: true, force: true });
    });

    /** Each server is on its own session, and its page is opened on the root. */
    function start(file: string) {
        const logs: string[] = [];
        const server = startDevServer({
            session: new DevSession({ file, session: cache }),
            port: 0,
            log: (line) => logs.push(line),
        });
        servers.push(server);
        return { server, logs };
    }

    /** The page's own load: waits for the event the navigation fires, not for a delay. */
    const loaded = (page: Page) => page.waitForEvent('load', { timeout: 30_000 });
    const overlayText = (page: Page) =>
        page.evaluate(() => {
            const host = document.querySelector('[data-laminar-dev]');
            return host?.shadowRoot?.textContent ?? null;
        });
    /** Waits until `text` is on the counter, polling the page's own state (no fixed delay). */
    const waitForText = (page: Page, text: string) =>
        page.waitForFunction(
            (wanted) => (document.getElementById('app')?.textContent ?? '').includes(wanted),
            text,
            { timeout: 30_000 },
        );

    /** The generation that the page runs, from the session its host and its client share. */
    async function waitForGeneration(page: Page, generation: number) {
        const session = await page.evaluateHandle(
            async () =>
                (await import('/host/ts-browser/laminar_generated/dev-session.js' as string))
                    .session,
        );
        await page.waitForFunction(
            ({ session, generation }) => session.generation === generation,
            { session, generation },
            { timeout: 30_000 },
        );
    }
    const waitForOverlay = (page: Page, shown: boolean) =>
        page.waitForFunction(
            (wanted) => (document.querySelector('[data-laminar-dev]') !== null) === wanted,
            shown,
            { timeout: 30_000 },
        );
    const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

    /** The counter in a page of its own, at 2, and marked so that a page load shows. */
    async function counter() {
        const project = teaUiIn(temporary);
        const { server, logs } = start(project.path(teaUiMain));
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(String(error)));
        await page.goto(server.url, { waitUntil: 'load' });
        await button(page, '+').click();
        await button(page, '+').click();
        await waitForText(page, 'count: 2 (2 handled)');
        await mark(page);
        return { project, server, logs, page, errors };
    }
    const mark = (page: Page) =>
        page.evaluate(() => void ((window as unknown as { marker: boolean }).marker = true));
    const isMarked = (page: Page) =>
        page.evaluate(() => (window as unknown as { marker?: boolean }).marker === true);

    test('an edit of code replaces it without a page load, and keeps the state', async () => {
        const { project, server, page, errors } = await counter();
        expect(page.url()).toBe(`${server.url}host/ts-browser/index.html`);
        // Two edits in one build.
        project.edit(teaUiMain, '"count: ', '"total: ');
        project.edit(teaUiMain, 'model.count * 2', 'model.count * 5');
        await waitForGeneration(page, 2);
        await waitForText(page, 'total: 2 (2 handled)');
        // The new `update` runs on the next click.
        await button(page, 'x2').click();
        await waitForText(page, 'total: 10 (3 handled)');
        expect(await isMarked(page)).toBe(true);

        // Again, from a build that was itself swapped in.
        project.edit(teaUiMain, '"total: ', '"sum: ');
        await waitForGeneration(page, 3);
        await waitForText(page, 'sum: 10 (3 handled)');
        await button(page, '-').click();
        await waitForText(page, 'sum: 9 (4 handled)');
        expect(await isMarked(page)).toBe(true);
        expect(errors).toEqual([]);
        await page.close();
    });

    test('declarative keyed inputs keep identity, selection and composition and route after a swap', async () => {
        const main = 'apps/editable/main.lm';
        const project = declarativeUiIn(temporary, 'editable');
        const { server } = start(project.path(main));
        const page = await browser.newPage();
        try {
            const errors: string[] = [];
            page.on('pageerror', (error) => errors.push(String(error)));
            await page.goto(server.url, { waitUntil: 'load' });
            await waitForText(page, 'Editable rows');
            await mark(page);

            const first = page.getByRole('textbox', { name: 'Row 1' });
            const second = page.getByRole('textbox', { name: 'Row 2' });
            const firstNode = await first.elementHandle();
            const secondNode = await second.elementHandle();
            await first.evaluate((input: HTMLInputElement) => {
                input.focus();
                input.setSelectionRange(1, 3, 'backward');
            });
            await button(page, 'Reverse').evaluate((control: HTMLButtonElement) => control.click());
            await page.waitForFunction(() => document.querySelector('[data-row]')?.id === 'row-2');
            expect(await first.evaluate((input, node) => input === node, firstNode)).toBe(true);
            expect(await second.evaluate((input, node) => input === node, secondNode)).toBe(true);
            expect(
                await first.evaluate((input: HTMLInputElement) => [
                    document.activeElement === input,
                    input.selectionStart,
                    input.selectionEnd,
                    input.selectionDirection,
                ]),
            ).toEqual([true, 1, 3, 'backward']);

            await first.evaluate((input: HTMLInputElement) => {
                input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
                input.value = '東京';
                input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
            });
            await button(page, 'Reset first').evaluate((control: HTMLButtonElement) =>
                control.click(),
            );
            await waitForText(page, 'Row 1 value: apricot');
            expect(await first.inputValue()).toBe('東京');
            await first.evaluate((input: HTMLInputElement) => {
                input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
                input.dispatchEvent(new InputEvent('input', { bubbles: true }));
            });
            await waitForText(page, 'Row 1 value: 東京');
            expect(await second.inputValue()).toBe('bravo');

            await button(page, 'Remove 1').click();
            await first.waitFor({ state: 'detached' });
            await firstNode.evaluate((input: HTMLInputElement) => {
                input.value = 'detached';
                input.dispatchEvent(new InputEvent('input', { bubbles: true }));
            });
            await second.fill('still interactive');
            await waitForText(page, 'Row 2 value: still interactive');
            expect(await second.evaluate((input, node) => input === node, secondNode)).toBe(true);

            project.edit(main, 'Editable rows', 'Updated rows');
            await waitForGeneration(page, 2);
            await waitForText(page, 'Updated rows');
            expect(await isMarked(page)).toBe(true);
            expect(await first.inputValue()).toBe('alpha');
            expect(await second.evaluate((input, node) => input === node, secondNode)).toBe(false);
            await first.fill('new build');
            await waitForText(page, 'Row 1 value: new build');
            expect(errors).toEqual([]);
        } finally {
            await page.close();
        }
    });

    test('declarative DOM events retain their frame through reuse and retire in input order', async () => {
        const project = declarativeUiIn(temporary, 'editable');
        const { server } = start(project.path('apps/editable/main.lm'));
        const page = await browser.newPage();
        try {
            await page.goto(server.url, { waitUntil: 'load' });
            await waitForText(page, 'Editable rows');
            const result = await page.evaluate(async () => {
                const { DomRenderer } = (await import(
                    '/host/ts-browser/dom.js' as string
                )) as typeof import('../../examples/platforms/declarative-ui/platform/host/ts-browser/dom.ts');
                const root = document.createElement('div');
                const dom = new DomRenderer(root);
                const signal = new AbortController().signal;
                const button = (key: string, action: number) => ({
                    kind: 'button' as const,
                    key,
                    label: key,
                    action,
                    attributes: [],
                });
                const input = (action: number) => ({
                    kind: 'input' as const,
                    value: 'value',
                    action,
                    attributes: [],
                });
                const tree = (
                    ...children: import('../../examples/platforms/declarative-ui/platform/host/ts-browser/dom.ts').DomTree[]
                ) => ({ kind: 'element' as const, tag: 'div', attributes: [], children });
                dom.present(0, tree(button('a', 0), input(1), button('b', 2)));
                const [a, b] = [...root.querySelectorAll('button')];
                const field = root.querySelector('input');
                a!.click();
                dom.present(1, tree(button('b', 0), input(1), button('a', 2)));
                const reused =
                    root.querySelector('button') === b && root.querySelector('input') === field;
                b!.click();
                const events = [
                    await dom.nextEvent(signal),
                    await dom.nextEvent(signal),
                    await dom.nextEvent(signal),
                ];
                a!.click();
                dom.present(2, tree(button('b', 0), { ...input(1), key: 'a' }));
                events.push(await dom.nextEvent(signal));
                const replaced = root.querySelector('input') !== field && !root.contains(a!);
                let duplicate = '';
                try {
                    dom.present(3, tree(button('b', 0), button('b', 1)));
                } catch (error) {
                    duplicate = (error as Error).message;
                }
                const unchanged =
                    root.querySelector('button') === b &&
                    root.querySelectorAll('button').length === 1;
                const abort = new AbortController();
                const read = dom.nextEvent(abort.signal);
                abort.abort('aborted read');
                const cancelled = await read.catch((reason) => reason);
                const stopped = dom.nextEvent(signal);
                dom.unmount();
                events.push(await stopped);
                return { events, reused, replaced, duplicate, unchanged, cancelled };
            });
            expect(result).toEqual({
                events: [
                    { kind: 'click', frame: 0, action: 0, mount: 1 },
                    { kind: 'retire', frame: 0 },
                    { kind: 'click', frame: 1, action: 0, mount: 3 },
                    { kind: 'retire', frame: 1 },
                    { kind: 'unmount' },
                ],
                reused: true,
                replaced: true,
                duplicate: 'Duplicate sibling key: b',
                unchanged: true,
                cancelled: 'aborted read',
            });
        } finally {
            await page.close();
        }
    });

    test('an edit of view repaints the page at once, keeping the count, and a changed button sends its new message', async () => {
        const { project, page, errors } = await counter();
        project.edit(teaUiMain, '"count: ', '"now ');
        await waitForGeneration(page, 2);
        // No click: the text is the new view's, with the count the page held.
        await waitForText(page, 'now 2 (2 handled)');
        expect(await isMarked(page)).toBe(true);

        // The x2 button of the new view sends Increment: the count goes up by one, not doubled.
        project.edit(
            teaUiMain,
            'Node.Button("x2", Msg.Double)',
            'Node.Button("x2", Msg.Increment)',
        );
        await waitForGeneration(page, 3);
        await waitForText(page, 'now 2 (2 handled)');
        await button(page, 'x2').click();
        await waitForText(page, 'now 3 (3 handled)');
        expect(await isMarked(page)).toBe(true);
        expect(errors).toEqual([]);
        await page.close();
    });

    test('a broken edit is an overlay over the running page, and fixing it keeps the state', async () => {
        const { project, page, errors } = await counter();
        project.edit(teaUiMain, 'model.count}', 'model.count + "x"}');
        await waitForOverlay(page, true);
        const diagnostics = await overlayText(page);
        expect(diagnostics).toContain('main.lm');
        expect(diagnostics).toContain('Dismiss');
        await button(page, '+').click();
        await waitForText(page, 'count: 3 (3 handled)');

        // The fix swaps, takes the overlay away and repaints with the count it held.
        project.edit(teaUiMain, 'model.count + "x"}', 'model.count + 100}');
        await waitForOverlay(page, false);
        await waitForText(page, 'count: 103 (3 handled)');
        await button(page, '+').click();
        await waitForText(page, 'count: 104 (4 handled)');

        // Escape dismisses the overlay, and the page still follows the next build.
        project.edit(teaUiMain, 'model.count + 100}', 'model.count + "x"}');
        await waitForOverlay(page, true);
        await page.keyboard.press('Escape');
        expect(await overlayText(page)).toBeNull();
        project.edit(teaUiMain, 'model.count + "x"}', 'model.count}');
        await waitForGeneration(page, 3);
        await button(page, '+').click();
        await waitForText(page, 'count: 5 (5 handled)');
        expect(await isMarked(page)).toBe(true);
        expect(errors).toEqual([]);
        await page.close();
    });

    test('a field with a default added to Model reloads the page and keeps the count', async () => {
        const { project, page, errors } = await counter();
        const reloaded = loaded(page);
        // `init` and `update` are unchanged: a record built without the field takes its default.
        project.edit(
            'apps/counter/Model.lm',
            'handled: Int = 0,',
            'handled: Int = 0,\n    extra: Int = 5,',
        );
        await reloaded;
        expect(await isMarked(page)).toBe(false);
        await waitForText(page, 'count: 2 (2 handled)');
        await button(page, '+').click();
        await waitForText(page, 'count: 3 (3 handled)');
        expect(errors).toEqual([]);
        await page.close();
    });

    test('an edit of the host reloads the page and keeps the count', async () => {
        const { project, page, errors } = await counter();
        const reloaded = loaded(page);
        project.edit(
            'platform/host/ts-browser/dom.ts',
            'app.startFrom(hot?.restored);',
            'root.title = "edited"; app.startFrom(hot?.restored);',
        );
        await reloaded;
        expect(await isMarked(page)).toBe(false);
        await waitForText(page, 'count: 2 (2 handled)');
        expect(await page.locator('#app').getAttribute('title')).toBe('edited');
        expect(errors).toEqual([]);
        await page.close();
    });

    test('a saved model that no longer loads starts again from init, with no error', async () => {
        const { project, page, errors } = await counter();
        const reloaded = loaded(page);
        // `handled` changes from Int to String: the saved count has no valid String in its place.
        project.edit('apps/counter/Model.lm', 'handled: Int = 0,', 'handled: String = "0",');
        project.edit(teaUiMain, 'Model.{count: 0, handled: 0}', 'Model.{count: 0, handled: "0"}');
        project.edit(teaUiMain, 'handled: model.handled + 1}', 'handled: "${model.handled}"}');
        await reloaded;
        await waitForText(page, 'count: 0 (0 handled)');
        expect(await isMarked(page)).toBe(false);
        await waitForOverlay(page, false);
        expect(errors).toEqual([]);
        await page.close();
    });

    test("the person's own reload starts from init, after a reload by laminar dev kept the count", async () => {
        const { project, page, errors } = await counter();
        const reloaded = loaded(page);
        project.edit(
            'apps/counter/Model.lm',
            'handled: Int = 0,',
            'handled: Int = 0,\n    extra: Int = 5,',
        );
        await reloaded;
        await waitForText(page, 'count: 2 (2 handled)');

        // The reload the person makes is not one `laminar dev` made: nothing was left for it to take.
        await mark(page);
        await page.reload({ waitUntil: 'load' });
        await waitForText(page, 'count: 0 (0 handled)');
        expect(await isMarked(page)).toBe(false);
        expect(errors).toEqual([]);
        await page.close();
    });

    test('an edit that overtakes the import of the one before it is what the page ends on', async () => {
        const { project, logs, page, errors } = await counter();
        const held = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        await page.route('**/@laminar/gen/2.js', async (route) => {
            held.resolve();
            await release.promise;
            await route.continue();
        });
        project.edit(teaUiMain, '"count: ', '"total: ');
        await held.promise;
        project.edit(teaUiMain, '"total: ', '"sum: ');
        await until(() => logs.some((line) => line.startsWith('generation 3 ')));
        release.resolve();
        await waitForGeneration(page, 3);
        await waitForText(page, 'sum: 2 (2 handled)');
        await button(page, 'x2').click();
        await waitForText(page, 'sum: 4 (3 handled)');
        expect(await isMarked(page)).toBe(true);
        expect(errors).toEqual([]);
        await page.close();
    });

    test('a generation that does not load reloads the page', async () => {
        const { project, page } = await counter();
        const logged: string[] = [];
        page.on('console', (message) => logged.push(message.text()));
        await page.route('**/@laminar/gen/2.js', (route) => route.abort(), { times: 1 });
        const reloaded = loaded(page);
        project.edit(teaUiMain, '"count: ', '"total: ');
        await reloaded;
        // The page reloads with the model it held, which is 2 after two clicks.
        await waitForText(page, 'total: 2 (2 handled)');
        expect(await isMarked(page)).toBe(false);
        expect(logged.join('\n')).toContain('Generation 2 did not load');
        await page.close();
    });

    test('a host that fails to follow a swap, and to save its state, is reloaded', async () => {
        const { project, page } = await counter();
        const logged: string[] = [];
        page.on('console', (message) => logged.push(message.text()));
        await page.evaluate(async () => {
            const { hot } = await import('/host/ts-browser/laminar_generated/program.js' as string);
            hot.onSwap(() => {
                throw new Error('cannot repaint');
            });
            hot.preserve(() => {
                throw new Error('cannot save');
            });
        });
        const reloaded = loaded(page);
        project.edit(teaUiMain, '"count: ', '"total: ');
        await reloaded;
        await waitForText(page, 'total: 0 (0 handled)');
        expect(await isMarked(page)).toBe(false);
        expect(logged.join('\n')).toMatch(/cannot repaint[^]*cannot save/);
        await page.close();
    });

    test('a page that missed the reload for an edited host reloads at the next message', async () => {
        const project = teaUiIn(temporary);
        const { server } = start(project.path(teaUiMain));
        const page = await browser.newPage();
        const lost = Promise.withResolvers<void>();
        let losing = true;
        await page.routeWebSocket(/@laminar\/socket/, (socket) => {
            const upstream = socket.connectToServer();
            upstream.onMessage((message) => {
                if (losing && JSON.parse(String(message)).kind === 'reload') {
                    losing = false;
                    lost.resolve();
                } else socket.send(message);
            });
        });
        await page.goto(server.url, { waitUntil: 'load' });
        await waitForText(page, 'count: 0 (0 handled)');
        await mark(page);
        project.edit(
            'platform/host/ts-browser/dom.ts',
            'app.startFrom(hot?.restored);',
            'root.title = "new"; app.startFrom(hot?.restored);',
        );
        await lost.promise;
        expect(await isMarked(page)).toBe(true);
        const reloaded = loaded(page);
        project.edit(teaUiMain, '"count: ', '"total: ');
        await reloaded;
        await waitForText(page, 'total: 0 (0 handled)');
        expect(await page.locator('#app').getAttribute('title')).toBe('new');
        await page.close();
    });

    test('a page that was loading while the host was edited does not keep the old host', async () => {
        const project = teaUiIn(temporary);
        const { server, logs } = start(project.path(teaUiMain));
        const page = await browser.newPage();
        const held = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        // The HTML and the host's modules are of generation 1, and the session is of generation 2.
        // The client starts after that build, so no message about it reaches this page.
        await page.route(
            '**/@laminar/client.js*',
            async (route) => {
                await release.promise;
                await route.continue();
            },
            { times: 1 },
        );
        await page.route(
            '**/laminar_generated/dev-session.js',
            async (route) => {
                held.resolve();
                await release.promise;
                await route.continue();
            },
            { times: 1 },
        );
        await page.goto(server.url, { waitUntil: 'commit' });
        await held.promise;
        await page.waitForFunction(
            () => performance.getEntriesByName(new URL('dom.js', location.href).href).length > 0,
        );
        project.edit(
            'platform/host/ts-browser/dom.ts',
            'app.startFrom(hot?.restored);',
            'root.title = "new"; app.startFrom(hot?.restored);',
        );
        await until(() => logs.some((line) => line.startsWith('generation 2 ')));
        release.resolve();
        await page.waitForFunction(() => document.getElementById('app')?.title === 'new');
        await waitForText(page, 'count: 0 (0 handled)');
        await page.close();
    });

    test('a page with no program of its own shows the output of laminar:default', async () => {
        const file = join(temporary, 'hello.lm');
        writeFileSync(file, 'Console.print("hello from laminar dev")\n');
        const { server } = start(file);
        const page = await browser.newPage();
        await page.goto(server.url, { waitUntil: 'load' });
        await page.waitForFunction(
            () =>
                (document.getElementById('output')?.textContent ?? '').includes(
                    'hello from laminar dev',
                ),
            undefined,
            { timeout: 30_000 },
        );
        // It runs from the start for each build.
        const reloaded = loaded(page);
        writeFileSync(file, 'Console.print("hello again")\n');
        await reloaded;
        await page.waitForFunction(() =>
            document.getElementById('output')?.textContent?.includes('hello again'),
        );
        await page.close();
    });

    test('a host type error that still strips reloads the page, shows the error, and clears when fixed', async () => {
        const { project, page, errors } = await counter();
        const dom = 'platform/host/ts-browser/dom.ts';
        const original = project.read(dom);
        const reloaded = loaded(page);
        // Types are stripped, so this runs; only the check of the host sees the error.
        project.write(dom, `${original}\nexport const typed: number = 'not a number';\n`);
        await reloaded;
        await waitForText(page, 'count: 2 (2 handled)');
        await button(page, '+').click();
        await waitForText(page, 'count: 3 (3 handled)');
        // The check finishes after the page runs, and the overlay names the file it is in.
        await page.waitForFunction(
            () =>
                (
                    document.querySelector('[data-laminar-dev]')?.shadowRoot?.textContent ?? ''
                ).includes('TS2322'),
            undefined,
            { timeout: 60_000 },
        );
        const shown = await overlayText(page);
        expect(shown).toContain('the host has type errors');
        expect(shown).toContain('dom.ts');
        // Fixing the host reloads the page, which keeps its count, and the overlay goes.
        const fixed = loaded(page);
        project.write(dom, original);
        await fixed;
        await waitForText(page, 'count: 3 (3 handled)');
        await waitForOverlay(page, false);
        expect(errors).toEqual([]);
        await page.close();
    });

    test('a swap keeps a host type error on screen, and a dismissed one stays dismissed', async () => {
        const { project, page, errors } = await counter();
        const dom = 'platform/host/ts-browser/dom.ts';
        const original = project.read(dom);
        const reloaded = loaded(page);
        project.write(dom, `${original}\nexport const typed: number = 'not a number';\n`);
        await reloaded;
        const hostError = () =>
            page.waitForFunction(
                () =>
                    (
                        document.querySelector('[data-laminar-dev]')?.shadowRoot?.textContent ?? ''
                    ).includes('TS2322'),
                undefined,
                { timeout: 60_000 },
            );
        await hostError();
        // A swap of Laminar code: the page repaints, and the host error that still holds stays up.
        project.edit(teaUiMain, '"count: ', '"total: ');
        await waitForText(page, 'total: 2 (2 handled)');
        expect(await overlayText(page)).toContain('TS2322');
        // Dismissed, it does not come back on the next swap, which has the same error.
        await page.keyboard.press('Escape');
        await waitForOverlay(page, false);
        project.edit(teaUiMain, '"total: ', '"sum: ');
        await waitForText(page, 'sum: 2 (2 handled)');
        expect(await overlayText(page)).toBeNull();
        expect(errors).toEqual([]);
        await page.close();
    });

    test('a build error is shown in place of a host error, which returns once the build is fixed', async () => {
        const { project, page, errors } = await counter();
        const dom = 'platform/host/ts-browser/dom.ts';
        const original = project.read(dom);
        const reloaded = loaded(page);
        project.write(dom, `${original}\nexport const typed: number = 'not a number';\n`);
        await reloaded;
        await page.waitForFunction(
            () =>
                (
                    document.querySelector('[data-laminar-dev]')?.shadowRoot?.textContent ?? ''
                ).includes('TS2322'),
            undefined,
            { timeout: 60_000 },
        );
        // A Laminar error: the page keeps what it runs, and the build error takes the overlay.
        project.edit(teaUiMain, 'model.count * 2', 'model.count * ');
        await page.waitForFunction(
            () =>
                (
                    document.querySelector('[data-laminar-dev]')?.shadowRoot?.textContent ?? ''
                ).includes('did not build'),
            undefined,
            { timeout: 60_000 },
        );
        expect(await overlayText(page)).not.toContain('TS2322');
        project.edit(teaUiMain, 'model.count * ', 'model.count * 2');
        await page.waitForFunction(
            () =>
                (
                    document.querySelector('[data-laminar-dev]')?.shadowRoot?.textContent ?? ''
                ).includes('TS2322'),
            undefined,
            { timeout: 60_000 },
        );
        expect(await overlayText(page)).toContain('the host has type errors');
        expect(errors).toEqual([]);
        await page.close();
    });
});
