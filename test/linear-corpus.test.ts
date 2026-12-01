/**
 * The differential test of the value-passing backend, and its coverage ratchet. Every sample
 * of the accepted corpus is lowered, verified, emitted and run, and must give the sample's
 * expected result and output. A sample may instead be rejected as `unsupported-linear`: the
 * snapshot lists those and why, so that each phase visibly shrinks it. Any other failure
 * fails here.
 */
import { describe, expect, it } from 'bun:test';
import { corpus } from './backend/accepted-corpus.ts';
import { expectRun, linearRejection } from './backend/backends.ts';

const rejected: { name: string; construct: string }[] = [];

describe('linear corpus', () => {
    for (const c of corpus)
        it(c.name, async () => {
            const reason = linearRejection(c.source);
            if (reason === undefined) await expectRun('linear', c.source, c);
            else
                rejected.push({
                    name: c.name,
                    construct: reason.replace(/^The linear backend does not support | yet$/g, ''),
                });
        });

    // This reads what the tests above collected, so it does not pass when run alone.
    it('rejects only what the snapshot lists', () => {
        const counts = new Map<string, number>();
        for (const r of rejected) counts.set(r.construct, (counts.get(r.construct) ?? 0) + 1);
        expect({
            samples: corpus.length,
            running: corpus.length - rejected.length,
            reasons: Object.fromEntries(
                [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)),
            ),
            rejected: rejected.map((r) => `${r.name}: ${r.construct}`),
        }).toMatchSnapshot();
    });
});
