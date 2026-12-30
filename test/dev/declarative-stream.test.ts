import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startDevServer, type DevServer } from '@/cli/dev/server.ts';
import { DevSession } from '@/src/dev/session.ts';
import { findChromium } from '../browser/chromium.ts';
import { declarativeUiIn, sharedSession, temporaryDirectory } from './helpers.ts';

const lookup = findChromium();
if (lookup.status === 'UNAVAILABLE') {
    console.warn(`[declarative-stream] UNAVAILABLE Chromium: ${lookup.reason}`);
    if (process.env.LAMINAR_REQUIRE_BROWSER === '1')
        test('LAMINAR_REQUIRE_BROWSER needs Chromium', () => {
            throw new Error(lookup.reason);
        });
}

setDefaultTimeout(120_000);

type Request = {
    response: ServerResponse;
    closed: Promise<boolean>;
};

/** Each response stays open until the test closes it or the app cancels the request. */
async function streamServer() {
    const queued: Request[] = [];
    let waiting: ((request: Request) => void) | undefined;
    const server = createServer((_, response) => {
        response.writeHead(200, {
            'Access-Control-Allow-Origin': '*',
            'Content-Type': 'text/plain; charset=utf-8',
        });
        response.flushHeaders();
        const closed = new Promise<boolean>((resolve) =>
            response.once('close', () => resolve(response.writableFinished)),
        );
        const request = { response, closed };
        if (waiting) {
            const deliver = waiting;
            waiting = undefined;
            deliver(request);
        } else queued.push(request);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/stream`,
        next(): Promise<Request> {
            const request = queued.shift();
            return request
                ? Promise.resolve(request)
                : new Promise((resolve) => (waiting = resolve));
        },
        close() {
            server.closeAllConnections();
            server.close();
        },
    };
}

const suite = lookup.status === 'found' ? describe : describe.skip;
suite('declarative stream in Chromium', () => {
    let browser: Browser;
    let server: DevServer | undefined;
    let streams: Awaited<ReturnType<typeof streamServer>>;
    let temporary: string;
    const logs: string[] = [];

    beforeAll(async () => {
        browser = await chromium.launch({
            executablePath: (lookup as { executable: string }).executable,
            headless: true,
        });
        streams = await streamServer();
        temporary = temporaryDirectory();
        const project = declarativeUiIn(temporary, 'stream');
        const main = 'apps/stream/main.lm';
        project.edit(main, 'http://127.0.0.1:18082/stream', streams.url);
        server = startDevServer({
            session: new DevSession({ file: project.path(main), session: sharedSession() }),
            port: 0,
            log: (line) => logs.push(line),
        });
    });

    afterAll(async () => {
        await browser?.close();
        await server?.close();
        streams?.close();
        if (temporary) rmSync(temporary, { recursive: true, force: true });
    });

    const text = (page: Page, value: string) =>
        page.getByText(value, { exact: true }).waitFor({ state: 'visible', timeout: 15_000 });
    const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
    const click = (page: Page, name: string) => button(page, name).dispatchEvent('click');

    async function open(run: (page: Page) => Promise<void>, controlClock = false): Promise<void> {
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(String(error)));
        try {
            if (controlClock) await page.clock.install({ time: new Date('2026-01-01') });
            await page.goto(server!.url);
            await text(page, 'Timer: 0');
            if (controlClock) await page.clock.pauseAt(new Date('2026-01-02'));
            await run(page);
            expect(errors).toEqual([]);
        } catch (error) {
            throw new Error([...logs, ...errors].join('\n') || 'Declarative stream failed', {
                cause: error,
            });
        } finally {
            await page.close();
        }
    }

    async function start(page: Page): Promise<Request> {
        await click(page, 'Open stream');
        return streams.next();
    }

    test('paints 0 → 1 → 0 and handles overlapping clicks while a timer is parked', async () => {
        await open(async (page) => {
            await click(page, '+ for 100 ms');
            await text(page, 'Timer: 1');
            await click(page, 'Mark');
            await text(page, 'Marks: 1');
            await page.clock.runFor(100);
            await text(page, 'Timer: 0');

            await click(page, '+ for 100 ms');
            await text(page, 'Timer: 1');
            await page.clock.runFor(50);
            await click(page, '+ for 100 ms');
            await text(page, 'Timer: 2');
            await page.clock.runFor(50);
            await text(page, 'Timer: 1');
            await page.clock.runFor(50);
            await text(page, 'Timer: 0');
        }, true);
    });

    test('paints ordered chunks across a keyed reorder and handles another control before EOF', async () => {
        await open(async (page) => {
            const { response, closed } = await start(page);
            response.write(Buffer.from([0x61, 0xe2]));
            await text(page, 'Text: a');
            await text(page, 'Status: receiving');
            expect(response.writableEnded).toBe(false);
            await click(page, 'Mark');
            await text(page, 'Marks: 1');
            await click(page, 'Reorder panels');
            await page.locator('main section:first-of-type[aria-label="Notes"]').waitFor();

            response.write(Buffer.from([0x82, 0xac, 0x62]));
            await text(page, 'Text: a€b');
            response.end('!');
            expect(await closed).toBe(true);
            await text(page, 'Text: a€b!');
            await text(page, 'Status: complete');
        });
    });

    test('retains partial text when the response fails', async () => {
        await open(async (page) => {
            const { response } = await start(page);
            response.write('partial');
            await text(page, 'Text: partial');
            response.destroy();
            await text(page, 'Status: failed');
            await text(page, 'Text: partial');
        });
    });

    test('aborts a replaced stream and explicitly cancels its replacement', async () => {
        await open(async (page) => {
            const old = await start(page);
            old.response.write('old');
            await text(page, 'Text: old');

            const replacement = await start(page);
            expect(await old.closed).toBe(false);
            replacement.response.write('new');
            await text(page, 'Text: new');

            await click(page, 'Cancel stream');
            expect(await replacement.closed).toBe(false);
            await text(page, 'Status: cancelled');
            await text(page, 'Text: new');
        });
    });

    test('cancels a removed owner and starts a fresh panel', async () => {
        await open(async (page) => {
            const { response, closed } = await start(page);
            response.write('removed text');
            await text(page, 'Text: removed text');
            await click(page, 'Remove panel');
            expect(await closed).toBe(false);
            await click(page, 'Show panel');
            await text(page, 'Status: idle');
            expect(await page.getByText('Text: removed text', { exact: true }).count()).toBe(0);
        });
    });

    test('unmount closes a parked stream before the entry settles', async () => {
        await open(async (page) => {
            const mounted = await page.evaluateHandle(async () => {
                const root = document.createElement('div');
                root.id = 'manual-mount';
                document.body.append(root);
                const { mount } = await import('/host/ts-browser/index.js' as string);
                return mount(root) as { unmount(): Promise<void> };
            });
            const manual = page.locator('#manual-mount');
            await manual.getByRole('button', { name: 'Open stream', exact: true }).click();
            const { response, closed } = await streams.next();
            response.write('parked');
            await manual.getByText('Text: parked', { exact: true }).waitFor();
            await mounted.evaluate((value) => value.unmount());
            expect(await closed).toBe(false);
            expect(await manual.locator('button').count()).toBe(0);
        });
    });
});
