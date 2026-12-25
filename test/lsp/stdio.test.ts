import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
    LSPErrorCodes,
    type DocumentSymbol,
    type Hover,
    type InitializeResult,
    type Location,
    type PublishDiagnosticsParams,
    type SymbolInformation,
} from 'vscode-languageserver';
import { LineIndex } from '../../src/language-service/documents.ts';

const launcher = fileURLToPath(new URL('../../cli/laminar', import.meta.url));
const documentUri = 'file:///virtual-laminar/calls.lm';
const positionAt = (text: string, offset: number) => new LineIndex(text).positionAt(offset);

type Message = {
    id?: number;
    method?: string;
    params?: unknown;
    result?: unknown;
    error?: { code: number; message: string };
};

function frame(message: Message): Buffer {
    const json = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
    return Buffer.concat([Buffer.from(`Content-Length: ${json.length}\r\n\r\n`), json]);
}

function server(args: string[] = ['lsp'], cwd?: string) {
    const child = spawn(launcher, args, { cwd, stdio: 'pipe' });
    const exit = once(child, 'close');
    const reports: PublishDiagnosticsParams[] = [];
    const messages: Message[] = [];
    const requests: Message[] = [];
    let configuration: unknown = null;
    let configurationDelay = 0;
    let stderr = '';
    let remainder = Buffer.alloc(0);
    let failure: Error | undefined;
    let nextId = 1;
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    const write = (...out: Message[]) => child.stdin.write(Buffer.concat(out.map(frame)));
    const notify = (method: string, params?: unknown) => write({ method, params });
    child.stdout.on('data', (chunk: Buffer) => {
        remainder = Buffer.concat([remainder, chunk]);
        try {
            while (true) {
                const boundary = remainder.indexOf('\r\n\r\n');
                if (boundary < 0) return;
                const header = remainder.subarray(0, boundary).toString();
                const match = /^Content-Length: (\d+)$/i.exec(header);
                if (!match) throw new Error(`Unexpected stdout header: ${header}`);
                const start = boundary + 4;
                const end = start + Number(match[1]);
                if (end > remainder.length) return;
                const message: Message = JSON.parse(remainder.subarray(start, end).toString());
                messages.push(message);
                if (message.method === 'textDocument/publishDiagnostics')
                    reports.push(message.params as PublishDiagnosticsParams);
                if (message.method !== undefined && message.id !== undefined) {
                    requests.push(message);
                    if (message.method === 'workspace/configuration') {
                        const reply = { id: message.id, result: [configuration] };
                        if (configurationDelay > 0)
                            setTimeout(() => write(reply), configurationDelay);
                        else write(reply);
                    }
                }
                remainder = remainder.subarray(end);
            }
        } catch (error) {
            failure = error as Error;
        }
    });
    async function waitFor<T>(find: () => T | undefined): Promise<T> {
        const deadline = Date.now() + 2500;
        while (Date.now() < deadline) {
            if (failure) throw failure;
            const value = find();
            if (value !== undefined) return value;
            if (child.exitCode !== null) throw new Error(`Server exited: ${stderr}`);
            await Bun.sleep(5);
        }
        throw new Error(
            `Timed out waiting for the server. Received: ${JSON.stringify(messages)}\n${stderr}`,
        );
    }
    const response = (id: number) =>
        waitFor(() =>
            messages.find((message) => message.id === id && typeof message.method !== 'string'),
        );
    async function request<T>(method: string, params?: unknown): Promise<T> {
        const id = nextId++;
        write({ id, method, params });
        const message = await response(id);
        if (message.error) throw new Error(JSON.stringify(message.error));
        return message.result as T;
    }
    return {
        reports,
        requests,
        write,
        notify,
        response,
        request,
        setConfiguration(value: unknown) {
            configuration = value;
        },
        async init(
            options: {
                rootUri?: string;
                rich?: boolean;
                initializationOptions?: unknown;
                configuration?: unknown;
                configurationDelay?: number;
                workspaceFolders?: boolean;
                versionedEdits?: boolean;
            } = {},
        ) {
            if (options.configuration !== undefined) configuration = options.configuration;
            configurationDelay = options.configurationDelay ?? 0;
            const capabilities: Record<string, unknown> = {};
            if (options.versionedEdits)
                capabilities.textDocument = { rename: { prepareSupport: true } };
            if (options.rich) {
                capabilities.textDocument = {
                    ...(options.versionedEdits && { rename: { prepareSupport: true } }),
                    hover: { contentFormat: ['markdown', 'plaintext'] },
                    documentSymbol: { hierarchicalDocumentSymbolSupport: true },
                    publishDiagnostics: {
                        relatedInformation: true,
                        versionSupport: true,
                    },
                };
            }
            if (
                options.configuration !== undefined ||
                options.workspaceFolders !== undefined ||
                options.versionedEdits
            ) {
                capabilities.workspace = {
                    configuration: options.configuration !== undefined,
                    workspaceFolders: options.workspaceFolders ?? false,
                    workspaceEdit: { documentChanges: options.versionedEdits ?? false },
                };
            }
            const result = await request<InitializeResult>('initialize', {
                processId: null,
                rootUri: options.rootUri ?? null,
                initializationOptions: options.initializationOptions,
                capabilities,
            });
            notify('initialized', {});
            return result.capabilities;
        },
        open(uri: string, text: string, version: number) {
            notify('textDocument/didOpen', {
                textDocument: { uri, version, text, languageId: 'laminar' },
            });
        },
        change(uri: string, text: string, version: number) {
            notify('textDocument/didChange', {
                textDocument: { uri, version },
                contentChanges: [{ text }],
            });
        },
        diagnostic(uri: string, version?: number, from = 0) {
            return waitFor(() =>
                reports
                    .slice(from)
                    .find((report) => report.uri === uri && report.version === version),
            );
        },
        latestDiagnostic(
            uri: string,
            version: number,
            matches: (report: PublishDiagnosticsParams) => boolean,
            from = 0,
        ) {
            return waitFor(() =>
                reports
                    .slice(from)
                    .findLast(
                        (report) =>
                            report.uri === uri && report.version === version && matches(report),
                    ),
            );
        },
        async shutdown() {
            expect(await request('shutdown')).toBeNull();
            await finish(0);
        },
        async stop() {
            await finish(1);
        },
        dispose: () => child.kill(),
    };

    async function finish(code: number): Promise<void> {
        notify('exit');
        expect((await exit)[0]).toBe(code);
        expect(failure).toBeUndefined();
        expect(remainder.length).toBe(0);
        expect(stderr).toBe('');
    }
}

test('launches through laminar lsp and serves UTF-16 symbols, forward calls and shadowing', async () => {
    const lsp = server();
    try {
        const capabilities = await lsp.init({ rich: true });
        expect(capabilities).toMatchObject({
            positionEncoding: 'utf-16',
            textDocumentSync: { openClose: true, change: 1, save: { includeText: false } },
            hoverProvider: true,
            definitionProvider: true,
            documentSymbolProvider: true,
        });
        expect(capabilities.completionProvider?.triggerCharacters).toEqual(['.']);
        expect(capabilities.renameProvider).toBeUndefined();

        const text = [
            'fn caller(a: Int) {',
            '    let first = later(a)',
            '    let a = true',
            '    (first, a)',
            '}',
            '/// A later definition',
            'fn later(a: Int) { a }',
            'test "🙂 label" { () }',
            '',
        ].join('\r\n');
        const textDocument = { uri: documentUri };
        lsp.open(documentUri, text, 1);
        expect((await lsp.diagnostic(documentUri, 1)).diagnostics).toEqual([]);

        const symbols = await lsp.request<DocumentSymbol[]>('textDocument/documentSymbol', {
            textDocument,
        });
        expect(symbols.map(({ name }) => name)).toEqual(['caller', 'later', '🙂 label']);
        expect(symbols[2]?.selectionRange).toEqual({
            start: { line: 7, character: 6 },
            end: { line: 7, character: 14 },
        });

        const location = async (offset: number) =>
            lsp.request<Location>('textDocument/definition', {
                textDocument,
                position: positionAt(text, offset),
            });
        expect((await location(text.indexOf('later(a)'))).range.start).toEqual({
            line: 6,
            character: 3,
        });
        expect((await location(text.indexOf('later(a)') + 'later('.length)).range.start).toEqual({
            line: 0,
            character: 10,
        });
        expect((await location(text.indexOf('first, a') + 'first, '.length)).range.start).toEqual({
            line: 2,
            character: 8,
        });

        const hover = await lsp.request<Hover>('textDocument/hover', {
            textDocument,
            position: { line: 1, character: 16 },
        });
        expect(hover.contents).toMatchObject({ kind: 'markdown' });
        expect(JSON.stringify(hover.contents)).toContain('Int');
        expect(JSON.stringify(hover.contents)).toContain('A later definition');
        await lsp.shutdown();
    } finally {
        lsp.dispose();
    }
});

test('debounces full edits, drops stale versions, cancels a request and clears on close', async () => {
    const lsp = server(['lsp', '--stdio']);
    const textDocument = { uri: documentUri };
    try {
        await lsp.init();
        lsp.open(documentUri, 'fn clean() { () }\n', 1);
        lsp.change(documentUri, 'fn intermediate() { longerMissing }\n', 2);
        const broken = 'fn current() { ("🙂", missing) }\nfn unfinished(\n';
        lsp.change(documentUri, broken, 3);
        lsp.change(documentUri, 'fn stale() { 0 }\n', 2);
        const report = await lsp.diagnostic(documentUri, 3);
        expect(lsp.reports.map(({ version }) => version)).toEqual([3]);
        expect(report.diagnostics.length).toBeGreaterThan(0);
        expect(report.diagnostics[0]).toMatchObject({ source: 'laminar', severity: 1 });
        const symbols = await lsp.request<SymbolInformation[]>('textDocument/documentSymbol', {
            textDocument,
        });
        expect(symbols.map(({ name }) => name)).toEqual(['current']);
        expect(symbols[0]?.location.uri).toBe(documentUri);

        lsp.write(
            {
                id: 40,
                method: 'textDocument/hover',
                params: { textDocument, position: { line: 0, character: 4 } },
            },
            { method: '$/cancelRequest', params: { id: 40 } },
        );
        expect((await lsp.response(40)).error?.code).toBe(LSPErrorCodes.RequestCancelled);

        const typeError = 'fn current() { ("🙂", missing) }\r\n';
        lsp.change(documentUri, typeError, 4);
        const typed = await lsp.diagnostic(documentUri, 4);
        expect(typed.diagnostics).toMatchObject([
            {
                code: 'unbound-name',
                range: {
                    start: positionAt(typeError, typeError.indexOf('missing')),
                    end: positionAt(typeError, typeError.indexOf('missing') + 'missing'.length),
                },
            },
        ]);

        lsp.change(documentUri, 'fn current() { ("🙂", 1) }\r\n', 5);
        const fixed = await lsp.diagnostic(documentUri, 5);
        expect(fixed.diagnostics).toEqual([]);
        const hover = await lsp.request<Hover>('textDocument/hover', {
            textDocument,
            position: { line: 0, character: 4 },
        });
        expect(hover.contents).toMatchObject({ kind: 'plaintext' });

        const beforeClose = lsp.reports.length;
        lsp.notify('textDocument/didClose', { textDocument });
        expect((await lsp.diagnostic(documentUri, 5, beforeClose)).diagnostics).toEqual([]);
        expect(await lsp.request('textDocument/documentSymbol', { textDocument })).toBeNull();
        await lsp.shutdown();
    } finally {
        lsp.dispose();
    }
});

test('reloads workspace configuration and unsaved imports across edits, close and restart', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-lsp-'));
    const imports = join(directory, 'a', 'helpers');
    const alternate = join(directory, 'b', 'helpers');
    mkdirSync(imports, { recursive: true });
    mkdirSync(alternate, { recursive: true });
    const disk = 'type Helper = {}\nimpl Helper { fn answer() { 42 } }\n';
    const unsaved = disk.replace('42', 'true');
    const pathname = join(imports, 'Helper.lm');
    writeFileSync(pathname, disk);
    writeFileSync(join(alternate, 'Helper.lm'), disk);
    const rootUri = pathToFileURL(directory).href;
    const mainUri = pathToFileURL(join(directory, 'app.lm')).href;
    const helperUri = pathToFileURL(pathname).href;
    const main =
        'app { pf: platform "laminar:default" }\nimport helpers/Helper\nfn main() { let n = Helper.answer() + 1\n    ()\n}\n';
    const launch = () => server(['lsp', '--stdio'], imports);
    const init = (lsp: ReturnType<typeof server>) =>
        lsp.init({ rootUri, rich: true, initializationOptions: { laminar: { sourceRoot: 'a' } } });
    const first = launch();
    let restarted: ReturnType<typeof server> | undefined;
    try {
        await init(first);
        first.open(mainUri, main, 1);
        expect((await first.diagnostic(mainUri, 1)).diagnostics).toEqual([]);
        const start = first.reports.length;
        first.open(helperUri, unsaved, 7);
        const report = await first.diagnostic(mainUri, 1, start);
        expect(report.diagnostics).toMatchObject([
            {
                code: 'type-mismatch',
                relatedInformation: [
                    { location: { uri: mainUri }, message: expect.stringContaining('Bool') },
                ],
            },
        ]);

        first.notify('textDocument/didSave', { textDocument: { uri: helperUri }, text: disk });
        expect((await first.diagnostic(mainUri, 1, first.reports.length)).diagnostics).toEqual(
            report.diagnostics,
        );

        first.notify('workspace/didChangeConfiguration', {
            settings: { laminar: { sourceRoot: 'b' } },
        });
        expect((await first.diagnostic(mainUri, 1, first.reports.length)).diagnostics).toEqual([]);
        first.notify('workspace/didChangeConfiguration', {
            settings: { laminar: { sourceRoot: 'a' } },
        });
        expect((await first.diagnostic(mainUri, 1, first.reports.length)).diagnostics).toEqual(
            report.diagnostics,
        );

        const beforeClose = first.reports.length;
        first.notify('textDocument/didClose', { textDocument: { uri: helperUri } });
        expect((await first.diagnostic(helperUri, 7, beforeClose)).diagnostics).toEqual([]);
        expect((await first.diagnostic(mainUri, 1, beforeClose)).diagnostics).toEqual([]);
        const jump = await first.request<Location>('textDocument/definition', {
            textDocument: { uri: mainUri },
            position: positionAt(main, main.indexOf('answer')),
        });
        expect(jump).toEqual({
            uri: pathToFileURL(realpathSync(pathname)).href,
            range: { start: { line: 1, character: 17 }, end: { line: 1, character: 23 } },
        });

        await first.shutdown();
        restarted = launch();
        await init(restarted);
        restarted.open(mainUri, main, 1);
        restarted.open(helperUri, unsaved, 7);
        expect((await restarted.diagnostic(mainUri, 1)).diagnostics).toEqual(report.diagnostics);
        await restarted.stop();
    } finally {
        first.dispose();
        restarted?.dispose();
        rmSync(directory, { recursive: true, force: true });
    }
});

test('pulls configuration on initialization and applies pushed configuration updates', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-lsp-pull-'));
    mkdirSync(join(directory, 'a', 'helpers'), { recursive: true });
    mkdirSync(join(directory, 'b', 'helpers'), { recursive: true });
    writeFileSync(
        join(directory, 'a', 'helpers', 'Helper.lm'),
        'type Helper = {}\nimpl Helper { fn answer() { true } }\n',
    );
    writeFileSync(
        join(directory, 'b', 'helpers', 'Helper.lm'),
        'type Helper = {}\nimpl Helper { fn answer() { 42 } }\n',
    );
    const rootUri = pathToFileURL(directory).href;
    const mainUri = pathToFileURL(join(directory, 'app.lm')).href;
    const main =
        'app { pf: platform "laminar:default" }\nimport helpers/Helper\nfn main() { let n = Helper.answer() + 1\n    ()\n}\n';
    const lsp = server();
    try {
        await lsp.init({
            rootUri,
            initializationOptions: { laminar: { sourceRoot: 'a' } },
            configuration: { sourceRoot: 'b' },
            configurationDelay: 50,
        });
        lsp.open(mainUri, main, 1);
        // This request races the still-pending configuration pull. It must wait for the pulled
        // settings rather than answering with the initialization options' import root or a
        // content-modified error.
        expect(
            await lsp.request<Location>('textDocument/definition', {
                textDocument: { uri: mainUri },
                position: positionAt(main, main.indexOf('answer')),
            }),
        ).toEqual({
            uri: pathToFileURL(realpathSync(join(directory, 'b', 'helpers', 'Helper.lm'))).href,
            range: { start: { line: 1, character: 17 }, end: { line: 1, character: 23 } },
        });
        expect(
            (await lsp.latestDiagnostic(mainUri, 1, (report) => report.diagnostics.length === 0))
                .diagnostics,
        ).toEqual([]);
        expect(lsp.requests.map(({ method }) => method)).toContain('workspace/configuration');

        const pulledStart = lsp.reports.length;
        lsp.setConfiguration({ sourceRoot: 'a' });
        lsp.notify('workspace/didChangeConfiguration', { settings: null });
        expect((await lsp.diagnostic(mainUri, 1, pulledStart)).diagnostics).toMatchObject([
            { code: 'type-mismatch' },
        ]);

        const pushedStart = lsp.reports.length;
        lsp.notify('workspace/didChangeConfiguration', {
            settings: { laminar: { sourceRoot: 'b' } },
        });
        expect((await lsp.diagnostic(mainUri, 1, pushedStart)).diagnostics).toEqual([]);

        const raceStart = lsp.reports.length;
        lsp.setConfiguration({ sourceRoot: 'b' });
        lsp.write(
            { method: 'workspace/didChangeConfiguration', params: { settings: null } },
            {
                method: 'workspace/didChangeConfiguration',
                params: { settings: { laminar: { sourceRoot: 'a' } } },
            },
        );
        expect((await lsp.diagnostic(mainUri, 1, raceStart)).diagnostics).toMatchObject([
            { code: 'type-mismatch' },
        ]);
        await lsp.shutdown();
    } finally {
        lsp.dispose();
        rmSync(directory, { recursive: true, force: true });
    }
});

test('serves partial completions, signatures, document references and versioned rename edits', async () => {
    const lsp = server();
    try {
        expect(await lsp.init({ versionedEdits: true })).toMatchObject({
            completionProvider: { triggerCharacters: ['.'] },
            signatureHelpProvider: { triggerCharacters: ['(', ','] },
            referencesProvider: true,
            documentHighlightProvider: true,
            renameProvider: { prepareProvider: true },
        });
        const textDocument = { uri: documentUri };
        const text =
            'pick :: (Int, Int) => Int\nfn pick(first, second) { first + second }\nfn user() { pick(1, 2) }\n';
        lsp.open(documentUri, text, 1);
        const position = positionAt(text, text.lastIndexOf('pick'));
        expect(
            await lsp.request('textDocument/prepareRename', { textDocument, position }),
        ).toMatchObject({ placeholder: 'pick' });
        expect(
            (
                await lsp.request<Location[]>('textDocument/references', {
                    textDocument,
                    position,
                    context: { includeDeclaration: true },
                })
            ).map(({ range }) => range.start.line),
        ).toEqual([0, 1, 2]);
        expect(
            await lsp.request('textDocument/documentHighlight', { textDocument, position }),
        ).toHaveLength(3);
        expect(
            await lsp.request('textDocument/rename', {
                textDocument,
                position,
                newName: 'select',
            }),
        ).toMatchObject({
            documentChanges: [
                {
                    textDocument: { uri: documentUri, version: 1 },
                    edits: [{ newText: 'select' }, { newText: 'select' }, { newText: 'select' }],
                },
            ],
        });
        const typed = text + 'fn typing() { pick(user(), ';
        lsp.change(documentUri, typed, 2);
        expect(
            await lsp.request('textDocument/signatureHelp', {
                textDocument,
                position: positionAt(typed, typed.length),
            }),
        ).toMatchObject({ activeParameter: 1 });
        const field = text + 'fn typing() {\n  let record = {alpha: 1, beta: 2}\n  record.al';
        lsp.change(documentUri, field, 3);
        expect(
            await lsp.request('textDocument/completion', {
                textDocument,
                position: positionAt(field, field.length),
            }),
        ).toMatchObject([{ label: 'alpha' }]);
        await lsp.shutdown();
    } finally {
        lsp.dispose();
    }
});
