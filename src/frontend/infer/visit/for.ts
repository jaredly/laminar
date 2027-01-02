import { names, type ArmPat, type Lens, type Linear, type Pat, type Term } from '../../ast.ts';
import { freshEffect } from '../../../effects.ts';
import { structuralEqual } from '../../../structural-equal.ts';
import { undecided, type Handler, type Pending } from '../../../unwind.ts';
import type { Sink } from '../../../throws.ts';
import type { LoopPlace } from '../../elaborated.ts';
import type { Spot } from '../../mismatch.ts';
import {
    OWNED,
    REPLACEABLE,
    TypeDiagnostic,
    flow,
    fn,
    plain,
    printType,
    tuple,
    type Ty,
} from '../../types.ts';
import { walkMode, walkerName, type WalkMode } from '../../where-clauses.ts';
import {
    resultOf,
    wholeFlag,
    type Binding,
    type Borrow,
    type Env,
    type PathState,
    type Root,
    type View,
} from '../context.ts';
import { lensName, sharedName, unwritable } from '../lens-mode.ts';
import { walkerType, type Arrow, type Walk } from '../walkers.ts';
import type { InferVisitContext } from './context.ts';

type For = Linear & { type: 'for' };

/** The places outside a loop, as each pass has to find and leave them. */
type Outside = { roots: Root[]; entry: { path: PathState; borrows: ReadonlySet<Borrow> }[] };

/**
 * A loop is checked as a call of the walker of its source, given a function whose body is the
 * loop's (docs/done/for-loops-plan.md, What a loop means). The body is no closure, though: it
 * uses what is around it, and leaves it as it was.
 */
export function forBody(ctx: InferVisitContext, n: For, env: Env): Ty {
    const mode = walkMode(n);
    const sub = env.child();
    const scope = ctx.ownership.inScope();
    const at: Spot = n.source.type === 'lens' ? n.source.lens : (n.source as Spot);
    const source = n.source.type === 'lens' ? borrowSource(ctx, n.source, mode, env) : undefined;
    const receiver = source ? source.type : ownSource(ctx, n.source as Linear, mode, env);
    const whole = source?.replaceable ?? REPLACEABLE;
    const walk = ctx.requireWalker(mode, !!n.key, receiver, whole, at);
    // The key and the element bind their names together, so one may not be in both.
    const seen = new Map<string, Spot>();
    const key = bindKey(ctx, n, walk, sub, seen);
    const element = source
        ? lendElement(ctx, n, walk, source.whole, sub, key, seen)
        : ownElement(ctx, n, walk, sub, key, seen);

    const roots = [...scope];
    const outside: Outside = {
        roots,
        entry: roots.map((root) => ({
            path: ctx.ownership.pathState(root),
            borrows: new Set(root.borrows),
        })),
    };
    const body = checkPass(ctx, n, sub, scope, () => element.end());
    leaveOutside(ctx, n, outside, body.fallsThrough);
    ctx.ownership.forget(scope);

    const carried = carriedPlaces(ctx, n, outside, body.used, walk.found === 'built-in');
    if (walk.found !== 'built-in') {
        restoreCarried(ctx, outside, carried, body.unwound());
        for (const { type } of carried.places.captured)
            ctx.solver.require('Copyable', type, n.loc, [
                'linear-plain',
                'The walker of this loop is given its body as a function, which needs its own copy of each shared value that it uses, and one of them is linear',
            ]);
    }
    giveBody(ctx, walk, body, carried);
    ctx.builder.loops.push({
        node: ctx.builder.node(n),
        mode,
        element: walk.element,
        ...carried.places,
        // Which of the two it is may not be known before the group is checked.
        get builtIn() {
            return walk.found === 'built-in' ? walk.evidence.definition : undefined;
        },
        get evidence() {
            return walk.found === 'built-in' ? undefined : walk.evidence;
        },
    });
    source?.release();
    callWalker(ctx, n, walk, body.thrown, body.performs);
    return tuple();
}

/** The source of a `for x` or `for mut x`, which goes to the walker as an argument does. */
function ownSource(ctx: InferVisitContext, source: Linear, mode: WalkMode, env: Env): Ty {
    const type = ctx.linear(source, env);
    if (mode === 'owned')
        ctx.requireOwned(
            source,
            source.loc,
            'A plain (shared) value cannot be the source of a `for mut x` loop, which takes it apart; `dup(x)` it first',
            // Only a scalar may be shared here, and none can be gone over.
            tuple(),
        );
    else
        ctx.solver.require('Copyable', type, source.loc, [
            'linear-plain',
            'A `for x` loop shares what it goes over, so its source cannot be linear; write `for mut x`',
        ]);
    return type;
}

/** A focus on `type`, which `owners` are lent to until it is released. */
function lend(
    ctx: InferVisitContext,
    at: Spot,
    type: Ty,
    owners: readonly Binding[],
    name: string,
    /** The node that finds this loan again. */
    node: object = at,
): { focus: Binding; release: () => void } {
    const focus = ctx.ownership.freshBinding(type);
    focus.root.owners = [...owners];
    focus.root.protectedOwners = [...owners];
    ctx.ownership.places.set(focus.root, { name, kept: true });
    const permit: Borrow = { id: ctx.builder.borrow(), path: [] };
    focus.root.borrows.add(permit);
    const protections = owners.flatMap((owner) => {
        ctx.ownership.accessible(owner, at.loc);
        // Nothing writes a shared value, so a lens of it locks nothing.
        if (owner.root.shared) return [];
        ctx.ownership.assertLocal(owner.root);
        const borrow: Borrow = { id: permit.id, path: owner.path, parent: owner.permit, at };
        owner.root.borrows.add(borrow);
        return [{ owner, borrow }];
    });
    ctx.builder.borrows.push({
        id: permit.id,
        node: ctx.builder.node(node),
        place: focus.root.place!,
        path: [],
        owners: owners.map((owner) => ({
            place: owner.root.place!,
            path: [...owner.path],
            ...ctx.ownership.records(owner.root.type, owner.path),
            permit: owner.permit?.id,
        })),
    });
    return {
        focus: { ...focus, permit },
        release: () => {
            protections.forEach(({ owner, borrow }) => owner.root.borrows.delete(borrow));
            focus.root.borrows.delete(permit);
        },
    };
}

/** The source of a `for ~x` or `for mut ~x`, which the loop borrows until it is done. */
function borrowSource(
    ctx: InferVisitContext,
    term: Term & { type: 'lens' },
    mode: WalkMode,
    env: Env,
): { type: Ty; replaceable: Ty; whole: Binding; release: () => void } {
    const source = term.lens;
    const view = ctx.lens(source, env);
    const missing = () =>
        ctx.error(
            'unrestored-lens',
            source.loc,
            'The source of a loop must hold a value, but part of it is moved out',
        );
    if (view.empty?.length) missing();
    for (const target of view.targets) ctx.ownership.requireFilled(target, source.loc, missing);
    if (mode === 'write') writableSource(ctx, source, view);
    const type = view.read;
    const { focus: whole, release } = lend(
        ctx,
        source as Spot,
        type,
        view.targets,
        'the source of this loop',
        // The lens may be a `let`, which has a loan of its own.
        term,
    );
    const effects = freshEffect();
    const end: Pending<Root> = { what: 'a lens', effects };
    ctx.effects.pending.push(end);
    return {
        type,
        replaceable: view.replaceable ?? REPLACEABLE,
        whole,
        release: () => {
            release();
            ctx.effects.watch(end, () => ctx.effects.under(effects, () => view.put(type)));
            ctx.effects.performsEnd(effects, source.loc);
            ctx.record(source, flow(type, type, view.replaceable, view.lensMode));
        },
    };
}

/** A `for mut ~x` loop needs a source that can be written through. */
function writableSource(ctx: InferVisitContext, source: Lens, view: View): void {
    if (!view.readOnly) return;
    const shared = unwritable(view.readOnly, source.loc);
    if (shared) throw shared;
    const from = view.readOnly.derived ? 'the lens it comes from' : `\`${view.readOnly.name}\``;
    ctx.error(
        'lens-access-mismatch',
        source.loc,
        `\`${lensName(source)}\` is read-only (\`~\`), but a \`for mut ~x\` loop may write through its source. Declare ${from} \`mut ~\`, or write \`for ~x\``,
    );
}

/** What the header of a loop binds, and what ends it at the end of a pass. */
type Element = { end: () => void };

/** How a message names the lens a header binds: by its name, or by the names in its pattern. */
function elementName(n: For, inner: Pat): string {
    const [arm] = n.body.type === 'case' ? n.body.cases : [];
    // `normalizeBorrowed` matches a pattern with constructors in the body.
    const written =
        arm?.focus && inner.type === 'id' && inner.text.startsWith('$') ? arm.pat : inner;
    const bound = names(written).map(sharedName);
    return bound.length > 1 ? `(${bound.join(', ')})` : (bound[0] ?? 'the element');
}

/** Bind the key, if the header has one: a shared value, however the element is passed. */
function bindKey(
    ctx: InferVisitContext,
    n: For,
    walk: Walk,
    sub: Env,
    seen: Map<string, Spot>,
): Binding[] {
    if (!n.key) return [];
    ctx.sharedPattern = true;
    try {
        ctx.pattern(n.key, walk.key!, sub, undefined, seen);
    } finally {
        ctx.sharedPattern = false;
    }
    ctx.nominal.closeMatch([n.key], n.loc);
    return names(n.key).map((name) => sub.get(name)!);
}

/** Refuse a name of `pat` that the key has, where `pat` is matched apart from the header. */
function distinctFromKey(ctx: InferVisitContext, pat: ArmPat, seen: Map<string, Spot>): void {
    if (pat.type === 'id') {
        if (seen.has(pat.text))
            ctx.error(
                'duplicate-pattern',
                pat.loc,
                `Duplicate pattern name ${pat.text}`,
                ctx.labelled(seen.get(pat.text), 'it is first here'),
            );
    } else
        for (const value of Object.values(pat))
            for (const child of Array.isArray(value) ? value : [value])
                if (child && typeof child === 'object' && 'type' in child)
                    distinctFromKey(ctx, child as ArmPat, seen);
}

/** Bind the lens on an element, which is part of the borrowed source. */
function lendElement(
    ctx: InferVisitContext,
    n: For,
    walk: Walk,
    source: Binding,
    sub: Env,
    key: readonly Binding[],
    seen: Map<string, Spot>,
): Element {
    if (n.pat.type !== 'lens') throw new Error('A loop over a lens binds one');
    const { inner } = n.pat;
    const name = elementName(n, inner);
    const { focus, release } = lend(ctx, n as Spot, walk.element, [source], `\`${name}\``);
    focus.replaceable = walk.replaceable;
    // As a lens parameter is: the source may be shared or not, which the body does not ask.
    if (walk.mode === 'read') focus.root.readOnly = { name, source: 'either' };
    const end: Pending<Root> = {
        what: 'a lens',
        holds: { root: focus.root, path: [], name: `\`${name}\`` },
        final: walk.element,
    };
    ctx.effects.pending.push(end);
    ctx.record(n.pat, plain(walk.element));
    const [arm] = n.body.type === 'case' ? n.body.cases : [];
    // A pattern with constructors is matched in the body, where it would hide the key.
    if (n.key && arm?.focus && inner.type === 'id' && inner.text.startsWith('$'))
        distinctFromKey(ctx, arm.pat, seen);
    ctx.pattern(inner, walk.element, sub, focus, seen);
    ctx.nominal.closeMatch([n.pat], n.loc);
    return {
        end: () => {
            ctx.effects.endPending(end);
            if (!ctx.trapped && !ctx.diverged) {
                const left = ctx.ownership.ending(focus, n.loc);
                ctx.expect(walk.element, left, n.loc, () => ({
                    subject: `\`${name}\`, as the body of this loop leaves it,`,
                    expected: 0,
                }));
            }
            ctx.builder.scopes.push({
                node: ctx.builder.node(n),
                bindings: [
                    ...key.map((b) => b.id!),
                    ...names(inner).map((bound) => sub.get(bound)!.id!),
                ],
                exit: ctx.trapped ? [] : [focus, ...key].map((b) => ctx.ownership.state(b.root)),
            });
            release();
        },
    };
}

/** Bind an element that the loop shares or gives away. */
function ownElement(
    ctx: InferVisitContext,
    n: For,
    walk: Walk,
    sub: Env,
    key: readonly Binding[],
    seen: Map<string, Spot>,
): Element {
    ctx.sharedPattern = walk.mode === 'shared';
    try {
        ctx.pattern(n.pat, walk.element, sub, undefined, seen);
    } finally {
        ctx.sharedPattern = false;
    }
    ctx.nominal.closeMatch([n.pat], n.loc);
    const bound = [...key, ...names(n.pat).map((name) => sub.get(name)!)];
    return {
        end: () =>
            void ctx.builder.scopes.push({
                node: ctx.builder.node(n),
                bindings: bound.map((b) => b.id!),
                exit: ctx.trapped ? [] : bound.map((b) => ctx.ownership.state(b.root)),
            }),
    };
}

/** What checking one pass of a loop finds. */
type Pass = {
    /** Whether a pass can reach its end, as against always throwing. */
    fallsThrough: boolean;
    /** The places outside the loop that the body reads, writes or lends, by what names them. */
    used: Binding[];
    needs: Ty;
    thrown: Sink;
    performs: number;
    /** The outside as each throw in the body would leave it. */
    unwound: () => { row: Ty; loc: number; what: string; states: Map<Root, PathState> }[];
};

/** Check the body once, collecting what it needs, throws and performs apart from the rest. */
function checkPass(
    ctx: InferVisitContext,
    n: For,
    sub: Env,
    scope: ReadonlySet<Root>,
    endElement: () => void,
): Pass {
    const surrounding = {
        diverged: ctx.diverged,
        trapped: ctx.trapped,
        ambient: ctx.ambient,
        sink: ctx.sink,
        watcher: ctx.ownership.watcher,
    };
    ctx.diverged = ctx.trapped = false;
    const needs = (ctx.ambient = ctx.solver.fresh());
    const thrown = (ctx.sink = ctx.effects.throws.sink());
    const performs = freshEffect();
    ctx.effects.trace.closure(performs);
    const used: Binding[] = [];
    ctx.ownership.watcher = (b) => {
        if (!b.scheme && scope.has(b.root)) used.push(b);
        surrounding.watcher?.(b);
    };
    const handler = ctx.effects.handlers.at(-1)!,
        firstPoint = handler.points.length,
        pending = ctx.effects.pending.length,
        temporaries = ctx.ownership.temporaries.length;
    ctx.effects.under(performs, () => {
        const result = ctx.linear(n.body, sub);
        if (!ctx.diverged)
            ctx.dropped(
                result,
                resultOf(n.body).loc,
                'The value of the body of a loop is dropped, so it cannot be linear',
            );
        endElement();
    });
    ctx.ownership.watcher = surrounding.watcher;
    const fallsThrough = !ctx.diverged;
    ctx.effects.throws.settle(thrown, ctx.externalVariables(), ctx.later());
    ctx.sink = surrounding.sink;
    ctx.ambient = surrounding.ambient;
    // A body that always throws may still never run.
    ctx.diverged = surrounding.diverged;
    ctx.trapped = surrounding.trapped;
    return {
        fallsThrough,
        used,
        needs,
        thrown,
        performs,
        unwound: () => {
            const inner: Handler<Root> = {
                outer: new Set(scope),
                pending,
                temporaries,
                points: [],
            };
            return handler.points.slice(firstPoint).map((point) => ({
                row: point.row,
                loc: point.loc,
                what: point.what,
                states: ctx.effects.unwound(point, inner).states as Map<Root, PathState>,
            }));
        },
    };
}

/** Hold a pass to leaving every outer place, and the loans on it, as it found them. */
function leaveOutside(
    ctx: InferVisitContext,
    n: For,
    { roots, entry }: Outside,
    fallsThrough: boolean,
): void {
    const joined = roots.map((root, i): PathState => {
        const { path: before, borrows } = entry[i]!;
        if (!fallsThrough) return before;
        const after = ctx.ownership.pathState(root);
        const name = ctx.ownership.places.get(root)?.name ?? 'a place outside it';
        // A read whose type was not known at the start of the loop may be known by now.
        ctx.ownership.settleMoves(before);
        const within = (path: PathState['empty'][number], of: PathState) =>
            of.empty.some((p) => structuralEqual(p, path));
        const written = [...after.revisions].find(
            ([key, { count }]) => count !== before.revisions.get(key)?.count,
        )?.[1].at;
        const refuse = (why: string, at: ReturnType<typeof ctx.labelled>) =>
            ctx.error(
                'loop-state',
                n.loc,
                `The body of a loop must leave ${name} as it found it, since it runs again: ${why}`,
                at,
            );
        const emptied = (path?: PathState['empty'][number]) =>
            refuse(
                ctx.solver.prune(before.type).tag === 'fn'
                    ? 'a function bound to a name is used up by a call. Define it in the body, or outside the function'
                    : `it is empty at the end. Put a value back before the body ends, or use a copy, as in \`dup(~${/^`\w+`$/.test(name) ? name.slice(1, -1) : 'x'})\``,
                path
                    ? ctx.ownership.movedAt(root, path)
                    : ctx.labelled(root.movedAt, 'it moves here'),
            );
        const filled = () =>
            refuse(
                'it starts empty, and is full at the end. Move the value out again before the body ends',
                ctx.labelled(written, 'it is filled here'),
            );
        /** What is empty afterwards, besides what was empty before, if the loop is accepted. */
        const late: PathState['empty'] = [];
        for (const path of after.empty) {
            if (within(path, before)) continue;
            const read = ctx.ownership.undecidedAt(before, path);
            if (!read) emptied(path);
            // It was empty from the start only if that read moved it.
            read!.onCopy.push(() => emptied(path));
            late.push(path);
        }
        if (!!after.moved !== !!before.moved) emptied();
        for (const path of before.empty) {
            if (within(path, after)) continue;
            const read = ctx.ownership.undecidedAt(after, path);
            if (!read) filled();
            read!.onCopy.push(filled);
        }
        // Whether these leave the place full waits for their type. The next pass finds what this
        // one leaves, so a read on one side alone has to have been a copy.
        for (const { path } of [...(after.pending?.values() ?? [])])
            if (!ctx.ownership.undecidedAt(before, path) && !within(path, before))
                ctx.ownership.requireCopyIn(after, path, n.loc, () => emptied(path));
        for (const { path } of [...(before.pending?.values() ?? [])])
            if (!ctx.ownership.undecidedAt(after, path) && !within(path, after))
                ctx.ownership.requireCopyIn(before, path, n.loc, filled);
        const loan = [...root.borrows].find((borrow) => !borrows.has(borrow));
        if (loan || [...borrows].some((borrow) => !root.borrows.has(borrow)))
            ctx.error(
                'loop-state',
                n.loc,
                `The body of a loop must leave ${name} borrowed as it found it`,
                ctx.labelled(loan?.at, 'it is borrowed here'),
            );
        const [state] = ctx.ownership.joinStates([[before], [after]], n.loc, () => {
            const print = ctx.solver.printer();
            return ctx.error(
                'loop-state',
                n.loc,
                `The body of a loop must leave ${name} at the type it found it, since it runs again: it starts as \`${print(before.type)}\` and ends as \`${print(after.type)}\``,
                ctx.labelled(written, 'it is written here'),
            );
        });
        return { ...state!, empty: [...before.empty, ...late] };
    });
    ctx.ownership.restorePaths(roots, joined);
    roots.forEach((root, i) => {
        root.borrows = new Set(entry[i]!.borrows);
    });
}

type Carried = {
    /** What names each place in `env`, and the state it was found in. */
    writable: { root: Root; path: Binding['path']; type: Ty; name: string; flag?: Ty }[];
    places: Record<'env' | 'view' | 'captured' | 'local', LoopPlace<Ty>[]>;
};

/** Which places of `used` a walker has to carry to each run of the body, and at which types. */
function carriedPlaces(
    ctx: InferVisitContext,
    n: For,
    { roots, entry }: Outside,
    used: readonly Binding[],
    builtIn: boolean,
): Carried {
    const found: Binding[] = [];
    for (const b of used) {
        const same = (a: Binding) => a.root === b.root && ctx.ownership.overlaps(a.path, b.path);
        const known = found.find(same);
        if (!known) found.push(b);
        else if (b.path.length < known.path.length) {
            // The whole takes the place of the parts of it that were used before.
            found[found.indexOf(known)] = b;
            for (let i = found.length - 1; i >= 0; i--)
                if (found[i] !== b && same(found[i]!)) found.splice(i, 1);
        }
    }
    const carried: Carried = {
        writable: [],
        places: { env: [], view: [], captured: [], local: [] },
    };
    for (const b of found) {
        const { root, path } = b;
        const { path: state, borrows } = entry[roots.indexOf(root)]!;
        // The body may name the place through an alias of its own.
        let { permit } = b;
        while (permit && !borrows.has(permit)) permit = permit.parent;
        const place = (type: Ty): LoopPlace<Ty> => ({
            place: root.place!,
            path: [...path],
            ...ctx.ownership.records(state.type, path),
            type,
            ...(permit ? { permit: permit.id } : {}),
        });
        if (root.shared || ctx.ownership.plain.has(root)) {
            carried.places.captured.push(place(ctx.ownership.at(state.type, path, n.loc)));
            continue;
        }
        const name = ctx.ownership.places.get(root)?.name ?? 'a place outside it';
        // A walker is given the places that hold a value as a pass starts, so that has to be known.
        if (!builtIn)
            for (const { path: read } of [...(state.pending?.values() ?? [])])
                if (ctx.ownership.overlaps(read, path))
                    ctx.ownership.requireCopyIn(state, read, n.loc, () =>
                        ctx.error(
                            'loop-state',
                            n.loc,
                            `The body of this loop uses ${name}, which is read before the loop, and nothing says there whether that copies it or moves it out. Write out its type`,
                            ctx.ownership.movedAt(root, read),
                        ),
                    );
        const holes = state.empty.filter((hole) => ctx.ownership.overlaps(hole, path));
        // One that starts empty is filled and emptied by each pass, for itself alone.
        if (holes.some((hole) => hole.length <= path.length)) {
            carried.places.local.push(place(tuple()));
            continue;
        }
        if (holes.length)
            ctx.error(
                'loop-state',
                n.loc,
                `The body of this loop uses all of ${name}, part of which is moved out as each pass starts. Put a value back before the loop`,
                ctx.ownership.movedAt(root, holes[0]!),
            );
        const type = ctx.ownership.at(state.type, path, n.loc);
        if (root.readOnly) carried.places.view.push(place(type));
        else {
            carried.places.env.push(place(type));
            carried.writable.push({ root, path, type, name, flag: wholeFlag(b) });
        }
    }
    return carried;
}

/**
 * A walker lends the body its places, so where the body throws they must hold what they did:
 * the walker's caller gets them back.
 */
function restoreCarried(
    ctx: InferVisitContext,
    { roots, entry }: Outside,
    { writable }: Carried,
    points: ReturnType<Pass['unwound']>,
): void {
    for (const { row, loc, what, states } of points)
        for (const { root, path, type, name } of writable) {
            const state = states.get(root);
            const before = entry[roots.indexOf(root)]!.path;
            if (!state || state.moved) continue;
            const hole = state.empty.some(
                (p) =>
                    ctx.ownership.overlaps(p, path) &&
                    !before.empty.some((q) => structuralEqual(p, q)),
            );
            if (hole) {
                ctx.effects.hazards.push({ kind: 'hole', row, loc, what, name });
                continue;
            }
            const unless = undecided(state, path);
            if (unless.length)
                ctx.effects.hazards.push({ kind: 'hole', row, loc, what, name, unless });
            ctx.effects.hazards.push({
                kind: 'retyped',
                row,
                loc,
                what,
                name,
                found: ctx.ownership.at(ctx.effects.copied(state, loc), path, loc),
                expected: type,
                ...(unless.length ? { ifCopied: unless } : {}),
            });
        }
}

/** The walker is given the body: what the body does has to be what the walker lets it do. */
function giveBody(ctx: InferVisitContext, walk: Walk, body: Pass, { writable, places }: Carried) {
    const { loc } = walk.at;
    const { callee } = walk;
    const made = ({ needs, throws, effects }: Arrow) =>
        fn([], plain(tuple(), OWNED), undefined, needs, throws, effects);
    ctx.solver.effects.include(body.performs, walk.visit.effects, loc);
    ctx.fitting(callee?.name, callee?.scheme, () =>
        ctx.matching(
            () => ({
                subject: 'the body of this loop',
                expected: 0,
            }),
            () =>
                ctx.solver.unify(
                    made(walk.visit),
                    made({
                        needs: body.needs,
                        throws: body.thrown.row,
                        effects: walk.visit.effects,
                    }),
                    [...body.thrown.origins.values()][0] ?? loc,
                ),
        ),
    );
    const whole = (found: LoopPlace<Ty>[]) =>
        found.length === 1 ? found[0]!.type : tuple(...found.map((p) => p.type));
    const carry = (wanted: Ty, given: Ty, what: string) => {
        const [takes, holds] = [wanted, given].map((t) => printType(ctx.solver.resolve(t)));
        try {
            ctx.solver.unify(wanted, given, loc);
        } catch (e) {
            if (!(e instanceof TypeDiagnostic)) throw e;
            const member = `\`${callee?.name ?? walkerName(walk.mode, !!walk.key)}\``;
            ctx.error(
                'unsatisfied-method',
                loc,
                `${member} cannot carry what the body of this loop ${what}: it takes \`${takes}\`, and this loop has \`${holds}\`. A walker has to work for any type there${
                    walk.evidence.recursive
                        ? '. This one is checked together with the function that uses it, since each calls the other, so it has only one type here'
                        : ''
                }`,
            );
        }
    };
    carry(walk.env, whole(places.env), 'may change');
    carry(walk.view, whole(places.view), 'reads through lenses');
    const [only] = writable;
    ctx.solver.unify(
        walk.envReplaceable,
        writable.length === 1 && only?.flag ? only.flag : REPLACEABLE,
        loc,
    );
    // One that may become a clause is known by nothing but the body it is given.
    if (!walk.found) ctx.oneArrow(walk);
}

/** The loop needs, throws and performs what its walker does. */
function callWalker(
    ctx: InferVisitContext,
    n: For,
    walk: Walk,
    thrown: Sink,
    performs: number,
): void {
    const { walker, callee } = walk;
    ctx.calleeNeeds(walkerType(walk), undefined, n.loc);
    ctx.solver.effects.include(walker.effects, ctx.effects.performs, n.loc, 'call');
    const named = callee && { callee: { name: callee.name, definition: callee.definition } };
    ctx.effects.trace.record(ctx.effects.performs, {
        kind: 'call',
        moved: [],
        loc: n.loc,
        performs: walker.effects,
        ...named,
        own: walk.performsItself,
        passed: [{ value: { kind: 'inline', loc: n.loc, performs } }],
    });
    // What the body throws is thrown where it says so, rather than by the loop as a whole.
    for (const [name, loc] of thrown.origins)
        if (!ctx.sink.origins.has(name)) ctx.sink.origins.set(name, loc);
    if (callee)
        ctx.effects.throws.include(ctx.sink, walker.throws, n.loc, {
            kind: 'call',
            ...named,
            own: walk.throwsItself,
            passed: [{ value: { kind: 'inline', loc: n.loc, sightings: thrown.sightings } }],
        });
    else ctx.effects.throws.include(ctx.sink, walker.throws, n.loc, { kind: 'rethrow' }, thrown);
    ctx.effects.throwPoint(walker.throws, n.loc, 'this loop');
    ctx.solveMethods();
}
