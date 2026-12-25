import { checkedEntry, successfulValue } from './backend/checked-entry.ts';
import { describe, test, expect } from 'bun:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSource } from './backend/checked-source.ts';
import { checkBenchmarkSource } from '../bench/algorithms/platform-check.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { fixtures, expected, input } from '../bench/algorithms/fixtures.ts';
import { manifest } from '../bench/algorithms/manifest.ts';
import {
    distribution,
    ratioInterval,
    nextBatchCount,
    percentDifference,
    growthExponent,
} from '../bench/algorithms/measure.ts';
const root = join(import.meta.dir, '../bench/algorithms');
describe('algorithm fixtures on typed-IR reference', () => {
    for (const workload of manifest.workloads)
        test(
            workload,
            () => {
                const source =
                    readFileSync(join(root, 'laminar/io.lm'), 'utf8') +
                    '\n' +
                    readFileSync(join(root, `laminar/${workload}.lm`), 'utf8');
                const checked = checkBenchmarkSource(checkedEntry(source));
                for (const f of [
                    ...fixtures([0, 1, 16], 1729),
                    ...(['crc32', 'fnv1a32'].includes(workload)
                        ? [{ id: 'known', workload, values: [...Buffer.from('123456789')] }]
                        : []),
                ].filter((f) => f.workload === workload)) {
                    const lines = input(f, 2).trim().split('\n');
                    let at = 0;
                    const result = executeTypedProgram(checked, {
                        stdin: () => lines[at++] ?? '',
                        stdout: () => {},
                        maxSteps: 10_000_000,
                    });
                    expect(successfulValue(result)).toEqual(expected(f, 2));
                }
            },
            120000,
        );
    test('hash known answers and independent Python CRC oracle', () => {
        const values = [...Buffer.from('123456789')];
        expect(expected({ id: 'known', workload: 'crc32', values }, 1)[0]).toBe(0xcbf43926);
        expect(expected({ id: 'empty', workload: 'crc32', values: [] }, 1)[0]).toBe(0);
        expect(
            expected({ id: 'known', workload: 'fnv1a32', values: [...Buffer.from('hello')] }, 1)[0],
        ).toBe(0x4f9f2cab);
        expect(expected({ id: 'empty', workload: 'fnv1a32', values: [] }, 1)[0]).toBe(0x811c9dc5);
        const bytes = Array.from({ length: 256 }, (_, i) => i);
        const oracle = spawnSync(
            'python3',
            ['-c', 'import zlib; print(zlib.crc32(bytes(range(256))))'],
            { encoding: 'utf8' },
        );
        expect(oracle.status).toBe(0);
        expect(expected({ id: 'all', workload: 'crc32', values: bytes }, 1)[0]).toBe(
            Number(oracle.stdout),
        );
    });
    test('Adler known answers independently checked with Python zlib', () => {
        for (const [values, digest] of [
            [[], 1],
            [Array.from('Wikipedia', (c) => c.charCodeAt(0)), 300286872],
        ] as [number[], number][])
            expect(expected({ id: 'known', workload: 'adler32', values }, 1)[0]).toBe(digest);
    });
    test('stored zlib cross-decodes with Python zlib and rejects malformed/unsupported streams', () => {
        const source =
            readFileSync(join(root, 'laminar/io.lm'), 'utf8') +
            '\n' +
            readFileSync(join(root, 'laminar/zlib-stored.lm'), 'utf8').split('// BENCH_ENTRY')[0];
        const decoder = checkBenchmarkSource(
            checkedEntry(
                source +
                    `\n{ let n = readInt()
 let mut stream = Vector.array(n, 0)
 readValues(0, ~stream)
 match decode(~stream) { Some(bytes) -> bytes
 None -> [: -1 :] } }`,
            ),
        );
        const decode = (stream: number[]) => {
            const lines = [stream.length, ...stream].map(String);
            let at = 0;
            return successfulValue(
                executeTypedProgram(decoder, {
                    stdin: () => lines[at++] ?? '',
                    stdout: () => {},
                    maxSteps: 10_000_000,
                }),
            );
        };
        for (const bytes of [
            [],
            [0],
            [0, 255, 0, 128],
            Array.from('Wikipedia', (c) => c.charCodeAt(0)),
            Array(257).fill(65),
        ]) {
            const oracle = spawnSync(
                'python3',
                [
                    '-c',
                    'import json,sys,zlib; v=bytes(json.load(sys.stdin)); print(json.dumps(list(zlib.compress(v,0))))',
                ],
                { input: JSON.stringify(bytes), encoding: 'utf8' },
            );
            expect(oracle.status).toBe(0);
            expect(decode(JSON.parse(oracle.stdout))).toEqual(bytes);
            const encoded = expected(
                { id: 'oracle', workload: 'zlib-stored', values: bytes },
                1,
            )[0] as number[];
            const decoded = spawnSync(
                'python3',
                [
                    '-c',
                    'import json,sys,zlib; print(json.dumps(list(zlib.decompress(bytes(json.load(sys.stdin))))))',
                ],
                { input: JSON.stringify(encoded), encoding: 'utf8' },
            );
            expect(decoded.status).toBe(0);
            expect(JSON.parse(decoded.stdout)).toEqual(bytes);
            expect(decode(encoded.slice(0, -1))).toEqual([-1]);
            const bad = [...encoded];
            bad[bad.length - 1] ^= 1;
            expect(decode(bad)).toEqual([-1]);
        }
        const valid = expected(
            { id: 'bad', workload: 'zlib-stored', values: [1, 2] },
            1,
        )[0] as number[];
        for (const [index, value] of [
            [0, 0],
            [1, 32],
            [2, 3],
            [5, 0],
            [7, 256],
        ]) {
            const bad = [...valid];
            bad[index] = value;
            expect(decode(bad)).toEqual([-1]);
        }
        expect(decode([])).toEqual([-1]);
    }, 120000);
    test('capability probes remain honest', () => {
        expect<unknown>(
            successfulValue(
                executeTypedProgram(
                    checkSource(
                        checkedEntry(readFileSync(join(root, 'probes/integers.lm'), 'utf8')),
                    ),
                ),
            ),
        ).toEqual([[2147483648, 4294836225], -1]);
        expect<unknown>(
            successfulValue(
                executeTypedProgram(
                    checkSource(
                        checkedEntry(readFileSync(join(root, 'probes/bitwise.lm'), 'utf8')),
                    ),
                ),
            ),
        ).toBe(2147483648);
    });
    test('distribution and ratio arithmetic', () => {
        expect(distribution([3, 1, 2])?.medianMs).toBe(2);
        expect(distribution([])).toBeNull();
        expect(ratioInterval([4, 4, 4], [2, 2, 2])?.bootstrap95).toEqual([2, 2]);
        expect(ratioInterval([1], [2])).toBeNull();
    });
});

test('missing toolchains fail the experiment rather than becoming successful skips', () => {
    const out = mkdtempSync(join(tmpdir(), 'algorithm-missing-'));
    try {
        const run = spawnSync(
            process.execPath,
            [join(root, 'run.ts'), '--quick', '--workloads', 'adler32-view', '--out', out],
            {
                env: { ...process.env, PATH: '/nonexistent' },
                encoding: 'utf8',
                timeout: 120000,
            },
        );
        expect(run.status).toBe(1);
        const summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8'));
        expect(summary.status).toBe('failed');
        const builds = JSON.parse(readFileSync(join(out, 'builds.json'), 'utf8'));
        expect(builds.map((b: { implementation: string }) => b.implementation)).toEqual(
            manifest.implementations,
        );
        // Bun is already running, so generated Wasm and both TS paths still work.
        for (const build of builds) {
            const available = ['ts', 'laminar-ts', 'laminar-wasm'].includes(build.implementation);
            expect(build.status).toBe(available ? 'ok' : 'missing-toolchain');
        }
        const results = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8'));
        expect(results.length).toBe(18);
        expect(results.every((r: { status: string }) => r.status === 'ok')).toBe(true);
    } finally {
        rmSync(out, { recursive: true, force: true });
    }
}, 120000);

test('batch calibration keeps a common bounded workload and reports signed time differences', () => {
    expect(nextBatchCount(100, 10, 40, 20000)).toBe(400);
    expect(nextBatchCount(100, 50, 40, 20000)).toBe(100);
    expect(nextBatchCount(100, 0, 40, 20000)).toBe(400);
    expect(nextBatchCount(100, 1, 40, 200)).toBe(200);
    expect(nextBatchCount(200, 1, 40, 200)).toBe(200);
    expect(percentDifference(1.25)).toBe(25);
    expect(percentDifference(0.75)).toBe(-25);
});

test('growth exponents separate linear from quadratic cost and ignore noise', () => {
    const curve = (cost: (n: number) => number) =>
        [500, 2000, 8000].map((n) => [n, cost(n)] as const);
    expect(
        growthExponent(
            curve((n) => n / 100),
            8,
        ),
    ).toBeCloseTo(1);
    expect(
        growthExponent(
            curve((n) => (n / 1000) ** 2),
            8,
        ),
    ).toBeCloseTo(2);
    expect(
        growthExponent(
            curve((n) => n / 10000),
            8,
        ),
    ).toBeNull();
    expect(growthExponent([[500, 100]], 8)).toBeNull();
});

test('packed zlib decoder accepts binary oracle streams and rejects corrupt lengths/checksums', () => {
    const source =
        readFileSync(join(root, 'laminar/io.lm'), 'utf8') +
        '\n' +
        readFileSync(join(root, 'laminar/zlib-stored-packed.lm'), 'utf8').split(
            '// BENCH_ENTRY',
        )[0];
    const checked = checkBenchmarkSource(
        checkedEntry(
            source +
                `
{ let n = readInt()
  let mut stream = Vector.array(n, U8.fromInteger(0))
  readBytesValues(0, ~stream)
  match decode(~stream) { Some(bytes) -> (true, bytes)
                         None -> (false, Vector.array(0, U8.fromInteger(0))) } }`,
        ),
    );
    const decode = (stream: number[]) => {
        const lines = [stream.length, ...stream].map(String);
        let at = 0;
        return successfulValue(
            executeTypedProgram(checked, {
                stdin: () => lines[at++] ?? '',
                stdout: () => {},
                maxSteps: 10_000_000,
            }),
        );
    };
    for (const values of [[], [0, 255, 128, 0], Array.from({ length: 256 }, (_, i) => i)]) {
        const oracle = spawnSync(
            'python3',
            [
                '-c',
                'import json,sys,zlib; print(json.dumps(list(zlib.compress(bytes(json.load(sys.stdin)),0))))',
            ],
            { input: JSON.stringify(values), encoding: 'utf8' },
        );
        expect(oracle.status).toBe(0);
        const stream = JSON.parse(oracle.stdout);
        expect(decode(stream)).toEqual([true, values]);
        expect(decode(stream.slice(0, -1))).toEqual([false, []]);
        for (const index of [0, 2, 5, stream.length - 1]) {
            const bad = [...stream];
            bad[index] ^= 1;
            expect(decode(bad)).toEqual([false, []]);
        }
    }
});
