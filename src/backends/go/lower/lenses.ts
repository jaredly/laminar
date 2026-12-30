import { same, type Expr } from '@/src/backend/imperative/code.ts';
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
import type { Leaf, View } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { declare, flushParameters, fresh, type FunctionState, type Lens } from './state.ts';
import { flush, incoming, read, sumCases, sumWriteBack } from './storage.ts';

/**
 * A lens as a runtime lens: its restoration becomes the `restore` function of a
 * struct built here (for the function's own result, with the incoming lenses'
 * write-back).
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
    const { endpoint, unit } = low.layouts;
    const { type } = low.names;
    const { go, zero } = low.code;
    const out = declare(f, layoutId, focusCopy(f, lens.view, layoutId, body), body);
    locals.mutable(out);
    const replacement = endpoint(layoutId, 'replacement');
    const cleanup = restoration(f, lens, replacement, flushIncoming);
    body.push({
        head: go`${out}.restore = func(_ any, replacement ${type(replacement)}) ${type(unit.id)}`,
        body: [...cleanup, go`return ${zero(unit.id)}`],
    });
    return out;
}

/** The lens of layout `id` on a copy, in locals of this function, of what `view` holds. */
function focusCopy(f: FunctionState, view: View, id: string, body: Statement[]): Expr {
    const { low, locals, storage } = f;
    const { layout, sumParts } = low.layouts;
    const { type } = low.names;
    const { dot, go, joinCode, member, zero } = low.code;
    const scattered = sumParts(id);
    if (scattered) {
        // The focus is a union copy; each field pointer addresses the matching member.
        const contents = read(low, storage.get(view), scattered.union);
        const focus = declare(f, scattered.union, contents, body);
        locals.mutable(focus);
        return go`${type(id)}{${member('tag')}: ${dot(focus, 'tag')}, ${joinCode(
            scattered.pointers.map((p) => {
                const held = dot(focus, low.names.caseMember(scattered.union, p.variant));
                return go`${member(p.name)}: &${
                    p.name.includes('_') ? dot(held, `item${p.index}`) : held
                }`;
            }),
            ', ',
        )}}`;
    }
    const l = layout(id),
        input = l.fields.find((f) => f.name === 'read');
    if (input?.kind === 'pointer' && input.layout) {
        const name = declare(f, input.layout, read(low, storage.get(view), input.layout), body);
        const output = l.fields.find((f) => f.name === 'replacement');
        const write =
            output?.kind === 'pointer' && output.layout
                ? declare(f, output.layout, zero(output.layout), body)
                : undefined;
        return go`${type(id)}{read: ${locals.address(name)}${
            write ? go`, replacement: ${locals.address(write)}` : ''
        }}`;
    }
    return go`${type(id)}{${joinCode(
        l.fields
            .filter((f) => f.name.startsWith('item'))
            .map(
                (field, n) =>
                    go`${member(field.name)}: ${focusCopy(
                        f,
                        storage.project(view, [n]),
                        (field as { layout: string }).layout,
                        body,
                    )}`,
            ),
        ', ',
    )}}`;
}

/**
 * What runs when the lens ends, with its final value in `replacement`, which has the layout
 * `layout`. Storage is left as it was.
 */
function restoration(
    f: FunctionState,
    lens: Lens,
    layout: string,
    flushIncoming: boolean,
): Statement[] {
    const { storage } = f;
    const saved = storage.snapshot();
    storage.put(lens.view, { expression: 'replacement', layout });
    const cleanup: Statement[] = [];
    lens.finish(cleanup);
    if (flushIncoming) flushParameters(f, cleanup, 'kept');
    storage.reset(saved);
    return cleanup;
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
    const { dot, go } = low.code;
    const restore = (value: Expr) => go`${dot(name, 'restore')}(${dot(name, 'context')}, ${value})`;
    const ifRestores = (then: Statement[], otherwise?: Statement[]): Statement => ({
        kind: 'if',
        arms: [
            { condition: go`${dot(name, 'restore')} != nil`, body: then },
            ...(otherwise ? [{ body: otherwise }] : []),
        ],
    });
    const current = storage.get(view);
    if (
        sumParts(id) &&
        !Array.isArray(current) &&
        current.scattered &&
        same(current.scattered.lens, name)
    ) {
        // Every write already went through the pointers; only the callback of a
        // lens that carries one still has to run, with the final value.
        const final: Statement[] = [];
        const value = sumUnion(f, name, id, final);
        body.push(ifRestores([...final, restore(value)]));
        return;
    }
    const contents = read(low, current, endpoint(id, 'replacement'));
    if (readOnly) {
        // Its producer may have more to restore; what it focuses is as it was.
        body.push(ifRestores([restore(contents)]));
        return;
    }
    const replacement = declare(f, endpoint(id, 'replacement'), contents, body);
    const written: Statement[] = [];
    if (sumParts(id)) sumWriteBack(low, name, id, replacement, written);
    else flush(low, name, id, current, written);
    body.push(ifRestores([restore(replacement)], written));
}

/** The union a scattered lens denotes, built by statements into `into`; returns its name. */
function sumUnion(f: FunctionState, expression: Expr, id: string, into: Statement[]): string {
    const { low, locals } = f;
    const { union } = low.layouts.sumParts(id)!;
    const { tagValue, type } = low.names;
    const name = fresh(f);
    into.push(locals.declaration(name, type(union)));
    const cases = sumCases(low, expression, id).map((value, k) => ({
        label: tagValue(union, k),
        body: [locals.assign(name, value)] as Statement[],
    }));
    locals.mutable(name);
    into.push({
        kind: 'switch',
        subject: low.code.dot(expression, 'tag'),
        cases,
    });
    return name;
}

/** What the trials of `forwardable` and `forwardsQuietly` read, and how Go spells them. */
function forwarding(f: FunctionState): {
    deps: ForwardDeps<Leaf>;
    dialect: ForwardDialect;
} {
    const { low, parameters, enclosingFinishes, storage } = f;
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
            directLens: (id, address) => low.code.go`${low.names.type(id)}{read: ${address}}`,
            // Go's own flushParameters queues a deferred write-back, which a trial must not.
            flushTrial: (body) =>
                writtenBack(parameters, 'kept').forEach(
                    (p) =>
                        p.readOnly || flush(low, p.expression, p.layout, storage.get(p.view), body),
                ),
            mark: () => () => {},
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
