import { isAbsolute, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createConnection } from 'vscode-languageserver/node.js';
import { ItemCache, sessionOf } from '../item-cache.ts';
import {
    analyzeFileDocument,
    createFileAnalysisState,
    fileDocumentPath,
    invalidateFileAnalysisState,
} from '../language-service/filesystem.ts';
import { registerLanguageServer } from './server.ts';

export function runStdio(): Promise<never> {
    const connection = createConnection(process.stdin, process.stdout);
    const session = sessionOf(new ItemCache());
    const analysisState = createFileAnalysisState();
    registerLanguageServer(connection, {
        documentKey(uri) {
            const path = fileDocumentPath(uri);
            return path === undefined ? undefined : pathToFileURL(path).href;
        },
        uriFor: (path) => pathToFileURL(path).href,
        workspaceRoot(uri, folders) {
            const path = fileDocumentPath(uri);
            if (!path) return undefined;
            let root: string | undefined;
            for (const folder of folders) {
                const directory = fileDocumentPath(folder);
                if (!directory) continue;
                const child = relative(directory, path);
                if (child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child)) continue;
                if (!root || directory.length > root.length) root = directory;
            }
            return root;
        },
        analyze: (document, overlays, settings) =>
            analyzeFileDocument(document, overlays, settings, session, analysisState),
        invalidateFiles: (uris) => {
            for (const uri of uris) {
                const path = fileDocumentPath(uri);
                if (path) invalidateFileAnalysisState(analysisState, path);
            }
        },
        logError: (context, error) =>
            console.error(`Laminar language server error (${context})`, error),
    });
    connection.listen();
    // The stdio connection owns the process exit code, including exit without shutdown.
    return new Promise(() => {});
}
