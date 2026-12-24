import { runtimeDefinition } from '@/src/runtime-services.ts';
import { borrowedCompletionOrder } from '@/src/typed-ir/place-semantics.ts';
import { reportingDescriptor } from '@/src/reporting.ts';
import type { SemanticFlow, SemanticType } from '@/src/frontend/elaborated.ts';
import type { Instance, IRValue } from '@/src/typed-ir/typed-ir.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { printExpression, type Expression } from '../syntax.ts';
import {
    crossing,
    done,
    finished,
    opaque,
    printed,
    type BlockState,
    type Of,
    type Outcome,
} from './block.ts';
import type { FunctionState } from './function.ts';
import { hostedReference } from './hosted.ts';
import { fail, tableKey, type TsModule } from './module.ts';
import {
    closeFn,
    finishLens,
    materialize,
    pendingEntry,
    storedArgument,
    unwindActions,
    wrap,
} from './places.ts';
import { effectiveUnwind } from './plan.ts';
import { isNative } from '@/src/definition-names.ts';

const q = JSON.stringify;

type CallInstruction = Of<'native' | 'call'>;
type Signature = Extract<SemanticType, { tag: 'fn' }>;

/** What a use of a definition, a native or a hosted operation prints. */
export function globalReference(m: TsModule, i: Instance): string {
    const {
        program,
        options,
        name,
        native,
        units,
        required,
        dictionary,
        type,
        hot,
        annotation,
        flow,
        typeArgs,
    } = m;
    const resolved = runtimeDefinition(program, i.definition);
    if (isNative(resolved)) return native({ ...i, definition: resolved });
    // A selected platform's hosted operation is an ordinary import from the host module;
    // it never becomes a runtime native or an executable Laminar body.
    const hostSymbol = options.hostOperations?.get(i.definition);
    if (hostSymbol) return hostedReference(m, i, hostSymbol);
    const u = units.get(i.definition);
    if (!u) return fail(`Unknown definition ${i.definition}`);
    if (i.type.tag !== 'fn') return fail('Definition is not callable');
    const t = i.type;
    const ds = [...required.get(i.definition)!].map((p) =>
        dictionary(i.arguments.find((a) => a.parameter === p)!.type),
    );
    const ts = u.signature.quantified.map((p) =>
        type(i.arguments.find((a) => a.parameter === p)!.type),
    );
    // Instantiation expressions retain the Instance even when contextual inference
    // would choose a different generic instantiation. JavaScript needs only the name.
    // Hot mode resolves the entry through the caller's definition table, so a call site
    // compiled in an earlier generation reaches the current body for its fingerprint.
    const entry = hot ? `__lm_defs[${q(tableKey(u))}]` : name(i.definition);
    if (!ds.length) return entry + typeArgs(ts);
    const captured = ds.map((_, k) => `dict${k}`);
    const reference = `((${t.args.map((a, k) => `a${k}${annotation(flow(a))}`).join(',')}) => ${entry}${typeArgs(ts)}(${[...captured, ...t.args.map((_, k) => `a${k}`)].join(',')}))`;
    return `((${[...required.get(i.definition)!].map((p, k) => `${captured[k]}${annotation(`Num<${type(i.arguments.find((a) => a.parameter === p)!.type)}>`)}`).join(',')})=>${reference})(${ds})`;
}

function calleeText(f: FunctionState, id: string): string {
    const instance = f.plan.directGlobals.get(id);
    return instance ? globalReference(f.m, instance) : f.name(id);
}

function signatureOf(f: FunctionState, i: CallInstruction): Signature | undefined {
    if (i.op === 'native') return i.instance.type.tag === 'fn' ? i.instance.type : undefined;
    const type = f.plan.values.get(i.callee);
    return type?.tag === 'plain' && type.value.tag === 'fn' ? type.value : undefined;
}

/** Names the adapters that a call will use more than once: it is prepared, passed and finished. */
export function nameAdapters(b: BlockState, i: Of<'call'>): void {
    const { f } = b;
    const { annotation, flow } = f.m;
    for (const a of i.args) {
        if (f.symbolicValues.get(a)?.kind === 'aggregate' && f.recipes.has(a)) {
            // Calls are an ABI boundary. Bind once before initialization,
            // invocation and completion reuse this adapter.
            b.emit(
                `const ${f.spelling(a)}${annotation(flow(f.plan.values.get(a)!))}=${f.name(a)};`,
            );
            f.recipes.delete(a);
        }
    }
}

/**
 * Phase 4: whether argument `k` passes the caller's own lens handle, so that it needs neither the
 * identity preparation nor a caller-side finish.
 */
function isTransparent(f: FunctionState, i: CallInstruction, k: number): boolean {
    return i.op === 'call' && f.m.vectorAccess?.transparentArgument(i, k) === true;
}

/** Puts what each lens argument holds in the shape that a callee is given. */
function prepareArguments(
    f: FunctionState,
    i: CallInstruction,
    typeOf: (argument: string, k: number) => SemanticFlow | undefined,
): string {
    const { options, instructionFacts, cast, type } = f.m;
    const facts = instructionFacts.get(i)?.call;
    return i.args
        .map((a, k) => {
            if (isTransparent(f, i, k) || f.plan.reading.lenses.has(a)) return '';
            const t = typeOf(a, k);
            return t?.tag === 'flow' &&
                (options.debug || facts?.materialization[k] !== 'scalar-identity')
                ? `${f.name(a)}.replace(${cast(materialize(`(${cast(f.name(a) + '.peek()', type(t.read))})`, t.read), type(t.write), true)}${storedArgument(f.m, 'updated', t.read)});`
                : '';
        })
        .join('');
}

/** Finishes the borrowed arguments. An owned one is the callee's to finish. */
function finishArguments(
    f: FunctionState,
    i: CallInstruction,
    signature: Signature | undefined,
): string {
    const { options, instructionFacts } = f.m;
    if (!options.debug && instructionFacts.get(i)?.call?.checkedThrow.arguments === 'empty')
        return '';
    const borrowed = i.args.filter((_, k) => {
        const t = signature?.args[k];
        return t?.tag === 'flow' && t.lensMode !== 'own' && !isTransparent(f, i, k);
    });
    return borrowedCompletionOrder(borrowed)
        .map((a) => `${options.debug ? `rt.read(${f.name(a)});` : ''}${finishLens(f.m, f.name(a))}`)
        .join('');
}

/** A call of the function itself whose result is the function's: a jump to the head of its loop. */
export function returnSelfCall(b: BlockState, i: Of<'call'>): Outcome | undefined {
    const { f } = b;
    const { m, plan, definition } = f;
    const instance = plan.instances.get(i.callee);
    if (!definition || instance?.definition !== definition) return undefined;
    const signature = instance.type.tag === 'fn' ? instance.type : undefined;
    const finish = finishArguments(f, i, signature);
    const unwind = unwindActions(f, effectiveUnwind(m, i));
    // The invocation is tail-positioned, but its borrowed arguments and
    // crossed scopes still end after the eventual result. Keep those
    // continuations in heap storage rather than on the JavaScript stack.
    if (plan.continuations.has(i.out.id)) {
        const { plain, lens } = crossing(b);
        const { prepare, sameCompletion } = b.exit.after;
        const raised = finish + unwind;
        b.emit(pendingEntry(m, finish + plain, finish + lens, prepare, raised, sameCompletion));
    }
    b.emit(prepareArguments(f, i, (a) => plan.values.get(a)));
    rebindParameters(b, i);
    rebindDictionaries(b, definition, instance);
    return finished(printed(b.text() + 'continue tail;'));
}

function rebindParameters(b: BlockState, i: Of<'call'>): void {
    const { f } = b;
    const { cast, flow } = f.m;
    // Phase 4: transparent arguments are staged before any parameter is rebound, so a permuted
    // forwarding keeps the pre-rebinding handles. Same-position rebinding is a no-op.
    const stagedName = (k: number) => f.spelling(`${i.out.id}/tail-argument/${k}`);
    b.emit(
        i.args
            .map((a, k) => (isTransparent(f, i, k) ? `const ${stagedName(k)} = ${f.name(a)};` : ''))
            .join(''),
    );
    b.emit(
        i.args
            .map((a, k) => {
                const source = isTransparent(f, i, k) ? stagedName(k) : f.name(a);
                return `${f.parameterNames[k]} = ${cast(source, flow(f.fn.type.args[k]!), true)};`;
            })
            .join(''),
    );
}

function rebindDictionaries(b: BlockState, definition: string, instance: Instance): void {
    const { f } = b;
    const { required, dictionary, cast } = f.m;
    const ds = [...required.get(definition)!];
    if (!ds.length) return;
    const passed = ds.map((p) => {
        const { type } = instance.arguments.find((a) => a.parameter === p)!;
        return cast(dictionary(type), `Num<${f.name(p)}>`, true);
    });
    b.emit(`[${ds.map((p) => 'num_' + f.name(p))}] = [${passed}];`);
}

/** The parts of a call that has work around it. */
type Invocation = {
    /** What prepares the arguments, and what finishes them. */
    readonly initialize: string;
    readonly finish: string;
    readonly text: string;
    /** The same call as a tree, which simplification can look into, when nothing is around it. */
    readonly tree: Expression | undefined;
};

export function lowerCall(b: BlockState, i: CallInstruction): Outcome {
    const { f } = b;
    const signature = signatureOf(f, i);
    if (i.op === 'call' && i.detached) return spawnTask(f, i, signature);
    const fields = i.op === 'native' && f.m.vectorAccess?.copiedFields(i);
    if (fields)
        return i.out.type.tag === 'flow'
            ? readElement(b, i, signature, i.out.type.read)
            : copyFields(f, i, fields.length);
    const initialize = prepareArguments(f, i, (_, k) => signature?.args[k]);
    const text = invocationText(f, i, signature);
    const finish = finishArguments(f, i, signature);
    const direct = i.op === 'native' || f.plan.directGlobals.has(i.callee);
    const tree = !initialize && !finish && direct ? invocationTree(f, i, signature) : undefined;
    const call = { initialize, finish, text, tree };
    if (effectiveUnwind(f.m, i).length || finish || i.uncaught)
        return i.out.type.tag === 'plain'
            ? guardedValue(b, i, call, i.out.type.value)
            : guardedLens(f, i, call);
    if (tree) return { kind: 'value', value: tree, source: text };
    return opaque(initialize ? wrap(f.m, `${initialize}return ${text};`) : text);
}

/** The element itself, where a lens on it would only be read by the `copyFields` that follows. */
function readElement(
    b: BlockState,
    i: CallInstruction,
    signature: Signature | undefined,
    element: SemanticType,
): Outcome {
    const { f } = b;
    const { exact, js, cast, flow, type, typeArgs } = f.m;
    const [index, vector] = i.args.map((a) => f.name(a));
    const lens = cast(vector!, flow(signature!.args[1]!), true);
    const source = `rt.readElement${typeArgs([type(element)])}(${index},${lens},${exact})`;
    const out: IRValue = { id: i.out.id, type: { tag: 'plain', value: element } };
    if (effectiveUnwind(f.m, i).length || i.uncaught) {
        const call = { initialize: '', finish: '', text: source, tree: undefined };
        return guardedValue(b, i, call, element, out);
    }
    b.push({
        kind: 'local',
        id: out.id,
        spelling: f.spelling(out.id),
        type: js ? undefined : type(element),
        value: { kind: 'opaque', source },
    });
    return done;
}

/** A fresh tuple of the scalars in an element that `readElement` named. */
function copyFields(f: FunctionState, i: CallInstruction, count: number): Outcome {
    const { cast, flow } = f.m;
    const element = f.name(i.args[0]!);
    const typed = i.out.type.tag === 'plain' && i.out.type.value.tag === 'tuple';
    const base = typed ? element : `(${cast(element, 'readonly unknown[]', true)})`;
    const copy = `[${Array.from({ length: count }, (_, k) => `${base}[${k}]`)}]`;
    return opaque(typed ? copy : cast(copy, flow(i.out.type), true));
}

function spawnTask(f: FunctionState, i: Of<'call'>, signature: Signature | undefined): Outcome {
    if (!f.m.suspending)
        throw new BackendDiagnostic('unsupported-import', 'Detached calls require suspending mode');
    const returns = signature?.result;
    if (
        returns &&
        !(
            returns.tag === 'plain' &&
            (returns.value.tag === 'variable' ||
                (returns.value.tag === 'tuple' && !returns.value.items.length))
        )
    )
        throw new BackendDiagnostic('ts-unsupported', 'A spawned task must return ()');
    // Read the task and its arguments here; the call runs on its own.
    return opaque(
        `rt.spawnTask(rt.call(${calleeText(f, i.callee)},[${i.args.map((v) => f.name(v)).join(',')}]))`,
    );
}

function argumentText(
    f: FunctionState,
    i: CallInstruction,
    k: number,
    t: SemanticFlow | undefined,
): string {
    const { cast, flow } = f.m;
    const name = f.name(i.args[k]!);
    return isTransparent(f, i, k) && t?.tag === 'flow' ? cast(name, flow(t), true) : name;
}

function nativeTree(f: FunctionState, i: Of<'native'>): Expression {
    const args = i.args.map((v) => f.reference(v));
    return f.m.nativeExpression(i.instance, args);
}

function invocationText(
    f: FunctionState,
    i: CallInstruction,
    signature: Signature | undefined,
): string {
    if (i.op === 'native') return printExpression(nativeTree(f, i));
    const callee = calleeText(f, i.callee);
    const args = i.args.map((_, k) => argumentText(f, i, k, signature?.args[k])).join(',');
    return f.m.suspending ? `yield* rt.call(${callee},[${args}])` : `${callee}(${args})`;
}

function invocationTree(
    f: FunctionState,
    i: CallInstruction,
    signature: Signature | undefined,
): Expression {
    if (i.op === 'native') return nativeTree(f, i);
    const { js, suspending, flow } = f.m;
    const verbatim = (source: string): Expression => ({ kind: 'verbatim-literal', source });
    const callee = verbatim(calleeText(f, i.callee));
    const args = i.args.map((a, k): Expression =>
        isTransparent(f, i, k)
            ? { kind: 'opaque', source: argumentText(f, i, k, signature?.args[k]) }
            : f.reference(a),
    );
    if (!suspending) return { kind: 'call', callee, args };
    const run: Expression = {
        kind: 'call',
        callee: verbatim('rt.call'),
        types: js ? undefined : [flow(i.out.type)],
        args: [callee, { kind: 'array', items: args }],
    };
    return { kind: 'delegate', value: run };
}

/** What a failed call does before its error goes on: finishes the arguments, and unwinds. */
function failureEdge(f: FunctionState, i: CallInstruction, finish: string): string {
    const unwind = unwindActions(f, effectiveUnwind(f.m, i));
    // An uncaught call carries the callee's error past the unit boundary:
    // rethrow it as the class no program `catch` accepts.
    const raise = i.uncaught ? 'throw new LaminarUncaught(error.value);' : 'throw error;';
    return `if(!(error instanceof LaminarThrow))throw error;${finish}${unwind}${raise}`;
}

/** A call for a value of type `t`, with a failure edge. The value is assigned inside the `try`. */
function guardedValue(
    b: BlockState,
    i: CallInstruction,
    { initialize, finish, text, tree }: Invocation,
    t: SemanticType,
    out: IRValue = i.out,
): Outcome {
    const { f } = b;
    const descriptor = reportingDescriptor(t, f.m.descriptors);
    b.emit(initialize);
    b.declare(out);
    const target = f.reference(out.id);
    const value = tree && !descriptor ? tree : { kind: 'opaque' as const, source: text };
    b.push({
        kind: 'try',
        body: [{ kind: 'expression', value: { kind: 'assign', target, value } }],
        caught: 'error',
        handler: [{ kind: 'opaque', source: failureEdge(f, i, finish) }],
    });
    b.emit(finish);
    if (descriptor) b.emit(`markReported(${f.spelling(i.out.id)},${q(descriptor)});`);
    return done;
}

/** A call for a lens, with a failure edge. It may still reach its arguments, so they end with it. */
function guardedLens(
    f: FunctionState,
    i: CallInstruction,
    { initialize, finish, text }: Invocation,
): Outcome {
    const { m } = f;
    const failure = failureEdge(f, i, finish);
    const attempt = `let result${m.annotation(m.flow(i.out.type))};try {result=${text};}catch(error){${failure}}`;
    return opaque(
        wrap(m, `${initialize}${attempt}return rt.scoped(result,${closeFn(m, finish)});`),
    );
}
