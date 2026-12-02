import { printTypedProgram } from '../typed-ir/print-typed.ts';
import type { OptimizedProgram } from './optimized-ir.ts';
import { verifyOptimizedProgram } from './verify.ts';

/** Stable ordinals refer to semantic instruction order, never allocation addresses. */
export function printOptimizedProgram(input: OptimizedProgram): string {
    verifyOptimizedProgram(input);
    const facts = input.facts.instructions.map(
        (fact, i) =>
            `  ${i}: ${fact.instruction.op} effects=${fact.effects} completion=${fact.completion}`,
    );
    return [
        `optimized v${input.version} passes=${input.passesEnabled ? 'enabled' : 'disabled'}`,
        printTypedProgram(input.body),
        'facts {',
        ...facts,
        '}',
        '',
    ].join('\n');
}
