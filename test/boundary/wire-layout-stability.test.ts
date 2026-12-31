// Source names are presentation only: they must never reach a wire fingerprint or a layout. The
// snapshot holds the ABI and wire fingerprints, field order and case numbering of existing
// boundary fixtures, and was recorded before boundary plans carried source names.
import { describe, expect, it } from 'bun:test';
import { compileBoundary } from '@/src/boundary-targets.ts';
import { wireFingerprint } from '@/src/boundary/emit/wire-plan.ts';
import type { ValidatedBoundary } from '@/src/boundary/types.ts';
import type { BoundaryErrorPlan, WireValuePlan } from '@/src/backend/boundary-plan.ts';
import { pascal as optionPascal, fixtureFor, HOSTED } from './option-conformance-corpus.ts';
import { CORPUS, EXPORTS, HOSTED as RECURSIVE_HOSTED } from './recursive-conformance-corpus.ts';
import { buildRich } from './rich.ts';
import { buildBoundaryFixture, type BoundaryFixture } from './fixture.ts';
import { cNativeTarget } from './helpers.ts';

const layout = (plan: WireValuePlan): string => {
    switch (plan.kind) {
        case 'record':
            return `record ${plan.fingerprint} {${plan.fields
                .map((f) => `${f.name}@${f.concreteIndex}: ${layout(f.plan)}`)
                .join(', ')}}`;
        case 'union':
            return `union ${plan.fingerprint} [${plan.cases
                .map((c) => `${c.name}=${c.discriminator}(${c.payload.map(layout).join(', ')})`)
                .join(', ')}]`;
        case 'list':
            return `list<${plan.container}> ${plan.fingerprint} of ${layout(plan.element)}`;
        case 'ref':
            return `ref ${plan.target} ${plan.fingerprint}`;
        default:
            return `${plan.kind} ${plan.fingerprint}`;
    }
};

const errorLayout = (row: BoundaryErrorPlan) => ({
    fingerprint: row.fingerprint,
    cases: row.cases.map(
        (c) => `${c.name}=${c.discriminator}(${c.payload.map(layout).join(', ')})`,
    ),
});

const boundaryOf = (fixture: BoundaryFixture): ValidatedBoundary => {
    const result = fixture.validate();
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
    return result.value;
};

const describeBoundary = (boundary: ValidatedBoundary) => {
    const { c } = compileBoundary(boundary, {
        optimization: { optimize: false },
    });
    return {
        abiFingerprint: boundary.abiFingerprint,
        wireTypes: boundary.wireTypes.order.map((id) =>
            wireFingerprint(boundary.wireTypes.nodes.get(id)!.shape),
        ),
        aggregates: c.aggregates.map((aggregate) => layout(aggregate)),
        errors: c.errors.map(errorLayout),
        calls: [...c.exports, ...c.hosts].map((call) => ({
            symbol: call.symbol,
            parameters: call.signature.parameters.map(layout),
            result: layout(call.signature.result),
            errors: call.signature.errors.fingerprint,
        })),
    };
};

const withSymbols = (
    fixture: BoundaryFixture,
    hosted: readonly string[],
    exports: readonly string[],
): BoundaryFixture => {
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation, n) => ({
                operation: operation.id,
                symbol: hosted[n]!,
            })),
            exports: fixture.exports.map((entry, n) => ({
                definition: entry.definition,
                symbol: exports[n]!,
            })),
        },
    };
    return fixture;
};

describe('wire fingerprints and layouts', () => {
    it('are unchanged for the rich fixture', () => {
        expect(describeBoundary(boundaryOf(buildRich('c-native')))).toMatchSnapshot();
    });

    it('are unchanged for the recursive corpus', () => {
        const fixture = buildBoundaryFixture({
            root: '/main.lm',
            modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': CORPUS },
            operations: RECURSIVE_HOSTED.map((name) => ({
                module: '/Lookup.lm',
                name: `Lookup.${name}`,
                ownerId: 'fixture',
            })),
            exports: EXPORTS.map((name) => ({ name: `app${optionPascal(name)}` })),
            profile: 'c-native',
            target: cNativeTarget,
        });
        withSymbols(
            fixture,
            RECURSIVE_HOSTED.map((name) => `host_${name}`),
            EXPORTS.map((name) => `app_${name}`),
        );
        expect(describeBoundary(boundaryOf(fixture))).toMatchSnapshot();
    });

    it('are unchanged for the option corpus', () => {
        const fixture = withSymbols(
            fixtureFor('c-native', cNativeTarget),
            HOSTED.map((name) => `host_${name}`),
            HOSTED.map((name) => `app_${name}`),
        );
        expect(describeBoundary(boundaryOf(fixture))).toMatchSnapshot();
    });
});
