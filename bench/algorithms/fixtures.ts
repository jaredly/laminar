export type Workload =
    | 'mergesort'
    | 'ring-queue'
    | 'heap'
    | 'hash-map'
    | 'avl-tree'
    | 'adler32'
    | 'zlib-stored';
export type Fixture = { id: string; workload: Workload; values: number[] };
export function fixtures(sizes: readonly number[], seed: number): Fixture[] {
    let state = seed >>> 0;
    const random = () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state;
    };
    return sizes.flatMap((n) => {
        const values = Array.from({ length: n }, () => random() % 1001);
        const sorted = [...values].sort((a, b) => a - b);
        const sorts = [values, sorted, [...sorted].reverse(), values.map((x) => x % 4)];
        const names = ['random', 'sorted', 'reverse', 'duplicates'];
        const traces = [
            [...values, ...values.map(() => -1), -1],
            values.flatMap((x) => [x, -1]),
            [0, 1, -1, 2, -1, 3, 4, -1, -1, -1, -1],
            values.map((x) => (x % 3 === 0 ? -1 : x)),
        ];
        return [
            ...sorts.map((v, i) => ({
                id: `sort-${names[i]}-${n}`,
                workload: 'mergesort' as const,
                values: v,
            })),
            ...traces.map((v, i) => ({
                id: `queue-${['grow-drain', 'alternating', 'wraparound', 'mixed'][i]}-${n}`,
                workload: 'ring-queue' as const,
                values: v,
            })),
            ...traces.map((v, i) => ({
                id: `heap-${i}-${n}`,
                workload: 'heap' as const,
                values: v,
            })),
            ...(['hash-map', 'avl-tree'] as const).flatMap((workload) => {
                const keys = workload === 'hash-map' ? 23 : 97;
                const query = Array.from({ length: keys }, (_, k) => k * 3 + 1);
                const randomOps = values.map((x) => x * 7);
                const ordered = Array.from({ length: n }, (_, i) => (i % keys) * 3);
                const churn = Array.from(
                    { length: n },
                    (_, i) => (i % 8) * 3 + (i % 3) + 69 * (i % 5),
                );
                return [randomOps, ordered, [...ordered].reverse(), churn].map((ops, i) => ({
                    id: `${workload}-${['random', 'sorted', 'reverse', 'churn'][i]}-${n}`,
                    workload,
                    values: [...ops, ...query, ...ordered.map((x) => x + 2), ...query],
                }));
            }),
            ...[values.map((x) => x % 256), values.map(() => 65)]
                .filter((v) => v.length <= 65535)
                .map((v, i) => ({
                    id: `zlib-stored-${i}-${n}`,
                    workload: 'zlib-stored' as const,
                    values: v,
                })),
            ...[values.map((x) => x % 256), values.map(() => 255)].map((v, i) => ({
                id: `adler-${i}-${n}`,
                workload: 'adler32' as const,
                values: v,
            })),
        ];
    });
}
export function expected(f: Fixture, batches: number): [number | number[] | number[][], number] {
    if (f.workload === 'mergesort') {
        const out = f.values
            .map((key, i) => [key, i])
            .sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);
        const d = out.reduce((a, [k, i]) => (a * 131 + k! * 17 + i!) % 1000000007, 0);
        return [out, (d * batches) % 1000000007];
    }
    if (f.workload === 'zlib-stored') {
        const n = f.values.length;
        const d = expected({ ...f, workload: 'adler32' }, 1)[0] as number;
        const out = [
            120,
            1,
            1,
            n % 256,
            Math.floor(n / 256),
            (65535 - n) % 256,
            Math.floor((65535 - n) / 256),
            ...f.values,
            Math.floor(d / 16777216),
            Math.floor(d / 65536) % 256,
            Math.floor(d / 256) % 256,
            d % 256,
        ];
        const digest = out.reduce((a, x) => (a * 131 + x + 3) % 1000000007, 0);
        return [out, (digest * batches) % 1000000007];
    }
    if (f.workload === 'adler32') {
        let a = 1,
            b = 0;
        for (const x of f.values) {
            a = (a + x) % 65521;
            b = (b + a) % 65521;
        }
        const d = b * 65536 + a;
        return [d, (d * batches) % 1000000007];
    }
    if (f.workload === 'hash-map' || f.workload === 'avl-tree') {
        const map = new Map<number, number>();
        const set = new Set<number>();
        const out = f.values.map((code) => {
            const op = code % 3,
                key = Math.floor(code / 3) % (f.workload === 'hash-map' ? 23 : 97);
            if (f.workload === 'avl-tree') {
                const existed = set.has(key);
                if (op === 0) set.add(key);
                if (op === 2) set.delete(key);
                return existed ? 1 : 0;
            }
            const old = map.get(key) ?? -1;
            if (op === 0) {
                const value = Math.floor(code / 69);
                map.set(key, value);
                return value;
            }
            if (op === 2) map.delete(key);
            return old;
        });
        const d = out.reduce((a, x) => (a * 131 + x + 3) % 1000000007, 0);
        return [out, (d * batches) % 1000000007];
    }
    const model: number[] = [];
    const out = f.values.map((x) =>
        x < 0
            ? ((f.workload === 'heap'
                  ? (model.sort((a, b) => a - b), model.shift())
                  : model.shift()) ?? -1)
            : (model.push(x), -2),
    );
    const d = out.reduce((a, x) => (a * 131 + x + 3) % 1000000007, 0);
    return [out, (d * batches) % 1000000007];
}
export const input = (f: Fixture, batches: number) =>
    [f.values.length, batches, ...f.values].join('\n') + '\n';
