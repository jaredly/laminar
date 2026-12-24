import { same, type Expr } from '@/src/backend/imperative/code.ts';
import {
    forgetEnded,
    forgetGone,
    irrefutable,
    joinData,
    lensMapPair,
} from '@/src/backend/lens-joins.ts';
import {
    isEncodedWord,
    isEncodedInt,
    isEncodedChar,
    type UnwindStep,
    type IRPattern,
} from '@/src/typed-ir/typed-ir.ts';
import { forwardedErrorCleanup } from '@/src/optimized-ir/errors.ts';
import { cWord, cScalar, cChar, type Statement } from '../syntax.ts';
import { cBytes } from '../strings.ts';
import type { Lowered, Lowerable, Lens, Handler, FunctionContext } from './function.ts';
import type { Data, Cell } from '../storage.ts';
import type { ConcreteBlock } from '@/src/concrete-ir/concrete-ir.ts';
import { cText } from './code.ts';
import { unsupported } from './layouts.ts';
import { drop } from './ownership.ts';
import { print } from './print.ts';
import { noFinish, read } from './storage.ts';
import { converted } from './unions.ts';
import type { CLowering } from './module.ts';

/** Matching and branching: patterns, error unwinding, and joining the storage state of arms. */
export function matchFamily(low: CLowering, fn: FunctionContext) {
    const { endpoint, layout, tagOf, unit, variant } = low.layouts;
    const { returns, tagValue, type, use } = low.names;
    const { cc, dot, field, joinCode, payload, zero } = low.code;
    const { nextRaised } = low.registry;
    const {
        bind,
        block,
        cell,
        closureLens,
        consumed,
        declare,
        enclosingFinishes,
        enterFocus,
        flushParameters,
        forwardable,
        fresh,
        handlers,
        held,
        lenses,
        loans,
        locals,
        nothing,
        outputLayouts,
        own,
        places,
        reading,
        ref,
        returned,
        runtimeLens,
        sharedValues,
        spelled,
        storage,
        value,
        values,
        variables,
    } = fn;
    const lensMaps = lensMapPair(loans, held);
    const literal = (v: unknown, id: string): Expr =>
        v === null
            ? zero(id)
            : typeof v === 'boolean'
              ? String(v)
              : isEncodedWord(v)
                ? cWord(v.word, v.type)
                : isEncodedInt(v)
                  ? cScalar(BigInt(v.int))
                  : isEncodedChar(v)
                    ? cChar(v.char)
                    : typeof v === 'number'
                      ? // Integral literals beyond the safe range exceed every C integer type.
                        Number.isSafeInteger(v) || /[.e]/.test(String(v))
                          ? String(v)
                          : cc`${v}.0`
                      : v && typeof v === 'object' && 'number' in v
                        ? {
                              NaN: 'NAN',
                              Infinity: 'INFINITY',
                              '-Infinity': '(-INFINITY)',
                              '-0': '(-0.0)',
                          }[String(v.number)]!
                        : unsupported('Literal');
    const matches = (p: IRPattern, expr: Expr, id: string): Expr => {
        if (p.kind === 'literal') {
            if (layout(id).kind !== 'string') return cc`${expr} == ${literal(p.value, unit.id)}`;
            if (typeof p.value !== 'string') return unsupported('String literal pattern');
            const text = cBytes(p.value);
            return cc`${use('string_equals')}(${expr}, ${text.literal}, ${text.length})`;
        }
        const fields = layout(id).fields as { layout: string }[];
        if (p.kind === 'tuple')
            return (
                joinCode(
                    p.items.map((p, i) => matches(p, field(expr, i), fields[i]!.layout)),
                    ' && ',
                ) || '1'
            );
        if (p.kind !== 'constructor') return '1';
        const n = tagOf(id, p.name),
            v = variant(id, n),
            contents = payload(expr, id, n);
        const items =
            p.items.length === 1
                ? [matches(p.items[0]!, contents, v.layout)]
                : p.items.map((item, k) =>
                      matches(
                          item,
                          field(contents, k),
                          (layout(v.layout).fields[k] as { layout: string }).layout,
                      ),
                  );
        return joinCode(
            [cc`${dot(expr, 'tag')} == ${tagValue(id, n)}`, ...items.filter((m) => !same(m, '1'))],
            ' && ',
        );
    };
    /**
     * Arms in order, as the simplest structure that keeps the semantics. A catch-all
     * ends ordered matching (later arms cannot run) and becomes the `else`; a match
     * on every constructor with irrefutable payloads is a `switch` with no trap; a
     * Bool match tests its condition once. Only a match that can fall through
     * keeps an unmatched-case trap.
     */
    const emitMatch = (
        patterns: IRPattern[],
        arms: Statement[][],
        subject: Expr,
        id: string,
        body: Statement[],
    ) => {
        const wildcard = patterns.findIndex(irrefutable);
        const count = wildcard < 0 ? patterns.length : wildcard + 1;
        const used = patterns.slice(0, count);
        if (wildcard === 0) {
            body.push(arms[0]!);
            return;
        }
        const tests = used.slice(0, wildcard < 0 ? count : count - 1);
        const bool = (p: IRPattern) => p.kind === 'literal' && typeof p.value === 'boolean';
        const test = (p: IRPattern): Expr =>
            bool(p) && (p as { value: boolean }).value
                ? subject
                : bool(p)
                  ? cc`!(${subject})`
                  : matches(p, subject, id);
        if (
            layout(id).kind === 'bool' &&
            tests.length === 2 &&
            tests.every(bool) &&
            (tests[0] as { value: boolean }).value !== (tests[1] as { value: boolean }).value
        ) {
            body.push({
                kind: 'if',
                arms: [{ condition: test(tests[0]!), body: arms[0]! }, { body: arms[1]! }],
            });
            return;
        }
        const labels = tests.map((p) =>
            p.kind === 'constructor' ? tagValue(id, tagOf(id, p.name)) : '',
        );
        if (
            layout(id).kind === 'union' &&
            tests.length &&
            tests.every((p) => p.kind === 'constructor' && p.items.every(irrefutable)) &&
            new Set(labels).size === labels.length
        ) {
            const cases: { label?: Expr; body: Statement[] }[] = labels.map((label, n) => ({
                label,
                body: arms[n]!,
            }));
            if (wildcard >= 0) cases.push({ body: arms[count - 1]! });
            else if (labels.length !== layout(id).fields.length) cases.push({ body: ['abort();'] });
            body.push({ kind: 'switch', subject: dot(subject, 'tag'), cases });
            return;
        }
        body.push({
            kind: 'if',
            arms: [
                ...used.map((p, n) =>
                    irrefutable(p) ? { body: arms[n]! } : { condition: test(p), body: arms[n]! },
                ),
                ...(wildcard < 0 ? [{ body: ['abort();'] }] : []),
            ],
        });
    };
    /**
     * Leave for the handler with `error`, of the union `from`, after what `before` and
     * the unwind list do, which includes freeing what the scopes left behind hold. This
     * is a path of its own: nothing it does to storage or to the pending lenses is seen
     * by the code that follows.
     */
    const leave = (
        error: Expr,
        from: string,
        steps: readonly UnwindStep[],
        output: Statement[],
        before?: (body: Statement[]) => void,
        uncaught = false,
    ): void => {
        const saved = storage.snapshot(),
            pendingLenses = lensMaps.snapshot();
        const way: Statement[] = [],
            exit: Statement[] = [];
        output.push(way, exit);
        before?.(way);
        for (const step of steps) {
            if (step.kind === 'release') {
                loans.get(step.loan)?.finish(way);
                loans.delete(step.loan);
            } else if (step.kind === 'end') {
                (held.get(step.slot.place) ?? unsupported('Missing owned lens')).finish(way);
                held.delete(step.slot.place);
            } else if (step.kind === 'drop-place') {
                if (!places.has(step.slot.place)) continue;
                drop(low, storage.get(ref(step.slot)), way);
                storage.put(ref(step.slot), { expression: zero(unit.id), layout: unit.id });
            } else if (step.kind === 'discard') {
                const lens = lenses.get(step.value),
                    expression = spelled(values.get(step.value));
                if (lens) lens.finish(way);
                else if (expression !== undefined)
                    drop(low, { expression, layout: outputLayouts.get(step.value)! }, way);
            }
        }
        if (uncaught) {
            // Nothing in the program can catch this: report the value after the
            // unwind above and stop the process. `exit` works from a dispatch
            // wrapper too, where `return` has no status to give.
            exit.push('fputs("laminar uncaught error: ", stdout);');
            print(low, error, from, exit);
            exit.push("putchar('\\n');", 'fflush(stdout);', 'exit(1);');
            storage.reset(saved);
            lensMaps.restore(pendingLenses);
            return;
        }
        const handler = handlers[handlers.length - 1];
        const forwarded =
            handler &&
            forwardedErrorCleanup(
                handler.forwarding,
                layout(from).fields.map((f) => f.name),
            );
        if (handler && forwarded) {
            // Compose source -> caught -> residual -> outer before allocating a
            // caught value. The original payload and ownership move directly.
            handlers.pop();
            leave(error, from, forwarded, way);
            handlers.push(handler);
            storage.reset(saved);
            lensMaps.restore(pendingLenses);
            return;
        }
        if (handler) {
            way.push(locals.assign(handler.error, converted(low, error, from, handler.layout)));
            handler.edges.push({
                nested: way,
                state: storage.snapshot(),
                lenses: lensMaps.snapshot(),
            });
            exit.push(cText`goto ${handler.label};`);
        } else {
            flushParameters(way);
            const thrown =
                own.error ?? unsupported('A function that cannot throw has an error to pass on');
            exit.push(
                cc`return (${returns(own)}){.failed = true, .as.error = ${converted(low, error, from, thrown)}};`,
            );
        }
        storage.reset(saved);
        lensMaps.restore(pendingLenses);
    };
    /** A variable declared in `into` that each path sets, at its end, to its own data. */
    const phi = (
        layout: string,
        inputs: { data: Data; body: Statement[] }[],
        into: Statement[],
    ): Data => {
        const variable = declare(layout, zero(layout), into);
        for (const { data, body } of inputs)
            body.push(locals.assign(variable, read(low, data, layout)));
        return { expression: variable, layout };
    };
    /**
     * One storage state for the cells in `before` after either side of a `try`, or after
     * any of the throws into its handler. Each path gets the assignments that make it
     * agree, to variables declared in `declarations`. What the paths agree on may be
     * local to the `try` body, so only what was there before is kept as it is.
     */
    const joinPaths = (
        paths: { nested: Statement[]; state: Map<Cell, Data> }[],
        before: Map<Cell, Data>,
        declarations: Statement[],
    ): void =>
        joinData(storage, paths, before, {
            keep: 'scoped',
            adapter: 'Storage version join requires an adapter',
            unsupported,
            phi: (layout, inputs) => phi(layout, inputs, declarations),
        });
    const lowerBranch = (
        i: Lowerable,
        body: Statement[],
        id: string,
        name: string,
    ): Lowered | undefined => {
        let expr!: Expr;
        // Only side-effect-free values that read no memory may be inlined or pruned.
        let pure = false;
        /** Unused results of these are dropped: they only read or aggregate. */
        let removable = false;
        /** The value is a call: an unused result leaves the call as a statement. */
        let effect = false;
        /** Throw, try, scope and case instructions. */
        switch (i.op) {
            case 'throw': {
                const from = outputLayouts.get(i.value)!;
                if (layout(from).kind === 'unit') {
                    // There are no values of an empty union, so this never runs.
                    body.push('abort();');
                } else {
                    // Taken before anything on the way out can write its storage.
                    const thrown = fresh();
                    cell(thrown, type(from), value(i.value), body);
                    leave(thrown, from, i.unwind, body, undefined, !!i.uncaught);
                }
                values.set(i.out.id, () => zero(id));
                return undefined;
            }
            case 'try': {
                const caught = i.caught.layout;
                const n = nextRaised();
                const handler: Handler = {
                    label: cText`catch${n}`,
                    error: fresh(),
                    layout: caught,
                    forwarding: i.forwarding,
                    edges: [],
                };
                /** Declared here, so both sides of the join can assign them. */
                const declarations: Statement[] = [];
                body.push(declarations);
                cell(handler.error, type(caught), zero(caught), declarations);
                declare(id, zero(id), declarations, name);
                const before = storage.snapshot(),
                    entering = lensMaps.snapshot();
                /** A side of the `try`: what it does, then how it leaves. */
                const side = (lowered: ConcreteBlock) => {
                    const nested: Statement[] = [];
                    const result = block(lowered, nested);
                    if (!lowered.diverges) nested.push(locals.assign(name, result));
                    return {
                        nested,
                        state: storage.snapshot(),
                        lenses: lensMaps.snapshot(),
                        reaches: !lowered.diverges,
                    };
                };
                handlers.push(handler);
                const succeeded = side(i.body);
                handlers.pop();
                // The handler starts from whatever its ways in leave. With none,
                // nothing runs it.
                storage.reset(before);
                const arrivals = handler.edges;
                let handled: ReturnType<typeof side> | undefined;
                if (arrivals.length) {
                    forgetGone(storage, nothing, arrivals, entering);
                    storage.reset(before);
                    joinPaths(arrivals, before, declarations);
                    lensMaps.restore(arrivals[0]!.lenses);
                    for (const map of [loans, held])
                        for (const key of [...map.keys()])
                            if (!entering.some((was) => was.has(key))) map.delete(key);
                    values.set(i.caught.id, handler.error);
                    handled = side(i.handler);
                }
                const reaching = [succeeded, handled].filter(
                    (v): v is ReturnType<typeof side> => !!v?.reaches,
                );
                forgetGone(storage, nothing, reaching, entering);
                storage.reset(before);
                lensMaps.restore(entering);
                if (reaching.length) {
                    joinPaths(reaching, before, declarations);
                    lensMaps.restore(reaching[0]!.lenses);
                }
                // The braces keep a jump from landing where a local of the other
                // side is in scope.
                const done = cText`caught${n}`;
                body.push({
                    head: '',
                    body: [
                        succeeded.nested,
                        ...(handled && succeeded.reaches ? [cText`goto ${done};`] : []),
                    ],
                });
                if (handled) {
                    body.push(cText`${handler.label}: ;`, {
                        head: '',
                        body: handled.nested,
                    });
                    if (succeeded.reaches) body.push(cText`${done}: ;`);
                }
                values.set(i.out.id, name);
                return undefined;
            }
            case 'scope': {
                const result = block(i.body, body);
                if (lenses.has(i.body.result)) {
                    lenses.set(i.out.id, lenses.get(i.body.result)!);
                    return undefined;
                }
                expr = result;
                break;
            }
            case 'case':
            case 'case-focus': {
                /** What the arms are chosen by, and its layout. */
                let subject: Expr, subjectLayout: string;
                if (i.op === 'case') {
                    subject = value(i.value);
                    subjectLayout = outputLayouts.get(i.value)!;
                } else {
                    const owner = storage.get(lenses.get(i.value)!.view);
                    subjectLayout = endpoint(outputLayouts.get(i.value)!, 'read');
                    // A lens's own tag decides only if no field has to be tested.
                    const tagged = i.cases.every(
                        (c) =>
                            c.pattern.kind === 'constructor' && c.pattern.items.every(irrefutable),
                    );
                    subject =
                        !Array.isArray(owner) && owner.scattered && tagged
                            ? owner.scattered.lens
                            : declare(
                                  subjectLayout,
                                  read(low, owner, subjectLayout),
                                  body,
                                  undefined,
                                  {
                                      pure: true,
                                  },
                              );
                }
                /** Bind what the arm's pattern names, as the arm starts. */
                const select = (arm: (typeof i.cases)[number], nested: Statement[]) => {
                    if ('place' in arm) return enterFocus(i, arm, subject, nested);
                    bind(
                        arm.pattern,
                        {
                            expression: value(i.value),
                            layout: outputLayouts.get(i.value)!,
                        },
                        nested,
                        sharedValues.has(i.value),
                    );
                };
                if (i.lensJoin) {
                    const before = storage.snapshot();
                    const readOnly = reading.lenses.has(i.out.id);
                    const selected = fresh();
                    variables.push({ name: selected, type: 'int' });
                    body.push(locals.declaration(selected, 'int', '0'));
                    const input = endpoint(id, 'read');
                    const focus = declare(input, zero(input), body);
                    const joined = storage.own({ expression: focus, layout: input });
                    const normalize = (
                        actions: (typeof i.cases)[number]['setup'],
                        output: Statement[],
                    ) =>
                        actions?.forEach((a) => {
                            if (a.kind !== 'drop-place')
                                return unsupported('Invalid branch normalization');
                            drop(low, storage.get(ref(a.slot)), output);
                            storage.put(ref(a.slot), {
                                expression: zero(unit.id),
                                layout: unit.id,
                            });
                        });
                    const merge = (
                        arms: {
                            nested: Statement[];
                            state: Map<Cell, Data>;
                        }[],
                        into: Statement[],
                    ) =>
                        // Even one selected arm is a C scope: changed versions must
                        // be materialized outside it before later restoration uses them.
                        joinData(storage, arms, before, {
                            keep: 'owner',
                            adapter: 'Branch owner storage requires an adapter',
                            unsupported,
                            phi: (layout, inputs) => phi(layout, inputs, into),
                        });
                    const arms = i.cases.map((arm, n) => {
                        storage.reset(before);
                        const nested: Statement[] = [];
                        select(arm, nested);
                        block(arm.body, nested);
                        normalize(arm.setup, nested);
                        const lens = lenses.get(arm.body.result)!;
                        const forward = returned.has(i.out.id)
                            ? forwardable(lens, arm, outputLayouts.get(arm.body.result)!, id)
                            : undefined;
                        // Setup storage used by deferred cleanup is declared in the arm;
                        // declaration placement lifts it out of the conditional.
                        return {
                            nested,
                            state: storage.snapshot(),
                            lens,
                            arm,
                            index: n,
                            forward,
                        };
                    });
                    const forwarding = arms.every((a) => a.forward !== undefined);
                    let forwardedJoin: string | undefined;
                    if (forwarding) {
                        // Every arm is a runtime lens that restores itself: the result
                        // is whichever one ran, with no selector and no copied contents.
                        forwardedJoin = fresh();
                        variables.push({ name: forwardedJoin, type: type(id) });
                        body.push(locals.declaration(forwardedJoin, type(id), zero(id)));
                        const enclosing = [...enclosingFinishes];
                        arms.forEach((a) => {
                            const plan = a.forward!;
                            // The arm's lens, as a struct that restores itself.
                            let struct: Expr;
                            if (plan.kind === 'struct') struct = plan.expression!;
                            else {
                                storage.reset(a.state);
                                const whole: Lens = {
                                    view: a.lens.view,
                                    readOnly,
                                    finish: (output) => {
                                        a.lens.finish(output);
                                        for (let k = enclosing.length - 1; k >= 0; k--)
                                            enclosing[k]!(output);
                                    },
                                };
                                struct = closureLens(whole, id, a.nested, true);
                            }
                            a.state = plan.after;
                            a.nested.push(locals.assign(forwardedJoin!, struct));
                        });
                        enclosing.forEach((f) => consumed.add(f));
                    } else
                        arms.forEach((a) => {
                            storage.reset(a.state);
                            a.nested.push(
                                locals.assign(selected, String(a.index)),
                                locals.assign(focus, read(low, storage.get(a.lens.view), input)),
                            );
                        });
                    storage.reset(before);
                    merge(arms, body);
                    emitMatch(
                        i.cases.map((arm) => arm.pattern),
                        arms.map((arm) => arm.nested),
                        subject,
                        subjectLayout,
                        body,
                    );
                    if (forwardedJoin) {
                        lenses.set(i.out.id, {
                            ...runtimeLens(forwardedJoin, id, noFinish, readOnly),
                            forwarded: { expression: forwardedJoin, rest: noFinish },
                        });
                        return undefined;
                    }
                    lenses.set(i.out.id, {
                        view: joined,
                        readOnly,
                        finish: (output) => {
                            const current = storage.snapshot();
                            const replacement = storage.get(joined);
                            const restored = arms.map((arm) => {
                                storage.reset(arm.state);
                                before.forEach((_, cell) => (cell.data = current.get(cell)!));
                                if (!readOnly) storage.put(arm.lens.view, replacement);
                                const nested: Statement[] = [];
                                arm.lens.finish(nested);
                                normalize(arm.arm.restored, nested);
                                return { nested, state: storage.snapshot() };
                            });
                            storage.reset(current);
                            merge(restored, output);
                            output.push({
                                kind: 'if',
                                arms: [
                                    ...restored.map((arm, n) => ({
                                        condition: cc`${selected} == ${n}`,
                                        body: arm.nested,
                                    })),
                                    { body: ['abort();'] },
                                ],
                            });
                        },
                    });
                    return undefined;
                }
                declare(id, zero(id), body, name);
                const before = storage.snapshot(),
                    outerVariables = variables.length;
                // Each arm starts with the same lenses, and ends or moves on its own.
                const lensesBefore = lensMaps.snapshot(),
                    gone = lensesBefore.map(() => new Set<string>());
                const arms = i.cases.map((arm) => {
                    storage.reset(before);
                    lensMaps.restore(lensesBefore);
                    const nested: Statement[] = [];
                    select(arm, nested);
                    const result = block(arm.body, nested);
                    // An arm that always throws says nothing about what follows.
                    if (!arm.body.diverges) nested.push(locals.assign(name, result));
                    const state = storage.snapshot();
                    variables.length = outerVariables;
                    if (!arm.body.diverges)
                        lensMaps.maps.forEach((map, n) => {
                            for (const [key] of lensesBefore[n]!)
                                if (!map.has(key)) gone[n]!.add(key);
                        });
                    return { nested, state, diverges: !!arm.body.diverges };
                });
                const joining = arms.filter((arm) => !arm.diverges);
                // A lens that ended or moved leaves nothing to join. Its storage
                // may be freed, so no arm may be left reading it.
                const ended: Lens[] = [];
                lensesBefore.forEach((map, n) => {
                    for (const [key, lens] of map) {
                        if (!gone[n]!.has(key)) continue;
                        lensMaps.maps[n]!.delete(key);
                        ended.push(lens);
                    }
                });
                forgetEnded(storage, nothing, joining, ended);
                storage.reset(before);
                // A single arm can also produce branch-local storage versions.
                if (joining.length)
                    joinData(storage, joining, before, {
                        keep: 'versions',
                        adapter: 'Storage version join requires an adapter',
                        unsupported,
                        phi: (layout, inputs) => phi(layout, inputs, body),
                    });
                emitMatch(
                    i.cases.map((arm) => arm.pattern),
                    arms.map((arm) => arm.nested),
                    subject,
                    subjectLayout,
                    body,
                );
                values.set(i.out.id, name);
                return undefined;
            }
        }
        return { expr, pure, removable, effect };
    };
    return { literal, matches, emitMatch, leave, joinPaths, lowerBranch };
}
