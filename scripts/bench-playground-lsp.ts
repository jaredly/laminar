// What the playground's language server costs the checker worker (docs/plans/playground-lsp-editor.md,
// Phase 3). For a small and a large bundled example, in process, with the playground's session and
// item cache (the worker's, minus the prebuilt and IndexedDB tiers, which only a browser has):
//
// - cold first analysis: the server's first analysis of the document, and the first inspection
//   after clearing the cache, each timed alone;
// - warm hover and definition: median round trip over the server, after the cold analysis;
// - edit: the gate. Inspection alone, then the server connected with the same edits. An edit
//   changes one character in a string literal, so each one is a different document. Worker time
//   is the time spent analyzing (the server's analyses, timed by its `record` hook, plus the
//   inspections). The gate trips when connected worker time is more than 25% above inspection
//   alone.
//
// Item cache hits and misses are read from the cache's statistics around each measured phase.
// Run with `bun run bench:playground-lsp`. It prints one line per measurement; it writes no files.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    BrowserMessageReader,
    BrowserMessageWriter,
    createProtocolConnection,
    type ProtocolConnection,
} from 'vscode-languageserver/browser.js';
import '../web/bundled-platform-files.ts';
import { virtualUri } from '../src/language-service/virtual-project.ts';
import { LineIndex } from '../src/language-service/documents.ts';
import { serveLanguageServer } from '../src/lsp/browser.ts';
import { browserPlatform } from '../web/browser-platforms.ts';
import { createChecker } from '../web/checker-core.ts';
import {
    clearPlaygroundItemCache,
    playgroundItemCache,
    playgroundSession,
} from '../web/platform.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
/** Edits per run: each is one character, so the check after it is the one measured. */
const edits = 5;
/** Queries per kind for the warm hover and definition medians. */
const queries = 10;
const replyTimeoutMs = 60_000;

const inputs = [
    {
        name: 'small',
        file: 'examples/platforms/tea-ui/apps/counter/main.lm',
        path: '/playground/platforms/tea-ui/apps/counter/main.lm',
    },
    {
        name: 'large',
        file: 'examples/platforms/declarative-ui/apps/editable/main.lm',
        path: '/playground/platforms/declarative-ui/apps/editable/main.lm',
    },
];

type Stats = { hits: number; misses: number };
const snapshot = (): Stats => ({
    hits: playgroundItemCache.stats.hits,
    misses: playgroundItemCache.stats.misses,
});
const since = (before: Stats): Stats => {
    const now = snapshot();
    return { hits: now.hits - before.hits, misses: now.misses - before.misses };
};
const now = () => performance.now();
const median = (values: readonly number[]) => {
    if (!values.length) return NaN;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const ms = (value: number) => `${value.toFixed(1)} ms`;

/** The playground's language server over a channel, timing each analysis it runs. */
class Server {
    analysisMs = 0;
    analyses = 0;
    readonly reports: { uri: string; version?: number }[] = [];
    readonly connection: ProtocolConnection;
    readonly #dispose: () => void;

    constructor() {
        const { port1, port2 } = new MessageChannel();
        const server = serveLanguageServer(port1, playgroundSession, {
            platformHost: browserPlatform,
            record: (_path, analyze) => {
                const start = now();
                try {
                    return analyze();
                } finally {
                    this.analysisMs += now() - start;
                    this.analyses++;
                }
            },
        });
        this.connection = createProtocolConnection(
            new BrowserMessageReader(port2),
            new BrowserMessageWriter(port2),
        );
        this.connection.onNotification('textDocument/publishDiagnostics', (params) =>
            this.reports.push(params as { uri: string; version?: number }),
        );
        this.connection.listen();
        this.#dispose = () => {
            this.connection.dispose();
            server.dispose();
            port2.close();
        };
    }

    async start(uri: string, text: string): Promise<void> {
        await this.connection.sendRequest('initialize', {
            processId: null,
            rootUri: null,
            initializationOptions: { defaultPlatform: true },
            capabilities: { textDocument: { hover: { contentFormat: ['markdown'] } } },
        });
        await this.connection.sendNotification('initialized', {});
        await this.connection.sendNotification('textDocument/didOpen', {
            textDocument: { uri, version: 1, text, languageId: 'laminar' },
        });
        await this.report(uri, 1);
    }

    /** Wait for the diagnostics of one document version, which follow its analysis. */
    async report(uri: string, version: number): Promise<void> {
        const deadline = now() + replyTimeoutMs;
        while (!this.reports.some((report) => report.uri === uri && report.version === version)) {
            if (now() > deadline) throw new Error(`No diagnostics for version ${version}`);
            await Bun.sleep(1);
        }
    }

    dispose() {
        this.#dispose();
    }
}

/** The inspection of a text, as the inspection pane asks for it. */
function inspect(checker: ReturnType<typeof createChecker>, text: string, path: string) {
    const reply = checker.handle({ kind: 'inspect', source: text, backend: 'reference', path });
    if (reply.kind !== 'inspected' || reply.inspection.error)
        throw new Error(`Inspection failed: ${JSON.stringify(reply).slice(0, 300)}`);
}

/** One character inserted at the first string literal, different for each edit. */
function editAt(text: string, offset: number, edit: number): string {
    return text.slice(0, offset) + String.fromCharCode(97 + (edit % 26)) + text.slice(offset);
}

type Queries = { hover: number; completion: number; definition: number };

/** Positions in the document: inside the first `Module.member` reference. */
function probes(text: string): { hover: number; completion: number; definition: number } {
    const match = /\b[A-Z][A-Za-z]+\.[A-Za-z]+/.exec(text);
    if (!match) throw new Error('The example has no `Module.member` reference to probe');
    const dot = match.index + match[0].indexOf('.');
    return {
        hover: match.index + 1,
        completion: dot + 1,
        definition: match.index + match[0].length - 1,
    };
}

async function run(input: (typeof inputs)[number]) {
    const text = readFileSync(join(root, input.file), 'utf8');
    const uri = virtualUri(input.path);
    const at = probes(text);
    const offsetOf = (source: string, offset: number) => ({
        textDocument: { uri },
        position: new LineIndex(source).positionAt(offset),
    });
    const lines: string[] = [];
    const line = (label: string, value: string) => lines.push(`${input.name}  ${label}: ${value}`);
    line('bytes', String(text.length));

    // Cold first analysis, by the server. The cache starts empty.
    clearPlaygroundItemCache();
    let before = snapshot();
    const cold = new Server();
    const coldStart = now();
    await cold.start(uri, text);
    line(
        'cold first analysis (server)',
        `${ms(cold.analysisMs)} across ${cold.analyses} analyses, wall ${ms(now() - coldStart)}, ${JSON.stringify(since(before))}`,
    );

    // Warm hover, completion and definition through the server.
    const timings: Record<keyof Queries, number[]> = { hover: [], completion: [], definition: [] };
    before = snapshot();
    const analysesBefore = cold.analyses;
    for (let index = 0; index < queries; index++) {
        for (const kind of ['hover', 'definition'] as const) {
            const start = now();
            const method = kind === 'hover' ? 'textDocument/hover' : 'textDocument/definition';
            await cold.connection.sendRequest(method, offsetOf(text, at[kind]));
            timings[kind].push(now() - start);
        }
    }
    line('warm hover (median)', `${ms(median(timings.hover))}`);
    line('warm definition (median)', `${ms(median(timings.definition))}`);
    line(
        'warm queries',
        `${JSON.stringify(since(before))}, analyses ${cold.analyses - analysesBefore}`,
    );
    cold.dispose();

    // Gate scenario A: inspection alone, cold first, then the same edits.
    clearPlaygroundItemCache();
    const checker = createChecker();
    before = snapshot();
    let start = now();
    inspect(checker, text, input.path);
    line('cold first inspection', `${ms(now() - start)}, ${JSON.stringify(since(before))}`);
    const editOffset = text.indexOf('"', text.search(/^fn /m)) + 1;
    if (editOffset < 1) throw new Error('The example has no string literal to edit');
    const alone: number[] = [];
    before = snapshot();
    for (let edit = 0; edit < edits; edit++) {
        start = now();
        inspect(checker, editAt(text, editOffset, edit), input.path);
        alone.push(now() - start);
    }
    const aloneStats = since(before);
    const aloneTotal = sum(alone);

    // Gate scenario B: the server connected, the same edits, then the inspection of each.
    clearPlaygroundItemCache();
    const connected = new Server();
    await connected.start(uri, text);
    inspect(createChecker(), text, input.path);
    let version = 1;
    const serverMs: number[] = [];
    const inspectMs: number[] = [];
    const analysesPerEdit: number[] = [];
    before = snapshot();
    for (let edit = 0; edit < edits; edit++) {
        const edited = editAt(text, editOffset, edit);
        version++;
        // In the page's order: inspection is sent 300 ms after the edit, and the language client
        // syncs the document after 500 ms.
        start = now();
        inspect(checker, edited, input.path);
        inspectMs.push(now() - start);
        const analysisBefore = connected.analysisMs;
        const analysesAt = connected.analyses;
        await connected.connection.sendNotification('textDocument/didChange', {
            textDocument: { uri, version },
            contentChanges: [{ text: edited }],
        });
        await connected.report(uri, version);
        serverMs.push(connected.analysisMs - analysisBefore);
        analysesPerEdit.push(connected.analyses - analysesAt);
    }
    const connectedStats = since(before);
    connected.dispose();

    const connectedTotal = sum(serverMs) + sum(inspectMs);
    line(
        'edit: inspection alone (median)',
        `${ms(median(alone))}, total ${ms(aloneTotal)}, ${JSON.stringify(aloneStats)}`,
    );
    line(
        'edit: server check (median)',
        `${ms(median(serverMs))}, analyses per edit ${analysesPerEdit.join(',')}`,
    );
    line('edit: inspection with server (median)', `${ms(median(inspectMs))}`);
    line(
        'edit: connected worker time (total)',
        `${ms(connectedTotal)}, ${JSON.stringify(connectedStats)}`,
    );
    const extra = (connectedTotal / aloneTotal - 1) * 100;
    line(
        'edit: extra worker time',
        `${extra.toFixed(1)}% (gate trips: ${extra > 25 ? 'yes' : 'no'})`,
    );
    return lines;
}

for (const input of inputs) {
    for (const line of await run(input)) console.log(line);
}
