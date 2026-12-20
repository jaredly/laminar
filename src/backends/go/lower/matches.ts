import { type Cell, expression as code, type Expression, type Data } from '../storage.ts';
import {
    noFinish,
    type Lens,
    type Handler,
    type FunctionContext,
    type Lowerable,
    type Lowered,
} from './function.ts';
import { scalarTypes } from '@/src/scalars.ts';
import { same, type Expr } from '@/src/backend/imperative/code.ts';
import {
    isEncodedWord,
    isEncodedInt,
    isEncodedChar,
    type UnwindStep,
    type IRPattern,
} from '@/src/typed-ir/typed-ir.ts';
import { goSyntax, goChar, type Statement } from '../syntax.ts';
import { goScalars } from '../types.ts';
import { goBytes } from '../strings.ts';
import { forwardedErrorCleanup } from '@/src/optimized-ir/errors.ts';
import type { JoinGroup } from '../writeback.ts';
import type { ConcreteBlock } from '@/src/concrete-ir/concrete-ir.ts';
import type { LowerContext } from './context.ts';

/** Matching and branching: patterns, error unwinding, and joining the storage state of arms. Moved verbatim out of `lowerGo`; `ctx` and `fn` carry what these bodies read. */
export function matchFamily(ctx: LowerContext, fn: FunctionContext) {
    const {
        converted,
        dot,
        endpoint,
        go,
        goText,
        hostImports,
        joinCode,
        layout,
        nextRaised,
        payload,
        pkg,
        print,
        read,
        storage,
        tagOf,
        tagValue,
        type,
        unit,
        unitLeaf,
        unsupported,
        variant,
        zero,
    } = ctx;
    const {
        bind,
        block,
        closureLens,
        consumed,
        dataValues,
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
        outputLayouts,
        own,
        phi,
        places,
        ref,
        returned,
        runtimeLens,
        snapshot,
        values,
    } = fn;
    const matches = (p: IRPattern, data: Data, id: string): Expr => {
        if (p.kind === 'literal')
            return go`${read(data, id)} == ${layout(id).kind === 'string' && typeof p.value === 'string' ? goBytes(p.value) : literal(p.value, unit.id)}`;
        const fields = layout(id).fields as { layout: string }[];
        if (p.kind === 'tuple')
            return (
                joinCode(
                    p.items.map((p, i) => matches(p, storage.parts(data)[i]!, fields[i]!.layout)),
                    ' && ',
                ) || 'true'
            );
        if (p.kind !== 'constructor') return 'true';
        const n = tagOf(id, p.name),
            v = variant(id, n);
        if (!Array.isArray(data) && data.constructed) {
            if (data.constructed.name !== p.name) return 'false';
            const contents = data.constructed.payload;
            const checks =
                p.items.length === 1
                    ? [matches(p.items[0]!, contents, v.layout)]
                    : p.items.map((item, k) =>
                          matches(
                              item,
                              storage.parts(contents)[k]!,
                              (layout(v.layout).fields[k] as { layout: string }).layout,
                          ),
                      );
            return (
                joinCode(
                    checks.filter((c) => !same(c, 'true')),
                    ' && ',
                ) || 'true'
            );
        }
        const contents = payload(read(data, id), id, n);
        const items =
            p.items.length === 1
                ? [matches(p.items[0]!, { expression: contents, layout: v.layout }, v.layout)]
                : p.items.map((item, k) =>
                      matches(
                          item,
                          {
                              expression: dot(contents, `item${k}`),
                              layout: (layout(v.layout).fields[k] as { layout: string }).layout,
                          },
                          (layout(v.layout).fields[k] as { layout: string }).layout,
                      ),
                  );
        return joinCode(
            [
                go`${dot(read(data, id), 'tag')} == ${tagValue(id, n)}`,
                ...items.filter((m) => !same(m, 'true')),
            ],
            ' && ',
        );
    };

    const irrefutable = (p: IRPattern): boolean =>
        p.kind === 'bind' ||
        p.kind === 'drop' ||
        (p.kind === 'tuple' && p.items.every(irrefutable));
    const emitMatch = (
        patterns: IRPattern[],
        data: Data,
        id: string,
        arms: { nested: Statement[] }[],
        body: Statement[],
    ) => {
        // A catch-all ends ordered matching. Later arms cannot run.
        const wildcard = patterns.findIndex(irrefutable);
        const count = wildcard < 0 ? patterns.length : wildcard + 1;
        patterns = patterns.slice(0, count);
        const tests = patterns.slice(0, wildcard < 0 ? count : count - 1);
        if (
            layout(id).kind === 'bool' &&
            tests.length === 2 &&
            tests.every((p) => p.kind === 'literal' && typeof p.value === 'boolean') &&
            (tests[0] as { value: boolean }).value !== (tests[1] as { value: boolean }).value
        ) {
            const condition = read(data, id);
            body.push({
                kind: 'if',
                arms: [
                    {
                        condition: (tests[0] as { value: boolean }).value
                            ? condition
                            : go`!(${condition})`,
                        body: arms[0]!.nested,
                    },
                    { body: arms[1]!.nested },
                ],
            });
            return;
        }
        const strings =
            layout(id).kind === 'string' &&
            tests.every((p) => p.kind === 'literal' && typeof p.value === 'string');
        const tags =
            layout(id).kind === 'union' &&
            (Array.isArray(data) || !data.constructed) &&
            tests.every((p) => p.kind === 'constructor' && p.items.every(irrefutable));
        const labels = tests.map((p) =>
            strings && p.kind === 'literal'
                ? goBytes(p.value as string)
                : tags && p.kind === 'constructor'
                  ? tagValue(id, tagOf(id, p.name))
                  : '',
        );
        // Duplicate labels need ordered matching, which Go switches reject.
        if (tests.length && (strings || tags) && new Set(labels).size === labels.length) {
            // A scattered lens carries the same tag, so match on it without rebuilding the union.
            const selector =
                tags && !Array.isArray(data) && data.scattered
                    ? code(data.scattered.lens)
                    : read(data, id);
            const cases: { label?: Expr; body: Statement[] }[] = labels.map((label, n) => ({
                label,
                body: arms[n]!.nested,
            }));
            if (wildcard >= 0) cases.push({ body: arms[count - 1]!.nested });
            else if (!tags || labels.length !== layout(id).fields.length)
                cases.push({ body: ['panic("unmatched case")'] });
            body.push({
                kind: 'switch',
                subject: tags ? dot(selector, 'tag') : selector,
                cases,
            });
            return;
        }
        // A leading catch-all needs no test at all.
        if (irrefutable(patterns[0]!)) {
            body.push(arms[0]!.nested);
            return;
        }
        const chain: { condition?: Expr; body: Statement[] }[] = patterns.map((p, n) => {
            if (irrefutable(p)) return { body: arms[n]!.nested };
            if (
                layout(id).kind === 'bool' &&
                p.kind === 'literal' &&
                typeof p.value === 'boolean'
            ) {
                const condition = read(data, id);
                return {
                    condition: p.value ? condition : go`!(${condition})`,
                    body: arms[n]!.nested,
                };
            }
            return { condition: matches(p, data, id), body: arms[n]!.nested };
        });
        if (wildcard < 0) chain.push({ body: ['panic("unmatched case")'] });
        body.push({ kind: 'if', arms: chain });
    };
    const literal = (v: unknown, id: string): Expr => {
        if (v === null) return zero(id);
        if (typeof v === 'boolean') return v ? 'true' : 'false';
        if (isEncodedInt(v)) return goSyntax.scalar(BigInt(v.int));
        if (isEncodedWord(v)) return `${goScalars[scalarTypes[v.type].storage]}(${v.word})`;
        if (isEncodedChar(v)) return goChar(v.char);
        if (typeof v === 'number') {
            const s = String(v);
            return s.includes('.') || s.includes('e') || s.includes('E') ? s : go`${s}.0`;
        }
        if (v && typeof v === 'object' && 'number' in v) {
            pkg('math');
            return {
                NaN: 'math.NaN()',
                Infinity: 'math.Inf(1)',
                '-Infinity': 'math.Inf(-1)',
                '-0': 'math.Copysign(0, -1)',
            }[String((v as { number: string }).number)]!;
        }
        return unsupported('Literal');
    };
    /**
     * Leave for the handler with `error`, of the union `from`, after what `before` and the
     * unwind list do. This is a path of its own: nothing it does to storage or to the
     * pending lenses is seen by the code that follows.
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
            pendingLenses = [loans, held].map((map) => [map, [...map]] as const);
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
                if (places.has(step.slot.place))
                    storage.put(ref(step.slot), {
                        ...unitLeaf,
                        layout: unit.id,
                    });
            } else if (step.kind === 'discard') lenses.get(step.value)?.finish(way);
        }
        if (uncaught) {
            // Nothing in the program can catch this: report the value after the
            // unwind above and stop the process. `os.Exit` works from a dispatch
            // wrapper too, where a plain `return` would only end the wrapper.
            hostImports.add('os');
            pkg('os');
            pkg('fmt');
            exit.push('fmt.Print("laminar uncaught error: ")');
            print(error, from, exit);
            exit.push('fmt.Println()', 'os.Exit(1)');
            storage.reset(saved);
            for (const [map, entries] of pendingLenses) {
                map.clear();
                entries.forEach(([key, lens]) => map.set(key, lens));
            }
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
            for (const [map, entries] of pendingLenses) {
                map.clear();
                entries.forEach(([key, lens]) => map.set(key, lens));
            }
            return;
        }
        if (handler) {
            way.push(locals.assign(handler.error, converted(error, from, handler.layout)));
            way.push(locals.assign(handler.failed, 'true'));
            handler.edges.push({
                nested: way,
                state: storage.snapshot(),
                lenses: [loans, held].map((map) => new Map(map)),
            });
            exit.push(goText`break ${handler.label}`);
        } else {
            flushParameters(way);
            const thrown =
                own.error ?? unsupported('A function that cannot throw has an error to pass on');
            exit.push(go`return ${zero(own.result)}, ${converted(error, from, thrown)}, true`);
        }
        storage.reset(saved);
        for (const [map, entries] of pendingLenses) {
            map.clear();
            entries.forEach(([key, lens]) => map.set(key, lens));
        }
    };

    /**
     * One storage state for the cells in `before` after any of several paths, each of which
     * gets the assignments that make it agree. `declarations` is where new variables go.
     * Within a `try` (`scoped`), what the paths agree on may still be local to its body, so
     * only what was there before is kept as it is.
     */
    const joinStorage = (
        paths: { nested: Statement[]; state: Map<Cell, Data> }[],
        before: Map<Cell, Data>,
        declarations: Statement[],
        group?: JoinGroup,
        scoped = false,
    ): void => {
        const merge = (data: Data[], previous?: Data): Data => {
            if (
                data.every((d) => JSON.stringify(d) === JSON.stringify(data[0])) &&
                ((paths.length > 1 && !scoped) ||
                    JSON.stringify(data[0]) === JSON.stringify(previous))
            )
                return data[0]!;
            const first = data[0]!;
            if (
                !Array.isArray(first) &&
                data.every((d) => !Array.isArray(d) && d.layout === first.layout)
            ) {
                return phi(
                    first.layout,
                    paths.map((path, n) => ({ data: data[n]!, body: path.nested })),
                    declarations,
                    group,
                );
            }
            const parts = data.map((d) => storage.parts(d));
            if (!parts[0]?.length || parts.some((p) => p.length !== parts[0]!.length))
                return unsupported('Storage version join requires an adapter');
            return parts[0].map((_, n) =>
                merge(
                    parts.map((p) => p[n]!),
                    previous && storage.parts(previous)[n],
                ),
            );
        };
        before.forEach(
            (previous, cell) =>
                (cell.data = merge(
                    paths.map((path) => path.state.get(cell)!),
                    previous,
                )),
        );
    };

    /**
     * A lens that some way through a `try` moved or ended has nothing left to join, and
     * no path may be left reading its storage.
     */
    const forgetGone = (
        paths: {
            state: Map<Cell, Data>;
            lenses: Map<string, Lens>[];
        }[],
        entering: Map<string, Lens>[],
    ): void => {
        entering.forEach((lensesThen, k) => {
            for (const [key, lens] of lensesThen) {
                if (paths.every((path) => path.lenses[k]!.has(key))) continue;
                for (const path of paths) {
                    path.lenses[k]!.delete(key);
                    storage.reset(path.state);
                    storage.put(lens.view, { ...unitLeaf, layout: unit.id });
                    path.state = storage.snapshot();
                }
            }
        });
    };
    const lowerBranch = (
        i: Lowerable,
        body: Statement[],
        id: string,
        value: (id: string) => Expr,
        datum: (id: string) => Data,
    ): Lowered | undefined => {
        let expr!: Expression;
        let constructed: { name: string; payload: Data } | undefined;
        /** Scope, throw, try and case instructions. */
        switch (i.op) {
            case 'scope': {
                const result = block(i.body, body);
                if (lenses.has(i.body.result)) {
                    lenses.set(i.out.id, lenses.get(i.body.result)!);
                    return undefined;
                }
                values.set(i.out.id, result);
                const data = dataValues.get(i.body.result);
                if (data) dataValues.set(i.out.id, data);
                return undefined;
            }
            case 'throw': {
                // Taken before anything on the way out can write where it came from.
                const from = outputLayouts.get(i.value)!,
                    thrown = fresh();
                if (layout(from).kind === 'unit') {
                    // There are no values of an empty union, so this never runs.
                    body.push('panic("unreachable")');
                } else {
                    body.push(locals.declaration(thrown, type(from), value(i.value)));
                    locals.mutable(thrown);
                    leave(thrown, from, i.unwind, body, undefined, !!i.uncaught);
                }
                values.set(i.out.id, () => zero(id));
                return undefined;
            }
            case 'try': {
                const caught = i.caught.layout;
                const handler: Handler = {
                    label: goText`caught${nextRaised()}`,
                    error: fresh(),
                    failed: fresh(),
                    layout: caught,
                    forwarding: i.forwarding,
                    edges: [],
                };
                /** Declared here, so both sides of the join can assign them. */
                const declarations: Statement[] = [
                    locals.declaration(handler.error, type(caught), zero(caught)),
                    locals.declaration(handler.failed, 'bool', 'false'),
                    // Nothing may read the error, as under `catch { _ -> ... }`.
                    go`_ = ${handler.error}`,
                ];
                locals.mutable(handler.error);
                locals.mutable(handler.failed);
                body.push(declarations);
                const before = storage.snapshot(),
                    entering = [loans, held].map((map) => new Map(map));
                const restoreLenses = (to: Map<string, Lens>[]) =>
                    [loans, held].forEach((map, n) => {
                        map.clear();
                        to[n]!.forEach((lens, key) => map.set(key, lens));
                    });
                /** A side of the `try`: what it does, then how it leaves. */
                const side = (lowered: ConcreteBlock) => {
                    const nested: Statement[] = [];
                    const result = block(lowered, nested);
                    const data = lowered.diverges
                        ? undefined
                        : (dataValues.get(lowered.result) ?? {
                              expression: result,
                              layout: id,
                              key: fresh(),
                          });
                    return {
                        nested,
                        data,
                        state: storage.snapshot(),
                        lenses: [loans, held].map((map) => new Map(map)),
                        reaches: !lowered.diverges,
                    };
                };
                handlers.push(handler);
                const succeeded = side(i.body);
                handlers.pop();
                if (!handler.edges.length) {
                    // No checked edge reaches this handler. Keep the successful
                    // body's storage state and skip the unreachable handler before
                    // it can request declarations or callable/conversion helpers.
                    declarations.length = 0;
                    body.push(succeeded.nested);
                    if (succeeded.data) {
                        dataValues.set(i.out.id, succeeded.data);
                        values.set(i.out.id, () => read(succeeded.data!, id));
                    } else values.set(i.out.id, () => zero(id));
                    return undefined;
                }
                // The handler starts from whatever its ways in leave.
                storage.reset(before);
                const arrivals = handler.edges;
                if (arrivals.length) {
                    forgetGone(arrivals, entering);
                    storage.reset(before);
                    joinStorage(arrivals, before, declarations, undefined, true);
                }
                restoreLenses(arrivals[0]?.lenses ?? entering);
                for (const map of [loans, held])
                    for (const key of [...map.keys()])
                        if (!entering.some((was) => was.has(key))) map.delete(key);
                values.set(i.caught.id, handler.error);
                const handled = side(i.handler);
                const reaching = [succeeded, handled].filter((v) => v.reaches);
                forgetGone(reaching, entering);
                const result = reaching.length
                    ? phi(
                          id,
                          reaching.map((v) => ({ data: v.data!, body: v.nested })),
                          declarations,
                      )
                    : undefined;
                storage.reset(before);
                if (reaching.length) {
                    joinStorage(reaching, before, declarations, undefined, true);
                    restoreLenses(reaching[0]!.lenses);
                }
                // A label nothing breaks to is an error in Go.
                body.push(
                    {
                        head: arrivals.length ? goText`${handler.label}: for` : 'for',
                        body: [
                            succeeded.nested,
                            ...(succeeded.reaches
                                ? [arrivals.length ? goText`break ${handler.label}` : 'break']
                                : []),
                        ],
                    },
                    {
                        kind: 'if',
                        arms: [{ condition: handler.failed, body: handled.nested }],
                    },
                );
                if (result) {
                    dataValues.set(i.out.id, result);
                    values.set(i.out.id, () => read(result, id));
                } else values.set(i.out.id, () => zero(id));
                return undefined;
            }
            case 'case':
            case 'case-focus': {
                /** What the arms are chosen by, and its layout. */
                let subject: () => Data, subjectLayout: string;
                if (i.op === 'case') {
                    subject = () => datum(i.value);
                    subjectLayout = outputLayouts.get(i.value)!;
                } else {
                    const owner = storage.get(lenses.get(i.value)!.view);
                    subjectLayout = endpoint(outputLayouts.get(i.value)!, 'read');
                    const held =
                        !Array.isArray(owner) && owner.scattered
                            ? owner
                            : snapshot(owner, subjectLayout, body);
                    subject = () => held;
                }
                /** Bind what the arm's pattern names, as the arm starts. */
                const select = (arm: (typeof i.cases)[number], nested: Statement[]) => {
                    if ('place' in arm) return enterFocus(i.value, arm, subject(), nested);
                    bind(arm.pattern, datum(i.value), nested);
                };
                if (i.lensJoin) {
                    const before = storage.snapshot();
                    const selected = fresh();
                    const input = endpoint(id, 'read');
                    const focusInputs: { data: Data; body: Statement[] }[] = [];
                    const joined = storage.own(phi(input, focusInputs, body));
                    const normalize = (
                        actions: (typeof i.cases)[number]['setup'],
                        output: Statement[],
                    ) =>
                        actions?.forEach((a) => {
                            if (a.kind !== 'drop-place')
                                return unsupported('Invalid branch normalization');

                            storage.put(ref(a.slot), {
                                ...unitLeaf,
                                layout: unit.id,
                            });
                        });
                    const merge = (
                        arms: {
                            nested: Statement[];
                            state: Map<Cell, Data>;
                        }[],
                        into: Statement[],
                    ) => {
                        // Even one selected arm is a C scope: changed versions must
                        // be materialized outside it before later restoration uses them.
                        const join = (data: Data[], previous?: Data): Data => {
                            if (
                                data.every((d) => JSON.stringify(d) === JSON.stringify(data[0])) &&
                                (arms.length > 1 ||
                                    JSON.stringify(data[0]) === JSON.stringify(previous) ||
                                    // Live storage that outlives the frame needs no copy out of the arm.
                                    (!Array.isArray(data[0]) && data[0]!.heap))
                            )
                                return data[0]!;
                            const first = data[0]!;
                            if (
                                !Array.isArray(first) &&
                                data.every((d) => !Array.isArray(d) && d.layout === first.layout)
                            ) {
                                return phi(
                                    first.layout,
                                    arms.map((arm, n) => ({
                                        data: data[n]!,
                                        body: arm.nested,
                                    })),
                                    into,
                                );
                            }
                            const parts = data.map((d) => storage.parts(d));
                            if (
                                !parts[0]?.length ||
                                parts.some((p) => p.length !== parts[0]!.length)
                            )
                                return unsupported('Branch owner storage requires an adapter');
                            return parts[0].map((_, n) =>
                                join(
                                    parts.map((p) => p[n]!),
                                    previous && storage.parts(previous)[n],
                                ),
                            );
                        };
                        before.forEach(
                            (previous, cell) =>
                                (cell.data = join(
                                    arms.map((a) => a.state.get(cell)!),
                                    previous,
                                )),
                        );
                    };
                    const arms = i.cases.map((arm, n) => {
                        storage.reset(before);
                        const nested: Statement[] = [];
                        select(arm, nested);
                        block(arm.body, nested);
                        normalize(arm.setup, nested);
                        const lens = lenses.get(arm.body.result)!;
                        const forward = returned.has(i.out.id)
                            ? forwardable(lens, arm, outputLayouts.get(arm.body.result)!)
                            : undefined;
                        return {
                            nested,
                            state: storage.snapshot(),
                            lens,
                            arm,
                            index: n,
                            forward,
                        };
                    });
                    let forwardedJoin: string | undefined;
                    if (arms.every((a) => a.forward !== undefined)) {
                        // Every arm is a runtime lens that restores itself: the result is
                        // whichever one ran, with no selector and no copied contents.
                        forwardedJoin = fresh();
                        body.push(locals.declaration(forwardedJoin, type(id), zero(id)));
                        locals.mutable(forwardedJoin);
                        const enclosing = [...enclosingFinishes];
                        arms.forEach((a) => {
                            const plan = a.forward!;
                            let struct: Expr;
                            if (plan.kind === 'struct') struct = plan.expression!;
                            else {
                                storage.reset(a.state);
                                const whole: Lens = {
                                    view: a.lens.view,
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
                    } else {
                        body.push(locals.declaration(selected, 'int', '0'));
                        arms.forEach((a) => {
                            a.nested.push(locals.assign(selected, String(a.index)));
                            storage.reset(a.state);
                            focusInputs.push({
                                data: storage.get(a.lens.view),
                                body: a.nested,
                            });
                        });
                    }
                    storage.reset(before);
                    merge(arms, body);
                    emitMatch(
                        i.cases.map((arm) => arm.pattern),
                        subject(),
                        subjectLayout,
                        arms,
                        body,
                    );
                    if (forwardedJoin) {
                        lenses.set(i.out.id, {
                            ...runtimeLens(forwardedJoin, id, noFinish),
                            forwarded: { expression: forwardedJoin, rest: noFinish },
                        });
                        return undefined;
                    }
                    lenses.set(i.out.id, {
                        view: joined,
                        finish: (output) => {
                            const current = storage.snapshot();
                            const replacement = storage.get(joined);
                            const restored = arms.map((arm) => {
                                storage.reset(arm.state);
                                before.forEach((_, cell) => (cell.data = current.get(cell)!));
                                storage.put(arm.lens.view, replacement);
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
                                        condition: go`(${selected} == ${n})`,
                                        body: arm.nested,
                                    })),
                                    { body: ['panic("unmatched case")'] },
                                ],
                            });
                        },
                    });
                    return undefined;
                }
                const resultInputs: { data: Data; body: Statement[] }[] = [];
                const group: JoinGroup = { boundary: [] };
                const joinedData = phi(id, resultInputs, body);
                const before = storage.snapshot();
                // Each arm starts with the same lenses, and ends or moves on its own.
                const pending = [loans, held].map((map) => ({
                    map,
                    entries: [...map],
                    gone: new Set<string>(),
                }));
                const arms = i.cases.map((arm, armIndex) => {
                    storage.reset(before);
                    for (const p of pending) {
                        p.map.clear();
                        p.entries.forEach(([key, lens]) => p.map.set(key, lens));
                    }
                    const nested: Statement[] = [];
                    select(arm, nested);
                    const result = block(arm.body, nested);
                    // An arm that always throws says nothing about what follows.
                    if (!arm.body.diverges) {
                        resultInputs.push({
                            data: dataValues.get(arm.body.result) ?? {
                                expression: result,
                                layout: id,
                                key: fresh(),
                            },
                            body: nested,
                        });
                        for (const p of pending)
                            for (const [key] of p.entries) if (!p.map.has(key)) p.gone.add(key);
                    }
                    return {
                        nested,
                        state: storage.snapshot(),
                        diverges: !!arm.body.diverges,
                    };
                });
                const joining = arms.filter((arm) => !arm.diverges);
                // A lens that ended or moved leaves nothing to join. Its new holder may
                // be writing its storage, so no arm may be left reading it.
                for (const p of pending)
                    for (const [key, lens] of p.entries) {
                        if (!p.gone.has(key)) continue;
                        p.map.delete(key);
                        for (const arm of joining) {
                            storage.reset(arm.state);
                            storage.put(lens.view, {
                                ...unitLeaf,
                                layout: unit.id,
                            });
                            arm.state = storage.snapshot();
                        }
                    }
                storage.reset(before);
                if (joining.length) joinStorage(joining, before, body, group);
                body.push(group.boundary);
                emitMatch(
                    i.cases.map((arm) => arm.pattern),
                    subject(),
                    subjectLayout,
                    arms,
                    group.boundary,
                );
                if (joining.length) {
                    dataValues.set(i.out.id, joinedData);
                    values.set(i.out.id, () => read(joinedData, id));
                } else values.set(i.out.id, () => zero(id));
                return undefined;
            }
        }
        return { expr, constructed };
    };
    return {
        matches,
        irrefutable,
        emitMatch,
        literal,
        leave,
        joinStorage,
        forgetGone,
        lowerBranch,
    };
}
