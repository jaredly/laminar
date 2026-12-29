/**
 * Arms with several patterns in generated TypeScript, checked strictly and run under Bun and Node.
 * `gate` compares the result, the output and what is disposed of with the reference evaluator.
 */
import { it, setDefaultTimeout } from 'bun:test';
import { asOneArm, orPatternSamples } from '../backend/or-pattern-samples.ts';
import { gate } from './phase6-gate.ts';

setDefaultTimeout(180_000);

it('does what the reference does for an arm with several patterns', () => {
    gate(
        orPatternSamples.map(({ name, marked }) => ({ name, source: asOneArm(marked) })),
        'or_patterns',
    );
});
