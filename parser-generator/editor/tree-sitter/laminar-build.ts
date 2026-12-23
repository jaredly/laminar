// Test support: build the generated Laminar grammar to wasm and load it with web-tree-sitter.
// The generated files go to node_modules/.cache/laminar-tree-sitter/<name>-input, and harness.ts
// caches the build while they are unchanged.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Query } from 'web-tree-sitter';
import laminarEditor from '../../../src/frontend/laminar-editor.ts';
import { loadParser } from './harness.ts';
import { generatedFiles, generatedQueries } from './make.ts';
import type { EditorMetadata, EmitOptions } from './emit.ts';

const root = join(import.meta.dir, '..', '..', '..');
export const laminarCstPath = join(root, 'src', 'frontend', 'laminar.cst');

/** Generate the files for a grammar (default: Laminar) and load the built parser. */
export async function loadGenerated(
    options: {
        name?: string;
        meta?: EditorMetadata;
        cst?: string;
        emit?: EmitOptions;
        /** Change the text of grammar.js before it is built, for a measurement. */
        edit?: (grammarJs: string) => string;
    } = {},
) {
    const name = options.name ?? 'laminar-full';
    const dir = join(root, 'node_modules', '.cache', 'laminar-tree-sitter', `${name}-input`);
    const files = generatedFiles(
        options.cst ?? readFileSync(laminarCstPath, 'utf8'),
        options.meta ?? laminarEditor,
        options.emit,
    );
    if (options.edit) files['grammar.js'] = options.edit(files['grammar.js']);
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), text);
    }
    return loadParser({
        name,
        grammar: join(dir, 'grammar.js'),
        sources: [join(dir, 'src', 'scanner.c'), join(dir, 'src', 'ops.h')],
    });
}

/** The Laminar parser and its `highlights.scm`, compiled against it. */
export async function loadHighlights() {
    const { parser, language } = await loadGenerated();
    const queries = generatedQueries(readFileSync(laminarCstPath, 'utf8'), laminarEditor);
    return { parser, query: new Query(language, queries['highlights.scm']) };
}
