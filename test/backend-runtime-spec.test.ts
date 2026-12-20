import { describe, expect, test } from 'bun:test';
import { helperContract, runtimeHelpers, type HelperVector } from '../src/backend/runtime-spec.ts';
import { report } from '../src/runtime-values.ts';
import { checkSource } from './backend/checked-source.ts';
import { checkedEntry } from './backend/checked-entry.ts';
import { referenceRun } from './backend/reference-run.ts';

type Variant = { kind: 'variant'; name: string; items: unknown[] };

/**
 * The reference evaluator's outcome for a vector: what the entry returned or raised, and what it
 * printed. Each vector is checked against the table's expected outcome.
 */
function runVector(vector: HelperVector): void {
    const { result, output } = referenceRun(checkSource(checkedEntry(vector.source)));
    expect(output).toBe(vector.output ?? '');
    const top = result as Variant;
    if ('returns' in vector) {
        expect(top.name).toBe('CorpusReturned');
        expect(report(top.items[0])).toEqual(vector.returns);
    } else {
        expect(top.name).toBe('CorpusFailed');
        const error = top.items[0] as Variant;
        expect(error.name).toBe(vector.error);
        expect(report(error.items)).toEqual([...(vector.payload ?? [])]);
    }
}

describe('runtime helper table', () => {
    // The runtime imports whose registry entry says they may raise, but whose
    // `native-semantics.ts` entry says they cannot. Pinned here until that data is corrected.
    const mayThrowDisagreement = new Set(['write']);

    for (const spec of runtimeHelpers) {
        describe(spec.name, () => {
            const contract = helperContract(spec);

            test('names a registered import, or a display rule', () => {
                if (!contract) {
                    expect(spec.display).toBeDefined();
                    return;
                }
                expect(contract.arguments.length).toBe(spec.arguments.length);
            });

            test('declares only errors its import may raise', () => {
                if (!contract) return;
                for (const vector of spec.vectors)
                    if ('error' in vector) expect(contract.errors).toContain(vector.error);
            });

            test('may raise exactly when its errors say so', () => {
                if (!contract || mayThrowDisagreement.has(spec.native!)) return;
                expect(contract.mayThrow).toBe(contract.errors.length > 0);
            });

            for (const vector of spec.vectors) test(vector.name, () => runVector(vector));
        });
    }
});
