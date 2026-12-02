import { expect, it } from 'bun:test';
import { batchCount, batchOf, seedBatch } from './batches.ts';

const batches = Array.from({ length: batchCount }, (_, i) => i);
const range = (first: number, end: number) =>
    Array.from({ length: end - first }, (_, i) => first + i);

it('keeps every case identity exactly once in uneven batches', () => {
    const cases = range(0, 17).map((id) => ({ id }));
    const joined = batches.flatMap((batch) => batchOf(cases, batch));
    expect(joined.sort((a, b) => a.id - b.id)).toEqual(cases);
});

for (const variable of ['LAMINAR_LENS_SEEDS', 'LAMINAR_THROW_SEEDS'])
    it(`covers every default and custom seed for ${variable}`, () => {
        for (const [first, end, requested] of [
            [0, 300, undefined],
            [0, 40, undefined],
            [0, 20, undefined],
            [29, 30, '29-30'],
            [1003, 1020, '1003-1020'],
        ] as const) {
            const joined = batches.flatMap((batch) =>
                seedBatch(variable, requested ? 300 : end, batch, { [variable]: requested }),
            );
            expect(joined.sort((a, b) => a - b)).toEqual(range(first, end));
        }
        for (const invalid of ['29', '30-29', '30-30', '0-9007199254740992'])
            expect(() => seedBatch(variable, 300, 0, { [variable]: invalid })).toThrow(variable);
    });
