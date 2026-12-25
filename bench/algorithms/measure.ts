import { spawnSync } from 'node:child_process';
import { platform } from 'node:os';
export function distribution(samples: number[]) {
    if (!samples.length) return null;
    const a = [...samples].sort((a, b) => a - b);
    const q = (p: number) => a[Math.floor((a.length - 1) * p)]!;
    return {
        count: a.length,
        medianMs: q(0.5),
        p10Ms: q(0.1),
        p90Ms: q(0.9),
        minMs: a[0],
        maxMs: a.at(-1),
    };
}
export function ratioInterval(a: number[], b: number[]) {
    if (a.length < 3 || b.length < 3) return null;
    let state = 1729;
    const index = (n: number) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state % n;
    };
    const ratios = Array.from(
        { length: 1000 },
        () =>
            distribution(a.map(() => a[index(a.length)]!))!.medianMs /
            distribution(b.map(() => b[index(b.length)]!))!.medianMs,
    ).sort((a, b) => a - b);
    return {
        ratio: distribution(a)!.medianMs / distribution(b)!.medianMs,
        bootstrap95: [ratios[24], ratios[974]],
        method: 'independent process sample bootstrap, 1000 resamples; descriptive on uncontrolled host',
    };
}
// Separate resource invocation. Its wall time is never used as an execution sample.
export function resourceRun(
    command: string,
    args: string[],
    input?: string,
    env?: NodeJS.ProcessEnv,
) {
    if (!['darwin', 'linux'].includes(platform())) return { status: 'unavailable' };
    const r = spawnSync(
        '/usr/bin/time',
        [platform() === 'darwin' ? '-l' : '-v', command, ...args],
        { input, env, encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 },
    );
    const match =
        platform() === 'darwin'
            ? r.stderr?.match(/(\d+)\s+maximum resident set size/)
            : r.stderr?.match(/Maximum resident set size \(kbytes\):\s*(\d+)/);
    return {
        status: r.status === 0 && match ? 'ok' : (r.error?.message ?? 'unavailable'),
        peakRssBytes: match ? Number(match[1]) * (platform() === 'linux' ? 1024 : 1) : null,
        stderr: r.stderr,
        stdout: r.stdout,
        coverage:
            'peak process RSS from separate /usr/bin/time invocation; compile includes descendants by platform time semantics',
    };
}

/** Common batch count for every implementation of a fixture; calibration is untimed evidence. */
export function nextBatchCount(
    current: number,
    fastestMs: number,
    targetMs: number,
    maximum: number,
) {
    if (fastestMs >= targetMs || current >= maximum) return current;
    const factor = Math.min(4, targetMs / Math.max(fastestMs, 0.001));
    return Math.min(maximum, Math.max(current + 1, Math.ceil(current * factor)));
}
export const percentDifference = (ratio: number) => (ratio - 1) * 100;

/**
 * The power of size that cost grows with between the two largest points: 1 is linear, 2 quadratic.
 * Null when the smaller cost is under a quarter of `minimum` or the larger is under `minimum`, because
 * the quotient would then describe noise.
 */
export function growthExponent(
    points: readonly (readonly [size: number, cost: number])[],
    minimum: number,
) {
    const [before, after] = points.slice(-2);
    if (!before || !after || after[1] < minimum || before[1] < minimum / 4) return null;
    return Math.log(after[1] / before[1]) / Math.log(after[0] / before[0]);
}
