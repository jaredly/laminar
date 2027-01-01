/**
 * Counts what a compiled C program allocates, copies, retains and releases. What each number
 * covers is described in `src/backends/c/lower/counters.ts`.
 *
 *     const { metrics, results } = await resourceMetrics('fn f(x) {"${x}"}\nf(1)');
 *     expect(metrics.retains).toBe(0);
 */
import { detectTarget } from '@/src/backend/host.ts';
import { runC, type CRun } from '@/src/backends/c/build.ts';
import { emitC } from '@/src/backends/c/emit.ts';
import { counterReportPrefix } from '@/src/backends/c/lower/counters.ts';
import { compileSource } from './checked-source.ts';

export type ResourceMetrics = {
    /** Heap blocks made and freed, without constants. */
    allocations: number;
    frees: number;
    /** Blocks not freed when the program exits. */
    liveBlocks: number;
    /** Bytes asked for in all, and the header of each block, which is not among them. */
    payloadBytes: number;
    headerBytes: number;
    /** Payload bytes not freed at exit, and the most there were at once. */
    liveBytes: number;
    peakLiveBytes: number;
    /** References added to a block, and given up, the last one included. */
    retains: number;
    releases: number;
    /** Bytes copied by string construction, vector and builder growth, `array` and deep copies. */
    copiedBytes: number;
    /** The blocks of constants, which are never freed, and the calls that leave them alone. */
    constants: { blocks: number; payloadBytes: number; retains: number; releases: number };
};

export type MeasuredRun = Pick<CRun, 'results' | 'output'> & { metrics: ResourceMetrics };

/** The numbers in the report that a counted program leaves on stderr. */
export function parseMetrics(stderr: string): ResourceMetrics {
    const at = stderr.lastIndexOf(counterReportPrefix);
    if (at < 0) throw Error(`No counters in ${JSON.stringify(stderr)}`);
    const line = stderr.slice(at + counterReportPrefix.length).split('\n')[0]!;
    const n = JSON.parse(line) as Record<string, number>;
    return {
        allocations: n.allocations!,
        frees: n.frees!,
        liveBlocks: n.allocations! - n.frees!,
        payloadBytes: n.payload_bytes!,
        headerBytes: n.allocations! * 8,
        liveBytes: n.live_bytes!,
        peakLiveBytes: n.peak_live_bytes!,
        retains: n.retains!,
        releases: n.releases!,
        copiedBytes: n.copied_bytes!,
        constants: {
            blocks: n.constant_blocks!,
            payloadBytes: n.constant_bytes!,
            retains: n.constant_retains!,
            releases: n.constant_releases!,
        },
    };
}

/**
 * Compile a program, run it with counters, and return its numbers, results and output. It is
 * built twice, at -O0 with the sanitizers and at -O2, and this throws if the two differ.
 * `optimize` is the C emitter's own option, not the C compiler's.
 */
export async function resourceMetrics(
    source: string,
    options: { optimize?: boolean; stdin?: string } = {},
): Promise<MeasuredRun> {
    const target = detectTarget('native');
    const code = emitC(compileSource(source, { target }).concrete(), {
        optimize: options.optimize,
        counters: true,
    });
    const run = async (build: { sanitize: true } | { optimize: true }): Promise<MeasuredRun> => {
        const { results, output, stderr } = await runC(code, {
            compiler: 'clang',
            target,
            stdin: options.stdin,
            ...build,
        });
        return { results, output, metrics: parseMetrics(stderr) };
    };
    const [sanitized, optimized] = await Promise.all([
        run({ sanitize: true }),
        run({ optimize: true }),
    ]);
    if (!Bun.deepEquals(sanitized, optimized))
        throw Error(
            `Sanitized and optimized builds differ: ${JSON.stringify({ sanitized, optimized })}`,
        );
    return optimized;
}
