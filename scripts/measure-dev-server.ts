// Save-to-swap timing of `laminar dev` (docs/plans/browser-dev-server.md, phase 9). For each of the
// counter, form and todo applications of tea-ui, this copies the application and its platform to a
// temporary directory, starts the dev server on it, opens the page in headless Chromium and writes
// seven edits to the application's `view`. Each edit adds a marker to the first text of the view.
//
// The time measured is from the write to the moment the marker is painted: the page records it in a
// requestAnimationFrame after a DOM mutation, on the same clock (Date.now) as the write. The first
// edit of each application is dropped. The build's own time is the `in N ms` the server logs. An
// edit that reloads the page is an error here, since a reload is not a swap.
//
// Run with `bun run bench:dev-server` with nothing else running. It needs a Chromium:
// PLAYWRIGHT_CHROMIUM_EXECUTABLE, or `bunx playwright-core install chromium`.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { findChromium } from '../test/browser/chromium.ts';
import { DevSession } from '../src/dev/session.ts';
import { startDevServer } from '../src/dev/server.ts';

const apps = ['counter', 'form', 'todo'] as const;
const EDITS = 7;
const TARGET_MS = 600;
const EDIT_TIMEOUT_MS = 30_000;
const examples = join(import.meta.dir, '../examples/platforms/tea-ui');
/** The first text of every application's view, where the marker goes. */
const VIEW_START = 'fn view(model) {\n    Node.Column([\n        Node.Text("';
const BUILT = /^generation (\d+) in (\d+) ms, (swapping|reloading)/;

type Sample = { readonly app: string; readonly ms: number; readonly build: number };

function median(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const round = (ms: number) => Math.round(ms);

/** Copies an application and the platform it names into `directory`, as the tests do. */
function copyApplication(app: string, directory: string): string {
    for (const part of [`apps/${app}`, 'platform'])
        cpSync(join(examples, part), join(directory, part), {
            recursive: true,
            filter: (path) => !path.includes('laminar_generated'),
        });
    return join(directory, 'apps', app, 'main.lm');
}

/**
 * Records, in the page, when each edit's marker is first painted. Installed once per page, before
 * the first edit, so no edit can be missed.
 */
async function recordPaints(page: Page): Promise<void> {
    await page.evaluate(() => {
        const painted = new Map<string, number>();
        (window as unknown as { painted: Map<string, number> }).painted = painted;
        const check = () => {
            const text = document.body.textContent ?? '';
            for (const [marker] of text.matchAll(/\[edit \d+\]/g))
                if (!painted.has(marker))
                    requestAnimationFrame(() => {
                        if (!painted.has(marker)) painted.set(marker, Date.now());
                    });
        };
        new MutationObserver(check).observe(document.body, {
            subtree: true,
            childList: true,
            characterData: true,
        });
    });
}

async function measure(browser: Browser, app: string): Promise<Sample[]> {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-measure-'));
    const samples: Sample[] = [];
    const waiting = new Map<number, (built: { ms: number; outcome: string }) => void>();
    const log = (line: string) => {
        const match = BUILT.exec(line);
        if (!match) return console.log(`  ${line}`);
        waiting.get(Number(match[1]))?.({ ms: Number(match[2]), outcome: match[3]! });
    };
    try {
        const file = copyApplication(app, directory);
        const original = readFileSync(file, 'utf8');
        if (!original.includes(VIEW_START)) throw new Error(`${app} has no view to edit`);
        const session = new DevSession({ file });
        const server = startDevServer({ session, port: 0, log });
        try {
            if (session.last === undefined) throw new Error(`${app}: the first build failed`);
            const page = await browser.newPage();
            try {
                // The page's client connects after the HTML; its first message is the server's hello.
                const connected = new Promise<void>((resolve) =>
                    page.once('websocket', (socket) =>
                        socket.once('framereceived', () => resolve()),
                    ),
                );
                await page.goto(server.url);
                await connected;
                await page.waitForSelector('#app > *');
                await recordPaints(page);

                for (let edit = 1; edit <= EDITS; edit++) {
                    const marker = `[edit ${edit}]`;
                    const built = new Promise<{ ms: number; outcome: string }>((resolve) =>
                        waiting.set(session.last!.generation + 1, resolve),
                    );
                    const started = Date.now();
                    writeFileSync(
                        file,
                        original.replace(VIEW_START, (start) => `${start}${marker} `),
                    );
                    await page.waitForFunction(
                        (name) =>
                            (window as unknown as { painted: Map<string, number> }).painted.has(
                                name,
                            ),
                        marker,
                        { polling: 'raf', timeout: EDIT_TIMEOUT_MS },
                    );
                    const painted = await page.evaluate(
                        (name) =>
                            (window as unknown as { painted: Map<string, number> }).painted.get(
                                name,
                            )!,
                        marker,
                    );
                    const { ms: build, outcome } = await built;
                    if (outcome !== 'swapping')
                        throw new Error(`${app} edit ${edit} reloaded the page; not a swap`);
                    if (edit > 1) samples.push({ app, ms: painted - started, build });
                }
            } finally {
                await page.close();
            }
        } finally {
            await server.close();
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
    return samples;
}

const found = findChromium();
if (found.status !== 'found') {
    console.error(`No Chromium: ${found.reason}`);
    process.exit(1);
}

console.log(`Bun ${Bun.version}, ${cpus().length} CPUs, Chromium from ${found.source}`);
console.log(`${EDITS} edits per application, the first dropped; target under ${TARGET_MS} ms`);
const browser = await chromium.launch({ executablePath: found.executable, headless: true });
const all: Sample[] = [];
try {
    for (const app of apps) {
        const samples = await measure(browser, app);
        all.push(...samples);
        const times = samples.map((s) => round(s.ms));
        const builds = samples.map((s) => round(s.build));
        console.log(
            `${app}: save to swap ms ${times.join(', ')} | median ${round(median(times))}, max ${Math.max(...times)} | build ms median ${round(median(builds))}, max ${Math.max(...builds)}`,
        );
    }
} finally {
    await browser.close();
}

const times = all.map((s) => round(s.ms));
const builds = all.map((s) => round(s.build));
console.log(
    `all: ${times.length} swaps, save to swap median ${round(median(times))} ms, max ${Math.max(...times)} ms; build median ${round(median(builds))} ms, max ${Math.max(...builds)} ms`,
);
console.log(
    Math.max(...times) < TARGET_MS
        ? `target met: every swap under ${TARGET_MS} ms`
        : `target missed: ${times.filter((t) => t >= TARGET_MS).length} of ${times.length} swaps at or over ${TARGET_MS} ms`,
);
