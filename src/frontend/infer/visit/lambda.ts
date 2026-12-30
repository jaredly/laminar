import { names, type Lens, type Linear, type Pat } from '../../ast.ts';
import { captureUses } from '../../captures.ts';
import type { Capture } from '../../constraints.ts';
import { isLinear } from '../../linear.ts';
import { freshEffect } from '../../../effects.ts';
import { undecided, type Handler } from '../../../unwind.ts';
import type { Sink } from '../../../throws.ts';
import { isScalarType } from '../../../scalars.ts';
import type { RawState } from '../../elaborated.ts';
import {
    either,
    known as knownHint,
    parameterHint,
    resultHint,
    valueOf,
    type Hint,
} from '../../hints.ts';
import type { Spot } from '../../mismatch.ts';
import { parameterLensMode } from '../lens-mode.ts';
import {
    OWNED,
    SHARED,
    endingAt,
    fn,
    flow,
    lensFits,
    mapType,
    plain,
    type FlowTy,
    type Ty,
} from '../../types.ts';
import {
    holdsOf,
    nodeId,
    resultOf,
    type Binding,
    type Env,
    type Root,
    type View,
} from '../context.ts';
import type { InferVisitContext } from './context.ts';

/**
 * A function that throws leaves the lenses it borrowed as if it had returned: full, and
 * holding what its caller expects of them.
 */
function leaveByThrowing(
    ctx: InferVisitContext,
    handler: Handler<Root>,
    exits: Exit[],
    returnsLens: boolean,
    /** The owned lenses the closure captured, which it ends as it leaves. */
    captured: LensEnd[],
): void {
    for (const point of handler.points) {
        if (ctx.effects.neverThrows(point.row)) continue;
        const { states } = ctx.effects.unwound(point, handler);
        for (const { captured: lens, final } of captured) {
            const state = states.get(lens.root);
            if (!state || state.moved) continue;
            const base = { row: point.row, loc: point.loc, what: point.what };
            const name = ctx.ownership.places.get(lens.root)?.name ?? 'a captured lens';
            const unless = undecided(state, []);
            if (unless.length) ctx.effects.hazards.push({ ...base, kind: 'hole', name, unless });
            if (!state.empty.length)
                ctx.effects.hazards.push({
                    ...base,
                    kind: 'retyped',
                    name,
                    found: ctx.effects.copied(state, point.loc),
                    expected: final,
                    ...(unless.length ? { ifCopied: unless } : {}),
                });
            // The unwinding finds one that is empty in part, but takes one that is empty as a
            // whole to have been used up. This one still has to end.
            else if (state.empty.some((path) => !path.length))
                ctx.effects.hazards.push({ ...base, kind: 'hole', name });
        }
        for (const exit of exits) {
            const state = states.get(exit.root.root);
            if (!state || state.moved) continue;
            const base = { row: point.row, loc: point.loc, what: point.what };
            const name = ctx.ownership.places.get(exit.root.root)!.name;
            if (state.empty.length) {
                ctx.effects.hazards.push({ ...base, kind: 'hole', name });
                continue;
            }
            const unless = undecided(state, []);
            if (unless.length) ctx.effects.hazards.push({ ...base, kind: 'hole', name, unless });
            const found = ctx.effects.copied(state, point.loc);
            ctx.effects.hazards.push({
                ...base,
                kind: 'retyped',
                name,
                found,
                expected: exit.write,
                ...(unless.length ? { ifCopied: unless } : {}),
            });
            // A returned lens decides what is written back, and a throw returns none.
            if (returnsLens)
                ctx.effects.hazards.push({
                    ...base,
                    kind: 'retyped',
                    name,
                    found: exit.read,
                    expected: exit.write,
                });
        }
    }
}
/** A lens parameter, which the body leaves full and holding what its caller expects. */
type Exit = { root: Binding; read: Ty; write: Ty };
/** An owned lens the closure captured, which it ends as it leaves. */
type LensEnd = { captured: Binding; final: Ty };
type Uses = ReturnType<typeof captureUses>;

/** What the parameters of a function, as they are checked, come to. */
type Parameters = {
    exits: Exit[];
    /** The ids of what each parameter's pattern binds. */
    ids: string[][];
    /** The places each parameter's pattern binds. */
    places: string[][];
};

/** What the code around a closure was, which it puts back once the closure is done. */
type Frame = {
    outerPlaces: Set<Root>;
    surroundingPerforms: number;
    performs: number;
    surroundingAmbient: Ty;
    limited: InferVisitContext['limit'];
    needed: Ty;
    surroundingDiverged: boolean;
    surroundingTrapped: boolean;
    surroundingInjected: InferVisitContext['injected'];
    surroundingEffects: InferVisitContext['effects']['injectedEffects'];
    surroundingSink: Sink;
    /** Whether this is the definition's own function, rather than a closure in it. */
    own: boolean;
    thrown: Sink;
    /** How many types outside the closure had a say before its parameters were added. */
    outside: number;
};

/** What checking the body of a function leaves for the steps after it. */
type Body = {
    result: FlowTy;
    /** The owned parameters the returned lens still rests on, which its end ends. */
    passedOn: Set<Root>;
    /** The effects of ending the returned lens, if the function returns one. */
    ofResult: number | undefined;
    /** Whether an arm of the returned lens may itself end what another keeps. */
    mayEndHere: boolean;
};

export function lambda(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    env: Env,
    expected?: Hint,
): Ty {
    const outerPlaces = ctx.ownership.inScope();
    const bound = new Set(n.args.flatMap((a) => names(a.pat)));
    const uses = captureUses(n.body, bound, (node) =>
        Boolean(ctx.options.recovery?.regions.has(nodeId(node)!)),
    );
    const sub = env.child(),
        vars = new Map<string, Ty>();
    const captureRoots: Root[] = [];
    const { lensCaptures, lensEnds } = captureLenses(ctx, n, env, sub, uses, captureRoots);
    const { captureTypes, stateTypes } = captureValues(
        ctx,
        n,
        env,
        sub,
        uses,
        lensCaptures,
        captureRoots,
    );
    const frame = enterClosure(ctx, n, outerPlaces);
    const params: Parameters = { exits: [], ids: [], places: [] };
    const args = checkParameters(ctx, n, expected, sub, vars, params);
    const { exits } = params;
    const parameterIds = new Set(params.ids.flat());
    const functionRoots = [
        ...new Set([
            ...captureRoots,
            ...sub
                .locals()
                .map(([, b]) => b)
                .filter((b) => parameterIds.has(b.id!))
                .map((b) => b.root),
            ...exits.map((e) => e.root.root),
        ]),
    ];
    const functionEntry = functionRoots.map((r) => ctx.ownership.state(r));
    const bodyStart = ctx.builder.transitions.length,
        branchStart = ctx.builder.branches.length;
    const handler = ctx.effects.newHandler(outerPlaces);
    const { result, passedOn, ofResult, mayEndHere } =
        n.body.type === 'lens'
            ? checkLensBody(ctx, n, n.body.lens, sub, exits)
            : checkValueBody(ctx, n, n.body, sub, expected, vars);
    ctx.effects.handlers.pop();
    if (n.task) requireDroppable(ctx, n, result);
    leaveByThrowing(ctx, handler, exits, n.body.type === 'lens', lensEnds);
    // A body that traps never gives anything back.
    const trapped = ctx.trapped;
    returnExits(ctx, n, exits, trapped);
    endOwnedLenses(ctx, n, exits, lensEnds, passedOn, ofResult, mayEndHere);
    returnCaptures(ctx, n, lensEnds, trapped);
    checkResultAnnotation(ctx, n, vars, result);
    ctx.builder.functions.push({
        node: ctx.builder.node(n),
        parameters: params.ids,
        parameterPlaces: params.places,
        ownedParameters: n.args.map((a) => a.pat.type !== 'lens' && a.shared !== true),
        body: ctx.builder.node(n.body),
        transitions: [bodyStart, ctx.builder.transitions.length],
        entry: functionEntry,
        exit: trapped ? [] : functionRoots.map((r) => ctx.ownership.state(r)),
    });
    const accepting = () => acceptingParameters(ctx, n, args, params.ids, sub, branchStart);
    if (n.task)
        for (const name of uses.values) {
            const captured = sub.get(name);
            if (captured && !captured.scheme && !captured.path.length)
                if (calledOnce(ctx, captured.id!, captured.root, branchStart))
                    ctx.ownership.calledCaptures.add(captured.id!);
        }
    // What a member hands another counts once that one is shown to take it.
    if (n === ctx.rootFunction && ctx.group.mutual) ctx.rootAccepting = accepting;
    else ctx.ownership.callsOnce.set(n, accepting());
    const capture =
        closureCapture(ctx, lensEnds, captureTypes, stateTypes) ?? (n.once ? 'state' : undefined);
    leaveClosure(ctx, n, frame, result, ofResult);
    return fn(
        args,
        result,
        capture,
        frame.limited?.type ?? frame.needed,
        frame.thrown.row,
        frame.performs,
        // A definition's signature says what its lens result keeps borrowed. Any other function
        // keeps every borrowed parameter.
        n === ctx.rootFunction ? ctx.signature?.released : undefined,
    );
}

/** What a task gives or throws is thrown away if it is cancelled, or if nothing awaits it. */
function requireDroppable(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    result: FlowTy,
): void {
    ctx.deferred.push(() => {
        const given = valueOf(result);
        if (given && isLinear(ctx.solver.resolve(given), ctx.nominal.declaredLinear))
            ctx.error(
                'linear-unconsumed',
                n.loc,
                'What this task gives or throws holds a linear value, which would be lost if the task is cancelled. Finish with it inside the task',
            );
    });
}

/**
 * The lenses a closure uses from outside: they must be owned ones, which it takes whole, by
 * move, and ends.
 */
function captureLenses(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    env: Env,
    sub: Env,
    { lenses: borrowed, firstUses, firstScopes }: Uses,
    captureRoots: Root[],
): { lensCaptures: Map<string, Binding>; lensEnds: LensEnd[] } {
    const lensCaptures = new Map<string, Binding>();
    for (const name of borrowed) {
        found(ctx, env, name, firstUses, [
            ...n.args.flatMap((a) => names(a.pat)),
            ...(firstScopes.get(name) ?? []),
        ]);
        const b = ctx.lookup(env, name, n.loc);
        if (b.scheme) continue;
        if (!ctx.ownership.isOwnedLens(b))
            ctx.error(
                'borrowed-capture',
                (firstUses.get(name) as Spot | undefined)?.loc ?? n.loc,
                n.task
                    ? `A task cannot borrow${name.startsWith('$') ? '' : ` \`${name}\``}, as it runs beside the code that started it; give it a value of its own, or a lens it can own`
                    : `Closure cannot borrow outer binding ${name}`,
                ctx.labelled(n as Spot, n.task ? 'started here' : 'in this closure'),
            );
        lensCaptures.set(name, b);
    }
    // An owned lens is captured whole, by move: the closure now ends it.
    const lensEnds: LensEnd[] = [];
    for (const [name, b] of lensCaptures) {
        ctx.ownership.movable(b, n.loc);
        const type = ctx.ownership.get(b, n.loc),
            final = ctx.solver.fresh(),
            captured = ctx.ownership.freshBinding(type);
        // Whatever ends the lens in the body is what the producer's cleanup receives.
        ctx.ownership.put(b, final, n.loc);
        b.root.moved = true;
        b.root.movedAt = ctx.solver.at;
        captured.root.ownedLens = { effects: b.root.ownedLens!.effects };
        // The focus is the lens's, which its end deals with, also when a throw ends it.
        ctx.ownership.places.set(captured.root, { name: `\`${name}\``, kept: true });
        ctx.ownership.declare(captured, name, n, 'capture');
        ctx.builder.captures.push({
            node: ctx.builder.node(n),
            from: b.id!,
            to: captured.id!,
            type,
        });
        ctx.builder.lensMoves.push({
            node: ctx.builder.node(n),
            binding: b.id!,
            write: final,
            effects: captured.root.ownedLens.effects,
        });
        sub.set(name, captured);
        captureRoots.push(captured.root);
        lensEnds.push({ captured, final });
    }
    return { lensCaptures, lensEnds };
}

/** The values a closure captures, which it holds on to. */
function captureValues(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    env: Env,
    sub: Env,
    { values: captures, firstUses, firstScopes }: Uses,
    lensCaptures: ReadonlyMap<string, Binding>,
    captureRoots: Root[],
): { captureTypes: Ty[]; stateTypes: Ty[] } {
    const captureTypes: Ty[] = [];
    // Captured `mut` values, which the closure holds on to and may change.
    const stateTypes: Ty[] = [];
    for (const name of captures) {
        if (lensCaptures.has(name)) continue;
        found(ctx, env, name, firstUses, [
            ...n.args.flatMap((a) => names(a.pat)),
            ...(firstScopes.get(name) ?? []),
        ]);
        const b = ctx.lookup(env, name, n.loc);
        if (!b.scheme) {
            if (b.root.readOnly)
                ctx.error(
                    'borrowed-capture',
                    (firstUses.get(name) as Spot | undefined)?.loc ?? n.loc,
                    `Closure cannot borrow outer binding ${name}, which is part of ${
                        b.root.shared ? 'a read-only lens of' : 'the read-only lens'
                    } \`${b.root.readOnly.name}\``,
                    ctx.labelled(n as Spot, 'in this closure'),
                );
            const once = !b.path.length ? b.root.callsOnce : undefined;
            const recorded: (typeof ctx.builder.captures)[number] = {
                node: ctx.builder.node(n),
                from: b.id!,
                to: '',
                type: b.root.type,
            };
            // A scalar is copied into the closure, and the binding outside keeps it.
            const type = ctx.ownership.read(b, n.loc, () => (recorded.copy = true)),
                captured = ctx.ownership.freshBinding(type);
            captured.root.callsOnce = once;
            captured.root.mode = b.root.mode;
            // What is captured from a `mut` name, or read through a lens, is the closure's to change.
            if (b.mutable || b.lens) captured.mutable = true;
            ctx.ownership.declare(captured, name, n, 'capture');
            ctx.builder.captures.push(Object.assign(recorded, { to: captured.id!, type }));
            sub.set(name, captured);
            captureRoots.push(captured.root);
            captureTypes.push(type);
            // The dual rewrite's own copy of a plain capture is plain again in the body.
            if (!name.startsWith('$plain')) stateTypes.push(type);
        }
    }
    return { captureTypes, stateTypes };
}

/** Set aside what the code around a closure had, for the body of the closure to use its own. */
function enterClosure(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    outerPlaces: Set<Root>,
): Frame {
    const surroundingPerforms = ctx.effects.performs,
        performs = (ctx.effects.performs = freshEffect());
    ctx.effects.trace.closure(performs);
    ctx.effects.closurePerforms.set(n, performs);
    const surrounding = ctx.ambient;
    const limited = n === ctx.rootFunction ? ctx.limit : undefined;
    // Creating a closure needs nothing: its caller supplies what its body uses.
    const needed = (ctx.ambient = limited?.body ?? ctx.solver.fresh());
    // Nor does it throw anything: its caller catches what its body throws.
    const surroundingDiverged = ctx.diverged,
        surroundingTrapped = ctx.trapped;
    ctx.diverged = false;
    // What its body uses is what its caller injects, not what is injected around it.
    const surroundingInjected = ctx.injected;
    ctx.injected = new Map();
    const surroundingEffects = ctx.effects.injectedEffects;
    ctx.effects.injectedEffects = new Map();
    ctx.trapped = false;
    const surroundingSink = ctx.sink,
        own = n === ctx.rootFunction,
        thrown = (ctx.sink = ctx.effects.throws.sink(own ? ctx.selfThrows : undefined)),
        outside = ctx.external.length;
    return {
        outerPlaces,
        surroundingPerforms,
        performs,
        surroundingAmbient: surrounding,
        limited,
        needed,
        surroundingDiverged,
        surroundingTrapped,
        surroundingInjected,
        surroundingEffects,
        surroundingSink,
        own,
        thrown,
        outside,
    };
}

/** Check the parameters of a function, binding what their patterns name in `sub`. */
function checkParameters(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    expected: Hint | undefined,
    sub: Env,
    vars: Map<string, Ty>,
    params: Parameters,
): FlowTy[] {
    const seen = new Map<string, Spot>();
    // What a definition's signature says, which its body is checked knowing.
    const root = n === ctx.rootFunction ? ctx.signature : undefined;
    return n.args.map((a, i): FlowTy => {
        const read = ctx.solver.fresh();
        const annotated = a.typ && ctx.annotations.parameterAnnotation(a.typ, vars);
        seedParameter(ctx, n, a, i, read, annotated, expected, root);
        const type =
            a.pat.type === 'lens'
                ? lensParameter(ctx, n, a, a.pat, read, sub, seen, params)
                : plainParameter(ctx, n, a, read, sub, seen);
        ctx.external.push(...(type.tag === 'plain' ? [type.value] : [type.read, type.write]));
        params.ids.push(names(a.pat).map((name) => sub.get(name)!.id!));
        params.places.push(
            a.pat.type === 'lens'
                ? [params.exits[params.exits.length - 1].root.root.place!]
                : [...new Set(names(a.pat).map((name) => sub.get(name)!.root.place!))],
        );
        restateParameter(ctx, n, a, i, type, annotated, vars);
        return type;
    });
}

/** Give parameter `i` what is already known of its type, before the body is checked. */
function seedParameter(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    a: (Linear & { type: 'fn' })['args'][number],
    i: number,
    read: Ty,
    annotated: FlowTy | undefined,
    expected: Hint | undefined,
    root: InferVisitContext['signature'],
): void {
    const stated =
        root && ctx.rootDeclaration?.ann.type === 'fn'
            ? ctx.rootDeclaration.ann.args[i]
            : undefined;
    ctx.seed(read, root ? valueOf(root.args[i]) : undefined, stated);
    ctx.seed(read, valueOf(annotated), a.typ);
    // What a callee that is already checked passes here. A function's kind and
    // ownership are left for the call to settle.
    const passed = root ? undefined : knownHint(ctx.solver, parameterHint(ctx.solver, expected, i));
    if (passed && isData(ctx, passed)) ctx.seed(read, passed);
    // What other members have already said their calls pass here, likewise.
    const shared = n === ctx.rootFunction && ctx.group.mutual ? ctx.sharedParameter(i) : undefined;
    if (shared && ctx.solver.prune(shared).tag !== 'meta' && isData(ctx, shared))
        ctx.seed(read, shared);
}

/** A lens parameter: the caller's storage, which the body leaves full as it returns. */
function lensParameter(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    a: (Linear & { type: 'fn' })['args'][number],
    pat: Pat & { type: 'lens' },
    read: Ty,
    sub: Env,
    seen: Map<string, Spot>,
    params: Parameters,
): FlowTy {
    const root = ctx.ownership.freshBinding(read),
        write = ctx.solver.fresh(),
        permission = ctx.solver.fresh();
    root.replaceable = permission;
    const effects = freshEffect();
    if (a.lensMode === 'own') root.root.ownedLens = { effects };
    // A read-only parameter takes mutable or shared storage, so its body knows neither.
    if (a.lensMode === 'read') root.root.readOnly = { name: parameterName(a), source: 'either' };
    ctx.effects.trace.lens(effects, {
        kind: 'parameter',
        name: names(a.pat)[0] ?? 'a lens',
    });
    // The caller's storage, which a throw has rules of its own for.
    ctx.ownership.places.set(root.root, {
        name: names(a.pat)[0] ? `\`${names(a.pat)[0]}\`` : 'a lens parameter',
        kept: true,
    });
    ctx.pattern(pat.inner, read, sub, root, seen);
    ctx.nominal.closeMatch([a.pat], n.loc);
    params.exits.push({ root, read, write });
    return flow(read, write, permission, parameterLensMode(a), effects);
}

/** How a message names a lens parameter: by its name, or by the names its pattern binds. */
function parameterName(a: (Linear & { type: 'fn' })['args'][number]): string {
    const bound = names(a.pat);
    return a.pat.type === 'lens' && a.pat.inner.type === 'id'
        ? bound[0]!
        : bound.length
          ? `(${bound.join(', ')})`
          : 'a lens parameter';
}

/** A plain parameter, which is bound by its pattern. */
function plainParameter(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    a: (Linear & { type: 'fn' })['args'][number],
    read: Ty,
    sub: Env,
    seen: Map<string, Spot>,
): FlowTy {
    // A plain parameter's value is not the function's to drop.
    ctx.sharedPattern = !!a.shared;
    ctx.pattern(a.pat, read, sub, undefined, seen);
    ctx.nominal.closeMatch([a.pat], n.loc);
    ctx.sharedPattern = false;
    return plain(read, a.shared === undefined ? ctx.solver.freshMode() : a.shared ? SHARED : OWNED);
}

/** Hold a parameter to what is written for it, if anything is, before the body is checked. */
function restateParameter(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    a: (Linear & { type: 'fn' })['args'][number],
    i: number,
    type: FlowTy,
    annotated: FlowTy | undefined,
    vars: Map<string, Ty>,
): void {
    if (annotated) {
        sameLens(ctx, 'this parameter', type, annotated, a.pat.loc);
        ctx.matching(
            () => ({ subject: 'this parameter, as annotated,', expected: 1 }),
            () => ctx.solver.unifyFlow(type, annotated, a.pat.loc, false),
        );
    }
    // A call of a parameter takes its modes from the call unless its type is known, and
    // a declaration is otherwise only compared after the body. So it speaks first.
    const written =
        n === ctx.rootFunction && ctx.rootDeclaration?.ann.type === 'fn'
            ? ctx.rootDeclaration.ann.args[i]
            : undefined;
    const declared = written?.type === 'mut' ? written.value : written;
    // A call of a function whose contract is not yet known fixes it as keeping everything, so
    // one that releases an argument speaks first, however it is written.
    const releases = n === ctx.rootFunction && releasesWithin(ctx, ctx.signature?.args[i]);
    if (
        declared &&
        (releases ||
            writesFunction(declared) ||
            (declared.type === 'fn' &&
                (declared.args.some(
                    (t) => t.type === 'mut' || (t.type === 'lens' && t.access === 'own'),
                ) ||
                    statesNeeds(declared))))
    )
        ctx.solver.unifyFlow(type, ctx.annotations.annotation(declared, vars), a.pat.loc, false);
}

/** Whether any function type within a parameter of type `position` releases an argument. */
function releasesWithin(ctx: InferVisitContext, position: FlowTy | undefined): boolean {
    let found = false;
    for (const type of !position
        ? []
        : position.tag === 'plain'
          ? [position.value]
          : [position.read, position.write])
        mapType(ctx.solver.resolve(type), (t) => {
            if (t.tag === 'fn' && t.released) found = true;
            return undefined;
        });
    return found;
}

/**
 * A written lens type says what the lens may do and who ends it, which has to be what the
 * definition says. The unification of the two leaves modes out.
 */
function sameLens(
    ctx: InferVisitContext,
    what: string,
    is: FlowTy,
    annotated: FlowTy,
    loc: number,
): void {
    if (is.tag !== 'flow' || annotated.tag !== 'flow') return;
    const [own, said] = [ctx.solver.lensMode(is.lensMode), ctx.solver.lensMode(annotated.lensMode)];
    if (own === said || own === 'unknown' || said === 'unknown') return;
    const spelled = { read: '`~`', write: '`mut ~`', own: '`own ~`' };
    ctx.error(
        own === 'own' || said === 'own' ? 'lens-ownership-mismatch' : 'lens-access-mismatch',
        loc,
        `${what[0]!.toUpperCase()}${what.slice(1)} is ${spelled[own]}, but is annotated ${spelled[said]}`,
    );
}

/** Check a body that returns a lens, which must be of a lens parameter. */
function checkLensBody(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    lens: Lens,
    sub: Env,
    exits: Exit[],
): Body {
    const passedOn = new Set<Root>();
    let ofResult: number | undefined;
    /** Whether an arm of the returned lens may itself end what another keeps. */
    let mayEndHere = true;
    const view = ctx.lens(lens, sub),
        write = ctx.solver.fresh();
    const owners = (b: Binding): Binding[] => (b.root.owners ? b.root.owners.flatMap(owners) : [b]);
    if (
        (view.provenance ?? view.targets)
            .flatMap(owners)
            .some((t) => !exits.some((e) => e.root.root === t.root))
    )
        ctx.error('escaping-lens', n.loc, 'Returned lens must refer to a lens parameter');
    requireUnreleased(ctx, n, lens, view, exits);
    // A writable lens weakens to a read-only result. The other way round, a result would be a
    // way to write through what some parameter only reads.
    const mode = ctx.ownership.resultOwnership(n);
    const access = ctx.solver.lensMode(mode);
    if (view.readOnly && access !== 'unknown' && !lensFits('read', access))
        ctx.error(
            'lens-access-mismatch',
            n.loc,
            `This function returns a lens of \`${view.readOnly.name}\`, which is read-only (\`~\`), as a writable one (\`mut ~\`); annotate its result \`~A\`, or make what it returns a lens of writable`,
        );
    const read = view.read;
    // What ending the returned lens does is the caller's, not this body's.
    const returned = (ofResult = freshEffect());
    mayEndHere = hasBranch(lens);
    // A read-only lens writes back what it read, so the result's write type is its read type.
    if (access === 'read') ctx.solver.unify(write, read, n.loc);
    ctx.effects.under(returned, () => view.put(write));
    const rests = new Set((view.provenance ?? view.targets).flatMap(owners).map((t) => t.root));
    const used = new Set(view.targets.flatMap(owners).map((t) => t.root));
    for (const { root } of exits) {
        const lens = root.root.ownedLens;
        if (!lens || !(rests.has(root.root) || used.has(root.root))) continue;
        ctx.effects.includeEnd(lens.effects, returned, n.loc);
        // Where an arm may leave it behind, this body may end it too.
        if (rests.has(root.root) && !hasBranch(lens)) passedOn.add(root.root);
    }
    const result = flow(read, write, view.replaceable, mode, returned);
    return { result, passedOn, ofResult, mayEndHere };
}

/**
 * A parameter that the signature's `borrows` clause leaves out is the caller's again as soon as
 * the lens is returned, so ending the lens may touch nothing that reaches it.
 */
function requireUnreleased(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    lens: Lens,
    view: View,
    exits: Exit[],
): void {
    const released = n === ctx.rootFunction ? ctx.signature?.released : undefined;
    if (!released) return;
    const reached = new Set<Root>();
    const reach = (b: Binding) => {
        const { root } = b;
        if (reached.has(root)) return;
        reached.add(root);
        for (const list of [root.holds, root.owners, root.protectedOwners]) list?.forEach(reach);
    };
    holdsOf(view).forEach(reach);
    let at = 0;
    n.args.forEach((a, i) => {
        if (a.pat.type !== 'lens') return;
        const { root } = exits[at++]!;
        if (!released.includes(i) || !reached.has(root.root)) return;
        const name = parameterName(a);
        const shown = name === 'a lens parameter' ? name : `\`${name}\``;
        const clause = ctx.rootDeclaration?.ann;
        const use = firstNaming(lens, new Set(names(a.pat)));
        ctx.error(
            'unlisted-borrow',
            clause?.type === 'fn' && clause.borrows ? clause.borrows.loc : (clause?.loc ?? n.loc),
            `The returned lens still needs ${shown}, which the \`borrows\` clause leaves out; list it, or return a lens that does not use it, its restoration and cleanup included`,
            ctx.labelled(use ?? (resultOf(n.body) as Spot), 'the returned lens uses it here'),
        );
    });
}

/** The first place in `tree` that writes one of `wanted`, to point a message at. */
function firstNaming(tree: unknown, wanted: ReadonlySet<string>): Spot | undefined {
    if (!tree || typeof tree !== 'object') return undefined;
    const node = tree as { type?: unknown; text?: unknown };
    if (node.type === 'id' && typeof node.text === 'string' && wanted.has(node.text))
        return node as unknown as Spot;
    for (const child of Object.values(tree)) {
        const found = firstNaming(child, wanted);
        if (found) return found;
    }
    return undefined;
}

/** Check a body that returns a value. */
function checkValueBody(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    body: Linear,
    sub: Env,
    expected: Hint | undefined,
    vars: Map<string, Ty>,
): Body {
    // What a definition's signature says, which its body is checked knowing.
    const root = n === ctx.rootFunction ? ctx.signature : undefined;
    const wanted = either(
        ctx.solver,
        root && valueOf(root.result),
        n.ann ? valueOf(ctx.annotations.resultAnnotation(n.ann, vars)) : undefined,
        resultHint(ctx.solver, expected),
    );
    const stated = root
        ? valueOf(root.result)
        : n.ann
          ? valueOf(ctx.annotations.resultAnnotation(n.ann, vars))
          : undefined;
    if (ctx.options.recovery && stated) ctx.expectTails(body, stated);
    const value = ctx.linear(body, sub, wanted);
    // The value of a constant is shared by every read, whatever its initializer built.
    const frozen = n === ctx.rootFunction && n.constant === true;
    return {
        result: plain(value, frozen ? SHARED : ctx.ownership.modeOf(body)),
        passedOn: new Set(),
        ofResult: undefined,
        mayEndHere: true,
    };
}

/** The lenses a function leaves as it returns hold what its caller is given back. */
function returnExits(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    exits: Exit[],
    trapped: boolean,
): void {
    exits.forEach((v) => {
        if (!trapped) ctx.solver.unify(v.write, ctx.ownership.ending(v.root, n.loc), n.loc);
        else if (ctx.solver.prune(v.write).tag === 'meta') ctx.solver.unify(v.write, v.read, n.loc);
    });
}

/**
 * An owned lens this body still holds ends as it returns. Where what it returns is a lens,
 * that waits for the end of the result.
 */
function endOwnedLenses(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    exits: Exit[],
    lensEnds: LensEnd[],
    passedOn: ReadonlySet<Root>,
    ofResult: number | undefined,
    mayEndHere: boolean,
): void {
    // An owned lens this body still holds ends as it returns. Where what it returns is
    // a lens, that waits for the end of the result.
    for (const { root } of [...exits, ...lensEnds.map((v) => ({ root: v.captured }))]) {
        const lens = root.root.ownedLens;
        if (!lens || root.root.moved || passedOn.has(root.root)) continue;
        if (ofResult !== undefined) ctx.effects.includeEnd(lens.effects, ofResult, n.loc);
        if (mayEndHere) ctx.effects.performsEnd(lens.effects, n.loc);
    }
}

/** The owned lenses a closure captured are given back to their producers as it returns. */
function returnCaptures(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    lensEnds: LensEnd[],
    trapped: boolean,
): void {
    lensEnds.forEach((v) => {
        if (!trapped) ctx.solver.unify(v.final, ctx.ownership.ending(v.captured, n.loc), n.loc);
        else if (ctx.solver.prune(v.final).tag === 'meta')
            ctx.solver.unify(v.final, v.captured.root.type, n.loc);
    });
}

/** The result of a function is what its annotation says. */
function checkResultAnnotation(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    vars: Map<string, Ty>,
    result: FlowTy,
): void {
    if (n.ann) {
        const stated = ctx.annotations.resultAnnotation(n.ann, vars);
        sameLens(ctx, 'the result of this function', result, stated, n.loc);
        ctx.matching(
            () => ({
                subject: 'the result of this function',
                expected: 1,
                at: resultOf(n.body),
                related: [{ at: n.ann as Spot, label: 'it is annotated here' }],
            }),
            () => ctx.solver.unifyFlow(result, stated, n.loc, false),
        );
        if (n.ann.type === 'mut' && stated.tag === 'plain')
            ctx.requireOwned(
                n.body,
                (resultOf(n.body) as Spot).loc,
                'The result is annotated `mut`, but the function returns a shared value; `dup` it',
                stated.value,
            );
    }
}

/** How a closure holds what it captured, which decides what may be done with it. */
function closureCapture(
    ctx: InferVisitContext,
    lensEnds: LensEnd[],
    captureTypes: Ty[],
    stateTypes: Ty[],
): Capture | undefined {
    return lensEnds.length > 0 ||
        captureTypes.some((t) => isLinear(ctx.solver.resolve(t), ctx.nominal.declaredLinear))
        ? 'linear'
        : stateTypes.some((t) => mayChange(ctx, ctx.solver.resolve(t)))
          ? 'state'
          : undefined;
}

/** Put back what the code around the closure had, once the closure's own has been settled. */
function leaveClosure(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    frame: Frame,
    result: FlowTy,
    ofResult: number | undefined,
): void {
    const {
        outerPlaces,
        surroundingPerforms,
        performs,
        surroundingAmbient,
        surroundingDiverged,
        surroundingTrapped,
        surroundingInjected,
        surroundingEffects,
        surroundingSink,
        own,
        thrown,
        outside,
    } = frame;
    ctx.ambient = surroundingAmbient;
    if (own) ctx.parameterTypes = ctx.external.slice(outside);
    const later = ctx.later();
    ctx.external.push(...(result.tag === 'plain' ? [result.value] : [result.read, result.write]));
    const variables = ctx.externalVariables();
    // What the definition itself throws is settled by its own body.
    if (own) variables.delete(ctx.effects.throws.tail(ctx.selfThrows)?.id ?? -1);
    // The other bodies of its group may yet say what the operands of a native are.
    const waiting = own && later ? { ...later, operands: true as const } : later;
    ctx.effects.throws.settle(thrown, variables, waiting);
    if (own) {
        ctx.ownErrors = thrown.origins;
        ctx.effects.ownSightings = thrown.sightings;
    }
    ctx.external.length = outside;
    ctx.sink = surroundingSink;
    ctx.injected = surroundingInjected;
    ctx.effects.injectedEffects = surroundingEffects;
    if (own) ctx.effects.ownPerforms = { body: performs, cleanup: ofResult };
    ctx.effects.closureSightings.set(n, thrown.sightings);
    ctx.diverged = surroundingDiverged;
    ctx.trapped = surroundingTrapped;
    ctx.ownership.forget(outerPlaces);
    ctx.effects.performs = surroundingPerforms;
}
/**
 * Whether a value of this type might be changed by whoever holds it, so that two holders
 * must not reach the same one. Anything not yet known might be.
 */
function mayChange(ctx: InferVisitContext, t: Ty): boolean {
    switch (t.tag) {
        case 'con':
            // A channel is a handle, shared between tasks, whatever it carries.
            return !isScalarType(t.name) && t.name !== 'Chan';
        case 'tuple':
            return t.items.some((v) => mayChange(ctx, v));
        case 'record':
            return !!t.rest || t.fields.some((f) => mayChange(ctx, f.type));
        case 'fn':
            return !!t.capture;
        default:
            // A number is never changed where it is, whichever kind it turns out to be.
            return !ctx.solver.isNumberVariable(t);
    }
}
/**
 * A function parameter takes a restricted closure when the body can be seen to consume it:
 * every use calls it or passes it to a parameter that does, and every path has a use.
 */
function acceptingParameters(
    ctx: InferVisitContext,
    n: Linear & { type: 'fn' },
    args: FlowTy[],
    parameters: string[][],
    sub: Env,
    branchStart: number,
): number[] {
    const accepted: number[] = [];
    n.args.forEach((a, i) => {
        const type = args[i];
        if (a.pat.type !== 'id' || a.shared !== false || type.tag !== 'plain') return;
        if (ctx.solver.prune(type.value).tag !== 'fn') return;
        if (calledOnce(ctx, parameters[i][0], sub.get(a.pat.text)!.root, branchStart))
            accepted.push(i);
    });
    return accepted;
}
/** Whether the function in the binding `id`, all of `root`, is called once on every path. */
function calledOnce(ctx: InferVisitContext, id: string, root: Root, branchStart: number): boolean {
    const consumed = (s: RawState) => ctx.ownership.givenUp(s);
    return (
        !ctx.effects.liveAtThrow.some((l) => l.root === root && !ctx.effects.neverThrows(l.row)) &&
        consumed(ctx.ownership.state(root)) &&
        // A task always runs, up to a wait at least, so what it calls once is called once.
        ctx.builder.captures.every(
            (c) => c.from !== id || ctx.ownership.calledCaptures.has(c.to),
        ) &&
        ctx.builder.uses
            .filter((u) => u.binding === id)
            .every((u) => {
                const forwarded = ctx.forwards.get(u.node);
                return (
                    u.mode === 'value' &&
                    (ctx.ownership.consumingUses.has(u.node) ||
                        !!forwarded?.target.proven.has(forwarded.index))
                );
            }) &&
        ctx.builder.branches.slice(branchStart).every((branch) => {
            const agrees = (joined: RawState[], arms: RawState[][]) => {
                const after = joined.find((s) => s.place === root.place);
                return (
                    !after ||
                    !consumed(after) ||
                    arms.every((arm) => consumed(arm.find((s) => s.place === root.place)!))
                );
            };
            // A lens branch also runs a cleanup per arm, after its setup.
            return (
                agrees(
                    branch.output,
                    branch.arms.map((arm) => arm.output),
                ) &&
                (!branch.restored ||
                    agrees(
                        branch.restored,
                        branch.arms.map((arm) => arm.restored!),
                    ))
            );
        })
    );
}
/** A name a closure captures is unbound where the body first uses it. */
function found(
    ctx: InferVisitContext,
    env: Env,
    name: string,
    uses: ReadonlyMap<string, object>,
    /** What the closure itself binds, one of which the name may have meant. */
    own: readonly string[],
): void {
    const use = uses.get(name) as { loc: number } | undefined;
    if (!use || env.has(name)) return;
    try {
        ctx.lookup(env, name, use.loc, own);
    } catch (e) {
        ctx.locate(e, use);
        throw endingAt(e, use);
    }
}
/** Whether nothing in `type` is a function, whose kind and ownership only a use settles. */
function isData(ctx: InferVisitContext, type: Ty): boolean {
    let data = true;
    mapType(ctx.solver.resolve(type), (t) => {
        if (t.tag === 'fn' || t.tag === 'needs') data = false;
        return undefined;
    });
    return data;
}
/** Whether a lens expression chooses between lenses anywhere. */
function hasBranch(tree: unknown): boolean {
    if (!tree || typeof tree !== 'object') return false;
    if ((tree as { type?: unknown }).type === 'case') return true;
    return Object.values(tree).some(hasBranch);
}
/** Whether a written type has a function type anywhere in it. */
const writesFunction = (type: unknown): boolean =>
    !!type &&
    typeof type === 'object' &&
    ((type as { type?: unknown }).type === 'fn' || Object.values(type).some(writesFunction));
const statesNeeds = (type: unknown): boolean =>
    !!type &&
    typeof type === 'object' &&
    ((type as { needs?: unknown }).needs !== undefined || Object.values(type).some(statesNeeds));
