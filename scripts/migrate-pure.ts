// bun scripts/migrate-pure.ts [--pragma-only] file.lm ...
// With no paths, read an extracted program from stdin and write to stdout.
import { readFileSync, writeFileSync } from 'node:fs';
import { declaredMode } from '../src/frontend/mode.ts';
import { rewritePure } from '../src/frontend/pure.ts';
import { parseSource } from '../src/parse.ts';

export function migratePure(source: string, { pragmaOnly = false, pragma = true } = {}) {
    const mode = declaredMode(source);
    if (mode === 'dual' || typeof mode === 'object') return source;

    if (!pragmaOnly) {
        // Keep malformed items intact in parser fixtures. Imports are legal in the destination.
        const items = parseSource(source).items.flatMap((p) =>
            p.kind === 'valid' ? [p.value] : [],
        );
        const { binderOffsets, diagnostics } = rewritePure(items);
        // Mixed files (e.g. flow.test.lm) may already spell some binders with mut.
        for (const d of diagnostics) {
            if (d.message.startsWith('`mut`')) binderOffsets.delete(d.loc);
        }
        for (const offset of [...binderOffsets].sort((a, b) => b - a)) {
            // The grammar has no mut form for a ...rest pattern.
            if (source.startsWith('...', offset)) continue;
            source = source.slice(0, offset) + 'mut ' + source.slice(offset);
        }
    }
    if (mode === 'pure') return source.replace(/^(\s*\/\/\s*laminar:\s*)pure(?=\s*$)/m, '$1dual');
    if (!pragma) return source;
    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    return '// laminar: dual' + newline + source;
}

if (import.meta.main) {
    const paths = process.argv.slice(2);
    const pragmaOnly = paths[0] === '--pragma-only';
    if (pragmaOnly) paths.shift();
    if (!paths.length) process.stdout.write(migratePure(readFileSync(0, 'utf8'), { pragmaOnly }));
    for (const path of paths) {
        const source = readFileSync(path, 'utf8');
        const result = migratePure(source, { pragmaOnly });
        if (result !== source) writeFileSync(path, result);
    }
}
