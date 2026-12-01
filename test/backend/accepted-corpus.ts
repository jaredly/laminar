/**
 * The accepted corpus that every backend runs: the shared execution samples and the test
 * cases of the `.test.lm` snapshot files.
 */
import { checkSource } from '../../src/compiler.ts';
import { executeTypedProgram } from '../../src/eval-typed.ts';
import type { Expectation } from './backends.ts';
import { samples } from './execution-samples.ts';
import { corpusCases, corpusFiles, rejection } from './lm-corpus.ts';

export const snapshots = corpusFiles.map((file) => ({ file, ...corpusCases(file) }));
/** Snapshot cases the checker accepts, with their expected value. */
const accepted = snapshots.flatMap(({ cases }) =>
    cases
        .filter((c) => !rejection(c.source))
        .map((c) => ({
            name: `snapshot: ${c.name}`,
            source: c.source,
            expected: c.expected
                ? c.expected.value
                : executeTypedProgram(checkSource(c.expectedSource)),
        })),
);
export const corpus: ({ name: string; source: string } & Expectation)[] = [...samples, ...accepted];
