import { compileLeanSource, MemoryModuleHost } from '../../src/compiler-core.ts';

// Give the real sources stable module identities so the handwritten proof works in any checkout.
const sources = new Map(
    await Promise.all(
        ['/examples/state/seq-proof.lm', '/examples/state/Item.lm', '/lib/state/Seq.lm'].map(
            async (path) =>
                [path, await Bun.file(new URL(`../..${path}`, import.meta.url)).text()] as const,
        ),
    ),
);
const path = '/examples/state/seq-proof.lm';
const code = compileLeanSource(sources.get(path)!, 'applySeq', {
    host: new MemoryModuleHost(Object.fromEntries(sources)),
    source: { id: path, path },
});
process.stdout.write(code);
