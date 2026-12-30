// Run with bun bench/declarative-ui.ts (see the declarative UI plan).
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { buildArtifact, prepareProject } from '@/src/platform-project.ts';
import { findChromium } from '../test/browser/chromium.ts';
import { declarativeUiIn, temporaryDirectory, type Project } from '../test/dev/helpers.ts';

type Sample = { update: number; projection: number; dom: number };
const rowCount = 1000;

function instrument(project: Project, nested: boolean) {
    const app = 'apps/editable/main.lm';
    const platform = 'platform';
    const driver = `${platform}/Driver.lm`;
    const host = `${platform}/host/ts-browser/index.ts`;
    project.edit(
        app,
        'fn init() { Model.{rows: [{id: 1, value: "alpha"}, {id: 2, value: "bravo"}]} }',
        `fn init() { Model.{rows: makeRows(${rowCount}, [])} }
fn makeRows(id: Int, rows: List(Row)): List(Row) {
    if id == 0 { rows } else { makeRows(id - 1, [{id: id, value: "ready"}, ...rows]) }
}`,
    );
    const path = nested ? 'atRow(id, ~state, patch)' : 'atRow(id, ~state.rows, patch)';
    const content = 'View.element("ul", [], benchRows(dup(~model.rows)))';
    const view = nested ? `Ui.embed("rows", ${content}, atRows)` : content;
    project.edit(
        app,
        'fn view(~model) { Ui.focus(listView(dup(~model.rows)), atRows) }',
        `fn view(~model) {
    View.element("section", [], [
        View.element("h1", [], [View.text("Editable rows")]),
        View.element("output", [("aria-label", "Progress")], [View.text("Progress: \${progress(dup(~model.rows))}")]),
        ${view},
    ])
}

fn progress(rows: List(Row)): String {
    match rows {
        [] -> ""
        [row, ...rest] -> if row.id == ${rowCount} { row.value } else { progress(rest) }
    }
}

fn benchRows(rows: List(Row)): List(View(Ui.Action(${nested ? 'List(Row)' : 'Model'}))) {
    match rows {
        [] -> []
        [row, ...rest] -> {
            let id = row.id
            let key = "row-\${id}"
            let child = Ui.embed(key, editor(row), fn (mut ~state: mut ~${nested ? 'List(Row)' : 'Model'}, patch) {
                ${path}
            })
            [View.keyed("li", key, [("id", key)], [child]), ...benchRows(rest)]
        }
    }
}`,
    );
    project.edit(app, 'keys(dup(~model.rows))', '["rows", ...keys(dup(~model.rows))]');

    project.edit(
        `${platform}/Browser.lm`,
        '    effect IO',
        '    effect IO\n    hosted mark :: (String) ={!IO}> ()',
    );
    project.edit(
        driver,
        '        let (tree, actions) = View.project(view(~state))',
        '        Browser.mark("projection start")\n        let (tree, actions) = View.project(view(~state))\n        Browser.mark("projection end")',
    );
    project.edit(
        driver,
        '                    patch(~state)',
        '                    Browser.mark("update start")\n                    patch(~state)\n                    Browser.mark("update end")',
    );
    project.edit(
        host,
        '    const operations: LmHostOperations = {',
        `    const marks = new Map<string, number>();
    const operations: LmHostOperations = {
        browserMark(name) {
            marks.set(name, performance.now());
            return null;
        },`,
    );
    project.edit(
        host,
        '            renderer.present(frame, domTree(tree));',
        `            const decoded = domTree(tree);
            const start = performance.now();
            renderer.present(frame, decoded);
            const dom = performance.now() - start;
            const update = marks.get('update end')! - marks.get('update start')!;
            const projection = marks.get('projection end')! - marks.get('projection start')!;
            if (frame > 0) root.dispatchEvent(new CustomEvent('commit', {
                detail: { update, projection, dom },
            }));`,
    );
    return project.path(app);
}

const found = findChromium();
if (found.status === 'UNAVAILABLE') throw new Error(found.reason);
const browser = await chromium.launch({ executablePath: found.executable });
const temporary = temporaryDirectory();
try {
    console.log(`Chromium ${browser.version()}, ${process.platform}/${process.arch}; milliseconds`);
    for (const nested of [true, false]) {
        const project = declarativeUiIn(temporary, 'editable');
        const file = instrument(project, nested);
        const prepared = prepareProject({
            file,
            text: project.read('apps/editable/main.lm'),
            sourceId: file,
            target: 'ts-browser',
            typeErrors: 'strict',
            writeGeneratedSources: false,
        });
        const destination = join(project.root, 'built');
        buildArtifact(prepared, { destination, optimize: true, cache: { mode: 'disabled' } });
        const assets = join(destination, 'dist/host/ts-browser');
        const server = Bun.serve({
            hostname: '127.0.0.1',
            port: 0,
            fetch(request) {
                const path = new URL(request.url).pathname;
                if (!/^\/[\w./-]*$/.test(path) || path.includes('..'))
                    return new Response(null, { status: 404 });
                const name = path === '/' ? 'index.html' : path.slice(1);
                try {
                    return new Response(readFileSync(join(assets, name), 'utf8'), {
                        headers: {
                            'Content-Type': name.endsWith('.html')
                                ? 'text/html; charset=utf-8'
                                : 'text/javascript; charset=utf-8',
                        },
                    });
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
                    return new Response(null, { status: 404 });
                }
            },
        });
        try {
            const page = await browser.newPage();
            try {
                page.on('pageerror', (error) => console.error('Browser error:', error));
                page.on('console', (message) => {
                    if (message.type() === 'error' && !message.text().includes('404'))
                        console.error('Browser console:', message.text());
                });
                await page.goto(server.url.href, { waitUntil: 'commit', timeout: 120_000 });
                const inputSelector = `#row-${rowCount} input`;
                await page.locator(inputSelector).waitFor({ timeout: 15_000 });
                const inputCount = await page.locator('#app input').count();
                if (inputCount !== rowCount)
                    throw new Error(`Expected ${rowCount} inputs, got ${inputCount}`);
                const samples = await page.evaluate(async (selector) => {
                    const root = document.querySelector('#app')!;
                    const input = document.querySelector<HTMLInputElement>(selector)!;
                    const output = root.querySelector('output')!;
                    const runs: Sample[] = [];
                    for (let index = 0; index < 60; index++) {
                        const commit = new Promise<Sample>((resolve, reject) => {
                            const timeout = setTimeout(
                                () => reject(new Error('No UI commit')),
                                3000,
                            );
                            root.addEventListener(
                                'commit',
                                (event) => {
                                    clearTimeout(timeout);
                                    resolve((event as CustomEvent<Sample>).detail);
                                },
                                { once: true },
                            );
                        });
                        input.value = String(index);
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                        runs.push(await commit);
                        if (output.textContent !== `Progress: ${index}`)
                            throw new Error('Checkpoint did not update the row');
                    }
                    return runs.slice(10);
                }, inputSelector);
                const median = (key: keyof Sample) => {
                    const values = samples.map((sample) => sample[key]).sort((a, b) => a - b);
                    return ((values[24]! + values[25]!) / 2).toFixed(2);
                };
                console.log({
                    build: 'optimized',
                    path: nested ? 'nested embed' : 'root path',
                    update: median('update'),
                    projection: median('projection'),
                    dom: median('dom'),
                });
            } finally {
                await page.close();
            }
        } finally {
            server.stop(true);
        }
    }
} finally {
    await browser.close();
    rmSync(temporary, { recursive: true, force: true });
}
