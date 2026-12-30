import { alternatives, type Linear } from '../../ast.ts';
import { overlapping, type Handler } from '../../../unwind.ts';
import type { Sink } from '../../../throws.ts';
import { either, type Hint } from '../../hints.ts';
import { CANCELLED, printType, union, type Ty } from '../../types.ts';
import type { Env, PathState, Root } from '../context.ts';
import type { InferVisitContext } from './context.ts';

export function throwValue(ctx: InferVisitContext, n: Linear & { type: 'throw' }, env: Env): Ty {
    // What is thrown is structural, so a bare tag here is too.
    const value = ctx.linear(n.value, env, union(ctx.solver.fresh()));
    let t = ctx.solver.shape(value);
    if (t.tag === 'meta') {
        ctx.expect(t, union(ctx.effects.throws.freshRow(n.loc)), n.loc, () => ({
            subject: 'what `throw` throws',
            expected: 1,
        }));
        t = ctx.solver.prune(value);
    }
    if (t.tag !== 'union') {
        const shown = printType(ctx.solver.resolve(t));
        return ctx.error(
            'throw-not-union',
            n.loc,
            t.tag === 'con' && ctx.nominal.typeDefinitions.get(t.name)?.kind === 'nominal'
                ? `${shown} is a type of its own, so it cannot be thrown; wrap it in a case of its own, as in \`throw Failed(e)\``
                : `Only a structural union can be thrown, and this is ${shown}`,
        );
    }
    // No value is ever the reserved case, though a callback may throw it beside these ones.
    const open = ctx.effects.throws.tail(t.row);
    if (open && ctx.solver.mayWait(open)) ctx.solver.requireLacks(open, CANCELLED, n.loc, 'union');
    ctx.effects.throws.include(ctx.sink, t.row, n.loc, { kind: 'throw' });
    ctx.effects.throwPoint(t.row, n.loc, '`throw`');
    ctx.diverged = true;
    // Nothing comes back, so this stands for any type.
    return ctx.solver.fresh();
}
/** `try body catch {...}`: the arms match a union of everything the body can throw. */
export function tryBody(
    ctx: InferVisitContext,
    n: Linear & { type: 'try' },
    env: Env,
    expected?: Hint,
): Ty {
    const { cases } = n;
    const patterns = cases.flatMap((arm) => alternatives(arm.pat));
    const surrounding = ctx.sink,
        thrown: Sink = { ...ctx.effects.throws.sink(), caught: true, aside: {} },
        result = ctx.solver.fresh(),
        caught = union(thrown.row);
    if (!cases.length) ctx.error('empty-case', n.loc, '`catch` requires at least one arm');
    // Globals are not roots: no throw can change or lend one, so they are the same on every path.
    const roots = [...new Set(env.locals().map(([, b]) => b.root))];
    /** The state each arm starts in: what the throws in the body leave. */
    let found = roots.map((r) => ctx.ownership.pathState(r));
    /** A body that traps may have lost the throws the arms are for. */
    let unfinished = false;
    ctx.joinArms(n, env, roots, [
        {
            node: n.body,
            run: () => {
                ctx.sink = thrown;
                const handler = ctx.effects.newHandler(ctx.ownership.inScope());
                const uses = ctx.recursiveUses.length;
                try {
                    const found = ctx.linear(n.body, env, expected);
                    if (!ctx.trapped) ctx.solver.unify(result, found, n.body.loc);
                    const callee = ctx.recursiveUses[uses];
                    if (callee)
                        for (const pat of patterns)
                            if (pat.type === 'constructor' && !ctx.group.caught.has(pat.name))
                                ctx.group.caught.set(pat.name, {
                                    caller: ctx.selfName!,
                                    callee: callee.selfName!,
                                });
                } finally {
                    ctx.sink = surrounding;
                    ctx.effects.handlers.pop();
                }
                // Arms may then name cases that nothing left in the body throws.
                if (ctx.trapped) ctx.effects.includeNamed(thrown, patterns);
                unfinished = ctx.trapped;
                ctx.effects.settleTry(thrown, patterns, n.task);
                found = caughtState(ctx, handler, roots, found, n.loc);
            },
        },
        ...cases.map((arm, at) => ({
            node: arm.body,
            start: () => found,
            run: () => {
                if (!unfinished)
                    for (const pat of alternatives(arm.pat))
                        ctx.effects.requireCatchable(pat, thrown);
                const sub = env.child();
                ctx.armPattern(cases, at, caught, sub);
                const wanted = either(ctx.solver, expected, result);
                const value = ctx.linear(arm.body, sub, wanted);
                if (!ctx.trapped)
                    ctx.within(arm.body, () =>
                        ctx.expect(result, value, arm.body.loc, () => ({
                            subject: 'this arm of the `catch`',
                            expected: 0,
                            related: ctx.explain.typedBy(
                                n.body,
                                (type) => `the \`try\` gives \`${type}\``,
                            ),
                        })),
                    );
                ctx.bindingScope(arm, sub);
            },
        })),
    ]);
    // A catch is never closed: what its arms do not match is thrown on.
    ctx.nominal.closeMatch(patterns, n.loc, true);
    ctx.nominal.requireUseful(cases, caught);
    // What is thrown on leaves from the state the arms start in.
    const after = roots.map((r) => ctx.ownership.pathState(r));
    const joined = ctx.builder.branches.at(-1)!;
    ctx.ownership.restorePaths(roots, found);
    joined.caught = ctx.ownership.states(env);
    // Another body of the group may yet say that something here waits.
    if (ctx.group.mutual && ctx.effects.throws.tail(thrown.row))
        thrown.aside!.cancelled ??= ctx.solver.fresh();
    if (thrown.aside!.cancelled)
        ctx.builder.cancellations.push({
            node: ctx.builder.node(n),
            presence: thrown.aside!.cancelled,
        });
    ctx.effects.rethrow(n, patterns, thrown, surrounding);
    ctx.ownership.restorePaths(roots, after);
    return result;
}
/**
 * What a `catch` finds: the places that outlive its `try`, as the throws that reach it
 * leave them. A place one throw emptied is empty, so what another left there is lost.
 */
function caughtState(
    ctx: InferVisitContext,
    handler: Handler<Root>,
    roots: Root[],
    entry: PathState[],
    loc: number,
): PathState[] {
    const reaching = handler.points
        .filter((point) => !ctx.effects.neverThrows(point.row))
        .map((point) => {
            const { states } = ctx.effects.unwound(point, handler);
            return {
                point,
                states: roots.map((root, i): PathState => {
                    const state = states.get(root);
                    if (!state) return entry[i]!;
                    return {
                        type: state.type,
                        empty: state.empty,
                        moved: state.moved,
                        pending: state.pending,
                        revisions: new Map(root.revisions),
                    };
                }),
            };
        });
    // An arm that nothing reaches agrees with whatever the body leaves.
    if (!reaching.length) return roots.map((r) => ctx.ownership.pathState(r));
    const joined = ctx.ownership.joinStates(
        reaching.map((r) => r.states),
        loc,
    );
    // An owned lens that one throw leaves behind and another has moved ends on the way.
    for (const { point, states } of reaching)
        joined.forEach((after, i) => {
            const lens = roots[i]!.ownedLens;
            if (lens && after.moved && !states[i]!.moved)
                ctx.effects.performsEnd(lens.effects, loc);
            if (after.moved && !states[i]!.moved)
                for (const { copy } of states[i]!.pending?.values() ?? [])
                    ctx.ownership.requireCopy(copy, () =>
                        ctx.error(
                            'unrestored-lens',
                            point.loc,
                            'An owned lens that one branch moves must hold a value in the others',
                        ),
                    );
            if (after.moved && !states[i]!.moved && states[i]!.empty.length)
                ctx.effects.hazards.push({
                    kind: 'hole',
                    row: point.row,
                    loc: point.loc,
                    what: point.what,
                    name: ctx.ownership.places.get(roots[i]!)?.name ?? 'an owned lens',
                });
        });
    for (const { point, states } of reaching)
        joined.forEach((after, i) => {
            const place = ctx.ownership.places.get(roots[i]!);
            if (!place || place.kept) return;
            for (const path of after.empty) {
                if (states[i]!.empty.some((p) => overlapping(p, path))) continue;
                const part = ctx.ownership.partAt(states[i]!.type, path);
                if (part)
                    ctx.effects.hazards.push({
                        kind: 'lost',
                        row: point.row,
                        loc: point.loc,
                        what: point.what,
                        name: place.name,
                        type: part,
                    });
            }
        });
    return joined;
}
