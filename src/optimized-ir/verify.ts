import { BackendDiagnostic } from '../backend/target.ts';
import { verifyTypedProgram } from '../typed-ir/verify-ir.ts';
import { graphNodes, indexProgram } from './walk.ts';
import type { OptimizedProgram } from './optimized-ir.ts';

export function verifyOptimizedProgram(input: OptimizedProgram): void {
    const fail = (message: string): never => {
        throw new BackendDiagnostic('invalid-optimized-ir', message);
    };
    if (input.format !== 'laminar-optimized' || input.version !== 1)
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
    for (let i = 0; i < expected.instructions.length; i++) {
        const fact = input.facts.instructions[i];
        if (
            !fact ||
            fact.instruction !== expected.instructions[i]!.instruction ||
            fact.effects !== 'unknown' ||
            fact.completion !== 'unknown'
        )
            fail('Foreign, stale or unsupported instruction facts');
    }
    if (graphNodes(input).some((node) => !Object.isFrozen(node)))
        fail('Optimized IR and facts must be immutable');
}
