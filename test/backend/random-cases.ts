import { expect } from 'bun:test';
import { checkSource } from '../../src/compiler.ts';
import { batchCount, seedBatch } from './batches.ts';
import { checkedEntry, successfulValue } from './checked-entry.ts';
import { backendAvailable, expectRun, selectedBackends } from './backends.ts';
import { ownedLensProgram } from './owned-lens-programs.ts';
import { throwsProgram } from './throws-programs.ts';
import { referenceRun } from './reference-run.ts';

type Generator = 'owned-lens' | 'throws';
const variable = { 'owned-lens': 'LAMINAR_LENS_SEEDS', throws: 'LAMINAR_THROW_SEEDS' };

function generate(kind: Generator, seed: number, tasks: boolean) {
    return kind === 'throws' ? throwsProgram(seed) : ownedLensProgram(seed, { tasks });
}

function evaluate(kind: Generator, source: string) {
    if (kind === 'owned-lens') return referenceRun(checkSource(source));
    const outcome = referenceRun(checkSource(checkedEntry(source)));
    successfulValue(outcome.result);
    return outcome;
}

const explain = (seed: number, source: string, error: unknown) =>
    new Error(`Seed ${seed} failed: ${(error as Error).message}\n\n${source}`);

export function checkRandomBatch(kind: Generator, batch: number, tasks = false) {
    let ended = 0,
        thrown = 0;
    for (const seed of seedBatch(variable[kind], 300, batch)) {
        const source = generate(kind, seed, tasks);
        try {
            const { result, output } = evaluate(kind, source);
            if (tasks) expect(result).toBeNumber();
            else {
                ended += output.match(/^close /gm)?.length ?? 0;
                thrown += output.match(/^caught/gm)?.length ?? 0;
            }
        } catch (error) {
            throw explain(seed, source, error);
        }
    }
    // Each of the four equal-size batches must supply its share of the old
    // whole-range minimum. Custom reproduction ranges have no coverage quota.
    if (!tasks && !process.env[variable[kind]]) {
        expect(ended).toBeGreaterThan((kind === 'throws' ? 600 : 1000) / batchCount);
        if (kind === 'throws') expect(thrown).toBeGreaterThan(150 / batchCount);
    }
}

export function compiledRandomCases(kind: Generator, batch: number) {
    return selectedBackends()
        .filter((b) => b !== 'reference')
        .flatMap((backend) => {
            const enabled = backendAvailable(backend);
            const modes = backend === 'go' && kind === 'owned-lens' ? [false, true] : [false];
            return modes.flatMap((tasks) =>
                seedBatch(variable[kind], tasks ? 20 : 40, batch).map((seed) => ({
                    name: `${backend} agrees with the reference on ${tasks ? 'task ' : ''}seed ${seed}`,
                    enabled,
                    run: async () => {
                        const source = generate(kind, seed, tasks);
                        try {
                            const { result, output } = evaluate(kind, source);
                            await expectRun(backend, source, {
                                expected: tasks ? result : null,
                                output,
                            });
                        } catch (error) {
                            throw explain(seed, source, error);
                        }
                    },
                })),
            );
        });
}
