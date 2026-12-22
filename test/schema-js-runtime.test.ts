// Generated JavaScript schema runtime (docs/plans/schema-spec-unification.md, Phase 6).
//
// The artifact's descriptor and compact plan table both come from the planner's expanded view,
// the runtime prepares that plan once, and representative values decode and encode with time and
// allocation overhead comparable to the previous hand-written runtime. The timing bound here is
// deliberately generous: it guards against accidental per-operation compilation or rebuilds, not
// microbenchmark noise (run scripts/bench-schema-runtime.ts for measurements).
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { expandSchemaSpec } from '../src/schema/spec.ts';
import { fixtures } from './support/schema-conformance/fixtures.ts';
import { prepareFixture } from './support/schema-conformance/differential.ts';
import { identityOf } from './support/schema-conformance/harness.ts';

setDefaultTimeout(120_000);

const names = ['recordDefaults', 'lists', 'recursiveTree', 'crossModuleNominal'] as const;

const sameValue = (a: unknown, b: unknown): boolean => {
    if (Object.is(a, b)) return true;
    if (Array.isArray(a) && Array.isArray(b))
        return a.length === b.length && a.every((one, index) => sameValue(one, b[index]));
    if (a && b && typeof a === 'object' && typeof b === 'object') {
        if (Array.isArray(a) || Array.isArray(b)) return false;
        const ak = Object.keys(a);
        const bk = Object.keys(b);
        return (
            ak.length === bk.length &&
            ak.every(
                (key, index) =>
                    key === bk[index] &&
                    sameValue(
                        (a as Record<string, unknown>)[key],
                        (b as Record<string, unknown>)[key],
                    ),
            )
        );
    }
    return false;
};

const fixtureOf = (name: (typeof names)[number]) => {
    const found = fixtures.find((one) => one.name === name);
    if (!found) throw Error(`No fixture named ${name}`);
    return found;
};

describe('generated JavaScript schema runtime', () => {
    it('builds the descriptor and plan table from the planner expansion and prepares once', () => {
        for (const name of names) {
            const fixture = fixtureOf(name);
            const state = prepareFixture(fixture);
            const expanded = expandSchemaSpec(identityOf(fixture), state.shapes);
            expect(sameValue(state.artifact.descriptor, expanded)).toBe(true);
            expect(state.artifact.runtime).toContain('const __plan = ');
            expect(state.artifact.runtime.match(/__prepare\(__plan\);/g)).toHaveLength(1);
            // The text encoder and float view are shared, not allocated per string or float.
            expect(state.artifact.runtime.match(/new TextEncoder\(\)/g)).toHaveLength(1);
            expect(state.artifact.runtime.match(/new DataView\(/g)).toHaveLength(1);
        }
    });

    it('decodes and encodes representative shapes within a bounded per-operation budget', () => {
        const iterations = 500;
        for (const name of names) {
            const fixture = fixtureOf(name);
            const state = prepareFixture(fixture);
            const value = fixture.accept[0]!.value;
            for (let index = 0; index < 50; index++) {
                state.runtime.decode(value);
                state.runtime.encodeInput(value);
            }
            const decodeStart = performance.now();
            for (let index = 0; index < iterations; index++) {
                const decoded = state.runtime.decode(value);
                if (!decoded.ok) throw Error(`${name}: decode rejected a representative value`);
            }
            const decodeUs = ((performance.now() - decodeStart) * 1000) / iterations;
            const encodeStart = performance.now();
            for (let index = 0; index < iterations; index++) {
                const encoded = state.runtime.encodeInput(value);
                if (!encoded.ok || !encoded.bytes) throw Error(`${name}: encodeInput failed`);
            }
            const encodeUs = ((performance.now() - encodeStart) * 1000) / iterations;
            // Typical values are a few microseconds; a whole millisecond per operation would mean
            // something rebuilds per call or a shape became pathological.
            expect([name, decodeUs < 1000]).toEqual([name, true]);
            expect([name, encodeUs < 1000]).toEqual([name, true]);
        }
    });
});
