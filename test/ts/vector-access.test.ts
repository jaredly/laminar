// Phase 2 of docs/plans/ts-benchmark-improvements-plan.md. These tests pin the read-only
// eligibility analysis against the real AVL and mergesort benchmarks and an otherwise
// identical opaque caller. They never assert emitted output: phase 2 must not change lowering.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { checkSource } from '../backend/checked-source.ts';
import { checkedEntry } from '../../src/entry-boundary.ts';
import { prepareProgram } from '../../src/optimized-ir/optimize.ts';
import type { OptimizedProgram } from '../../src/optimized-ir/optimized-ir.ts';
import type { SemanticType } from '../../src/frontend/elaborated.ts';
import {
    analyzeVectorAccess,
    type AccessDecision,
    type VectorAccessAnalysis,
} from '../../src/backends/ts/vector-access.ts';
import { prepareBenchmark, vectorReadSources } from './vector-read-bench.ts';

setDefaultTimeout(180_000);

const intType: SemanticType = { tag: 'con', name: 'Int', args: [] };
const intTuple = (length: number): SemanticType => ({
    tag: 'tuple',
    items: Array.from({ length }, () => intType),
});

/** Definition identity -> source display name, from each unit's own global binding. */
function displayNames(optimized: OptimizedProgram): Map<string, string> {
    const names = new Map<string, string>();
    for (const unit of optimized.body.units)
        if (unit.definition) {
            const binding = unit.bindings.find(
                (candidate) =>
                    candidate.kind === 'global' && candidate.definition === unit.definition,
            );
            if (binding) names.set(unit.definition, binding.displayName ?? binding.name);
        }
    return names;
}

function analyze(optimized: OptimizedProgram): {
    analysis: VectorAccessAnalysis;
    names: Map<string, string>;
} {
    return { analysis: analyzeVectorAccess(optimized), names: displayNames(optimized) };
}

function named(
    analysis: VectorAccessAnalysis,
    names: ReadonlyMap<string, string>,
    name: string,
): AccessDecision {
    const decision = analysis.decisions.find(
        (candidate) => names.get(candidate.definition) === name,
    );
    if (!decision) throw Error(`No reader decision for ${name}`);
    return decision;
}

function analyzeSource(source: string): {
    analysis: VectorAccessAnalysis;
    names: Map<string, string>;
} {
    return analyze(prepareProgram(checkSource(checkedEntry(source), { mode: 'dual' }), {}));
}

const avlOptimized = prepareProgram(prepareBenchmark('avl-tree'), {});
const sortOptimized = prepareProgram(prepareBenchmark('mergesort'), {});

describe('real AVL readers are eligible vector-field reads', () => {
    const { analysis, names } = analyze(avlOptimized);
    const expected: Record<string, number> = { key: 0, left: 1, right: 2, height: 3 };

    for (const [name, field] of Object.entries(expected))
        it(`${name} reads field ${field} from a proven vector`, () => {
            const decision = named(analysis, names, name);
            expect(decision.eligible).toBe(true);
            expect(decision.reasons).toEqual([]);
            expect(decision.shape).toEqual({
                kind: 'vector-field',
                valueParameter: 1,
                tupleParameter: 1,
                indexParameter: 0,
                field,
                guard: name === 'height' ? 'nonnegative-index' : undefined,
            });
            expect(decision.element).toEqual(intTuple(4));
            expect(decision.fieldType).toEqual(intType);
            expect(analysis.fastReader(decision.definition)).toBe(decision);
        });

    it('proves every call site of all four readers', () => {
        for (const name of Object.keys(expected)) {
            const decision = named(analysis, names, name);
            // A single unproven call edge would leave a reason here.
            expect(decision.reasons).toEqual([]);
        }
    });

    it('is deterministic', () => {
        const first = analyzeVectorAccess(avlOptimized);
        const second = analyzeVectorAccess(avlOptimized);
        expect(second.decisions).toEqual(first.decisions);
        expect(second.decisions.map((decision) => decision.reasons)).toEqual(
            first.decisions.map((decision) => decision.reasons),
        );
    });

    it('records the concrete seed while the definition signature stays generic', () => {
        const decision = named(analysis, names, 'key');
        // Phase 3 must emit the definition's own type variables, not this concrete seed type.
        expect(decision.element).toEqual(intTuple(4));
        const unit = avlOptimized.body.units.find(
            (candidate) =>
                candidate.definition !== undefined && names.get(candidate.definition) === 'key',
        )!;
        const closure = unit.entry.instructions.find((i) => i.op === 'closure');
        if (!closure || closure.op !== 'closure') throw Error('key has no entry closure');
        const fn = unit.functions.find((candidate) => candidate.id === closure.function)!;
        expect(JSON.stringify(fn.parameters[1]!.pattern.type)).toContain('"variable"');
    });

    it('rejects an exported reader', () => {
        const key = named(analysis, names, 'key');
        const exported = analyzeVectorAccess(avlOptimized, {
            exported: new Set([key.definition]),
        });
        expect(exported.fastReader(key.definition)).toBeUndefined();
        const decision = exported.decisions.find(
            (candidate) => candidate.definition === key.definition,
        )!;
        expect(decision.eligible).toBe(false);
        expect(decision.reasons).toContain('exported');
    });
});

describe('mergesort tuple-key reader resolves its generic element through the seed', () => {
    const { analysis, names } = analyze(sortOptimized);

    it('is eligible as a tuple-field read of field 0', () => {
        const decision = named(analysis, names, 'key');
        expect(decision.eligible).toBe(true);
        expect(decision.reasons).toEqual([]);
        expect(decision.shape).toEqual({
            kind: 'tuple-field',
            valueParameter: 0,
            field: 0,
        });
        // The static element type in `merge` is `(t, t)`; only propagation from `kernel`'s
        // `native/array(n, (0, 0))` seed makes the field a concrete `Int`.
        expect(decision.element).toEqual(intTuple(2));
        expect(decision.fieldType).toEqual(intType);
        expect(analysis.fastReader(decision.definition)).toBe(decision);
    });

    it('starts from a still-generic definition type', () => {
        const unit = sortOptimized.body.units.find(
            (candidate) =>
                candidate.definition !== undefined &&
                displayNames(sortOptimized).get(candidate.definition) === 'key',
        )!;
        const closure = unit.entry.instructions.find((i) => i.op === 'closure');
        if (!closure || closure.op !== 'closure') throw Error('key has no entry closure');
        const fn = unit.functions.find((candidate) => candidate.id === closure.function)!;
        expect(JSON.stringify(fn.parameters[0]!.pattern.type)).toContain('"variable"');
    });
});

describe('an opaque caller makes the same reader ineligible', () => {
    // Identical reader body, but the vector root is an injected dependency (#nodes), not a
    // compiler-created `native/array` local, so storage trust cannot be established.
    const opaque = `// laminar: dual
fn key(i, ~nodes) { let (k, _, _, _) = ~nodes[i]
 dup(~k) }
fn useKey(i, ~nodes) { key(i, ~nodes) }
fn run() { let mut v = dup(#nodes)
  useKey(0, ~v) }
{ inject nodes = Vector.array(1, (0, -1, -1, 1))
  run() }`;

    it('rejects with a recorded unproven-caller reason', () => {
        const { analysis, names } = analyzeSource(opaque);
        const decision = named(analysis, names, 'key');
        expect(decision.shape.kind).toBe('vector-field');
        expect(decision.eligible).toBe(false);
        expect(decision.reasons).toContain('unproven-caller');
        expect(analysis.fastReader(decision.definition)).toBeUndefined();
    });
});

describe('a first-class use makes the same reader ineligible', () => {
    const firstClass = `// laminar: dual
fn key(i, ~nodes) { let (k, _, _, _) = ~nodes[i]
 dup(~k) }
{ let mut nodes = Vector.array(1, (0, -1, -1, 1))
  let f = key
  (key(0, ~nodes), f) }`;

    it('rejects with a recorded first-class-use reason', () => {
        const { analysis, names } = analyzeSource(firstClass);
        const decision = named(analysis, names, 'key');
        expect(decision.eligible).toBe(false);
        expect(decision.reasons).toContain('first-class-use');
        expect(analysis.fastReader(decision.definition)).toBeUndefined();
    });
});

describe('an indexed tuple-key helper over a compiler-created vector is eligible', () => {
    it('accepts the phase 1 pair-key fixture', () => {
        const { analysis, names } = analyzeSource(vectorReadSources.pairKey);
        const decision = named(analysis, names, 'key');
        expect(decision.eligible).toBe(true);
        expect(decision.reasons).toEqual([]);
        expect(decision.shape).toEqual({ kind: 'tuple-field', valueParameter: 0, field: 0 });
        expect(decision.element).toEqual(intTuple(2));
        expect(decision.fieldType).toEqual(intType);
    });
});
