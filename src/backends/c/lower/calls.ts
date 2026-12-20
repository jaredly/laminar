import { same, type Expr } from '@/src/backend/imperative/code.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { requireImport, infixImports } from '@/src/runtime-imports.ts';
import { nativeCallOperation } from '@/src/backend/native-call.ts';
import { isIntegerStorage } from '@/src/scalars.ts';
import { borrowedCompletionOrder } from '@/src/typed-ir/place-semantics.ts';
import type { Statement } from '../syntax.ts';
import type { Lowered, Lowerable, Lens, ForwardPlan, FunctionContext } from './function.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import type { Data, Cell } from '../storage.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import type { LowerContext } from './context.ts';

/** Calls and adapters: forwarding a lens through a call and adapting input and output backing. Moved verbatim out of `lowerC`; `ctx` and `fn` carry what these bodies read. */
export function callFamily(ctx: LowerContext, fn: FunctionContext) {
    const {
        auxTypes,
        backingTypes,
        cText,
        cc,
        dot,
        duplicate,
        endpoint,
        incoming,
        isDirect,
        joinCode,
        layout,
        member,
        nextHelper,
        nextRaised,
        noFinish,
        packageNames,
        program,
        read,
        refs,
        returns,
        shareValue,
        simpleNative,
        star,
        storage,
        takesEnvironment,
        type,
        unsupported,
        use,
        wrapperFunction,
        zero,
    } = ctx;
    const {
        cell,
        closureLens,
        count,
        declare,
        enclosingFinishes,
        flushParameters,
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
        value,
        values,
        variables,
    } = fn;
    const forwardable = (
        lens: Lens,
        arm: { restored?: unknown[] },
        id: string,
    ): ForwardPlan | undefined => {
        if (arm.restored?.length) return undefined;
        // An incoming lens that changes type has no live form to restore it to.
        if (parameters.some((p) => layout(p.layout).fields.some((f) => f.name === 'replacement')))
            return undefined;
        const saved = storage.snapshot(),
            mark = variables.length;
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
            flushParameters(flushed);
            quiet = count(trial) === 0 && count(enclosing) === 0 && count(flushed) === 0;
            // Writing the incoming lenses back is part of the arm's own restoration when
            // it runs from a callback; the model then sees them as live again.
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
            variables.length = mark;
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
                    expression: cc`(${type(id)}){.read=${d.address}}`,
                    after: afterEnclosing,
                };
        }
        // Otherwise the arm's own restoration, the enclosing cleanup and the incoming
        // lenses' write-back all run from the callback of a struct built here.
        return { kind: 'closure', after: afterFlush };
    };
    // Adapt input/output backing at calls. Escaping calls use heap backing, so
    // a returned continuation never retains a pointer into the caller frame.
    const adapt = (
        lens: Lens,
        id: string,
        escapes: boolean,
        body: Statement[],
    ): { expression: string; finish: (body: Statement[]) => void } => {
        // A synchronous call over storage that needs no restoration can reuse
        // live endpoint addresses; the call's results stay in whatever it points at.
        const reusable = !escapes && lens.finish === noFinish && homogeneous(id);
        if (reusable) {
            const data = storage.get(lens.view);
            const existing = physicalLenses.find(
                (p) => p.layout === id && sameStorage(data, p.data),
            );
            if (existing) return { expression: existing.expression, finish: noFinish };
        }
        // A same-layout lens over live storage (a field of an in-place box, or an
        // incoming lens) is passed by address: nothing is copied or restored.
        const l = layout(id),
            input = l.fields.find((f) => f.name === 'read');
        if (
            input?.kind === 'pointer' &&
            input.layout &&
            !l.fields.some((f) => f.name === 'replacement')
        ) {
            const d = storage.get(lens.view);
            // An escaping call may keep the pointer, so only storage a heap box owns qualifies.
            if (
                !Array.isArray(d) &&
                d.address &&
                d.layout === input.layout &&
                (!escapes || d.heap)
            ) {
                const live = d;
                return {
                    expression: declare(id, cc`(${type(id)}){.read=${live.address}}`, body),
                    finish: (body) => {
                        storage.put(lens.view, live);
                        lens.finish(body);
                    },
                };
            }
        }
        const index = nextHelper(),
            name = locals.reference(`back${index}`),
            fields: string[] = [],
            fieldTypes: string[] = [],
            fieldLayouts: string[] = [],
            init: Statement[] = [];
        /** What each endpoint denotes after the call: its own live storage or the backing. */
        const live = new Map<string, Data>();
        const build = (id: string, path: string): Expr => {
            const l = layout(id),
                input = l.fields.find((f) => f.name === 'read');
            if (input?.kind === 'pointer' && input.layout) {
                const output = l.fields.find((f) => f.name === 'replacement');
                const d = storage.get(
                    storage.project(lens.view, path ? path.split('.').map(Number) : []),
                );
                // An endpoint already over live storage is pointed at, not copied.
                if (
                    !escapes &&
                    lens.finish === noFinish &&
                    !output &&
                    !Array.isArray(d) &&
                    d.layout === input.layout &&
                    d.address
                ) {
                    live.set(path, d);
                    return cc`(${type(id)}){.read=${d.address}}`;
                }
                const n = fields.length,
                    r = `read${n}`,
                    w = output ? `write${n}` : r;
                const access = cc`${name}${escapes ? '->' : '.'}${r}`;
                live.set(path, {
                    expression: access,
                    address: cc`&${name}${escapes ? '->' : '.'}${w}`,
                    layout:
                        output?.kind === 'pointer' && output.layout ? output.layout : input.layout,
                });
                fields.push(cText`${type(input.layout)} ${r};`);
                fieldTypes.push(type(input.layout));
                fieldLayouts.push(input.layout);
                // Heap backing is not zeroed; stack backing is, so only a nonzero
                // value needs writing there.
                const initial = read(d, input.layout);
                if (escapes || !same(initial, zero(input.layout)))
                    init.push(cc`${access} = ${initial};`);
                if (output?.kind === 'pointer' && output.layout) {
                    fields.push(cText`${type(output.layout)} ${w};`);
                    fieldTypes.push(type(output.layout));
                    fieldLayouts.push(output.layout);
                    if (escapes) init.push(cc`${name}->${w} = ${zero(output.layout)};`);
                }
                return cc`(${type(id)}){.read=&${name}${escapes ? '->' : '.'}${r}${output ? cc`, .replacement=&${name}${escapes ? '->' : '.'}${w}` : ''}}`;
            }
            return cc`(${type(id)}){${
                joinCode(
                    l.fields
                        .filter((f) => f.name.startsWith('item'))
                        .map(
                            (f, i) =>
                                cc`.${member(f.name)}=${build((f as { layout: string }).layout, path ? path + '.' + i : String(i))}`,
                        ),
                    ', ',
                ) || '0'
            }}`;
        };
        const expression = build(id, '');
        // Every endpoint was already live storage: there is nothing to stage.
        if (!fields.length)
            return {
                expression: declare(id, expression, body, undefined, {
                    pure: true,
                    inline: true,
                }),
                finish: lens.finish,
            };
        // Identical backings (same field types) share one definition.
        const backingKey = fields.join(' ');
        let backingType = backingTypes.get(backingKey);
        if (!backingType) {
            backingType = packageNames.unique(
                `Backing_${fieldTypes
                    .join('_')
                    .replace(/[^A-Za-z_0-9]/g, '_')
                    .slice(0, 60)}`,
            );
            backingTypes.set(backingKey, backingType);
            // Other bodies share this definition, so its types are its own, not this one's.
            const defined = backingType;
            refs.within(defined, () => fieldLayouts.forEach(type));
            auxTypes.push(
                new Declaration(
                    defined,
                    cText`typedef struct { ${backingKey || 'unsigned char inhabitant;'} } ${defined};`,
                ),
            );
        }
        use(backingType);
        cell(
            name,
            backingType + (escapes ? ' *' : ''),
            escapes ? cc`${use('allocate_context')}(sizeof *${name})` : undefined,
            body,
        );
        body.push(...init);
        const arg = declare(id, expression, body);
        if (reusable) {
            const result = (id: string, path = ''): Data =>
                live.get(path) ??
                layout(id)
                    .fields.filter((f) => f.name.startsWith('item'))
                    .map((f, n) =>
                        result((f as { layout: string }).layout, path ? path + '.' + n : String(n)),
                    );
            const data = result(id);
            return { expression: arg, finish: () => storage.put(lens.view, data) };
        }
        const outputs = (expr: Expr, id: string): Data => {
            const l = layout(id),
                f =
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
                // Copy before freeing backing; subsequent versions never reference freed memory.
                const result = declare(
                    endpoint(id, 'replacement'),
                    read(outputs(arg, id), endpoint(id, 'replacement')),
                    body,
                );
                storage.put(lens.view, {
                    expression: result,
                    layout: endpoint(id, 'replacement'),
                });
                lens.finish(body);
                if (escapes) body.push(cc`${use('release_context')}(${name});`);
            },
        };
    };
    const lowerCall = (
        i: Lowerable,
        body: Statement[],
        id: string,
        name: string,
    ): Lowered | undefined => {
        let expr!: Expr;
        // Only side-effect-free values that read no memory may be inlined or pruned.
        let pure = false;
        /** Unused results of these are dropped: they only read or aggregate. */
        let removable = false;
        /** The value is a call: an unused result leaves the call as a statement. */
        let effect = false;
        /** Native and invoke instructions. */
        switch (i.op) {
            case 'native':
            case 'invoke': {
                const calleeId = () =>
                    i.op === 'invoke' ? i.callee : unsupported('Native has no callable value');
                if (i.detached) return unsupported('spawn has no C implementation');
                // An indirect call goes through the callee record's entry; a
                // direct call invokes its known member's wrapper itself.
                if (
                    i.field !== undefined &&
                    !program.callables.some(
                        (x) =>
                            x.layout === outputLayouts.get(calleeId()) &&
                            x.entries.some((e) => e.field === i.field && e.abi === i.abi),
                    )
                )
                    unsupported('Missing callable storage contract');
                const w = program.wrappers.find((w) => w.id === i.wrapper)!;
                const native = nativeCallOperation(i, w);
                const abi = program.abis.find((a) => a.id === i.abi)!;
                const isLens = layout(id).fields.some((f) => f.name === 'restore');
                const adapters: { finish: (body: Statement[]) => void }[] = [];
                // Lenses end like nested scopes, the last argument first.
                const finishAdapters = (body: Statement[]) =>
                    borrowedCompletionOrder(adapters).forEach((a) => a.finish(body));
                let args: Expr[] = [];
                if (native?.name === 'dup') {
                    const lens = lenses.get(i.args[0]!)!;
                    const source = read(storage.get(lens.view), id);
                    expr = i.share ? shareValue(source, id) : duplicate(source, id);
                    adapters.push({ finish: lens.finish });
                } else if (native?.name === 'size') {
                    const lens = lenses.get(i.args[0]!)!,
                        vector = endpoint(outputLayouts.get(i.args[0]!)!, 'read');
                    expr = cc`(int64_t)${dot(read(storage.get(lens.view), vector), 'length')}`;
                    adapters.push({ finish: lens.finish });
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
                            // The callee ends it: hand over its whole restoration
                            // and run nothing here after the call.
                            return closureLens(lenses.get(v)!, abi.arguments[n]!, body, false);
                        const a = adapt(lenses.get(v)!, abi.arguments[n]!, isLens, body);
                        adapters.push(a);
                        return a.expression;
                    });
                    if (
                        i.field !== undefined ||
                        w?.kind === 'invoke' ||
                        w?.kind === 'adapt-lens-result'
                    )
                        expr =
                            i.field === undefined
                                ? cc`${wrapperFunction(i.wrapper!)}(${
                                      takesEnvironment(i.wrapper!)
                                          ? dot(value(calleeId()), 'environment')
                                          : 'NULL'
                                  }${joinCode(
                                      args.map((a) => cc`, ${a}`),
                                      '',
                                  )})`
                                : cc`${dot(value(calleeId()), i.field)}(${dot(value(calleeId()), 'environment')}${joinCode(
                                      args.map((a) => cc`, ${a}`),
                                      '',
                                  )})`;
                    else if (w?.kind === 'host') {
                        // A hosted operation has a generated trampoline that reads
                        // the current instance and calls the host table. It always
                        // returns its ABI's `returns` shape.
                        expr = cc`${wrapperFunction(w.id)}(NULL${joinCode(
                            args.map((a) => cc`, ${a}`),
                            '',
                        )})`;
                    } else if (w?.kind === 'native') {
                        if (abi.error) {
                            expr = cc`${wrapperFunction(w.id)}(NULL${joinCode(
                                args.map((a) => cc`, ${a}`),
                                '',
                            )})`;
                        } else {
                            const op = requireImport(
                                runtimeDefinition(program.semantic.program, w.definition),
                                'c',
                            ).name;
                            const kind = abi.arguments.length
                                ? layout(abi.arguments[0]!).kind
                                : undefined;
                            pure =
                                // Dividing an Int can trap, so it is neither moved
                                // nor dropped.
                                (((infixImports.includes(op) &&
                                    (!['==', '!='].includes(op) || isDirect(kind!))) ||
                                    op === '%') &&
                                    !(isIntegerStorage(kind) && (op === '/' || op === '%'))) ||
                                op === '~-' ||
                                op === 'toFloat' ||
                                op === 'charCode' ||
                                op === 'not';
                            effect = !pure && op !== 'heapsize' && op !== '[::]';
                            expr =
                                simpleNative(op, args, id, abi.arguments) ??
                                unsupported(cText`Native import ${w.definition}`);
                        }
                    } else return unsupported('Disposer invocation');
                }
                if (abi.error) {
                    // A name of its own: the local passes see only what it calls.
                    const raised = cText`raised${nextRaised()}`;
                    body.push(cc`${returns(abi)} ${raised} = ${expr};`);
                    const failure: Statement[] = [];
                    body.push({
                        head: cText`if (__builtin_expect(${raised}.failed, 0))`,
                        body: failure,
                    });
                    // The callee left its lenses as a return would, so what follows
                    // a return follows here too.
                    leave(
                        cText`${raised}.as.error`,
                        abi.error,
                        i.unwind ?? [],
                        failure,
                        finishAdapters,
                        !!i.uncaught,
                    );
                    declare(id, cc`${raised}.as.ok`, body, name, { pure: true });
                } else
                    declare(id, expr, body, name, {
                        pure: pure || removable,
                        inline: pure,
                        effect: effect || !!(i.field !== undefined || w?.kind !== 'native'),
                    });
                values.set(i.out.id, name);
                if (isLens) {
                    const rest = (body: Statement[]) => finishAdapters(body);
                    lenses.set(i.out.id, {
                        ...runtimeLens(name, id, rest),
                        forwarded: { expression: name, rest },
                    });
                } else finishAdapters(body);
                return undefined;
            }
        }
        return { expr, pure, removable, effect };
    };
    return { forwardable, adapt, lowerCall };
}
