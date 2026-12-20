import { same, type Expr } from '@/src/backend/imperative/code.ts';
import { expression as code, type View, type Leaf, type Data } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import type { Opened, FunctionContext } from './function.ts';
import type { IRPattern } from '@/src/typed-ir/typed-ir.ts';
import type { LowerContext } from './context.ts';

/** Projections and bindings: binding patterns, opening focus arms and putting their storage back. Moved verbatim out of `lowerGo`; `ctx` and `fn` carry what these bodies read. */
export function projectionFamily(ctx: LowerContext, fn: FunctionContext) {
    const {
        dot,
        endpoint,
        go,
        goText,
        layout,
        payload,
        read,
        star,
        storage,
        sumParts,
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
        defer,
        fresh,
        homes,
        inPlaceCells,
        lenses,
        loans,
        locals,
        outputLayouts,
        places,
        setup,
        snapshot,
    } = fn;
    /**
     * Lend a focus arm its view. Ending the arm's loan on it puts the owner back and ends
     * the owner's lens.
     */
    const enterFocus = (
        value: string,
        arm: {
            pattern: IRPattern;
            place: string;
            loan: string;
            form: 'in-place' | 'rebuild';
        },
        subject: Data,
        body: Statement[],
    ): void => {
        const owner = lenses.get(value)!,
            lensLayout = outputLayouts.get(value)!;
        const from = endpoint(lensLayout, 'read'),
            to = endpoint(lensLayout, 'replacement');
        const held = storage.get(owner.view),
            inPlace = arm.form === 'in-place';
        // The match already has the owner's header; a rebuild opens all of that copy.
        const matched =
            !Array.isArray(held) && !held.scattered && !Array.isArray(subject)
                ? subject
                : undefined;
        const opened = open(
            arm.pattern,
            !inPlace && matched ? matched : held,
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
    /** A copy of what `data` holds now, which later writes to its storage leave alone. */
    const copied = (data: Data, body: Statement[]): Data =>
        Array.isArray(data)
            ? data.map((d) => copied(d, body))
            : data.address
              ? snapshot(data, data.layout, body)
              : data;
    const nothing = (): Data => ({ ...unitLeaf, layout: unit.id });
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
     * Open the value `data`, of layout `from`, along a focus pattern. In place, the view
     * is `data`'s own storage, and closing answers `data` itself unless some changed part
     * has no address, so an untouched owner is never written. Otherwise the view is a
     * copy, and closing builds the new value. `matched` is a copy of `data` the match
     * already made, good for finding its box.
     */
    const open = (
        p: IRPattern,
        data: Data,
        from: string,
        body: Statement[],
        inPlace: boolean,
        matched?: Leaf,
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
        const whole: Leaf =
            matched ??
            (!Array.isArray(data) && data.layout === from
                ? data
                : (snapshot(data, from, body) as Leaf));
        let contents: Data;
        if (whole.constructed) {
            contents =
                whole.constructed.name === p.name
                    ? whole.constructed.payload
                    : { expression: zero(v.layout), layout: v.layout };
        } else if (v.boxed && inPlace && p.items.length) {
            // The fields stay in the box and are read and written through it.
            const box = fresh();
            body.push(
                locals.declaration(
                    box,
                    goText`*${type(v.layout)}`,
                    dot(read(whole, from), `v${n}`),
                    { pure: true },
                ),
            );
            contents = {
                expression: go`(*${box})`,
                layout: v.layout,
                address: box,
                heap: true,
            };
        } else if (!v.boxed && inPlace && !Array.isArray(data) && data.address) {
            const place = dot(star(data.address), `v${n}`);
            contents = {
                expression: place,
                layout: v.layout,
                address: go`&${place}`,
                ...(data.heap ? { heap: true } : {}),
            };
        } else {
            const value = () => payload(read(whole, from), from, n);
            contents = !p.items.length
                ? { expression: zero(v.layout), layout: v.layout }
                : inPlace
                  ? { expression: value(), layout: v.layout }
                  : defer(v.layout, value, body);
        }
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
                const made = snapshot(
                    !closed.length
                        ? { expression: zero(w.layout), layout: w.layout }
                        : closed.length === 1
                          ? closed[0]!
                          : closed,
                    w.layout,
                    output,
                );
                return defer(
                    to,
                    (at) => {
                        let contents = read(made, w.layout);
                        if (w.boxed) {
                            const box = fresh();
                            at.push(
                                locals.declaration(
                                    box,
                                    goText`*${type(w.layout)}`,
                                    go`new(${type(w.layout)})`,
                                ),
                                go`*${box} = ${contents}`,
                            );
                            contents = box;
                        }
                        return go`${type(to)}{tag: ${tagValue(to, m)}, v${m}: ${contents}}`;
                    },
                    output,
                );
            },
        };
    };
    /**
     * A scattered lens already is a pointer to each field, so its view is those pointers,
     * and the lens itself is what the owner goes on holding.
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
    const through = (address: Expr): Expr => {
        const text = String(address);
        return text.startsWith('&') ? text.slice(1) : go`*${address}`;
    };
    /** Store each payload field that no longer reads its own live storage. */
    const writeBack = (before: Data, after: Data, id: string, body: Statement[]) => {
        if (Array.isArray(before) || !before.address) return;
        if (!Array.isArray(after) && same(after.address, before.address)) return;
        const items = layout(id).fields.filter((f) => f.name.startsWith('item'));
        if (layout(id).kind !== 'record' || !items.length) {
            body.push(go`${through(before.address)} = ${read(after, id)}`);
            return;
        }
        const from = storage.parts(before),
            to = storage.parts(after);
        items.forEach((f, n) =>
            writeBack(from[n]!, to[n]!, (f as { layout: string }).layout, body),
        );
    };
    const bind = (p: IRPattern, data: Data, body: Statement[] = setup) => {
        if (p.kind === 'bind') {
            places.set(p.slot.place, storage.own(data));
        } else if (p.kind === 'tuple') {
            p.items.forEach((item, i) => bind(item, storage.parts(data)[i]!, body));
        } else if (p.kind === 'constructor') {
            // A wrapper moved while split is already apart: its payload, then any box.
            if (Array.isArray(data) && p.items.length === 1) {
                bind(p.items[0]!, data[0]!, body);
                return;
            }
            if (Array.isArray(data)) return unsupported('Constructor pattern over a tuple');
            const n = tagOf(data.layout, p.name),
                v = variant(data.layout, n);
            const contents: Data = data.constructed
                ? data.constructed.name === p.name
                    ? data.constructed.payload
                    : { expression: zero(v.layout), layout: v.layout }
                : defer(v.layout, () => payload(code(data.expression), data.layout, n), body);
            if (p.items.length === 1) bind(p.items[0]!, contents, body);
            else p.items.forEach((item, k) => bind(item, storage.parts(contents)[k]!, body));
        } else if (p.kind === 'drop') {
            // Drop in Go is automatic via GC for plain data
        }
    };
    return {
        enterFocus,
        copied,
        nothing,
        fieldLayout,
        settle,
        open,
        openScattered,
        rememberHome,
        home,
        through,
        writeBack,
        bind,
    };
}
