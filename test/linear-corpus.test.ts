/**
 * The differential test of the value-passing backend, and its coverage ratchet. Every sample
 * of the accepted corpus is lowered, verified, emitted and run, and must give the sample's
 * expected result and output. A sample may instead be rejected as `unsupported-linear`: the
 * snapshot lists those and why, so that each phase visibly shrinks it. Any other failure
 * fails here. A second set, of samples outside that corpus, is held to the same.
 */
import { describe, expect, it } from 'bun:test';
import { corpus } from './backend/accepted-corpus.ts';
import { linearRejection, type Expectation } from './backend/backends.ts';
import { runCorpusCase } from './backend/corpus-cases.ts';
import {
    nominalRestSamples,
    nominalUnionSamples,
    recordFieldSamples,
    wrapperSamples,
} from './backend/nominal-union-samples.ts';
import { unionSamples } from './backend/union-samples.ts';

/** Samples of records, wrappers and unions that the accepted corpus does not include. */
const others = [
    ...nominalUnionSamples,
    ...wrapperSamples,
    ...recordFieldSamples,
    ...nominalRestSamples,
    ...unionSamples,
];

/** Tests each sample, and then that only what the snapshot lists is rejected. */
function ratchet(title: string, samples: ({ name: string; source: string } & Expectation)[]) {
    const rejected: { name: string; construct: string }[] = [];
    describe(title, () => {
        for (const c of samples)
            it(c.name, async () => {
                const reason = linearRejection(c.source);
                if (reason === undefined) await runCorpusCase('linear', c);
                else
                    rejected.push({
                        name: c.name,
                        construct: reason.replace(
                            /^The linear backend does not support | yet$/g,
                            '',
                        ),
                    });
            });

        // This reads what the tests above collected, so it does not pass when run alone.
        it('rejects only what the snapshot lists', () => {
            const counts = new Map<string, number>();
            for (const r of rejected) counts.set(r.construct, (counts.get(r.construct) ?? 0) + 1);
            expect({
                samples: samples.length,
                running: samples.length - rejected.length,
                reasons: Object.fromEntries(
                    [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)),
                ),
                rejected: rejected.map((r) => `${r.name}: ${r.construct}`),
            }).toMatchSnapshot();
        });
    });
}

ratchet('linear corpus', corpus);
ratchet('linear records, wrappers and unions', others);
