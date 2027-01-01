// The same fixtures through the two transports of the language server: the stdio server
// (`laminar lsp --stdio`, a child process) and the browser server (`serveLanguageServer`, in
// process over a `MessageChannel`, with the playground's session and browser platforms). The
// answers must agree after normalizing URIs. A difference is a bug to fix, not one to filter out.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
    createProtocolConnection as stdioConnection,
    StreamMessageReader,
    StreamMessageWriter,
    type Hover,
    type InitializeResult,
    type Range,
} from 'vscode-languageserver/node.js';
import {
    BrowserMessageReader,
    BrowserMessageWriter,
    createProtocolConnection as browserConnection,
    type ProtocolConnection,
} from 'vscode-languageserver/browser.js';
import { LineIndex } from '../../src/language-service/documents.ts';
import { virtualUri } from '../../src/language-service/virtual-project.ts';
import { serveLanguageServer } from '../../src/lsp/browser.ts';
import { browserPlatform } from '../../web/browser-platforms.ts';
import '../../web/bundled-platform-files.ts';
import { playgroundSession } from '../../web/platform.ts';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const cli = fileURLToPath(new URL('../../cli/laminar.ts', import.meta.url));
const openTimeoutMs = 40_000;

type Fixture = {
    name: string;
    /** The real file the stdio server opens, or undefined for in-memory source. */
    file?: string;
    text: string;
    /** The stdio document's URI. */
    stdioUri: string;
    /** The browser document's virtual path. A bundled example is mirrored to its playground path. */
    browserPath: string;
    pure: boolean;
    hover: number;
    completion: number;
    definition: number;
};

const defaultSource = [
    '/// Adds two numbers',
    'fn add(first: Int, second: Int) { first + second }',
    'fn main() {',
    '    let total = add(1, 2)',
    '    Console.print("${total}")',
    '}',
    '',
].join('\n');

const pureFile = 'examples/pure/2-little-lens.lm';
const bundledFile = 'examples/platforms/tea-ui/apps/counter/main.lm';
const pureText = readFileSync(`${repo}/${pureFile}`, 'utf8');
const bundledText = readFileSync(`${repo}/${bundledFile}`, 'utf8');

const fixtures: Fixture[] = [
    {
        name: 'default platform document',
        text: defaultSource,
        stdioUri: 'file:///virtual-laminar/calls.lm',
        browserPath: '/playground/main.lm',
        pure: false,
        hover: defaultSource.indexOf('add(1') + 1,
        completion: defaultSource.indexOf('total}') + 2,
        definition: defaultSource.indexOf('print(') + 1,
    },
    {
        name: 'pure document',
        file: pureFile,
        text: pureText,
        stdioUri: pathUri(pureFile),
        browserPath: '/playground/main.lm',
        pure: true,
        hover: pureText.indexOf('inc(~x)') + 1,
        completion: pureText.indexOf('    x\n}') + 5,
        definition: pureText.indexOf('inc(~x)') + 1,
    },
    {
        name: 'bundled platform example (tea-ui counter)',
        file: bundledFile,
        text: bundledText,
        stdioUri: pathUri(bundledFile),
        browserPath: '/playground/platforms/tea-ui/apps/counter/main.lm',
        pure: false,
        hover: bundledText.indexOf('Column') + 1,
        completion: bundledText.indexOf('model.count * 2') + 'model.'.length,
        definition: bundledText.indexOf('Node.Column') + 5,
    },
];

function pathUri(relative: string): string {
    return pathToFileURL(join(repo, relative)).href;
}

/**
 * A comparable name for a file. A bundled file compares by its path under `platforms/`, which is
 * the same in both transports; anything else by its base name. The open document itself is named
 * `self`, whichever URI each transport gives it.
 */
function normalizeFile(uri: string, open: string): string {
    if (uri === open) return 'self';
    const decoded = decodeURIComponent(uri);
    const at = decoded.indexOf('/platforms/');
    return at >= 0 ? decoded.slice(at + 1) : decoded.slice(decoded.lastIndexOf('/') + 1);
}

type Answers = {
    diagnostics: { severity?: number; code: string; message: string; range: Range }[];
    hover: string;
    completion: string[];
    definition: { file: string; range: Range } | null;
};

type Transport = { connection: ProtocolConnection; close(): void };

/** The stdio server, as the editor starts it. */
function startStdio(): Transport {
    const child = spawn(process.execPath, [cli, 'lsp', '--stdio'], { cwd: repo, stdio: 'pipe' });
    child.stderr?.resume();
    const connection = stdioConnection(
        new StreamMessageReader(child.stdout!),
        new StreamMessageWriter(child.stdin!),
    );
    connection.listen();
    return {
        connection,
        close() {
            connection.dispose();
            child.kill();
        },
    };
}

/** The browser server, in process, as the checker worker runs it. */
function startBrowser(): Transport {
    const { port1, port2 } = new MessageChannel();
    const server = serveLanguageServer(port1, playgroundSession, { platformHost: browserPlatform });
    const connection = browserConnection(
        new BrowserMessageReader(port2),
        new BrowserMessageWriter(port2),
    );
    connection.listen();
    return {
        connection,
        close() {
            connection.dispose();
            server.dispose();
            port2.close();
        },
    };
}

type Report = { uri: string; version?: number; diagnostics: Answers['diagnostics'] };

/** Run one fixture through one transport and collect its answers. */
async function answer(transport: Transport, fixture: Fixture, uri: string): Promise<Answers> {
    const { connection } = transport;
    const reports: Report[] = [];
    connection.onNotification('textDocument/publishDiagnostics', (params: Report) =>
        reports.push(params),
    );
    const initialized: InitializeResult = await connection.sendRequest('initialize', {
        processId: null,
        rootUri: null,
        initializationOptions: { pure: fixture.pure, defaultPlatform: true },
        capabilities: {
            textDocument: {
                hover: { contentFormat: ['markdown', 'plaintext'] },
                publishDiagnostics: { relatedInformation: true, versionSupport: true },
            },
        },
    });
    expect(initialized.capabilities.hoverProvider).toBeTruthy();
    await connection.sendNotification('initialized', {});

    const before = reports.length;
    await connection.sendNotification('textDocument/didOpen', {
        textDocument: { uri, version: 1, text: fixture.text, languageId: 'laminar' },
    });
    const report = await waitFor(() => reports.slice(before).find((r) => r.uri === uri));
    const position = new LineIndex(fixture.text);
    const at = (offset: number) => ({
        textDocument: { uri },
        position: position.positionAt(offset),
    });

    const hover: Hover | null = await connection.sendRequest(
        'textDocument/hover',
        at(fixture.hover),
    );
    const items = await connection.sendRequest<unknown>(
        'textDocument/completion',
        at(fixture.completion),
    );
    const list = Array.isArray(items)
        ? items
        : ((items as { items?: unknown[] } | null)?.items ?? []);
    const definition: unknown = await connection.sendRequest(
        'textDocument/definition',
        at(fixture.definition),
    );
    const location = (Array.isArray(definition) ? definition[0] : definition) as
        | { uri: string; range: Range }
        | null
        | undefined;

    await connection.sendNotification('textDocument/didClose', { textDocument: { uri } });
    return {
        diagnostics: report.diagnostics
            .map((d) => ({
                severity: d.severity,
                code: String((d as { code?: unknown }).code),
                message: d.message,
                range: d.range,
            }))
            .sort(
                (a, b) =>
                    a.range.start.line - b.range.start.line ||
                    a.range.start.character - b.range.start.character,
            ),
        hover: hoverText(hover),
        completion: [...new Set(list.map((item) => (item as { label: string }).label))].sort(),
        definition: location
            ? { file: normalizeFile(location.uri, uri), range: location.range }
            : null,
    };
}

function hoverText(hover: Hover | null): string {
    if (!hover) return '';
    const contents = hover.contents;
    if (typeof contents === 'string') return contents.trim();
    if (Array.isArray(contents))
        return contents
            .map((part) => (typeof part === 'string' ? part : part.value))
            .join('\n')
            .trim();
    return contents.value.trim();
}

async function waitFor<T>(find: () => T | undefined): Promise<T> {
    const deadline = Date.now() + openTimeoutMs;
    for (;;) {
        const found = find();
        if (found !== undefined) return found;
        if (Date.now() > deadline) throw new Error('Timed out waiting for diagnostics');
        await Bun.sleep(5);
    }
}

describe('stdio and browser language servers agree', () => {
    const open: Transport[] = [];
    afterAll(() => open.forEach((transport) => transport.close()));

    for (const fixture of fixtures) {
        test(
            fixture.name,
            async () => {
                const stdio = startStdio();
                const browser = startBrowser();
                open.push(stdio, browser);
                const stdioAnswers = await answer(stdio, fixture, fixture.stdioUri);
                const browserAnswers = await answer(
                    browser,
                    fixture,
                    virtualUri(fixture.browserPath),
                );
                expect(browserAnswers).toEqual(stdioAnswers);
            },
            120_000,
        );
    }
});
