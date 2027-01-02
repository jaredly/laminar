import {
    names,
    type AssignedPlace,
    type Lens,
    type Linear,
    type Pat,
    type Term,
} from '../../ast.ts';
import { captureUses } from '../../captures.ts';
import { taskType } from '../../task-library.ts';
import { freshEffect } from '../../../effects.ts';
import type { Pending } from '../../../unwind.ts';
import { argumentHint, fieldHint, known, type Hint } from '../../hints.ts';
import { flow, NOWHERE, type Ty } from '../../types.ts';
import type { Binding, Borrow, Env, Root, View } from '../context.ts';
import { holdsOf, wholeFlag } from '../context.ts';
import { placeName } from '../lens-mode.ts';
import type { InferVisitContext } from './context.ts';

export function alias(ctx: InferVisitContext, n: Lens, env: Env): Binding {
    if (n.type === 'field') {
        let root: Lens = n;
        while (root.type === 'field') root = root.target;
        const b = ctx.fieldPlace(n, env);
        if (root.type === 'id') ctx.ownership.lend(b.root, root);
        return b;
    }
    if (n.type !== 'id')
        return ctx.error(
            'unsupported-alias',
            n.loc,
            'Persistent aliases currently require a variable lens',
        );
    const b = ctx.lookup(env, n.text, n.loc);
    if (b.scheme)
        ctx.error('immutable-definition', n.loc, 'Reusable definitions cannot be lens targets');
    ctx.ownership.lend(b.root, n);
    return b;
}
/**
 * A name for a lens of a shared value. It borrows nothing, so it is only another name for the
 * place, and nothing has to end.
 */
function sharedAlias(
    ctx: InferVisitContext,
    n: (Linear | Lens) & { type: 'let' },
    b: Binding,
    type: Ty,
    sub: Env,
    p: Pat,
    isLens: boolean,
    expected?: Hint,
): Ty | View {
    if (n.value.type === 'lens') ctx.record(n.value.lens, flow(type, type));
    const scope = ctx.ownership.inScope();
    // The owner of a match is only matched, so it need not be one whole.
    ctx.pattern(p, type, sub, n.borrowedOwner ? { ...b, replaceable: undefined } : b);
    ctx.nominal.closeMatch([p], n.loc);
    const close = () => {
        ctx.ownership.forget(scope);
        ctx.builder.scopes.push({
            node: ctx.builder.node(n),
            bindings: names(p).map((name) => sub.get(name)!.id!),
            exit: ctx.trapped ? [] : [ctx.ownership.state(b.root)],
        });
    };
    if (isLens) {
        const view = ctx.lens(n.body as Lens, sub);
        return {
            ...view,
            lensMode: undefined,
            holder: undefined,
            put: (t) => {
                view.put(t);
                close();
            },
        };
    }
    const result = ctx.linear(n.body as Linear, sub, expected);
    close();
    return result;
}
/** The type that `place` holds, as far as it is known. It borrows and decides nothing. */
function placeHint(ctx: InferVisitContext, place: AssignedPlace | undefined, env: Env): Hint {
    const binding = place && env.get(place.root);
    if (!place || !binding || binding.scheme) return undefined;
    let type: Hint = ctx.ownership.partAt(binding.root.type, binding.path);
    for (const step of place.steps) {
        const t = known(ctx.solver, type);
        if (!t) return undefined;
        type =
            'element' in step
                ? argumentHint(ctx.solver, t, 'Vector', 0)
                : fieldHint(
                      ctx.solver,
                      ctx.ownership.isWrappedRecord(t) ? ctx.ownership.unwrap(t, NOWHERE).held : t,
                      step.field,
                  );
    }
    return type;
}
export function letBody(
    ctx: InferVisitContext,
    n: (Linear | Lens) & { type: 'let' },
    env: Env,
    isLens: boolean,
    expected?: Hint,
): Ty | View {
    const sub = env.child();
    const p: Pat =
        n.pat.type === 'drop' && n.value.type === 'fn' && n.value.name
            ? { type: 'id', text: n.value.name, loc: n.value.loc }
            : n.pat;
    if (n.value.type === 'lens' && n.value.lens.type !== 'id' && n.value.lens.type !== 'field')
        return computedAlias(ctx, n, env, sub, p, isLens, expected);
    if (n.value.type === 'lens') {
        const b = alias(ctx, n.value.lens, env);
        const type = ctx.ownership.get(b, n.loc);
        ctx.use(n.value.lens, b, 'lens');
        if (b.root.shared) return sharedAlias(ctx, n, b, type, sub, p, isLens, expected);
        const before = ctx.ownership.state(b.root);
        const borrow: Borrow = {
            path: b.path,
            parent: b.permit,
            id: ctx.builder.borrow(),
            at: n,
            focus: n.borrowedOwner,
        };
        ctx.builder.borrows.push({
            id: borrow.id,
            node: ctx.builder.node(n),
            place: b.root.place!,
            path: [...b.path],
            ...ctx.ownership.records(b.root.type, b.path),
            parent: b.permit?.id,
        });
        ctx.ownership.assertLocal(b.root);
        b.root.borrows.add(borrow);
        ctx.ownership.transition('borrow-open', b, before);
        const aliased = {
            ...b,
            permit: borrow,
            replaceable: n.borrowedOwner ? undefined : b.replaceable,
            spine: n.borrowedOwner ? wholeFlag(b) : undefined,
        };
        const scope = ctx.ownership.inScope();
        ctx.pattern(p, type, sub, aliased);
        ctx.nominal.closeMatch([p], n.loc);
        const end: Pending<Root> = {
            what: 'a borrow',
            holds: {
                root: b.root,
                path: b.path,
                name: ctx.ownership.places.get(b.root)?.name ?? 'a lens',
            },
        };
        ctx.effects.pending.push(end);
        const close = () => {
            ctx.effects.endPending(end);
            ctx.ownership.forget(scope);
            // End the borrow before checking the owner's restored state.
            const before = ctx.ownership.state(b.root);
            b.root.borrows.delete(borrow);
            if (!ctx.trapped) ctx.ownership.restored(b, n.loc);
            if (n.value.type === 'lens')
                ctx.record(n.value.lens, flow(type, ctx.ownership.get(b, n.loc)));
            ctx.ownership.transition('borrow-close', b, before);
            ctx.builder.scopes.push({
                node: ctx.builder.node(n),
                bindings: names(p).map((name) => sub.get(name)!.id!),
                exit: ctx.trapped ? [] : [ctx.ownership.state(b.root)],
            });
        };
        if (isLens) {
            const view = ctx.lens(n.body as Lens, sub);
            return {
                ...view,
                // The borrow closes, and its owner is restored, when the result ends.
                holds: [...holdsOf(view), b],
                lensMode: undefined,
                holder: undefined,
                put: (t) => {
                    view.put(t);
                    close();
                },
            };
        }
        const result = ctx.linear(n.body as Linear, sub, expected);
        close();
        return result;
    }
    const assigns = 'assigns' in n ? n.assigns : undefined;
    const type = ctx.linear(n.value, env, placeHint(ctx, assigns, env));
    if (n.mut)
        ctx.requireOwned(
            n.value,
            n.value.loc,
            // `normalizeAssignments` binds an assigned value ahead of its assignment.
            p.type === 'id' && p.text.startsWith('%')
                ? 'A plain (shared) value cannot be assigned into `mut` storage; `dup(x)` it first'
                : 'A plain (shared) value cannot initialize a `mut` binding; `dup(x)` it first',
            type,
        );
    const scope = ctx.ownership.inScope();
    ctx.pattern(p, type, sub);
    ctx.nominal.closeMatch([p], n.loc);
    if (p.type === 'id') {
        const { root } = sub.get(p.text)!;
        root.callsOnce = ctx.ownership.callsOnce.get(n.value);
        if (n.evaluated) root.mode = ctx.ownership.modeOf(n.value);
        // The copy of a plain binding that a closure captured, under its own name again.
        if (n.value.type === 'id' && n.value.text.startsWith('$plain'))
            ctx.ownership.plain.add(root);
    }
    // First-class functions are affine monotypes; only top-level definitions are reusable schemes.
    const close = () => {
        ctx.ownership.forget(scope);
        ctx.builder.scopes.push({
            node: ctx.builder.node(n),
            bindings: names(p).map((name) => sub.get(name)!.id!),
            exit: ctx.trapped
                ? []
                : names(p).map((name) => ctx.ownership.state(sub.get(name)!.root)),
        });
    };
    if (isLens) {
        const view = ctx.lens(n.body as Lens, sub);
        return {
            ...view,
            lensMode: started(n, view),
            holder: undefined,
            put: (t) => {
                view.put(t);
                close();
            },
        };
    }
    const result = ctx.linear(n.body as Linear, sub, expected);
    close();
    return result;
}
/**
 * Refuse a task that nothing uses, which leaving its scope would cancel without a word: one that
 * `p` leaves out, or that `body` never mentions. One used on only some paths is fine.
 */
function requireUse(ctx: InferVisitContext, body: Term, p: Pat, type: Ty): void {
    const { values, lenses } = captureUses(body, new Set());
    const check = (p: Pat, type: Ty): void => {
        if (p.type === 'tuple' && type.tag === 'tuple')
            p.items.forEach((item, i) => type.items[i] && check(item, type.items[i]));
        const name = p.type === 'id' ? p.text : undefined;
        if (name === undefined ? p.type !== 'drop' : values.has(name) || lenses.has(name)) return;
        if (!holdsTask(type)) return;
        const it = name ?? 'task';
        ctx.error(
            'unused-task',
            p.loc,
            `${
                name ? `\`${name}\` is a task that nothing uses` : 'Nothing uses this task'
            }, so it would be cancelled here. Wait for it with \`Task.await(~${it})\`, say that it is to stop with \`Task.cancel(~${it})\`, or let it go on with \`Task.detach(~${it})\``,
        );
    };
    ctx.deferred.push(() => check(p, ctx.solver.resolve(type)));
}
const holdsTask = (type: Ty): boolean => {
    switch (type.tag) {
        case 'con':
            return type.name === taskType || type.args.some(holdsTask);
        case 'tuple':
            return type.items.some(holdsTask);
        case 'record':
            return type.fields.some((f) => holdsTask(f.type));
        default:
            return false;
    }
};
/**
 * Who ends the lens a `let` gives. It may stand on what the `let` names, so it is not said to be
 * owned, except for a task's: what is `evaluated` for one has moved into it.
 */
const started = (n: { evaluated?: true }, view: View): View['lensMode'] =>
    n.evaluated && !view.holder ? view.lensMode : undefined;
function computedAlias(
    ctx: InferVisitContext,
    n: (Linear | Lens) & { type: 'let' },
    env: Env,
    sub: Env,
    p: Pat,
    isLens: boolean,
    expected?: Hint,
): Ty | View {
    if (n.value.type !== 'lens') throw new Error('Expected lens');
    const view = ctx.lens(n.value.lens, env);
    const read = view.read;
    const focus = ctx.ownership.freshBinding(read);
    // A match over a constructor lens names its scrutinee through a generated alias,
    // which is only matched and restored with the same constructor. A user-written
    // alias keeps the flag, so every whole-value use of it is checked.
    if (n.borrowedOwner) focus.spine = view.replaceable;
    else if (view.replaceable) focus.replaceable = view.replaceable;
    // What reads through the focus reads through the places it stands on.
    ctx.ownership.viewOf(focus.root, view.readOnly, view.targets);
    focus.root.owners = view.provenance ?? view.targets;
    focus.root.protectedOwners = view.targets;
    focus.root.holds = holdsOf(view);
    focus.root.empty = view.empty?.map((p) => [...p]) ?? [];
    const loan: Borrow = { path: [], id: ctx.builder.borrow() };
    /** What ending this lens performs, whoever ends it. */
    const effects = freshEffect();
    if (view.lensMode && ctx.solver.lensMode(view.lensMode) === 'own' && !n.borrowedOwner)
        focus.root.ownedLens = { permit: loan, effects };
    const protections = view.targets.flatMap((target) => {
        ctx.ownership.accessible(target, n.loc);
        // Nothing writes a shared value, so a lens of it locks nothing.
        if (target.root.shared) return [];
        const borrow: Borrow = {
            path: target.path,
            parent: target.permit,
            id: loan.id,
            at: n,
        };
        ctx.ownership.assertLocal(target.root);
        target.root.borrows.add(borrow);
        return [{ target, borrow }];
    });
    ctx.builder.borrows.push({
        id: loan.id,
        node: ctx.builder.node(n),
        place: focus.root.place!,
        path: [],
        owners: view.targets.map((b) => ({
            place: b.root.place!,
            path: [...b.path],
            ...ctx.ownership.records(b.root.type, b.path),
            permit: b.permit?.id,
        })),
    });
    focus.root.borrows.add(loan);
    if (!n.evaluated) {
        const body: Term = isLens ? { type: 'lens', lens: n.body as Lens } : (n.body as Linear);
        requireUse(ctx, body, p, read);
    }
    const scope = ctx.ownership.inScope();
    // The focus is the lens's, which its end deals with.
    const name = names(p)[0] ? placeName(names(p)[0]!) : 'a lens';
    ctx.ownership.places.set(focus.root, { name, kept: true });
    ctx.pattern(p, read, sub, { ...focus, permit: loan });
    ctx.nominal.closeMatch([p], n.loc);
    const end: Pending<Root> = {
        what: 'a lens',
        holds: { root: focus.root, path: [], name },
        effects,
    };
    ctx.effects.pending.push(end);
    const close = () => {
        focus.root.borrows.delete(loan);
        const final = ctx.ownership.ending(focus, n.loc);
        if (!focus.root.moved) end.final = final;
        protections.forEach(({ target, borrow }) => target.root.borrows.delete(borrow));
        // The producer's cleanup is checked here wherever the lens ends.
        ctx.effects.watch(end, () => ctx.effects.under(effects, () => view.put(final)));
        // One that moved is its new holder's to end.
        if (!focus.root.moved) ctx.effects.performsEnd(effects, n.loc);
        ctx.ownership.forget(scope);
        ctx.builder.scopes.push({
            node: ctx.builder.node(n),
            bindings: names(p).map((name) => sub.get(name)!.id!),
            exit: [
                ctx.ownership.state(focus.root),
                ...view.targets.map((b) => ctx.ownership.state(b.root)),
            ],
        });
    };
    if (isLens) {
        const result = ctx.lens(n.body as Lens, sub);
        return {
            ...result,
            // The named lens ends with the result, and runs its cleanup then.
            holds: [...holdsOf(result), ...holdsOf(view)],
            lensMode: started(n, result),
            holder: undefined,
            put: (type) => {
                result.put(type);
                close();
            },
        };
    }
    const result = ctx.linear(n.body as Linear, sub, expected);
    close();
    return result;
}
