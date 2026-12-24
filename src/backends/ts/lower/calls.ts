import { runtimeDefinition } from '@/src/runtime-services.ts';
import { borrowedCompletionOrder } from '@/src/typed-ir/place-semantics.ts';
import { reportingDescriptor } from '@/src/reporting.ts';
import type { Instance } from '@/src/typed-ir/typed-ir.ts';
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
import { closeFn, finishLens, materialize, pendingEntry, unwindActions } from './places.ts';
import { effectiveUnwind } from './plan.ts';

const q = JSON.stringify;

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
    if (resolved.startsWith('native/')) return native({ ...i, definition: resolved });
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

function callee(f: FunctionState, id: string): string {
    const instance = f.plan.directGlobals.get(id);
    return instance ? globalReference(f.m, instance) : f.name(id);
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

/** A call of the function itself whose result is the function's: a jump to the head of its loop. */
export function returnSelfCall(b: BlockState, i: Of<'call'>): Outcome | undefined {
    const { f } = b;
    const { m, plan, definition, parameterNames } = f;
    const { instances, values, reading } = plan;
    const { options, vectorAccess, instructionFacts, required, dictionary, cast, type, flow } = m;
    if (!definition || instances.get(i.callee)?.definition !== definition) return undefined;
    const inst = instances.get(i.callee)!;
    // Phase 4: transparent arguments are staged before any parameter is
    // rebound, so a permuted forwarding keeps the pre-rebinding handles.
    const transparentArguments = new Set(
        i.args.flatMap((_, k) => (vectorAccess?.transparentArgument(i, k) ? [k] : [])),
    );
    const stagedName = (k: number) => f.spelling(`${i.out.id}/tail-argument/${k}`);
    const borrowed = i.args.filter((a, k) => {
        const t = inst.type.tag === 'fn' ? inst.type.args[k] : values.get(a);
        return t?.tag === 'flow' && t.lensMode !== 'own' && !transparentArguments.has(k);
    });
    const finish =
        !options.debug && instructionFacts.get(i)?.call?.checkedThrow.arguments === 'empty'
            ? ''
            : borrowedCompletionOrder(borrowed)
                  .map(
                      (a) =>
                          `${options.debug ? `rt.read(${f.name(a)});` : ''}${finishLens(m, f.name(a))}`,
                  )
                  .join('');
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
    b.emit(
        i.args
            .map((a, k) => {
                if (transparentArguments.has(k) || reading.lenses.has(a)) return '';
                const t = values.get(a);
                return t?.tag === 'flow' &&
                    (options.debug ||
                        instructionFacts.get(i)?.call?.materialization[k] !== 'scalar-identity')
                    ? `${f.name(a)}.replace(${cast(materialize(`(${cast(f.name(a) + '.peek()', type(t.read))})`, t.read), type(t.write), true)});`
                    : '';
            })
            .join(''),
    );
    // Stage every transparent handle before rebinding, then assign from the
    // stage. Same-position rebinding is a no-op, and permutation is safe.
    b.emit(
        [...transparentArguments]
            .map((k) => `const ${stagedName(k)} = ${f.name(i.args[k]!)};`)
            .join(''),
    );
    b.emit(
        i.args
            .map((a, k) => {
                const source = transparentArguments.has(k) ? stagedName(k) : f.name(a);
                return `${parameterNames[k]} = ${cast(source, flow(f.fn.type.args[k]!), true)};`;
            })
            .join(''),
    );
    const ds = [...required.get(definition!)!];
    if (ds.length)
        b.emit(
            `[${ds.map((p) => 'num_' + f.name(p))}] = [${ds.map((p) => `${cast(dictionary(inst.arguments.find((a) => a.parameter === p)!.type), `Num<${f.name(p)}>`, true)}`)}];`,
        );
    return finished(printed(b.text() + 'continue tail;'));
}

export function lowerCall(b: BlockState, i: Of<'native' | 'call'>): Outcome {
    const { f } = b;
    const { m, plan } = f;
    const { values, reading, directGlobals } = plan;
    const {
        options,
        js,
        suspending,
        vectorAccess,
        instructionFacts,
        descriptors,
        nativeExpression,
        annotation,
        cast,
        type,
        flow,
    } = m;
    let e: string;
    let structured: Expression | undefined;
    const callType =
        i.op === 'native'
            ? { tag: 'plain' as const, value: i.instance.type }
            : values.get(i.callee);
    const signature =
        callType?.tag === 'plain' && callType.value.tag === 'fn' ? callType.value : undefined;
    if (i.op === 'call' && i.detached) {
        if (!suspending)
            throw new BackendDiagnostic(
                'unsupported-import',
                'Detached calls require suspending mode',
            );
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
        e = `rt.spawnTask(rt.call(${callee(f, i.callee)},[${i.args.map((v) => f.name(v)).join(',')}]))`;
        return opaque(e);
    }
    const callFacts = instructionFacts.get(i)?.call;
    // Phase 4: these arguments pass the caller's own lens handle, so they
    // need neither the identity preparation nor a caller-side finish.
    const transparentArgumentAt = (k: number): boolean =>
        i.op === 'call' && vectorAccess?.transparentArgument(i, k) === true;
    const argument = (a: (typeof i.args)[number], k: number): string => {
        const t = signature?.args[k];
        return transparentArgumentAt(k) && t?.tag === 'flow'
            ? cast(f.name(a), flow(t), true)
            : f.name(a);
    };
    const initialize = i.args
        .map((a, k) => {
            if (transparentArgumentAt(k) || reading.lenses.has(a)) return '';
            const t = signature?.args[k];
            return t?.tag === 'flow' &&
                (options.debug || callFacts?.materialization[k] !== 'scalar-identity')
                ? `${f.name(a)}.replace(${cast(materialize(`(${cast(f.name(a) + '.peek()', type(t.read))})`, t.read), type(t.write), true)});`
                : '';
        })
        .join('');
    const invoke =
        i.op === 'native'
            ? printExpression(
                  nativeExpression(
                      i.instance,
                      i.args.map((v) => f.reference(v)),
                  ),
              )
            : suspending
              ? `yield* rt.call(${callee(f, i.callee)},[${i.args.map(argument).join(',')}])`
              : `${callee(f, i.callee)}(${i.args.map(argument)})`;
    const borrowed = i.args.filter((_, k) => {
        const t = signature?.args[k];
        return t?.tag === 'flow' && t.lensMode !== 'own' && !transparentArgumentAt(k);
    });
    const finish =
        !options.debug && instructionFacts.get(i)?.call?.checkedThrow.arguments === 'empty'
            ? ''
            : borrowedCompletionOrder(borrowed)
                  .map(
                      (a) =>
                          `${options.debug ? `rt.read(${f.name(a)});` : ''}${finishLens(m, f.name(a))}`,
                  )
                  .join('');
    // An uncaught call carries the callee's error past the unit boundary:
    // rethrow it as the class no program `catch` accepts.
    const throwOut = i.uncaught ? 'throw new LaminarUncaught(error.value);' : 'throw error;';
    if (!initialize && !finish && (i.op === 'native' || directGlobals.has(i.callee))) {
        const invocation: Expression =
            i.op === 'native'
                ? nativeExpression(
                      i.instance,
                      i.args.map((v) => f.reference(v)),
                  )
                : suspending
                  ? {
                        kind: 'delegate',
                        value: {
                            kind: 'call',
                            callee: {
                                kind: 'verbatim-literal',
                                source: 'rt.call',
                            },
                            types: js ? undefined : [flow(i.out.type)],
                            args: [
                                {
                                    kind: 'verbatim-literal',
                                    source: callee(f, i.callee),
                                },
                                {
                                    kind: 'array',
                                    items: i.args.map((a, k) =>
                                        transparentArgumentAt(k)
                                            ? {
                                                  kind: 'opaque' as const,
                                                  source: argument(a, k),
                                              }
                                            : f.reference(a),
                                    ),
                                },
                            ],
                        },
                    }
                  : {
                        kind: 'call',
                        callee: {
                            kind: 'verbatim-literal',
                            source: callee(f, i.callee),
                        },
                        args: i.args.map((a, k) =>
                            transparentArgumentAt(k)
                                ? {
                                      kind: 'opaque' as const,
                                      source: argument(a, k),
                                  }
                                : f.reference(a),
                        ),
                    };
        if (!effectiveUnwind(m, i).length && !i.uncaught) structured = invocation;
        else if (
            i.out.type.tag === 'plain' &&
            !reportingDescriptor(i.out.type.value, descriptors)
        ) {
            b.push(
                {
                    kind: 'declare',
                    spelling: f.spelling(i.out.id),
                    type: js ? undefined : flow(i.out.type),
                },
                {
                    kind: 'try',
                    body: [
                        {
                            kind: 'expression',
                            value: {
                                kind: 'assign',
                                target: f.reference(i.out.id),
                                value: invocation,
                            },
                        },
                    ],
                    caught: 'error',
                    handler: [
                        {
                            kind: 'opaque',
                            source: `if(!(error instanceof LaminarThrow))throw error;${unwindActions(f, effectiveUnwind(m, i))}${throwOut}`,
                        },
                    ],
                },
            );
            return done;
        }
    }
    if ((effectiveUnwind(m, i).length || finish || i.uncaught) && i.out.type.tag === 'plain') {
        b.emit(initialize);
        b.push({
            kind: 'declare',
            spelling: f.spelling(i.out.id),
            type: js ? undefined : flow(i.out.type),
        });
        b.push({
            kind: 'try',
            caught: 'error',
            body: [
                {
                    kind: 'expression',
                    value: {
                        kind: 'assign',
                        target: f.reference(i.out.id),
                        value: { kind: 'opaque', source: invoke },
                    },
                },
            ],
            handler: [
                {
                    kind: 'opaque',
                    source: `if(!(error instanceof LaminarThrow))throw error;${finish}${unwindActions(f, effectiveUnwind(m, i))}${throwOut}`,
                },
            ],
        });
        b.emit(finish);
        const descriptor = reportingDescriptor(i.out.type.value, descriptors);
        if (descriptor) b.emit(`markReported(${f.spelling(i.out.id)},${q(descriptor)});`);
        return done;
    }
    if (effectiveUnwind(m, i).length || finish || i.uncaught) {
        const unwind = unwindActions(f, effectiveUnwind(m, i));
        const body = `${initialize}let result${annotation(flow(i.out.type))};try {result=${invoke};}catch(error){if(!(error instanceof LaminarThrow))throw error;${finish}${unwind}${throwOut}}${i.out.type.tag === 'flow' ? `return rt.scoped(result,${closeFn(m, finish)});` : finish + 'return result;'}`;
        e = suspending ? `yield* (function*(){${body}})()` : `(()=>{${body}})()`;
    } else {
        e =
            suspending && initialize
                ? `yield* (function*(){${initialize}return ${invoke};})()`
                : initialize
                  ? `(()=>{${initialize}return ${invoke};})()`
                  : invoke;
    }

    return { kind: 'value', value: structured ?? { kind: 'opaque', source: e }, source: e };
}
