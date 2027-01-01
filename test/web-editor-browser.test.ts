// Phase 7 of docs/plans/playground-lsp-editor.md, in a real browser: the production playground
// (`bun run web:build`, or `vite build web` when the precompile is over its budget) is served
// statically under a restrictive Content Security Policy, and the editor's language features are
// driven the way a person would drive them: a diagnostic and its hover, completion, a Ctrl-click
// into a bundled platform file, a CodeLens row, Run, and an example switch.
//
// Uses the Chromium that `test/browser/chromium.ts` finds. Without a build or a Chromium the suite is
// a visible skip; `LAMINAR_REQUIRE_BROWSER=1` and `LAMINAR_REQUIRE_BUILD=1` make either one a failure.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { findChromium } from './browser/chromium.ts';

const dist = fileURLToPath(new URL('../dist/web/', import.meta.url));
const requiredBrowser = process.env.LAMINAR_REQUIRE_BROWSER === '1';
const requiredBuild = process.env.LAMINAR_REQUIRE_BUILD === '1';
const built = existsSync(join(dist, 'index.html')) && existsSync(join(dist, 'assets'));
const lookup = findChromium();
const runnable = built && lookup.status === 'found';
if (!built)
    console.warn(
        `[web-editor-browser] no built playground in ${dist}: run \`bun run web:build\`. The browser cases did not run.`,
    );
if (lookup.status === 'UNAVAILABLE')
    console.warn(`[web-editor-browser] UNAVAILABLE chromium: ${lookup.reason}.`);
const suite = runnable || requiredBrowser || requiredBuild ? describe : describe.skip;

if ((requiredBrowser || requiredBuild) && !runnable)
    test('LAMINAR_REQUIRE_BROWSER / LAMINAR_REQUIRE_BUILD need a build and a Chromium', () => {
        throw Error(
            `required, but ${built ? '' : 'dist/web is not built; '}${lookup.status === 'UNAVAILABLE' ? lookup.reason : ''}`,
        );
    });

/**
 * Same-origin scripts and workers only; inline styles, which CodeMirror sets, are allowed. The one
 * exception is 'unsafe-eval': Run on the reference interpreter evaluates the generated JavaScript
 * as a string, and the browser refuses it without this (the error names that directive).
 */
const policy = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-eval'",
    "worker-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    // CodeMirror draws the squiggle of a diagnostic as a data: SVG background image.
    "img-src 'self' data: blob:",
    "connect-src 'self'",
].join('; ');

/** A static server for `dist/web` that sends the policy with every response. */
function serve(): ReturnType<typeof Bun.serve> {
    return Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch(request) {
            const { pathname } = new URL(request.url);
            const relative =
                pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
            const file = join(dist, relative);
            const inside = !relative.split('/').includes('..');
            const isFile = inside && existsSync(file) && statSync(file).isFile();
            const headers = { 'content-security-policy': policy };
            return isFile
                ? new Response(Bun.file(file), { headers })
                : new Response('not found', { status: 404, headers });
        },
    });
}

/** Replaces the whole document the way a person would: select all, then type the text. */
async function setDocument(page: Page, text: string): Promise<void> {
    await page.locator('.cm-content').first().click();
    await page.keyboard.press('Control+a');
    await page.keyboard.insertText(text);
    // The language client sends the change after 500 ms and the check follows. The CodeLens rows
    // drawn after the check move the lines, so wait before a caller measures where a word is.
    await page.waitForTimeout(2500);
}

/** Polls the element's text until it contains (or, with `absent`, stops containing) `text`. */
async function untilText(
    locator: Locator,
    text: string,
    { absent = false, timeout = 30_000 } = {},
): Promise<string> {
    const deadline = Date.now() + timeout;
    let seen = '';
    for (;;) {
        seen = await locator
            .innerText()
            .catch((error: Error) => `(${error.message.split('\n')[0]})`);
        if (seen.includes(text) !== absent) return seen;
        if (Date.now() > deadline)
            throw new Error(
                `${absent ? 'still' : 'never'} shows "${text}" within ${timeout} ms: ${seen.slice(0, 300)}`,
            );
        await new Promise((done) => setTimeout(done, 200));
    }
}

/** The center of the first occurrence of `word` in the line containing `line`. */
async function wordCenter(
    page: Page,
    line: string,
    word: string,
): Promise<{ x: number; y: number }> {
    const found = await page.evaluate(
        ({ line, word }) => {
            const rows = [...document.querySelectorAll('.cm-line')];
            const row = rows.find((one) => one.textContent?.includes(line));
            if (!row) return null;
            const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                const at = node.textContent?.indexOf(word) ?? -1;
                if (at < 0) continue;
                const range = document.createRange();
                range.setStart(node, at);
                range.setEnd(node, at + word.length);
                const box = range.getBoundingClientRect();
                return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
            }
            return null;
        },
        { line, word },
    );
    if (!found) throw new Error(`no "${word}" in the line "${line}"`);
    return found;
}

const clean = [
    'fn greet(name) {',
    '    "Hello, ${name}!"',
    '}',
    '',
    'Console.print(greet("world"))',
    '',
].join('\n');
const program = `${clean}Console.print(missingName)\n`;

suite('the production playground runs its editor language features under a restrictive CSP', () => {
    let server: ReturnType<typeof Bun.serve> | undefined;
    let browser: Browser | undefined;
    let page: Page;
    let origin: string;
    const problems: string[] = [];
    const timings: Record<string, number> = {};

    beforeAll(async () => {
        if (!runnable) return;
        server = serve();
        origin = `http://127.0.0.1:${server.port}`;
        browser = await chromium.launch({
            executablePath: (lookup as { executable: string }).executable,
            headless: true,
        });
        page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
        page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
        page.on('console', (message) => {
            const text = message.text();
            // The favicon is not requested by the page's own code, and a missing one is not a failure.
            if (message.type() === 'error' && !/Failed to load resource.*404/.test(text))
                problems.push(`console ${message.type()}: ${text}`);
            if (/Content Security Policy|Refused to/.test(text)) problems.push(text);
        });
    }, 120_000);

    afterAll(async () => {
        await browser?.close();
        server?.stop(true);
        // A CSP refusal or an uncaught error in any step is reported once, here.
        if (problems.length)
            console.warn(`[web-editor-browser] page problems:\n${problems.join('\n')}`);
    });

    test('the page boots: the editor mounts and the default example gets a CodeLens row', async () => {
        const started = Date.now();
        await page.goto(`${origin}/`, { waitUntil: 'load' });
        await page.waitForSelector('.cm-content', { timeout: 30_000 });
        timings.editorMounted = Date.now() - started;
        // The default example is `greet`, which has no written signature, so a row appears once the
        // language server has checked it.
        await page.locator('.cm-code-lens').first().waitFor({ timeout: 60_000 });
        timings.firstCodeLens = Date.now() - started;
        const row = await page.locator('.cm-code-lens').first().innerText();
        expect(row).toContain('::');
        expect(
            problems.filter((one) => /Content Security Policy|Refused to|pageerror/.test(one)),
        ).toEqual([]);
    }, 120_000);

    test('a diagnostic appears for an unbound name', async () => {
        await setDocument(page, program);
        await page.locator('.cm-lintRange-error').first().waitFor({ timeout: 30_000 });
    }, 120_000);

    // Hover is checked in a document without errors: an unbound name in a top-level statement
    // leaves the top-level statements, this call among them, without types or definitions.
    test('hover over a local function shows its inferred type', async () => {
        await setDocument(page, clean);
        const at = await wordCenter(page, 'Console.print(greet', 'greet');
        await page.mouse.move(at.x, at.y, { steps: 4 });
        const tooltip = page.locator('.cm-tooltip').filter({ hasText: 'greet ::' });
        await tooltip.first().waitFor({ timeout: 15_000 });
        expect(await tooltip.first().innerText()).toContain('String');
    }, 120_000);

    test('Ctrl-click on a bundled platform name opens its file read only, with a way back', async () => {
        await setDocument(page, clean);
        await page.locator('.cm-code-lens').first().waitFor({ timeout: 30_000 });
        const viewer = page.locator('.source-viewer');
        // Click right after an edit, before the client has sent it: the click must send it first
        // and wait for the check. The edit is below the clicked line, so that line does not move.
        await page.keyboard.press('Control+End');
        await page.keyboard.insertText('// edited\n');
        // `Console` is a namespace, with no definition to go to; its member has one.
        const at = await wordCenter(page, 'Console.print(greet', 'print');
        await page.keyboard.down('Control');
        await page.mouse.click(at.x, at.y);
        await page.keyboard.up('Control');
        await viewer.waitFor({ state: 'visible', timeout: 30_000 });
        expect(await viewer.innerText()).toContain('read only');
        await page.getByRole('button', { name: 'Back', exact: true }).click();
        await viewer.waitFor({ state: 'hidden', timeout: 15_000 });
    }, 120_000);

    test('completion offers the Console members after a prefix', async () => {
        await page.keyboard.press('Control+End');
        await page.keyboard.insertText('Console.pr');
        await page.keyboard.press('Control+Space');
        const list = page.locator('.cm-tooltip-autocomplete');
        await list.first().waitFor({ timeout: 15_000 });
        expect(await list.first().innerText()).toContain('print');
        await page.keyboard.press('Escape');
    }, 120_000);

    test('Run executes the document and its output reaches the program console', async () => {
        await setDocument(page, 'Console.print("run-marker")\n');
        await page.getByRole('button', { name: 'Run', exact: true }).first().click();
        await untilText(page.locator('[aria-label="Program console"]'), 'run-marker', {
            timeout: 60_000,
        }).catch(async (error: Error) => {
            const status = await page
                .locator('.workspace-panel')
                .innerText()
                .catch(() => '');
            throw new Error(`${error.message}\nworkspace: ${status.slice(0, 400)}`);
        });
    }, 120_000);

    test('the example browser keeps a draft and its run until discard is confirmed', async () => {
        await page.goto(`${origin}/?example=hello`);
        await setDocument(page, 'Console.print("draft-marker")\n');
        await page.getByRole('button', { name: 'Run', exact: true }).first().click();
        const console = page.getByLabel('Program console');
        await untilText(console, 'draft-marker', { timeout: 60_000 });

        const browse = page.getByRole('button', { name: 'Browse examples' });
        const dialog = page.getByRole('dialog', { name: 'Browse examples' });
        const example = dialog.getByRole('button', { name: 'Asteroids', exact: true });
        await browse.click();
        await example.click();
        const cancel = dialog.getByRole('button', { name: 'Keep editing' });
        expect(await cancel.evaluate((element) => element === document.activeElement)).toBe(true);
        await cancel.click();
        expect(await example.evaluate((element) => element === document.activeElement)).toBe(true);
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        expect(await browse.evaluate((element) => element === document.activeElement)).toBe(true);
        expect(new URL(page.url()).searchParams.get('example')).toBe('hello');
        await untilText(page.locator('.cm-content').first(), 'draft-marker');
        await untilText(console, 'draft-marker');

        await browse.click();
        await example.click();
        await dialog.getByRole('button', { name: 'Discard and open' }).click();
        await page.waitForURL(
            (url) =>
                url.searchParams.get('example') === 'examples/platforms/game-2d/apps/asteroids.lm',
        );
        await untilText(page.locator('.cm-content').first(), 'draft-marker', {
            absent: true,
            timeout: 15_000,
        });
    }, 120_000);

    test('the example browser opens a lesson and a benchmark with keyboard navigation', async () => {
        await page.goto(`${origin}/?example=new`);
        const browse = page.getByRole('button', { name: 'Browse examples' });
        const dialog = page.getByRole('dialog', { name: 'Browse examples' });
        const close = dialog.getByRole('button', { name: 'Close', exact: true });
        const hello = dialog.locator('[data-example-id="hello"]');

        await browse.focus();
        await page.keyboard.press('Enter');
        expect(await close.evaluate((element) => element === document.activeElement)).toBe(true);
        await page.keyboard.press('Tab');
        expect(await hello.evaluate((element) => element === document.activeElement)).toBe(true);
        expect(await hello.locator('img').count()).toBe(0);
        await page.keyboard.press('Enter');
        await dialog.waitFor({ state: 'hidden' });
        await page.waitForURL((url) => url.searchParams.get('example') === 'hello');
        await page.waitForFunction(() => document.activeElement?.matches('.cm-content'));

        await page.setViewportSize({ width: 390, height: 740 });
        try {
            await browse.click();
            const groups = dialog.locator('.example-browser-groups');
            expect(
                await groups.evaluate((element) => getComputedStyle(element).gridTemplateColumns),
            ).toMatch(/^\d+(?:\.\d+)?px$/);
            const benchmark = dialog
                .getByRole('region', { name: 'Benchmarks' })
                .locator('[data-example-id="benchmarks/mergesort.lm"]');
            await benchmark.focus();
            await page.keyboard.press('Enter');
            await page.waitForURL(
                (url) => url.searchParams.get('example') === 'benchmarks/mergesort.lm',
            );
            await dialog.waitFor({ state: 'hidden' });
            await page.waitForFunction(() => document.activeElement?.matches('.cm-content'));

            await browse.click();
            await close.click();
            await dialog.waitFor({ state: 'hidden' });
            expect(await browse.evaluate((element) => element === document.activeElement)).toBe(
                true,
            );
        } finally {
            await page.setViewportSize({ width: 1400, height: 900 });
        }
    }, 120_000);

    test('Asteroids runs peer and platform edits from the selected platform file and restores them', async () => {
        const base = 'examples/platforms/game-2d/apps/asteroids.lm';
        const prefix = '../examples/platforms/game-2d/';
        const ship = readFileSync(
            new URL(prefix + 'apps/asteroids/Ship.lm', import.meta.url),
            'utf8',
        );
        const draw = readFileSync(new URL(prefix + 'platform/Draw.lm', import.meta.url), 'utf8');
        const changedShip = ship
            .replace('safe: 2.0', 'safe: 0.0')
            .replace(
                'fn draw(~ship: ~Ship) {',
                'fn draw(~ship: ~Ship) {\n        Draw.clear(Draw.red())',
            );
        const changedDraw = draw.replace('rgb(255, 0, 0)', 'rgb(19, 39, 59)');
        const projectFiles = page.getByRole('navigation', { name: 'Files in this project' });
        const shipButton = projectFiles.getByRole('button', { name: /^asteroids\/Ship\.lm/ });
        const drawButton = projectFiles.getByRole('button', { name: /^Draw\.lm/ });
        const editor = page.getByRole('textbox', { name: 'Laminar source code' });
        const replace = async (text: string) => {
            await editor.focus();
            await page.keyboard.press('ControlOrMeta+a');
            await page.keyboard.insertText(text);
        };
        const stop = page.getByRole('button', { name: 'Stop', exact: true });
        const runAndWait = async (color: number[]) => {
            await editor.focus();
            await page.keyboard.press('ControlOrMeta+Enter');
            await page
                .waitForFunction(
                    (color) => {
                        const canvas = document.querySelector<HTMLCanvasElement>(
                            'canvas[aria-label="Asteroids game screen"]',
                        );
                        const pixel = canvas?.getContext('2d')?.getImageData(4, 4, 1, 1).data;
                        return pixel && color.every((channel, i) => channel === pixel[i]);
                    },
                    color,
                    { timeout: 60_000 },
                )
                .catch(async (error: Error) => {
                    const status = await page.locator('.workspace-panel').innerText();
                    const actual = await page
                        .locator('canvas[aria-label="Asteroids game screen"]')
                        .evaluate(
                            (canvas: HTMLCanvasElement) => [
                                ...(canvas.getContext('2d')?.getImageData(4, 4, 1, 1).data ?? []),
                            ],
                            undefined,
                            { timeout: 2_000 },
                        )
                        .catch(() => []);
                    throw new Error(`Expected pixel ${color}, read ${actual}. ${error.message}
${status.slice(0, 900)}`);
                });
            await stop.click();
        };

        await page.goto(origin + '/?example=' + encodeURIComponent(base));
        await shipButton.click();
        await replace(changedShip);
        await drawButton.click();
        await replace(changedDraw);
        await shipButton.click();
        await page.keyboard.press('ControlOrMeta+z');
        await shipButton.getByRole('img', { name: 'Edited' }).waitFor({ state: 'detached' });
        await replace(changedShip);
        await drawButton.click();
        await runAndWait([19, 39, 59]);

        await page.reload();
        expect(await drawButton.getAttribute('aria-current')).toBe('true');
        expect(await shipButton.getByRole('img', { name: 'Edited' }).count()).toBe(1);
        expect(await drawButton.getByRole('img', { name: 'Edited' }).count()).toBe(1);
        await runAndWait([19, 39, 59]);
        await page.getByRole('button', { name: 'Revert file', exact: true }).click();
        await runAndWait([255, 0, 0]);
        await page.getByRole('button', { name: 'Revert project', exact: true }).click();
        await runAndWait([8, 8, 18]);
    }, 240_000);

    test('opens Todo project files on a narrow screen and renders the Mandelbrot bitmap', async () => {
        await page.goto(origin + '/?example=examples/pure/1-plain-fns.lm');
        await page.getByRole('heading', { name: 'Plain functions', exact: true }).waitFor();
        expect(
            await page
                .getByRole('button', { name: 'Pure', exact: true })
                .getAttribute('aria-pressed'),
        ).toBe('true');

        await page.setViewportSize({ width: 390, height: 740 });
        try {
            await page.goto(origin + '/?example=new');
            const projectFiles = page.getByRole('navigation', { name: 'Files in this project' });
            const fileList = projectFiles.getByText('Files in this project', { exact: true });
            const browse = page.getByRole('button', { name: 'Browse examples' });
            await browse.click();
            const dialog = page.getByRole('dialog', { name: 'Browse examples' });
            const todo = dialog.getByRole('button', { name: 'Todo', exact: true });
            await untilText(todo, 'Compile only in the playground');
            await todo.click();
            await fileList.click();
            await projectFiles.getByRole('button', { name: 'Item.lm', exact: true }).click();
            await page.waitForFunction(() => {
                const run = document.querySelector<HTMLButtonElement>('.screen-bar button.primary');
                return run?.disabled === true;
            });
        } finally {
            await page.setViewportSize({ width: 1400, height: 900 });
        }
        await page.goto(
            origin + '/?example=' + encodeURIComponent('examples/programs/mandelbrot.lm'),
        );
        const mandelbrot = readFileSync(
            new URL('../examples/programs/mandelbrot.lm', import.meta.url),
            'utf8',
        )
            .replace('fn width() { 2050 }', 'fn width() { 320 }')
            .replace('fn height() { 2020 }', 'fn height() { 240 }');
        await setDocument(page, mandelbrot);
        await page.getByRole('button', { name: 'Run', exact: true }).click();
        const bitmap = page.getByRole('region', { name: 'Files', exact: true }).getByRole('img', {
            name: 'Contents of mandelbrot.bmp',
        });
        await bitmap.waitFor({ timeout: 60_000 });
        await page.waitForFunction(
            () =>
                document.querySelector<HTMLImageElement>('.file-preview img')?.naturalWidth === 320,
        );
    }, 180_000);

    test('the production check records what its cold start cost', async () => {
        // Numbers only, for the plan: they are printed, not asserted against a budget.
        console.log(
            `[web-editor-browser] editor mounted ${timings.editorMounted} ms, first CodeLens row ${timings.firstCodeLens} ms`,
        );
        expect(timings.editorMounted).toBeGreaterThan(0);
        expect(readFileSync(join(dist, 'index.html'), 'utf8')).toContain('<script');
    });
});
