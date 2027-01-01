// Measurements for the Laminar language server (docs/done/language-server-plan.md, phase 4).
// Run with `bun run bench:lsp`. Protocol timings, warm queries, cancellation and the real
// process's RSS go through the stdio server; synchronous blocking and retained heap are measured
// in-process with the same service the server calls. Inputs are a small example, a large real
// file, a generated file with hundreds of definitions and an adversarial malformed buffer.
//
// Numbers are printed for documentation. The script exits non-zero only when a real failure
// occurs: a protocol error, a missing response, an invalid edit or a server that does not shut
// down cleanly. It has no network access and writes its inputs into a temporary directory.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, release, tmpdir, totalmem } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { InitializeResult, PublishDiagnosticsParams } from 'vscode-languageserver';
import { documentSnapshot, LineIndex } from '../src/language-service/documents.ts';
import { analyzeFileDocument } from '../src/language-service/filesystem.ts';
import { ItemCache, sessionOf } from '../src/item-cache.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const DEBOUNCE_MS = 150;
const WARM_REQUESTS = 30;
const BLOCK_RUNS = 2;
const MEMORY_EDITS = 30;
const STDIO_MEMORY_CYCLES = 6;
const LSP_REQUEST_CANCELLED = -32800;

type Input = {
    readonly name: string;
    readonly label: string;
    readonly path: string;
    readonly text: string;
    readonly uri: string;
    readonly hoverOffset: number;
    readonly definitionOffset: number;
    readonly editedText: string;
    readonly cancelDelayMs: number;
    /** Syntax-damaged inputs are not expected to answer named queries. */
    readonly valid: boolean;
};

type Report = { uri: string; version?: number; diagnostics: unknown[]; at: number };
type Message = {
    id?: number;
    method?: string;
    params?: unknown;
    result?: unknown;
    error?: { code: number; message: string };
    at: number;
};

type Timing = { total: number; postDebounce: number };
type QueryTiming = { median: number; p95: number; max: number; nonNull: number; count: number };

function percentile(values: readonly number[], fraction: number): number {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
    return sorted[index]!;
}

function median(values: readonly number[]): number {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const round = (value: number, digits = 1) => Number(value.toFixed(digits));
const mb = (bytes: number) => `${round(bytes / (1024 * 1024), 1)} MB`;

const frame = (message: object) => {
    const json = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
    return Buffer.concat([Buffer.from(`Content-Length: ${json.length}\r\n\r\n`), json]);
};

function parseArguments(argv: readonly string[]): { launcher: string } {
    let launcher: string | undefined;
    for (let index = 0; index < argv.length; index++) {
        const argument = argv[index]!;
        if (argument === '--launcher') {
            const value = argv[++index];
            if (!value) throw new Error('--launcher needs a path');
            launcher = value;
        } else if (argument.startsWith('--launcher=')) {
            launcher = argument.slice('--launcher='.length);
            if (!launcher) throw new Error('--launcher needs a path');
        } else throw new Error(`Unknown argument: ${argument}`);
    }
    if (launcher) return { launcher };
    const bundled = join(root, 'dist', 'lsp', 'laminar-lsp');
    return { launcher: existsSync(bundled) ? bundled : join(root, 'cli', 'laminar') };
}

/** A spawned stdio server with framed JSON-RPC timing and strict stdout framing checks. */
function startServer(launcher: string) {
    const args = basename(launcher) === 'laminar-lsp' ? ['--stdio'] : ['lsp', '--stdio'];
    const child = spawn(launcher, args, { stdio: 'pipe' });
    const exited = once(child, 'close');
    const messages: Message[] = [];
    const reports: Report[] = [];
    let remainder = Buffer.alloc(0);
    let failure: Error | undefined;
    let stderr = '';
    let nextId = 1;
    const write = (...out: object[]) => child.stdin.write(Buffer.concat(out.map(frame)));
    const notify = (method: string, params?: unknown) => write({ method, params });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.stdout.on('data', (chunk: Buffer) => {
        const at = performance.now();
        remainder = Buffer.concat([remainder, chunk]);
        try {
            while (true) {
                const boundary = remainder.indexOf('\r\n\r\n');
                if (boundary < 0) return;
                const header = remainder.subarray(0, boundary).toString();
                const match = /^Content-Length: (\d+)$/i.exec(header);
                if (!match) throw new Error(`Unexpected stdout header: ${JSON.stringify(header)}`);
                const start = boundary + 4;
                const end = start + Number(match[1]);
                if (end > remainder.length) return;
                const message: Message = {
                    ...JSON.parse(remainder.subarray(start, end).toString()),
                    at,
                };
                messages.push(message);
                if (message.method === 'textDocument/publishDiagnostics') {
                    const params = message.params as PublishDiagnosticsParams;
                    reports.push({
                        uri: params.uri,
                        version: params.version,
                        diagnostics: params.diagnostics,
                        at,
                    });
                }
                remainder = remainder.subarray(end);
            }
        } catch (error) {
            failure = error as Error;
        }
    });
    async function waitFor<T>(find: () => T | undefined, what: string, timeoutMs = 15000) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (failure) throw failure;
            const value = find();
            if (value !== undefined) return value;
            if (child.exitCode !== null)
                throw new Error(`Server exited before ${what}: ${stderr || 'no stderr'}`);
            await Bun.sleep(2);
        }
        throw new Error(`Timed out waiting for ${what}; stderr: ${stderr}`);
    }
    function response(id: number, timeoutMs = 15000): Promise<Message> {
        return waitFor(
            () => messages.find((message) => message.id === id && message.method === undefined),
            `response ${id}`,
            timeoutMs,
        );
    }
    function sendRequest(method: string, params?: unknown): { id: number; sentAt: number } {
        const id = nextId++;
        const sentAt = performance.now();
        write({ id, method, params });
        return { id, sentAt };
    }
    async function request<T>(method: string, params?: unknown): Promise<T> {
        const { id } = sendRequest(method, params);
        const message = await response(id);
        if (message.error) throw new Error(`${method}: ${JSON.stringify(message.error)}`);
        return message.result as T;
    }
    async function timedRequest<T>(
        method: string,
        params?: unknown,
    ): Promise<{ result: T; ms: number }> {
        const started = performance.now();
        const result = await request<T>(method, params);
        return { result, ms: performance.now() - started };
    }
    async function initialize(): Promise<InitializeResult['capabilities']> {
        const result = await request<InitializeResult>('initialize', {
            processId: null,
            rootUri: null,
            capabilities: {},
        });
        notify('initialized', {});
        return result.capabilities;
    }
    function open(uri: string, text: string, version: number) {
        notify('textDocument/didOpen', {
            textDocument: { uri, version, text, languageId: 'laminar' },
        });
    }
    function change(uri: string, text: string, version: number) {
        notify('textDocument/didChange', {
            textDocument: { uri, version },
            contentChanges: [{ text }],
        });
    }
    function close(uri: string) {
        notify('textDocument/didClose', { textDocument: { uri } });
    }
    function waitDiagnostic(uri: string, version: number, from = 0): Promise<Report> {
        return waitFor(
            () =>
                reports
                    .slice(from)
                    .find((report) => report.uri === uri && report.version === version),
            `diagnostics ${uri} v${version}`,
        );
    }
    async function timedDiagnostics(
        uri: string,
        version: number,
        action: () => void,
    ): Promise<Timing> {
        const from = reports.length;
        const started = performance.now();
        action();
        const report = await waitDiagnostic(uri, version, from);
        const total = report.at - started;
        return { total, postDebounce: Math.max(0, total - DEBOUNCE_MS) };
    }
    async function warmQuery(
        method: 'textDocument/hover' | 'textDocument/definition',
        params: object,
    ): Promise<QueryTiming> {
        const times: number[] = [];
        let nonNull = 0;
        for (let index = 0; index < WARM_REQUESTS; index++) {
            const { result, ms } = await timedRequest<unknown>(method, params);
            times.push(ms);
            if (result !== null && result !== undefined) nonNull++;
        }
        return {
            median: median(times),
            p95: percentile(times, 0.95),
            max: Math.max(...times),
            nonNull,
            count: times.length,
        };
    }
    function rssBytes(): number | undefined {
        if (!child.pid) return undefined;
        const ps = spawnSync('ps', ['-o', 'rss=', '-p', String(child.pid)], { encoding: 'utf8' });
        const kib = ps.status === 0 ? Number(ps.stdout.trim()) : NaN;
        return Number.isFinite(kib) && kib > 0 ? kib * 1024 : undefined;
    }
    function reportCount(): number {
        return reports.length;
    }
    function waitClosed(uri: string, version: number, from: number): Promise<Report> {
        return waitFor(
            () =>
                reports
                    .slice(from)
                    .find(
                        (report) =>
                            report.uri === uri &&
                            report.version === version &&
                            report.diagnostics.length === 0,
                    ),
            `close report for ${uri}`,
        );
    }
    async function shutdown(): Promise<void> {
        if (child.exitCode === null) {
            await request('shutdown', null);
            notify('exit', null);
        }
        const [code] = await exited;
        if (code !== 0) throw new Error(`Server exited with code ${code}; stderr: ${stderr}`);
        if (failure) throw failure;
        if (remainder.length !== 0)
            throw new Error(`Unframed stdout remainder: ${JSON.stringify(remainder.toString())}`);
        if (stderr !== '') throw new Error(`Server wrote to stderr: ${stderr}`);
    }
    return {
        child,
        initialize,
        notify,
        request,
        sendRequest,
        response,
        open,
        change,
        close,
        waitDiagnostic,
        waitClosed,
        reportCount,
        timedDiagnostics,
        warmQuery,
        rssBytes,
        shutdown,
        dispose: () => child.kill(),
    };
}

function makeGenerated(seed: number): string {
    return Array.from({ length: 400 }, (_, index) =>
        index === 0
            ? 'fn f0(x) { x + 1 }\n'
            : `fn f${index}(x) {\n    let a = f${index - 1}(x)\n    a + ${index === 200 ? 200 + seed : index}\n}\n`,
    ).join('');
}

function makeMalformed(): string {
    return Array.from(
        { length: 300 },
        (_, index) =>
            `fn broken${index}(x { ((( let = "unterminated ${index}\n}}]] ) ( { [\nfn ok${index}() { ${index} + }\n`,
    ).join('');
}

function makeInputs(directory: string): Input[] {
    const smallDir = join(directory, 'small');
    const generatedDir = join(directory, 'generated');
    const malformedDir = join(directory, 'malformed');
    for (const dir of [smallDir, generatedDir, malformedDir]) mkdirSync(dir, { recursive: true });

    const smallText = readFileSync(join(root, 'examples', 'language', 'records.lm'), 'utf8');
    const smallPath = join(smallDir, 'records.lm');
    writeFileSync(smallPath, smallText);
    const smallEdited = smallText.replace('age: 5', 'age: 6');
    if (smallEdited === smallText) throw new Error('small example edit did not match');

    const largeText = readFileSync(join(root, 'examples', 'language', 'flow.lm'), 'utf8');
    const largePath = join(root, 'examples', 'language', 'flow.lm');
    const largeEdited = largeText.replace(
        'fn inc(mut ~x) {x = x + 1}',
        'fn inc(mut ~x) {x = x + 2}',
    );
    if (largeEdited === largeText) throw new Error('large example edit did not match');

    const generatedText = makeGenerated(0);
    const generatedPath = join(generatedDir, 'generated.lm');
    writeFileSync(generatedPath, generatedText);
    const generatedEdited = makeGenerated(1);
    if (generatedEdited === generatedText) throw new Error('generated edit did not change text');

    const malformedText = makeMalformed();
    const malformedPath = join(malformedDir, 'malformed.lm');
    writeFileSync(malformedPath, malformedText);
    const malformedEdited = malformedText.replace('fn ok0() { 0 + }', 'fn ok0() { 1 + }');
    if (malformedEdited === malformedText) throw new Error('malformed edit did not match');

    const largeOffset = largeText.indexOf('inc(~x)');
    if (largeOffset < 0) throw new Error('large example has no inc call');
    const generatedOffset = generatedText.indexOf('let a = f398(x)');
    if (generatedOffset < 0) throw new Error('generated example has no f398 call');
    const malformedOffset = malformedText.indexOf('fn ok0()');
    if (malformedOffset < 0) throw new Error('malformed example has no ok0');
    const smallOffset = smallText.lastIndexOf('person');
    if (smallOffset < 0) throw new Error('small example has no person expression');

    return [
        {
            name: 'small',
            label: 'small example (examples/language/records.lm, isolated copy)',
            path: smallPath,
            text: smallText,
            uri: pathToFileURL(smallPath).href,
            hoverOffset: smallOffset + 1,
            definitionOffset: smallOffset + 1,
            editedText: smallEdited,
            cancelDelayMs: 2,
            valid: true,
        },
        {
            name: 'large',
            label: 'large real file (examples/language/flow.lm)',
            path: largePath,
            text: largeText,
            uri: pathToFileURL(largePath).href,
            hoverOffset: largeOffset + 1,
            definitionOffset: largeOffset + 1,
            editedText: largeEdited,
            cancelDelayMs: 5,
            valid: true,
        },
        {
            name: 'generated',
            label: 'generated file (400 definitions in 1,598 lines)',
            path: generatedPath,
            text: generatedText,
            uri: pathToFileURL(generatedPath).href,
            hoverOffset: generatedOffset + 'let a = '.length + 1,
            definitionOffset: generatedOffset + 'let a = '.length + 1,
            editedText: generatedEdited,
            cancelDelayMs: 5,
            valid: true,
        },
        {
            name: 'malformed',
            label: 'adversarial malformed buffer (300 damaged blocks)',
            path: malformedPath,
            text: malformedText,
            uri: pathToFileURL(malformedPath).href,
            hoverOffset: malformedOffset + 'fn '.length + 1,
            definitionOffset: malformedOffset + 'fn '.length + 1,
            editedText: malformedEdited,
            cancelDelayMs: 3,
            valid: false,
        },
    ];
}

const positionParams = (input: Input, offset: number) => ({
    textDocument: { uri: input.uri },
    position: new LineIndex(input.text).positionAt(offset),
});

async function measureProtocol(inputs: Input[], launcher: string, directory: string) {
    console.log('Cold start and protocol measurements');
    const server = startServer(launcher);
    try {
        const spawnStarted = performance.now();
        await server.initialize();
        console.log(
            `  cold start (spawn -> initialize response): ${round(performance.now() - spawnStarted)} ms`,
        );

        // First analysis in a fresh process pays JIT warm-up; keep it separate from the table.
        const warmupDir = join(directory, 'warmup');
        mkdirSync(warmupDir, { recursive: true });
        const warmupPath = join(warmupDir, 'warmup.lm');
        const warmupText = 'fn warmup(x: Int) { x + 1 }\nfn call() { warmup(1) }\n';
        writeFileSync(warmupPath, warmupText);
        const warmupUri = pathToFileURL(warmupPath).href;
        const warmup = await server.timedDiagnostics(warmupUri, 1, () =>
            server.open(warmupUri, warmupText, 1),
        );
        console.log(
            `  first analysis after cold start (warm-up document): total ${round(warmup.total)} ms, post-debounce ${round(warmup.postDebounce)} ms`,
        );
        server.close(warmupUri);
        await Bun.sleep(20);

        console.log('\nFull analysis (didOpen -> published diagnostics):');
        const editTimings = new Map<string, Timing>();
        const warmHover = new Map<string, QueryTiming>();
        const warmDefinition = new Map<string, QueryTiming>();
        for (const input of inputs) {
            const timing = await server.timedDiagnostics(input.uri, 1, () =>
                server.open(input.uri, input.text, 1),
            );
            console.log(
                `  ${input.name.padEnd(10)} total ${String(round(timing.total)).padStart(7)} ms  post-debounce ${String(round(timing.postDebounce)).padStart(7)} ms`,
            );
            warmHover.set(
                input.name,
                await server.warmQuery(
                    'textDocument/hover',
                    positionParams(input, input.hoverOffset),
                ),
            );
            warmDefinition.set(
                input.name,
                await server.warmQuery(
                    'textDocument/definition',
                    positionParams(input, input.definitionOffset),
                ),
            );
            for (const [kind, query] of [
                ['hover', warmHover.get(input.name)!],
                ['definition', warmDefinition.get(input.name)!],
            ] as const) {
                if (input.valid && query.nonNull === 0)
                    throw new Error(
                        `${input.name} ${kind} returned no result at the chosen offset`,
                    );
            }

            const edit = await server.timedDiagnostics(input.uri, 2, () =>
                server.change(input.uri, input.editedText, 2),
            );
            editTimings.set(input.name, edit);
            const closeFrom = server.reportCount();
            server.close(input.uri);
            // Wait for the close report so the next open starts from an empty document set.
            await server.waitClosed(input.uri, 2, closeFrom);
        }

        console.log(
            `\nEdit diagnostics (didChange -> published diagnostics, incremental after ${DEBOUNCE_MS} ms debounce):`,
        );
        for (const input of inputs) {
            const timing = editTimings.get(input.name)!;
            console.log(
                `  ${input.name.padEnd(10)} total ${String(round(timing.total)).padStart(7)} ms  post-debounce ${String(round(timing.postDebounce)).padStart(7)} ms`,
            );
        }

        console.log(
            `\nWarm queries over stdio (${WARM_REQUESTS} requests each after diagnostics are published):`,
        );
        const validHover: number[] = [];
        const validDefinition: number[] = [];
        for (const input of inputs) {
            const hover = warmHover.get(input.name)!;
            const definition = warmDefinition.get(input.name)!;
            console.log(
                `  ${input.name.padEnd(10)} hover median ${round(hover.median)} p95 ${round(hover.p95)} ms (${hover.nonNull}/${hover.count} results)  definition median ${round(definition.median)} p95 ${round(definition.p95)} ms (${definition.nonNull}/${definition.count} results)`,
            );
            if (input.valid) {
                validHover.push(hover.p95);
                validDefinition.push(definition.p95);
            }
        }
        console.log(
            `  valid inputs: worst p95 hover ${round(Math.max(...validHover))} ms, definition ${round(Math.max(...validDefinition))} ms`,
        );

        // Repeated edit/close cycles through the real server for retained RSS.
        const generated = inputs.find((input) => input.name === 'generated');
        if (!generated) throw new Error('missing generated input');
        console.log(
            `\nRetained RSS through stdio (${STDIO_MEMORY_CYCLES} edit/close/reopen cycles, generated file):`,
        );
        const memoryServer = startServer(launcher);
        try {
            await memoryServer.initialize();
            await memoryServer.timedDiagnostics(generated.uri, 1, () =>
                memoryServer.open(generated.uri, generated.text, 1),
            );
            const baseline = memoryServer.rssBytes();
            let version = 1;
            for (let cycle = 1; cycle <= STDIO_MEMORY_CYCLES; cycle++) {
                const text = makeGenerated(cycle);
                version++;
                await memoryServer.timedDiagnostics(generated.uri, version, () =>
                    memoryServer.change(generated.uri, text, version),
                );
                const closeFrom = memoryServer.reportCount();
                memoryServer.close(generated.uri);
                await memoryServer.waitClosed(generated.uri, version, closeFrom);
                version++;
                await memoryServer.timedDiagnostics(generated.uri, version, () =>
                    memoryServer.open(generated.uri, text, version),
                );
            }
            const after = memoryServer.rssBytes();
            if (baseline !== undefined && after !== undefined)
                console.log(
                    `  server RSS baseline ${mb(baseline)}, after ${mb(after)}, delta ${mb(after - baseline)}`,
                );
            else console.log('  server RSS unavailable on this platform');
            await memoryServer.shutdown();
        } finally {
            memoryServer.dispose();
        }

        await server.shutdown();
        console.log('');
    } finally {
        server.dispose();
    }
}

interface CancellationResult {
    readonly input: string;
    readonly canceled: boolean;
    readonly totalMs: number;
    readonly cancelDelayMs?: number;
}

async function measureCancellation(input: Input, launcher: string): Promise<CancellationResult> {
    const server = startServer(launcher);
    try {
        await server.initialize();
        server.open(input.uri, input.text, 1);
        const { id, sentAt } = server.sendRequest(
            'textDocument/hover',
            positionParams(input, input.hoverOffset),
        );
        await Bun.sleep(input.cancelDelayMs);
        const cancelSentAt = performance.now();
        server.notify('$/cancelRequest', { id });
        const message = await server.response(id);
        const responseAt = performance.now();
        await server.shutdown();
        if (message.error) {
            if (message.error.code !== LSP_REQUEST_CANCELLED)
                throw new Error(
                    `unexpected cancellation response: ${JSON.stringify(message.error)}`,
                );
            return {
                input: input.name,
                canceled: true,
                totalMs: responseAt - sentAt,
                cancelDelayMs: responseAt - cancelSentAt,
            };
        }
        return { input: input.name, canceled: false, totalMs: responseAt - sentAt };
    } finally {
        server.dispose();
    }
}

function measureBlocking(inputs: Input[]) {
    console.log('In-process blocking (fresh synchronous full analysis):');
    // Warm up the checker itself so the first table row is not all JIT compilation.
    analyzeFileDocument(
        documentSnapshot(
            pathToFileURL(join(tmpdir(), `laminar-lsp-block-warmup-${process.pid}.lm`)).href,
            1,
            'fn warmup(x: Int) { x + 1 }\n',
        ),
        [],
        {},
        sessionOf(new ItemCache()),
    );
    let maximum = 0;
    let maximumInput = '';
    for (const input of inputs) {
        const runs: number[] = [];
        for (let run = 0; run < BLOCK_RUNS; run++) {
            const session = sessionOf(new ItemCache());
            const snapshot = documentSnapshot(input.uri, run + 1, input.text);
            const started = performance.now();
            analyzeFileDocument(snapshot, [], {}, session);
            runs.push(performance.now() - started);
        }
        const worst = Math.max(...runs);
        if (worst > maximum) {
            maximum = worst;
            maximumInput = input.name;
        }
        console.log(`  ${input.name.padEnd(10)} ${runs.map((ms) => round(ms)).join(', ')} ms`);
    }
    console.log(`  maximum blocked interval: ${round(maximum)} ms (${maximumInput})`);
}

function measureMemory(inputs: Input[]) {
    const generated = inputs.find((input) => input.name === 'generated');
    if (!generated) throw new Error('missing generated input');
    const cache = new ItemCache();
    const session = sessionOf(cache);
    const measure = () => {
        Bun.gc(true);
        const usage = process.memoryUsage();
        return {
            heap: usage.heapUsed,
            rss: usage.rss,
            entries: cache.size,
            misses: cache.stats.misses,
            evictions: cache.stats.evictions,
        };
    };
    console.log(
        `In-process memory after ${MEMORY_EDITS} edits (fresh snapshot each time, shared server session):`,
    );
    analyzeFileDocument(documentSnapshot(generated.uri, 1, generated.text), [], {}, session);
    const baseline = measure();
    for (let edit = 1; edit <= MEMORY_EDITS; edit++) {
        // Each edit changes one definition's body and drops the previous snapshot, as a close
        // and reopen does; the server's process-wide ItemCache is what persists.
        analyzeFileDocument(
            documentSnapshot(generated.uri, edit + 1, makeGenerated(edit)),
            [],
            {},
            session,
        );
    }
    const after = measure();
    console.log(
        `  heap baseline ${mb(baseline.heap)}, after ${mb(after.heap)}, retained ${mb(after.heap - baseline.heap)}; RSS ${mb(baseline.rss)} -> ${mb(after.rss)} (${mb(after.rss - baseline.rss)}); cache ${baseline.entries} -> ${after.entries} entries, ${after.misses} misses, ${after.evictions} evictions`,
    );
}

function nodeVersion(): string {
    const result = spawnSync('node', ['--version'], { encoding: 'utf8' });
    return result.status === 0 ? result.stdout.trim() : 'unavailable';
}

async function main() {
    const started = performance.now();
    const { launcher } = parseArguments(process.argv.slice(2));
    const directory = mkdtempSync(join(tmpdir(), 'laminar-lsp-measure-'));
    try {
        const inputs = makeInputs(directory);
        console.log('Laminar language server measurements');
        console.log(`  date: ${new Date().toISOString().slice(0, 10)}`);
        console.log(`  system: ${process.platform} ${process.arch}, ${release()}`);
        console.log(`  cpu: ${cpus()[0]?.model ?? 'unknown'}, memory: ${mb(totalmem())}`);
        console.log(`  runtime: Bun ${Bun.version}, Node ${nodeVersion()}`);
        console.log(
            `  launcher: ${launcher} ${basename(launcher) === 'laminar-lsp' ? '--stdio' : 'lsp --stdio'}`,
        );
        console.log(`  debounce: ${DEBOUNCE_MS} ms`);
        console.log('\nInputs:');
        for (const input of inputs)
            console.log(
                `  ${input.name.padEnd(10)} ${input.text.split('\n').length} lines, ${input.text.length} bytes — ${input.label}`,
            );
        console.log('');

        await measureProtocol(inputs, launcher, directory);

        console.log('Cancellation through stdio (uncached hover; cancel sent after a delay):');
        for (const input of inputs) {
            const result = await measureCancellation(input, launcher);
            console.log(
                result.canceled
                    ? `  ${result.input.padEnd(10)} cancelled; cancel -> response ${round(result.cancelDelayMs!)} ms, hover -> response ${round(result.totalMs)} ms`
                    : `  ${result.input.padEnd(10)} completed before cancel (hover -> response ${round(result.totalMs)} ms)`,
            );
        }
        console.log('');

        measureBlocking(inputs);
        console.log('');
        measureMemory(inputs);
        console.log(
            `\nTotal measurement time: ${round((performance.now() - started) / 1000, 1)} s`,
        );
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

main().catch((error) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : error);
    process.exitCode = 1;
});
