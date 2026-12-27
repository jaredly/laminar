import type { Expr } from '@/src/backend/imperative/code.ts';
import { fieldLayout } from '@/src/backend/lens-focus.ts';
import { variantPointers } from '@/src/backend/lens-storage.ts';
import type { IRPattern } from '@/src/typed-ir/typed-ir.ts';
import type { Data, Leaf } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { cText } from './code.ts';
import { unsupported, type Variant } from './layouts.ts';
import { copied, settle } from './projections.ts';
import { cell, declare, fresh, nothing, type FunctionState, type Of } from './state.ts';
import { read } from './storage.ts';

/** What a focus arm borrows at one position, and what ending the focus leaves there. */
type Opened = {
    view: Data;
    /** The position's new value, in the layout `to`, from the view's final contents. */
    close: (view: Data, to: string, body: Statement[]) => Data;
};
type ConstructorPattern = Extract<IRPattern, { kind: 'constructor' }>;

/**
 * Lend a focus arm its view. Ending the arm's loan on it puts the owner back and
 * ends the owner's lens.
 */
export function enterFocus(
    f: FunctionState,
    /** The owner's lens. */
    value: string,
    arm: Of<'case-focus'>['cases'][number],
    subject: Expr,
    body: Statement[],
): void {
    const { low, storage } = f;
    const { endpoint } = low.layouts;
    const owner = f.lenses.get(value)!,
        lensLayout = f.outputLayouts.get(value)!;
    const from = endpoint(lensLayout, 'read'),
        to = endpoint(lensLayout, 'replacement');
    const held = storage.get(owner.view),
        inPlace = arm.form === 'in-place';
    // The match already has the owner's header; a rebuild opens all of that copy.
    const matched = !Array.isArray(held) && !held.scattered ? subject : undefined;
    const opened = open(
        f,
        arm.pattern,
        !inPlace && matched !== undefined ? { expression: matched, layout: from } : held,
        from,
        body,
        inPlace,
        matched,
    );
    const view = storage.own(opened.view);
    f.places.set(arm.place, view);
    // What the owner holds was never taken out of it, so there is nothing to put back.
    if (owner.readOnly) {
        f.loans.set(arm.loan, {
            view,
            readOnly: true,
            finish: (output) => {
                storage.put(view, nothing(low));
                owner.finish(output);
            },
        });
        return;
    }
    // A write into an in-place view reaches the owner's storage where it happens.
    if (inPlace && !Array.isArray(view)) f.inPlaceCells.add(view.cell);
    f.loans.set(arm.loan, {
        view,
        finish: (output) => {
            storage.put(owner.view, opened.close(storage.get(view), to, output));
            // The view is gone with the focus, so no join has to carry it.
            storage.put(view, nothing(low));
            owner.finish(output);
        },
    });
}

/**
 * Open the value `data`, of layout `from`, along a focus pattern. In place, the
 * view is `data`'s own storage, and closing answers `data` itself unless some
 * changed part has no address, so an untouched owner is never written. Otherwise
 * the view is a copy, and closing builds the new value. `matched` is a copy of
 * `data` the match already made, good for finding its box.
 */
function open(
    f: FunctionState,
    p: IRPattern,
    data: Data,
    from: string,
    body: Statement[],
    inPlace: boolean,
    matched?: Expr,
): Opened {
    const held = (): Data => (inPlace ? data : copied(f, data, body));
    if (p.kind === 'drop') {
        return {
            view: held(),
            close: (view, _, output) => (inPlace ? settle(f, data, view, output) : view),
        };
    }
    // What matched a literal is not part of the view, and goes back as it was.
    if (p.kind === 'literal' || (p.kind === 'tuple' && !p.items.length)) {
        const kept = held();
        return { view: nothing(f.low), close: () => kept };
    }
    if (p.kind === 'tuple') return openTuple(f, p.items, data, from, body, inPlace);
    if (p.kind !== 'constructor') return unsupported('Unknown focus pattern');
    if (!Array.isArray(data) && data.scattered) return openScattered(f, p, data, from, body);
    return openConstructor(f, p, data, from, body, inPlace, matched);
}

function openTuple(
    f: FunctionState,
    patterns: IRPattern[],
    data: Data,
    from: string,
    body: Statement[],
    inPlace: boolean,
): Opened {
    const { storage } = f;
    const { layout } = f.low.layouts;
    const parts = storage.parts(data);
    const items = patterns.map((q, n) =>
        open(f, q, parts[n]!, fieldLayout(layout, from, n), body, inPlace),
    );
    return {
        view: items.map((o) => o.view),
        close: (view, to, output) => {
            const views = storage.parts(view);
            const closed = items.map((o, n) =>
                o.close(views[n]!, fieldLayout(layout, to, n), output),
            );
            return inPlace && closed.every((c, n) => c === parts[n]) ? data : closed;
        },
    };
}

function openConstructor(
    f: FunctionState,
    p: ConstructorPattern,
    data: Data,
    from: string,
    body: Statement[],
    inPlace: boolean,
    matched: Expr | undefined,
): Opened {
    const { low, storage } = f;
    const { layout, tagOf, variant } = low.layouts;
    const { contents, box } = openPayload(f, p, data, from, body, inPlace, matched);
    const held = contents.layout;
    const parts: Data[] =
        p.items.length === 1 ? [contents] : p.items.length ? storage.parts(contents) : [];
    const items = p.items.map((q, k) =>
        open(
            f,
            q,
            parts[k]!,
            p.items.length === 1 ? held : fieldLayout(layout, held, k),
            body,
            inPlace,
        ),
    );
    return {
        view: viewOf(f, items),
        close: (view, to, output) => {
            const w = variant(to, tagOf(to, p.name));
            const views = items.length > 1 ? storage.parts(view) : [view];
            const closed = items.map((o, k) =>
                o.close(
                    views[k]!,
                    items.length === 1 ? w.layout : fieldLayout(layout, w.layout, k),
                    output,
                ),
            );
            if (inPlace && closed.every((c, k) => c === parts[k])) return data;
            const made = !closed.length
                ? low.code.zero(w.layout)
                : read(low, closed.length === 1 ? closed[0]! : closed, w.layout);
            return rebuild(f, p.name, made, to, box, output);
        },
    };
}

/** A box that a focus opened, and the layout of what it holds. */
type OpenedBox = { name: string; layout: string };

/** What the constructor of `data` holds, and the box that it is in if it has one. */
function openPayload(
    f: FunctionState,
    p: ConstructorPattern,
    data: Data,
    from: string,
    body: Statement[],
    inPlace: boolean,
    matched: Expr | undefined,
): { contents: Leaf; box?: OpenedBox } {
    const { low } = f;
    const { tagOf, variant } = low.layouts;
    const { type } = low.names;
    const { cc, payload, star, variantField } = low.code;
    const n = tagOf(from, p.name),
        v = variant(from, n);
    const whole =
        matched ??
        (!Array.isArray(data) && data.layout === from
            ? data.expression
            : declare(f, from, read(low, data, from), body));
    let contents: Leaf = { expression: payload(whole, from, n), layout: v.layout };
    let box: OpenedBox | undefined;
    if (v.boxed) {
        const name = cell(f, fresh(f), `${type(v.layout)} *`, variantField(whole, from, n), body);
        box = { name, layout: v.layout };
        contents = {
            expression: cc`(*${name})`,
            layout: v.layout,
            ...(inPlace ? { address: name, heap: true } : {}),
        };
    } else if (inPlace && !Array.isArray(data) && data.address) {
        const place = variantField(star(data.address), from, n);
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
            expression: declare(f, v.layout, contents.expression, body),
            layout: v.layout,
        };
    return { contents, box };
}

/** The constructor `name` of the union `to` around the payload `made`, as a new value. */
function rebuild(
    f: FunctionState,
    name: string,
    made: Expr,
    to: string,
    box: OpenedBox | undefined,
    output: Statement[],
): Data {
    const { tagOf, variant } = f.low.layouts;
    const { tagValue, type, use } = f.low.names;
    const { caseMember, cc } = f.low.code;
    const m = tagOf(to, name),
        w = variant(to, m);
    // The view is made of copies, so the new payload may go in the old
    // box, which has a single owner and is not read again.
    let held = made;
    if (w.boxed) {
        held = boxFor(f, w, box, output);
        output.push(cc`*${held} = ${made};`);
    }
    const result = declare(
        f,
        to,
        cc`(${type(to)}){.tag=${tagValue(to, m)}, .as.${caseMember(to, m)}=${held}}`,
        output,
    );
    if (box && !w.boxed) output.push(cc`${use('release_context')}(${box.name});`);
    return { expression: result, layout: to };
}

/** A box for what `w` holds: the one that was opened, resized if it held something else. */
function boxFor(
    f: FunctionState,
    w: Variant,
    box: OpenedBox | undefined,
    output: Statement[],
): string {
    const { type, use } = f.low.names;
    const { cc } = f.low.code;
    const size = cText`sizeof(${type(w.layout)})`;
    if (box && w.layout === box.layout) return box.name;
    return cell(
        f,
        fresh(f),
        `${type(w.layout)} *`,
        box
            ? cc`${use('reuse_context')}(${box.name}, sizeof *${box.name}, ${size})`
            : cc`${use('allocate_context')}(${size})`,
        output,
    );
}

/**
 * A scattered lens already is a pointer to each field, so its view is those
 * pointers, and the lens itself is what the owner goes on holding.
 */
function openScattered(
    f: FunctionState,
    p: ConstructorPattern,
    data: Leaf,
    from: string,
    body: Statement[],
): Opened {
    const { low, storage } = f;
    const { layout, sumParts, tagOf, variant } = low.layouts;
    const { dot, star, zero } = low.code;
    const n = tagOf(from, p.name),
        held = variant(from, n).layout;
    const { lens, layout: lensLayout } = data.scattered!;
    const pointers = variantPointers(sumParts(lensLayout)!, n);
    const leaf = (q: (typeof pointers)[number]): Leaf => ({
        expression: star(dot(lens, q.name)),
        layout: q.layout,
        address: dot(lens, q.name),
        heap: true,
    });
    const contents: Data = !pointers.length
        ? { expression: zero(held), layout: held }
        : pointers[0]!.name.includes('_')
          ? pointers.map(leaf)
          : leaf(pointers[0]!);
    const parts: Data[] =
        p.items.length === 1 ? [contents] : p.items.length ? storage.parts(contents) : [];
    const layoutOf = (k: number) => (p.items.length === 1 ? held : fieldLayout(layout, held, k));
    // Each field is storage the lens points at, whatever the pattern does inside it.
    const items = p.items.map((q, k) => open(f, q, parts[k]!, layoutOf(k), body, true));
    return {
        view: viewOf(f, items),
        close: (view, _, output) => {
            const views = items.length > 1 ? storage.parts(view) : [view];
            items.forEach((o, k) => {
                const closed = o.close(views[k]!, layoutOf(k), output);
                // A part with no address of its own is made of parts that have one.
                if (closed !== parts[k]) settle(f, parts[k]!, closed, output);
            });
            return data;
        },
    };
}

/** The view of a constructor whose fields were opened as `items`. */
const viewOf = (f: FunctionState, items: Opened[]): Data =>
    items.length === 1 ? items[0]!.view : items.length ? items.map((o) => o.view) : nothing(f.low);
