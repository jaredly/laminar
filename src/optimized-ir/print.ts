import { printTypedProgram } from '../typed-ir/print-typed.ts';
import type { OptimizedProgram } from './optimized-ir.ts';
import { verifyOptimizedProgram } from './verify.ts';

/** Stable ordinals refer to semantic instruction order, never allocation addresses. */
export function printOptimizedProgram(input: OptimizedProgram): string {
    verifyOptimizedProgram(input);
    const facts = input.facts.instructions.map((fact, i) => {
        const effects =
            typeof fact.effects === 'string' ? fact.effects : JSON.stringify(fact.effects);
        const completion =
            typeof fact.completion === 'string'
                ? fact.completion
                : JSON.stringify(
                      fact.completion.map((c) => ({ kind: c.kind, origin: c.body.origin })),
                  );
        const provenance =
            fact.provenance === 'unknown' ? '' : ` provenance=${JSON.stringify(fact.provenance)}`;
        const escape = fact.escape === 'unknown' ? '' : ` escape=${fact.escape}`;
        return `  ${i}: ${fact.instruction.op} effects=${effects} completion=${completion}${provenance}${escape}`;
    });
    return [
        `optimized v${input.version} passes=${input.passesEnabled ? 'enabled' : 'disabled'}`,
        printTypedProgram(input.body),
        'facts {',
        ...facts,
        '}',
        '',
    ].join('\n');
}
