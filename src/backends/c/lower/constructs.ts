import type { Expr } from '@/src/backend/imperative/code.ts';
import { homeTracker } from '@/src/backend/lens-focus.ts';
import { variantPointers } from '@/src/backend/lens-storage.ts';
import { decodeLiteral, isEncodedChar, isEncodedWord } from '@/src/typed-ir/typed-ir.ts';
import type { Data } from '../storage.ts';
import { appendFunction, cBytes } from '../strings.ts';
import type { Statement } from '../syntax.ts';
import { floatText } from './float-text.ts';
import { unsupported } from './layouts.ts';
import { literal } from './literals.ts';
import type { CLowering } from './module.ts';
import { drop, duplicate, shareValue } from './ownership.ts';
import { through } from './projections.ts';
import {
    cell,
    declare,
    fresh,
    nothing,
    ref,
    value,
    type FunctionState,
    type Lens,
    type LowerBlock,
    type Lowered,
    type Of,
} from './state.ts';
import { noFinish, read } from './storage.ts';

export function lowerConstant(f: FunctionState, i: Of<'constant'>): Lowered {
    const expr = literal(f.low, i.value, i.out.layout);
    if (i.value === null || isEncodedChar(i.value) || isEncodedWord(i.value))
        return { expr, removable: true };
    // The shared passes fold Ints, Floats and Bools; others are text.
    const scalar =
        typeof i.value === 'boolean' ? i.value : (decodeLiteral(i.value) as number | bigint);
    return { expr: f.locals.scalar(String(expr), scalar), removable: true };
}

export function lowerString(f: FunctionState, i: Of<'string'>, body: Statement[]): Lowered {
    const { use } = f.low.names;
    const { cc } = f.low.code;
    const head = cBytes(i.head);
    if (!i.parts.length) return { expr: cc`${use('string_new')}(${head.literal}, ${head.length})` };
    // Parts were evaluated in source order; appending consumes each one.
    const local = fresh(f);
    cell(f, local, 'string_builder', undefined, body);
    const builder = cc`&${local}`;
    appendText(f.low, builder, i.head, body);
    for (const part of i.parts) {
        const { value: id, tail } = part;
        appendValue(f.low, builder, f.outputLayouts.get(id)!, value(f, id), false, body);
        appendText(f.low, builder, tail, body);
    }
    return { expr: cc`${use('builder_finish')}(${builder})` };
}

function appendText(low: CLowering, builder: Expr, text: string, body: Statement[]): void {
    const { literal, length } = cBytes(text);
    body.push(low.code.cc`${low.names.use('builder_bytes')}(${builder}, ${literal}, ${length});`);
}

/**
 * Appends a value as text to what `builder` points at, and consumes it. A string inside a tuple
 * is quoted.
 */
export function appendValue(
    low: CLowering,
    builder: Expr,
    id: string,
    expr: Expr,
    nested: boolean,
    body: Statement[],
): void {
    const { cc, dot } = low.code;
    const l = low.layouts.layout(id);
    if (l.kind === 'unit') {
        body.push(cc`(void)${expr};`);
        appendText(low, builder, '()', body);
    } else if (l.kind === 'record') {
        appendText(low, builder, '(', body);
        l.fields.forEach((field, i) => {
            if (field.kind !== 'value') return unsupported('Invalid tuple display layout');
            if (i) appendText(low, builder, ', ', body);
            appendValue(low, builder, field.layout, dot(expr, field.name), true, body);
        });
        appendText(low, builder, ')', body);
    } else if (l.kind === 'f64') {
        body.push(
            cc`${low.names.use('builder_string')}(${builder}, ${floatText(low, 'display', expr)});`,
        );
    } else {
        const append = nested && l.kind === 'string' ? 'builder_quoted' : appendFunction(l.kind);
        body.push(cc`${low.names.use(append)}(${builder}, ${expr});`);
    }
}

/** A new box that holds `contents`, of layout `id`. */
function boxed(f: FunctionState, id: string, contents: Expr, body: Statement[]): string {
    const { type, use } = f.low.names;
    const { cc } = f.low.code;
    const box = fresh(f);
    cell(f, box, `${type(id)} *`, cc`${use('allocate_context')}(sizeof *${box})`, body);
    body.push(cc`*${box} = ${contents};`);
    return box;
}

export function lowerConstruct(f: FunctionState, i: Of<'construct'>, body: Statement[]): Lowered {
    const { tagOf, variant } = f.low.layouts;
    const { tagValue, type } = f.low.names;
    const { caseMember, cc, joinCode, zero } = f.low.code;
    const id = i.out.layout,
        n = tagOf(id, i.name),
        v = variant(id, n);
    let contents =
        i.items.length === 0
            ? zero(v.layout)
            : i.items.length === 1
              ? value(f, i.items[0]!)
              : cc`(${type(v.layout)}){${joinCode(
                    i.items.map((item) => value(f, item)),
                    ', ',
                )}}`;
    if (v.boxed) contents = boxed(f, v.layout, contents, body);
    return {
        expr: cc`(${type(id)}){.tag=${tagValue(id, n)}, .as.${caseMember(id, n)}=${contents}}`,
        // A by-value union nothing reads builds no side effect.
        removable: !v.boxed,
    };
}

export function lowerTuple(f: FunctionState, i: Of<'tuple'>): Lowered {
    const { cc, joinCode } = f.low.code;
    const items = joinCode(
        i.items.map((item) => value(f, item)),
        ', ',
    );
    return { expr: cc`(${f.low.names.type(i.out.layout)}){${items || '0'}}`, removable: true };
}

/**
 * Language scalars include immutable String. Its C backing still requires owned-copy or
 * shared-retain semantics.
 */
export function lowerRead(f: FunctionState, i: Of<'copy-read' | 'scalar-read'>): Lowered {
    const { layout, type } = i.out;
    const source = read(f.low, f.storage.get(ref(f, i.slot)), layout);
    const shared = type.tag === 'plain' && type.mode === 'shared';
    return { expr: (shared ? shareValue : duplicate)(f.low, source, layout) };
}

/**
 * The value where it is. A place in parts is put together in a local, which holds no reference
 * either.
 */
export function lowerBorrowRead(
    f: FunctionState,
    i: Of<'borrow-read'>,
    body: Statement[],
    name: string,
): void {
    const { id, layout } = i.out;
    const data = f.storage.get(ref(f, i.slot));
    const source = read(f.low, data, layout);
    f.borrowed.add(id);
    f.values.set(
        id,
        Array.isArray(data) ? declare(f, layout, source, body, name, { pure: true }) : source,
    );
}

export function lowerMove(f: FunctionState, i: Of<'move'>): Lowered {
    const view = ref(f, i.slot);
    homeTracker(f).rememberHome(view);
    const expr = read(f.low, f.storage.get(view), i.out.layout);
    f.storage.put(view, nothing(f.low));
    return { expr, removable: true };
}

export function lowerAsLens(f: FunctionState, i: Of<'aslens'>, lowerBlock: LowerBlock): void {
    const view = f.storage.own({
        expression: value(f, i.initial),
        layout: f.outputLayouts.get(i.initial)!,
    });
    f.places.set(i.backing, view);
    f.lenses.set(i.out.id, {
        view,
        finish: (output) => {
            const result = lowerBlock(f, i.cleanup, output);
            drop(f.low, { expression: result, layout: i.cleanup.layout }, output);
        },
    });
}

export function lowerAcquire(f: FunctionState, i: Of<'acquire'>): void {
    f.lensSlots.set(i.out.id, i.slot);
    f.lenses.set(i.out.id, {
        view: ref(f, i.slot),
        finish: noFinish,
        readOnly: f.reading.lenses.has(i.out.id),
    });
}

/** A tuple of lenses that need no restoration needs none itself. */
export function lowerLensTuple(f: FunctionState, i: Of<'lens-tuple'>): void {
    const { lenses } = f;
    lenses.set(i.out.id, {
        view: i.items.map((v) => lenses.get(v)!.view),
        readOnly: f.reading.lenses.has(i.out.id),
        finish: i.items.every((v) => lenses.get(v)!.finish === noFinish)
            ? noFinish
            : (body) => [...i.items].reverse().forEach((v) => lenses.get(v)!.finish(body)),
    });
}

/**
 * A constructor of lenses has no storage of its own. Its temporary
 * holds the value built from the field lenses' current contents (a
 * read, not a move: ownership stays explicit in the IR), and
 * restoration checks the tag and writes each payload field back.
 */
export function lowerLensConstruct(
    f: FunctionState,
    i: Of<'lens-construct'>,
    body: Statement[],
): void {
    const { low, storage } = f;
    const { endpoint, tagOf, variant } = low.layouts;
    const { tagValue, type, use } = low.names;
    const { caseMember, cc, dot, payload, variantField } = low.code;
    const union = endpoint(i.out.layout, 'read');
    const n = tagOf(union, i.name),
        v = variant(union, n);
    const fields = i.items.map((item) => f.lenses.get(item)!);
    let contents = lensContents(f, fields, v.layout);
    // The box is as temporary as the value, and the fields own what is in it. Reading from a lens
    // copies, so nothing else ever holds the box.
    if (v.boxed) contents = boxed(f, v.layout, contents, body);
    const view = storage.own({
        expression: cc`(${type(union)}){.tag=${tagValue(union, n)}, .as.${caseMember(union, n)}=${contents}}`,
        layout: union,
    });
    const direct = scatteredLens(f, i, fields, tagValue(union, n), n, body);
    const readOnly = f.reading.lenses.has(i.out.id);
    f.lenses.set(i.out.id, {
        ...(direct ? { forwarded: { expression: direct, rest: noFinish } } : {}),
        view,
        readOnly,
        finish: (output) => {
            const finishFields = () =>
                [...fields].reverse().forEach((field) => field.finish(output));
            // Nothing was put in the temporary, so the fields hold what they did.
            if (readOnly) {
                if (v.boxed) output.push(cc`${use('release_context')}(${contents});`);
                return finishFields();
            }
            const replacement = storage.get(view);
            if (Array.isArray(replacement))
                return unsupported('Constructor lens replacement shape');
            output.push({
                head: cc`if (${dot(replacement.expression, 'tag')} != ${tagValue(union, n)})`,
                body: ['abort();'],
            });
            let expression = payload(replacement.expression, union, n);
            if (v.boxed) {
                expression = declare(f, v.layout, expression, output);
                const box = variantField(replacement.expression, union, n);
                output.push(cc`${use('release_context')}(${box});`);
            }
            const inner: Data = { expression, layout: v.layout };
            const parts = fields.length === 1 ? [inner] : storage.parts(inner);
            fields.forEach((field, k) => storage.put(field.view, parts[k]!));
            finishFields();
        },
    });
}

/** What the field lenses of a constructor hold now, as its payload, of layout `id`. */
function lensContents({ low, storage }: FunctionState, fields: Lens[], id: string): Expr {
    const { cc, joinCode, zero } = low.code;
    const items = fields.map((field) => storage.get(field.view));
    if (items.length === 0) return zero(id);
    if (items.length === 1) return read(low, items[0]!, id);
    const types = low.layouts.layout(id).fields;
    return cc`(${low.names.type(id)}){${joinCode(
        items.map((d, k) => read(low, d, (types[k] as { layout: string }).layout)),
        ', ',
    )}}`;
}

/**
 * Over a scattered layout, field lenses that are addresses into storage
 * that outlives the frame need no temporary: the lens is the tag and
 * those addresses, and whoever restores it writes through them.
 */
function scatteredLens(
    f: FunctionState,
    i: Of<'lens-construct'>,
    fields: Lens[],
    tag: string,
    n: number,
    body: Statement[],
): string | undefined {
    const { storage } = f;
    const { cc, joinCode, member } = f.low.code;
    const id = i.out.layout;
    const scattered = f.low.layouts.sumParts(id);
    if (!scattered) return undefined;
    const pointers = variantPointers(scattered, n);
    let leaves: Data[] = fields.map((field) => storage.get(field.view));
    if (pointers.length > 1 && leaves.length === 1) leaves = storage.parts(leaves[0]!);
    const live = leaves.map((d) =>
        !Array.isArray(d) && d.address && d.heap ? d.address : undefined,
    );
    if (leaves.length !== pointers.length || live.some((a) => a === undefined)) return undefined;
    return declare(
        f,
        id,
        cc`(${f.low.names.type(id)}){.tag=${tag}${joinCode(
            pointers.map((p, k) => cc`, .${member(p.name)}=${live[k]!}`),
            '',
        )}}`,
        body,
        fresh(f),
        // Unused when the arm needs a callback instead, so prunable.
        { pure: true },
    );
}

export function lowerSwap(f: FunctionState, i: Of<'swap'>, body: Statement[], name: string): void {
    const { low, storage } = f;
    const { layout } = i.out;
    const lens = f.lenses.get(i.lens)!;
    const contents = storage.get(lens.view);
    // The old value is only read here; an unused one is just dropped.
    declare(f, layout, read(low, contents, layout), body, name, { pure: true });
    const given: Data = { expression: value(f, i.value), layout: f.outputLayouts.get(i.value)! };
    const live =
        Array.isArray(lens.view) || !f.inPlaceCells.has(lens.view.cell)
            ? undefined
            : !Array.isArray(contents) && contents.address
              ? contents
              : homeTracker(f).home(lens.view);
    if (live && !Array.isArray(live) && live.address && live.layout === given.layout) {
        // The box is the storage and nothing else can observe it, so the
        // store happens here and the field goes back to reading the box.
        body.push(low.code.cc`${through(low, live)} = ${given.expression};`);
        storage.put(lens.view, live);
    } else storage.put(lens.view, given);
    lens.finish(body);
    f.values.set(i.out.id, name);
}
