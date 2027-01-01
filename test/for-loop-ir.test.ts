/**
 * What the shared passes make of a `loop` (docs/done/for-loops-plan.md, Phase 9). The reference
 * evaluator runs what each target will lower, and every verifier reads it.
 */
import { describe, expect, it } from 'bun:test';
import { concreteBlocks, type ConcreteBlock } from '../src/concrete-ir/concrete-ir.ts';
import { lowerConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { printConcreteProgram } from '../src/concrete-ir/print-concrete.ts';
import { verifyConcreteProgram } from '../src/concrete-ir/verify-concrete.ts';
import { checkedEntry } from '../src/entry-boundary.ts';
import { factsOf } from '../src/optimized-ir/facts.ts';
import { prepareProgram } from '../src/optimized-ir/optimize.ts';
import { printOptimizedProgram } from '../src/optimized-ir/print.ts';
import { verifyOptimizedProgram } from '../src/optimized-ir/verify.ts';
import { inferRepresentations } from '../src/representations/infer-representations.ts';
import { verifyRepresentations } from '../src/representations/verify-representations.ts';
import { specializeOptimizedProgram } from '../src/specialize/specialize.ts';
import {
    nestedBlocks,
    type Instruction,
    type IRBlock,
    type TypedProgram,
} from '../src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { checkSource } from './backend/checked-source.ts';
import {
    builtInLoopSamples,
    cancelledBuiltInLoop,
    ownedLoopSamples,
} from './backend/for-loop-samples.ts';
import { internalOutputBindings } from './backend/internal-output.ts';
import { referenceRun } from './backend/reference-run.ts';
import { cTestTarget } from './backend/test-target.ts';

function specialize(typed: TypedProgram, optimize = true) {
    const optimized = prepareProgram(typed, { optimize });
    verifyOptimizedProgram(optimized);
    const roots = typed.units
        .filter((unit) => !unit.definition)
        .map((unit) => ({ unit: unit.id, arguments: [] }));
    const specialized = specializeOptimizedProgram(optimized, cTestTarget(), roots);
    verifyTypedProgram(specialized.program);
    return { optimized, specialized };
}
function lower(source: string) {
    const { specialized } = specialize(checkSource(source));
    const analysis = inferRepresentations(specialized);
    const concrete = lowerConcreteProgram(specialized, analysis);
    return { specialized, analysis, concrete };
}
const instructions = (b: IRBlock): Instruction[] =>
    b.instructions.flatMap((i) => [i, ...nestedBlocks(i).flatMap(instructions)]);
const concreteInstructions = (b: ConcreteBlock): ConcreteBlock['instructions'] =>
    b.instructions.flatMap((i) => [i, ...concreteBlocks(i).flatMap(concreteInstructions)]);
type Loop = Extract<Instruction, { op: 'loop' }>;
const bodies = (p: TypedProgram) =>
    p.units.flatMap((unit) =>
        [unit.entry, ...unit.functions.map((f) => f.body)].map((body) => ({ unit, body })),
    );
const loops = (p: TypedProgram) =>
    bodies(p).flatMap(({ unit, body }) =>
        instructions(body).flatMap((i) => (i.op === 'loop' ? [{ unit, loop: i as Loop }] : [])),
    );

describe('a program with loops means the same', () => {
    const same = (source: string, optimize: boolean) => {
        const typed = checkSource(checkedEntry(source), {
            serviceBindings: internalOutputBindings(),
        });
        const expected = referenceRun(typed);
        const { optimized, specialized } = specialize(typed, optimize);
        expect(loops(specialized.program)).not.toEqual([]);
        expect(referenceRun(optimized.body)).toEqual(expected);
        expect(referenceRun(specialized.program)).toEqual(expected);
        const analysis = inferRepresentations(specialized);
        verifyRepresentations(specialized, analysis);
        const concrete = lowerConcreteProgram(specialized, analysis);
        verifyConcreteProgram(concrete);
        expect(printConcreteProgram(concrete)).toContain('loop');
        return optimized;
    };
    for (const { name, source } of builtInLoopSamples)
        it(name, () => void same(source, true), 30_000);
    for (const { name, source } of ownedLoopSamples)
        it(`without optimization: ${name}`, () => void same(source, false), 30_000);
    it('where a task is cancelled in a pass', () => {
        expect(printOptimizedProgram(same(cancelledBuiltInLoop.source, true))).toContain('loop');
    });
});

describe('what a pass may take', () => {
    it('is what it bound, and nothing from outside, however late it reads that', () => {
        const { specialized } = specialize(checkSource(ownedLoopSamples[0]!.source));
        const { unit, loop } = loops(specialized.program)[0]!;
        const names = new Map(unit.bindings.map((b) => [b.place, b.name]));
        const moved = instructions(loop.body).flatMap((i) =>
            i.op === 'move' ? [names.get(i.slot.place)] : [],
        );
        expect(moved).toContain('local');
        for (const outer of ['word', 'words', 'card', 'loopOnly'])
            expect(moved).not.toContain(outer);
    });
    it('is not a parameter, which the caller then keeps', () => {
        const handed = (body: string) => {
            const { specialized } = specialize(
                checkSource(
                    `fn f(s: String, c: List(Int)) { ${body} }\n{ let _ = f("a\${1}", [2])\n 0 }`,
                ),
            );
            return specialized.program.units
                .flatMap((u) => u.functions)
                .find((f) => f.type.args.length === 2)!.handed;
        };
        expect(handed('[s]')).toEqual([0]);
        expect(handed('for x in c { let k = [s]\n let _ = [k]\n () }\n 0')).toBeUndefined();
        expect(handed('for x in c { let k = [s]\n let _ = [k]\n () }\n [s]')).toEqual([0]);
    });
    /** The facts of the one entry of `source`, which has one loop, and the names of its places. */
    const facts = (source: string) => {
        const optimized = prepareProgram(checkSource(source));
        const { unit, loop } = loops(optimized.body)[0]!;
        const names = new Map(unit.bindings.map((b) => [b.place, b.name]));
        return { unit, names, pass: instructions(loop.body), index: factsOf(optimized) };
    };
    it('is not moved for the last time if it is from outside', () => {
        const { unit, names, pass, index } = facts(`try { let mut outer = "a"
 for i in 0..2 { let mut inner = "\${i}"
   let mut last = inner
   if i == 1 { throw Stop(outer, last) } else { () } }
 "" } catch { Stop(a, b) -> "\${a}\${b}" }`);
        const moves = pass.flatMap((i) => (i.op === 'move' ? [names.get(i.slot.place)] : []));
        expect(moves).toContain('outer');
        const terminal = index.storage
            .find(({ root }) => root === unit.entry)!
            .releaseTerminalMoves.map((i) => names.get(i.slot.place));
        expect(terminal).toContain('inner');
        expect(terminal).not.toContain('outer');
    });
    it('is not what a lens from outside held as the loop began', () => {
        const { pass, index } = facts(`{ let l = [1, 2]
 let mut n = 1
 { let p = ~n
   for ~x in ~l { p = dup(~x) } }
 n }`);
        const outer = index.instructions.filter(
            ({ instruction: i, ownership }) =>
                i.op === 'acquire' && pass.includes(i) && !!i.slot.permit && !!ownership,
        );
        expect(outer).not.toEqual([]);
        expect(outer.map(({ ownership }) => ownership!.version)).toEqual(
            outer.map(() => 'unknown'),
        );
    });
});

describe('the concrete IR', () => {
    it('has the lens on each element, at a layout of its own', () => {
        const { specialized, analysis, concrete } = lower(
            '{ let mut l = ["a"]\n for mut ~x in ~l { x = "b" }\n l }',
        );
        const found = (program: typeof concrete) =>
            program.code
                .flatMap((code) => concreteInstructions(code.body))
                .flatMap((i) => (i.op === 'loop' ? [i] : []))[0]!;
        const listEach = (program: typeof concrete) => {
            const each = found(program).each;
            if (each?.kind !== 'list') throw new Error('Expected a loop over a list');
            return each;
        };
        const each = listEach(concrete);
        expect(concrete.layouts.find((l) => l.id === each.element.layout)?.origin.kind).toBe(
            'lens',
        );
        expect(printConcreteProgram(concrete)).toMatch(/loop .+ in /);

        const relaid = structuredClone(concrete);
        listEach(relaid).element.layout = found(relaid).out.layout;
        expect(() => verifyConcreteProgram(relaid)).toThrow('Loop contract changed');
        const pass = structuredClone(concrete);
        expect(found(pass).body.layout).not.toBe(found(pass).out.layout);
        found(pass).body.layout = found(pass).out.layout;
        expect(() => verifyConcreteProgram(pass)).toThrow('Concrete block contract mismatch');

        const forged = structuredClone(analysis);
        for (const record of [...forged.entries, ...forged.variants])
            record.values = record.values.filter((v) => v.value !== each.element.id);
        expect(() => verifyRepresentations(specialized, forged)).toThrow(
            'Missing temporary annotation',
        );
    });
    it('has loops that read a dependency and throw a structural error', () => {
        const { concrete } = lower(`fn scaled(n: Int) {
    let mut total = 0
    for i in 0..n {
        let term = {value: #scale * i}
        if term.value > 9 { throw Big(term.value) } else { total = dup(~total) + term.value }
    }
    total
}
{ inject scale = 2
  try { scaled(9) } catch { Big(n) -> n } }`);
        verifyConcreteProgram(concrete);
        expect(printConcreteProgram(concrete)).toContain('loop');
    });
});
