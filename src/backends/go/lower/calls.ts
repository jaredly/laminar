import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Completion } from '@/src/backend/lens-forward.ts';
import { movesArgument } from '@/src/backend/lowering-frame.ts';
import { nativeCallOperation } from '@/src/backend/native-call.ts';
import type { ConcreteABI, ConcreteWrapper } from '@/src/concrete-ir/concrete-ir.ts';
import { infixImports, requireImport } from '@/src/runtime-imports.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { isIntegerStorage } from '@/src/scalars.ts';
import { borrowedCompletionOrder } from '@/src/typed-ir/place-semantics.ts';
import { expression as code } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { adapt } from './adapters.ts';
import { goText } from './code.ts';
import { leave } from './errors.ts';
import { unsupported, type Layouts } from './layouts.ts';
import { lowerLensNative } from './lens-natives.ts';
import { closureLens, runtimeLens } from './lenses.ts';
import type { GoLowering } from './module.ts';
import { simpleNative } from './natives.ts';
import type { Operands } from './operands.ts';
import {
    declare,
    defer,
    fresh,
    onDemand,
    type CallInstruction,
    type FunctionState,
} from './state.ts';
import { takesEnvironment } from './wrappers.ts';

export function lowerCall(
    f: FunctionState,
    i: CallInstruction,
    body: Statement[],
    name: string,
    operands: Operands,
    /** The local that holds the result has no name in the source, so it may be inlined. */
    inline: boolean,
): void {
    const { low } = f;
    const { layout, program } = low.layouts;
    const id = i.out.layout;
    if (i.detached) holdTask(f, i, operands, body);
    const w = program.wrappers.find((w) => w.id === i.wrapper);
    if (w?.kind === 'native' && isUnobserved(low.layouts, w))
        return lowerUnobserved(f, i, w, body, name, operands, inline);
    const abi = low.layouts.abi(i.abi);
    if (lowerLensNative(f, i, nativeCallOperation(i, w)?.name, abi, body, name, operands)) return;
    const isLens = layout(id).fields.some((field) => field.name === 'restore');
    /** What ends each lens that the call was lent. */
    const finishes: Completion[] = [];
    const args = lowerArguments(f, i, abi, isLens, finishes, body, operands);
    const call = callWith(f, i, w, abi, args, operands);
    // Lenses end like nested scopes, the last argument first.
    const finish: Completion = (body) =>
        borrowedCompletionOrder(finishes).forEach((one) => one(body));
    if (i.detached) {
        body.push(low.code.go`go func() { ${call} }()`);
        f.values.set(i.out.id, () => low.code.zero(id));
        return finish(body);
    }
    if (abi.error) failureEdge(f, i, abi.error, call, isLens, finish, body, name);
    else if (isLens) {
        declare(f, id, call, body, name);
        f.values.set(i.out.id, name);
    } else holdResult(f, i, call, body, name);
    if (!isLens) return finish(body);
    // A lens result may still reach its arguments, so they end when it does.
    f.lenses.set(i.out.id, {
        ...runtimeLens(f, name, id, finish, f.reading.lenses.has(i.out.id)),
        forwarded: { expression: name, rest: finish },
    });
}

/** The value that an `invoke` calls. */
const callee = (i: CallInstruction): string =>
    i.op === 'invoke' ? i.callee : unsupported('Native has no callable value');

/**
 * The task value is read here, on the spawning task; only the call happens on the new one. A direct
 * call of code with no captures reads nothing, and Go allows no unused local.
 */
function holdTask(
    f: FunctionState,
    i: CallInstruction,
    operands: Operands,
    body: Statement[],
): void {
    if (f.low.layouts.layout(i.out.layout).kind !== 'unit')
        return unsupported('A spawned task must return ()');
    const task = fresh(f),
        id = callee(i),
        value = operands.expression(id),
        at: Statement[] = [];
    body.push(at);
    operands.replace(
        id,
        onDemand(task, () => void declare(f, f.outputLayouts.get(id)!, code(value), at, task)),
    );
}

/** The registered name of the native that a wrapper calls. */
const nativeName = (
    { program }: Layouts,
    w: Extract<ConcreteWrapper, { kind: 'native' }>,
): string => requireImport(runtimeDefinition(program.semantic.program, w.definition), 'go').name;

const unobserved: ReadonlySet<string> = new Set([
    ...infixImports,
    '%',
    '~-',
    'toFloat',
    'charCode',
    'not',
    'heapsize',
    'charList',
    '[::]',
    '[:push:]',
]);

/**
 * Whether a registered native has no observable effect in Go. User functions and indirect calls
 * remain effectful, including traps, even when their returned value has no consumer.
 */
function isUnobserved(layouts: Layouts, w: Extract<ConcreteWrapper, { kind: 'native' }>): boolean {
    const op = nativeName(layouts, w);
    // Dividing an Int can panic.
    const traps =
        (op === '/' || op === '%') &&
        isIntegerStorage(layouts.layout(layouts.abi(w.abi).arguments[0]!).kind);
    return unobserved.has(op) && !traps;
}

/** A native without an effect, which runs where its result is first read, if anywhere. */
function lowerUnobserved(
    f: FunctionState,
    i: CallInstruction,
    w: Extract<ConcreteWrapper, { kind: 'native' }>,
    body: Statement[],
    name: string,
    operands: Operands,
    inline: boolean,
): void {
    const compute = (at: Statement[]) =>
        nativeInPlace(
            f.low,
            w,
            i.args.map((v) => {
                const expr = operands.value(v);
                // Go computes with constants when it compiles, and refuses what overflows.
                return f.constants.has(String(expr))
                    ? declare(f, f.outputLayouts.get(v)!, expr, at)
                    : expr;
            }),
            i.out.layout,
        );
    f.values.set(
        i.out.id,
        defer(f, i.out.layout, compute, body, name, { pure: true, inline }).expression,
    );
}

/** A native that cannot throw, as an expression in the caller. */
const nativeInPlace = (
    low: GoLowering,
    w: Extract<ConcreteWrapper, { kind: 'native' }>,
    args: Expr[],
    result: string,
): Expr =>
    simpleNative(low, nativeName(low.layouts, w), args, result, low.layouts.abi(w.abi).arguments) ??
    unsupported(goText`Native import ${w.definition}`);

function lowerArguments(
    f: FunctionState,
    i: CallInstruction,
    abi: ConcreteABI,
    /** The call gives a lens, which may keep a pointer to what it is lent. */
    escapes: boolean,
    finishes: Completion[],
    body: Statement[],
    operands: Operands,
): Expr[] {
    return i.args.map((v, n) => {
        const lens = f.lenses.get(v);
        if (!lens) return operands.value(v);
        // The callee ends it: hand over its whole restoration and
        // run nothing here after the call.
        if (moves(f, i, n)) return closureLens(f, lens, abi.arguments[n]!, body, false);
        const adapter = adapt(f, lens, abi.arguments[n]!, escapes, body);
        finishes.push(adapter.finish);
        return adapter.expression;
    });
}

/** Whether the callee takes argument `n` as an owned lens. */
function moves(f: FunctionState, i: CallInstruction, n: number): boolean {
    if (i.op === 'invoke') return movesArgument(f.outputTypes, i.callee, n);
    const { type } = i.instance;
    const argument = type.tag === 'fn' ? type.args[n] : undefined;
    return argument?.tag === 'flow' && argument.lensMode === 'own';
}

/** The call itself: of an entry of the callee's record, of a wrapper's function, or in place. */
function callWith(
    f: FunctionState,
    i: CallInstruction,
    w: ConcreteWrapper | undefined,
    abi: ConcreteABI,
    args: Expr[],
    operands: Operands,
): Expr {
    const { low } = f;
    const { natives, resultAdapters, use } = low.names;
    const { callCode, dot, go, joinCode } = low.code;
    const environment = () => dot(operands.value(callee(i)), 'environment');
    const calling = (fn: Expr, environment: Expr): Expr =>
        go`${fn}(${joinCode([environment, ...args], ', ')})`;
    if (i.field !== undefined)
        return calling(dot(operands.value(callee(i)), i.field), environment());
    // A direct call invokes its known member's wrapper itself.
    if (w?.kind === 'invoke') return callCode(w.code, environment, args);
    if (w?.kind === 'adapt-lens-result')
        return calling(
            use(resultAdapters.get(w.id)!),
            takesEnvironment(low.layouts, w.id) ? environment() : 'nil',
        );
    if (w?.kind === 'host' || (w?.kind === 'native' && abi.error))
        return calling(use(natives.get(w.id)!), 'nil');
    if (w?.kind === 'native') return nativeInPlace(low, w, args, i.out.layout);
    return unsupported(goText`Wrapper kind ${w?.kind}`);
}

/**
 * Binds the outcome of a call that may throw, leaves if it did, and holds its result. The call
 * itself always runs here, before cleanup and routing.
 */
function failureEdge(
    f: FunctionState,
    i: CallInstruction,
    error: string,
    call: Expr,
    isLens: boolean,
    finish: Completion,
    body: Statement[],
    name: string,
): void {
    const { low, locals } = f;
    const id = i.out.layout;
    // Names of their own: the local passes see only the call's operands.
    const raised = goText`raised${low.registry.nextRaised()}`;
    const invocation: Statement[] = [];
    const resultName = locals.reference(goText`${raised}_value`);
    // Select the result binding when its IR consumer requests it. The formatter reads `selected`
    // each time it runs: `placeLocals` binds again after the statements were copied.
    let selected = isLens;
    const bindResult = (needed: boolean) => {
        selected = needed;
        invocation[0] = locals.format(
            (call) =>
                `${selected ? resultName : '_'}, ${raised}_error, ${raised}_failed := ${call}`,
            call,
        );
    };
    f.checkedResults.push({ name: resultName, bind: bindResult });
    bindResult(isLens);
    body.push(invocation);
    const failure: Statement[] = [];
    body.push({ head: goText`if ${raised}_failed`, body: failure });
    // The callee left its lenses as a return would, so what follows a
    // return follows here too.
    leave(f, goText`${raised}_error`, error, i.unwind ?? [], failure, finish, !!i.uncaught);
    if (isLens) {
        declare(f, id, resultName, body, name);
        f.values.set(i.out.id, name);
    } else if (low.layouts.layout(id).kind === 'unit')
        f.values.set(i.out.id, () => low.code.zero(id));
    else {
        // A local only if something reads it: Go allows none unused.
        const at: Statement[] = [];
        body.push(at);
        f.values.set(
            i.out.id,
            onDemand(name, () => {
                bindResult(true);
                at.push(locals.declaration(name, low.names.type(id), resultName, { pure: true }));
            }),
        );
    }
}

/**
 * Calls execute even when their result is discarded. Only introduce a result local if a later IR
 * consumer asks for it.
 */
function holdResult(
    f: FunctionState,
    i: CallInstruction,
    call: Expr,
    body: Statement[],
    name: string,
): void {
    const { low, locals } = f;
    const id = i.out.layout;
    const at: Statement[] = [call];
    body.push(at);
    f.values.set(
        i.out.id,
        low.layouts.layout(id).kind === 'unit'
            ? low.code.zero(id)
            : onDemand(name, () => {
                  at[0] = locals.declaration(name, low.names.type(id), call);
              }),
    );
}
