// `laminar dev` in a real browser (docs/plans/browser-dev-server.md, phase 3): a page of the counter
// is opened from a dev server, clicked, edited on disk, broken and fixed. Each step waits for the
// page's own load event or for the text it expects, never for a fixed time.
//
// A missing Chromium is a visible skip; the browser CI job sets LAMINAR_REQUIRE_BROWSER=1, which
// makes it a failure (see test/platforms/wasm-direct-browser.test.ts).
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { DevSession } from '@/src/dev/session.ts';
import { startDevServer, type DevServer } from '@/src/dev/server.ts';
import { findChromium } from '../browser/chromium.ts';
import { sharedSession, teaUiIn, teaUiMain, temporaryDirectory } from './helpers.ts';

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

    test('the counter repaints and reloads on edits, shows a broken edit as an overlay, and recovers', async () => {
        const project = teaUiIn(temporary);
        const { server } = start(project.path(teaUiMain));
        const page = await browser.newPage();
        const pageErrors: string[] = [];
        page.on('pageerror', (error) => pageErrors.push(String(error)));
        await page.goto(server.url, { waitUntil: 'load' });
        expect(page.url()).toBe(`${server.url}host/ts-browser/index.html`);

        const plus = page.getByRole('button', { name: '+' });
        await plus.click();
        await plus.click();
        await waitForText(page, 'count: 2 (2 handled)');

        // An edit to the view reloads the page with the new text, and the count starts again.
        await page.evaluate(() => {
            (window as unknown as { marker: string }).marker = 'before the edit';
        });
        let reloaded = loaded(page);
        project.edit(teaUiMain, '"count: ', '"total: ');
        await reloaded;
        expect(
            await page.evaluate(() => (window as unknown as { marker?: string }).marker),
        ).toBeUndefined();
        await waitForText(page, 'total: 0 (0 handled)');

        // A type error shows the diagnostics in an overlay; the page keeps running.
        project.edit(teaUiMain, 'model.count}', 'model.count + "x"}');
        await page.waitForFunction(
            () => document.querySelector('[data-laminar-dev]') !== null,
            undefined,
            {
                timeout: 30_000,
            },
        );
        const diagnostics = await overlayText(page);
        expect(diagnostics).toContain('main.lm');
        expect(diagnostics).toContain('Dismiss');
        await plus.click();
        await waitForText(page, 'total: 1 (1 handled)');

        // Escape dismisses the overlay without reloading the page.
        await page.keyboard.press('Escape');
        expect(await overlayText(page)).toBeNull();

        // Fixing the edit reloads the page, which is then the new build with no overlay.
        reloaded = loaded(page);
        project.edit(teaUiMain, 'model.count + "x"}', 'model.count}');
        await reloaded;
        await waitForText(page, 'total: 0 (0 handled)');
        expect(await overlayText(page)).toBeNull();
        expect(pageErrors).toEqual([]);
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
        await page.close();
    });
});
