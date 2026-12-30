import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildArtifact, prepareProject } from '@/src/platform-project.ts';
import { findChromium } from '../browser/chromium.ts';

const fixture = join(import.meta.dir, '../../examples/platforms/declarative-ui/probes/main.lm');
const output = mkdtempSync(join(tmpdir(), 'laminar-ui-probes-'));
afterAll(() => rmSync(output, { recursive: true, force: true }));

const bundle = (optimize: boolean) => {
    const destination = join(output, optimize ? 'optimized' : 'ordinary');
    const project = prepareProject({
        file: fixture,
        text: readFileSync(fixture, 'utf8'),
        sourceId: fixture,
        target: 'ts-browser',
        typeErrors: 'strict',
    });
    const built = buildArtifact(project, { destination, optimize, cache: { mode: 'disabled' } });
    expect(built.description.kind).toBe('browser-module');
    return join(destination, 'dist', 'host', 'ts-browser');
};

type Probe = {
    frames: number[];
    renderedAt: number[];
    trace: (readonly [string, number])[];
    run(): Promise<null>;
    click(row: number, ms: number, hold?: boolean): void;
    remove(row: number): void;
    unmount(): void;
    pendingRead(): boolean;
    aborts(): number;
};

// The same driver runs in Bun against the browser artifact and inside Chromium.
async function exercise({ url, direct }: { url: string; direct: boolean }) {
    const { createProbe } = (await import(url)) as { createProbe(direct: boolean): Probe };
    const probe = createProbe(direct);
    const run = probe.run();
    // Surface failures from the entry on the next barrier instead of waiting for its timeout.
    const failed = run.then(() => {
        throw Error('entry settled before unmount');
    });
    void failed.catch(() => {});
    const until = async (done: () => boolean) => {
        for (let i = 0; i < 400; i++) {
            if (done()) return;
            await Promise.race([new Promise((next) => setTimeout(next, 5)), failed]);
        }
        throw Error(JSON.stringify({ frames: probe.frames, trace: probe.trace }));
    };
    const has = (kind: string, id: number) =>
        probe.trace.some(([name, job]) => name === kind && job === id);

    await until(() => probe.pendingRead());
    const reentry = await Promise.resolve()
        .then(() => probe.run())
        .then(
            () => '',
            (error: unknown) => String(error),
        );

    // Run the real clock. Retirement means the completed worker and supervisor were joined.
    probe.click(0, 100);
    await until(() => has('retired', 0));
    const completed = [...probe.frames];

    // Both sleeps stay parked until cancelled. The third job deliberately waits for its ack.
    probe.click(1, 60_000);
    await until(() => has('sleep', 1));
    probe.click(2, 60_000);
    await until(() => has('sleep', 2));
    probe.click(1, 60_000, true);
    await until(() => has('ack held', 3) && probe.pendingRead());
    const overlapping = [...probe.frames];

    probe.remove(1);
    await until(() => has('joined', 1) && has('joined', 3) && probe.pendingRead());
    const removed = probe.trace.filter(([name]) => name === 'joined').map(([, id]) => id);
    probe.click(2, 60_000, true);
    await until(() => has('ack held', 4) && probe.pendingRead());
    probe.unmount();
    const result = await run;
    return {
        result,
        reentry,
        completed,
        delay: probe.renderedAt[2] - probe.renderedAt[1],
        overlapping,
        removed,
        final: probe.frames,
        joined: probe.trace.filter(([name]) => name === 'joined').map(([, id]) => id),
        sleeping: probe.trace.filter(([name]) => name === 'sleep').map(([, id]) => id),
        aborts: probe.aborts(),
        pendingRead: probe.pendingRead(),
    };
}

function assertExercise(result: Awaited<ReturnType<typeof exercise>>) {
    expect(result.result).toBeNull();
    expect(result.reentry).toMatch(/LifecycleError: entry is not available/);
    expect(result.completed).toEqual([0, 1, 0]);
    expect(result.delay).toBeGreaterThanOrEqual(75);
    expect(result.overlapping).toEqual([0, 1, 0, 1, 2, 3]);
    expect(result.removed).toEqual([0, 3, 1]);
    expect(result.final).toEqual([0, 1, 0, 1, 2, 3, 4]);
    expect(result.joined).toEqual([0, 3, 1, 4, 2]);
    expect(result.sleeping).toEqual([0, 1, 2]);
    expect(result.aborts).toBe(1);
    expect(result.pendingRead).toBe(false);
}

const browser = findChromium();
if (browser.status === 'UNAVAILABLE') {
    console.warn(`[declarative-ui-probes] UNAVAILABLE Chromium: ${browser.reason}`);
    if (process.env.LAMINAR_REQUIRE_BROWSER === '1')
        test('LAMINAR_REQUIRE_BROWSER needs Chromium', () => {
            throw Error(browser.reason);
        });
}

for (const optimize of [false, true]) {
    describe(`declarative UI scheduler probes (${optimize ? 'optimized' : 'ordinary'})`, () => {
        let directory: string;
        const build = () => (directory ??= bundle(optimize));

        test('executes direct checkpoints and command dispatch in the browser artifact', async () => {
            const url = pathToFileURL(join(build(), 'index.js')).href;
            for (const direct of [true, false]) assertExercise(await exercise({ url, direct }));
        }, 20_000);

        test.skipIf(browser.status !== 'found')(
            'runs timers and cancels input in Chromium',
            async () => {
                if (browser.status !== 'found') return;
                const dir = build();
                const server = Bun.serve({
                    hostname: '127.0.0.1',
                    port: 0,
                    fetch(request) {
                        const path = new URL(request.url).pathname;
                        if (path === '/')
                            return new Response('<!doctype html>', {
                                headers: { 'content-type': 'text/html' },
                            });
                        if (!/^\/[\w/.-]+\.js$/.test(path) || path.includes('..'))
                            return new Response(null, { status: 404 });
                        return new Response(Bun.file(join(dir, path.slice(1))), {
                            headers: { 'content-type': 'text/javascript' },
                        });
                    },
                });
                try {
                    const instance = await chromium.launch({ executablePath: browser.executable });
                    try {
                        const page = await instance.newPage();
                        await page.goto(server.url.href);
                        const url = new URL('/index.js', server.url).href;
                        for (const direct of [true, false])
                            assertExercise(await page.evaluate(exercise, { url, direct }));
                    } finally {
                        await instance.close();
                    }
                } finally {
                    server.stop(true);
                }
            },
            30_000,
        );
    });
}
