// The language server over a `MessagePort`: the shared handlers with the virtual project adapter
// behind them. It runs in the playground's checker worker, so it must not reach `node:*`.
import {
    BrowserMessageReader,
    BrowserMessageWriter,
    createConnection,
} from 'vscode-languageserver/browser.js';
import type { CompileSession } from '../cache-types.ts';
import {
    analyzeVirtualDocument,
    virtualPath,
    virtualUri,
    type VirtualAnalysisOptions,
} from '../language-service/virtual-project.ts';
import {
    documentContentMethod,
    exampleMethod,
    type DocumentContentParams,
    type DocumentContentResult,
    type ExampleParams,
} from './browser-protocol.ts';
import { registerLanguageServer } from './server.ts';

export type LanguageServerHooks = {
    platformHost?: VirtualAnalysisOptions['platformHost'];
    /** Fetch what an analysis of the document at a virtual path will read. Must not reject. */
    prepare?(path: string, example: string | undefined): Promise<void>;
    /** Run one analysis of that document, for a host that notes what it reads. */
    record?<Result>(path: string, analyze: () => Result): Result;
};

/**
 * Serve one client on `port`, checking with `session`. Documents are the virtual tree's
 * (`virtualUri`). `dispose` ends the connection and closes the port.
 */
export function serveLanguageServer(
    port: MessagePort,
    session: CompileSession,
    hooks: LanguageServerHooks = {},
): { dispose(): void } {
    const connection = createConnection(
        new BrowserMessageReader(port),
        new BrowserMessageWriter(port),
    );
    const examples = new Map<string, string>();
    const documentKey = (uri: string) => {
        const path = virtualPath(uri);
        return path === undefined ? undefined : virtualUri(path);
    };
    const server = registerLanguageServer(connection, {
        documentKey,
        uriFor: virtualUri,
        workspaceRoot: () => undefined,
        async prepare(uri) {
            const path = virtualPath(uri)!;
            await hooks.prepare?.(path, examples.get(path));
        },
        analyze(document, _overlays, settings) {
            const analyze = () =>
                analyzeVirtualDocument(document, {
                    session,
                    platformHost: hooks.platformHost,
                    pure: settings.pure,
                    defaultPlatform: settings.defaultPlatform,
                    configurationRevision: settings.revision,
                });
            return hooks.record ? hooks.record(virtualPath(document.uri)!, analyze) : analyze();
        },
        logError: (context, error) =>
            console.error(`Laminar language server error (${context})`, error),
    });
    connection.onNotification(exampleMethod, ({ uri, example }: ExampleParams) => {
        const path = virtualPath(uri);
        if (path === undefined) return;
        if (example === undefined) examples.delete(path);
        else examples.set(path, example);
    });
    connection.onRequest(
        documentContentMethod,
        async ({ uri }: DocumentContentParams, token): Promise<DocumentContentResult> => {
            const text = await server.documentContent(uri, token);
            return text === null ? null : { text };
        },
    );
    connection.listen();
    return {
        dispose() {
            server.stop();
            connection.dispose();
            port.close();
        },
    };
}
