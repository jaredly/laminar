// Schema conformance suite (docs/plans/schema-spec-unification.md, Phases 1 and 2).
//
// Phase 1 corpus: every fixture's Laminar modules analyze, derive and publish an artifact with an
// explicit descriptor; derivation-time compilation cases report their recorded diagnostics.
//
// Phase 2 differential: each fixture is executed through the generated Laminar codec (checked
// program on the reference evaluator) and the JS artifact from `generateSchemaArtifactFromShapes`,
// and every observation is compared with the fixture contract and with the other codec:
// accept/reject decisions, error codes, paths and expected text, canonical decoded values,
// canonical transport bytes (JS `encodeInput` against the golden bytes, and Laminar
// `Schema.decodeBytes` of them), encode/decode round trips and the published descriptor. Named
// shapes (a type published by a larger program's shape map) must generate the same artifact as
// their own fixture. Disagreements are fixed in the implementation or listed with a reason and
// resolving phase in ./support/schema-conformance/blockers.ts; none is frozen into a fixture.
//
// Run one fixture with `bun test ./test/schema-conformance.test.ts -t '<fixture name>'`.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { checkProgram, MemoryModuleHost } from './module-check.ts';
import { CompileError } from './backend/checked-source.ts';
import { generateSchemaArtifactFromShapes } from '../src/schema-js.ts';
import { schemaTransportVersion } from '../src/schema-shapes.ts';
import { blockers, stale, unexplained } from './support/schema-conformance/blockers.ts';
import {
    findNamedShapePairs,
    prepareFixture,
    runDifferential,
    runNamedShape,
    runtimeOf,
} from './support/schema-conformance/differential.ts';
import {
    compilationCases,
    fixtures,
    type RejectCase,
} from './support/schema-conformance/fixtures.ts';
import { deliberateGaps, ruleCoverage } from './support/schema-conformance/inventory.ts';
import { identityOf } from './support/schema-conformance/harness.ts';

setDefaultTimeout(120_000);

const codecsOf = (rejected: RejectCase): readonly ('js' | 'laminar')[] =>
    rejected.codecs ?? (rejected.input.kind === 'value' ? ['js', 'laminar'] : ['laminar']);

const describeMismatches = (
    found: readonly { fixture: string; case: string; aspect: string; detail: string }[],
) => found.map((one) => `${one.fixture}/${one.case} [${one.aspect}] ${one.detail}`);

describe('schema conformance fixtures: corpus and inventory', () => {
    it('is well-typed data whose modules analyze and whose root schemas derive', () => {
        expect(schemaTransportVersion).toBe(3);
        const names = new Set<string>();
        for (const fixture of fixtures) {
            expect(names.has(fixture.name)).toBe(false);
            names.add(fixture.name);
            expect(fixture.description.length).toBeGreaterThan(0);
            expect(Object.hasOwn(fixture.modules, fixture.root.path)).toBe(true);
            expect(fixture.modules[fixture.root.path]).toContain('derive schema');
            expect(fixture.accept.length).toBeGreaterThan(0);
            expect(Array.isArray(fixture.reject)).toBe(true);
            const state = prepareFixture(fixture);
            expect(state.shapes.has(identityOf(fixture))).toBe(true);
            expect(state.artifact.transportVersion).toBe(schemaTransportVersion);
            expect(state.artifact.runtime.length).toBeGreaterThan(0);
            expect((state.artifact.descriptor as { kind?: unknown }).kind).toBeDefined();
            const acceptNames = new Set<string>();
            for (const accepted of fixture.accept) {
                expect(acceptNames.has(accepted.name)).toBe(false);
                acceptNames.add(accepted.name);
                expect(accepted.name.length).toBeGreaterThan(0);
                expect(accepted.value !== undefined).toBe(true);
                expect(accepted.bytes.length).toBeGreaterThan(0);
                expect(
                    accepted.bytes.every(
                        (byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255,
                    ),
                ).toBe(true);
            }
            const rejectNames = new Set<string>();
            for (const rejected of fixture.reject) {
                expect(rejectNames.has(rejected.name)).toBe(false);
                rejectNames.add(rejected.name);
                expect(rejected.errors.length).toBeGreaterThan(0);
                for (const error of rejected.errors) {
                    expect(typeof error.code).toBe('string');
                    expect(Array.isArray(error.path)).toBe(true);
                }
                if (rejected.input.kind === 'input') {
                    expect(rejected.input.source).toContain('Schema.Input.');
                    expect(codecsOf(rejected)).toEqual(['laminar']);
                }
            }
            for (const one of fixture.validatorOnly ?? []) {
                expect(one.name.length).toBeGreaterThan(0);
                if (one.accept) expect(one.errors).toBeUndefined();
                else expect(one.errors?.length ?? 0).toBeGreaterThan(0);
            }
        }
        const compilationNames = new Set<string>();
        for (const one of compilationCases) {
            expect(compilationNames.has(one.name)).toBe(false);
            compilationNames.add(one.name);
            expect(one.source.length).toBeGreaterThan(0);
            if (one.requiredCodes.length === 0) expect(one.messageContains).toBeUndefined();
        }
        const knownFixtures = new Set([...fixtures.map((one) => one.name), 'compilationCases']);
        for (const entry of ruleCoverage) {
            expect(entry.rule.length).toBeGreaterThan(0);
            if (entry.status === 'covered') {
                expect(entry.fixtures?.length ?? 0).toBeGreaterThan(0);
                for (const name of entry.fixtures ?? []) expect(knownFixtures.has(name)).toBe(true);
            } else {
                expect(entry.note?.length ?? 0).toBeGreaterThan(0);
            }
        }
        expect(deliberateGaps.length).toBeGreaterThan(0);
        for (const gap of deliberateGaps) {
            expect(gap.rule.length).toBeGreaterThan(0);
            expect(gap.note.length).toBeGreaterThan(0);
        }
    });
});

describe('schema conformance differential: Laminar codec against the JS artifact', () => {
    // One test per fixture, so a single fixture runs with `-t '<name>'`.
    for (const fixture of fixtures)
        it(fixture.name, () => {
            const found = runDifferential(fixture);
            // Every disagreement is either explained by a documented blocker or fails the test.
            expect(describeMismatches(unexplained(found))).toEqual([]);
            // A blocker that no longer reproduces was fixed: delete it from blockers.ts.
            expect(stale(fixture.name, found)).toEqual([]);
        });
});

describe('schema conformance differential: named shapes', () => {
    const pairs = findNamedShapePairs(fixtures);
    it('finds fixtures whose root type is published by another fixture', () => {
        expect(pairs.length).toBeGreaterThan(0);
    });
    for (const { host, named } of pairs)
        it(`${named.name} published by ${host.name}`, () => {
            expect(describeMismatches(runNamedShape(host, named))).toEqual([]);
        });
    for (const fixture of fixtures)
        it(`every shape published for ${fixture.name} generates a runtime`, () => {
            const state = prepareFixture(fixture);
            expect(state.shapes.has(identityOf(fixture))).toBe(true);
            for (const [identity, schema] of state.shapes) {
                const artifact = generateSchemaArtifactFromShapes(state.shapes, identity, {
                    ...(fixture.ints ? { ints: fixture.ints } : {}),
                });
                expect([identity, artifact.transportVersion]).toEqual([
                    identity,
                    schemaTransportVersion,
                ]);
                expect([identity, artifact.typeName.length > 0]).toEqual([identity, true]);
                // The runtime evaluates and exposes the generated entry points.
                const runtime = runtimeOf(artifact);
                expect([schema.name, typeof runtime.decode]).toEqual([schema.name, 'function']);
                expect([schema.name, typeof runtime.encodeInput]).toEqual([
                    schema.name,
                    'function',
                ]);
            }
        });
});

describe('schema conformance differential: documented blockers', () => {
    it('lists only real fixtures and cases, each with a reason and a resolving phase', () => {
        const byName = new Map(fixtures.map((one) => [one.name, one]));
        const ids = new Set<string>();
        for (const blocker of blockers) {
            expect(ids.has(blocker.id)).toBe(false);
            ids.add(blocker.id);
            const fixture = byName.get(blocker.fixture);
            expect([blocker.id, fixture !== undefined]).toEqual([blocker.id, true]);
            expect(blocker.reason.length).toBeGreaterThan(0);
            expect(blocker.resolution.length).toBeGreaterThan(0);
            expect([4, 5, 6]).toContain(blocker.phase);
            for (const name of blocker.cases) {
                if (name === '*') continue;
                const known =
                    fixture!.accept.some((one) => one.name === name) ||
                    fixture!.reject.some(
                        (one) => one.name === name && codecsOf(one).length === 2,
                    ) ||
                    (fixture!.validatorOnly ?? []).some((one) => one.name === name);
                expect([blocker.id, name, known]).toEqual([blocker.id, name, true]);
            }
        }
    });
});

describe('schema conformance fixtures: derivation compilation cases', () => {
    it('reports the recorded diagnostics and accepts productive recursive shapes', () => {
        for (const one of compilationCases) {
            let diagnostics: { code: string; message: string }[] = [];
            try {
                checkProgram(
                    { id: '/app/main.lm', path: '/app/main.lm', text: one.source },
                    {
                        host: new MemoryModuleHost((one.modules ?? {}) as Record<string, string>),
                        mode: one.mode ?? 'dual',
                        ...(one.ints ? { ints: one.ints } : {}),
                    },
                );
            } catch (error) {
                if (!(error instanceof CompileError)) throw error;
                diagnostics = error.diagnostics.map((diagnostic) => ({
                    code: diagnostic.code,
                    message: diagnostic.message,
                }));
            }
            const found = diagnostics.map((diagnostic) => diagnostic.code);
            if (one.requiredCodes.length === 0) {
                expect([one.name, found]).toEqual([one.name, []]);
            } else {
                for (const code of one.requiredCodes)
                    expect([one.name, found.includes(code)]).toEqual([one.name, true]);
            }
            for (const text of one.messageContains ?? []) {
                const messages = diagnostics.map((diagnostic) => diagnostic.message).join('\n');
                expect([one.name, messages.includes(text)]).toEqual([one.name, true]);
            }
        }
    });
});
