import { names, type Focus, type Id, type Lens, type Linear, type Pat } from '../../ast.ts';
import type { Pending } from '../../../unwind.ts';
import type { Copies } from '../copies.ts';
import type { Step } from '../../elaborated.ts';
import { either, valueOf, type Hint } from '../../hints.ts';
import { typeOf } from '../../identity.ts';
import type { Spot } from '../../mismatch.ts';
import {
    FIXED,
    TypeDiagnostic,
    REPLACEABLE,
    con,
    endingAt,
    plain,
    record,
    tuple,
    type Ty,
} from '../../types.ts';
import {
    Env,
    type Binding,
    type Borrow,
    type OnceParameters,
    type Revision,
    type Root,
    type View,
    holdsOf,
} from '../context.ts';
import { wholeFlag } from '../context.ts';
import { readOnlyPart } from '../lens-mode.ts';
import { commonOnceParameters } from '../places.ts';
import type { InferVisitContext } from './context.ts';

/** The name of the lens that a case with focus arms borrows. */
function focusOwner(
    ctx: InferVisitContext,
    n: (Linear | Lens) & { type: 'case' },
    env: Env,
): Binding {
    const value = n.value as Id;
    return ctx.lookup(env, value.text, value.loc);
}
/** Check a focus arm's pattern against what it matches, binding nothing. */
function matchFocus(ctx: InferVisitContext, pat: Pat, scrutinee: Ty): void {
    ctx.matchingFocus = true;
    try {
        ctx.pattern(pat, scrutinee, Env.empty());
    } finally {
        ctx.matchingFocus = false;
    }
}
/**
 * What a focus arm borrows: the parts its pattern binds or passes over, in the shape of
 * the pattern. What a literal matches is not part of it.
 */
function viewType(ctx: InferVisitContext, p: Pat): Ty {
    switch (p.type) {
        case 'id':
        case 'drop':
            return valueOf(ctx.types.get(p)!)!;
        case 'constructor':
            return p.args.length === 1
                ? viewType(ctx, p.args[0]!)
                : tuple(...p.args.map((v) => viewType(ctx, v)));
        case 'tuple':
            return tuple(...p.items.map((v) => viewType(ctx, v)));
        case 'record':
            return tuple(...p.fields.map((f) => viewType(ctx, f.pat)));
        default:
            return tuple();
    }
}
/** Bind a focus pattern's names to their places in `view`. */
function bindView(
    ctx: InferVisitContext,
    p: Pat,
    view: Binding,
    env: Env,
    seen: Map<string, Spot>,
    /** The flag of what `p` matches, if that is the matched lens or a recursive part of it. */
    flag?: Ty,
): void {
    const each = (parts: Pat[], spine: boolean[] = []) =>
        parts.forEach((v, i) =>
            bindView(
                ctx,
                v,
                { ...view, path: [...view.path, i] },
                env,
                seen,
                spine[i] ? flag : undefined,
            ),
        );
    switch (p.type) {
        case 'id':
            ctx.pattern(
                p,
                ctx.ownership.at(view.root.type, view.path, p.loc),
                env,
                flag ? { ...view, replaceable: flag, replaceableAt: view.path.length } : view,
                seen,
            );
            return;
        case 'constructor': {
            const spine = ctx.nominal.recursiveFields(ctx.nominal.resolved.get(p));
            if (p.args.length === 1)
                bindView(ctx, p.args[0]!, view, env, seen, spine[0] ? flag : undefined);
            else each(p.args, spine);
            return;
        }
        case 'tuple':
            each(p.items);
            return;
        case 'record':
            each(p.fields.map((f) => f.pat));
            return;
    }
}
/**
 * The value an arm puts back: the shape `matched` matched, holding what `view` ends as.
 * The types are recorded on `written`, the arm's pattern binding nothing.
 */
function rebuilt(ctx: InferVisitContext, matched: Pat, written: Pat, view: Ty): Ty {
    try {
        const made = rebuiltInner(ctx, matched, written, view);
        ctx.record(written, plain(made));
        return made;
    } catch (e) {
        throw endingAt(e, matched);
    }
}
function rebuiltInner(ctx: InferVisitContext, matched: Pat, written: Pat, view: Ty): Ty {
    /** The parts of `view`, one for each of `parts`. */
    const each = (parts: Pat[], of: Pat[]): Ty[] => {
        const views = ctx.annotations.components(view, parts.length, matched.loc);
        return parts.map((p, i) => rebuilt(ctx, p, of[i]!, views[i]!));
    };
    switch (matched.type) {
        case 'bool':
            return con('Bool');
        case 'char':
            return con('Char');
        case 'string':
            return con('String');
        case 'number':
            return ctx.literals.numberLiteral(matched);
        case 'tuple':
            return tuple(...each(matched.items, (written as typeof matched).items));
        case 'record': {
            const fields = (written as typeof matched).fields;
            const types = each(
                matched.fields.map((f) => f.pat),
                fields.map((f) => f.pat),
            );
            const made = record(matched.fields.map((f, i) => ({ name: f.name, type: types[i]! })));
            // The record a nominal type wraps goes back wrapped.
            const key = ctx.nominal.resolved.get(matched);
            if (!key) return made;
            const result = ctx.solver.fresh();
            ctx.nominal.resolved.set(written, key);
            ctx.nominal.constructorType(typeOf(key), [made], result, matched.loc, written);
            return result;
        }
        case 'constructor': {
            const parts = (written as typeof matched).args;
            const args =
                matched.args.length === 1
                    ? [rebuilt(ctx, matched.args[0]!, parts[0]!, view)]
                    : matched.args.length
                      ? each(matched.args, parts)
                      : [];
            // It is built by the constructor that matched it.
            const key = ctx.nominal.resolved.get(matched);
            ctx.nominal.resolved.set(written, key);
            const was = ctx.types.get(matched)!;
            if (!key)
                return ctx.nominal.restoreCase(matched.name, args, valueOf(was)!, matched.loc);
            const result = ctx.solver.fresh();
            ctx.nominal.constructorType(matched.name, args, result, matched.loc, written);
            return result;
        }
        default:
            return view;
    }
}
/**
 * Lend a focus arm its view of the lens `owner`, binding the arm's names in `env`. The
 * match has emptied the owner, as far as the checker can tell, though nothing moves: the
 * returned action ends the focus, putting the rebuilt value there.
 */
function openFocus(
    ctx: InferVisitContext,
    arm: { pat: Pat; body: Linear | Lens; focus?: Focus },
    owner: Binding,
    env: Env,
): () => void {
    const { written } = arm.focus!;
    const at = arm.body as Spot;
    const view = ctx.ownership.freshBinding(viewType(ctx, arm.pat));
    ctx.ownership.viewOf(view.root, owner.root.readOnly, [owner]);
    view.root.owners = [owner];
    view.root.protectedOwners = [owner];
    const loan: Borrow = { path: [], id: ctx.builder.borrow() };
    ctx.ownership.accessible(owner, at.loc);
    const protection: Borrow = {
        path: owner.path,
        parent: owner.permit,
        id: loan.id,
        at,
    };
    if (!owner.root.shared) {
        ctx.ownership.assertLocal(owner.root);
        owner.root.borrows.add(protection);
    }
    ctx.builder.borrows.push({
        id: loan.id,
        node: ctx.builder.node(written),
        place: view.root.place!,
        path: [],
        owners: [
            {
                place: owner.root.place!,
                path: [...owner.path],
                permit: owner.permit?.id,
            },
        ],
    });
    view.root.borrows.add(loan);
    const scope = ctx.ownership.inScope();
    // The view is the lens's, which its end deals with.
    const bound = names(arm.pat)[0];
    const name = bound ? `\`${bound}\`` : 'a lens';
    ctx.ownership.places.set(view.root, { name, kept: true });
    const flag = owner.spine ?? wholeFlag(owner);
    bindView(ctx, arm.pat, { ...view, permit: loan }, env, new Map(), flag);
    const end: Pending<Root> = {
        what: 'a lens',
        holds: { root: view.root, path: [], name },
    };
    ctx.effects.pending.push(end);
    return () => {
        view.root.borrows.delete(loan);
        const final = ctx.ownership.ending(view, at.loc);
        if (!view.root.moved) end.final = final;
        owner.root.borrows.delete(protection);
        // What the end puts back is checked here wherever the lens ends.
        ctx.effects.watch(end, () =>
            ctx.ownership.put(owner, rebuilt(ctx, arm.pat, written, final), at.loc),
        );
        ctx.ownership.forget(scope);
    };
}
/** The lens an arm of a lens-valued match gives while its focus is open. */
function focusLens(
    ctx: InferVisitContext,
    arm: { pat: Pat; body: Lens; focus?: Focus },
    owner: Binding,
    env: Env,
): View {
    const close = openFocus(ctx, arm, owner, env);
    const result = ctx.lens(arm.body, env);
    return {
        ...result,
        // Closing the focus puts the matched value back in its owner.
        holds: [...holdsOf(result), owner],
        lensMode: undefined,
        holder: undefined,
        put: (type) => {
            result.put(type);
            close();
        },
    };
}
export function lensCase(ctx: InferVisitContext, n: Lens & { type: 'case' }, env: Env): View {
    const scrutinee = scrutinize(ctx, n, env);
    // Globals are not roots: no arm can change or lend one, so they are the same in every arm.
    const roots = [...new Set(env.locals().map(([, b]) => b.root))];
    type Snapshot = {
        type: Ty;
        empty: Step[][];
        borrows: Set<Borrow>;
        revisions: Map<string, Revision>;
        moved?: boolean;
        callsOnce?: OnceParameters;
        pending: Copies;
    }[];
    const snapshot = (): Snapshot =>
        roots.map((r) => ({
            type: r.type,
            empty: r.empty.map((p) => [...p]),
            borrows: new Set(r.borrows),
            revisions: new Map(r.revisions),
            moved: r.moved,
            callsOnce: r.callsOnce,
            pending: new Map(r.pending),
        }));
    const restore = (states: Snapshot) =>
        roots.forEach((r, i) =>
            Object.assign(r, {
                ...states[i],
                empty: [...states[i].empty],
                borrows: new Set(states[i].borrows),
                revisions: new Map(states[i].revisions),
                pending: new Map(states[i].pending),
            }),
        );
    const initial = snapshot();
    const join = (states: Snapshot[]): Snapshot =>
        roots.map((_, i) => {
            const empty = states.flatMap((s) => s[i].empty);
            const sides = states.map((s) => ({ type: s[i].type, pending: s[i].pending }));
            const pending = ctx.ownership.joinPending(sides, empty, n.loc);
            const erase = (type: Ty) => {
                const root: Root = {
                    type,
                    empty: [],
                    borrows: new Set(),
                    revisions: new Map(),
                };
                for (const path of empty.filter(
                    (p) => !empty.some((q) => q.length < p.length && ctx.ownership.overlaps(p, q)),
                ))
                    ctx.ownership.put({ root, path }, tuple(), n.loc, false, true);
                return root.type;
            };
            const type = erase(sides[0]!.type);
            for (const side of sides.slice(1)) {
                try {
                    ctx.solver.unify(type, erase(side.type), n.loc);
                } catch (e) {
                    ctx.explain.explainBranchStates(e);
                    if (e instanceof TypeDiagnostic)
                        ctx.error(
                            'branch-state',
                            n.loc,
                            `Branches leave incompatible binding types: ${e.message}`,
                        );
                    throw e;
                }
            }
            if (states.some((s) => !s[i].moved !== !states[0][i].moved))
                ctx.error(
                    'branch-state',
                    n.loc,
                    'Every branch of a lens must move the same owned lenses',
                );
            return {
                type,
                empty,
                pending,
                moved: states[0][i].moved,
                callsOnce: states.map((s) => s[i].callsOnce).reduce(commonOnceParameters),
                borrows: new Set(initial[i].borrows),
                revisions: ctx.ownership.joinRevisions(states.map((s) => s[i].revisions)),
            };
        });
    const read = ctx.solver.fresh();
    const record: (typeof ctx.builder.branches)[number] = {
        node: ctx.builder.node(n),
        input: ctx.ownership.states(env),
        arms: [],
        output: [],
    };
    const replaceable = ctx.solver.fresh();
    const arms = n.cases.map((arm, at) => {
        restore(initial);
        const sub = env.child();
        if (arm.focus) matchFocus(ctx, arm.pat, scrutinee);
        else ctx.armPattern(n.cases, at, scrutinee, sub);
        const start = ctx.builder.transitions.length;
        const view = arm.focus
            ? focusLens(ctx, arm, focusOwner(ctx, n, env), sub)
            : ctx.lens(arm.body, sub);
        ctx.expect(read, view.read, arm.body.loc, () => ({
            subject: 'this arm of the `match`',
            expected: 0,
        }));
        // Nothing replaces the focus of a read-only arm, so it need not agree with the others.
        if (!view.readOnly)
            ctx.solver.unifyReplaceable(replaceable, view.replaceable ?? REPLACEABLE, arm.body.loc);
        const state = snapshot();
        record.arms.push({
            node: ctx.builder.node(arm.body),
            output: ctx.ownership.states(env),
            transitions: [start, ctx.builder.transitions.length],
        });
        return { view, state, empty: view.empty?.map((p) => [...p]) ?? [] };
    });
    ctx.nominal.closeMatch(
        n.cases.map((arm) => arm.pat),
        n.loc,
    );
    // An arm's lens ends when the joined one does, so the loans it left open stay open
    // until then, locking their owners whichever arm is selected.
    const opened = arms.map((a) =>
        a.state.map((s, j) => [...s.borrows].filter((b) => !initial[j].borrows.has(b))),
    );
    const loans = roots.map((_, j) => new Set(opened.flatMap((o) => o[j])));
    const covers = (outer: Step[], path: Step[]) =>
        outer.length <= path.length && outer.every((v, k) => path[k] === v);
    // What each arm moved out of an outer place, and which places only look empty,
    // being the owner of a borrowed match.
    const consumed: Step[][][][] = [],
        held: Step[][][] = roots.map(() => []);
    arms.forEach((a, i) => {
        consumed.push(
            a.state.map((s, j) =>
                s.empty.filter((path) => {
                    if (initial[j].empty.some((p) => covers(p, path))) return false;
                    const focused = opened[i]![j]!.some((b) => b.focus && covers(b.path, path));
                    if (focused) held[j]!.push(path);
                    return !focused;
                }),
            ),
        );
    });
    const setup = join(arms.map((a) => a.state)).map((s, j) => ({
        ...s,
        borrows: new Set([...s.borrows, ...loans[j]!]),
    }));
    restore(setup);
    record.output = ctx.ownership.states(env);
    record.held = roots.flatMap((r, j) =>
        r.place ? held[j]!.map((path) => ({ place: r.place!, path })) : [],
    );
    ctx.builder.branches.push(record);
    const external = (b: Binding): Binding[] => {
        // Existing computed focuses are outer storage with their own permits.
        // Only branch-local backing needs tracing to its retained owners.
        if (!roots.includes(b.root))
            return (b.root.protectedOwners ?? b.root.owners)?.flatMap(external) ?? [];
        const j = roots.indexOf(b.root);
        let permit = b.permit;
        while (permit && !initial[j].borrows.has(permit)) permit = permit.parent;
        return [{ ...b, permit, through: loans[j] }];
    };
    // A place one arm consumes is dropped by the others, so their lenses cannot point
    // into it or borrow it. What only a cleanup names is not part of that: it may refill it.
    arms.forEach((arm, i) => {
        const uses = [
            ...(arm.view.provenance ?? arm.view.targets).flatMap(external),
            ...opened[i]!.flatMap((list, j) => list.map((b) => ({ root: roots[j]!, ...b }))),
        ];
        for (const use of uses) {
            const j = roots.indexOf(use.root);
            // What another arm read from there may have moved it, unless it was a copy.
            arms.forEach((other, k) => {
                if (k === i) return;
                for (const [key, { path, copy }] of other.state[j]!.pending) {
                    if (initial[j]!.pending.has(key) || arm.state[j]!.pending.has(key)) continue;
                    if (!ctx.ownership.overlaps(path, use.path)) continue;
                    ctx.ownership.requireCopy(copy, () =>
                        ctx.error(
                            'branch-state',
                            n.loc,
                            'One arm of this lens consumes a value, which the lens of another arm still uses',
                        ),
                    );
                }
            });
            const lost = consumed.some((c, k) =>
                c[j]!.some(
                    (path) =>
                        k !== i &&
                        ctx.ownership.overlaps(path, use.path) &&
                        !consumed[i]![j]!.some((p) => covers(p, path)),
                ),
            );
            if (lost) {
                const name = env.locals().find(([, b]) => b.root === use.root)?.[0];
                ctx.error(
                    'branch-state',
                    n.loc,
                    `One arm of this lens consumes ${
                        name ? `\`${name}\`` : 'a value'
                    }, which the lens of another arm still uses`,
                );
            }
        }
    });
    const targets = arms
        .flatMap((a) => a.view.targets.flatMap(external))
        .filter(
            (b, i, all) =>
                !all.some(
                    (other, j) =>
                        other.root === b.root &&
                        other.permit === b.permit &&
                        other.path.length <= b.path.length &&
                        other.path.every((v, k) => b.path[k] === v) &&
                        (other.path.length < b.path.length || j < i),
                ),
        );
    // Where an arm is read-only the whole is. It then has storage for the whole value, as a
    // tuple item needs, only if every arm does.
    const readOnly = readOnlyPart(arms.map((a) => a.view));
    const permissions = arms.map((a) => a.view.replaceable ?? REPLACEABLE);
    const fixed =
        !!readOnly &&
        permissions.some((p) => ctx.solver.replaceability({ replaceable: p }) === 'fixed');
    if (readOnly && !fixed)
        for (const p of permissions) ctx.solver.unifyReplaceable(replaceable, p, n.loc);
    return {
        read,
        replaceable: fixed ? FIXED : replaceable,
        readOnly,
        targets,
        // Every arm's, including the owner that a focus arm restores.
        holds: arms.flatMap((a) => holdsOf(a.view)),
        empty: arms.flatMap((a) => a.empty),
        provenance: arms.flatMap((a) => a.view.provenance ?? a.view.targets),
        put: (type) => {
            const current = snapshot();
            const outputs: Snapshot[] = [];
            // Nothing has touched what an arm's loan covers since setup, so each arm
            // finds it as that arm left it.
            const unlocked = current.map((s, j) => ({
                ...s,
                borrows: new Set([...s.borrows].filter((b) => !loans[j]!.has(b))),
            }));
            arms.forEach((arm, i) => {
                restore(
                    unlocked.map((s, j) => {
                        const locked = [...loans[j]!]
                            .map((b) => b.path)
                            .sort((a, b) => a.length - b.length)
                            .filter(
                                (path, k, all) => !all.slice(0, k).some((p) => covers(p, path)),
                            );
                        let { type, empty } = s;
                        const pending: Copies = new Map(s.pending);
                        for (const path of locked) {
                            const own = arm.state[j];
                            for (const [key, e] of pending)
                                if (ctx.ownership.overlaps(e.path, path)) pending.delete(key);
                            for (const [key, e] of own.pending)
                                if (ctx.ownership.overlaps(e.path, path)) pending.set(key, e);
                            type = ctx.ownership.replaceAt(
                                type,
                                path,
                                ctx.ownership.at(own.type, path, n.loc),
                                n.loc,
                            );
                            empty = [
                                ...empty.filter((p) => !ctx.ownership.overlaps(p, path)),
                                ...own.empty.filter((p) => ctx.ownership.overlaps(p, path)),
                            ];
                        }
                        return {
                            ...s,
                            type,
                            empty,
                            pending,
                            borrows: new Set([...s.borrows, ...opened[i]![j]!]),
                        };
                    }),
                );
                arm.view.put(type);
                outputs.push(snapshot());
                record.arms[i].restored = ctx.ownership.states(env);
            });
            restore(join(outputs).map((s, i) => ({ ...s, borrows: unlocked[i]!.borrows })));
            record.restored = ctx.ownership.states(env);
        },
    };
}
/** Check what a match looks at once, lending rather than moving the owner of a borrowed match. */
function scrutinize(ctx: InferVisitContext, n: (Linear | Lens) & { type: 'case' }, env: Env): Ty {
    const { value, matchType } = n;
    if (value.type === 'lens')
        return ctx.error(
            'unsupported-lens-case',
            n.loc,
            'Matching a lens requires scoped restoration checking',
        );
    const expected = matchType && ctx.nominal.matchType(matchType);
    const check = () => ctx.linear(value, env, expected);
    // `normalizeBorrowed` makes the value of a borrowed match a bare copy of its owner's name.
    const scrutinee =
        n.cases.some((arm) => arm.focus) && value.type === 'id'
            ? ctx.ownership.focused(check)
            : check();
    if (matchType && expected)
        ctx.within(value, () =>
            ctx.expect(expected, scrutinee, value.loc, () => ({
                subject: 'the scrutinee of this match',
                expected: 0,
                at: value,
                related: [{ at: matchType, label: 'the match type is named here' }],
            })),
        );
    if (!n.cases.length) ctx.error('empty-case', n.loc, 'Case requires at least one branch');
    ctx.nominal.hintPatterns(
        n.cases.map((arm) => arm.pat),
        matchType,
    );
    return scrutinee;
}
export function caseBody(
    ctx: InferVisitContext,
    n: Linear & { type: 'case' },
    env: Env,
    expected?: Hint,
): Ty {
    const scrutinee = scrutinize(ctx, n, env),
        result = ctx.solver.fresh();
    // Globals are not roots: no arm can change or lend one, so they are the same in every arm.
    const roots = [...new Set(env.locals().map(([, b]) => b.root))];
    const kind = ctx.explain.branchKind(n);
    // Said here, before the patterns that stand for `then` and `else` would say it.
    if (kind !== 'match')
        ctx.within(n.value, () =>
            ctx.expect(scrutinee, con('Bool'), (n.value as Spot).loc, () => ({
                subject:
                    kind === 'if' ? 'the condition of an `if`' : `the left side of \`${kind}\``,
                expected: 1,
                at: n.value as Spot,
            })),
        );
    ctx.joinArms(
        n,
        env,
        roots,
        n.cases.map((branch, at) => ({
            node: branch.body,
            run: () => {
                const sub = env.child();
                if (branch.focus) matchFocus(ctx, branch.pat, scrutinee);
                else ctx.armPattern(n.cases, at, scrutinee, sub);
                return () => {
                    const close =
                        branch.focus && openFocus(ctx, branch, focusOwner(ctx, n, env), sub);
                    const found = ctx.linear(
                        branch.body,
                        sub,
                        either(ctx.solver, expected, result),
                    );
                    close?.();
                    if (!ctx.trapped)
                        ctx.within(branch.body, () =>
                            ctx.expect(result, found, branch.body.loc, () =>
                                ctx.explain.armReason(n, at),
                            ),
                        );
                    ctx.bindingScope(branch, sub);
                };
            },
        })),
    );
    ctx.nominal.closeMatch(
        n.cases.map((arm) => arm.pat),
        n.loc,
    );
    ctx.ownership.callsOnce.set(
        n,
        n.cases.map((arm) => ctx.ownership.callsOnce.get(arm.body)).reduce(commonOnceParameters),
    );
    return result;
}
