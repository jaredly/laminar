// What the browser's language server adds to LSP. The page imports this without the server.
import type { VirtualProject } from '../language-service/virtual-project.ts';
import type { Highlight } from '../language-service/highlights.ts';

/**
 * Request: the text of a file that the open document's project loads but that is not open, for a
 * read-only view of a definition in a bundled module.
 */
export const documentContentMethod = 'laminar/documentContent';
export type DocumentContentParams = { uri: string };
export type DocumentContentResult = { text: string } | null;

/**
 * Notification, sent before `textDocument/didOpen`: the picker example a document starts as, so
 * that its precompiled items are fetched before it is analyzed. It never changes what is found.
 */
export const exampleMethod = 'laminar/example';
export type ExampleParams = { uri: string; example?: string };

/** Replace the project snapshot, including edits that are no longer open. */
export const projectMethod = 'laminar/project';
export type ProjectParams = { project: VirtualProject };

export const highlightsMethod = 'laminar/highlights';
export type HighlightsParams = {
    uri: string;
    version: number;
    source: string;
    highlights: Highlight[];
};
