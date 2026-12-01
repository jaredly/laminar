import { checkedEntry, successfulValue } from './backend/checked-entry.ts';
import { expect, it } from 'bun:test';
import { checkSource } from '../src/compiler.ts';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import { referenceRun } from './backend/reference-run.ts';
import { throwsProgram } from './backend/throws-programs.ts';

/**
 * Random programs that throw through owned lenses, with the reference evaluator as the oracle.
 * The reference runs every seed in the default range; each compiled backend builds the first
 * few, since each program is a whole build. `LAMINAR_THROW_SEEDS=1000-1400` runs another
 * range on all of them, and a failure names its seed.
 */
function range(first: number, end: number): number[] {
    const requested = process.env.LAMINAR_THROW_SEEDS;
    if (requested) {
        const match = /^(\d+)-(\d+)$/.exec(requested);
        if (!match || Number(match[1]) >= Number(match[2]))
            throw Error(`LAMINAR_THROW_SEEDS must be <first>-<end>, not ${requested}`);
        [first, end] = [Number(match[1]), Number(match[2])];
    }
    return Array.from({ length: end - first }, (_, i) => first + i);
}

const run = (source: string) => {
    const outcome = referenceRun(checkSource(checkedEntry(source)));
    successfulValue(outcome.result);
    return outcome;
};

/** The program travels with the failure, so it can be read without rerunning the generator. */
const explain = (seed: number, source: string, error: unknown) =>
    new Error(`Seed ${seed} failed: ${(error as Error).message}\n\n${source}`);

it('type checks and runs every generated program on the reference', () => {
    let thrown = 0,
        ended = 0;
    for (const seed of range(0, 300)) {
        const source = throwsProgram(seed);
        try {
            const { output } = run(source);
            thrown += output.match(/^caught/gm)?.length ?? 0;
            ended += output.match(/^close /gm)?.length ?? 0;
        } catch (error) {
            throw explain(seed, source, error);
        }
    }
    // Guards against a generator that quietly stops throwing, or stops making lenses.
    if (!process.env.LAMINAR_THROW_SEEDS) {
        expect(thrown).toBeGreaterThan(150);
        expect(ended).toBeGreaterThan(600);
    }
}, 60_000);

for (const backend of selectedBackends().filter((b) => b !== 'reference'))
    for (const seed of range(0, 40))
        (backendAvailable(backend) ? it : it.skip)(
            `${backend} agrees with the reference on seed ${seed}`,
            async () => {
                const source = throwsProgram(seed);
                try {
                    const { output } = run(source);
                    await expectRun(backend, source, { expected: null, output });
                } catch (error) {
                    throw explain(seed, source, error);
                }
            },
            60_000,
        );
