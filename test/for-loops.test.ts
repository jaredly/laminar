import { describe, expect, it } from 'bun:test';
import { compileTs } from '../src/compiler.ts';
import { compileLeanSource } from '../src/compiler-core.ts';
import { startTypedProgram } from '../src/eval-typed.ts';
import { definedFunction, nestedBlocks } from '../src/typed-ir/typed-ir.ts';
import type { IRBlock, IRUnit, Instruction, TypedProgram } from '../src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { expectRun, runsAsync, selectedBackends } from './backend/backends.ts';
import {
    checkSource,
    compileLinear,
    compileSource,
    compileWasmSource,
} from './backend/checked-source.ts';
import { cTestTarget } from './backend/test-target.ts';
import { goTarget } from '../src/backend/target.ts';
import {
    builtInLoopSamples,
    cancelledBuiltInLoop,
    cancelledWalkerLoop,
    walkerSamples,
} from './backend/for-loop-samples.ts';

// Phase 7 of docs/plans/for-loops-plan.md.
for (const sample of builtInLoopSamples)
    it(`reference: ${sample.name}`, () => expectRun('reference', sample.source, sample));
// The `linear` backend has no read-only lenses, and every walker takes one.
for (const backend of new Set(['reference', ...selectedBackends(), 'wasm'] as const)) {
    if (backend === 'linear') continue;
    for (const sample of walkerSamples)
        it(`${backend}: ${sample.name}`, () => expectRun(backend, sample.source, sample), 60_000);
    if (runsAsync(backend))
        it(
            `${backend}: cancels a wait in a loop that calls a walker`,
            () => expectRun(backend, cancelledWalkerLoop.source, cancelledWalkerLoop),
            60_000,
        );
}
it('reference: cancels a wait in a loop, ending the lenses of the pass and of the source', () =>
    expectRun('reference', cancelledBuiltInLoop.source, cancelledBuiltInLoop));

const instructions = (block: IRBlock): Instruction[] =>
    block.instructions.flatMap((i) => [i, ...nestedBlocks(i).flatMap(instructions)]);
const loopOf = (program: TypedProgram) =>
    program.units
        .flatMap((u) => [u.entry, ...u.functions.map((f) => f.body)].flatMap(instructions))
        .find((i) => i.op === 'loop')!;

describe('the typed IR', () => {
    it('has a `loop` and no function for a loop over a built-in source', () => {
        const program = checkSource(`fn f(mut ~v: mut ~Vector(Int)) {
    for i in 0..3 { for mut ~x in ~v { x = i + 0 } }
}`);
        const unit = program.units.find((u) => u.definition)! as IRUnit;
        expect(unit.functions).toHaveLength(1);
        const ops = instructions(definedFunction(unit)!.body).map((i) => i.op);
        expect(ops.filter((op) => op === 'loop')).toHaveLength(2);
    });
    it('is refused where a pass does not leave what is around it as it found it', () => {
        const source = `{ let mut v = [:1, 2:]
 for mut ~x in ~v { x = 3 } }`;
        const change = (edit: (pass: IRBlock) => void) => {
            const program = structuredClone(checkSource(source));
            const { body } = loopOf(program) as Instruction & { op: 'loop' };
            edit(body);
            return () => verifyTypedProgram(program);
        };
        expect(change(() => {})).not.toThrow();
        const counter = (pass: IRBlock) => {
            const read = pass.instructions.find((i) => i.op === 'scalar-read');
            if (read?.op !== 'scalar-read') throw new Error('Expected a read of the counter');
            return read.slot;
        };
        expect(
            change((pass) => pass.cleanup.push({ kind: 'drop-place', slot: counter(pass) })),
        ).toThrow('Type mismatch');
        // The lens on the source belongs to the loop, and not to one pass of it.
        expect(
            change((pass) => {
                const program = checkSource(source);
                const loan = program.units.flatMap((u) => u.loans).find((l) => l.owners)!;
                pass.cleanup.push({ kind: 'release', loan: loan.id });
            }),
        ).toThrow();
        expect(
            change((pass) => {
                const answer = pass.instructions.findLast((i) => i.op === 'case')!;
                if (answer.op !== 'case') throw new Error('Expected the test of a loop');
                answer.out = {
                    ...answer.out,
                    type: { tag: 'plain', value: { tag: 'tuple', items: [] } },
                };
            }),
        ).toThrow();
    });
});

it('runs many passes, which a hot session can stop between', () => {
    const program = checkSource(`{
        let mut count = 0
        for i in 0..100000 { count = i + 1 }
        count
    }`);
    const execution = startTypedProgram(program, { maxSteps: 5_000_000, pollEvery: 50_000 });
    let polls = 0;
    for (;;) {
        const step = execution.next();
        if (step.done) {
            expect(step.value as unknown).toBe(100_000);
            break;
        }
        expect(step.value.op).toBe('poll');
        polls++;
    }
    expect(polls).toBeGreaterThan(20);
}, 60_000);

describe('a target that has no `loop` yet', () => {
    const direct = `fn f() { for i in 0..3 { () } }\nf()`;
    const refused = (compile: () => unknown) => {
        try {
            compile();
        } catch (e) {
            const { code, message } = e as { code: string; message: string };
            return `${code}: ${message}`;
        }
        return 'accepted';
    };
    const says = (target: string) =>
        `unsupported-for: The ${target} target does not support \`for\` over a built-in source yet`;
    it('says so, by its name', () => {
        expect(refused(() => compileSource(direct, { target: cTestTarget() }))).toBe(says('C'));
        expect(
            refused(() =>
                compileSource(direct, { target: goTarget('go version go1.25.0 linux/amd64') }),
            ),
        ).toBe(says('Go'));
        expect(refused(() => compileTs(checkSource(direct)))).toBe(says('TypeScript'));
        expect(refused(() => compileWasmSource(direct))).toBe(says('direct Wasm'));
        expect(refused(() => compileLinear(direct))).toBe(says('JavaScript'));
        expect(refused(() => compileLeanSource(direct.split('\n')[0]!, 'f'))).toBe(says('Lean'));
    });
    it('still runs a constant that a loop computes', async () => {
        const source = `const last = { let mut n = 0
 for i in 0..4 { n = dup(~n) + i }
 n }
last`;
        await expectRun('wasm', source, { expected: 6 });
    });
});
it('no target runs a loop over a built-in source that takes its elements yet', () => {
    for (const source of [
        'for x in [:1:] { () }',
        'for mut x in [:1:] { () }',
        'for x in [1] { () }',
    ])
        expect(() => checkSource(source)).toThrow('No target can run');
});
