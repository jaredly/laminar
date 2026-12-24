import { factsOf } from '@/src/optimized-ir/facts.ts';
import { expect, test } from 'bun:test';
import { checkSource, compileSource } from '../backend/checked-source.ts';
import { goTarget } from '@/src/backend/target.ts';
import { cTestTarget } from '@/test/backend/test-target.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { walkProgram } from '@/src/optimized-ir/walk.ts';
import { specializeOptimizedProgram } from '@/src/specialize/specialize.ts';
import { inferRepresentations } from '@/src/representations/infer-representations.ts';
import { verifyRepresentations } from '@/src/representations/verify-representations.ts';
import { verifyConcreteProgram } from '@/src/concrete-ir/verify-concrete.ts';
import {
    concreteBlocks,
    type ConcreteBlock,
    type ConcreteProgram,
} from '@/src/concrete-ir/concrete-ir.ts';
import type { Instruction, TypedProgram } from '@/src/typed-ir/typed-ir.ts';
import { buildAndRun } from '@/src/backends/c/build.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
import { executionEnabled, expectRun, selectedBackends } from '../backend/backends.ts';
import { witnesses } from './fixtures.ts';

const instructions = (p: TypedProgram) => {
    const result: Instruction[] = [];
    walkProgram(p, (i) => result.push(i));
    return result;
};
const concreteInstructions = (p: ConcreteProgram) => {
    const walk = (b: ConcreteBlock): ConcreteBlock['instructions'] =>
        b.instructions.flatMap((i) => [i, ...concreteBlocks(i).flatMap(walk)]);
    return p.code.flatMap((c) => walk(c.body));
};

for (const target of [goTarget('test'), cTestTarget('test')]) {
    test(`${target.abi}: canonical native identity and reads survive every native boundary`, () => {
        const original = checkSource(witnesses[0]!.source);
        const before = JSON.stringify(original);
        const optimized = prepareProgram(original);
        const semantic = specializeOptimizedProgram(optimized, target, [
            { unit: original.units.at(-1)!.id, arguments: [] },
        ]);
        const ops = instructions(semantic.program);
        expect(ops.filter((i) => i.op === 'scalar-read')).toHaveLength(2);
        expect(ops.filter((i) => i.op === 'native').length).toBeGreaterThan(0);
        expect(ops.some((i) => i.op === 'acquire')).toBe(false);
        expect(
            ops.some((i) => i.op === 'global' && i.instance.definition.startsWith('native/')),
        ).toBe(false);
        expect(
            ops.every((i) => !factsOf(optimized).instructions.some((f) => f.instruction === i)),
        ).toBe(true);
        expect(JSON.stringify(original)).toBe(before);
        const compiled = compileSource(witnesses[0]!.source, { target });
        const lowered = concreteInstructions(compiled.concrete());
        expect(lowered.filter((i) => i.op === 'scalar-read')).toHaveLength(2);
        for (const i of lowered.filter((i) => i.op === 'native')) {
            expect(compiled.concrete().wrappers.find((w) => w.id === i.wrapper)).toMatchObject({
                kind: 'native',
                definition: i.instance.definition,
                abi: i.abi,
            });
        }
        const disabled = compileSource(witnesses[0]!.source, {
            target,
            optimization: { optimize: false },
        });
        expect(
            concreteInstructions(disabled.concrete()).some(
                (i) => i.op === 'scalar-read' || i.op === 'native',
            ),
        ).toBe(false);
        expect(() =>
            verifyConcreteProgram(JSON.parse(JSON.stringify(compiled.concrete()))),
        ).not.toThrow();
    });
}

test('substitution reruns scalar recognition without treating generic T as scalar', () => {
    const source =
        'fn copy(mut ~x) {dup(~x)}\n{let mut n = 3\nlet mut pair = (4,5)\n(copy(~n),copy(~pair))}';
    const original = checkSource(source),
        optimized = prepareProgram(original);
    expect(instructions(optimized.body).some((i) => i.op === 'scalar-read')).toBe(false);
    const semantic = specializeOptimizedProgram(optimized, goTarget('test'), [
        { unit: original.units.at(-1)!.id, arguments: [] },
    ]);
    const ops = instructions(semantic.program);
    expect(ops.filter((i) => i.op === 'scalar-read')).toHaveLength(1);
    expect(ops.some((i) => i.op === 'copy-read')).toBe(true);
    const analysis = inferRepresentations(semantic);
    expect(() =>
        verifyRepresentations(semantic, JSON.parse(JSON.stringify(analysis))),
    ).not.toThrow();
    expect(instructions(optimized.body).some((i) => i.op === 'scalar-read')).toBe(false);
});

test('independent representation and concrete verification reject forged native/read annotations', () => {
    const compiled = compileSource(witnesses[0]!.source, { target: goTarget('test') });
    const analysis = structuredClone(compiled.concrete().analysis);
    const native = analysis.variants
        .flatMap((v) => v.calls)
        .find((c) => c.callee?.kind === 'native')!;
    native.target = 'native/not';
    expect(() => verifyRepresentations(compiled.concrete().semantic, analysis)).toThrow(
        'Wrong native call target',
    );
    for (const op of ['native', 'scalar-read'] as const) {
        const broken = structuredClone(compiled.concrete());
        const i = concreteInstructions(broken).find((i) => i.op === op)!;
        if (i.op === 'native') i.wrapper = 'missing';
        else if (i.op === 'scalar-read') i.slot.place = 'foreign';
        expect(() => verifyConcreteProgram(broken)).toThrow();
    }
});

const cases = [
    {
        name: 'String owned snapshot retains C backing',
        source: '{let mut x = "before"\nlet snapshot = dup(~x)\nx := "after"\n(snapshot,x)}',
        expected: ['before', 'after'],
    },
    {
        name: 'String shared scalar read retains C backing',
        source: '{let x = "hello"\n(dup(x),x,x)}',
        expected: ['hello', 'hello', 'hello'],
    },
    {
        name: 'substituted cleanup retains captured String protection',
        source: 'fn noisy(label,mut n) ~{lens x <- n\ntry {print("${label} ${x}")} catch {IoError(_) -> ()}}\n{let f = ~noisy("saved",1)\nf := 8\n()}',
        expected: null,
        output: 'saved 8\n',
    },
    {
        name: 'substituted scalar and aggregate',
        source: 'fn copy(mut ~x) {dup(~x)}\n{let mut n = 3\nlet mut pair = (4,5)\n(copy(~n),copy(~pair))}',
        expected: [3, [4, 5]],
    },
    {
        name: 'incoming scalar snapshot before write',
        source: 'fn update(mut ~x) {let mut old = !x\nx := 9\n(old,!x)}\n{let mut x = 3\n(update(~x),x)}',
        expected: [[3, 9], 9],
    },
    {
        name: 'checked native failure and cleanup',
        source: '{let mut seen = 0\ntry {let l = ~{lens v <- 4\nseen := v}\nl := 8\n1 / 0} catch {DivisionByZero -> 7}\nseen}',
        expected: 8,
    },
    {
        name: 'native operands once in source order',
        source: 'fn side(mut n,mut text) {try {print(text)} catch {IoError(_) -> ()}\nn}\nside(1,"first") + side(2,"second")',
        expected: 3,
        output: 'first\nsecond\n',
    },
    {
        name: 'first-class native retained',
        source: '{let mut f = Bool.not\nf(true)}',
        expected: false,
    },
    {
        name: 'scalar read in deferred restoration',
        source: '{let mut seen = 0\n{let f = ~{lens v <- 1\nseen := !v\nv}\nf := 8}\nseen}',
        expected: 8,
    },
] as const;

for (const sample of cases)
    test(`Stage 6 adoption: ${sample.name}`, async () => {
        for (const backend of selectedBackends()) await expectRun(backend, sample.source, sample);
        for (const backend of ['native', 'go'] as const) {
            if (!executionEnabled(backend)) continue;
            const target = backend === 'native' ? detectTarget('native') : goTarget('test');
            const { code } = compileSource(sample.source, {
                target,
                optimization: { optimize: false },
            });
            const options = {
                target,
                expected: [sample.expected],
                output: 'output' in sample ? sample.output : '',
            };
            if (backend === 'go') await buildAndRunGo(code, options);
            else
                for (const build of [{ sanitize: true }, { optimize: true }])
                    await buildAndRun(code, { ...options, compiler: 'clang', ...build });
        }
    }, 180_000);
