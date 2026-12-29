import { expect, test } from 'bun:test';
import { runJs } from '../src/backends/js/emit.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { decodeDefinitionIdentity } from '../src/frontend/identity.ts';
import { lowerLinearProgram } from '../src/linear-ir/lower-linear.ts';
import { patternVars } from '../src/linear-ir/linear-ir.ts';
import { verifyLinearProgram } from '../src/linear-ir/verify-linear.ts';
import { testResult } from '../src/test-runner.ts';
import { checkSource, checkTests, compileLinearProgram } from './backend/checked-source.ts';

const example = (name: string) =>
    Bun.file(new URL(`../examples/lean-checker/${name}.lm`, import.meta.url)).text();

for (const name of ['checker', 'environment', 'pair-lens', 'scanner', 'loops', 'Item']) {
    test(`${name} agrees with reference execution on the JavaScript value-passing target`, async () => {
        const source = await example(name === 'Item' ? '../state/Item' : name);
        const cases = checkTests(source, { typeErrors: 'strict' });
        expect(cases.some((item) => 'program' in item)).toBe(true);
        for (const item of cases) {
            if (!('program' in item)) {
                expect(item.failure, item.name).toBeUndefined();
                continue;
            }
            const reference = testResult(executeTypedProgram(item.program));
            expect(reference.failure, item.name).toBeUndefined();
            const linear = compileLinearProgram(item.program, item.sources ?? source);
            expect(testResult(runJs(linear)), item.name).toEqual(reference);
        }
    });
}

test('a failed scan restores the two outstanding lenses in reverse acquisition order', async () => {
    const checked = checkSource(await example('scanner'));
    const root = checked.units.find(
        ({ definition }) =>
            definition && decodeDefinitionIdentity(definition)?.path.at(-1) === 'recoverBoth',
    )?.definition;
    expect(root).toBeDefined();
    const linear = lowerLinearProgram(checked, root!);
    verifyLinearProgram(linear, { typed: true });

    const recovery = linear.functions.find((fn) => fn.definition === root)!;
    const callbackForOwner = (ownerId: string) => {
        const call = recovery.body.statements.find(
            (s) => s.op === 'let' && s.value.op === 'call' && s.value.args[0]?.id === ownerId,
        );
        if (call?.op !== 'let' || call.pattern.kind !== 'tuple')
            throw new Error('Expected a lens call that takes the owner and returns its put-back');
        const [, callback] = patternVars(call.pattern);
        expect(callback?.must).toBe(true);
        return callback!.id;
    };
    const left = callbackForOwner(recovery.params[0]!.id);
    const right = callbackForOwner(recovery.params[1]!.id);
    const failure = recovery.body.statements
        .flatMap((s) => (s.op === 'let' && s.value.op === 'match' ? s.value.arms : []))
        .find(({ pattern }) => pattern.kind === 'construct' && pattern.outcome === 'raised');
    expect(failure).toBeDefined();

    const payload = patternVars(failure!.pattern);
    expect(payload).toHaveLength(3);
    const [, updatedLeft, updatedRight] = payload;
    const restores = failure!.body.statements.flatMap((s) =>
        s.op === 'let' && s.value.op === 'call' && [left, right].includes(s.value.callee.id)
            ? [[s.value.callee.id, s.value.args.map((arg) => arg.id)]]
            : [],
    );
    expect(restores).toEqual([
        [right, [updatedRight!.id]],
        [left, [updatedLeft!.id]],
    ]);
});
