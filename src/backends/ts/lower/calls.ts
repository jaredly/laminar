import { runtimeDefinition } from '@/src/runtime-services.ts';
import { borrowedCompletionOrder } from '@/src/typed-ir/place-semantics.ts';
import { reportingDescriptor } from '@/src/reporting.ts';
import type { SemanticType } from '@/src/frontend/elaborated.ts';
import type { Instance } from '@/src/typed-ir/typed-ir.ts';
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
import { dictionaryType, fail, tableKey, type TsModule } from './module.ts';
import { closeFn, finishView, pendingEntry, unwindActions, wrap } from './places.ts';
import { endingArguments, signatureOf as typeOfCallee } from './endings.ts';
import { effectiveUnwind } from './plan.ts';
import { isNative } from '@/src/definition-names.ts';
import { typeParameters } from './type-parameters.ts';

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
    const ds = required.get(i.definition)!.map(({ kind, parameter }) => {
        const actual = i.arguments.find((a) => a.parameter === parameter)!.type;
        return { value: dictionary(kind, actual), type: dictionaryType(kind, type(actual)) };
    });
    const ts = typeParameters(u.signature).map((p) =>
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
    return `((${ds.map(({ type }, k) => `${captured[k]}${annotation(type)}`).join(',')})=>${reference})(${ds.map(({ value }) => value)})`;
}

function calleeText(f: FunctionState, id: string): string {
    const instance = f.plan.directGlobals.get(id);
    return instance ? globalReference(f.m, instance) : f.name(id);
}

const signatureOf = (f: FunctionState, i: CallInstruction) => typeOfCallee(i, f.plan.values);

/** Names the adapters that a call will use more than once: it is passed and finished. */
export function nameAdapters(b: BlockState, i: Of<'call'>): void {
    const { f } = b;
    const { annotation, flow } = f.m;
    for (const a of i.args) {
        if (f.symbolicValues.get(a)?.kind === 'aggregate' && f.recipes.has(a)) {
            // Calls are an ABI boundary. Bind once: invocation and completion
            // reuse this adapter.
            b.emit(
                `const ${f.spelling(a)}${annotation(flow(f.plan.values.get(a)!))}=${f.name(a)};`,
            );
            f.recipes.delete(a);
        }
    }
}

/**
 * What finishes the borrowed arguments of a call, each part in completion order. An owned
 * argument is the callee's to finish.
 */
type Finish = {
    /** Every argument, for a call that threw or gave a plain value. */
    readonly all: string;
    /** The arguments that a lens result releases, which end as it is returned. */
    readonly released: string;
    /** The arguments that a lens result keeps borrowed, which end with it. */
    readonly retained: string;
};

function finishArguments(
    f: FunctionState,
    i: CallInstruction,
    signature: Signature | undefined,
): Finish {
    const { options, instructionFacts } = f.m;
    if (!options.debug && instructionFacts.get(i)?.call?.checkedThrow.arguments === 'empty')
        return { all: '', released: '', retained: '' };
    // Debug builds check that every borrowed argument was left full. The rest are finished only.
    const borrowed = options.debug
        ? i.args.flatMap((_, k) => {
              const t = signature?.args[k];
              return t?.tag === 'flow' && t.lensMode !== 'own' ? [k] : [];
          })
        : endingArguments(i, signature, f.plan.endings.of);
    const finishes = borrowedCompletionOrder(borrowed).map((k) => {
        const a = i.args[k]!;
        return {
            released: !!signature?.released?.includes(k),
            text: `${options.debug ? `rt.read(${f.name(a)});` : ''}${finishView(f, a)}`,
        };
    });
    const joined = (some: typeof finishes) => some.map((one) => one.text).join('');
    return {
        all: joined(finishes),
        released: joined(finishes.filter((one) => one.released)),
        retained: joined(finishes.filter((one) => !one.released)),
    };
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
        // A released argument ends as the result is returned, which is what `prepare` is for.
        // Only a lens result releases, so `plain` never runs where one is left out of it.
        const { all, released, retained } = finish;
        b.emit(
            pendingEntry(
                m,
                retained + plain,
                retained + lens,
                released + prepare,
                all + unwind,
                sameCompletion,
            ),
        );
    }
    rebindParameters(b, i);
    rebindDictionaries(b, definition, instance);
    return finished(printed(b.text() + 'continue tail;'));
}

function rebindParameters(b: BlockState, i: Of<'call'>): void {
    const { f } = b;
    const { cast, flow } = f.m;
    b.emit(
        i.args
            .map(
                (a, k) =>
                    `${f.parameterNames[k]} = ${cast(f.name(a), flow(f.fn.type.args[k]!), true)};`,
            )
            .join(''),
    );
}

function rebindDictionaries(b: BlockState, definition: string, instance: Instance): void {
    const { f } = b;
    const { required, dictionary, dictionaryName, cast } = f.m;
    const ds = required.get(definition)!;
    if (!ds.length) return;
    const passed = ds.map(({ kind, parameter }) => {
        const { type } = instance.arguments.find((a) => a.parameter === parameter)!;
        const value = dictionary(kind, type);
        return kind === 'number'
            ? cast(value, dictionaryType(kind, f.name(parameter)), true)
            : value;
    });
    b.emit(`[${ds.map(({ kind, parameter }) => dictionaryName(kind, parameter))}] = [${passed}];`);
}

/** The parts of a call that has work around it. */
type Invocation = {
    /** What finishes the arguments. */
    readonly finish: Finish;
    readonly text: string;
    /** The same call as a tree, which simplification can look into, when nothing is around it. */
    readonly tree: Expression | undefined;
};

export function lowerCall(b: BlockState, i: CallInstruction): Outcome {
    const { f } = b;
    const signature = signatureOf(f, i);
    const text = invocationText(f, i);
    const finish = finishArguments(f, i, signature);
    const direct = i.op === 'native' || f.plan.directGlobals.has(i.callee);
    const tree = !finish.all && direct ? invocationTree(f, i) : undefined;
    const call = { finish, text, tree };
    if (effectiveUnwind(f.m, i).length || finish.all || i.uncaught)
        return i.out.type.tag === 'plain'
            ? guardedValue(b, i, call, i.out.type.value)
            : guardedLens(f, i, call);
    if (tree) return { kind: 'value', value: tree, source: text };
    return opaque(text);
}

function nativeTree(f: FunctionState, i: Of<'native'>): Expression {
    const args = i.args.map((v) => f.reference(v));
    return f.m.nativeExpression(i.instance, args);
}

function invocationText(f: FunctionState, i: CallInstruction): string {
    if (i.op === 'native') return printExpression(nativeTree(f, i));
    const callee = calleeText(f, i.callee);
    const args = i.args.map((a) => f.name(a)).join(',');
    return f.m.suspending ? `yield* rt.call(${callee},[${args}])` : `${callee}(${args})`;
}

function invocationTree(f: FunctionState, i: CallInstruction): Expression {
    if (i.op === 'native') return nativeTree(f, i);
    const { js, suspending, flow } = f.m;
    const verbatim = (source: string): Expression => ({ kind: 'verbatim-literal', source });
    const callee = verbatim(calleeText(f, i.callee));
    const args = i.args.map((a): Expression => f.reference(a));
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
    { finish, text, tree }: Invocation,
    t: SemanticType,
): Outcome {
    const { f } = b;
    const descriptor = reportingDescriptor(t, f.m.descriptors);
    b.declare(i.out);
    const target = f.reference(i.out.id);
    const value = tree && !descriptor ? tree : { kind: 'opaque' as const, source: text };
    b.push({
        kind: 'try',
        body: [{ kind: 'expression', value: { kind: 'assign', target, value } }],
        caught: 'error',
        handler: [{ kind: 'opaque', source: failureEdge(f, i, finish.all) }],
    });
    b.emit(finish.all);
    if (descriptor) b.emit(`markReported(${f.spelling(i.out.id)},${q(descriptor)});`);
    return done;
}

/**
 * A call for a lens, with a failure edge. It may still reach the arguments that it keeps
 * borrowed, so they end with it.
 */
function guardedLens(f: FunctionState, i: CallInstruction, { finish, text }: Invocation): Outcome {
    const { m } = f;
    const failure = failureEdge(f, i, finish.all);
    const attempt = `let result${m.annotation(m.flow(i.out.type))};try {result=${text};}catch(error){${failure}}`;
    const { released, retained } = finish;
    const ended = retained ? `rt.scoped(result,${closeFn(m, retained)})` : 'result';
    return opaque(wrap(m, `${attempt}${released}return ${ended};`));
}
