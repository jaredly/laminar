import { afterAll, describe, expect, test } from 'bun:test';
import { displayFloat } from '@/src/frontend/display.ts';
import { floatDisplayLibrarySource } from '@/src/frontend/float-display-library.ts';
import { executionEnabled } from './backend/backends.ts';
import type { Job, Lane, Reply } from './backend/float-display-worker.ts';

// The library is compiled here as part of an ordinary program. The expected text is always
// JavaScript's own `String(x)`, and `displayFloat` for a Float as source writes it.

const wrap = (n: bigint) => BigInt.asUintN(64, n);
const bitsOf = (x: number) => new BigUint64Array(new Float64Array([x]).buffer)[0]!;
const floatOf = (bits: bigint) => new Float64Array(new BigUint64Array([bits]).buffer)[0]!;
const hex = (bits: bigint) => `0x${bits.toString(16)}`;

/** A program whose result has a line for each of `values`, which are Floats as their bits. */
type Program = {
    name: string;
    source: string;
    values: bigint[];
    /** The line for a value. */
    line: (x: number) => string;
};

/** What a program shows of each value, and the line that is right. */
type Shown = { code: string; line: (x: number) => string };
const displayed: Shown = { code: '"${display(value)}"', line: String };
const both: Shown = {
    code: '"${display(value)} ${literal(value)}"',
    line: (x) => `${String(x)} ${displayFloat(x)}`,
};
/** Whether `literal` gives what a failed assertion shows of the value. */
const asserted: Shown = {
    code: `let shown = try {
        assertEqual(value, 0.25)
        ""
    } catch { AssertionFailed(text) -> text }
    let wanted = "assertEqual failed\\n  actual:   \${literal(value)}\\n  expected: 0.25"
    if shown == wanted { "same" } else { shown }`,
    line: () => 'same',
};

const program = (
    name: string,
    { code, line }: Shown,
    values: bigint[],
    entry: string,
    definitions = '',
): Program => ({
    name,
    values,
    line,
    source: `${floatDisplayLibrarySource}
fn show(bits: U64) {
    let value = Float.fromBits(bits)
    ${code}
}
// Each list is built from its end.
fn neighbours(bits: U64, rest: List(String)) {
    [show(bits - 1), show(bits), show(bits + 1), ...rest]
}
${definitions}
String.join(${entry}, "\\n")
`,
});

const withNeighbours = (values: readonly bigint[]) =>
    values.flatMap((bits) => [bits - 1n, bits, bits + 1n]);
const list = (values: readonly bigint[]) => `[${values.map(hex).join(', ')}]`;

/** A program that holds the values as literals. */
const listed = (name: string, shown: Shown, values: bigint[]): Program =>
    program(
        name,
        shown,
        values,
        `each(${list(values)})`,
        'fn each(values: List(U64)) { List.map(values, show) }',
    );

const special = [
    // The vectors of the shared number layout.
    ...[NaN, 0, -0, Infinity, -Infinity, 1, -1, 0.1, 123.456, 100, 1e20, 1e21, 123e20, 0.000001],
    ...[1e-7, 1.5e-7, -2.5e-10, 5e-324, Number.MAX_VALUE, 0.30000000000000004],
    // The edges of each layout, and of a whole number whose digits are all significant.
    ...[0.00001, 0.0000012345, 0.00000123, 9.999e-7, 999999999999999900000, 123456789012345680000],
    ...[-1e20, -1e21, 1.7976931348623157e308, -1.5e300, 2 ** 53 - 1, 2 ** 53, 2 ** 53 + 2],
    ...[-(2 ** 53 - 1), -(2 ** 53), 2 ** 63, -(2 ** 63), 2 ** 64, 4503599627370496.5, 0.5, 1.5],
    ...[10.5, 100.05, 1.0000000000000002, 100000.00000000001, 1.001e-7, 1.00000000000001e25],
    // Subnormals, and the edge of the normal Floats.
    ...[1e-323, 1.5e-323, -5e-324, 2.225073858507201e-308, 2.2250738585072014e-308, 1.2e-310],
    // Values that need 17 digits.
    ...[9.109383701528e-31, 5.9604644775390625e-8, 1.2345678901234567, 0.1 + 0.7, 4.35, 2.675],
    ...[
        1.7800590868057611e-307, 7.2057594037927933e16, 1.0000000000000002e-5, 4.9406564584124654e9,
    ],
    // The value is exactly halfway between the two nearest candidates, and the even one is below it
    // or above it.
    ...[8.356033325195312, 4056560216.7539062, 801105280.5976562, 140491772.43164062],
    ...[26182601.854492188, 130768558735857.38, 0.6054611206054688, 1799.7433471679688],
    // An end of the interval is a whole candidate. Of these, the even mantissas may use it.
    ...[47339060817035260, 17185847459911040000, 40977836294537220, 26256957304209410, 2e23],
    ...[23315655807668828, 408414726986107970, 41279792605218744, 1911266824892112100, 9e22],
    // The candidate below the value is outside its interval, so the one above is used.
    ...[3.583407757190571e-7, 187.8478240966797, 1.796417724874131e25, 2.269742138052269e23],
    // The Floats below a power of two are closer than those above.
    ...[1.7800590868057611e-307, 18446744073709552000, 3.8685626227668134e25, 2 ** -1022],
].map(bitsOf);

const powersOfTen = Array.from({ length: 632 }, (_, n) => bitsOf(Number(`1e${n - 323}`)));
const powersOfTenPart = (name: string, values: bigint[]): Program =>
    program(
        name,
        both,
        withNeighbours(values),
        `each(${list(values)})`,
        `fn each(values: List(U64)) {
    match values {
        [] -> []
        [bits, ...rest] -> neighbours(bits, each(rest))
    }
}`,
    );

/** The powers of two from `first` to before `end`, where 0 is the least subnormal Float. */
const powersOfTwoPart = (name: string, first: number, end: number): Program => {
    const values = Array.from({ length: end - first }, (_, n) => bitsOf(2 ** (end - 1 - n - 1074)));
    return program(
        name,
        displayed,
        withNeighbours(values),
        `powers(${hex(values.at(-1)!)}, [])`,
        `// Each subnormal one is twice the last, and then the exponent field counts up.
fn powers(bits: U64, rest: List(String)) {
    if bits >= ${hex(values[0]!)} {
        neighbours(bits, rest)
    } else {
        let next = if bits < 0x0010000000000000 { bits * 2 } else { bits + 0x0010000000000000 }
        powers(next, neighbours(bits, rest))
    }
}`,
    );
};

/** Bit patterns from a fixed seed, which the program makes as this does. One in 8 is subnormal. */
const random = (name: string, seed: bigint, count: number): Program => {
    let state = seed;
    const values = Array.from({ length: count }, (_, n) => {
        state = wrap(state * 6364136223846793005n + 1442695040888963407n);
        const bits = state ^ (state >> 32n);
        return n % 8 === 0 ? bits & 0x800fffffffffffffn : bits;
    });
    return program(
        name,
        displayed,
        values.reverse(),
        `randoms(0, ${seed}, [])`,
        `fn randoms(n: Int, state: U64, rest: List(String)) {
    if n == ${count} {
        rest
    } else {
        let next = state * 6364136223846793005 + 1442695040888963407
        let bits = bitXor(next, next / 4294967296)
        let chosen = if (n % 8) == 0 { bitAnd(bits, 0x800FFFFFFFFFFFFF) } else { bits }
        randoms(n + 1, next, [show(chosen), ...rest])
    }
}`,
    );
};

/** Whole numbers and numbers with one to three decimals, as most programs show. */
const ordinary = (name: string, count: number): Program =>
    program(
        name,
        both,
        Array.from({ length: count }, (_, n) => {
            const value = (((count - 1 - n) * 7919) % 2000001) - 1000000;
            return [value, value / 10, value / 100, value / 1000].map(bitsOf);
        }).flat(),
        'numbers(0, [])',
        `fn numbers(n: Int, rest: List(String)) {
    if n == ${count} {
        rest
    } else {
        let value = Float.fromInt((n * 7919 % 2000001) - 1000000)
        numbers(n + 1, [
            show(Float.toBits(value)),
            show(Float.toBits(value / 10.0)),
            show(Float.toBits(value / 100.0)),
            show(Float.toBits(value / 1000.0)),
            ...rest
        ])
    }
}`,
    );

const programs = [
    listed('special values', both, special),
    // C shows 2^-24 in an assertion with a digit too many, until it compiles `literal`.
    listed(
        'values in an assertion',
        asserted,
        special.filter((bits) => bits !== bitsOf(2 ** -24)),
    ),
    ordinary('ordinary numbers', 200),
    ...[0, 1, 2, 3].map((n) =>
        powersOfTenPart(`powers of ten, part ${n + 1}`, powersOfTen.slice(n * 158, (n + 1) * 158)),
    ),
    ...[0, 1, 2, 3].map((n) =>
        powersOfTwoPart(`powers of two, part ${n + 1}`, n * 525, Math.min((n + 1) * 525, 2098)),
    ),
    ...[1n, 2n, 3n].map((seed) => random(`random bits, seed ${seed}`, seed, 1000)),
];

/** Names each value whose line is wrong. */
function check({ name, values, line }: Program, text: string): void {
    const lines = text.split('\n');
    const wrong = values.flatMap((bits, n) =>
        lines[n] === line(floatOf(bits))
            ? []
            : [`${hex(bits)}: ${lines[n]}, not ${line(floatOf(bits))}`],
    );
    expect({ name, wrong: wrong.slice(0, 10) }).toEqual({ name, wrong: [] });
    expect(lines).toHaveLength(values.length);
}

// At most this many programs are checked, built or run at a time.
const threads = 4;
const workers: Worker[] = [];
afterAll(() => workers.forEach((worker) => worker.terminate()));

/** Do every job on a few threads. Results are in the order of the jobs. */
async function runAll(jobs: readonly Job[]): Promise<string[][][]> {
    const results: string[][][] = [];
    let next = 0;
    while (workers.length < Math.min(threads, jobs.length))
        workers.push(
            new Worker(new URL('./backend/float-display-worker.ts', import.meta.url).href),
        );
    await Promise.all(
        workers.map(async (worker) => {
            while (next < jobs.length) {
                const n = next++;
                const reply = await new Promise<Reply>((resolve, reject) => {
                    worker.onmessage = ({ data }: MessageEvent<Reply>) => resolve(data);
                    worker.onerror = (event) => reject(Error(event.message));
                    worker.postMessage(jobs[n]!);
                });
                if ('error' in reply) throw Error(reply.error);
                results[n] = reply.texts;
            }
        }),
    );
    return results;
}

describe('The powers of five of Float display', () => {
    /** The results of a `match` function of the library on an Int, where `_` is the one left. */
    const arms = (name: string, count: number): bigint[][] => {
        const at = floatDisplayLibrarySource.indexOf(`\nfn ${name}(`);
        const body = floatDisplayLibrarySource.slice(
            at,
            floatDisplayLibrarySource.indexOf('\n}\n', at),
        );
        const found = new Map<number, bigint[]>();
        for (const [, pattern, result] of body.matchAll(/^ +(\d+|_) -> (.+)$/gm))
            found.set(
                pattern === '_' ? -1 : Number(pattern),
                result!.match(/\w+/g)!.map((word) => BigInt(word)),
            );
        expect(found.size).toBe(count);
        return Array.from({ length: count }, (_, n) => found.get(n) ?? found.get(-1)!);
    };
    const small = arms('smallPowerOfFive', 28).map(([word]) => word!);
    const large = arms('largePowerOfFive', 23).map(([high, low]) => (high! << 64n) | low!);

    /** 5^exponent as a fraction, scaled by a power of two to be at least 2^(bits - 1) and less than 2^bits. */
    const scaled = (exponent: number, bits: number): { top: bigint; bottom: bigint } => {
        const power = 5n ** BigInt(Math.abs(exponent));
        const size = power.toString(2).length;
        // 5^-n is between 2^-size and 2^(1 - size).
        const shift = BigInt(exponent >= 0 ? bits - size : bits - 1 + size);
        const [top, bottom] = exponent >= 0 ? [power, 1n] : [1n, power];
        return shift >= 0n ? { top: top << shift, bottom } : { top, bottom: bottom << -shift };
    };
    const ceiling = ({ top, bottom }: { top: bigint; bottom: bigint }) =>
        (top + bottom - 1n) / bottom;

    test('the tables are right', () => {
        expect(small).toEqual(small.map((_, n) => scaled(n, 64).top));
        expect(small.every((word) => word < 1n << 64n)).toBe(true);
        expect(large).toEqual(large.map((_, n) => ceiling(scaled(28 * (n - 11), 128)) + 2n));
        arms('powerOfTen', 19).forEach(([word], n) => expect(word).toBe(10n ** BigInt(n)));
    });

    /**
     * The least remainder other than 0 of `m * top / bottom`, and the least distance up to a whole
     * number, for every m from 1 to `most`. Each is a numerator over `bottom`. The records of one
     * are found by adding the multiplier that holds the record of the other, as in Euclid's algorithm.
     */
    const closest = (top: bigint, bottom: bigint, most: bigint) => {
        // Every remainder occurs.
        if (bottom <= most) return { above: 1n, below: 1n };
        let above = top % bottom;
        let below = bottom - above;
        let [aboveAt, belowAt] = [1n, 1n];
        while (aboveAt + belowAt <= most)
            if (above >= below) {
                const room = (most - aboveAt) / belowAt;
                const steps = above / below < room ? above / below : room;
                above -= steps * below;
                aboveAt += steps * belowAt;
            } else {
                const room = (most - belowAt) / aboveAt;
                const steps = below / above < room ? below / above : room;
                below -= steps * above;
                belowAt += steps * aboveAt;
            }
        return { above, below };
    };
    const gcd = (a: bigint, b: bigint): bigint => (b ? gcd(b, a % b) : a);

    test('no product is cut to the wrong whole number', () => {
        // The greatest multiplier is the upper end of the interval of the greatest mantissa.
        const most = 4n * ((1n << 53n) - 1n) + 2n;
        for (let binary = -1076; binary <= 969; binary++) {
            // As `finite` computes them.
            const decimal = Math.trunc((binary * 78913 + 104857600) / 262144) - 401;
            const five = -decimal;
            const shift = binary + five + Math.trunc((five * 1217359 + 524288000) / 524288) - 999;
            const index = Math.trunc((five + 308) / 28);
            const product = small[(five + 308) % 28]! * large[index]!;
            const power = product >> 64n;
            const unit = BigInt(power >> 127n ? shift : shift + 1);
            expect(unit >= 4n && unit <= 8n).toBe(true);
            expect((most << unit) >> 64n).toBe(0n);

            // The true scale is top / bottom, and the one used is power * 2^unit / 2^128.
            const up = (n: number) => 2n ** BigInt(Math.max(n, 0));
            const top = up(binary) * 10n ** BigInt(Math.max(-decimal, 0));
            const bottom = up(-binary) * 10n ** BigInt(Math.max(decimal, 0));
            expect(top >= 10n * bottom && top < 100n * bottom).toBe(true);
            // Both of these are over bottom * 2^128. The excess is never negative.
            const excess = ((power << unit) * bottom - (top << 128n)) * most;
            expect(excess >= 0n).toBe(true);

            const divisor = gcd(top, bottom);
            const { above, below } = closest(top / divisor, bottom / divisor, most);
            // The excess does not reach the next whole number.
            if (bottom > divisor) expect(excess < (below * divisor) << 128n).toBe(true);
            // Where `finite` asks if a product is whole, the next 64 bits are 0 only if it is.
            if (five > -24 && five < 56) {
                expect(excess < bottom << 64n).toBe(true);
                if (bottom > divisor) expect((above * divisor) << 64n >= bottom).toBe(true);
            } else expect(bottom / divisor > most).toBe(true);
        }
    });
});

describe('Float display is String(x)', () => {
    const lane = (name: string, lane: Lane, enabled = true) =>
        (enabled ? test : test.skip)(
            name,
            async () => {
                // One call of the TypeScript compiler takes every program.
                const jobs: Job[] =
                    lane === 'ts'
                        ? [{ lane, sources: programs.map((p) => p.source) }]
                        : programs.map((p) => ({ lane, sources: [p.source] }));
                const texts = (await runAll(jobs)).flat();
                programs.forEach((p, n) => {
                    expect(texts[n]!).toHaveLength(lane === 'ts' ? 2 : 1);
                    for (const text of texts[n]!) check(p, text);
                });
            },
            240000,
        );
    lane('on the reference', 'reference');
    lane('in TypeScript', 'ts');
    lane('in direct Wasm', 'wasm');
    lane('in Go', 'go', executionEnabled('go'));
    lane('in C at -O2', 'c-optimized', executionEnabled('native'));
    lane('in C under sanitizers', 'c-sanitized', executionEnabled('native'));
});
