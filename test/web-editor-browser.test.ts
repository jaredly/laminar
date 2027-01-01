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
    "img-src 'self' data:",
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
    // The language client sends the change after 500 ms and the check follows. A hover or a click
    // sent before that answers nothing, so wait for the page to have caught up with the text.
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

    // Hover and definition are checked in a document without errors. With an unbound name in the
    // document they answered nothing in the production build (see the plan, Phase 7).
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
        // The CodeLens rows above a line are drawn after the check, so they move the line. Measure
        // the word again before each click. A definition sent while the page is still checking the
        // text answers nothing, and nothing says so, so click again, a bounded number of times.
        for (let attempt = 0; attempt < 5 && !(await viewer.isVisible()); attempt++) {
            const at = await wordCenter(page, 'Console.print(greet', 'Console');
            await page.keyboard.down('Control');
            await page.mouse.click(at.x, at.y);
            await page.keyboard.up('Control');
            await page.waitForTimeout(2000);
        }
        await viewer.waitFor({ state: 'visible', timeout: 5_000 }).catch(async (error: Error) => {
            const state = await page.evaluate(() => ({
                focused: document.activeElement?.className,
                tooltips: [...document.querySelectorAll('.cm-tooltip')].map(
                    (one) => one.textContent,
                ),
                line: document.querySelector('.cm-line')?.textContent,
            }));
            throw new Error(`${error.message}\n${JSON.stringify(state)}\n${problems.join('\n')}`);
        });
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

    test('switching to another example replaces the document and its diagnostics', async () => {
        const picker = page.locator('label.select-label', { hasText: 'Example' }).locator('select');
        const next = await picker.evaluate((select: HTMLSelectElement) => {
            const group = [...select.querySelectorAll('optgroup')].find(
                (one) => one.label === 'Examples',
            );
            const option = group
                ? [...group.querySelectorAll('option')].find((one) => one.textContent !== 'hello')
                : undefined;
            return option ? { value: option.value, name: option.textContent } : null;
        });
        expect(next).not.toBeNull();
        await picker.selectOption(next!.value);
        await untilText(page.locator('.source-panel h2'), next!.name!, { timeout: 15_000 });
        await untilText(page.locator('.cm-content').first(), 'run-marker', {
            absent: true,
            timeout: 15_000,
        });
    }, 120_000);

    test('the production check records what its cold start cost', async () => {
        // Numbers only, for the plan: they are printed, not asserted against a budget.
        console.log(
            `[web-editor-browser] editor mounted ${timings.editorMounted} ms, first CodeLens row ${timings.firstCodeLens} ms`,
        );
        expect(timings.editorMounted).toBeGreaterThan(0);
        expect(readFileSync(join(dist, 'index.html'), 'utf8')).toContain('<script');
    });
});
