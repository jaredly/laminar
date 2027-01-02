import { describe, expect, it } from 'bun:test';
import { compileLeanSource } from '../src/compiler-core.ts';
import { executeTypedProgram, startTypedProgram } from '../src/eval-typed.ts';
import { definedFunction, nestedBlocks } from '../src/typed-ir/typed-ir.ts';
import type { IRBlock, IRUnit, Instruction, TypedProgram } from '../src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { expectRun, runsAsync, selectedBackends } from './backend/backends.ts';
import { checkSource } from './backend/checked-source.ts';
import {
    builtInLoopSamples,
    cancelledBuiltInLoop,
    cancelledWalkerLoop,
    keyedGenericSamples,
    walkerSamples,
} from './backend/for-loop-samples.ts';

// Phases 7 and 8 of docs/done/for-loops-plan.md. C and Go are in for-loop-native-go.test.ts, and
// direct Wasm in wasm/for-loops.test.ts.
for (const sample of builtInLoopSamples)
    it(`reference: ${sample.name}`, () => expectRun('reference', sample.source, sample));
// TypeScript and JavaScript are in for-loop-ts-js.test.ts.
for (const backend of new Set(['reference', ...selectedBackends(), 'wasm'] as const)) {
    if (backend === 'linear' || backend === 'ts') continue;
    for (const sample of [...walkerSamples, ...keyedGenericSamples])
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
    it('has the same `loop` in a generic function that is given a built-in source', () => {
        const loops = (header: string, parameter: string, source: string) => {
            const generic = `fn f(${parameter}) { let mut n = 0\n for ${header} { n = dup(~n) + 1 }\n n }`;
            const use = `{ ${source}\n f(${parameter.includes('~') ? '~c' : 'c'}) }`;
            const program = checkSource(`${generic}\n${use}`);
            const unit = program.units.find((u) => u.definition?.includes('%40f~'))!;
            expect(unit.functions).toHaveLength(1);
            const found = instructions(definedFunction(unit)!.body);
            // Nothing is called but what sizes and copies, which are natives.
            expect(
                found.flatMap((i) => (i.op === 'global' ? [i.instance.definition] : [])),
            ).toSatisfy((names) => names.every((name) => name.startsWith('native/')));
            return found.filter((i) => i.op === 'loop');
        };
        for (const c of ['1..3', '[:1:]', '[1]']) {
            expect(loops('x in c', 'c', `let c = ${c}`)).toHaveLength(1);
            expect(loops('mut x in c', 'mut c', `let mut c = ${c}`)).toHaveLength(1);
        }
        for (const c of ['[:1:]', '[1]']) {
            expect(loops('~x in ~c', '~c', `let c = ${c}`)).toHaveLength(1);
            expect(loops('mut ~x in ~c', 'mut ~c', `let mut c = ${c}`)).toHaveLength(1);
        }
    });
    it('calls no walker for a loop that names a built-in source', () => {
        const { units } = checkSource('for x in [1] { () }\nfor mut x in [:1:] { () }');
        expect(units.flatMap((u) => [...(u.definition ? [u] : []), ...u.functions])).toEqual([]);
    });
    it('is refused where the lens on an element of a list is not ended', () => {
        const program = structuredClone(
            checkSource('{ let mut l = [1]\n for mut ~x in ~l { x = 3 } }'),
        );
        const found = loopOf(program) as Instruction & { op: 'loop' };
        expect(found.each).toBeDefined();
        expect(() => verifyTypedProgram(program)).not.toThrow();
        found.body.cleanup = [];
        expect(() => verifyTypedProgram(program)).toThrow('Use while exclusively borrowed');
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

it('runs 1,000,000 passes', () => {
    const source = `{ let mut n = 0\n for i in 0..1000000 { n = i + 1 }\n n }`;
    expect(executeTypedProgram(checkSource(source), { maxSteps: 50_000_000 }) as unknown).toBe(
        1_000_000,
    );
}, 240_000);
it('runs many passes over a vector and a list in time that grows with their length', () => {
    const count = 20_000;
    const vector = `try { Vector.array(${count}, 7) } catch { InvalidArrayLength(_) -> [::]
 ResourceLimit(_) -> [::] }`;
    const list = `String.charList("${'a'.repeat(count)}")`;
    const source = `{ let mut n = 0
 let v = ${vector}
 let mut l = ${list}
 for x in v { n = dup(~n) + 1 }
 for ~x in ~v { n = dup(~n) + 1 }
 for mut x in v2() { n = dup(~n) + 1 }
 for x in dup(~l) { n = dup(~n) + 1 }
 for ~x in ~l { n = dup(~n) + 1 }
 for mut ~x in ~l { x = 'b'
   n = dup(~n) + 1 }
 for mut x in l { n = dup(~n) + 1 }
 n }
fn v2() { ${vector} }`;
    expect(executeTypedProgram(checkSource(source), { maxSteps: 50_000_000 }) as unknown).toBe(
        count * 7,
    );
}, 240_000);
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

describe('a loop on a target that has less than the others', () => {
    it('is refused by Lean for its numbers', () => {
        expect(() => compileLeanSource('fn f() { for i in 0..3 { () } }', 'f')).toThrow(
            expect.objectContaining({
                code: 'unsupported-lean',
                message: 'Lean extraction does not support the value type `Int`',
            }),
        );
    });
    it('is computed before Wasm runs, where a constant holds it', async () => {
        const source = `const last = { let mut n = 0
 for i in 0..4 { n = dup(~n) + i }
 n }
last`;
        await expectRun('wasm', source, { expected: 6 });
    });
});

describe('a keyed loop', () => {
    const refused = (source: string, code: string, says: string) =>
        expect(() => checkSource(source)).toThrow(
            expect.objectContaining({ code, message: expect.stringContaining(says) }),
        );
    it('is refused over a range, which has no keys', () => {
        const says = 'A `Range` has no keys';
        refused('for k, x in 0..3 { () }', 'unsatisfied-method', says);
        refused('fn f(mut r: Range) { for k, mut x in r { () } }', 'unsatisfied-method', says);
    });
    it('is refused where its key is written', () => {
        for (const [parameter, header] of [
            ['v: Vector(Int)', 'for k, x in v'],
            ['mut v: Vector(Int)', 'for k, mut x in v'],
            ['mut ~v: mut ~List(Int)', 'for k, mut ~x in ~v'],
        ])
            refused(`fn f(${parameter}) { ${header} { k = 1 } }`, 'plain-lens', 'k');
    });
    it('is refused where a name is both the key and part of the element', () => {
        for (const source of [
            'fn f(v: Vector(Int)) { for x, x in v { () } }',
            'fn f(v: Vector((Int, Int))) { for x, (y, x) in v { () } }',
            'fn f(mut ~v: mut ~Vector(Int)) { for x, mut ~x in ~v { () } }',
            'type B = [B(Int)]\nfn f(~v: ~Vector(B)) { for x, ~B.B(x) in ~v { () } }',
        ])
            refused(source, 'duplicate-pattern', 'Duplicate pattern name x');
    });
    it('needs the keyed member of a type, which the other does not stand in for', () => {
        const plain = `type T = [T]
impl T { fn walkShared(t: T, mut ~env, ~view, visit) { () } }
`;
        refused(`${plain}for k, x in T.T { () }`, 'unsatisfied-method', 'walkKeyedShared');
        refused(`${plain}for k, x in T.T { () }`, 'unsatisfied-method', '`for k, x in ...`');
        refused(
            `type T = [T]
impl T { fn walkKeyedShared(t: T, mut ~env, ~view, visit) { () } }
for x in T.T { () }`,
            'unsatisfied-method',
            'walkShared',
        );
    });
    it('needs a clause where the signature has a type variable for a source', () => {
        const source = (where: string) => `f :: (c) => mut ()${where}
fn f(c) { for k, x in c { () } }`;
        const clause =
            '[c.walkKeyedShared : (c, mut ~env, ~view, (a, b, mut ~env, ~view) => mut ()) => mut ()]';
        refused(source(''), 'missing-constraint', `Add where ${clause} to the signature of f`);
        checkSource(source(` where ${clause}`));
    });
    it('is refused by Lean for its index', () => {
        expect(() =>
            compileLeanSource('fn f(xs: List(Bool)) { for k, x in xs { () } }', 'f'),
        ).toThrow(
            expect.objectContaining({
                code: 'unsupported-lean',
                message: 'Lean extraction does not support the value type `Int`',
            }),
        );
    });
});
