// Platform unions 07 stage 4b: `Option(t)` across the boundary on the direct Wasm profiles.
//
// The corpus has `Option` in every place the plan asks for: a parameter and result,
// `Option(Option(String))`, an option wrapping the recursive `Tree` (at and over the depth cap), a
// record with an option field and a list of options, and an option in a checked-error payload. A
// driver runs one fixed script through the generated loader (`createProgram`) and the transcript
// must match `EXPECTED` exactly. The same driver text runs in Bun (`wasm-direct-node`, optimizer off
// and on) and in a real Chromium page (`wasm-direct-browser`, one smoke case).
//
// Shape follows `recursive-conformance-direct-host.ts` and `recursive-conformance.test.ts`.
//
// A missing Chromium is a visible skip (`UNAVAILABLE`), never a pass; `LAMINAR_REQUIRE_BROWSER=1`
// makes it a failure, as in `wasm-direct-browser.test.ts`.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import { wasmTarget } from '@/src/backend/target.ts';
import { LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';
import { emitBoundary, type EmittedBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { findChromium } from '../browser/chromium.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = (prefix: string): string => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
};

// ---------------------------------------------------------------------------------------------
// The corpus.

const CORPUS = `alias HostError = [Broken(Option(String)), Bad(Option(Lookup.Tree))]
type Lookup = {}
impl Lookup {
    type Tree = [Leaf(Int), Branch(List(Tree))]
    type Rec = { name: Option(String), kids: List(Option(Int)) }
    text :: (mut Option(String)) => mut Option(String)
    fn text(mut o) { o }
    tree :: (mut Option(Lookup.Tree)) => mut Option(Lookup.Tree)
    fn tree(mut o) { o }
    failing :: (mut Int) ={HostError}> mut Option(String)
    fn failing(mut n) { None }
}

appText :: (mut Option(String)) => mut Option(String)
fn appText(mut o) { Lookup.text(o) }
appNest :: (mut Option(Option(String))) => mut Option(Option(String))
fn appNest(mut o) { o }
appTree :: (mut Option(Lookup.Tree)) => mut Option(Lookup.Tree)
fn appTree(mut o) { Lookup.tree(o) }
appRec :: (mut Lookup.Rec) => mut Lookup.Rec
fn appRec(mut r) { r }
appFailing :: (mut Int) => mut [Fine(Option(String)), Bad(Option(Lookup.Tree)), Broke(Option(String))]
fn appFailing(mut n) {
    try { Fine(Lookup.failing(n)) } catch {
        mut Bad(t) -> Bad(t)
        mut Broken(m) -> Broke(m)
    }
}
`;

const HOSTED = ['text', 'tree', 'failing'];
const EXPORTS = ['text', 'nest', 'tree', 'rec', 'failing'];
const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

/** The direct Wasm product of the corpus: `wasm-direct-node` for Bun, `wasm-direct-browser` for a page. */
function emit(
    profile: 'wasm-direct-node' | 'wasm-direct-browser',
    optimize: boolean,
): EmittedBoundary {
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': CORPUS },
        operations: HOSTED.map((name) => ({
            module: '/Lookup.lm',
            name: `Lookup.${name}`,
            ownerId: 'fixture',
        })),
        exports: EXPORTS.map((name) => ({ name: `app${pascal(name)}` })),
        profile,
        target: wasmTarget(
            profile === 'wasm-direct-browser' ? { runtime: 'wasm-direct-browser' } : {},
        ),
    });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation, n) => ({
                operation: operation.id,
                symbol: `host${pascal(HOSTED[n]!)}`,
            })),
            exports: fixture.exports.map((entry, n) => ({
                definition: entry.definition,
                symbol: `app${pascal(EXPORTS[n]!)}`,
            })),
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    return emitBoundary(checked.value, defaultBoundaryTargets, { optimization: { optimize } });
}

/** Writes the emitted product and the shared driver into `root`. */
function write(root: string, emitted: EmittedBoundary, driver: string): void {
    for (const entry of emitted.files) {
        const path = join(root, entry.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, entry.bytes);
    }
    writeFileSync(join(root, 'driver.mjs'), driver);
}

// ---------------------------------------------------------------------------------------------
// The shared driver: engine-neutral JavaScript (no Node or DOM API), so the same text runs in Bun
// and in a Chromium page. A refused value is an `invalid-value` error and prints as `refused`.

const DRIVER = String.raw`
export function transcript(createProgram, source, MAX) {
    const some = (value) => ({ tag: 'Some', items: [value] });
    const none = { tag: 'None' };
    const leaf = (n) => ({ tag: 'Leaf', items: [BigInt(n)] });
    const branch = (kids) => ({ tag: 'Branch', items: [kids] });
    const nested = (branches, bottom) => {
        let tree = bottom;
        for (let i = 0; i < branches; i++) tree = branch([tree]);
        return tree;
    };
    const inc = (t) => (t.tag === 'Leaf' ? leaf(t.items[0] + 1n) : branch(t.items[0].map(inc)));
    const showTree = (t) =>
        t.tag === 'Leaf' ? String(t.items[0]) : '[' + t.items[0].map(showTree).join(' ') + ']';
    const showOpt = (o, show) => (o.tag === 'Some' ? 'Some(' + show(o.items[0]) + ')' : 'None');
    const showStr = (s) => s;
    const showNum = (n) => String(n);
    // Branch count of a chain of single-child branches, and the leaf value at its end (-1 if not a chain).
    const chainOf = (t) => {
        let n = 0;
        while (t.tag === 'Branch') {
            if (t.items[0].length !== 1) return [-1, 0n];
            n++;
            t = t.items[0][0];
        }
        return [n, t.items[0]];
    };
    const showRec = (r) =>
        'Rec(' + showOpt(r.name, showStr) + ', [' + r.kids.map((k) => showOpt(k, showNum)).join(', ') + '])';

    const stats = { received: undefined, given: undefined };
    const operations = {
        hostText: (o) => {
            if (o.tag === 'Some' && o.items[0] === 'bad-tag') return { status: 'ok', value: { tag: 'Maybe' } };
            if (o.tag === 'Some' && o.items[0] === 'bad-arity')
                return { status: 'ok', value: { tag: 'Some', items: ['a', 'b'] } };
            if (o.tag === 'Some') return { status: 'ok', value: some(o.items[0] + '!') };
            return { status: 'ok', value: none };
        },
        hostTree: (o) => {
            stats.received = o;
            const given = o.tag === 'Some' ? some(inc(o.items[0])) : none;
            stats.given = given;
            return { status: 'ok', value: given };
        },
        hostFailing: (n) => {
            const code = Number(n);
            if (code === 1)
                return { status: 'declared-error', error: { tag: 'Broken', items: [some('boom')] } };
            if (code === 2)
                return { status: 'declared-error', error: { tag: 'Broken', items: [none] } };
            if (code === 3)
                return { status: 'declared-error', error: { tag: 'Bad', items: [some(nested(MAX - 2, leaf(1)))] } };
            if (code === 4)
                return { status: 'declared-error', error: { tag: 'Bad', items: [some(nested(MAX, leaf(1)))] } };
            return { status: 'ok', value: some('fine ' + code) };
        },
    };
    const fresh = () => createProgram(source, operations);
    const call = (symbol, value) => fresh()[symbol](value);
    const attempt = (run) => {
        try {
            return run();
        } catch (error) {
            if (error && error.status === 'invalid-value') return 'refused';
            throw error;
        }
    };

    const lines = [];
    const input = some(branch([leaf(1), branch([]), branch([leaf(2), branch([leaf(3)])]), leaf(4)]));
    const result = call('appTree', input);
    if (stats.received === input) throw new Error('the program saw the caller option itself');
    if (result === stats.given) throw new Error('the result is the host option itself');
    input.items[0].length = 0;
    stats.given.items[0].length = 0;
    lines.push('tree Some([1 [] [2 [3]] 4]) -> ' + showOpt(result, showTree));
    lines.push('tree host storage freed and producer released after the call: result intact');
    lines.push('tree None -> ' + showOpt(call('appTree', none), showTree));
    lines.push('tree Some(7) -> ' + showOpt(call('appTree', some(leaf(7))), showTree));

    lines.push('text Some(a) -> ' + showOpt(call('appText', some('a')), showStr));
    lines.push('text None -> ' + showOpt(call('appText', none), showStr));
    lines.push('text host returns a bad tag -> ' + attempt(() => call('appText', some('bad-tag')).tag));
    lines.push('text host returns a bad arity -> ' + attempt(() => call('appText', some('bad-arity')).tag));

    const showOptOpt = (o) => showOpt(o, (inner) => showOpt(inner, showStr));
    lines.push('nest Some(None) -> ' + showOptOpt(call('appNest', some(none))));
    lines.push('nest None -> ' + showOptOpt(call('appNest', none)));
    lines.push('nest Some(Some(x)) -> ' + showOptOpt(call('appNest', some(some('x')))));

    const rec = { name: some('ann'), kids: [some(1n), none, some(2n)] };
    lines.push('rec ' + showRec(rec) + ' -> ' + showRec(call('appRec', rec)));
    lines.push('rec Rec(None, []) -> ' + showRec(call('appRec', { name: none, kids: [] })));

    const wide = call('appTree', some(branch(Array.from({ length: 20000 }, (_, i) => leaf(i)))));
    lines.push(
        'tree Some(20000 leaves) -> ' + wide.items[0].items[0].length + ' leaves, last ' +
            wide.items[0].items[0][19999].items[0],
    );

    for (const n of [8, 1, 2, 3, 4])
        lines.push(
            'failing ' + n + ' -> ' +
                attempt(() => {
                    const value = call('appFailing', BigInt(n));
                    if (value.tag === 'Fine') return 'Fine(' + showOpt(value.items[0], showStr) + ')';
                    if (value.tag === 'Broke') return 'Broke(' + showOpt(value.items[0], showStr) + ')';
                    const [depth] = chainOf(value.items[0].items[0]);
                    return depth >= 0 ? 'Bad(Some(' + depth + ' nested branches))' : 'Bad(?)';
                }),
        );

    // An option wrapping a tree with n branches: the largest accepted and the first refused.
    for (const branches of [MAX - 2, MAX - 1, MAX, 100000])
        lines.push(
            'option tree ' + branches + ' nested branches -> ' +
                attempt(() => {
                    const value = call('appTree', some(nested(branches, leaf(7))));
                    const [depth, bottom] = chainOf(value.items[0]);
                    return 'Some(' + depth + ' nested branches, leaf ' + bottom + ')';
                }),
        );

    // Invalid inputs are refused, never coerced.
    const bad = [
        ['appText, tag Maybe', 'appText', { tag: 'Maybe' }],
        ['appText, None with a payload', 'appText', { tag: 'None', items: ['x'] }],
        ['appText, Some without a payload', 'appText', { tag: 'Some' }],
        ['appText, Some with a number', 'appText', { tag: 'Some', items: [1n] }],
        ['appNest, Some(Some(1))', 'appNest', some(some(1n))],
        ['appTree, Some(Leaf("one"))', 'appTree', some({ tag: 'Leaf', items: ['one'] })],
        ['appRec, kids [Some("x")]', 'appRec', { name: none, kids: [some('x')] }],
    ];
    for (const [label, symbol, value] of bad) lines.push('invalid ' + label + ' -> ' + attempt(() => call(symbol, value)));

    // A cyclic value through an option is refused rather than looped on.
    const cyclic = branch([]);
    cyclic.items[0].push(cyclic);
    lines.push('option tree that lists itself -> ' + attempt(() => (call('appTree', some(cyclic)), 'ACCEPTED')));
    return lines.join('\n') + '\n';
}
`;

/** The one transcript both direct Wasm profiles must print. */
export const EXPECTED = [
    'tree Some([1 [] [2 [3]] 4]) -> Some([2 [] [3 [4]] 5])',
    'tree host storage freed and producer released after the call: result intact',
    'tree None -> None',
    'tree Some(7) -> Some(8)',
    'text Some(a) -> Some(a!)',
    'text None -> None',
    'text host returns a bad tag -> refused',
    'text host returns a bad arity -> refused',
    'nest Some(None) -> Some(None)',
    'nest None -> None',
    'nest Some(Some(x)) -> Some(Some(x))',
    'rec Rec(Some(ann), [Some(1), None, Some(2)]) -> Rec(Some(ann), [Some(1), None, Some(2)])',
    'rec Rec(None, []) -> Rec(None, [])',
    'tree Some(20000 leaves) -> 20000 leaves, last 20000',
    'failing 8 -> Fine(Some(fine 8))',
    'failing 1 -> Broke(Some(boom))',
    'failing 2 -> Broke(None)',
    'failing 3 -> Bad(Some(998 nested branches))',
    'failing 4 -> refused',
    'option tree 998 nested branches -> Some(998 nested branches, leaf 8)',
    'option tree 999 nested branches -> Some(999 nested branches, leaf 8)',
    'option tree 1000 nested branches -> refused',
    'option tree 100000 nested branches -> refused',
    'invalid appText, tag Maybe -> refused',
    'invalid appText, None with a payload -> refused',
    'invalid appText, Some without a payload -> refused',
    'invalid appText, Some with a number -> refused',
    'invalid appNest, Some(Some(1)) -> refused',
    'invalid appTree, Some(Leaf("one")) -> refused',
    'invalid appRec, kids [Some("x")] -> refused',
    'option tree that lists itself -> refused',
    '',
].join('\n');

// ---------------------------------------------------------------------------------------------
// Node / Bun: the product is imported in-process, as recursive-conformance.test.ts does.

describe('wasm options: direct Wasm round trips, depth cap and invalid values', () => {
    for (const optimize of [false, true])
        test(`wasm-direct-node prints the transcript (optimizer ${optimize ? 'on' : 'off'})`, async () => {
            const root = temp('wasm-options-node-');
            write(root, emit('wasm-direct-node', optimize), DRIVER);
            const loader = await import(
                pathToFileURL(join(root, 'host/laminar_generated/loader.mjs')).href
            );
            const driver = await import(pathToFileURL(join(root, 'driver.mjs')).href);
            const compiled = new WebAssembly.Module(
                readFileSync(join(root, 'host/laminar_generated/program.wasm')),
            );
            expect(driver.transcript(loader.createProgram, compiled, LM_WIRE_MAX_DEPTH)).toBe(
                EXPECTED,
            );
        });
});

// ---------------------------------------------------------------------------------------------
// Chromium: one smoke case, the same driver and transcript in a real page.

const browserLookup = findChromium();
if (browserLookup.status === 'UNAVAILABLE')
    console.warn(
        `[wasm-options] UNAVAILABLE chromium: ${browserLookup.reason}. The browser case did not run.`,
    );
if (process.env.LAMINAR_REQUIRE_BROWSER === '1' && browserLookup.status !== 'found')
    test('LAMINAR_REQUIRE_BROWSER needs a Chromium', () => {
        throw Error(
            `LAMINAR_REQUIRE_BROWSER=1 but ${browserLookup.status === 'UNAVAILABLE' ? browserLookup.reason : ''}`,
        );
    });

const contentTypes: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.wasm': 'application/wasm',
};
const PAGE = `<!doctype html>
<meta charset="utf-8">
<title>wasm-options</title>`;

(browserLookup.status === 'found' ? describe : describe.skip)(
    'wasm-direct-browser: the option transcript in Chromium',
    () => {
        let browser: Browser;
        let server: ReturnType<typeof Bun.serve>;
        let origin = '';

        beforeAll(async () => {
            const site = temp('wasm-options-site-');
            write(join(site, 'options'), emit('wasm-direct-browser', true), DRIVER);
            server = Bun.serve({
                port: 0,
                hostname: '127.0.0.1',
                fetch(request) {
                    const path = new URL(request.url).pathname;
                    if (path === '/index.html')
                        return new Response(PAGE, {
                            headers: { 'content-type': contentTypes['.html']! },
                        });
                    const file = join(site, path);
                    if (path.includes('..') || !file.startsWith(site) || !existsSync(file))
                        return new Response('not found', { status: 404 });
                    return new Response(Bun.file(file), {
                        headers: {
                            'content-type':
                                contentTypes[extname(file)] ?? 'application/octet-stream',
                        },
                    });
                },
            });
            origin = `http://127.0.0.1:${server.port}`;
            browser = await chromium.launch({
                executablePath: (browserLookup as { executable: string }).executable,
                headless: true,
            });
        }, 60_000);

        afterAll(async () => {
            await browser?.close();
            await server?.stop(true);
        });

        test('the page runs the shared driver on the browser product and prints the same transcript', async () => {
            const page = await browser.newPage();
            const errors: unknown[] = [];
            page.on('pageerror', (error) => errors.push(error));
            try {
                await page.goto(`${origin}/index.html`);
                const text = await page.evaluate(
                    async ({ max }) => {
                        const loaderUrl = '/options/host/laminar_generated/loader.mjs';
                        const driverUrl = '/options/driver.mjs';
                        const loader = await import(loaderUrl);
                        const driver = await import(driverUrl);
                        const bytes = new Uint8Array(
                            await (
                                await fetch('/options/host/laminar_generated/program.wasm')
                            ).arrayBuffer(),
                        );
                        return (driver as any).transcript(
                            loader.createProgram,
                            await WebAssembly.compile(bytes),
                            max,
                        );
                    },
                    { max: LM_WIRE_MAX_DEPTH },
                );
                expect(errors).toEqual([]);
                expect(text).toBe(EXPECTED);
            } finally {
                await page.close();
            }
        }, 120_000);
    },
);
