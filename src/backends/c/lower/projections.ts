import { same, type Expr } from '@/src/backend/imperative/code.ts';
import type { View, Leaf, Data } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import type { Opened, FunctionContext } from './function.ts';
import type { IRPattern } from '@/src/typed-ir/typed-ir.ts';
import type { LowerContext } from './context.ts';

/** Projections and bindings: binding patterns, opening focus arms and putting their storage back. Moved verbatim out of `lowerC`; `ctx` and `fn` carry what these bodies read. */
export function projectionFamily(ctx: LowerContext, fn: FunctionContext) {
    const {
        cText,
        cc,
        dot,
        drop,
        endpoint,
        layout,
        payload,
        reaches,
        read,
        shareValue,
        star,
        storage,
        sumParts,
        tagOf,
        tagValue,
        type,
        unit,
        unsupported,
        use,
        variant,
        variantField,
        zero,
    } = ctx;
    const {
        cell,
        declare,
        fresh,
        homes,
        inPlaceCells,
        lenses,
        loans,
        outputLayouts,
        places,
        setup,
    } = fn;
    const rememberHome = (view: View) => {
        if (Array.isArray(view) || !inPlaceCells.has(view.cell)) return;
        const leaf = storage.get(view);
        if (Array.isArray(leaf) || !leaf.address) return;
        const at = homes.get(view.cell) ?? new Map<string, Data>();
        at.set(JSON.stringify(view.path), leaf);
        homes.set(view.cell, at);
    };
    const home = (view: View): Data | undefined =>
        Array.isArray(view) ? undefined : homes.get(view.cell)?.get(JSON.stringify(view.path));
    /** An lvalue for the storage behind an address. */
    const through = (leaf: Leaf): Expr => leaf.lvalue ?? star(leaf.address!);
    /** Store each payload field that no longer reads its own live storage. */
    const writeBack = (before: Data, after: Data, id: string, body: Statement[]) => {
        if (Array.isArray(before) || !before.address) return;
        if (!Array.isArray(after) && same(after.address, before.address)) return;
        const items = layout(id).fields.filter((f) => f.name.startsWith('item'));
        if (layout(id).kind !== 'record' || !items.length) {
            body.push(cc`${through(before)} = ${read(after, id)};`);
            return;
        }
        const from = storage.parts(before),
            to = storage.parts(after);
        items.forEach((f, n) =>
            writeBack(from[n]!, to[n]!, (f as { layout: string }).layout, body),
        );
    };
    const bind = (
        p: IRPattern,
        data: Data,
        body: Statement[] = setup,
        /** The value may be shared, so a box is emptied only if nothing else holds it. */
        dynamic = false,
    ) => {
        if (p.kind === 'bind') places.set(p.slot.place, storage.own(data));
        else if (p.kind === 'tuple')
            p.items.forEach((p, i) => bind(p, storage.parts(data)[i]!, body, dynamic));
        else if (p.kind === 'constructor') {
            if (Array.isArray(data)) return unsupported('Constructor pattern over a tuple');
            const n = tagOf(data.layout, p.name),
                v = variant(data.layout, n);
            // The case already selected this variant; take its payload and free the box.
            let contents: Data = {
                expression: payload(data.expression, data.layout, n),
                layout: v.layout,
            };
            if (v.boxed) {
                const taken =
                    dynamic && reaches(v.layout)
                        ? cc`(${use('unique_context')}(${variantField(data.expression, n)}) ? ${contents.expression} : ${shareValue(contents.expression, v.layout)})`
                        : contents.expression;
                contents = {
                    expression: declare(v.layout, taken, body),
                    layout: v.layout,
                };
                body.push(cc`${use('release_context')}(${variantField(data.expression, n)});`);
            }
            if (p.items.length === 1) bind(p.items[0]!, contents, body, dynamic);
            else
                p.items.forEach((item, k) =>
                    bind(item, storage.parts(contents)[k]!, body, dynamic),
                );
        } else if (p.kind === 'drop' || p.kind === 'literal') drop(data, body);
    };
    /** A copy of what `data` holds now, which later writes to its storage leave alone. */
    const copied = (data: Data, body: Statement[]): Data =>
        Array.isArray(data)
            ? data.map((d) => copied(d, body))
            : data.address
              ? {
                    expression: declare(data.layout, data.expression, body),
                    layout: data.layout,
                }
              : data;
    const nothing = (): Data => ({ expression: zero(unit.id), layout: unit.id });
    const fieldLayout = (id: string, n: number): string =>
        (layout(id).fields[n] as { layout: string }).layout;
    /**
     * Leave `after` where `before` was opened in place. What has an address is written
     * through it, and the answer is `before` itself unless some part has none.
     */
    const settle = (before: Data, after: Data, body: Statement[]): Data => {
        if (before === after) return before;
        if (Array.isArray(before)) {
            const parts = storage.parts(after);
            const settled = before.map((d, n) => settle(d, parts[n]!, body));
            return settled.every((d, n) => d === before[n]) ? before : settled;
        }
        if (!before.address) return after;
        writeBack(before, after, before.layout, body);
        return before;
    };
    /**
     * Open the value `data`, of layout `from`, along a focus pattern. In place, the
     * view is `data`'s own storage, and closing answers `data` itself unless some
     * changed part has no address, so an untouched owner is never written. Otherwise
     * the view is a copy, and closing builds the new value. `matched` is a copy of
     * `data` the match already made, good for finding its box.
     */
    const open = (
        p: IRPattern,
        data: Data,
        from: string,
        body: Statement[],
        inPlace: boolean,
        matched?: Expr,
    ): Opened => {
        const held = (): Data => (inPlace ? data : copied(data, body));
        if (p.kind === 'drop') {
            return {
                view: held(),
                close: (view, _, output) => (inPlace ? settle(data, view, output) : view),
            };
        }
        // What matched a literal is not part of the view, and goes back as it was.
        if (p.kind === 'literal' || (p.kind === 'tuple' && !p.items.length)) {
            const kept = held();
            return { view: nothing(), close: () => kept };
        }
        if (p.kind === 'tuple') {
            const parts = storage.parts(data);
            const items = p.items.map((q, n) =>
                open(q, parts[n]!, fieldLayout(from, n), body, inPlace),
            );
            return {
                view: items.map((o) => o.view),
                close: (view, to, output) => {
                    const views = storage.parts(view);
                    const closed = items.map((o, n) =>
                        o.close(views[n]!, fieldLayout(to, n), output),
                    );
                    return inPlace && closed.every((c, n) => c === parts[n]) ? data : closed;
                },
            };
        }
        if (p.kind !== 'constructor') return unsupported('Unknown focus pattern');
        const n = tagOf(from, p.name),
            v = variant(from, n);
        if (!Array.isArray(data) && data.scattered) return openScattered(p, data, from, n, body);
        const whole =
            matched ??
            (!Array.isArray(data) && data.layout === from
                ? data.expression
                : declare(from, read(data, from), body));
        let contents: Leaf = { expression: payload(whole, from, n), layout: v.layout };
        let box: string | undefined;
        if (v.boxed) {
            box = cell(fresh(), `${type(v.layout)} *`, variantField(whole, n), body);
            contents = {
                expression: cc`(*${box})`,
                layout: v.layout,
                ...(inPlace ? { address: box, heap: true } : {}),
            };
        } else if (inPlace && !Array.isArray(data) && data.address) {
            const place = variantField(star(data.address), n);
            contents = {
                expression: place,
                layout: v.layout,
                address: cc`&${place}`,
                lvalue: place,
                ...(data.heap ? { heap: true } : {}),
            };
        }
        if (p.items.length && !inPlace)
            contents = {
                expression: declare(v.layout, contents.expression, body),
                layout: v.layout,
            };
        const parts: Data[] =
            p.items.length === 1 ? [contents] : p.items.length ? storage.parts(contents) : [];
        const items = p.items.map((q, k) =>
            open(
                q,
                parts[k]!,
                p.items.length === 1 ? v.layout : fieldLayout(v.layout, k),
                body,
                inPlace,
            ),
        );
        return {
            view:
                items.length === 1
                    ? items[0]!.view
                    : items.length
                      ? items.map((o) => o.view)
                      : nothing(),
            close: (view, to, output) => {
                const m = tagOf(to, p.name),
                    w = variant(to, m);
                const views = items.length > 1 ? storage.parts(view) : [view];
                const closed = items.map((o, k) =>
                    o.close(
                        views[k]!,
                        items.length === 1 ? w.layout : fieldLayout(w.layout, k),
                        output,
                    ),
                );
                if (inPlace && closed.every((c, k) => c === parts[k])) return data;
                let made: Expr = !closed.length
                    ? zero(w.layout)
                    : read(closed.length === 1 ? closed[0]! : closed, w.layout);
                // The view is made of copies, so the new payload may go in the old
                // box, which has a single owner and is not read again.
                let kept = false;
                if (w.boxed) {
                    const size = cText`sizeof(${type(w.layout)})`;
                    const into =
                        box !== undefined && w.layout === v.layout
                            ? box
                            : cell(
                                  fresh(),
                                  `${type(w.layout)} *`,
                                  box === undefined
                                      ? cc`${use('allocate_context')}(${size})`
                                      : cc`${use('reuse_context')}(${box}, sizeof *${box}, ${size})`,
                                  output,
                              );
                    kept = box !== undefined;
                    output.push(cc`*${into} = ${made};`);
                    made = into;
                }
                const result = declare(
                    to,
                    cc`(${type(to)}){.tag=${tagValue(to, m)}, .as.v${m}=${made}}`,
                    output,
                );
                if (box !== undefined && !kept) output.push(cc`${use('release_context')}(${box});`);
                return { expression: result, layout: to };
            },
        };
    };
    /**
     * A scattered lens already is a pointer to each field, so its view is those
     * pointers, and the lens itself is what the owner goes on holding.
     */
    const openScattered = (
        p: IRPattern & { kind: 'constructor' },
        data: Leaf,
        from: string,
        n: number,
        body: Statement[],
    ): Opened => {
        const { lens, layout: lensLayout } = data.scattered!;
        const pointers = sumParts(lensLayout)!
            .pointers.filter((q) => q.variant === n)
            .sort((a, b) => a.index - b.index);
        const leaf = (q: (typeof pointers)[number]): Leaf => ({
            expression: star(dot(lens, q.name)),
            layout: q.layout,
            address: dot(lens, q.name),
            heap: true,
        });
        const contents: Data = !pointers.length
            ? { expression: zero(variant(from, n).layout), layout: variant(from, n).layout }
            : pointers[0]!.name.includes('_')
              ? pointers.map(leaf)
              : leaf(pointers[0]!);
        const parts: Data[] =
            p.items.length === 1 ? [contents] : p.items.length ? storage.parts(contents) : [];
        const held = variant(from, n).layout;
        const layoutOf = (k: number) => (p.items.length === 1 ? held : fieldLayout(held, k));
        // Each field is storage the lens points at, whatever the pattern does inside it.
        const items = p.items.map((q, k) => open(q, parts[k]!, layoutOf(k), body, true));
        return {
            view:
                items.length === 1
                    ? items[0]!.view
                    : items.length
                      ? items.map((o) => o.view)
                      : nothing(),
            close: (view, _, output) => {
                const views = items.length > 1 ? storage.parts(view) : [view];
                items.forEach((o, k) => {
                    const closed = o.close(views[k]!, layoutOf(k), output);
                    // A part with no address of its own is made of parts that have one.
                    if (closed !== parts[k]) settle(parts[k]!, closed, output);
                });
                return data;
            },
        };
    };
    /**
     * Lend a focus arm its view. Ending the arm's loan on it puts the owner back and
     * ends the owner's lens.
     */
    const enterFocus = (
        i: { value: string },
        arm: {
            pattern: IRPattern;
            place: string;
            loan: string;
            form: 'in-place' | 'rebuild';
        },
        subject: Expr,
        body: Statement[],
    ): void => {
        const owner = lenses.get(i.value)!,
            lensLayout = outputLayouts.get(i.value)!;
        const from = endpoint(lensLayout, 'read'),
            to = endpoint(lensLayout, 'replacement');
        const held = storage.get(owner.view),
            inPlace = arm.form === 'in-place';
        // The match already has the owner's header; a rebuild opens all of that copy.
        const matched = !Array.isArray(held) && !held.scattered ? subject : undefined;
        const opened = open(
            arm.pattern,
            !inPlace && matched !== undefined ? { expression: matched, layout: from } : held,
            from,
            body,
            inPlace,
            matched,
        );
        const view = storage.own(opened.view);
        // A write into an in-place view reaches the owner's storage where it happens.
        if (inPlace && !Array.isArray(view)) inPlaceCells.add(view.cell);
        places.set(arm.place, view);
        loans.set(arm.loan, {
            view,
            finish: (output) => {
                storage.put(owner.view, opened.close(storage.get(view), to, output));
                // The view is gone with the focus, so no join has to carry it.
                storage.put(view, nothing());
                owner.finish(output);
            },
        });
    };
    return {
        rememberHome,
        home,
        through,
        writeBack,
        bind,
        copied,
        nothing,
        fieldLayout,
        settle,
        open,
        openScattered,
        enterFocus,
    };
}
