// Precompile the playground's examples (docs/done/aggressive-caching.md, Phase 7): check every
// picker example once, as the checker worker does when it is selected, and write what the checks
// stored as immutable, content-addressed chunks under `dist/web/cache/`, with an index from each
// example to the chunks it reads. Run before `vite build` by `bun run web:build`.
//
//   bun scripts/precompile-examples.ts [--out dist/web/cache] [--only <regex>] [--no-budget]
//
// What goes in a chunk: every example is checked against its own fresh `ItemCache` whose backing
// is one store shared by all of them, so what two examples have in common (the platform, the
// schema unit, the prelude) is checked once and stored once, under its key. The keys each example
// read are recorded, and the items are grouped by the exact set of examples that read them: one
// chunk per set. An example then fetches a handful of chunks (a shared one, its own), and a unit
// the examples share is fetched once for all of them. The output depends only on the sources and
// the order examples are checked in (sorted), so equal inputs give equal bytes.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import '../web/bundled-platform-files.ts';
import type { PlaygroundExample } from '../web/example-catalog.ts';
import { checkPlaygroundSource } from '../web/platform.ts';
import { contentDigest } from '../src/compiler-sources.ts';
import { compilerVersionOf } from '../src/compiler-version.ts';
import { sessionOf, ItemCache, type ItemBacking } from '../src/item-cache.ts';
import type { EncodedItem } from '../src/cache/item-codec.ts';
import {
    chunkName,
    PREBUILT_FORMAT,
    PREBUILT_INDEX,
    type PrebuiltChunk,
    type PrebuiltIndex,
} from '../src/cache/prebuilt-items.ts';
import { pickerCatalog } from './checked-examples.ts';

/**
 * What the build may not exceed. A visitor fetches only the chunks of the example they open, so the
 * per-example limits are the ones that matter to them. The total is loose on purpose: it catches a
 * runaway cache, not the examples growing (about 6.3 MiB of gzip for 123 examples).
 */
export type Budget = {
    /** Every chunk, gzipped, summed. */
    totalGzipBytes: number;
    /** The largest single chunk, gzipped: the most a one-example fetch is made to wait for. */
    largestChunkGzipBytes: number;
    /** The most chunks one example reads. */
    chunksPerExample: number;
};

export const DEFAULT_BUDGET: Budget = {
    totalGzipBytes: 12 * 1024 * 1024,
    largestChunkGzipBytes: 1536 * 1024,
    chunksPerExample: 12,
};

export type ChunkReport = {
    name: string;
    items: number;
    bytes: number;
    gzipBytes: number;
    /** How many examples read it. */
    examples: number;
};

export type Precompiled = {
    index: PrebuiltIndex;
    /** File name (below the cache directory) to text: every chunk and the index. */
    files: Map<string, string>;
    chunks: ChunkReport[];
    /** Examples whose check threw, with why. Their stored items are still kept. */
    failures: { id: string; message: string }[];
    /** Keys stored by two examples with different bytes (the first is kept). */
    conflicts: number;
    totalBytes: number;
    totalGzipBytes: number;
};

export type PrecompileOptions = {
    /** The compiler version the playground bundle is built with: it keys every item. */
    version: string;
    catalog: Record<string, PlaygroundExample>;
    /** Check only the examples this accepts (tests). */
    include?: (id: string) => boolean;
};

const gzipSize = (text: string) => gzipSync(text, { level: 9 }).length;

/** The version the playground bundle is built with: `vite.config.ts` defines the same one. */
export const bundleVersion = (): string => compilerVersionOf(contentDigest());

export function precompileExamples({ version, catalog, include }: PrecompileOptions): Precompiled {
    // Items by key as the codec writes them, first writer wins; and the text they serialize to.
    const store = new Map<string, { item: EncodedItem; text: string }>();
    let conflicts = 0;
    const failures: { id: string; message: string }[] = [];
    const reads = new Map<string, Set<string>>();
    for (const id of Object.keys(catalog).sort()) {
        if (include && !include(id)) continue;
        const example = catalog[id]!;
        const keys = new Set<string>();
        const backing: ItemBacking = {
            get(key) {
                const found = store.get(key);
                if (found) keys.add(key);
                return found?.item;
            },
            set(key, item) {
                const text = JSON.stringify(item);
                const found = store.get(key);
                if (!found) store.set(key, { item, text });
                else if (found.text !== text) conflicts++;
                keys.add(key);
            },
        };
        const itemCache = new ItemCache({ version, backing });
        try {
            // What selecting the example asks of the worker: a deferred check of its document.
            checkPlaygroundSource(example.source, {
                typeErrors: 'defer',
                path: example.path,
                pure: example.pure,
                session: sessionOf(itemCache),
            });
        } catch (error) {
            failures.push({
                id,
                message: (error instanceof Error ? error.message : String(error)).split('\n')[0]!,
            });
        }
        reads.set(id, keys);
    }

    // Keep each set of readers together, splitting only groups that exceed the fetch budget.
    const readers = new Map<string, string[]>();
    for (const [id, keys] of reads)
        for (const key of keys) {
            const list = readers.get(key);
            if (list) list.push(id);
            else readers.set(key, [id]);
        }
    const groups = new Map<string, string[]>();
    for (const [key, ids] of readers) {
        const signature = ids.join('\0');
        const group = groups.get(signature);
        if (group) group.push(key);
        else groups.set(signature, [key]);
    }

    const files = new Map<string, string>();
    const chunks: ChunkReport[] = [];
    const chunkOf = new Map<string, string>(); // item key to chunk name
    const writeChunk = (keys: readonly string[], examples: number): void => {
        const text = JSON.stringify({
            items: keys.map((key) => [key, store.get(key)!.item]),
        } satisfies PrebuiltChunk);
        const gzipBytes = gzipSize(text);
        if (gzipBytes > DEFAULT_BUDGET.largestChunkGzipBytes && keys.length > 1) {
            const middle = Math.floor(keys.length / 2);
            writeChunk(keys.slice(0, middle), examples);
            writeChunk(keys.slice(middle), examples);
            return;
        }
        const name = chunkName(text);
        files.set(name, text);
        for (const key of keys) chunkOf.set(key, name);
        chunks.push({
            name,
            items: keys.length,
            bytes: Buffer.byteLength(text),
            gzipBytes,
            examples,
        });
    };
    for (const [signature, keys] of groups) {
        writeChunk(keys.sort(), signature.split('\0').length);
    }
    chunks.sort((a, b) => (a.name < b.name ? -1 : 1));

    const index: PrebuiltIndex = {
        format: PREBUILT_FORMAT,
        version,
        chunks: Object.fromEntries(
            chunks.map(({ name, bytes, items }) => [name, { bytes, items }]),
        ),
        examples: {},
    };
    for (const id of reads.keys()) {
        const names = new Set<string>();
        let items = 0;
        for (const key of reads.get(id)!) {
            names.add(chunkOf.get(key)!);
            items++;
        }
        index.examples[id] = { chunks: [...names].sort(), items };
    }
    files.set(PREBUILT_INDEX, `${JSON.stringify(index)}\n`);

    return {
        index,
        files,
        chunks,
        failures,
        conflicts,
        totalBytes: chunks.reduce((sum, c) => sum + c.bytes, 0),
        totalGzipBytes: chunks.reduce((sum, c) => sum + c.gzipBytes, 0),
    };
}

/** What `result` exceeds `budget` by, as messages; none when it fits. */
export function budgetViolations(result: Precompiled, budget: Budget = DEFAULT_BUDGET): string[] {
    const found: string[] = [];
    const kib = (bytes: number) => `${(bytes / 1024).toFixed(0)} KiB`;
    if (result.totalGzipBytes > budget.totalGzipBytes)
        found.push(
            `the cache is ${kib(result.totalGzipBytes)} gzipped, over the budget of ${kib(budget.totalGzipBytes)}`,
        );
    for (const chunk of result.chunks)
        if (chunk.gzipBytes > budget.largestChunkGzipBytes)
            found.push(
                `chunk ${chunk.name} is ${kib(chunk.gzipBytes)} gzipped, over the budget of ${kib(budget.largestChunkGzipBytes)}`,
            );
    for (const [id, { chunks }] of Object.entries(result.index.examples))
        if (chunks.length > budget.chunksPerExample)
            found.push(
                `${id} reads ${chunks.length} chunks, over the budget of ${budget.chunksPerExample}`,
            );
    return found;
}

/** Replace the contents of `directory` with `result`. */
export function writeCache(directory: string, result: Precompiled): void {
    rmSync(directory, { recursive: true, force: true });
    mkdirSync(directory, { recursive: true });
    for (const [name, text] of result.files) writeFileSync(join(directory, name), text);
}

export function describe(result: Precompiled): string {
    const mib = (bytes: number) => (bytes / 1024 / 1024).toFixed(2);
    const largest = [...result.chunks].sort((a, b) => b.gzipBytes - a.gzipBytes)[0];
    const perExample = Object.values(result.index.examples).map((e) => e.chunks.length);
    return [
        `precompiled ${Object.keys(result.index.examples).length} examples into ${result.chunks.length} chunks`,
        `${mib(result.totalBytes)} MiB raw, ${mib(result.totalGzipBytes)} MiB gzipped`,
        largest ? `largest chunk ${mib(largest.gzipBytes)} MiB gzipped` : '',
        `up to ${Math.max(0, ...perExample)} chunks for one example`,
        result.conflicts ? `${result.conflicts} conflicting items` : '',
        result.failures.length ? `${result.failures.length} examples did not check cleanly` : '',
    ]
        .filter(Boolean)
        .join('; ');
}

if (import.meta.main) {
    const args = process.argv.slice(2);
    const option = (name: string) => {
        const at = args.indexOf(name);
        return at < 0 ? undefined : args[at + 1];
    };
    const out = option('--out') ?? fileURLToPath(new URL('../dist/web/cache', import.meta.url));
    const only = option('--only');
    const started = performance.now();
    const result = precompileExamples({
        version: bundleVersion(),
        catalog: pickerCatalog(),
        include: only ? (id) => new RegExp(only).test(id) : undefined,
    });
    writeCache(out, result);
    console.log(`${describe(result)} in ${((performance.now() - started) / 1000).toFixed(1)} s`);
    console.log(`wrote ${readdirSync(out).length} files to ${out}`);
    if (!args.includes('--no-budget')) {
        const violations = budgetViolations(result);
        for (const violation of violations) console.error(`budget: ${violation}`);
        if (violations.length) process.exit(1);
    }
}
