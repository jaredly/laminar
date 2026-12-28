import type { Lens, Linear } from '../../ast.ts';
import type { Spot } from '../../mismatch.ts';
import { con, flow, plain, tuple, type Ty } from '../../types.ts';
import type { Pending } from '../../../unwind.ts';
import { structuralEqual } from '../../../structural-equal.ts';
import { freshEffect } from '../../../effects.ts';
import { resultOf, type Binding, type Borrow, type Env, type Root, type View } from '../context.ts';
import type { InferVisitContext } from './context.ts';

type For = Linear & { type: 'for' };

/** Set up a loop loan. Even a shared vector cannot be named again during the pass. */
function lend(
    ctx: InferVisitContext,
    at: Spot,
    type: Ty,
    owners: Binding[],
    name: string,
    readOnly: View['readOnly'],
) {
    const focus = ctx.ownership.freshBinding(type);
    ctx.ownership.viewOf(focus.root, readOnly, owners);
    focus.root.owners = owners;
    focus.root.protectedOwners = owners;
    ctx.ownership.places.set(focus.root, { name, kept: true });
    const permit: Borrow = { id: ctx.builder.borrow(), path: [] };
    focus.root.borrows.add(permit);
    const protections = owners.map((owner) => {
        ctx.ownership.accessible(owner, at.loc);
        ctx.ownership.assertLocal(owner.root);
        const borrow: Borrow = { ...permit, path: owner.path, parent: owner.permit, at };
        owner.root.borrows.add(borrow);
        return { owner, borrow };
    });
    ctx.builder.borrows.push({
        id: permit.id,
        node: ctx.builder.node(at),
        place: focus.root.place!,
        path: [],
        owners: owners.map((owner) => ({
            place: owner.root.place!,
            path: owner.path,
            permit: owner.permit?.id,
        })),
    });
    return {
        binding: { ...focus, permit },
        release: () => {
            protections.forEach(({ owner, borrow }) => owner.root.borrows.delete(borrow));
            focus.root.borrows.delete(permit);
        },
    };
}

function openElements(
    ctx: InferVisitContext,
    n: For,
    source: Lens,
    env: Env,
    sub: Env,
): () => void {
    const view = ctx.lens(source, env);
    const element = ctx.solver.fresh();
    const vector = con('Vector', element);
    ctx.expect(vector, view.read, source.loc, () => ({
        subject: 'the focus of the vector lens in this `for` header',
        expected: 0,
        at: source,
    }));
    if (view.empty?.length)
        ctx.error(
            'unrestored-lens',
            source.loc,
            'The vector lens in a `for` header must contain a value',
        );
    const pat = n.pat;
    if (pat.type !== 'lens' || pat.inner.type !== 'id')
        throw new Error('A checked element loop needs a lens name');
    const name = `\`${pat.inner.text}\``;
    const container = lend(
        ctx,
        source,
        vector,
        view.targets,
        'the vector of this loop',
        view.readOnly,
    );
    const item = lend(ctx, n, element, [container.binding], name, view.readOnly);
    const effects = freshEffect();
    const vectorEnd: Pending<Root> = { what: 'a lens', effects };
    const elementEnd: Pending<Root> = {
        what: 'a lens',
        holds: { root: item.binding.root, path: [], name },
        final: element,
    };
    ctx.effects.pending.push(vectorEnd, elementEnd);
    ctx.record(pat, plain(element));
    ctx.pattern(pat.inner, element, sub, item.binding);
    return () => {
        item.release();
        ctx.effects.endPending(elementEnd);
        container.release();
        ctx.effects.watch(vectorEnd, () => ctx.effects.under(effects, () => view.put(vector)));
        ctx.effects.performsEnd(effects, source.loc);
        ctx.record(source, flow(vector, vector, view.replaceable, view.lensMode));
    };
}

export function forBody(ctx: InferVisitContext, n: For, env: Env): Ty {
    const sub = env.child();
    const scope = ctx.ownership.inScope();
    const source = n.source;
    let release: (() => void) | undefined;
    if (source.type === 'range') {
        const int = con('Int');
        for (const [part, bound] of [
            ['start', source.start],
            ['end', source.end],
        ] as const)
            ctx.expect(int, ctx.linear(bound, env, int), bound.loc, () => ({
                subject: `the ${part} of this \`for\` range`,
                expected: 0,
                at: bound,
            }));
        ctx.pattern(n.pat, int, sub);
    } else release = openElements(ctx, n, source.lens, env, sub);

    // Include hidden owners of computed aliases, as well as the two loans of an element loop.
    const roots = [...ctx.ownership.inScope()];
    const before = roots.map((root) => ({
        path: ctx.ownership.pathState(root),
        borrows: new Set(root.borrows),
    }));
    const diverged = ctx.diverged,
        trapped = ctx.trapped;
    ctx.diverged = ctx.trapped = false;
    const result = ctx.linear(n.body, sub);
    const fallsThrough = !ctx.diverged;
    if (fallsThrough)
        ctx.dropped(
            result,
            resultOf(n.body).loc,
            'The result of a `for` body is discarded, so it cannot be linear',
        );

    const joined = roots.map((root, i) => {
        const entry = before[i]!;
        if (!fallsThrough) return entry.path;
        const after = ctx.ownership.pathState(root);
        const name = ctx.ownership.places.get(root)!.name;
        const hole = after.empty.find((p) => !entry.path.empty.some((q) => structuralEqual(p, q)));
        const filled = entry.path.empty.some(
            (p) => !after.empty.some((q) => structuralEqual(p, q)),
        );
        const write = [...after.revisions].find(
            ([key, revision]) => revision.count !== entry.path.revisions.get(key)?.count,
        )?.[1].at;
        if (hole || filled || !!after.moved !== !!entry.path.moved)
            ctx.error(
                'loop-state',
                n.loc,
                `A \`for\` body must leave ${name} as full or empty as it was at the start of the pass`,
                hole
                    ? ctx.ownership.movedAt(root, hole)
                    : filled
                      ? ctx.labelled(write, 'it is filled here')
                      : ctx.labelled(root.movedAt, 'it moves here'),
            );
        const loan = [...root.borrows].find((borrow) => !entry.borrows.has(borrow));
        if (loan || [...entry.borrows].some((borrow) => !root.borrows.has(borrow)))
            ctx.error(
                'loop-state',
                n.loc,
                `A \`for\` body must leave the same borrows on ${name} as at the start of the pass`,
                ctx.labelled(loan?.at, 'it is borrowed here'),
            );
        const [state] = ctx.ownership.joinStates([[entry.path], [after]], n.loc, () => {
            const print = ctx.solver.printer();
            ctx.error(
                'loop-state',
                n.loc,
                `A \`for\` body must leave ${name} with the same type as at the start of the pass. It starts as \`${print(entry.path.type)}\` and ends as \`${print(after.type)}\``,
                ctx.labelled(write, 'it is written here'),
            );
        });
        return { ...state!, empty: entry.path.empty };
    });
    // A throwing pass has no back edge, and even an always-throwing body can run zero times.
    ctx.ownership.restorePaths(roots, joined);
    roots.forEach((root, i) => {
        root.borrows = before[i]!.borrows;
    });
    ctx.diverged = diverged;
    ctx.trapped = trapped;
    release?.();
    ctx.ownership.forget(scope);
    return tuple();
}
