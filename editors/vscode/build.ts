import { join } from 'node:path';
import { buildLspServer } from '../../scripts/build-lsp.ts';

const outDir = join(import.meta.dir, 'dist');

await Bun.build({
    entrypoints: [join(import.meta.dir, 'extension.cjs')],
    target: 'node',
    format: 'cjs',
    external: ['vscode'],
    outdir: outDir,
    naming: 'extension.cjs',
});

await buildLspServer(join(outDir, 'server'));
