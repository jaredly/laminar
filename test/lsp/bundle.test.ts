import { expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type {
    DocumentSymbol,
    Hover,
    InitializeResult,
    Location,
    PublishDiagnosticsParams,
    SemanticTokens,
    TextEdit,
} from 'vscode-languageserver';
import { LAUNCHER_NAME } from '../../scripts/build-lsp.ts';
import { LineIndex } from '../../src/language-service/documents.ts';

type Message = {
    id?: number;
    method?: string;
    params?: unknown;
    result?: unknown;
    error?: { code: number; message: string };
};

const frame = (message: Message) => {
    const json = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
    return Buffer.concat([Buffer.from(`Content-Length: ${json.length}\r\n\r\n`), json]);
};

/** Spawn the launcher under Node and speak framed JSON-RPC over its stdio. */
function nodeServer(launcher: string, cwd: string) {
    // The launcher has a `#!/usr/bin/env node` shebang and an executable bit. Spawn it directly
    // where the kernel honors shebangs so the test runs the same path an editor does.
    const direct = process.platform !== 'win32';
    const child = spawn(direct ? launcher : 'node', direct ? ['--stdio'] : [launcher, '--stdio'], {
        cwd,
        stdio: 'pipe',
    });
    const exit = once(child, 'close');
    const messages: Message[] = [];
    const reports: PublishDiagnosticsParams[] = [];
    let stdout = '';
    let stderr = '';
    let remainder = Buffer.alloc(0);
    let failure: Error | undefined;
    let nextId = 1;
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    const write = (...out: Message[]) => child.stdin.write(Buffer.concat(out.map(frame)));
    const notify = (method: string, params?: unknown) => write({ method, params });
    child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('latin1');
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
                const message: Message = JSON.parse(remainder.subarray(start, end).toString());
                messages.push(message);
                if (message.method === 'textDocument/publishDiagnostics')
                    reports.push(message.params as PublishDiagnosticsParams);
                remainder = remainder.subarray(end);
            }
        } catch (error) {
            failure = error as Error;
        }
    });
    async function waitFor<T>(find: () => T | undefined, what: string): Promise<T> {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
            if (failure) throw failure;
            const value = find();
            if (value !== undefined) return value;
            if (child.exitCode !== null)
                throw new Error(`Server exited before ${what}: ${stderr || stdout}`);
            await Bun.sleep(5);
        }
        throw new Error(`Timed out waiting for ${what}. Received: ${stdout}\nstderr: ${stderr}`);
    }
    async function request<T>(method: string, params?: unknown): Promise<T> {
        const id = nextId++;
        write({ id, method, params });
        const message = await waitFor(
            () => messages.find((one) => one.id === id && one.method === undefined),
            `${method} response`,
        );
        if (message.error) throw new Error(JSON.stringify(message.error));
        return message.result as T;
    }
    return {
        request,
        notify,
        async initialize(): Promise<InitializeResult['capabilities']> {
            const result = await request<InitializeResult>('initialize', {
                processId: null,
                rootUri: pathToFileURL(cwd).href,
                capabilities: {
                    textDocument: {
                        hover: { contentFormat: ['markdown', 'plaintext'] },
                        documentSymbol: { hierarchicalDocumentSymbolSupport: true },
                    },
                },
            });
            notify('initialized', {});
            return result.capabilities;
        },
        open(uri: string, text: string, version: number) {
            notify('textDocument/didOpen', {
                textDocument: { uri, version, text, languageId: 'laminar' },
            });
        },
        diagnostic(uri: string, version: number) {
            return waitFor(
                () => reports.find((report) => report.uri === uri && report.version === version),
                `diagnostics for ${uri} version ${version}`,
            );
        },
        async shutdown() {
            expect(await request('shutdown', null)).toBeNull();
            notify('exit', null);
            expect((await exit)[0]).toBe(0);
            expect(failure).toBeUndefined();
            expect(remainder.length).toBe(0);
            expect(stderr).toBe('');
        },
        dispose: () => child.kill(),
    };
}

test('the bundled Node launcher serves protocol features with clean stdout and exit', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-lsp-bundle-'));
    const workspace = join(directory, 'workspace');
    mkdirSync(workspace);
    const outDir = join(directory, 'lsp');
    const script = fileURLToPath(new URL('../../scripts/build-lsp.ts', import.meta.url));
    const built = spawnSync(process.execPath, [script, '--out-dir', outDir], {
        encoding: 'utf8',
    });
    expect(built.stderr).toBe('');
    expect(built.status).toBe(0);
    const launcher = join(outDir, LAUNCHER_NAME);
    expect(statSync(launcher).mode & 0o111).not.toBe(0);
    const server = nodeServer(launcher, workspace);
    try {
        const capabilities = await server.initialize();
        expect(capabilities).toMatchObject({
            positionEncoding: 'utf-16',
            hoverProvider: true,
            definitionProvider: true,
            semanticTokensProvider: { full: true },
            inlayHintProvider: true,
            codeActionProvider: true,
            documentFormattingProvider: true,
        });

        const text = [
            '/// Adds two numbers',
            'fn  add( first: Int, second: Int ) {',
            '    let sum = first + second',
            '    sum',
            '}',
            'fn main() {',
            '    let value = add( 1, 2 )',
            '    value',
            '}',
            '',
        ].join('\n');
        const path = join(workspace, 'main.lm');
        writeFileSync(path, text);
        const uri = pathToFileURL(path).href;
        const textDocument = { uri };
        const lines = new LineIndex(text);
        const position = (offset: number) => lines.positionAt(offset);

        server.open(uri, text, 1);
        expect((await server.diagnostic(uri, 1)).diagnostics).toEqual([]);

        const symbols = await server.request<DocumentSymbol[]>('textDocument/documentSymbol', {
            textDocument,
        });
        expect(symbols.map(({ name }) => name)).toEqual(['add', 'main']);

        const callOffset = text.lastIndexOf('add(') + 1;
        const hover = await server.request<Hover>('textDocument/hover', {
            textDocument,
            position: position(callOffset),
        });
        expect(JSON.stringify(hover.contents)).toContain('Adds two numbers');
        expect(JSON.stringify(hover.contents)).toContain('Int');

        const definition = await server.request<Location>('textDocument/definition', {
            textDocument,
            position: position(callOffset),
        });
        expect(definition).toEqual({
            uri,
            range: { start: position(text.indexOf('fn  add') + 4), end: { line: 1, character: 7 } },
        });

        const tokens = await server.request<SemanticTokens>('textDocument/semanticTokens/full', {
            textDocument,
        });
        expect(tokens.data.length).toBeGreaterThan(0);
        expect(tokens.data.length % 5).toBe(0);

        const edits = await server.request<TextEdit[] | null>('textDocument/formatting', {
            textDocument,
            options: { tabSize: 4, insertSpaces: true },
        });
        expect(edits).toHaveLength(1);
        expect(edits![0]!.newText).toContain('/// Adds two numbers');
        expect(edits![0]!.newText).toContain('fn add(first: Int, second: Int) {');
        expect(edits![0]!.newText).toContain('let value = add(1, 2)');

        await server.shutdown();
    } finally {
        server.dispose();
        rmSync(directory, { recursive: true, force: true });
    }
}, 20_000);
