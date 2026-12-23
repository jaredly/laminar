import { join } from 'node:path';
import { loadParser } from '../../parser-generator/editor/tree-sitter/harness.ts';

const cache = join(import.meta.dir, '..', '..', 'node_modules', '.cache', 'laminar-tree-sitter');

/** The wasm build of the lowered slice (run slice.ts first, with --consuming for the variant). */
export const loadSlice = (consuming = process.argv.includes('--consuming')) => {
    const dir = join(cache, consuming ? 'slice-consuming' : 'slice');
    return loadParser({
        name: consuming ? 'slice-consuming-build' : 'slice-build',
        grammar: join(dir, 'grammar.js'),
        sources: [join(dir, 'src', 'scanner.c'), join(dir, 'src', 'ops.h')],
    });
};
