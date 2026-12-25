import { expect, test } from 'bun:test';
import { runJs } from '../src/backends/js/emit.ts';
import { boundVars, type Block, type Expr, type Statement } from '../src/linear-ir/linear-ir.ts';
import { linearScalar } from '../src/linear-ir/linear-types.ts';
import { verifyLinearProgram } from '../src/linear-ir/verify-linear.ts';
import { normalize } from './backend/backends.ts';
import { compileLinear } from './backend/checked-source.ts';

const first = 'fn first(~(x, y)) ~x\n';
const replace = first + '{let p = (1, 2)\nfirst(~p) := false\np}';
const restore =
    first +
    `fn bump(~x, fail) {
    x := x + 1
    if fail { throw Bad(()) } else { () }
}
{let p = (1, 2)
try {bump(~first(~p), true)} catch {_ -> ()}
p}`;

const compile = (source: string) =>
    compileLinear(source, { pure: true, optimization: { optimize: false } });
const verify = (program: ReturnType<typeof compile>) =>
    verifyLinearProgram(program, { typed: true });
const letStatements = (block: Block) =>
    block.statements.flatMap((s) => (s.op === 'let' ? [s] : []));
function statements(block: Block): (Statement & { op: 'let' })[] {
    return letStatements(block).flatMap((s) => [
        s,
        ...(s.value.op === 'lambda'
            ? statements(s.value.body)
            : s.value.op === 'match'
              ? s.value.arms.flatMap((arm) => statements(arm.body))
              : []),
    ]);
}
function isBackCall(expr: Expr): expr is Expr & { op: 'call' } {
    return expr.op === 'call' && expr.callee.type?.tag === 'fn' && !!expr.callee.type.putBack;
}

test('typed linear lowering gives callbacks the write type and traces generated calls to source', () => {
    const program = compile(replace);
    verify(program);
    expect(normalize(runJs(program))).toEqual([false, 2]);
    const entry = program.units[0]!.entry;
    const back = statements(entry).find((s) => isBackCall(s.value))!;
    const call = back.value;
    if (!isBackCall(call)) throw new Error('expected the callback call');
    expect(call.callee.type).toEqual({
        tag: 'fn',
        args: [linearScalar('Bool')],
        result: { tag: 'tuple', items: [linearScalar('Bool'), linearScalar('Int')] },
        putBack: true,
    });
    expect(
        program.origins?.some((origin) => origin.id === back.origin && origin.loc !== undefined),
    ).toBe(true);
    expect(boundVars(entry).every((binder) => binder.type)).toBe(true);
});

test('typed linear verification rejects passing the read type to a put-back', () => {
    const program = compile(replace);
    const entry = program.units[0]!.entry;
    const back = statements(entry).find((s) => isBackCall(s.value))!.value;
    if (!isBackCall(back)) throw new Error('expected the callback call');
    const arg = back.args[0]!;
    const literal = statements(entry).find(
        (s) => s.pattern.kind === 'bind' && s.pattern.var.id === arg.id,
    )!.value;
    if (literal.op !== 'constant') throw new Error('expected the replacement literal');
    literal.value = 0n;
    literal.type = arg.type = linearScalar('Int');
    verifyLinearProgram(program);
    expect(() => verify(program)).toThrow(/argument 1.*expected.*Bool/);
});

test('typed linear verification rejects dropping a put-back on one outcome arm', () => {
    const program = compile(restore);
    verify(program);
    expect(normalize(runJs(program))).toEqual([2, 2]);
    const entry = program.units[0]!.entry;
    const match = letStatements(entry).find((s) => s.value.op === 'match')!.value;
    if (match.op !== 'match') throw new Error('expected an outcome match');
    const failed = match.arms.find(
        (arm) => arm.pattern.kind === 'construct' && arm.pattern.outcome === 'raised',
    )!.body;
    const statement = letStatements(failed).find((s) => isBackCall(s.value))!;
    const call = statement.value;
    if (!isBackCall(call)) throw new Error('expected the failure put-back');
    const argument = call.args[0]!;
    // Replace the call with an ordinary pair and explicitly discard the callback.
    // Its obligation follows from its type even after removing the older must flag.
    delete call.callee.must;
    const second = { id: 'replacement', hint: 'second', type: linearScalar('Int') };
    failed.statements.splice(
        failed.statements.indexOf(statement),
        0,
        { op: 'drop', value: call.callee, origin: statement.origin },
        {
            op: 'let',
            pattern: { kind: 'bind', var: second },
            value: { op: 'constant', value: 2n, type: second.type },
            origin: statement.origin,
        },
    );
    statement.value = { op: 'tuple', items: [argument, second], type: call.type };
    verifyLinearProgram(program);
    expect(() => verify(program)).toThrow(/put-back obligation.*is dropped/);
});

test('typed linear verification rejects an incorrect final state in a failure payload', () => {
    const program = compile(restore);
    const bump = program.functions.find((fn) => fn.name.endsWith('bump'))!;
    const match = letStatements(bump.body).find(
        (s) =>
            s.value.op === 'match' &&
            s.value.arms.some(
                (arm) => arm.pattern.kind === 'construct' && arm.pattern.outcome === 'raised',
            ),
    )!.value;
    if (match.op !== 'match') throw new Error('expected a failure arm');
    const failed = match.arms.find(
        (arm) => arm.pattern.kind === 'construct' && arm.pattern.outcome === 'raised',
    )!.body;
    const statement = letStatements(failed).find(
        (s) =>
            s.value.op === 'construct' &&
            s.value.outcome === 'raised' &&
            s.value.items.length === 2,
    )!;
    const raised = statement.value;
    if (raised.op !== 'construct') throw new Error('expected a failure return');
    const final = raised.items[1]!;
    const replacement = { id: 'wrong-state', hint: 'wrongState', type: linearScalar('Bool') };
    failed.statements.splice(
        failed.statements.indexOf(statement),
        0,
        { op: 'drop', value: final, origin: statement.origin },
        {
            op: 'let',
            pattern: { kind: 'bind', var: replacement },
            value: { op: 'constant', value: true, type: replacement.type },
            origin: statement.origin,
        },
    );
    raised.items[1] = replacement;
    expect(() => verify(program)).toThrow(/field 2 of Raised.*expected.*Int/);
});

test('source Ok and Raised keep their declared constructor identities', () => {
    const program = compile(`
type Answer = [Ok(Bool), Raised(Bool)]
fn swap(answer: Answer): Answer {
    match answer {
        Answer.Ok(value) -> Answer.Raised(value)
        Answer.Raised(value) -> Answer.Ok(value)
    }
}
swap(Answer.Ok(true))`);
    verify(program);
    const constructs = program.functions
        .flatMap(({ body }) => statements(body))
        .flatMap(({ value }) => (value.op === 'construct' ? [value] : []));
    expect(constructs.map((expr) => expr.outcome)).toEqual([undefined, undefined]);
    for (const expr of constructs)
        expect(
            program.constructors?.find((d) => d.id === expr.constructorId)?.signature.args,
        ).toEqual([linearScalar('Bool')]);
});

test('typed linear verification rejects copying a value containing a put-back', () => {
    const program = compile(replace);
    const entry = program.units[0]!.entry;
    const back = statements(entry).find((s) => isBackCall(s.value))!.value;
    if (!isBackCall(back)) throw new Error('expected the callback call');
    const payload = { tag: 'tuple' as const, items: [back.callee.type!] };
    const dup = {
        id: 'untrackable-dup',
        hint: 'dup',
        type: {
            tag: 'fn' as const,
            args: [payload],
            result: { tag: 'tuple' as const, items: [payload, payload] },
        },
    };
    entry.statements.unshift(
        {
            op: 'let',
            pattern: { kind: 'bind', var: dup },
            value: { op: 'global', name: 'dup', definition: 'native/dup', type: dup.type },
        },
        { op: 'drop', value: dup },
    );
    verifyLinearProgram(program);
    expect(() => verify(program)).toThrow(/cannot track a put-back through a native call/);
});
