import type { Lens, Linear, Term } from '../../ast.ts';
import type { Capture } from '../../constraints.ts';
import { freshEffect } from '../../../effects.ts';
import type { FunctionValue } from '../../../effect-sightings.ts';
import type { Passed } from '../../../throws.ts';
import type { Pending } from '../../../unwind.ts';
import { Matcher, valueOf, type Hint } from '../../hints.ts';
import { requireMethodEligibility, methodTargetFromScheme } from '../../methods.ts';
import { isBuiltinTypeName } from '../../type-names.ts';
import {
    BORROWED_LENS,
    CHANNEL,
    NO_THROWS,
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
    type Ty,
} from '../../types.ts';
import {
    dependencyRoot,
    type Env,
    type LensArgument,
    type OnceParameters,
    type Root,
    type View,
} from '../context.ts';
import type { GroupMember, InferVisitContext } from './context.ts';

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
export function call(
    ctx: InferVisitContext,
    n: (Linear | Lens) & { type: 'apply' },
    env: Env,
    lensResult: boolean,
): View {
    // A direct dot call may select a visible member of a known nominal receiver. The
    // receiver then goes first, as it does in the qualified call, and everything else is
    // the ordinary call path.
    let calleeNode = n.fn;
    let argsNodes: readonly Term[] = n.args;
    let receiverValue: Ty | undefined;
    const candidate = n.method && n.fn.type === 'field' ? n.fn : undefined;
    /** A receiver whose type is known only once it is inferred, so after lens setup. */
    let pendingReceiver: Linear | undefined;
    if (candidate) {
        const placeType = placeReceiverType(ctx, candidate.target, env);
        if (placeType !== undefined) {
            const owner = nominalOwner(ctx, placeType);
            if (owner !== undefined) {
                const qualified = `${owner}.${n.method!.name}`;
                if (env.get(qualified)?.scheme !== undefined) {
                    calleeNode = methodCallee(ctx, owner, n.method!.name, n.method!.loc, env);
                    argsNodes = [candidate.target, ...n.args];
                } else if (!ctx.ownership.isWrappedRecord(ctx.solver.shape(placeType)))
                    // A nominal type that is not a record has no field to fall back to.
                    methodCallee(ctx, owner, n.method!.name, n.method!.loc, env);
            }
        } else {
            // A temporary or chained receiver is evaluated once, in first-argument place.
            pendingReceiver = candidate.target;
            argsNodes = [candidate.target, ...n.args];
        }
    }
    // Match decomposition: lenses are set up before the callee and the ordinary
    // arguments, wherever they are written, in the order they are written.
    const lenses = new Map<number, LensArgument>();
    argsNodes.forEach((a, i) => {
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
            owned: ctx.solver.fresh(),
            end,
        });
    });
    if (pendingReceiver) {
        receiverValue = ctx.linear(pendingReceiver, env);
        const owner = nominalOwner(ctx, receiverValue);
        if (owner === undefined) methodReceiver(ctx, receiverValue, n.method!.name, n.method!.loc);
        calleeNode = methodCallee(ctx, owner, n.method!.name, n.method!.loc, env);
    }
    if (calleeNode !== n.fn)
        ctx.builder.methodCalls.push({
            node: ctx.builder.node(n),
            callee: ctx.builder.node(calleeNode),
        });
    ctx.callee = calleeNode;
    const held = ctx.ownership.temporaries.length;
    const callee = ctx.linear(calleeNode, env);
    if (!(calleeNode.type === 'id' && ctx.ownership.bindings.get(calleeNode)?.scheme))
        ctx.ownership.hold(calleeNode, callee);
    const signature = ctx.solver.prune(callee);
    // Read before the arguments are unified with the parameters.
    const own = ctx.listedCases(signature.tag === 'fn' ? signature.throws : undefined);
    const carries = parametersThatThrow(
        ctx,
        ctx.group.byName.has((calleeNode as { text?: string }).text ?? '') ? undefined : signature,
        argsNodes.length,
    );
    const needNames = ctx.neededNames(signature);
    const performsOwn =
        signature.tag === 'fn'
            ? ctx.effects.trace.names(ctx.solver.effects, [signature.effects])
            : [];
    const performsThrough = parametersThatPerform(
        ctx,
        ctx.group.byName.has((calleeNode as { text?: string }).text ?? '') ? undefined : signature,
        argsNodes.length,
    );
    for (const [i, { view }] of lenses) {
        const parameter = signature.tag === 'fn' ? signature.args[i] : undefined;
        if (
            view.holder &&
            parameter?.tag === 'flow' &&
            ctx.solver.lensOwnership(parameter.owned) === 'owned'
        )
            ctx.ownership.movable(view.holder, n.loc);
    }
    if (calleeNode.type === 'id') ctx.ownership.consumingUses.add(ctx.builder.node(calleeNode));
    const global =
        calleeNode.type === 'id' && ctx.ownership.bindings.get(calleeNode)?.scheme
            ? calleeNode.text
            : undefined;
    const target = global === undefined ? undefined : ctx.group.byName.get(global);
    const recursive = !!target;
    /** Another member, whose own metadata is not finished. */
    const other = target && target !== ctx ? target : undefined;
    const scheme =
        global === undefined ? undefined : ctx.ownership.bindings.get(calleeNode)?.scheme;
    const accepts = ctx.ownership.callsOnce.get(calleeNode);
    const operation =
        ctx.calleeDefinitions.get(calleeNode) ??
        (calleeNode.type === 'id' ? ctx.options.definitions?.get(calleeNode.text) : undefined);
    const spawning = operation !== undefined && ctx.options.spawnOperations?.has(operation);
    // A copy of a callable has the same callback contract as its source.
    const copied = global === 'dup' ? lenses.get(0)?.source : undefined;
    const copy = copied?.type === 'id' ? ctx.lookup(env, copied.text, n.loc) : undefined;
    const copiedOnce = copy && !copy.path.length ? copy.root.callsOnce : undefined;
    /** What the channel being sent on carries, as far as it is known. */
    let carriedBy: Ty | undefined;
    // A call of the definition itself sees only a variable, but its signature says more.
    // An unsigned member of a larger group still has its shape.
    const parameters = target
        ? (target.signature ?? (ctx.group.mutual ? signature : undefined))
        : signature;
    const matcher = new Matcher(ctx.solver, () => true),
        passedTypes: Ty[] = [];
    const wanted = (i: number): Hint => {
        if (parameters?.tag !== 'fn') return undefined;
        passedTypes.forEach((t, j) => {
            const parameter = valueOf(parameters.args[j]);
            if (parameter && t) matcher.learn(parameter, t);
        });
        const parameter = valueOf(parameters.args[i]);
        return parameter && matcher.fill(parameter);
    };
    const args = argsNodes.map((a, i) => {
        if (a.type === 'lens') {
            const { view, replacement, owned, effects } = lenses.get(i)!;
            passedTypes[i] = view.read;
            // A lens that does less fits where one that may do more is expected.
            const passed = freshEffect();
            ctx.solver.effects.include(effects, passed, a.lens.loc);
            return flow(view.read, replacement, view.replaceable, owned, passed);
        }
        // A temporary receiver was inferred once already, where a first argument goes.
        const value = i === 0 && receiverValue ? receiverValue : ctx.linear(a, env, wanted(i));
        const expected = parameters?.tag === 'fn' ? parameters.args[i] : undefined;
        const callback = expected?.tag === 'plain' ? ctx.solver.prune(expected.value) : undefined;
        const actual = ctx.solver.prune(value);
        if (spawning && i === 0 && actual.tag === 'fn')
            ctx.effects.requireSilentTask(actual.throws ?? NO_THROWS, n.loc);
        let supplied = value;
        if (
            accepts?.includes(i) &&
            callback?.tag === 'fn' &&
            !callback.needs &&
            actual.tag === 'fn' &&
            actual.needs
        ) {
            // Resolve the callback's row after its recursion group is known, while
            // retaining the dependency environment at this particular call site.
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
            supplied = fn(
                actual.args,
                actual.result,
                actual.capture,
                undefined,
                actual.throws,
                actual.effects,
            );
            ctx.builder.supplies.add(ctx.builder.node(a));
        }
        passedTypes[i] = supplied;
        if (global === 'chanSend' && i === 0) {
            const channel = ctx.solver.prune(value);
            if (channel.tag === 'con' && channel.name === CHANNEL) carriedBy = channel.args[0];
        }
        if (accepts?.includes(i) && a.type === 'id')
            ctx.ownership.consumingUses.add(ctx.builder.node(a));
        const forwarded =
            target && ctx.group.mutual ? forwardTo(ctx, target, i, callee, value, a) : undefined;
        const passed =
            forwarded ??
            ctx.fitting(global, scheme, () => {
                recheckArgument(ctx, callee, i, supplied, accepts, a);
                return global === 'chanSend' && i === 1
                    ? sent(ctx, value, carriedBy)
                    : argumentType(ctx, callee, i, supplied, accepts, a);
            });
        ctx.ownership.hold(a, value);
        return plain(passed, ctx.solver.freshMode());
    });
    // The callee has them all now.
    ctx.ownership.temporaries.length = held;
    for (const { source, view, revisions } of lenses.values())
        if (
            source.type !== 'id' &&
            source.type !== 'field' &&
            source.type !== 'tuple' &&
            view.targets.some((b, i) => ctx.ownership.revision(b) !== revisions[i])
        )
            ctx.error(
                'alias-conflict',
                n.loc,
                'Arguments change the owner of an active computed lens',
            );
    const read = ctx.solver.fresh(),
        write = ctx.solver.fresh(),
        // Unknown until the callee's result is known (a self-call resolves it from the body).
        replaceable = ctx.solver.fresh(),
        resultMode = ctx.solver.freshMode(),
        resultOwned = ctx.solver.fresh();
    if (!lensResult && target?.signature?.result.tag === 'plain')
        ctx.seed(read, target.signature.result.value);
    const needed = ctx.calleeNeeds(callee, target, n.loc);
    const known = ctx.solver.prune(callee);
    // A call of a member throws what that member does.
    const thrown = target
        ? target.selfThrows
        : known.tag === 'fn'
          ? (known.throws ?? NO_THROWS)
          : ctx.effects.throws.freshRow(n.loc);
    const performed = freshEffect(),
        resultEffects = freshEffect();
    /** Filled as lens arguments turn out to move. */
    const moved: number[] = [];
    const used = fn(
        args,
        lensResult
            ? flow(read, write, replaceable, resultOwned, resultEffects)
            : plain(read, resultMode),
        known.tag === 'fn' ? known.capture : undefined,
        needed,
        recursive && known.tag === 'fn' ? known.throws : thrown,
        performed,
    ) as Ty & { tag: 'fn' };
    // A call says nothing about the kind of what it calls.
    if (known.tag === 'fn') ctx.solver.alike(used, known);
    else used.unstated = true;
    const given = ctx.solver.prune(callee);
    ctx.fitting(global, scheme, () => {
        try {
            ctx.matching(
                (mismatch) =>
                    ctx.explain.callReason(n, callee, used, mismatch, argsNodes, calleeNode),
                () => ctx.solver.unify(callee, used, n.loc),
            );
        } catch (e) {
            throw miscounted(e, n, given, argsNodes, calleeNode);
        }
    });
    ctx.solver.effects.include(performed, ctx.effects.performs, n.loc, 'call');
    {
        const dependency = dependencyRoot(calleeNode);
        const name =
            global ??
            (calleeNode.type === 'id' || calleeNode.type === 'op' ? calleeNode.text : undefined);
        const definition =
            target?.builder.context.id ??
            ctx.calleeDefinitions.get(calleeNode) ??
            (name ? ctx.options.definitions?.get(name) : undefined);
        // A value of this body, such as a closure written here.
        const local = !dependency && !global && !target && calleeNode.type !== 'op';
        const passed: { value: FunctionValue; dependency?: string }[] = [];
        const needed = new Set(ctx.neededNames(signature));
        argsNodes.forEach((a, i) => {
            if (a.type === 'lens' || !performsThrough[i]) return;
            for (const value of ctx.effectValues(a, passedTypes[i])) passed.push({ value });
            for (const need of ctx.neededNames(passedTypes[i]!)) needed.add(need);
        });
        for (const need of dependency ? [dependency.name] : needed)
            for (const value of ctx.effects.injectedEffects.get(need) ?? [])
                passed.push({ value, dependency: need });
        const written = name ?? dependency?.written;
        ctx.effects.trace.record(ctx.effects.performs, {
            kind: 'call',
            moved,
            loc: n.loc,
            performs: performed,
            ...(written ? { callee: { name: written, ...(local ? {} : { definition }) } } : {}),
            own: performsOwn,
            passed,
            ...(dependency ? { direct: true as const } : {}),
            ...(local ? { local: true as const } : {}),
        });
        if (lensResult)
            ctx.effects.trace.lens(resultEffects, {
                kind: 'producer',
                name: written ?? 'a function',
                ...(local || !definition ? {} : { definition }),
            });
    }
    // A detached call's spawn effect comes only from the selected platform's checked
    // operation (its generated wrapper); inference never introduces one by name.
    if ((n as { detached?: boolean }).detached) {
        if (other) ctx.group.silentTasks.push(() => ctx.effects.requireSilentTask(thrown, n.loc));
        else ctx.effects.requireSilentTask(thrown, n.loc);
    } else {
        // An operator is spelled by its `op` node, which names a builtin intrinsic
        // (`/` is `native//`), so it resolves the same way a named callee does.
        const name =
            global ??
            (calleeNode.type === 'id' || calleeNode.type === 'op' ? calleeNode.text : undefined);
        const definition =
            target?.builder.context.id ??
            ctx.calleeDefinitions.get(calleeNode) ??
            (name ? ctx.options.definitions?.get(name) : undefined);
        const dependency = dependencyRoot(calleeNode);
        const passed: Passed[] = [];
        if (!ctx.effects.neverThrows(thrown)) {
            argsNodes.forEach((a, i) => {
                if (a.type === 'lens' || !carries[i]) return;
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
            own,
            ...(passed.length ? { passed } : {}),
            ...(dependency ? { direct: true as const } : {}),
        });
    }
    const what =
        calleeNode.type === 'id' || calleeNode.type === 'op'
            ? `\`${calleeNode.text}\``
            : 'this call';
    // A callee that says nothing borrows.
    for (const flag of [
        ...[...lenses.values()].map((l) => l.owned),
        ...(lensResult ? [resultOwned] : []),
    ])
        if (ctx.solver.lensOwnership(flag) === 'unknown')
            ctx.solver.unify(flag, BORROWED_LENS, n.loc);
    const borrowed: LensArgument[] = [];
    for (const argument of lenses.values())
        if (ctx.solver.lensOwnership(argument.owned) === 'owned') {
            moved.push(argument.effects);
            ctx.effects.watch(argument.end, () => moveLens(ctx, n, argument));
        } else borrowed.push(argument);
    // Lenses end like nested scopes: the last one set up is restored first.
    const restore = () =>
        [...borrowed]
            .reverse()
            .forEach((l) =>
                ctx.effects.watch(l.end, () =>
                    ctx.effects.endLens(l.effects, () => l.view.put(l.replacement), n.loc),
                ),
            );
    // What a member's signature publishes as shared, its callers in the group get so too.
    const published =
        other?.signature?.result.tag === 'plain' &&
        ctx.options.linearTypes &&
        ctx.solver.modeOf(other.signature.result.mode) === 'shared';
    ctx.ownership.resultModes.set(
        n,
        (n as { share?: boolean }).share || published ? SHARED : resultMode,
    );
    argsNodes.forEach((a, i) => {
        const param = args[i];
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
            );
    });
    if (!lensResult) {
        restore();
        // A callee that throws leaves its lenses as one that returns does.
        ctx.effects.throwPoint(thrown, n.loc, what);
        if (copy && !copy.path.length) {
            copy.root.callsOnce = copiedOnce;
            ctx.ownership.callsOnce.set(n, copiedOnce);
        }
        return { read, put: () => {}, targets: [] };
    }
    // A callee that throws gives no lens, so what it borrows is still to be put back.
    ctx.effects.throwPoint(thrown, n.loc, what);
    // A moved lens is the callee's now, so the result does not hang off the caller's storage.
    return {
        read,
        targets: borrowed.flatMap((l) => l.view.targets),
        provenance: borrowed.flatMap((l) => l.view.provenance ?? l.view.targets),
        replaceable,
        owned: resultOwned,
        put: (t) => {
            ctx.solver.unify(write, t, n.loc);
            // The callee's cleanup runs here.
            ctx.effects.performsEnd(resultEffects, n.loc);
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
    const passed = fn(
        argument.args,
        argument.result,
        expected?.tag === 'fn' ? expected.capture : undefined,
        argument.needs,
        argument.throws,
        argument.effects,
    ) as Ty & { tag: 'fn' };
    if (expected?.tag !== 'fn') passed.unstated = true;
    return passed;
}
function moveLens(
    ctx: InferVisitContext,
    n: Linear | Lens,
    { source, view, replacement, effects }: LensArgument,
): void {
    const loc = (n as { loc: number }).loc;
    if (!view.owned || ctx.solver.lensOwnership(view.owned) !== 'owned')
        ctx.error(
            'borrowed-lens-move',
            loc,
            'This lens is borrowed, so it cannot move into a `mut ~` parameter. A lens is owned when it comes from a function that borrows no lens, or is itself a `mut ~` parameter',
        );
    if (view.holder) ctx.ownership.movable(view.holder, loc);
    // Its new holder ends it, so nothing here performs what that does.
    ctx.effects.under(effects, () => view.put(replacement));
    if (view.holder) {
        ctx.solver.effects.include(view.holder.root.ownedLens!.effects, effects, loc);
        view.holder.root.moved = true;
        view.holder.root.movedAt = ctx.solver.at;
        ctx.builder.lensMoves.push({
            node: ctx.builder.node(source),
            binding: view.holder.id!,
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
        const copy = fn(t.args, t.result, 'linear', t.needs, t.throws, t.effects) as Ty & {
            tag: 'fn';
        };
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
            ? fn(t.args, t.result, e.capture, t.needs, t.throws, t.effects)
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
    const as = (capture: Capture | undefined) =>
        fn(argument.args, argument.result, capture, argument.needs, thrown, argument.effects);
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
    if (n.type !== 'field') return undefined;
    const target = placeReceiverType(ctx, n.target, env);
    if (target === undefined) return undefined;
    return ctx.ownership.at(target, ctx.fieldSteps(target, n.name, n.loc), n.loc);
}
/**
 * The canonical name of the type whose visible members a dot call may select. Type
 * arguments take no part; a type variable or a structural type has no members to select.
 */
function nominalOwner(ctx: InferVisitContext, type: Ty): string | undefined {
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
): Linear {
    const qualified = `${owner}.${member}`;
    const scheme = env.get(qualified)?.scheme;
    let definition: string | undefined;
    if (scheme !== undefined) {
        // A member of the group being checked may not have a type yet, but what it is
        // written as still says whether it can take a receiver.
        const body = ctx.solver.prune(scheme.body);
        const member = ctx.group.byName.get(qualified);
        if (body.tag !== 'fn' && member?.ast.type === 'fn')
            requireMethodEligibility(
                member.ast.args.length,
                member.ast.args[0]?.pat.type === 'lens',
                qualified,
                loc,
            );
        else methodTargetFromScheme({ ...scheme, body }, qualified, qualified, loc);
        definition = member?.builder.context.id ?? ctx.options.definitions?.get(qualified);
    } else if (ctx.options.methodMember)
        definition = ctx.options.methodMember(owner, member, loc).definition;
    else
        throw new TypeDiagnostic('unknown-member', loc, `\`${owner}\` has no member \`${member}\``);
    const node: Linear = { type: 'id', text: qualified, loc };
    if (definition !== undefined) ctx.calleeDefinitions.set(node, definition);
    return node;
}
/** A temporary receiver whose type is not nominal: there is no field call to fall back to. */
function methodReceiver(ctx: InferVisitContext, type: Ty, name: string, loc: number): never {
    const shown = printType(ctx.solver.resolve(type), undefined, ctx.options.linearTypes);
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
