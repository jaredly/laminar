// Runs programs that give a String, for test/float-display.test.ts. Checking and evaluation are
// synchronous, so they need threads of their own to run at the same time.
import { spawnSync } from 'node:child_process';
import { detectTarget } from '@/src/backend/host.ts';
import { goTarget } from '@/src/backend/target.ts';
import { buildAndRun } from '@/src/backends/c/build.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
import { buildTs } from '@/src/backends/ts/build.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { checkedEntry } from './checked-entry.ts';
import { checkSource, compileSource, compileTs, compileWasmSource } from './checked-source.ts';

export type Lane = 'reference' | 'ts' | 'wasm' | 'go' | 'c-optimized' | 'c-sanitized';
export type Job = { lane: Lane; sources: string[] };
/** What each run of each program gave. TypeScript runs each of them twice. */
export type Reply = { texts: string[][] } | { error: string };

declare const self: Worker;

async function runC(source: string, options: { optimize?: true; sanitize?: true }) {
    const target = detectTarget('native');
    const { code } = compileSource(source, { target });
    return buildAndRun(code, { compiler: 'clang', target, ...options });
}

/** The String that an entry returned. The protocol of TypeScript spells a constructor its own way. */
function textOf(result: unknown): string {
    const { name, tag, items } = result as { name?: string; tag?: string; items?: unknown[] };
    const [text] = items ?? [];
    if ((name ?? tag) !== 'CorpusReturned' || typeof text !== 'string')
        throw Error(`The program did not give a String: ${JSON.stringify(result)}`);
    return text;
}

/** The result of each run of one program. */
async function runOne(lane: Exclude<Lane, 'ts'>, source: string): Promise<unknown[]> {
    switch (lane) {
        case 'reference':
            return [executeTypedProgram(checkSource(source), { maxSteps: 100_000_000 })];
        case 'wasm':
            return runWasm(compileWasmSource(source, { maxMemoryPages: 16384 }).bytes).results;
        case 'go': {
            const version = spawnSync('go', ['version'], { encoding: 'utf8' }).stdout.trim();
            const target = goTarget(version);
            return buildAndRunGo(compileSource(source, { target }).code, { target });
        }
        case 'c-optimized':
            return runC(source, { optimize: true });
        case 'c-sanitized':
            return runC(source, { sanitize: true });
    }
}

/**
 * One call of the TypeScript compiler checks all of the programs, and Bun and Node run each. Integers
 * are exact, since truncating a large Float gives an Int outside the range of the default ones.
 */
function runTs(sources: readonly string[]): unknown[][] {
    const samples = sources.map((source, n) => ({
        name: `program${n}`,
        source: compileTs(checkSource(source), { ints: 'exact' }).code,
    }));
    const build = buildTs(samples);
    try {
        return samples.map(({ name }) =>
            build.runs
                .filter((run) => run.name === name)
                .map((run) => (run.result as { result?: unknown }).result ?? run.result),
        );
    } finally {
        build.cleanup();
    }
}

self.onmessage = async ({ data: { lane, sources } }: MessageEvent<Job>) => {
    let reply: Reply;
    try {
        const entries = sources.map((source) => checkedEntry(source));
        const results =
            lane === 'ts'
                ? runTs(entries)
                : await Promise.all(entries.map((entry) => runOne(lane, entry)));
        reply = { texts: results.map((runs) => runs.map(textOf)) };
    } catch (error) {
        reply = { error: String(error) };
    }
    self.postMessage(reply);
};
