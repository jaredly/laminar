import { isExpr, same, type Expr } from '@/src/backend/imperative/code.ts';
import { isLocal, mapScope, visit } from '@/src/backend/imperative/statements.ts';
import {
    forwardable as sharedForwardable,
    quiet,
    writtenBack,
    type Completion,
    type ForwardDeps,
    type ForwardDialect,
    type ForwardPlan,
} from '@/src/backend/lens-forward.ts';
import { countStatements } from '@/src/backend/lowering-frame.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import type { Leaf, View } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { cText } from './code.ts';
import {
    declare,
    flushParameters,
    fresh,
    mentionDeclared,
    type FunctionState,
    type Lens,
    type Variable,
} from './state.ts';
import { flush, incoming, read, sumValue, sumWriteBack } from './storage.ts';
import { suppressUnused } from './unused.ts';

/** The heap context of a lens being built: its local, and what fills it. */
type Context = {
    readonly local: string;
    readonly fields: string[];
    readonly initial: Statement[];
};

/**
 * A lens as a heap-allocated runtime lens struct: a context holding the frame locals
 * its restoration reads, and a function that runs `lens.finish` (and, for the
 * function's own result, the incoming lenses' write-back).
 */
export function closureLens(
    f: FunctionState,
    lens: Lens,
    layoutId: string,
    body: Statement[],
    /** Whether the incoming lenses' write-back is part of the restoration. */
    flushIncoming: boolean,
): string {
    const { low, locals } = f;
    const { type, use } = low.names;
    const { cc } = low.code;
    const h = low.registry.nextHelper(),
        contextType = `Restore${h}`,
        restore = `restore${h}`;
    // The context's local here; a function that moves lenses can build several.
    const ctx = f.contexts++ ? `moved_context${h}` : 'ctx';
    // This body hands out the restoration function and its context.
    use(contextType);
    use(restore);
    const candidates = [...f.variables];
    const context: Context = { local: ctx, fields: [], initial: [] };
    const result = focusCopy(f, context, lens.view, layoutId, '');
    const cleanup = restoration(f, lens, layoutId, flushIncoming);
    // Only frame locals referenced by cleanup survive in the heap context.
    // Cleanup's own declarations were created after the candidate snapshot.
    const references = locals.reads(cleanup);
    visit(cleanup, (s) => {
        if (isLocal(s) && s.kind === 'set') references.add(s.name);
    });
    const captured = candidates.filter((v) => references.has(v.name));
    const capturedFields = captured.map((v) => {
        if (v.layout !== undefined) type(v.layout);
        return `${v.type} ${v.name};`;
    });
    low.registry.auxTypes.push(
        new Declaration(
            contextType,
            cText`typedef struct { ${
                [...capturedFields, ...context.fields].join(' ') || 'unsigned char inhabitant;'
            } } ${contextType};`,
        ),
    );
    addRestore(f, restore, contextType, layoutId, throughContext(f, captured, cleanup));
    body.push(`${contextType} *${ctx} = ${use('allocate_context')}(sizeof *${ctx});`);
    captured.forEach((v) => body.push(cc`${ctx}->${locals.literal(v.name)} = ${v.name};`));
    body.push(...context.initial);
    const out = fresh(f);
    body.push(
        cc`${type(layoutId)} ${out} = ${result};`,
        cc`${out}.restore = ${restore};`,
        cc`${out}.context = ${ctx};`,
    );
    return out;
}

/** The lens of layout `id` on a copy, in the context, of what `view` holds. */
function focusCopy(f: FunctionState, context: Context, view: View, id: string, path: string): Expr {
    const { low, storage } = f;
    const { layout, sumParts } = low.layouts;
    const { type } = low.names;
    const { caseMember, cc, joinCode, member } = low.code;
    const { local: ctx, fields, initial } = context;
    const scattered = sumParts(id);
    if (scattered) {
        // The focus is a union copy in the context; each field pointer addresses
        // the matching member of that copy (valid whichever constructor it holds).
        const r = `focus${path}`;
        fields.push(cText`${type(scattered.union)} ${r};`);
        initial.push(cc`${ctx}->${r} = ${read(low, storage.get(view), scattered.union)};`);
        return cc`(${type(id)}){.tag=${ctx}->${r}.tag, ${joinCode(
            scattered.pointers.map(
                (p) =>
                    cc`.${member(p.name)}=&${ctx}->${r}.as.${caseMember(
                        scattered.union,
                        p.variant,
                    )}${p.name.includes('_') ? cc`.item${p.index}` : ''}`,
            ),
            ', ',
        )}}`;
    }
    const l = layout(id),
        input = l.fields.find((f) => f.name === 'read');
    if (input?.kind === 'pointer' && input.layout) {
        const r = `focus${path}`,
            output = l.fields.find((f) => f.name === 'replacement');
        fields.push(cText`${type(input.layout)} ${r};`);
        initial.push(cc`${ctx}->${r} = ${read(low, storage.get(view), input.layout)};`);
        if (output?.kind === 'pointer' && output.layout)
            fields.push(cText`${type(output.layout)} ${r}out;`);
        return cc`(${type(id)}){.read=&${ctx}->${r}${
            output ? cc`, .replacement=&${ctx}->${r}out` : ''
        }}`;
    }
    return cc`(${type(id)}){${
        joinCode(
            l.fields
                .filter((f) => f.name.startsWith('item'))
                .map(
                    (field, i) =>
                        cc`.${member(field.name)}=${focusCopy(
                            f,
                            context,
                            storage.project(view, [i]),
                            (field as { layout: string }).layout,
                            path + '_' + i,
                        )}`,
                ),
            ', ',
        ) || '0'
    }}`;
}

/**
 * What runs when the lens ends, with its final value in `replacement`. Storage is left as it
 * was.
 */
function restoration(
    f: FunctionState,
    lens: Lens,
    layoutId: string,
    flushIncoming: boolean,
): Statement[] {
    const { storage } = f;
    const saved = storage.snapshot();
    storage.put(lens.view, {
        expression: 'replacement',
        layout: f.low.layouts.endpoint(layoutId, 'replacement'),
    });
    const cleanup: Statement[] = [];
    lens.finish(cleanup);
    if (flushIncoming) flushParameters(f, cleanup, 'kept');
    storage.reset(saved);
    return cleanup;
}

/** `cleanup` as part of a function that finds the `captured` locals in its context. */
function throughContext(
    { low, locals }: FunctionState,
    captured: Variable[],
    cleanup: Statement[],
): Statement[] {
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
                    return low.code.cc`${replacements.get(s.name)} = ${rewrite(s.value)};`;
                return {
                    ...s,
                    ...(s.value === undefined ? {} : { value: rewrite(s.value) }),
                };
            }
            return mapScope(s, rewrite, rewriteBody);
        });
    return rewriteBody(suppressUnused(locals, cleanup, []));
}

/** The function that a lens of layout `layoutId` calls when it ends. */
function addRestore(
    f: FunctionState,
    restore: string,
    contextType: string,
    layoutId: string,
    cleanup: Statement[],
): void {
    const { endpoint, unit } = f.low.layouts;
    const { refs, type, use } = f.low.names;
    const { cc, zero } = f.low.code;
    const { declarations, helpers } = f.low.registry;
    const replacement = endpoint(layoutId, 'replacement');
    const signature = () =>
        cText`${type(unit.id)} ${restore}(void *opaque, ${type(replacement)} replacement)`;
    declarations.push(new Declaration(restore, signature() + ';'));
    // What the cleanup mentions was recorded against this function, which is
    // the only function that can reach the restoration function.
    refs.within(restore, () => {
        use(contextType);
        helpers.push({
            name: restore,
            signature: signature(),
            body: [
                cc`${contextType} *ctx = opaque;`,
                '(void)replacement;',
                ...mentionDeclared(f, cleanup),
                cc`${use('release_context')}(ctx);`,
                cc`return ${zero(unit.id)};`,
            ],
        });
    });
}

/**
 * The lens in the local `name`, which a call returned or the caller handed over. When it ends,
 * its own restoration runs, or its value is written where it points, and then `after`.
 */
export function runtimeLens(
    f: FunctionState,
    name: string,
    id: string,
    after: Completion,
    readOnly = false,
): Lens {
    const view = incoming(f.low, f.storage, name, id);
    return {
        view,
        ...(readOnly ? { readOnly } : {}),
        finish: (body) => {
            finishRuntimeLens(f, name, id, view, readOnly, body);
            after(body);
        },
    };
}

function finishRuntimeLens(
    f: FunctionState,
    name: string,
    id: string,
    view: View,
    readOnly: boolean,
    body: Statement[],
): void {
    const { low, storage } = f;
    const { endpoint, sumParts } = low.layouts;
    const { cc, dot } = low.code;
    const restoreWith = (value: Expr): Statement => ({
        head: cc`if (${dot(name, 'restore')})`,
        body: [cc`${dot(name, 'restore')}(${dot(name, 'context')}, ${value});`],
    });
    const current = storage.get(view);
    if (readOnly) {
        // Its producer may have more to restore; what it focuses is as it was.
        body.push(restoreWith(read(low, current, endpoint(id, 'replacement'))));
        return;
    }
    if (
        sumParts(id) &&
        !Array.isArray(current) &&
        current.scattered &&
        same(current.scattered.lens, name)
    ) {
        // Every write already went through the pointers; only the callback of
        // a lens that carries one still has to run, with the final value.
        body.push(restoreWith(sumValue(low, name, id)));
        return;
    }
    const replacement = declare(
        f,
        endpoint(id, 'replacement'),
        read(low, current, endpoint(id, 'replacement')),
        body,
    );
    const written: Statement[] = [];
    if (sumParts(id)) sumWriteBack(low, name, id, replacement, written);
    else flush(low, name, id, current, written);
    body.push(restoreWith(replacement), { head: 'else', body: written });
}

/** What the trials of `forwardable` and `forwardsQuietly` read, and how C spells them. */
function forwarding(f: FunctionState): {
    deps: ForwardDeps<Leaf>;
    dialect: ForwardDialect;
} {
    const { low, parameters, enclosingFinishes, storage, variables } = f;
    return {
        deps: {
            storage,
            layout: low.layouts.layout,
            parameters: writtenBack(parameters, 'kept'),
            enclosingFinishes,
            incoming: (expression, id) => incoming(low, storage, expression, id),
            count: countStatements,
        },
        dialect: {
            directLens: (id, address) => low.code.cc`(${low.names.type(id)}){.read=${address}}`,
            flushTrial: (body) => flushParameters(f, body, 'kept'),
            // A trial's temporaries are not variables of the function.
            mark: () => {
                const mark = variables.length;
                return () => {
                    variables.length = mark;
                };
            },
        },
    };
}

/** How a lens-valued case can return its arm's lens as a runtime lens, if it can. */
export function forwardable(
    f: FunctionState,
    lens: Lens,
    arm: { restored?: unknown[] },
    /** The layout of the arm's lens. */
    id: string,
    /** The layout of the case's lens. */
    whole: string,
): ForwardPlan<Leaf> | undefined {
    const { deps, dialect } = forwarding(f);
    return sharedForwardable(deps, dialect, lens, arm, id, whole);
}

/** Whether a forwarded lens may be returned as it is, since nothing is left to run after it. */
export function forwardsQuietly(f: FunctionState, rest: Completion): boolean {
    const { deps, dialect } = forwarding(f);
    return quiet(deps, dialect, rest);
}
