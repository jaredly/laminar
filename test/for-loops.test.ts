import { expect, it } from 'bun:test';
import { startTypedProgram } from '../src/eval-typed.ts';
import { printTypedProgram } from '../src/typed-ir/print-typed.ts';
import { nestedBlocks, type IRBlock, type Instruction } from '../src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { expectRun } from './backend/backends.ts';
import { checkSource } from './backend/checked-source.ts';
import { cancelledForLoop, forLoopSamples } from './backend/for-loop-samples.ts';

for (const sample of forLoopSamples)
    it(`reference: ${sample.name}`, async () => {
        await expectRun('reference', sample.source, sample);
    });

it('reference cancels a wait inside a loop and ends both scopes', async () => {
    await expectRun('reference', cancelledForLoop.source, cancelledForLoop);
});

it('typed IR rejects a loop that leaves an outer place empty', () => {
    const instructions = (block: IRBlock): Instruction[] =>
        block.instructions.flatMap((i) => [i, ...nestedBlocks(i).flatMap(instructions)]);
    const program = structuredClone(checkSource('for i in 0..3 { i }'));
    const loop = program.units
        .flatMap((unit) => instructions(unit.entry))
        .find((i) => i.op === 'loop')!;
    const counter = loop.body.instructions.find((i) => i.op === 'scalar-read')!;
    if (counter.op !== 'scalar-read') throw new Error('Expected a loop counter read');
    loop.body.cleanup.push({ kind: 'drop-place', slot: counter.slot });
    expect(() => verifyTypedProgram(program)).toThrow('Type mismatch');
});

it('runs one million passes and polls the host during the loop', () => {
    const program = checkSource(`{
        let mut count = 0
        for i in 0..1000000 { count := i + 1 }
        count
    }`);
    expect(printTypedProgram(program)).toContain('loop {');
    const execution = startTypedProgram(program, { maxSteps: 25_000_000, pollEvery: 250_000 });
    let polls = 0;
    for (;;) {
        const step = execution.next();
        if (step.done) {
            expect(step.value).toBe(1_000_000);
            break;
        }
        expect(step.value.op).toBe('poll');
        polls++;
    }
    expect(polls).toBeGreaterThan(20);
}, 30_000);
