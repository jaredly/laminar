import { describe, expect, it } from 'bun:test';
import { backendAvailable, expectRun, normalize, type BackendName } from './backend/backends.ts';
import { checkProgram, checkSource } from './backend/checked-source.ts';
import { builtinInfoByName } from '../src/frontend/builtin-docs.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';

const backends = (['reference', 'ts', 'wasm', 'native', 'go', 'linear'] as const).filter(
    (name: BackendName) => !['native', 'go'].includes(name) || backendAvailable(name),
);

const entry = (text: string) => ({ id: '/main.lm', path: '/main.lm', text });

const samples: { name: string; source: string; expected: unknown }[] = [
    {
        name: 'Int.abs, min and max',
        source: '(Int.abs(-3), Int.abs(3), Int.abs(0), Int.min(-1, 2), Int.min(2, -1), Int.max(-1, 2), Int.max(2, -1))',
        expected: [3, 3, 0, -1, -1, 2, 2],
    },
    {
        name: 'Float.abs of zeros, infinities and NaN',
        source: '(Float.abs(-2.5), Float.abs(2.5), Float.abs(-0.0), Float.abs(0.0), Float.abs(-1.0 / 0.0), Float.abs(0.0 / 0.0))',
        expected: [2.5, 2.5, 0, 0, Infinity, NaN],
    },
    {
        name: 'Float.min orders the zeros and passes NaN on, whichever comes first',
        source: `{
    let nan = 0.0 / 0.0
    let infinity = 1.0 / 0.0
    (Float.min(1.5, 2.5), Float.min(2.5, 1.5), Float.min(-3.0, -3.0), Float.min(0.0, -0.0), Float.min(-0.0, 0.0), Float.min(0.0, 0.0), Float.min(nan, 1.0), Float.min(1.0, nan), Float.min(-infinity, 1.0), Float.min(infinity, infinity))
}`,
        expected: [1.5, 1.5, -3, -0, -0, 0, NaN, NaN, -Infinity, Infinity],
    },
    {
        name: 'Float.max orders the zeros and passes NaN on, whichever comes first',
        source: `{
    let nan = 0.0 / 0.0
    let infinity = 1.0 / 0.0
    (Float.max(1.5, 2.5), Float.max(2.5, 1.5), Float.max(-3.0, -3.0), Float.max(0.0, -0.0), Float.max(-0.0, 0.0), Float.max(-0.0, -0.0), Float.max(nan, 1.0), Float.max(1.0, nan), Float.max(infinity, 1.0), Float.max(-infinity, -infinity))
}`,
        expected: [2.5, 2.5, -3, 0, 0, -0, NaN, NaN, Infinity, -Infinity],
    },
    {
        // 2^53 + 1 is a tie and goes to even, and 2^63 + 1025 is just past one.
        name: 'Float.fromInteger of every whole number type',
        source: `{
    let byte = U8.fromInteger(200)
    let word = U32.fromInteger(-1)
    let tie = U64.fromInteger(9007199254740991) + 2
    let past = U64.fromInteger(4503599627370496) * 2048 + 1025
    let most = U64.fromInteger(-1)
    (Float.fromInteger(byte), Float.fromInteger(word), Float.fromInteger(tie), Float.fromInteger(past), Float.fromInteger(most), Float.fromInteger(7), Float.fromInteger(-7), Float.fromInteger(0))
}`,
        expected: [200, 4294967295, 2 ** 53, 2 ** 63 + 2048, 2 ** 64, 7, -7, 0],
    },
    {
        name: 'members as methods and values',
        source: `{
    let least = Float.min
    let root = Float.sqrt
    let turn = match false { true -> Float.sin; false -> Float.cos }
    let n = -4
    let x = 9.0
    (n.abs(), n.max(2), x.sqrt(), x.min(1.5), least(2.0, 1.0), root(16.0), turn(0.0))
}`,
        expected: [4, 2, 3, 1.5, 1, 4, 1],
    },
];

// The first numbers of SplitMix64 for this seed, as other implementations give them. They are text
// because the result protocol carries a larger number as a Float.
const sequence = `import Rng
{
    let mut rng = Rng.seeded(1234567)
    let mut text = ""
    for _ in 0..5 { text = "\${text} \${Rng.next(~rng)}" }
    let fraction = Rng.float(~rng)
    let mut copy = dup(~rng)
    let same = Rng.next(~copy) == Rng.next(~rng)
    let empty = (Rng.int(~rng, 3, 3), Rng.int(~rng, 3, -3))
    let mut inside = true
    let mut seen = [:false, false, false:]
    for _ in 0..200 {
        let n = Rng.int(~rng, -1, 2)
        let f = Rng.float(~rng)
        inside = inside && n >= -1 && n < 2 && f >= 0.0 && f < 1.0
        try { seen[n + 1] = true } catch { _ -> inside = false }
    }
    (text, fraction, same, empty, inside, seen)
}`;
const sequenceExpected = [
    ' 6457827717110365317 3203168211198807973 9817491932198370423 4593380528125082431 16408922859458223821',
    0.4230879388274831,
    true,
    [3, 3],
    true,
    [true, true, true],
];

describe('Int and Float members', () => {
    for (const { name, source, expected } of samples)
        for (const backend of backends)
            it(
                `${name} on ${backend}`,
                () => expectRun(backend, source, { expected: normalize(expected) }),
                60_000,
            );

    it('wraps the least Int', () => {
        expect(executeTypedProgram(checkSource('Int.abs(-9223372036854775808)'))).toBe(
            -9223372036854775808n,
        );
    });

    it('throws nothing', () => {
        const check = (call: string) => () =>
            checkProgram(
                entry(
                    `import Rng\nf :: () ={}> ()\nfn f() { let mut rng = Rng.seeded(1)\n let _ = ${call}\n () }`,
                ),
                {},
            );
        for (const call of [
            'Int.abs(1)',
            'Int.min(1, 2)',
            'Float.abs(1.0)',
            'Float.max(1.0, 2.0)',
            'Float.fromInteger(1)',
            'Float.sqrt(1.0)',
            'Float.sin(1.0)',
            'Rng.next(~rng)',
            'Rng.float(~rng)',
            'Rng.int(~rng, 0, 10)',
        ])
            expect(check(call)).not.toThrow();
        expect(check('Float.round(1.0)')).toThrow();
    });

    it('describes each member', () => {
        for (const name of ['Int.abs', 'Float.max', 'Float.fromInteger', 'Float.sqrt'])
            expect(builtinInfoByName(name)?.description).toBeTruthy();
        expect(builtinInfoByName('Float.sin')?.description).toContain(
            'may differ between backends',
        );
    });
});

describe('Rng', () => {
    it('needs no module loader', () => {
        expect(executeTypedProgram(checkProgram(entry(sequence), {}))).toEqual(sequenceExpected);
    });
    for (const backend of backends)
        it(
            `gives the same sequence on ${backend}`,
            () => expectRun(backend, sequence, { expected: sequenceExpected }),
            60_000,
        );
});
