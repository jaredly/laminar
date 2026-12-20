import { type Cell, expression as code, type Expression, type Data } from '../storage.ts';
import {
    noFinish,
    type Lens,
    type ForwardPlan,
    type FunctionContext,
    type Lowerable,
    type Lowered,
} from './function.ts';
import { same, type Expr } from '@/src/backend/imperative/code.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { requireImport, infixImports } from '@/src/runtime-imports.ts';
import { nativeCallOperation } from '@/src/backend/native-call.ts';
import { isIntegerStorage } from '@/src/scalars.ts';
import { fingerprint } from '../types.ts';
import { borrowedCompletionOrder } from '@/src/typed-ir/place-semantics.ts';
import type { Statement } from '../syntax.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import type { LowerContext } from './context.ts';

/** Calls and adapters: forwarding a lens through a call and adapting input and output backing. Moved verbatim out of `lowerGo`; `ctx` and `fn` carry what these bodies read. */
export function callFamily(ctx: LowerContext, fn: FunctionContext) {
    const {
        backingTypes,
        callCode,
        codes,
        declarePackage,
        dot,
        element,
        endpoint,
        field,
        flush,
        go,
        goText,
        incoming,
        joinCode,
        layout,
        nativeCodes,
        nativeParameters,
        nextHelper,
        nextRaised,
        packageNames,
        program,
        read,
        resultAdapters,
        simpleNative,
        star,
        storage,
        swapElements,
        type,
        unsupported,
        use,
        vectorAt,
        vectorSlice,
        vectorUnsliced,
        wrapperUsesEnvironment,
        writeBytes,
        zero,
    } = ctx;
    const {
        checkedResults,
        closureLens,
        constants,
        copyRead,
        count,
        dataValues,
        declare,
        defer,
        enclosingFinishes,
        fresh,
        homogeneous,
        leave,
        lenses,
        locals,
        movesArgument,
        outputLayouts,
        parameters,
        physicalLenses,
        runtimeLens,
        sameStorage,
        values,
    } = fn;
    // Adapt input/output backing at calls.
    const adapt = (
        lens: Lens,
        id: string,
        escapes: boolean,
        body: Statement[],
    ): { expression: Expr; finish: (body: Statement[]) => void } => {
        const reusable = !escapes && lens.finish === noFinish && homogeneous(id);
        if (reusable) {
            const data = storage.get(lens.view);
            const existing = physicalLenses.find(
                (p) => p.layout === id && sameStorage(data, p.data),
            );
            if (existing) return { expression: existing.expression, finish: noFinish };
        }
        const index = nextHelper();
        const name = locals.reference(goText`back${index}`);
        locals.mutable(name);
        const fields: string[] = [];
        const fieldTypes: string[] = [];
        const init: Statement[] = [];
        const live = new Map<string, Data>();

        const build = (id: string, path: string): Expr => {
            const l = layout(id);
            const input = l.fields.find((f) => f.name === 'read');
            if (input?.kind === 'pointer' && input.layout) {
                const output = l.fields.find((f) => f.name === 'replacement');
                const d = storage.get(
                    storage.project(lens.view, path ? path.split('.').map(Number) : []),
                );
                if (
                    lens.finish === noFinish &&
                    !output &&
                    !Array.isArray(d) &&
                    d.layout === input.layout &&
                    d.address &&
                    // An escaping call may keep the pointer, so only a heap box's storage qualifies.
                    (!escapes || d.heap)
                ) {
                    live.set(path, d);
                    return go`${type(id)}{read: ${d.address}}`;
                }
                const n = fields.length;
                const r = `read${n}`;
                const w = output ? `write${n}` : r;
                live.set(path, {
                    expression: go`${name}.${field(w)}`,
                    address: go`&${name}.${field(w)}`,
                    layout:
                        output?.kind === 'pointer' && output.layout ? output.layout : input.layout,
                });
                fieldTypes.push(type(input.layout));
                fields.push(goText`${field(r)} ${type(input.layout)}`);
                const initial = read(d, input.layout);
                if (!same(initial, zero(input.layout)))
                    init.push(go`${name}.${field(r)} = ${initial}`);
                if (output?.kind === 'pointer' && output.layout) {
                    fieldTypes.push(type(output.layout));
                    fields.push(goText`${field(w)} ${type(output.layout)}`);
                    // Every adapter creates (or resets) its backing before
                    // filling the read fields. Replacement fields start zero.
                }
                return go`${type(id)}{read: &${name}.${field(r)}${output ? go`, replacement: &${name}.${field(w)}` : ''}}`;
            }
            return go`${type(id)}{${joinCode(
                l.fields
                    .filter((f) => f.name.startsWith('item'))
                    .map(
                        (f, i) =>
                            go`${field(f.name)}: ${build((f as { layout: string }).layout, path ? path + '.' + i : String(i))}`,
                    ),
                ', ',
            )}}`;
        };

        const expression = build(id, '');
        if (!fields.length) return { expression, finish: lens.finish };
        const backingKey = fields.join(';');
        let backingType = backingTypes.get(backingKey);
        if (!backingType) {
            const label = fields
                .map((f) => f.split(' ').at(-1))
                .join('_')
                .replace(/[^A-Za-z_0-9]/g, '_')
                .slice(0, 50);
            backingType = packageNames.unique(`Backing_${label}_${fingerprint(backingKey)}`);
            backingTypes.set(backingKey, backingType);
            declarePackage(
                backingType,
                goText`type ${backingType} struct {\n${joinCode(
                    fields.map((f) => go`\t${f}`),
                    '\n',
                )}\n}`,
                fieldTypes,
            );
        }
        body.push(
            locals.declaration(
                name,
                (escapes ? '*' : '') + backingType,
                escapes ? go`new(${use(backingType)})` : go`${use(backingType)}{}`,
                { zeroInitial: !escapes },
            ),
        );
        body.push(...init);

        if (reusable) {
            const output = (id: string, path = ''): Data => {
                const data = live.get(path);
                if (data) return data;
                return layout(id)
                    .fields.filter((f) => f.name.startsWith('item'))
                    .map((f, n) =>
                        output((f as { layout: string }).layout, path ? path + '.' + n : String(n)),
                    );
            };
            const data = output(id);
            return {
                expression,
                finish: () => storage.put(lens.view, data),
            };
        }

        const arg = declare(id, expression, body);
        const outputs = (expr: Expr, id: string): Data => {
            const l = layout(id);
            const f =
                l.fields.find((f) => f.name === 'replacement') ??
                l.fields.find((f) => f.name === 'read');
            if (f?.kind === 'pointer' && f.layout)
                return { expression: star(dot(expr, f.name)), layout: f.layout };
            return l.fields
                .filter((f) => f.name.startsWith('item'))
                .map((f) => outputs(dot(expr, f.name), (f as { layout: string }).layout));
        };

        return {
            expression: arg,
            finish: (body) => {
                const result = defer(
                    endpoint(id, 'replacement'),
                    () => read(outputs(arg, id), endpoint(id, 'replacement')),
                    body,
                );
                storage.put(lens.view, result);
                lens.finish(body);
            },
        };
    };
    const forwardable = (
        lens: Lens,
        arm: { restored?: unknown[] },
        id: string,
    ): ForwardPlan | undefined => {
        if (arm.restored?.length) return undefined;
        // An incoming lens that changes type has no live form to restore it to.
        if (parameters.some((p) => layout(p.layout).fields.some((f) => f.name === 'replacement')))
            return undefined;
        const saved = storage.snapshot();
        const l = layout(id),
            input = l.fields.find((f) => f.name === 'read');
        let quiet: boolean, afterEnclosing: Map<Cell, Data>, afterFlush: Map<Cell, Data>;
        try {
            const trial: Statement[] = [];
            (lens.forwarded ? lens.forwarded.rest : lens.finish)(trial);
            const enclosing: Statement[] = [];
            for (let k = enclosingFinishes.length - 1; k >= 0; k--)
                enclosingFinishes[k]!(enclosing);
            afterEnclosing = storage.snapshot();
            const flushed: Statement[] = [];
            parameters.forEach((p) => flush(p.expression, p.layout, storage.get(p.view), flushed));
            quiet = count(trial) === 0 && count(enclosing) === 0 && count(flushed) === 0;
            // The write-back is part of the arm's own restoration when it runs from a
            // callback; the model then sees the incoming lenses as live again.
            parameters.forEach((p) =>
                storage.put(p.view, storage.get(incoming(p.expression, p.layout))),
            );
            afterFlush = storage.snapshot();
        } catch (error) {
            // Storage this early in the function may not be restorable yet.
            if (error instanceof BackendDiagnostic) return undefined;
            throw error;
        } finally {
            storage.reset(saved);
        }
        const d = lens.forwarded ? undefined : storage.get(lens.view);
        if (quiet) {
            if (lens.forwarded)
                return {
                    kind: 'struct',
                    expression: lens.forwarded.expression,
                    after: afterEnclosing,
                };
            if (
                !l.fields.some((f) => f.name === 'replacement') &&
                input?.kind === 'pointer' &&
                input.layout &&
                d &&
                !Array.isArray(d) &&
                d.address &&
                d.heap &&
                d.layout === input.layout
            )
                return {
                    kind: 'struct',
                    expression: go`${type(id)}{read: ${d.address}}`,
                    after: afterEnclosing,
                };
        }
        return { kind: 'closure', after: afterFlush };
    };
    const lowerCall = (
        i: Lowerable,
        body: Statement[],
        id: string,
        name: string,
        hinted: string | undefined,
        value: (id: string) => Expr,
        operands: Map<string, Expression>,
    ): Lowered | undefined => {
        let expr!: Expression;
        let constructed: { name: string; payload: Data } | undefined;
        /** Native and invoke instructions. */
        switch (i.op) {
            case 'native':
            case 'invoke': {
                const calleeId = () =>
                    i.op === 'invoke' ? i.callee : unsupported('Native has no callable value');
                const w = program.wrappers.find((w) => w.id === i.wrapper)!;
                const native = nativeCallOperation(i, w);
                const abi = program.abis.find((a) => a.id === i.abi)!;
                const isLens = layout(id).fields.some((f) => f.name === 'restore');
                const adapters: { finish: (body: Statement[]) => void }[] = [];
                // Lenses end like nested scopes, the last argument first.
                const finishAdapters = (body: Statement[]) =>
                    borrowedCompletionOrder(adapters).forEach((a) => a.finish(body));
                if (i.detached) {
                    if (layout(id).kind !== 'unit')
                        return unsupported('A spawned task must return ()');
                    // The task value is read here, on the spawning task; only the call
                    // happens on the new one. A direct call of code with no captures
                    // reads nothing, and Go allows no unused local.
                    const task = fresh(),
                        callee = operands.get(calleeId())!,
                        at: Statement[] = [];
                    body.push(at);
                    let materialized = false;
                    operands.set(calleeId(), () => {
                        if (!materialized) {
                            materialized = true;
                            declare(outputLayouts.get(calleeId())!, code(callee), at, task);
                        }
                        return task;
                    });
                }
                // These registered natives have no observable effect in Go.
                // User functions and indirect calls remain effectful, including
                // traps, even when their returned value has no consumer.
                if (
                    w?.kind === 'native' &&
                    [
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
                    ].includes(
                        requireImport(
                            runtimeDefinition(program.semantic.program, w.definition),
                            'go',
                        ).name,
                    ) &&
                    // Dividing an Int can panic.
                    !(
                        ['/', '%'].includes(
                            requireImport(
                                runtimeDefinition(program.semantic.program, w.definition),
                                'go',
                            ).name,
                        ) && isIntegerStorage(layout(nativeParameters(w)[0]!).kind)
                    )
                ) {
                    values.set(
                        i.out.id,
                        defer(
                            id,
                            (at) => {
                                const args = i.args.map((v) => {
                                    const expr = value(v);
                                    return constants.has(String(expr))
                                        ? declare(outputLayouts.get(v)!, expr, at)
                                        : expr;
                                });
                                return (
                                    simpleNative(
                                        requireImport(
                                            runtimeDefinition(
                                                program.semantic.program,
                                                w.definition,
                                            ),
                                            'go',
                                        ).name,
                                        args,
                                        id,
                                        nativeParameters(w),
                                    ) ?? unsupported(goText`Native import ${w.definition}`)
                                );
                            },
                            body,
                            name,
                            true,
                            !hinted,
                        ).expression,
                    );
                    return undefined;
                }
                let args: Expr[] = [];
                let duplicate: Data | undefined;
                if (native?.name === 'dup') {
                    const lens = lenses.get(i.args[0]!)!;
                    duplicate = copyRead(storage.get(lens.view), id, body, name, !!i.share);
                    expr = () => read(duplicate!, id);
                    adapters.push({ finish: lens.finish });
                } else if (native?.name === 'size') {
                    const lens = lenses.get(i.args[0]!)!,
                        vector = endpoint(outputLayouts.get(i.args[0]!)!, 'read');
                    // The local exists only if something reads it: Go rejects unused
                    // locals, and an unused length has no effect to preserve.
                    // The read happens here, where the view has its current contents.
                    const length = go`int64(len(${read(storage.get(lens.view), vector)}))`;
                    const at: Statement[] = [];
                    body.push(at);
                    let materialized = false;
                    values.set(i.out.id, () => {
                        if (!materialized) {
                            materialized = true;
                            at.push(
                                locals.declaration(name, type(id), length, {
                                    pure: true,
                                }),
                            );
                        }
                        return name;
                    });
                    lens.finish(body);
                    return undefined;
                } else if (native?.name === 'swapElements' && !abi.error) {
                    const lens = lenses.get(i.args[2]!)!,
                        vector = endpoint(outputLayouts.get(i.args[2]!)!, 'read');
                    body.push(
                        go`${swapElements(vector)}(${read(storage.get(lens.view), vector)}, ${value(i.args[0]!)}, ${value(i.args[1]!)})`,
                    );
                    values.set(i.out.id, () => zero(id));
                    lens.finish(body);
                    return undefined;
                } else if (native?.name === 'writeBytes' && !abi.error) {
                    const lens = lenses.get(i.args[1]!)!,
                        vector = endpoint(outputLayouts.get(i.args[1]!)!, 'read');
                    body.push(
                        go`${writeBytes(vector)}(${value(i.args[0]!)}, ${read(storage.get(lens.view), vector)})`,
                    );
                    values.set(i.out.id, () => zero(id));
                    lens.finish(body);
                    return undefined;
                } else if (native?.name === 'slice' && !abi.error) {
                    // The view is a slice of its own over the parent's array, so
                    // writes through it need no write-back.
                    const parent = lenses.get(i.args[2]!)!,
                        vector = endpoint(outputLayouts.get(i.args[2]!)!, 'read');
                    const original = fresh(),
                        header = fresh(),
                        at = fresh();
                    body.push(
                        locals.declaration(
                            original,
                            type(vector),
                            go`${vectorSlice(vector)}(${read(storage.get(parent.view), vector)}, ${value(i.args[0]!)}, ${value(i.args[1]!)})`,
                        ),
                        locals.declaration(header, type(vector), original),
                        locals.declaration(at, goText`*${type(vector)}`, locals.address(header)),
                    );
                    const view = storage.own({
                        expression: go`*${at}`,
                        layout: vector,
                        address: at,
                    });
                    lenses.set(i.out.id, {
                        view,
                        finish: (body) => {
                            const d = storage.get(view);
                            if (Array.isArray(d) || !same(d.address, at))
                                body.push(go`*${at} = ${read(d, vector)}`);
                            body.push(go`${vectorUnsliced(vector)}(*${at}, ${original})`);
                            parent.finish(body);
                        },
                    });
                    return undefined;
                } else if (native?.name === '[]' && !abi.error) {
                    // The element lives in the slice's backing array, so writing
                    // through its address updates the vector in place.
                    const parent = lenses.get(i.args[1]!)!,
                        vector = endpoint(outputLayouts.get(i.args[1]!)!, 'read'),
                        item = element(vector);
                    const at = fresh();
                    body.push(
                        locals.declaration(
                            at,
                            goText`*${type(item)}`,
                            go`${vectorAt(vector)}(${read(storage.get(parent.view), vector)}, ${value(i.args[0]!)})`,
                        ),
                    );
                    const view = storage.own({
                        expression: go`*${at}`,
                        layout: item,
                        address: at,
                    });
                    lenses.set(i.out.id, {
                        view,
                        finish: (body) => {
                            const d = storage.get(view);
                            // Restoring the element's own live contents changes nothing.
                            if (Array.isArray(d) || !same(d.address, at))
                                body.push(go`*${at} = ${read(d, item)}`);
                            parent.finish(body);
                        },
                    });
                    return undefined;
                } else if (native?.name === 'fst') {
                    const parent = lenses.get(i.args[0]!)!;
                    lenses.set(i.out.id, {
                        view: storage.project(parent.view, [0]),
                        finish: parent.finish,
                    });
                    return undefined;
                } else {
                    args = i.args.map((v, n) => {
                        if (!lenses.has(v)) return value(v);
                        if (
                            i.op === 'native'
                                ? i.instance.type.tag === 'fn' &&
                                  i.instance.type.args[n]?.tag === 'flow' &&
                                  !!i.instance.type.args[n]?.owned
                                : movesArgument(calleeId(), n)
                        )
                            // The callee ends it: hand over its whole restoration and
                            // run nothing here after the call.
                            return closureLens(lenses.get(v)!, abi.arguments[n]!, body, false);
                        const a = adapt(lenses.get(v)!, abi.arguments[n]!, isLens, body);
                        adapters.push(a);
                        return a.expression;
                    });
                    if (
                        i.field !== undefined ||
                        w?.kind === 'invoke' ||
                        w?.kind === 'adapt-lens-result'
                    ) {
                        // A direct call invokes its known member's wrapper itself.
                        const direct =
                            i.field !== undefined
                                ? undefined
                                : w.kind === 'invoke'
                                  ? codes.get(w.code)
                                  : (use(String(resultAdapters.get(w.id))) ??
                                    unsupported(goText`Direct ${w.kind} call`));
                        expr =
                            direct && w.kind === 'invoke'
                                ? callCode(
                                      w.code,
                                      () => dot(value(calleeId()), 'environment'),
                                      args,
                                  )
                                : direct
                                  ? go`${direct}(${wrapperUsesEnvironment(w.id) ? dot(value(calleeId()), 'environment') : 'nil'}${joinCode(
                                        args.map((a) => go`, ${a}`),
                                        '',
                                    )})`
                                  : go`${dot(value(calleeId()), i.field!)}(${dot(value(calleeId()), 'environment')}${joinCode(
                                        args.map((a) => go`, ${a}`),
                                        '',
                                    )})`;
                    } else if (w?.kind === 'host') {
                        expr = go`${use(nativeCodes.get(w.id)!)}(nil${joinCode(
                            args.map((a) => go`, ${a}`),
                            '',
                        )})`;
                    } else if (w?.kind === 'native') {
                        expr = abi.error
                            ? go`${use(nativeCodes.get(w.id)!)}(nil${joinCode(
                                  args.map((a) => go`, ${a}`),
                                  '',
                              )})`
                            : (simpleNative(
                                  requireImport(
                                      runtimeDefinition(program.semantic.program, w.definition),
                                      'go',
                                  ).name,
                                  args,
                                  id,
                                  nativeParameters(w),
                              ) ?? unsupported(goText`Native import ${w.definition}`));
                    } else {
                        return unsupported(goText`Wrapper kind ${w?.kind}`);
                    }
                }
                if (abi.error && !i.detached) {
                    // Names of their own: the local passes see only the call's operands.
                    const raised = goText`raised${nextRaised()}`;
                    const call = code(expr);
                    // Select the result binding when its IR consumer requests it.
                    // The call itself always runs here, before cleanup and routing.
                    const invocation: Statement[] = [];
                    const resultName = locals.reference(goText`${raised}_value`);
                    let selected = isLens;
                    const bindResult = (needed: boolean) => {
                        selected = needed;
                        invocation[0] = locals.format(
                            (call) =>
                                `${selected ? resultName : '_'}, ${raised}_error, ${raised}_failed := ${call}`,
                            call,
                        );
                    };
                    checkedResults.push({ name: resultName, bind: bindResult });
                    bindResult(isLens);
                    body.push(invocation);
                    const failure: Statement[] = [];
                    body.push({ head: goText`if ${raised}_failed`, body: failure });
                    // The callee left its lenses as a return would, so what follows a
                    // return follows here too.
                    leave(
                        goText`${raised}_error`,
                        abi.error,
                        i.unwind ?? [],
                        failure,
                        finishAdapters,
                        !!i.uncaught,
                    );
                    if (isLens) {
                        declare(id, goText`${raised}_value`, body, name);
                        values.set(i.out.id, name);
                    } else if (layout(id).kind !== 'unit') {
                        // A local only if something reads it: Go allows none unused.
                        const at: Statement[] = [];
                        body.push(at);
                        let materialized = false;
                        values.set(i.out.id, () => {
                            if (!materialized) {
                                bindResult(true);
                                at.push(
                                    locals.declaration(name, type(id), goText`${raised}_value`, {
                                        pure: true,
                                    }),
                                );
                                materialized = true;
                            }
                            return name;
                        });
                    } else values.set(i.out.id, () => zero(id));
                } else if (duplicate) {
                    dataValues.set(i.out.id, duplicate);
                    values.set(i.out.id, () => read(duplicate!, id));
                } else if (isLens) {
                    declare(id, code(expr), body, name);
                    values.set(i.out.id, name);
                } else {
                    // Calls execute even when their result is discarded. Only
                    // introduce a result local if a later IR consumer asks for it.
                    const call = code(expr);
                    if (i.detached) {
                        body.push(go`go func() { ${call} }()`);
                        values.set(i.out.id, () => zero(id));
                        finishAdapters(body);
                        return undefined;
                    }
                    const at: Statement[] = [call];
                    body.push(at);
                    let materialized = false;
                    values.set(
                        i.out.id,
                        layout(id).kind === 'unit'
                            ? zero(id)
                            : () => {
                                  if (!materialized) {
                                      at[0] = locals.declaration(name, type(id), call);
                                      materialized = true;
                                  }
                                  return name;
                              },
                    );
                }
                if (isLens) {
                    const rest = (body: Statement[]) => finishAdapters(body);
                    lenses.set(i.out.id, {
                        ...runtimeLens(name, id, rest),
                        forwarded: { expression: name, rest },
                    });
                } else {
                    finishAdapters(body);
                }
                return undefined;
            }
        }
        return { expr, constructed };
    };
    return { adapt, forwardable, lowerCall };
}
