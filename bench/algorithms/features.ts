/**
 * Workloads added for language feature coverage. Each model is the executable specification that
 * every implementation is compared with, so it stays independent of the handwritten baselines.
 * A model returns one number, or one number per input value.
 */
const M = 1000000007;
const text = (s: string, multiplier: number, modulus: number) =>
    [...s].reduce((h, c) => (h * multiplier + c.codePointAt(0)!) % modulus, 0);

type Expr = { op: 'num'; n: number } | { op: 'add' | 'mul' | 'neg'; args: Expr[] };
const zero = (e: Expr) => e.op === 'num' && e.n === 0;
function tree(values: number[]): Expr {
    const width = values.length;
    if (width < 2) return { op: 'num', n: (values[0] ?? 0) % 10 };
    const middle = Math.floor(width / 2);
    const args = [tree(values.slice(0, middle)), tree(values.slice(middle))];
    if (width % 3 === 0) return { op: 'mul', args };
    const add: Expr = { op: 'add', args };
    return width % 3 === 1 ? add : { op: 'neg', args: [add] };
}
function simplify(e: Expr): Expr {
    if (e.op === 'num') return e;
    const args = e.args.map(simplify);
    const [a, b] = args as [Expr, Expr];
    if (e.op === 'neg') return a.op === 'neg' ? a.args[0]! : { op: 'neg', args };
    if (e.op === 'add') return zero(a) ? b : zero(b) ? a : { op: 'add', args };
    return zero(a) || zero(b) ? { op: 'num', n: 0 } : { op: 'mul', args };
}
/** [value modulo 1009, node count] */
function measure(e: Expr): [number, number] {
    if (e.op === 'num') return [e.n, 1];
    const parts = e.args.map(measure);
    const v = parts.map(([value]) => value);
    const value = e.op === 'neg' ? 1009 - v[0]! : e.op === 'add' ? v[0]! + v[1]! : v[0]! * v[1]!;
    return [value % 1009, parts.reduce((n, [, count]) => n + count, 1)];
}

/** One coordinate bouncing in [0, 1000] for 16 quarter steps. */
function bounce(position: number, velocity: number) {
    for (let i = 0; i < 16; i++) {
        const next = position + velocity / 4;
        if (next < 0 || next > 1000) velocity = -velocity;
        else position = next;
    }
    return position;
}

export const featureModels = {
    'string-build': (values) => text(values.map((x) => `${x},`).join(''), 131, M),
    'word-count': (values) => {
        const seen = new Map<number, number>();
        return values.map((x) => {
            const count = (seen.get(x % 32) ?? 0) + 1;
            seen.set(x % 32, count);
            return count;
        });
    },
    'float-format': (values) => values.map((x) => text(String(x / 7), 31, 1000003)),
    particles: (values) =>
        values.map((x) => Math.floor(bounce(x, (x % 7) - 3) + bounce(x / 2, (x % 5) - 2))),
    'list-pipeline': (values) =>
        values
            .map((x) => x * 3 + (values.length % 7))
            .filter((x) => x % 2 === 0)
            .reduceRight((h, x) => (h * 131 + x) % M, 0),
    'expr-tree': (values) => {
        const [value, nodes] = measure(simplify(tree(values)));
        return (value * 4096 + nodes) % M;
    },
    'checked-errors': (values) =>
        values.map((x) => (x % 5 === 0 ? x + 3 : x % 7 === 0 ? 8 : x * 2 + 1)),
    dispatch: (values) => {
        const n = values.length;
        const square = (x: number) => x * x + 5;
        return values.map((x) => {
            const curves = 6 * x + 7 + square(x) + square(x + 1);
            return (
                (((x + n) * 2 + 13) * [3, 1, 4, 1, 5, 9, 2, 6][x % 8]! + curves + x * 11 + n) % 1009
            );
        });
    },
    grid: (values) => {
        const pattern = Array.from({ length: 16 }, (_, j) => (j * 7 + Math.floor(j / 3)) % 4);
        let row = Array<number>(17).fill(0);
        return values.map((x) => {
            const next = [0];
            pattern.forEach((p, j) =>
                next.push(p === x % 4 ? row[j]! + 1 : Math.max(row[j + 1]!, next[j]!)),
            );
            row = next;
            return row[16]!;
        });
    },
    snapshots: (values) => {
        const cells = Array<number>(16).fill(0);
        return values.map((x, i) => {
            const previous = cells[x % 16]!;
            cells[x % 16] = x;
            return previous + cells[(x + 1) % 16]! + i + 1;
        });
    },
} satisfies Record<string, (values: number[]) => number | number[]>;

export type FeatureWorkload = keyof typeof featureModels;
export const featureWorkloads = Object.keys(featureModels) as FeatureWorkload[];
export const isFeature = (workload: string): workload is FeatureWorkload =>
    workload in featureModels;

/** Feature workloads whose result is one number rather than one number per input value. */
export const scalarFeatures: readonly string[] = ['string-build', 'list-pipeline', 'expr-tree'];
