import { same, type Expr } from '@/src/backend/imperative/code.ts';
import { homeTracker } from '@/src/backend/lens-focus.ts';
import { variantPointers } from '@/src/backend/lens-storage.ts';
import { decodeLiteral, isEncodedChar, isEncodedWord } from '@/src/typed-ir/typed-ir.ts';
import { expression as code, type Data } from '../storage.ts';
import { goAppendString, goBytes, goExtendDeclarations, goExtendString } from '../strings.ts';
import type { Statement } from '../syntax.ts';
import { copyRead, snapshot } from './copies.ts';
import { display } from './display.ts';
import { unsupported } from './layouts.ts';
import { literal } from './literals.ts';
import type { GoLowering } from './module.ts';
import type { Operands } from './operands.ts';
import { through } from './projections.ts';
import {
    fresh,
    newBox,
    nothing,
    ref,
    type FunctionState,
    type Lens,
    type LowerBlock,
    type Lowered,
    type Of,
} from './state.ts';
import { noFinish, read } from './storage.ts';

export function lowerConstant(f: FunctionState, i: Of<'constant'>): Lowered {
    const expr = literal(f.low, i.value, i.out.layout);
    f.constants.add(String(expr));
    if (i.value === null || isEncodedChar(i.value) || isEncodedWord(i.value))
        return { expr, unnamed: true };
    // The shared passes fold Ints, Floats and Bools; others are text.
    const scalar =
        typeof i.value === 'boolean' ? i.value : (decodeLiteral(i.value) as number | bigint);
    return { expr: f.locals.scalar(String(expr), scalar), unnamed: true };
}

/** Parts were evaluated in source order; concatenation consumes them. */
export const lowerString = (f: FunctionState, i: Of<'string'>, { value }: Operands): Lowered => ({
    expr: () => {
        const { go, joinCode } = f.low.code;
        const pieces = [
            goBytes(i.head),
            ...i.parts.flatMap((part) => [
                display(f.low, f.outputLayouts.get(part.value)!, value(part.value)),
                goBytes(part.tail),
            ]),
        ].filter((piece) => !same(piece, '""'));
        const first = i.head === '' ? i.parts[0] : undefined;
        const extendsString =
            first &&
            pieces.length > 1 &&
            f.low.layouts.layout(f.outputLayouts.get(first.value)!).kind === 'string' &&
            !String(value(first.value)).startsWith('"');
        return extendsString
            ? go`${appendString(f.low, pieces.length - 1)}(${joinCode(pieces, ', ')})`
            : joinCode(pieces, ' + ') || '""';
    },
    removable: true,
});

/** The function that adds `count` parts to the end of a string, declared when first called. */
function appendString(low: GoLowering, count: number): string {
    const { declareOnce, hostFunction, hostImports } = low.registry;
    hostImports.add('strings').add('sync').add('unsafe');
    for (const [name, text, uses] of goExtendDeclarations) declareOnce(name, text, uses);
    hostFunction('extendString', () => goExtendString);
    return hostFunction(`appendString${count}`, () => goAppendString(count));
}

export function lowerConstruct(
    f: FunctionState,
    i: Of<'construct'>,
    body: Statement[],
    { datum, value }: Operands,
): Lowered {
    const { layout, onlyCase, tagOf, variant } = f.low.layouts;
    const { tagValue, type } = f.low.names;
    const { go, joinCode, member, zero } = f.low.code;
    const id = i.out.layout,
        n = tagOf(id, i.name),
        v = variant(id, n);
    const payload: Data =
        i.items.length === 0
            ? { expression: zero(v.layout), layout: v.layout }
            : i.items.length === 1
              ? datum(i.items[0]!)
              : i.items.map(datum);
    const construction: Statement[] = [];
    body.push(construction);
    return {
        expr: () => {
            const { fields } = layout(v.layout);
            let contents =
                i.items.length === 0
                    ? zero(v.layout)
                    : i.items.length === 1
                      ? value(i.items[0]!)
                      : go`${type(v.layout)}{${joinCode(
                            i.items.map(
                                (item, k) => go`${member(fields[k]!.name)}: ${value(item)}`,
                            ),
                            ', ',
                        )}}`;
            if (v.boxed) contents = newBox(f, v.layout, contents, construction);
            return go`${type(id)}{tag: ${tagValue(id, n)}, v${n}: ${contents}}`;
        },
        constructed: { name: i.name, payload },
        // Naming a wrapper's box does nothing, and reaching into
        // it may leave the wrapper itself unread.
        removable: !!onlyCase(id),
    };
}

export function lowerTuple(f: FunctionState, i: Of<'tuple'>, { datum, value }: Operands): Lowered {
    const { go, joinCode, member } = f.low.code;
    const { type } = f.low.names;
    const { layout } = i.out;
    f.dataValues.set(i.out.id, i.items.map(datum));
    const expr = () => {
        const { fields } = f.low.layouts.layout(layout);
        if (!fields.length) return go`${type(layout)}{}`;
        const items = i.items.map(value);
        const named = items.map((item, k) => go`${member(fields[k]!.name)}: ${item}`);
        return f.locals.aggregate(go`${type(layout)}{${joinCode(named, ', ')}}`, items);
    };
    return { expr, removable: true };
}

export function lowerRead(
    f: FunctionState,
    i: Of<'copy-read' | 'scalar-read'>,
    body: Statement[],
    name: string,
): void {
    const { id, layout, type } = i.out;
    const shared = type.tag === 'plain' && type.mode === 'shared';
    const copy = copyRead(f, f.storage.get(ref(f, i.slot)), layout, body, name, shared);
    f.dataValues.set(id, copy);
    f.values.set(id, () => read(f.low, copy, layout));
}

export function lowerMove(f: FunctionState, i: Of<'move'>, body: Statement[], name: string): void {
    const { id, layout } = i.out;
    const view = ref(f, i.slot);
    const contents = f.storage.get(view);
    homeTracker(f).rememberHome(view);
    // A scattered lens is read through its pointers when matched, so there is
    // no union to copy out now.
    const moved =
        !Array.isArray(contents) && contents.scattered
            ? contents
            : snapshot(f, contents, layout, body, name);
    f.storage.put(view, nothing(f.low));
    f.dataValues.set(id, moved);
    f.values.set(id, () => read(f.low, moved, layout));
}

export function lowerAsLens(
    f: FunctionState,
    i: Of<'aslens'>,
    { datum }: Operands,
    lowerBlock: LowerBlock,
): void {
    const view = f.storage.own(datum(i.initial));
    f.places.set(i.backing, view);
    f.lenses.set(i.out.id, {
        view,
        finish: (output) => void lowerBlock(f, i.cleanup, output),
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
            : (body) => i.items.forEach((v) => lenses.get(v)!.finish(body)),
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
    const { tagValue, type } = low.names;
    const { dot, go, payload } = low.code;
    const union = endpoint(i.out.layout, 'read');
    const n = tagOf(union, i.name),
        v = variant(union, n);
    if (v.boxed) return unsupported('Constructor lens over a boxed variant');
    const fields = i.items.map((item) => f.lenses.get(item)!);
    const contents = lensContents(f, fields, v.layout);
    const view = storage.own({
        expression: go`${type(union)}{tag: ${tagValue(union, n)}, v${n}: ${contents}}`,
        layout: union,
    });
    const direct = scatteredLens(f, i, fields, tagValue(union, n), n, body);
    const readOnly = f.reading.lenses.has(i.out.id);
    f.lenses.set(i.out.id, {
        ...(direct ? { forwarded: { expression: direct, rest: noFinish } } : {}),
        view,
        readOnly,
        finish: (output) => {
            // Nothing was put in the temporary, so the fields hold what they did.
            if (readOnly) return fields.forEach((field) => field.finish(output));
            const replacement = storage.get(view);
            if (Array.isArray(replacement))
                return unsupported('Constructor lens replacement shape');
            const target = code(replacement.expression);
            output.push({
                kind: 'if',
                arms: [
                    {
                        condition: go`${dot(target, 'tag')} != ${tagValue(union, n)}`,
                        body: ['panic("constructor lens tag mismatch")'],
                    },
                ],
            });
            const inner: Data = { expression: payload(target, union, n), layout: v.layout };
            const parts = fields.length === 1 ? [inner] : storage.parts(inner);
            fields.forEach((field, k) => storage.put(field.view, parts[k]!));
            fields.forEach((field) => field.finish(output));
        },
    });
}

/** What the field lenses of a constructor hold now, as its payload, of layout `id`. */
function lensContents({ low, storage }: FunctionState, fields: Lens[], id: string): Expr {
    const { go, joinCode, member, zero } = low.code;
    const items = fields.map((field) => storage.get(field.view));
    if (items.length === 0) return zero(id);
    if (items.length === 1) return read(low, items[0]!, id);
    const types = low.layouts.layout(id).fields;
    return go`${low.names.type(id)}{${joinCode(
        items.map(
            (d, k) =>
                go`${member(types[k]!.name)}: ${read(low, d, (types[k] as { layout: string }).layout)}`,
        ),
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
    const { type } = f.low.names;
    const { go, joinCode, member } = f.low.code;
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
    const direct = fresh(f);
    body.push(
        f.locals.declaration(
            direct,
            type(id),
            go`${type(id)}{tag: ${tag}${joinCode(
                pointers.map((p, k) => go`, ${member(p.name)}: ${live[k]!}`),
                '',
            )}}`,
            // Unused when the arm needs a callback instead, so prunable.
            { pure: true },
        ),
    );
    return direct;
}

export function lowerSwap(
    f: FunctionState,
    i: Of<'swap'>,
    body: Statement[],
    name: string,
    { datum, value }: Operands,
): void {
    const { low, storage } = f;
    const { id, layout } = i.out;
    const lens = f.lenses.get(i.lens)!;
    const contents = storage.get(lens.view);
    const old = snapshot(f, contents, layout, body, name);
    const live =
        Array.isArray(lens.view) || !f.inPlaceCells.has(lens.view.cell)
            ? undefined
            : !Array.isArray(contents) && contents.address
              ? contents
              : homeTracker(f).home(lens.view);
    if (
        live &&
        !Array.isArray(live) &&
        live.address &&
        live.layout === f.outputLayouts.get(i.value)
    ) {
        // The box is the storage and nothing else can observe it, so the
        // store happens here (after the old value's reserved read) and the
        // field goes back to reading the box.
        body.push(low.code.go`${through(low, live)} = ${value(i.value)}`);
        storage.put(lens.view, live);
    } else storage.put(lens.view, datum(i.value));
    lens.finish(body);
    f.dataValues.set(id, old);
    f.values.set(id, () => read(low, old, layout));
}
