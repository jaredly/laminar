import { BackendDiagnostic } from '../backend/target.ts';
import { verifyTypedProgram } from '../typed-ir/verify-ir.ts';
import { graphNodes, indexProgram } from './walk.ts';
import type { OptimizedProgram } from './optimized-ir.ts';

export function verifyOptimizedProgram(input: OptimizedProgram): void {
    const fail = (message: string): never => {
        throw new BackendDiagnostic('invalid-optimized-ir', message);
    };
    if (input.format !== 'laminar-optimized' || input.version !== 3)
        fail('Unsupported optimized IR format/version');
    verifyTypedProgram(input.body);
    if (typeof input.passesEnabled !== 'boolean') fail('Missing optimization policy');
    if (input.facts.body !== input.body) fail('Foreign or stale optimized facts');
    const expected = indexProgram(input.body);
    for (const key of ['nodes', 'units', 'blocks'] as const) {
        const actual = input.facts[key];
        if (actual.length !== expected[key].length) fail(`Foreign or stale optimized ${key}`);
        for (let i = 0; i < expected[key].length; i++)
            if (actual[i] !== expected[key][i]) fail(`Foreign or stale optimized ${key}`);
    }
    if (input.facts.instructions.length !== expected.instructions.length)
        fail('Foreign, stale or unsupported instruction facts');
    const bodyNodes = new Set(expected.nodes);
    const sameFact = (actual: unknown, wanted: unknown): boolean => {
        if (!wanted || typeof wanted !== 'object') return actual === wanted;
        if (bodyNodes.has(wanted)) return actual === wanted;
        if (
            !actual ||
            typeof actual !== 'object' ||
            Array.isArray(actual) !== Array.isArray(wanted)
        )
            return false;
        if (Array.isArray(wanted) && (actual as unknown[]).length !== wanted.length) return false;
        const keys = Object.keys(wanted);
        return (
            keys.length === Object.keys(actual).length &&
            keys.every(
                (key) =>
                    Object.hasOwn(actual, key) &&
                    sameFact(
                        (actual as Record<string, unknown>)[key],
                        (wanted as Record<string, unknown>)[key],
                    ),
            )
        );
    };
    if (!sameFact(input.facts.checked, expected.checked))
        fail('Foreign or stale checked-error permissions');
    if (!sameFact(input.facts.uses, expected.uses)) fail('Foreign or stale use index');
    if (!sameFact(input.facts.storage, expected.storage))
        fail('Foreign or stale storage permissions');
    if (!sameFact(input.facts.completions, expected.completions))
        fail('Foreign or stale completion summaries');
    for (let i = 0; i < expected.instructions.length; i++) {
        const fact = input.facts.instructions[i];
        if (
            !fact ||
            fact.instruction !== expected.instructions[i]!.instruction ||
            !sameFact(fact.completionEdges, expected.instructions[i]!.completionEdges) ||
            !sameFact(fact.ownership, expected.instructions[i]!.ownership) ||
            !sameFact(fact.focus, expected.instructions[i]!.focus) ||
            !sameFact(fact.call, expected.instructions[i]!.call) ||
            !sameFact(fact.effects, expected.instructions[i]!.effects) ||
            !sameFact(fact.completion, expected.instructions[i]!.completion) ||
            !sameFact(fact.provenance, expected.instructions[i]!.provenance) ||
            fact.escape !== expected.instructions[i]!.escape
        )
            fail('Foreign, stale or unsupported instruction facts');
    }
    if (graphNodes(input).some((node) => !Object.isFrozen(node)))
        fail('Optimized IR and facts must be immutable');
}
