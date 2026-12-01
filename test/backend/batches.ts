// Each batch has its own .test.ts entry point so Bun can schedule it on a file worker.
export const batchCount = 4;
export function batchOf<T>(items: readonly T[], batch: number): T[] {
    return items.filter((_, i) => i % batchCount === batch);
}

export function seedBatch(
    variable: string,
    end: number,
    batch: number,
    env = process.env,
): number[] {
    const requested = env[variable];
    let first = 0;
    if (requested) {
        const match = /^(\d+)-(\d+)$/.exec(requested);
        const start = Number(match?.[1]);
        const stop = Number(match?.[2]);
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(stop) || start >= stop)
            throw Error(`${variable} must be <first>-<end>, not ${requested}`);
        first = start;
        end = stop;
    }
    const seeds = [];
    for (let seed = first + batch; seed < end; seed += batchCount) seeds.push(seed);
    return seeds;
}
