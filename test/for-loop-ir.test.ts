import { expect, it } from 'bun:test';
import { concreteBlocks, type ConcreteBlock } from '../src/concrete-ir/concrete-ir.ts';
import { lowerConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { printConcreteProgram } from '../src/concrete-ir/print-concrete.ts';
import { verifyConcreteProgram } from '../src/concrete-ir/verify-concrete.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { prepareProgram } from '../src/optimized-ir/optimize.ts';
import { verifyOptimizedProgram } from '../src/optimized-ir/verify.ts';
import { inferRepresentations } from '../src/representations/infer-representations.ts';
import { verifyRepresentations } from '../src/representations/verify-representations.ts';
import { specializeOptimizedProgram } from '../src/specialize/specialize.ts';
import { nestedBlocks, type IRBlock } from '../src/typed-ir/typed-ir.ts';
import { checkSource } from './backend/checked-source.ts';
import { ownedForLoop } from './backend/for-loop-samples.ts';
import { cTestTarget } from './backend/test-target.ts';

const instructions = (b: IRBlock): IRBlock['instructions'] =>
    b.instructions.flatMap((i) => [i, ...nestedBlocks(i).flatMap(instructions)]);

function specialize(source: string) {
    const typed = checkSource(source);
    const optimized = prepareProgram(typed);
    verifyOptimizedProgram(optimized);
    const roots = typed.units
        .filter((unit) => !unit.definition)
        .map((unit) => ({ unit: unit.id, arguments: [] }));
    return specializeOptimizedProgram(optimized, cTestTarget(), roots);
}

it('keeps values from outside a loop across passes and still moves pass-local last uses', () => {
    const specialized = specialize(ownedForLoop.source);
    const entry = specialized.program.units.find((unit) => !unit.definition)!;
    const loop = instructions(entry.entry).find((i) => i.op === 'loop')!;
    const names = new Map(entry.bindings.map((binding) => [binding.place, binding.name]));
    const moved = instructions(loop.body).flatMap((i) =>
        i.op === 'move' ? [names.get(i.slot.place)] : [],
    );
    expect(moved).not.toContain('text');
    expect(moved).not.toContain('words');
    expect(moved).not.toContain('card');
    expect(moved).not.toContain('loopOnly');
    expect(moved).toContain('local');
    expect(executeTypedProgram(specialized.program)).toEqual(ownedForLoop.expected);
    verifyConcreteProgram(lowerConcreteProgram(specialized));
});

it('specializes dependencies inside a pass and verifies the concrete loop body', () => {
    const semantic = specialize(`fn scaled(n: Int) {
    let mut total = 0
    for i in 0..n {
        let term = {value: #scale * i}
        total := dup(~total) + term.value
    }
    total
}
{
    inject scale = 2
    scaled(4)
}`);
    const analysis = inferRepresentations(semantic);
    verifyRepresentations(semantic, analysis);
    const concrete = lowerConcreteProgram(semantic, analysis);
    verifyConcreteProgram(concrete);
    expect(printConcreteProgram(concrete)).toContain('loop {');

    const concreteInstructions = (b: ConcreteBlock): ConcreteBlock['instructions'] =>
        b.instructions.flatMap((i) => [i, ...concreteBlocks(i).flatMap(concreteInstructions)]);
    const forged = structuredClone(concrete);
    const loop = forged.code
        .flatMap((code) => concreteInstructions(code.body))
        .find((i) => i.op === 'loop')!;
    expect(loop.body.layout).not.toBe(loop.out.layout);
    loop.body.layout = loop.out.layout;
    expect(() => verifyConcreteProgram(forged)).toThrow('Concrete block contract mismatch');
});

it('erases structural errors raised inside a pass', () => {
    const semantic = specialize(`try {
    for i in 0..3 { if i == 2 { throw Stop(i) } else { () } }
    0
} catch { Stop(n) -> n }`);
    verifyConcreteProgram(lowerConcreteProgram(semantic));
});
