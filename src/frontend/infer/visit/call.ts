import {
    isVectorIndexLens,
    literalOperand,
    receiverPlace,
    type Lens,
    type Linear,
    type Term,
} from '../../ast.ts';
import type { Capture } from '../../constraints.ts';
import { freshEffect } from '../../../effects.ts';
import type { FunctionValue } from '../../../effect-sightings.ts';
import type { Passed } from '../../../throws.ts';
import type { Pending } from '../../../unwind.ts';
import { avoidableError, ruledOutError, type NativeOperand } from '../../../runtime-imports.ts';
import { Matcher, valueOf, type Hint } from '../../hints.ts';
import {
    requireMethodEligibility,
    methodTargetFromScheme,
    type MethodReceiver,
} from '../../methods.ts';
import { isBuiltinTypeName } from '../../type-names.ts';
import {
    WRITE_LENS,
    CHANNEL,
    NO_THROWS,
    rebuildFn,
    SHARED,
    TypeDiagnostic,
    con,
    flow,
    fn,
    kindRank,
    plain,
    printType,
    record,
    tuple,
    union,
    type FlowTy,
    type Mismatch,
    type Scheme,
    type Ty,
} from '../../types.ts';
import {
    dependencyRoot,
    holdsOf,
    type Binding,
    type Env,
    type LensArgument,
    type OnceParameters,
    type Root,
    type View,
} from '../context.ts';
import type { GroupMember, InferVisitContext } from './context.ts';
import { calledResultMode, lensArgument, lensName, picksPart, unwritable } from '../lens-mode.ts';

/** A call with the wrong number of arguments, said in terms of the call. */
const miscounted = (
    error: unknown,
    n: (Linear | Lens) & { type: 'apply' },
    callee: Ty,
    args: readonly Term[] = n.args,
    calleeNode: Linear = n.fn,
) => {
    if (
        !(error instanceof TypeDiagnostic) ||
        error.code !== 'arity-mismatch' ||
        error.reasoned ||
        callee.tag !== 'fn' ||
        callee.args.length === args.length
    )
        return error;
    const name = calleeNode.type === 'id' ? `\`${calleeNode.text}\`` : 'this function';
    const count = callee.args.length;
    error.message = `${name} takes ${count} argument${
        count === 1 ? '' : 's'
    }, but this call gives it ${args.length}`;
    error.reasoned = true;
    return error;
};
type Application = (Linear | Lens) & { type: 'apply' };

/** The call as it is written, once a dot call has said what it calls and what it is given. */
type Site = {
    n: Application;
    env: Env;
    lensResult: boolean;
    /** The expression called. */
    node: Linear;
    /** What the callee is given, receiver first for a method. */
    args: readonly Term[];
    /** A receiver that was inferred once already, where a first argument goes. */
    receiver?: Ty;
    /** The lens arguments, by position, set up before anything else is checked. */
    lenses: Map<number, LensArgument>;
};

/** What the type of the callee says, read before the arguments are unified with it. */
type Callee = {
    type: Ty;
    /** How many temporaries there were before the callee was checked. */
    held: number;
    signature: Ty;
    own: string[];
    carries: boolean[];
    needNames: Set<string>;
    performsOwn: ReturnType<InferVisitContext['effects']['trace']['names']>;
    performsThrough: boolean[];
};

/** Which definition is called, and what is known of it. */
type Resolved = {
    /** The global named, if the callee names one. */
    global?: string;
    scheme?: Scheme;
    /** The member of this group that is called, if it is one. */
    target?: GroupMember;
    recursive: boolean;
    /** Another member, whose own metadata is not finished. */
    other?: GroupMember;
    accepts: OnceParameters;
    /** For `dup`: the callable copied, and what it was known to call once. */
    copy?: Binding;
    copiedOnce: OnceParameters;
    /** The function type the arguments are matched with. */
    parameters?: Ty;
};

/** What the call turns out to be: its result, and what that result says about the call. */
type Outcome = {
    read: Ty;
    write: Ty;
    replaceable: Ty;
    resultMode: Ty;
    resultLensMode: Ty;
    thrown: Ty;
    performed: number;
    resultEffects: number;
    /** Filled as lens arguments turn out to move. */
    moved: number[];
};

export function call(ctx: InferVisitContext, n: Application, env: Env, lensResult: boolean): View {
    // A member that a `where` clause selects may say what the receiver is.
    ctx.solveMethods();
    const selected = selectMethod(ctx, n, env);
    const lenses = setUpLenses(ctx, n, selected.args, env);
    const { node, receiver } = chooseCallee(ctx, n, env, selected);
    const site: Site = { n, env, lensResult, node, args: selected.args, receiver, lenses };
    const callee = readCallee(ctx, site);
    markMovableLenses(ctx, site, callee.signature);
    if (node.type === 'id') ctx.ownership.consumingUses.add(ctx.builder.node(node));
    const resolved = resolveTarget(ctx, site, callee.signature);
    const { args, passedTypes } = checkArguments(ctx, site, callee, resolved);
    // The callee has them all now.
    ctx.ownership.temporaries.length = callee.held;
    checkLensConflicts(ctx, site);
    const outcome = callType(ctx, site, callee, resolved, args, passedTypes);
    unifyCallee(ctx, site, callee, resolved, outcome);
    // The arguments may have said which members the callee's `where` clause selects.
    ctx.solveMethods();
    recordEffects(ctx, site, callee, resolved, outcome, passedTypes);
    recordThrows(ctx, site, callee, resolved, outcome, passedTypes);
    const { what, borrowed, restore, release } = settleLenses(
        ctx,
        site,
        outcome,
        outcome.used.released,
    );
    constrainModes(ctx, site, resolved, outcome, args);
    if (!lensResult) {
        restore();
        // A callee that throws leaves its lenses as one that returns does.
        ctx.effects.throwPoint(outcome.thrown, n.loc, what);
        const { copy, copiedOnce } = resolved;
        if (copy && !copy.path.length) {
            copy.root.callsOnce = copiedOnce;
            ctx.ownership.callsOnce.set(n, copiedOnce);
        }
        return { read: outcome.read, put: () => {}, targets: [] };
    }
    // A callee that throws gives no lens, so what it borrows is still to be put back.
    ctx.effects.throwPoint(outcome.thrown, n.loc, what);
    // The result does not keep these borrowed: they end here, before anyone has it.
    release();
    return lensView(ctx, site, resolved, outcome, borrowed, restore);
}

/**
 * A direct dot call may select a visible member of a known nominal receiver. The receiver
 * then goes first, as it does in the qualified call, and everything else is the ordinary
 * call path.
 */
function selectMethod(
    ctx: InferVisitContext,
    n: Application,
    env: Env,
): {
    node: Linear;
    args: readonly Term[];
    /** A receiver whose type is known only once it is inferred, so after lens setup. */
    pending?: Linear;
    /** Whether the callee takes a lens on the receiver. */
    lens?: boolean;
} {
    let lens = false;
    let node = n.fn;
    let args: readonly Term[] = n.args;
    let pending: Linear | undefined;
    const candidate = n.method && n.fn.type === 'field' ? n.fn : undefined;
    if (candidate) {
        const place = n.method?.lensPlace ?? receiverPlace(n);
        const placeType = place && placeReceiverType(ctx, place, env);
        if (placeType !== undefined) {
            const { name, loc } = n.method!;
            const owner = nominalOwner(ctx, placeType);
            const required = ctx.constrainedCallee(placeType, name, loc, env, place);
            if (required) {
                node = required.callee;
                lens = required.lens;
                args = [
                    required.lens ? { type: 'lens', lens: place! } : candidate.target,
                    ...n.args,
                ];
            } else if (owner !== undefined && env.get(`${owner}.${name}`)?.scheme !== undefined) {
                const selected = methodCallee(ctx, owner, name, loc, env);
                node = selected.node;
                lens = selected.lens;
                args = [
                    selected.lens ? { type: 'lens', lens: place! } : candidate.target,
                    ...n.args,
                ];
            } else if (owner !== undefined) {
                if (!ctx.ownership.isWrappedRecord(ctx.solver.shape(placeType)))
                    // A nominal type that is not a record has no field to fall back to.
                    methodCallee(ctx, owner, n.method!.name, n.method!.loc, env);
            }
        } else {
            // A temporary or chained receiver is evaluated once, in first-argument place.
            pending = candidate.target;
            args = [candidate.target, ...n.args];
        }
    }
    return { node, args, pending, lens };
}

/**
 * Match decomposition: lenses are set up before the callee and the ordinary arguments,
 * wherever they are written, in the order they are written.
 */
function setUpLenses(
    ctx: InferVisitContext,
    n: Application,
    args: readonly Term[],
    env: Env,
): Map<number, LensArgument> {
    const lenses = new Map<number, LensArgument>();
    args.forEach((a, i) => {
        if (a.type !== 'lens') return;
        const view = ctx.lens(a.lens, env);
        for (const earlier of lenses.values())
            ctx.disjoint(view.targets, n.loc, earlier.view.targets);
        const effects = freshEffect();
        const end: Pending<Root> = { what: 'a lens argument', effects };
        ctx.effects.pending.push(end);
        lenses.set(i, {
            effects,
            source: a.lens,
            view,
            revisions: view.targets.map((b) => ctx.ownership.revision(b)),
            replacement: ctx.solver.fresh(),
            lensMode: ctx.solver.fresh(),
            end,
        });
    });
    return lenses;
}

/** A temporary receiver is inferred now, and says which member is called. */
function chooseCallee(
    ctx: InferVisitContext,
    n: Application,
    env: Env,
    selected: { node: Linear; pending?: Linear; lens?: boolean },
): { node: Linear; receiver?: Ty } {
    let node = selected.node;
    let receiver: Ty | undefined;
    if (selected.pending) {
        receiver = ctx.linear(selected.pending, env);
        const { name, loc } = n.method!;
        const owner = nominalOwner(ctx, receiver);
        const required = ctx.constrainedCallee(receiver, name, loc, env);
        if (!required && owner === undefined) methodReceiver(ctx, receiver, name, loc);
        const chosen = required ? undefined : methodCallee(ctx, owner!, name, loc, env);
        if (required?.lens || chosen?.lens) {
            const error = new TypeDiagnostic(
                'method-receiver',
                loc,
                `\`.${name}\` takes a lens on its receiver, so the receiver must be a variable, field or index place`,
            );
            error.help.push('bind the receiver to a name first, and call the method on that');
            throw error;
        }
        node = required?.callee ?? chosen!.node;
    }
    if (node !== n.fn)
        ctx.builder.methodCalls.push({
            node: ctx.builder.node(n),
            callee: ctx.builder.node(node),
            ...(selected.lens ? { lens: true as const } : {}),
        });
    ctx.callee = node;
    return { node, receiver };
}

/** Check the callee, and read what its type says before the arguments are unified with it. */
function readCallee(ctx: InferVisitContext, site: Site): Callee {
    const { node, args } = site;
    const held = ctx.ownership.temporaries.length;
    const type = ctx.linear(node, site.env);
    if (!(node.type === 'id' && ctx.ownership.bindings.get(node)?.scheme))
        ctx.ownership.hold(node, type);
    const signature = ctx.solver.prune(type);
    // Calling a function takes its lenses as it does, not as another use of it might.
    if (signature.tag === 'fn')
        for (const position of [...signature.args, signature.result])
            if (position.tag === 'flow') ctx.solver.settleOpenLens(position, site.n.loc);
    // Read before the arguments are unified with the parameters.
    const own = ctx.listedCases(signature.tag === 'fn' ? signature.throws : undefined);
    const known = ctx.group.byName.has((node as { text?: string }).text ?? '')
        ? undefined
        : signature;
    const carries = parametersThatThrow(ctx, known, args.length);
    const needNames = ctx.neededNames(signature);
    const performsOwn =
        signature.tag === 'fn'
            ? ctx.effects.trace.names(ctx.solver.effects, [signature.effects])
            : [];
    const performsThrough = parametersThatPerform(ctx, known, args.length);
    return { type, held, signature, own, carries, needNames, performsOwn, performsThrough };
}

/** A lens that the callee takes owned (`own ~`) leaves its holder. */
function markMovableLenses(ctx: InferVisitContext, site: Site, signature: Ty): void {
    for (const [i, { source, view }] of site.lenses) {
        const parameter = signature.tag === 'fn' ? signature.args[i] : undefined;
        if (parameter?.tag !== 'flow' || ctx.solver.lensMode(parameter.lensMode) !== 'own')
            continue;
        for (const { view: part } of movedParts(source, view))
            if (part.holder) ctx.ownership.movable(part.holder, site.n.loc);
    }
}

/** Which definition the callee names, and what is known of what it takes. */
function resolveTarget(ctx: InferVisitContext, site: Site, signature: Ty): Resolved {
    const { n, env, node, lenses } = site;
    const global =
        node.type === 'id' && ctx.ownership.bindings.get(node)?.scheme ? node.text : undefined;
    const target = global === undefined ? undefined : ctx.group.byName.get(global);
    const recursive = !!target;
    /** Another member, whose own metadata is not finished. */
    const other = target && target !== ctx ? target : undefined;
    const scheme = global === undefined ? undefined : ctx.ownership.bindings.get(node)?.scheme;
    const accepts = ctx.ownership.callsOnce.get(node);
    // A copy of a callable has the same callback contract as its source.
    const copied = global === 'dup' ? lenses.get(0)?.source : undefined;
    const copy = copied?.type === 'id' ? ctx.lookup(env, copied.text, n.loc) : undefined;
    const copiedOnce = copy && !copy.path.length ? copy.root.callsOnce : undefined;
    // A call of the definition itself sees only a variable, but its signature says more.
    // An unsigned member of a larger group still has its shape.
    const parameters = target
        ? (target.signature ?? (ctx.group.mutual ? signature : undefined))
        : signature;
    return {
        global,
        scheme,
        target,
        recursive,
        other,
        accepts,
        copy,
        copiedOnce,
        parameters,
    };
}

/** Check each argument against what the callee takes, and say what each is passed as. */
function checkArguments(
    ctx: InferVisitContext,
    site: Site,
    callee: Callee,
    resolved: Resolved,
): { args: FlowTy[]; passedTypes: Ty[] } {
    const { parameters } = resolved;
    const matcher = new Matcher(ctx.solver, () => true),
        passedTypes: Ty[] = [];
    /** What the channel being sent on carries, as far as it is known. */
    const channel: { carriedBy?: Ty } = {};
    const wanted = (i: number): Hint => {
        if (parameters?.tag !== 'fn') return undefined;
        passedTypes.forEach((t, j) => {
            const parameter = valueOf(parameters.args[j]);
            if (parameter && t) matcher.learn(parameter, t);
        });
        const parameter = valueOf(parameters.args[i]);
        return parameter && matcher.fill(parameter);
    };
    const args = site.args.map((a, i) => {
        if (a.type === 'lens') {
            const { view, replacement, lensMode, effects } = site.lenses.get(i)!;
            passedTypes[i] = view.read;
            // A lens that does less fits where one that may do more is expected.
            const passed = freshEffect();
            ctx.solver.effects.include(effects, passed, a.lens.loc);
            // What the callee takes there: its signature, else what its type already says.
            const shape = resolved.parameters ?? ctx.solver.prune(callee.signature);
            const expected = shape.tag === 'fn' ? shape.args[i] : undefined;
            return lensArgument(ctx.solver, expected, {
                read: view.read,
                replacement,
                replaceable: view.replaceable,
                lensMode,
                effects: passed,
                readOnly: !!view.readOnly,
                loc: a.lens.loc,
                refuse: (mode) => refuseWritableParameter(ctx, site, resolved, a.lens, view, mode),
            });
        }
        // A temporary receiver was inferred once already, where a first argument goes.
        const value = i === 0 && site.receiver ? site.receiver : ctx.linear(a, site.env, wanted(i));
        const passed = fitArgument(ctx, site, callee, resolved, a, i, value, passedTypes, channel);
        return plain(passed, ctx.solver.freshMode());
    });
    return { args, passedTypes };
}

/** A read-only lens cannot go where the callee may write through it, or take it over. */
function refuseWritableParameter(
    ctx: InferVisitContext,
    site: Site,
    resolved: Resolved,
    source: Lens,
    view: View,
    mode: 'write' | 'own',
): void {
    if (picksPart(calleeIdentity(ctx, site, resolved).definition)) return;
    const shared = unwritable(view.readOnly!, source.loc);
    if (shared) throw shared;
    const { node } = site;
    const callee = node.type === 'id' || node.type === 'op' ? `\`${node.text}\`` : 'this function';
    const written = lensName(source);
    const parameter = view.readOnly!.derived
        ? 'the lens it comes from'
        : `\`${view.readOnly!.name}\``;
    ctx.error(
        'lens-access-mismatch',
        source.loc,
        `\`${written}\` is read-only (\`~\`), but ${callee} takes this lens as ${
            mode === 'own' ? 'an `own ~`' : 'a `mut ~`'
        } one, which it may ${mode === 'own' ? 'end or write' : 'write'} through. Declare ${parameter} \`mut ~\`${
            mode === 'own' ? '' : ', or take a read-only lens (`~`) in the callee'
        }`,
    );
}

/** What the plain argument `a`, at `i` and of type `value`, is passed as. */
function fitArgument(
    ctx: InferVisitContext,
    site: Site,
    callee: Callee,
    resolved: Resolved,
    a: Linear,
    i: number,
    value: Ty,
    passedTypes: Ty[],
    channel: { carriedBy?: Ty },
): Ty {
    const { global, scheme, target, accepts, parameters } = resolved;
    const expected = parameters?.tag === 'fn' ? parameters.args[i] : undefined;
    const callback = expected?.tag === 'plain' ? ctx.solver.prune(expected.value) : undefined;
    const actual = ctx.solver.prune(value);
    let supplied = value;
    if (
        accepts?.includes(i) &&
        callback?.tag === 'fn' &&
        !callback.needs &&
        actual.tag === 'fn' &&
        actual.needs
    ) {
        supplied = deferNeeds(ctx, site.n, a, value, actual);
    }
    passedTypes[i] = supplied;
    if (global === 'chanSend' && i === 0) {
        const sending = ctx.solver.prune(value);
        if (sending.tag === 'con' && sending.name === CHANNEL) channel.carriedBy = sending.args[0];
    }
    if (accepts?.includes(i) && a.type === 'id')
        ctx.ownership.consumingUses.add(ctx.builder.node(a));
    const forwarded =
        target && ctx.group.mutual ? forwardTo(ctx, target, i, callee.type, value, a) : undefined;
    const passed =
        forwarded ??
        ctx.fitting(global, scheme, () => {
            recheckArgument(ctx, callee.type, i, supplied, accepts, a);
            return global === 'chanSend' && i === 1
                ? sent(ctx, value, channel.carriedBy)
                : argumentType(ctx, callee.type, i, supplied, accepts, a);
        });
    ctx.ownership.hold(a, value);
    return passed;
}

/**
 * Resolve the row of a callback that the callee calls once after its recursion group is
 * known, while retaining the dependency environment at this particular call site. The
 * callback is passed on without it.
 */
function deferNeeds(
    ctx: InferVisitContext,
    n: Application,
    a: Linear,
    value: Ty,
    actual: Ty & { tag: 'fn' },
): Ty {
    const ambient = ctx.ambient;
    ctx.deferred.push(() => {
        const surrounding = ctx.ambient;
        ctx.ambient = ambient;
        try {
            ctx.bindNeeds(value, n.loc);
        } finally {
            ctx.ambient = surrounding;
        }
    });
    const supplied = rebuildFn(actual, { needs: undefined });
    ctx.builder.supplies.add(ctx.builder.node(a));
    return supplied;
}

/** Lens arguments may not change the owner of an active computed lens. */
function checkLensConflicts(ctx: InferVisitContext, site: Site): void {
    for (const { source, view, revisions } of site.lenses.values())
        if (
            source.type !== 'id' &&
            source.type !== 'field' &&
            source.type !== 'tuple' &&
            view.targets.some((b, i) => ctx.ownership.revision(b) !== revisions[i])
        )
            ctx.error(
                'alias-conflict',
                site.n.loc,
                'Arguments change the owner of an active computed lens',
            );
}

/** The function type the call is, with a result not yet known, and what it throws. */
function callType(
    ctx: InferVisitContext,
    site: Site,
    callee: Callee,
    resolved: Resolved,
    args: FlowTy[],
    passedTypes: Ty[],
): Outcome & { used: Ty & { tag: 'fn' } } {
    const { n, lensResult } = site;
    const { target, recursive } = resolved;
    const read = ctx.solver.fresh(),
        write = ctx.solver.fresh(),
        // Unknown until the callee's result is known (a self-call resolves it from the body).
        replaceable = ctx.solver.fresh(),
        resultMode = ctx.solver.freshMode(),
        resultLensMode = ctx.solver.fresh();
    if (!lensResult && target?.signature?.result.tag === 'plain')
        ctx.seed(read, target.signature.result.value);
    const needed = ctx.calleeNeeds(callee.type, target, n.loc);
    const known = ctx.solver.prune(callee.type);
    // A call of a member throws what that member does.
    const listed = target
        ? target.selfThrows
        : known.tag === 'fn'
          ? (known.throws ?? NO_THROWS)
          : ctx.effects.throws.freshRow(n.loc);
    const thrown = target ? listed : thrownByNative(ctx, site, resolved, listed, passedTypes);
    const performed = freshEffect(),
        resultEffects = freshEffect();
    /** Filled as lens arguments turn out to move. */
    const moved: number[] = [];
    const used = fn(
        args,
        lensResult
            ? flow(read, write, replaceable, resultLensMode, resultEffects)
            : plain(read, resultMode),
        known.tag === 'fn' ? known.capture : undefined,
        needed,
        recursive && known.tag === 'fn' ? known.throws : listed,
        performed,
        // A callee that is not yet known keeps every argument, which fixes its contract.
        known.tag === 'fn' ? known.released : undefined,
    ) as Ty & { tag: 'fn' };
    // A call says nothing about the kind of what it calls.
    if (known.tag === 'fn') ctx.solver.alike(used, known);
    else used.unstated = true;
    return {
        read,
        write,
        replaceable,
        resultMode,
        resultLensMode,
        thrown,
        performed,
        resultEffects,
        moved,
        used,
    };
}

/**
 * What a call that lists `row` throws, given its arguments: they may rule out an error of a
 * native. A native whose operands have no type yet throws a row that is decided once they do.
 */
function thrownByNative(
    ctx: InferVisitContext,
    site: Site,
    resolved: Resolved,
    row: Ty,
    passedTypes: Ty[],
): Ty {
    if (resolved.global === undefined && site.node.type !== 'op') return row;
    const { definition } = calleeIdentity(ctx, site, resolved);
    if (definition === undefined || avoidableError(definition) === undefined) return row;
    const decide = (): Ty => {
        const operands = site.args.map((a, i): NativeOperand => {
            const type = passedTypes[i] && ctx.solver.prune(passedTypes[i]);
            return {
                ...(type?.tag === 'con' ? { type: type.name } : {}),
                ...literalOperand(a),
            };
        });
        const error = ruledOutError(definition, operands);
        return error === undefined
            ? row
            : record(ctx.effects.listed(row).filter(({ name }) => name !== error));
    };
    const known = decide();
    const waits =
        known === row &&
        avoidableError(definition) === 'DivisionByZero' &&
        passedTypes.every((type) => ctx.solver.prune(type).tag === 'meta');
    return waits ? ctx.effects.throws.undecidedRow(site.n.loc, decide) : known;
}

/** The callee is the function that the call is. */
function unifyCallee(
    ctx: InferVisitContext,
    site: Site,
    callee: Callee,
    resolved: Resolved,
    outcome: Outcome & { used: Ty & { tag: 'fn' } },
): void {
    const { n, node } = site;
    const given = ctx.solver.prune(callee.type);
    ctx.fitting(resolved.global, resolved.scheme, () => {
        try {
            ctx.matching(
                (mismatch) => ({
                    ...ctx.explain.callReason(
                        n,
                        callee.type,
                        outcome.used,
                        mismatch,
                        site.args,
                        node,
                    ),
                    help: annotateParameter(ctx, given, mismatch, node),
                }),
                () => ctx.solver.unify(callee.type, outcome.used, n.loc),
            );
        } catch (e) {
            throw miscounted(e, n, given, site.args, node);
        }
    });
    ctx.solver.effects.include(outcome.performed, ctx.effects.performs, n.loc, 'call');
}

/**
 * What to say where a parameter takes any record with some fields, as one with no type that only
 * has its fields read does, and is given a nominal record that has them all.
 */
function annotateParameter(
    ctx: InferVisitContext,
    callee: Ty,
    { path, leaf }: Mismatch,
    node: Linear,
): ((found: string) => string) | undefined {
    const [step, ...inner] = path;
    if (step?.kind !== 'parameter' || callee.tag !== 'fn') return undefined;
    // A callback says what it takes and gives in a place of its own.
    if (inner.some(({ kind }) => ['parameter', 'result', 'dependency'].includes(kind)))
        return undefined;
    const [wanted, given] = leaf.map((t) => ctx.solver.prune(t));
    if (wanted!.tag !== 'record' || given!.tag !== 'con') return undefined;
    if (!wanted!.rest || ctx.solver.prune(wanted!.rest).tag !== 'meta') return undefined;
    const backing = ctx.nominal.nominalRecord(given!.name)?.backing;
    if (backing?.tag !== 'record') return undefined;
    const has = new Set(backing.fields.map((f) => f.name));
    if (!wanted!.fields.every((f) => has.has(f.name))) return undefined;
    const parameter = callee.args[step.index]!;
    const mode = parameter.tag === 'flow' ? ctx.solver.lensMode(parameter.lensMode) : undefined;
    const lens =
        mode === undefined ? '' : mode === 'read' ? '~' : mode === 'own' ? 'own ~' : 'mut ~';
    const name = node.type === 'id' ? `\`${node.text}\`` : 'the function';
    return (found) =>
        `annotate parameter ${step.index + 1} of ${name} as \`${lens}${found}\`; as it is, it takes only plain records`;
}

/** The name the callee is known by, and the definition it comes from. */
function calleeIdentity(
    ctx: InferVisitContext,
    site: Site,
    resolved: Resolved,
): { name?: string; definition?: string } {
    const { node } = site;
    // An operator is spelled by its `op` node, which names a builtin intrinsic
    // (`/` is `native//`), so it resolves the same way a named callee does.
    const name =
        resolved.global ?? (node.type === 'id' || node.type === 'op' ? node.text : undefined);
    const definition =
        resolved.target?.builder.context.id ??
        ctx.calleeDefinitions.get(node) ??
        (name ? ctx.options.definitions?.get(name) : undefined);
    return { name, definition };
}

/** What the call performs, and which functions it hands the callee that may perform it. */
function recordEffects(
    ctx: InferVisitContext,
    site: Site,
    callee: Callee,
    resolved: Resolved,
    outcome: Outcome,
    passedTypes: Ty[],
): void {
    const { n, node, args, lensResult } = site;
    const { global, target } = resolved;
    const dependency = dependencyRoot(node);
    const { name, definition } = calleeIdentity(ctx, site, resolved);
    // A value of this body, such as a closure written here.
    const local = !dependency && !global && !target && node.type !== 'op';
    const passed: { value: FunctionValue; dependency?: string }[] = [];
    const needed = new Set(ctx.neededNames(callee.signature));
    args.forEach((a, i) => {
        if (a.type === 'lens' || !callee.performsThrough[i]) return;
        for (const value of ctx.effectValues(a, passedTypes[i])) passed.push({ value });
        for (const need of ctx.neededNames(passedTypes[i]!)) needed.add(need);
    });
    for (const need of dependency ? [dependency.name] : needed)
        for (const value of ctx.effects.injectedEffects.get(need) ?? [])
            passed.push({ value, dependency: need });
    const written = name ?? dependency?.written;
    ctx.effects.trace.record(ctx.effects.performs, {
        kind: 'call',
        moved: outcome.moved,
        loc: n.loc,
        performs: outcome.performed,
        ...(written ? { callee: { name: written, ...(local ? {} : { definition }) } } : {}),
        own: callee.performsOwn,
        passed,
        ...(dependency ? { direct: true as const } : {}),
        ...(local ? { local: true as const } : {}),
    });
    if (lensResult)
        ctx.effects.trace.lens(outcome.resultEffects, {
            kind: 'producer',
            name: written ?? 'a function',
            ...(local || !definition ? {} : { definition }),
        });
}

/** What the call throws, and which functions it hands the callee that may throw it. */
function recordThrows(
    ctx: InferVisitContext,
    site: Site,
    callee: Callee,
    resolved: Resolved,
    outcome: Outcome,
    passedTypes: Ty[],
): void {
    const { n, node, args } = site;
    const { thrown } = outcome;
    const { name, definition } = calleeIdentity(ctx, site, resolved);
    const dependency = dependencyRoot(node);
    const passed: Passed[] = [];
    const { needNames } = callee;
    if (!ctx.effects.neverThrows(thrown)) {
        args.forEach((a, i) => {
            if (a.type === 'lens' || !callee.carries[i]) return;
            for (const value of ctx.passedValues(a, passedTypes[i])) passed.push({ value });
            for (const need of ctx.neededNames(passedTypes[i]!)) needNames.add(need);
        });
        for (const need of dependency ? [dependency.name] : needNames)
            for (const value of ctx.injected.get(need) ?? [])
                passed.push({ value, dependency: need });
    }
    const written = name ?? dependency?.written;
    ctx.effects.throws.include(ctx.sink, thrown, n.loc, {
        kind: 'call',
        ...(written ? { callee: { name: written, definition } } : {}),
        own: callee.own,
        ...(passed.length ? { passed } : {}),
        ...(dependency ? { direct: true as const } : {}),
    });
}

/**
 * Lenses the callee says nothing of are borrowed. A moved lens is the callee's now; the others
 * end like nested scopes, the last one set up restored first. Those in `released` end when the
 * call returns; the others, which `borrowed` is, end with a lens result.
 */
function settleLenses(
    ctx: InferVisitContext,
    site: Site,
    outcome: Outcome,
    released: readonly number[] | undefined,
): { what: string; borrowed: LensArgument[]; restore: () => void; release: () => void } {
    const { n, node, lenses, lensResult } = site;
    const what = node.type === 'id' || node.type === 'op' ? `\`${node.text}\`` : 'this call';
    // A callee that says nothing borrows, and may write. A read-only lens has said that it
    // may not: see `lensArgument`.
    for (const { lensMode } of lenses.values())
        if (ctx.solver.lensMode(lensMode) === 'unknown')
            ctx.solver.unify(lensMode, WRITE_LENS, n.loc);
    const borrowed: LensArgument[] = [],
        early: LensArgument[] = [];
    for (const [index, argument] of lenses)
        if (ctx.solver.lensMode(argument.lensMode) === 'own') {
            outcome.moved.push(argument.effects);
            ctx.effects.watch(argument.end, () => moveLens(ctx, n, argument));
        } else (released?.includes(index) ? early : borrowed).push(argument);
    if (lensResult && ctx.solver.lensMode(outcome.resultLensMode) === 'unknown') {
        const mode = calledResultMode(
            [...borrowed, ...early].map((l) => l.lensMode),
            ctx.solver,
        );
        ctx.solver.unify(outcome.resultLensMode, mode, n.loc);
        if (ctx.solver.lensMode(mode) === 'read') ctx.solver.readOnlyFlow(outcome, n.loc);
    }
    // Lenses end like nested scopes: the last one set up is restored first.
    const ending = (ended: LensArgument[]) => () =>
        [...ended]
            .reverse()
            .forEach((l) =>
                ctx.effects.watch(l.end, () =>
                    ctx.effects.endLens(l.effects, () => l.view.put(l.replacement), n.loc),
                ),
            );
    return { what, borrowed, restore: ending(borrowed), release: ending(early) };
}

/** The mode of the result, and what the modes of the arguments say of what they go to. */
function constrainModes(
    ctx: InferVisitContext,
    site: Site,
    resolved: Resolved,
    outcome: Outcome,
    args: FlowTy[],
): void {
    const { n } = site;
    const { other } = resolved;
    // What a member's signature publishes as shared, its callers in the group get so too.
    const published =
        other?.signature?.result.tag === 'plain' &&
        ctx.solver.modeOf(other.signature.result.mode) === 'shared';
    ctx.ownership.resultModes.set(
        n,
        (n as { share?: boolean }).share || published ? SHARED : outcome.resultMode,
    );
    site.args.forEach((a, i) => {
        const param = args[i]!;
        if (a.type === 'lens' || param.tag !== 'plain') return;
        const argument = ctx.solver.modeOf(ctx.ownership.modeOf(a));
        if (argument === 'shared' && ctx.solver.ownership(param) === 'unknown')
            // A shared argument can only go to a position that reads: settle an open one.
            ctx.solver.unifyMode(param.mode, SHARED, a.loc);
        if (ctx.solver.ownership(param) === 'owned')
            ctx.requireOwned(
                a,
                a.loc,
                'A plain (shared) value cannot go where a `mut` one is expected; `dup(x)` it first',
                param.value,
            );
    });
}

/** The lens a call that returns one gives: what it borrowed is put back when it is. */
function lensView(
    ctx: InferVisitContext,
    site: Site,
    resolved: Resolved,
    outcome: Outcome,
    borrowed: LensArgument[],
    restore: () => void,
): View {
    const { n } = site;
    const says =
        ctx.solver.lensMode(outcome.resultLensMode) !== 'read' &&
        !picksPart(calleeIdentity(ctx, site, resolved).definition);
    // A moved lens is the callee's now, so the result does not hang off the caller's storage.
    return {
        read: outcome.read,
        targets: borrowed.flatMap((l) => l.view.targets),
        holds: borrowed.flatMap((l) => holdsOf(l.view)),
        provenance: borrowed.flatMap((l) => l.view.provenance ?? l.view.targets),
        replaceable: outcome.replaceable,
        lensMode: outcome.resultLensMode,
        // A function that gives a writable lens cannot have taken it from a lens it only
        // reads, so what else the call borrows says nothing of it.
        ...(says ? { readOnly: null } : {}),
        put: (t) => {
            ctx.solver.unify(outcome.write, t, n.loc);
            // The callee's cleanup runs here.
            ctx.effects.performsEnd(outcome.resultEffects, n.loc);
            restore();
        },
    };
}
/**
 * Argument `index` of a call to a member. Whether the member calls a closure exactly
 * once is not known until every body is, so a name passed on is noted, and what a
 * restricted closure is passed as is returned: one that leaves the parameter's kind to
 * the member, which is then required to take it.
 */
function forwardTo(
    ctx: InferVisitContext,
    target: GroupMember,
    index: number,
    callee: Ty,
    value: Ty,
    node: Linear,
): Ty | undefined {
    if (node.type === 'id') ctx.forwards.set(ctx.builder.node(node), { target, index });
    const argument = ctx.solver.prune(value),
        known = ctx.solver.prune(callee);
    if (argument.tag !== 'fn' || !argument.capture || argument.open) return undefined;
    const parameter = known.tag === 'fn' ? valueOf(known.args[index]) : undefined;
    const expected = parameter && ctx.solver.prune(parameter);
    // A parameter typed to take it needs nothing shown of the body that has it.
    if (expected?.tag === 'fn') {
        if (expected.capture === 'linear' || expected.open) return undefined;
        if (argument.capture === expected.capture) return undefined;
    } else if (expected && expected.tag !== 'meta') return undefined;
    ctx.group.restricted.push({
        target,
        index,
        node,
        capture: argument.capture,
    });
    const passed = rebuildFn(argument, {
        capture: expected?.tag === 'fn' ? expected.capture : undefined,
    }) as Ty & { tag: 'fn' };
    if (expected?.tag !== 'fn') passed.unstated = true;
    return passed;
}
/** The lenses that move when `view` does: itself, or what it is built from. */
function movedParts(source: Lens, view: View): { source: Lens; view: View }[] {
    return view.parts
        ? view.parts.flatMap((part) => movedParts(part.source, part.view))
        : [{ source, view }];
}
function moveLens(
    ctx: InferVisitContext,
    n: Linear | Lens,
    { source, view, replacement, effects }: LensArgument,
): void {
    const loc = (n as { loc: number }).loc;
    const parts = movedParts(source, view);
    for (const part of parts) {
        const { lensMode, holder } = part.view;
        if (!lensMode || ctx.solver.lensMode(lensMode) !== 'own')
            ctx.error(
                'borrowed-lens-move',
                part.view === view ? loc : part.source.loc,
                'This lens is borrowed, so it cannot move into an `own ~` parameter. A lens is owned when it comes from a function that borrows no lens, or is itself an `own ~` parameter',
            );
        if (holder) ctx.ownership.movable(holder, loc);
    }
    // Its new holder ends it, so nothing here performs what that does.
    ctx.effects.under(effects, () => view.put(replacement));
    for (const part of parts) {
        const { holder } = part.view;
        if (!holder) continue;
        ctx.solver.effects.include(holder.root.ownedLens!.effects, effects, loc);
        holder.root.moved = true;
        holder.root.movedAt = ctx.solver.at;
        ctx.builder.lensMoves.push({
            node: ctx.builder.node(part.source),
            binding: holder.id!,
        });
    }
}
/**
 * What goes onto a channel carrying `expected`. Sending does not decide what kind of
 * function the channel carries: one of any kind may go where it is must-call.
 */
function sent(ctx: InferVisitContext, value: Ty, expected: Ty | undefined): Ty {
    const t = ctx.solver.prune(value),
        e = expected && ctx.solver.prune(expected);
    if (t.tag === 'fn') {
        if (t.open) return value;
        if (e?.tag === 'fn' && !e.open) return fitKind(ctx, t, e);
        const copy = rebuildFn(t, { capture: 'linear' }) as Ty & { tag: 'fn' };
        if (!e || e.tag !== 'fn') {
            ctx.solver.openKind(copy, kindRank(t.capture));
            return copy;
        }
        e.open!.floor = Math.max(e.open!.floor, kindRank(t.capture));
        return ctx.solver.alike(copy, e);
    }
    return withParts(ctx, value, e, (v, w) => sent(ctx, v, w));
}
/**
 * A function that restricts its holder less than the expected kind may go there: it can
 * always be held to more.
 */
export function fitKind(ctx: InferVisitContext, value: Ty, expected: Ty | undefined): Ty {
    const t = ctx.solver.prune(value),
        e = expected && ctx.solver.prune(expected);
    if (t.tag === 'fn')
        return e?.tag === 'fn' && !t.open && !e.open && kindRank(t.capture) < kindRank(e.capture)
            ? rebuildFn(t, { capture: e.capture })
            : value;
    return e ? withParts(ctx, value, e, (v, w) => fitKind(ctx, v, w)) : value;
}
/** `value` with each part replaced, alongside the matching part of `expected`. */
function withParts(
    ctx: InferVisitContext,
    value: Ty,
    expected: Ty | undefined,
    part: (value: Ty, expected: Ty | undefined) => Ty,
): Ty {
    const t = ctx.solver.prune(value),
        e = expected;
    let changed = false;
    const each = (v: Ty, w: Ty | undefined) => {
        const next = part(v, w);
        if (next !== v) changed = true;
        return next;
    };
    let result = value;
    if (t.tag === 'tuple') {
        const items = t.items.map((v, i) => each(v, e?.tag === 'tuple' ? e.items[i] : undefined));
        result = tuple(...items);
    } else if (t.tag === 'record') {
        const fields = t.fields.map((f) => ({
            name: f.name,
            type: each(
                f.type,
                e?.tag === 'record' ? e.fields.find((g) => g.name === f.name)?.type : undefined,
            ),
        }));
        result = record(fields, t.rest);
    } else if (t.tag === 'union') {
        result = union(each(t.row, e?.tag === 'union' ? e.row : undefined));
    } else if (t.tag === 'con' && t.name !== CHANNEL) {
        const args = t.args.map((v, i) => each(v, e?.tag === 'con' ? e.args[i] : undefined));
        result = con(t.name, ...args);
    }
    return changed ? result : value;
}
export function recheckArgument(
    ctx: InferVisitContext,
    callee: Ty,
    index: number,
    value: Ty,
    accepts: OnceParameters,
    node: Linear,
): void {
    const known = ctx.solver.prune(callee);
    if (known.tag !== 'fn' || accepts?.includes(index)) return;
    const parameter = known.args[index];
    if (parameter?.tag !== 'plain') return;
    const expected = ctx.solver.prune(parameter.value);
    if (expected.tag !== 'fn' || expected.capture === 'linear') return;
    // What the parameter takes now: the types may yet change, if one is sent on a channel.
    const taken = expected.capture;
    ctx.deferred.push(() => {
        const argument = ctx.solver.prune(value);
        if (argument.tag === 'fn' && argument.capture && argument.capture !== taken)
            unaccepted(ctx, node, argument.capture);
    });
}
export function unaccepted(ctx: InferVisitContext, node: Linear, capture: Capture): never {
    return ctx.error(
        capture === 'linear' ? 'linear-unconsumed' : 'shared-closure',
        (node as { loc: number }).loc,
        capture === 'linear'
            ? 'This closure must be called exactly once, and the function may drop or reuse it. Take it as a `mut` parameter and call it exactly once on every path'
            : 'This closure captured a `mut` value, so it cannot be shared, and the function may share or reuse it. Take it as a `mut` parameter and call it exactly once on every path',
    );
}
/**
 * Unification keeps restricted closures apart from ordinary ones. One may still go to a
 * function parameter that is known to call it exactly once.
 */
export function argumentType(
    ctx: InferVisitContext,
    callee: Ty,
    index: number,
    value: Ty,
    accepts: OnceParameters,
    node: Linear,
): Ty {
    const argument = ctx.solver.prune(value);
    if (argument.tag !== 'fn') return value;
    const known = ctx.solver.prune(callee);
    if (known.tag !== 'fn') return value;
    const parameter = known.args[index];
    if (parameter?.tag !== 'plain') return value;
    const expected = ctx.solver.prune(parameter.value);
    // A type variable takes the closure as it is; the definition's drop and copy bounds apply.
    if (expected.tag !== 'fn') return value;
    if (argument.open) return value;
    // Defer mode: the value may throw cases the parameter does not list.
    const coerced = ctx.effects.coercedThrows(argument, expected, node);
    const thrown = coerced ?? argument.throws;
    const as = (capture: Capture | undefined) => rebuildFn(argument, { capture, throws: thrown });
    if (expected.open) {
        expected.open.floor = Math.max(expected.open.floor, kindRank(argument.capture));
        return ctx.solver.alike(as(expected.capture), expected);
    }
    if (argument.capture === expected.capture) return coerced ? as(expected.capture) : value;
    // Calling a function once is always allowed, so a less restricted one may go where a
    // more restricted one is expected.
    if (expected.capture === 'linear' || !argument.capture) return as(expected.capture);
    if (!accepts?.includes(index)) unaccepted(ctx, node, argument.capture);
    return as(expected.capture);
}
/**
 * The place a variable or field-path receiver names, without evaluating or consuming it.
 * A receiver that is not a place, such as a call's result, has no type yet.
 */
function placeReceiverType(ctx: InferVisitContext, n: Linear | Lens, env: Env): Ty | undefined {
    if (n.type === 'id') {
        const b = env.get(n.text);
        if (!b || b.scheme) return undefined;
        const read = ctx.ownership.pendingAt(b);
        if (read) return read.type;
        // What a consumed receiver names is not there to select a method on.
        if (!ctx.ownership.available(b))
            ctx.error(
                'use-after-move',
                n.loc,
                'Value has already been consumed',
                ctx.ownership.movedAt(b.root, b.path),
            );
        return ctx.ownership.at(b.root.type, b.path, n.loc);
    }
    if (n.type === 'field') {
        const target = placeReceiverType(ctx, n.target, env);
        if (target === undefined) return undefined;
        return ctx.ownership.at(target, ctx.fieldSteps(target, n.name, n.loc), n.loc);
    }
    if (n.type === 'apply' && isVectorIndexLens(n)) {
        const lens = n.args[1] as Term & { type: 'lens' };
        const vector = placeReceiverType(ctx, lens.lens, env);
        if (vector === undefined) return undefined;
        const shape = ctx.solver.shape(vector);
        return shape.tag === 'con' && shape.name === 'Vector' && shape.args[0]
            ? shape.args[0]
            : undefined;
    }
    return undefined;
}
/**
 * The canonical name of the type whose visible members a dot call may select. Type
 * arguments take no part; a type variable or a structural type has no members to select.
 */
export function nominalOwner(ctx: InferVisitContext, type: Ty): string | undefined {
    const t = ctx.solver.shape(type);
    if (t.tag !== 'con') return undefined;
    const kind = ctx.nominal.typeDefinitions.get(t.name)?.kind;
    // An imported opaque type is abstract here: its representation is hidden, but its
    // public members are still selected by the same canonical identity.
    return kind === 'nominal' || kind === 'abstract' || isBuiltinTypeName(t.name)
        ? t.name
        : undefined;
}
/** The qualified member a dot call selects, refusing one that cannot take a receiver. */
function methodCallee(
    ctx: InferVisitContext,
    owner: string,
    member: string,
    loc: number,
    env: Env,
): { node: Linear; lens: boolean } {
    const qualified = `${owner}.${member}`;
    const scheme = env.get(qualified)?.scheme;
    if (scheme === undefined) {
        ctx.unknownMember(owner, member, loc);
        throw new Error('Unreachable');
    }
    // A member of the group being checked may not have a type yet, but what it is written as
    // still says whether it can take a receiver.
    const body = ctx.solver.prune(scheme.body);
    const within = ctx.group.byName.get(qualified);
    let lens = false;
    if (body.tag !== 'fn' && within?.ast.type === 'fn') {
        const receiver = astReceiver(within.ast.args[0]);
        requireMethodEligibility(within.ast.args.length, receiver, qualified, loc);
        lens = receiver === 'read' || receiver === 'write';
    } else {
        const target = methodTargetFromScheme({ ...scheme, body }, qualified, qualified, loc, true);
        lens = target.lensReceiver === true;
    }
    const definition = within?.builder.context.id ?? ctx.options.definitions?.get(qualified);
    const node: Linear = { type: 'id', text: qualified, loc };
    if (definition !== undefined) ctx.calleeDefinitions.set(node, definition);
    return { node, lens };
}
/** How a member's first parameter, as written by the binding-mode desugar, takes its receiver. */
function astReceiver(
    arg: { pat?: { type?: string }; mut?: boolean; own?: boolean; lensMode?: string } | undefined,
): MethodReceiver | undefined {
    if (!arg) return undefined;
    if (arg.pat?.type !== 'lens') return 'plain';
    if (arg.own || arg.lensMode === 'own') return 'own';
    return arg.lensMode === 'read' || !arg.mut ? 'read' : 'write';
}
/** A temporary receiver whose type is not nominal: there is no field call to fall back to. */
function methodReceiver(ctx: InferVisitContext, type: Ty, name: string, loc: number): never {
    const shown = printType(ctx.solver.resolve(type));
    const error = new TypeDiagnostic(
        'method-receiver',
        loc,
        `The receiver of \`.${name}\` has type \`${shown}\`, which is not a nominal type, so no method is selected`,
    );
    error.help.push('write the qualified member, or bind the receiver to call a record field');
    throw error;
}
/**
 * Which parameters a callee may throw through: those that mention what is left open in
 * its throws row, or that say what they throw. An unknown callee may use any.
 */
function parametersThatThrow(
    ctx: InferVisitContext,
    signature: Ty | undefined,
    count: number,
): boolean[] {
    if (signature?.tag !== 'fn') return new Array(count).fill(true);
    // Most calls: nothing is thrown, so nothing needs to be looked into.
    if (!signature.throws || ctx.effects.neverThrows(signature.throws))
        return new Array(count).fill(false);
    const tail = ctx.effects.throws.tail(signature.throws);
    return Array.from({ length: count }, (_, i) => {
        const parameter = valueOf(signature.args[i]);
        if (!parameter) return true;
        if (tail && ctx.solver.free(parameter).has(tail.id)) return true;
        return ctx.thrownWithin(parameter).length > 0;
    });
}
/** Which parameters of a callee it may perform the effects of. An unknown one may any. */
function parametersThatPerform(
    ctx: InferVisitContext,
    signature: Ty | undefined,
    count: number,
): boolean[] {
    if (signature?.tag !== 'fn') return new Array(count).fill(true);
    const reached = ctx.solver.effects.reach(signature.effects);
    return Array.from({ length: count }, (_, i) => {
        const parameter = valueOf(signature.args[i]);
        return !parameter || ctx.effectsWithin(parameter).some((v) => reached.has(v));
    });
}
