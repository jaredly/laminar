import {
    suppressUnused,
    type Lowered,
    type Lowerable,
    type Lens,
    type FunctionContext,
} from './function.ts';
import { visit, mapScope, isLocal } from '@/src/backend/imperative/statements.ts';
import { same, isExpr, type Expr } from '@/src/backend/imperative/code.ts';
import {
    homogeneous as sharedHomogeneous,
    sameStorage as sharedSameStorage,
} from '@/src/backend/lens-focus.ts';
import type { View, Data } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import type { LowerContext } from './context.ts';

/** Closures and restoration: lenses as heap-allocated runtime lens structs. Moved verbatim out of `lowerC`; `ctx` and `fn` carry what these bodies read. */
export function closureFamily(ctx: LowerContext, fn: FunctionContext) {
    const {
        auxTypes,
        cText,
        cc,
        codes,
        declarations,
        disposers,
        dot,
        endpoint,
        flush,
        helpers,
        incoming,
        joinCode,
        layout,
        member,
        nativeCodes,
        nextHelper,
        optimize,
        program,
        read,
        refs,
        resultAdapters,
        storage,
        sumParts,
        sumValue,
        sumWriteBack,
        type,
        unit,
        use,
        zero,
    } = ctx;
    const {
        cell,
        declare,
        flushParameters,
        fresh,
        lenses,
        locals,
        mentionDeclared,
        value,
        values,
        variables,
    } = fn;
    // A lens needs no restoration when every endpoint is a plain read pointer.
    const homogeneous = (id: string): boolean => sharedHomogeneous(layout, id);
    /** Both denote the same live storage at every endpoint. Equal values are not enough. */
    const sameStorage = (a: Data, b: Data): boolean => sharedSameStorage(storage, a, b);
    /**
     * A lens as a heap-allocated runtime lens struct: a context holding the frame locals
     * its restoration reads, and a function that runs `lens.finish` (and, for the
     * function's own result, the incoming lenses' write-back).
     */
    const closureLens = (
        lens: Lens,
        layoutId: string,
        body: Statement[],
        flush: boolean,
    ): string => {
        const h = nextHelper(),
            context = `Restore${h}`,
            restore = `restore${h}`;
        // The context's local here; a function that moves lenses can build several.
        const ctx = fn.contexts++ ? `moved_context${h}` : 'ctx';
        // This body hands out the restoration function and its context.
        use(context);
        use(restore);
        const candidates = [...variables];
        const contextFields: string[] = [];
        const initial: Statement[] = [];
        const build = (view: View, id: string, path: string): Expr => {
            const scattered = sumParts(id);
            if (scattered) {
                // The focus is a union copy in the context; each field pointer addresses
                // the matching member of that copy (valid whichever constructor it holds).
                const r = `focus${path}`;
                contextFields.push(cText`${type(scattered.union)} ${r};`);
                initial.push(cc`${ctx}->${r} = ${read(storage.get(view), scattered.union)};`);
                return cc`(${type(id)}){.tag=${ctx}->${r}.tag, ${joinCode(
                    scattered.pointers.map(
                        (p) =>
                            cc`.${member(p.name)}=&${ctx}->${r}.as.v${p.variant}${p.name.includes('_') ? cc`.item${p.index}` : ''}`,
                    ),
                    ', ',
                )}}`;
            }
            const l = layout(id),
                input = l.fields.find((f) => f.name === 'read');
            if (input?.kind === 'pointer' && input.layout) {
                const r = `focus${path}`,
                    output = l.fields.find((f) => f.name === 'replacement');
                contextFields.push(cText`${type(input.layout)} ${r};`);
                initial.push(cc`${ctx}->${r} = ${read(storage.get(view), input.layout)};`);
                if (output?.kind === 'pointer' && output.layout)
                    contextFields.push(cText`${type(output.layout)} ${r}out;`);
                return cc`(${type(id)}){.read=&${ctx}->${r}${output ? cc`, .replacement=&${ctx}->${r}out` : ''}}`;
            }
            return cc`(${type(id)}){${
                joinCode(
                    l.fields
                        .filter((f) => f.name.startsWith('item'))
                        .map(
                            (f, i) =>
                                cc`.${member(f.name)}=${build(storage.project(view, [i]), (f as { layout: string }).layout, path + '_' + i)}`,
                        ),
                    ', ',
                ) || '0'
            }}`;
        };
        const resultExpression = build(lens.view, layoutId, '');
        const replacement = endpoint(layoutId, 'replacement');
        const saved = storage.snapshot();
        storage.put(lens.view, { expression: 'replacement', layout: replacement });
        const cleanup: Statement[] = [];
        lens.finish(cleanup);
        if (flush) flushParameters(cleanup);
        storage.reset(saved);
        // Only frame locals referenced by cleanup survive in the heap context.
        // Cleanup's own declarations were created after the candidate snapshot.
        const references = locals.reads(cleanup);
        visit(cleanup, (s) => {
            if (isLocal(s) && s.kind === 'set') references.add(s.name);
        });
        const captured = candidates.filter((v) => references.has(v.name));
        contextFields.unshift(
            ...captured.map((v) => {
                if (v.layout !== undefined) type(v.layout);
                return `${v.type} ${v.name};`;
            }),
        );
        const replacements = new Map(
            captured.map((v) => [v.name, locals.access('ctx', '->', locals.literal(v.name))]),
        );
        const rewrite = (value: Expr) => locals.rewriteReferences(value, replacements);
        const rewriteBody = (body: Statement[]): Statement[] =>
            body.map((s): Statement => {
                if (Array.isArray(s)) return rewriteBody(s);
                if (isExpr(s)) return rewrite(s);
                if (isLocal(s)) {
                    if (s.kind === 'set' && replacements.has(s.name))
                        return cc`${replacements.get(s.name)} = ${rewrite(s.value)};`;
                    return {
                        ...s,
                        ...(s.value === undefined ? {} : { value: rewrite(s.value) }),
                    };
                }
                return mapScope(s, rewrite, rewriteBody);
            });
        auxTypes.push(
            new Declaration(
                context,
                cText`typedef struct { ${contextFields.join(' ') || 'unsigned char inhabitant;'} } ${context};`,
            ),
        );
        declarations.push(
            new Declaration(
                restore,
                cText`${type(unit.id)} ${restore}(void *opaque, ${type(replacement)} replacement);`,
            ),
        );
        // What the cleanup mentions was recorded against this function, which is
        // the only function that can reach the restoration function.
        refs.within(restore, () => {
            use(context);
            helpers.push({
                name: restore,
                signature: cText`${type(unit.id)} ${restore}(void *opaque, ${type(replacement)} replacement)`,
                body: [
                    cc`${context} *ctx = opaque;`,
                    '(void)replacement;',
                    ...mentionDeclared(rewriteBody(suppressUnused(locals, cleanup, []))),
                    cc`${use('release_context')}(ctx);`,
                    cc`return ${zero(unit.id)};`,
                ],
            });
        });
        body.push(`${context} *${ctx} = ${use('allocate_context')}(sizeof *${ctx});`);
        captured.forEach((v) => body.push(cc`${ctx}->${locals.literal(v.name)} = ${v.name};`));
        body.push(...initial);
        const out = fresh();
        body.push(
            cc`${type(layoutId)} ${out} = ${resultExpression};`,
            cc`${out}.restore = ${restore};`,
            cc`${out}.context = ${ctx};`,
        );
        return out;
    };
    const runtimeLens = (
        name: string,
        id: string,
        after: (body: Statement[]) => void,
        readOnly = false,
    ): Lens => {
        const view = incoming(name, id);
        return {
            view,
            ...(readOnly ? { readOnly } : {}),
            finish: (body) => {
                if (readOnly) {
                    // Its producer may have more to restore; what it focuses is as it was.
                    const held = read(storage.get(view), endpoint(id, 'replacement'));
                    body.push({
                        head: cc`if (${dot(name, 'restore')})`,
                        body: [cc`${dot(name, 'restore')}(${dot(name, 'context')}, ${held});`],
                    });
                    after(body);
                    return;
                }
                const current = storage.get(view);
                if (
                    sumParts(id) &&
                    !Array.isArray(current) &&
                    current.scattered &&
                    same(current.scattered.lens, name)
                ) {
                    // Every write already went through the pointers; only the callback of
                    // a lens that carries one still has to run, with the final value.
                    body.push({
                        head: cc`if (${dot(name, 'restore')})`,
                        body: [
                            cc`${dot(name, 'restore')}(${dot(name, 'context')}, ${sumValue(name, id)});`,
                        ],
                    });
                    after(body);
                    return;
                }
                const replacement = declare(
                    endpoint(id, 'replacement'),
                    read(storage.get(view), endpoint(id, 'replacement')),
                    body,
                );
                body.push(
                    {
                        head: cc`if (${dot(name, 'restore')})`,
                        body: [
                            cc`${dot(name, 'restore')}(${dot(name, 'context')}, ${replacement});`,
                        ],
                    },
                    {
                        head: 'else',
                        body: (() => {
                            const b: Statement[] = [];
                            if (sumParts(id)) sumWriteBack(name, id, replacement, b);
                            else flush(name, id, storage.get(view), b);
                            return b;
                        })(),
                    },
                );
                after(body);
            },
        };
    };
    const lowerClosure = (i: Lowerable, body: Statement[], id: string): Lowered | undefined => {
        let expr!: Expr;
        // Only side-effect-free values that read no memory may be inlined or pruned.
        let pure = false;
        /** Unused results of these are dropped: they only read or aggregate. */
        let removable = false;
        /** The value is a call: an unused result leaves the call as a statement. */
        let effect = false;
        /** Making callables. */
        switch (i.op) {
            case 'make-callable': {
                const callable = program.callables.find((c) => c.id === i.callable)!;
                // A captured lens rides in the environment as a self-contained struct.
                const packed = new Map(
                    i.captures.flatMap((capture, n) => {
                        const lens = lenses.get(capture.value);
                        if (!lens) return [];
                        const slot = layout(callable.environment).fields[n] as {
                            layout: string;
                        };
                        return [[capture.value, closureLens(lens, slot.layout, body, false)]];
                    }),
                );
                const entries = callable.entries
                    .map((e) => {
                        const w = program.wrappers.find((w) => w.id === e.wrapper)!;
                        // Runtime joins reify native entries; ordinary intrinsics keep their storage lowering.
                        return w.kind === 'invoke'
                            ? cc`, .${member(e.field)}=${use(codes.get(w.code)!)}`
                            : w.kind === 'adapt-lens-result'
                              ? cc`, .${member(e.field)}=${use(resultAdapters.get(w.id)!)}`
                              : (w.kind === 'native' || w.kind === 'host') && nativeCodes.has(w.id)
                                ? cc`, .${member(e.field)}=${use(nativeCodes.get(w.id)!)}`
                                : '';
                    })
                    .join('');
                if (!i.captures.length && !entries) {
                    values.set(i.out.id, () => zero(id));
                    return undefined;
                }
                if (
                    !i.captures.length ||
                    (optimize &&
                        layout(callable.environment).fields.every(
                            (f) => f.kind === 'value' && layout(f.layout).kind === 'unit',
                        ))
                ) {
                    expr = cc`(${type(id)}){.environment=NULL${entries}}`;
                    break;
                }
                const environment = fresh();
                cell(
                    environment,
                    `${type(callable.environment)} *`,
                    cc`${use('allocate_context')}(sizeof *${environment})`,
                    body,
                );
                i.captures.forEach((capture, n) =>
                    body.push(
                        cc`${environment}->capture${n} = ${packed.get(capture.value) ?? value(capture.value)};`,
                    ),
                );
                expr = cc`(${type(id)}){.environment=${environment}, .dispose=${use(disposers.get(callable.dispose)!)}${entries}}`;
                break;
            }
        }
        return { expr, pure, removable, effect };
    };
    return { homogeneous, sameStorage, closureLens, runtimeLens, lowerClosure };
}
