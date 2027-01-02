import type { Expr } from '@/src/backend/imperative/code.ts';
import {
    splitCompletions,
    type ArgumentCompletion,
    type Completion,
} from '@/src/backend/lens-forward.ts';
import { movesArgument } from '@/src/backend/lowering-frame.ts';
import { nativeCallOperation } from '@/src/backend/native-call.ts';
import type { ConcreteABI, ConcreteWrapper } from '@/src/concrete-ir/concrete-ir.ts';
import { floatFunctions, infixImports, requireImport } from '@/src/runtime-imports.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { isIntegerStorage } from '@/src/scalars.ts';
import type { Statement } from '../syntax.ts';
import { adapt } from './adapters.ts';
import { cText } from './code.ts';
import { isDirect } from './equality.ts';
import { leave, raisedHere } from './errors.ts';
import { unsupported } from './layouts.ts';
import { closureLens, runtimeLens } from './lenses.ts';
import type { CLowering } from './module.ts';
import { simpleNative, stringFromUtf8 } from './natives.ts';
import { duplicate, shareValue } from './ownership.ts';
import { cell, declare, fresh, value, type FunctionState, type Of } from './state.ts';
import { read } from './storage.ts';
import { vectorMove, vectorPush } from './vectors.ts';
import { hasOwnFunction, takesEnvironment, wrapperFunction } from './wrappers.ts';

type CallInstruction = Of<'native' | 'invoke'>;

/** A call as an expression, and what the shared passes may do with it. */
type Call = {
    expr: Expr;
    /** Free of side effects and reads no memory, so it may be inlined or pruned. */
    pure: boolean;
    /** An unused result leaves the call as a statement. */
    effect: boolean;
};

export function lowerCall(
    f: FunctionState,
    i: CallInstruction,
    body: Statement[],
    name: string,
): void {
    const { low } = f;
    const { layout, program } = low.layouts;
    if (i.field !== undefined) checkEntry(f, i, i.field);
    const w = program.wrappers.find((w) => w.id === i.wrapper);
    const native = nativeCallOperation(i, w)?.name;
    const abi = low.layouts.abi(i.abi);
    if (native === 'fst') return lowerFst(f, i);
    const id = i.out.layout,
        isLens = layout(id).fields.some((field) => field.name === 'restore');
    /** What ends each lens that the call was lent. */
    const finishes: ArgumentCompletion[] = [];
    const call =
        native === 'dup' || native === 'size' || native === 'stringFromUtf8'
            ? lensNative(f, i, native, finishes)
            : native === '[:pop:]' || native === 'vectorTakeLast'
              ? popElement(f, i, finishes, body)
              : native === 'vectorPush'
                ? pushElement(f, i, finishes, body)
                : native === 'vectorMove'
                  ? moveElement(f, i, finishes, body)
                  : callWith(f, i, w, abi, lowerArguments(f, i, abi, isLens, finishes, body));
    // Lenses end like nested scopes, the last argument first.
    const finish = splitCompletions(finishes, i.op === 'invoke' ? i.released : undefined);
    if (abi.error) {
        const ok = failureEdge(f, i, abi, call.expr, finish.all, body);
        declare(f, id, ok, body, name, { pure: true });
    } else
        declare(f, id, call.expr, body, name, {
            pure: call.pure,
            inline: call.pure,
            effect: call.effect,
        });
    f.values.set(i.out.id, name);
    if (!isLens) return finish.all(body);
    // A released argument ends as the lens result is returned. The result may still reach the
    // others, so they end when it does.
    finish.released(body);
    f.lenses.set(i.out.id, {
        ...runtimeLens(f, name, id, finish.retained, f.reading.lenses.has(i.out.id)),
        forwarded: { expression: name, rest: finish.retained },
    });
}

/** The value that an `invoke` calls. */
const callee = (i: CallInstruction): string =>
    i.op === 'invoke' ? i.callee : unsupported('Native has no callable value');

/**
 * An indirect call goes through the callee record's entry; a
 * direct call invokes its known member's wrapper itself.
 */
function checkEntry(f: FunctionState, i: CallInstruction, field: string): void {
    const record = f.outputLayouts.get(callee(i));
    const known = f.low.layouts.program.callables.some(
        (x) => x.layout === record && x.entries.some((e) => e.field === field && e.abi === i.abi),
    );
    if (!known) unsupported('Missing callable storage contract');
}

/** The lens on a pair's first part, which ends as the lens on the pair does. */
function lowerFst(f: FunctionState, i: CallInstruction): void {
    const parent = f.lenses.get(i.args[0]!)!;
    f.lenses.set(i.out.id, {
        view: f.storage.project(parent.view, [0]),
        finish: parent.finish,
    });
}

/** `dup`, `size` and `stringFromUtf8`, which read through their argument in place. */
function lensNative(
    f: FunctionState,
    i: CallInstruction,
    native: 'dup' | 'size' | 'stringFromUtf8',
    finishes: ArgumentCompletion[],
): Call {
    const { low } = f;
    const { cc, dot } = low.code;
    const { layout } = i.out;
    const lens = f.lenses.get(i.args[0]!)!;
    finishes.push({ index: 0, finish: lens.finish });
    const contents = f.storage.get(lens.view);
    if (native !== 'dup') {
        const vector = low.layouts.endpoint(f.outputLayouts.get(i.args[0]!)!, 'read');
        const source = read(low, contents, vector);
        const expr =
            native === 'size'
                ? cc`(int64_t)${dot(source, 'length')}`
                : stringFromUtf8(low, layout, source, vector);
        return { expr, pure: false, effect: false };
    }
    const source = read(low, contents, layout);
    const copy = i.share ? shareValue : duplicate;
    return { expr: copy(low, source, layout), pure: false, effect: false };
}

/** `[:pop:]`, which leaves the focused vector one shorter. Its caller knows that it is not empty. */
function popElement(
    f: FunctionState,
    i: CallInstruction,
    finishes: ArgumentCompletion[],
    body: Statement[],
): Call {
    const { low, storage } = f;
    const lens = f.lenses.get(i.args[0]!)!;
    finishes.push({ index: 0, finish: lens.finish });
    const id = low.layouts.endpoint(f.outputLayouts.get(i.args[0]!)!, 'read');
    const contents = read(low, storage.get(lens.view), id);
    const vector = cell(f, fresh(f), low.names.type(id), contents, body);
    storage.put(lens.view, { expression: vector, layout: id });
    const { cc, dot } = low.code;
    const length = dot(vector, 'length');
    body.push(cc`${length}--;`);
    const taken = cc`${dot(vector, 'elements')}[${length}]`;
    return {
        expr: declare(f, i.out.layout, taken, body, fresh(f), { pure: true }),
        pure: true,
        effect: false,
    };
}

/**
 * `vectorPush` and `vectorMove`, which reshape the focused vector where it is: the lens reads into
 * a cell, the vector helper answers the new header, and ending the lens stores it in its owner's
 * place, as `popElement` does.
 */
function reshapedVector(
    f: FunctionState,
    i: CallInstruction,
    finishes: ArgumentCompletion[],
    body: Statement[],
    reshape: (id: string, vector: string) => Expr,
): Call {
    const { low, storage } = f;
    const { cc } = low.code;
    const lens = f.lenses.get(i.args[0]!)!;
    finishes.push({ index: 0, finish: lens.finish });
    const id = low.layouts.endpoint(f.outputLayouts.get(i.args[0]!)!, 'read');
    const contents = read(low, storage.get(lens.view), id);
    const vector = cell(f, fresh(f), low.names.type(id), contents, body);
    storage.put(lens.view, { expression: vector, layout: id });
    body.push(cc`${vector} = ${reshape(id, vector)};`);
    return { expr: low.code.zero(i.out.layout), pure: true, effect: false };
}

/** `vectorPush`, which appends through the lens and leaves the longer vector in its place. */
function pushElement(
    f: FunctionState,
    i: CallInstruction,
    finishes: ArgumentCompletion[],
    body: Statement[],
): Call {
    const { low } = f;
    return reshapedVector(
        f,
        i,
        finishes,
        body,
        (id, vector) => low.code.cc`${vectorPush(low, id)}(${vector}, ${value(f, i.args[1]!)})`,
    );
}

/** `vectorMove`, which shifts the elements between the two indexes into the held one's place. */
function moveElement(
    f: FunctionState,
    i: CallInstruction,
    finishes: ArgumentCompletion[],
    body: Statement[],
): Call {
    const { low } = f;
    return reshapedVector(
        f,
        i,
        finishes,
        body,
        (id, vector) =>
            low.code
                .cc`${vectorMove(low, id)}(${vector}, ${value(f, i.args[1]!)}, ${value(f, i.args[2]!)})`,
    );
}

function lowerArguments(
    f: FunctionState,
    i: CallInstruction,
    abi: ConcreteABI,
    /** The call gives a lens, which may keep a pointer to what it is lent. */
    escapes: boolean,
    finishes: ArgumentCompletion[],
    body: Statement[],
): Expr[] {
    return i.args.map((v, n) => {
        const lens = f.lenses.get(v);
        if (!lens) return value(f, v);
        // The callee ends it: hand over its whole restoration
        // and run nothing here after the call.
        if (moves(f, i, n)) return closureLens(f, lens, abi.arguments[n]!, body, false);
        const adapter = adapt(f, lens, abi.arguments[n]!, escapes, body);
        finishes.push({ index: n, finish: adapter.finish });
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
): Call {
    const { low } = f;
    const { cc, dot, entry, joinCode } = low.code;
    const rest = joinCode(
        args.map((a) => cc`, ${a}`),
        '',
    );
    const calling = (fn: Expr, environment: Expr): Call => ({
        expr: cc`${fn}(${environment}${rest})`,
        pure: false,
        effect: true,
    });
    if (i.field !== undefined)
        return calling(
            entry(value(f, callee(i)), f.outputLayouts.get(callee(i))!, i.field),
            dot(value(f, callee(i)), 'environment'),
        );
    if (w?.kind === 'adapt-borrows' && !w.dropped.length) {
        const source = low.layouts.program.wrappers.find((x) => x.id === w.source);
        const given = args.map((a, n) =>
            w.shared.includes(n) ? shareValue(low, a, abi.arguments[n]!) : a,
        );
        return callWith(f, i, source, low.layouts.abi(source!.abi), given);
    }
    if (w?.kind === 'invoke' || w?.kind === 'adapt-lens-result' || w?.kind === 'adapt-borrows')
        return calling(
            wrapperFunction(low, w.id),
            takesEnvironment(low.layouts, w.id) ? dot(value(f, callee(i)), 'environment') : 'NULL',
        );
    // A hosted operation has a generated trampoline that reads
    // the current instance and calls the host table. It always
    // returns its ABI's `returns` shape.
    if (w?.kind === 'host' || (w?.kind === 'native' && (abi.error || hasOwnFunction(w.definition))))
        return calling(wrapperFunction(low, w.id), 'NULL');
    if (w?.kind === 'native') return nativeInPlace(low, w.definition, abi, i.out.layout, args);
    return unsupported('Disposer invocation');
}

/** A native that cannot throw, as an expression in the caller. */
function nativeInPlace(
    low: CLowering,
    definition: string,
    abi: ConcreteABI,
    result: string,
    args: Expr[],
): Call {
    const { layout, program } = low.layouts;
    const op = requireImport(runtimeDefinition(program.semantic.program, definition), 'c').name;
    const kind = abi.arguments.length ? layout(abi.arguments[0]!).kind : undefined;
    const pure =
        // Dividing an Int can trap, so it is neither moved
        // nor dropped.
        (((infixImports.includes(op) && (!['==', '!='].includes(op) || isDirect(kind!))) ||
            op === '%') &&
            !(isIntegerStorage(kind) && (op === '/' || op === '%'))) ||
        op === '~-' ||
        op === 'toFloat' ||
        op === 'intMin' ||
        op === 'intMax' ||
        op === 'charCode' ||
        floatFunctions.has(op) ||
        op === 'floatToBits' ||
        op === 'floatFromBits' ||
        op === 'u64MulHigh' ||
        op === 'not';
    return {
        expr:
            simpleNative(low, op, args, result, abi.arguments) ??
            unsupported(cText`Native import ${definition}`),
        pure,
        effect: !pure && op !== 'heapsize' && op !== '[::]',
    };
}

/** Holds the outcome of a call that may throw, leaves if it did, and returns its result. */
function failureEdge(
    f: FunctionState,
    i: CallInstruction,
    abi: ConcreteABI,
    call: Expr,
    finish: Completion,
    body: Statement[],
): Expr {
    const { cc } = f.low.code;
    // A name of its own: the local passes see only what it calls.
    const raised = cText`raised${f.low.registry.nextRaised()}`;
    // A native may be called as a value: it fails where it is invoked. A callee that throws
    // records its own origin over this one.
    if (i.op === 'invoke') raisedHere(f, i.origin, body);
    body.push(cc`${f.low.names.returns(abi)} ${raised} = ${call};`);
    const failure: Statement[] = [];
    body.push({
        head: cText`if (__builtin_expect(${raised}.failed, 0))`,
        body: failure,
    });
    // The callee left its lenses as a return would, so what follows
    // a return follows here too.
    leave(
        f,
        cText`${raised}.as.error`,
        abi.error!,
        i.unwind ?? [],
        failure,
        finish,
        !!i.uncaught,
        // A native that waits lets other tasks run, so its own origin is recorded once it fails.
        i.op === 'native' ? i.origin : undefined,
    );
    return cc`${raised}.as.ok`;
}
