import { noFinish, type FunctionContext, type Lowerable, type Lowered } from './function.ts';
import { same, type Expr } from '@/src/backend/imperative/code.ts';
import { isEncodedWord, isEncodedChar, decodeLiteral } from '@/src/typed-ir/typed-ir.ts';
import { goBytes } from '../strings.ts';
import { expression as code, type Expression, type Data } from '../storage.ts';
import { variantPointers } from '@/src/backend/lens-storage.ts';
import { boxLayout } from '@/src/backend/storage.ts';
import type { Statement } from '../syntax.ts';
import type { PendingJoin, JoinGroup } from '../writeback.ts';
import type { GoLowering } from './module.ts';
import { goText } from './code.ts';
import { display } from './display.ts';
import { nothing } from './function.ts';
import { unsupported } from './layouts.ts';
import { duplicate } from './ownership.ts';
import { read } from './storage.ts';

/** Constructing, projecting and moving values. */
export function constructFamily(low: GoLowering, fn: FunctionContext) {
    const { endpoint, layout, onlyCase, reaches, sumParts, tagOf, variant } = low.layouts;
    const { tagValue, type } = low.names;
    const { dot, go, joinCode, member, payload, zero } = low.code;
    const { storage } = fn;
    const {
        block,
        constants,
        dataValues,
        fresh,
        home,
        inPlaceCells,
        lensSlots,
        lenses,
        literal,
        locals,
        outputLayouts,
        pendingJoins,
        places,
        reading,
        ref,
        rememberHome,
        through,
        values,
    } = fn;
    // Reserve the original sequencing point before a value is demanded. A
    // delayed load still precedes the calls/restoration that followed it in IR.
    const defer = (
        id: string,
        compute: (into: Statement[]) => Expr,
        body: Statement[],
        name = fresh(),
        pure = false,
        inline = false,
        load = false,
    ): Exclude<Data, Data[]> => {
        locals.reference(name);
        const at: Statement[] = [];
        body.push(at);
        let materialized = false;
        return {
            layout: id,
            key: name,
            expression: () => {
                if (!materialized) {
                    materialized = true;
                    const expr = compute(at);
                    at.push(
                        locals.declaration(name, type(id), expr, {
                            pure,
                            inline,
                            load,
                            zeroInitial: same(expr, zero(id)),
                        }),
                    );
                }
                return name;
            },
        };
    };
    const phi = (
        id: string,
        inputs: { data: Data; body: Statement[] }[] | (() => { data: Data; body: Statement[] }[]),
        body: Statement[],
        group?: JoinGroup,
    ): Data => {
        const items = () => (typeof inputs === 'function' ? inputs() : inputs);
        const l = layout(id);
        if (
            l.kind === 'record' &&
            l.fields.length &&
            l.fields.every((f) => f.kind === 'value' && f.name.startsWith('item'))
        )
            return l.fields.map((f, n) =>
                phi(
                    (f as { layout: string }).layout,
                    () =>
                        items().map((input) => ({
                            data: storage.parts(input.data)[n]!,
                            body: input.body,
                        })),
                    body,
                    group,
                ),
            );
        const name = fresh();
        const pending = { group, inputs: items, materialized: false };
        const result = defer(
            id,
            () => {
                pending.materialized = true;
                items().forEach((input) =>
                    input.body.push(locals.assign(name, read(low, input.data, id))),
                );
                return zero(id);
            },
            body,
            name,
        );
        if (group) pendingJoins.set(result, pending as PendingJoin);
        return result;
    };

    const snapshot = (data: Data, id: string, body: Statement[], name = fresh()): Data => {
        if (layout(id).kind === 'unit') return { expression: zero(id), layout: id };
        if (Array.isArray(data)) {
            const wrapped = onlyCase(id);
            return data.map((d, n) =>
                snapshot(
                    d,
                    wrapped
                        ? n
                            ? boxLayout(id)
                            : wrapped.layout
                        : (layout(id).fields[n] as { layout: string }).layout,
                    body,
                ),
            );
        }
        const result = defer(
            id,
            () => read(low, data, id),
            body,
            name,
            false,
            false,
            !!data.address,
        );
        if (data.constructed) {
            const variantLayout = variant(id, tagOf(id, data.constructed.name)).layout;
            return {
                ...result,
                constructed: {
                    name: data.constructed.name,
                    payload: snapshot(data.constructed.payload, variantLayout, body),
                },
            };
        }
        return result;
    };

    /** Language copy at this sequencing point, shared by canonical reads and
     * opaque native dup. Heap leaves must copy before a later write can run. */
    const copyRead = (
        data: Data,
        id: string,
        body: Statement[],
        name: string,
        shared: boolean,
    ): Data => {
        const source = snapshot(data, id, body, name);
        const copy = (data: Data, layoutId: string): Data =>
            Array.isArray(data)
                ? data.map((d, n) =>
                      copy(d, (layout(layoutId).fields[n] as { layout: string }).layout),
                  )
                : reaches(layoutId)
                  ? defer(
                        layoutId,
                        () => duplicate(low, read(low, data, layoutId), layoutId),
                        body,
                        fresh(),
                        true,
                    )
                  : data;
        return !shared && reaches(id) ? copy(source, id) : source;
    };

    const lowerConstruct = (
        i: Lowerable,
        body: Statement[],
        id: string,
        name: string,
        value: (id: string) => Expr,
        datum: (id: string) => Data,
    ): Lowered | undefined => {
        let expr!: Expression;
        let constructed: { name: string; payload: Data } | undefined;
        /** Constructing, projecting and moving values. */
        switch (i.op) {
            case 'constant':
                expr = literal(i.value, id);
                constants.add(String(expr));
                // The shared passes fold Ints, Floats and Bools; others are text.
                if (i.value !== null && !isEncodedChar(i.value) && !isEncodedWord(i.value))
                    expr = locals.scalar(
                        String(expr),
                        typeof i.value === 'boolean'
                            ? i.value
                            : (decodeLiteral(i.value) as number | bigint),
                    );
                break;
            case 'string':
                // Parts were evaluated in source order; concatenation consumes them.
                expr = () =>
                    joinCode(
                        [
                            goBytes(i.head),
                            ...i.parts.flatMap((part) => [
                                display(low, outputLayouts.get(part.value)!, value(part.value)),
                                goBytes(part.tail),
                            ]),
                        ].filter((piece) => !same(piece, '""')),
                        ' + ',
                    ) || '""';
                break;
            case 'construct': {
                const variantLayout = variant(id, tagOf(id, i.name)).layout;
                constructed = {
                    name: i.name,
                    payload:
                        i.items.length === 0
                            ? { expression: zero(variantLayout), layout: variantLayout }
                            : i.items.length === 1
                              ? datum(i.items[0]!)
                              : i.items.map(datum),
                };
                const construction: Statement[] = [];
                body.push(construction);
                expr = () => {
                    const n = tagOf(id, i.name),
                        v = variant(id, n),
                        l = layout(v.layout);
                    let contents =
                        i.items.length === 0
                            ? zero(v.layout)
                            : i.items.length === 1
                              ? value(i.items[0]!)
                              : go`${type(v.layout)}{${joinCode(
                                    i.items.map(
                                        (it, k) => go`${member(l.fields[k]!.name)}: ${value(it)}`,
                                    ),
                                    ', ',
                                )}}`;
                    if (v.boxed) {
                        const box = fresh();
                        construction.push(
                            locals.declaration(
                                box,
                                goText`*${type(v.layout)}`,
                                go`new(${type(v.layout)})`,
                            ),
                        );
                        construction.push(go`*${box} = ${contents}`);
                        contents = box;
                    }
                    return go`${type(id)}{tag: ${tagValue(id, n)}, v${n}: ${contents}}`;
                };
                break;
            }
            case 'tuple': {
                dataValues.set(i.out.id, i.items.map(datum));
                expr = () => {
                    const l = layout(id);
                    if (!l.fields.length) {
                        return go`${type(id)}{}`;
                    } else {
                        const items = i.items.map(value);
                        const fieldInits = items.map(
                            (item, idx) => go`${member(l.fields[idx]!.name)}: ${item}`,
                        );
                        return locals.aggregate(
                            go`${type(id)}{${joinCode(fieldInits, ', ')}}`,
                            items,
                        );
                    }
                };
                break;
            }
            case 'copy-read':
            case 'scalar-read': {
                const copied = copyRead(
                    storage.get(ref(i.slot)),
                    id,
                    body,
                    name,
                    i.out.type.tag === 'plain' && i.out.type.mode === 'shared',
                );
                dataValues.set(i.out.id, copied);
                values.set(i.out.id, () => read(low, copied, id));
                return undefined;
            }
            case 'move': {
                const contents = storage.get(ref(i.slot));
                rememberHome(ref(i.slot));
                // A scattered lens is read through its pointers when matched, so there is
                // no union to copy out now.
                const moved =
                    !Array.isArray(contents) && contents.scattered
                        ? contents
                        : snapshot(contents, id, body, name);
                storage.put(ref(i.slot), nothing(low));
                dataValues.set(i.out.id, moved);
                values.set(i.out.id, () => read(low, moved, id));
                return undefined;
            }
            case 'acquire':
                lensSlots.set(i.out.id, i.slot);
                lenses.set(i.out.id, {
                    view: ref(i.slot),
                    finish: noFinish,
                    readOnly: reading.lenses.has(i.out.id),
                });
                return undefined;
            case 'lens-tuple':
                if (i.items.every((v) => lenses.get(v)!.finish === noFinish)) {
                    lenses.set(i.out.id, {
                        view: i.items.map((v) => lenses.get(v)!.view),
                        readOnly: reading.lenses.has(i.out.id),
                        finish: noFinish,
                    });
                    return undefined;
                }
                lenses.set(i.out.id, {
                    view: i.items.map((v) => lenses.get(v)!.view),
                    readOnly: reading.lenses.has(i.out.id),
                    finish: (body) => i.items.forEach((v) => lenses.get(v)!.finish(body)),
                });
                return undefined;
            case 'lens-construct': {
                // The temporary holds the value built from the field lenses' current
                // contents (a read: ownership stays explicit in the IR); restoration
                // checks the tag and writes each payload field back.
                const union = endpoint(id, 'read');
                const n = tagOf(union, i.name),
                    v = variant(union, n);
                if (v.boxed) return unsupported('Constructor lens over a boxed variant');
                const fields = i.items.map((item) => lenses.get(item)!);
                const l = layout(v.layout);
                const items = fields.map((f) => storage.get(f.view));
                const contents: Expr =
                    items.length === 0
                        ? zero(v.layout)
                        : items.length === 1
                          ? read(low, items[0]!, v.layout)
                          : go`${type(v.layout)}{${joinCode(
                                items.map(
                                    (d, k) =>
                                        go`${member(l.fields[k]!.name)}: ${read(low, d, (l.fields[k] as { layout: string }).layout)}`,
                                ),
                                ', ',
                            )}}`;
                const view = storage.own({
                    expression: go`${type(union)}{tag: ${tagValue(union, n)}, v${n}: ${contents}}`,
                    layout: union,
                });
                // Over a scattered layout, field lenses that are addresses into storage that
                // outlives the frame need no temporary: the lens is the tag and those
                // addresses, and whoever restores it writes through them.
                const scattered = sumParts(id);
                let direct: string | undefined;
                if (scattered) {
                    const pointers = variantPointers(scattered, n);
                    let leaves: Data[] = fields.map((f) => storage.get(f.view));
                    if (pointers.length > 1 && leaves.length === 1)
                        leaves = storage.parts(leaves[0]!);
                    const live = leaves.map((d) =>
                        !Array.isArray(d) && d.address && d.heap ? d.address : undefined,
                    );
                    if (leaves.length === pointers.length && live.every((a) => a !== undefined)) {
                        // Unused when the arm needs a callback instead, so prunable.
                        direct = fresh();
                        body.push(
                            locals.declaration(
                                direct,
                                type(id),
                                go`${type(id)}{tag: ${tagValue(union, n)}${joinCode(
                                    pointers.map((p, k) => go`, ${member(p.name)}: ${live[k]!}`),
                                    '',
                                )}}`,
                                { pure: true },
                            ),
                        );
                    }
                }
                lenses.set(i.out.id, {
                    ...(direct ? { forwarded: { expression: direct, rest: noFinish } } : {}),
                    view,
                    readOnly: reading.lenses.has(i.out.id),
                    finish: (output) => {
                        // Nothing was put in the temporary, so the fields hold what they did.
                        if (reading.lenses.has(i.out.id))
                            return fields.forEach((f) => f.finish(output));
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
                        const inner: Data = {
                            expression: payload(target, union, n),
                            layout: v.layout,
                        };
                        const parts = fields.length === 1 ? [inner] : storage.parts(inner);
                        fields.forEach((f, k) => storage.put(f.view, parts[k]!));
                        fields.forEach((f) => f.finish(output));
                    },
                });
                return undefined;
            }
            case 'swap': {
                const lens = lenses.get(i.lens)!;
                const contents = storage.get(lens.view);
                const old = snapshot(contents, id, body, name);
                const live =
                    Array.isArray(lens.view) || !inPlaceCells.has(lens.view.cell)
                        ? undefined
                        : !Array.isArray(contents) && contents.address
                          ? contents
                          : home(lens.view);
                if (
                    live &&
                    !Array.isArray(live) &&
                    live.address &&
                    live.layout === outputLayouts.get(i.value)
                ) {
                    // The box is the storage and nothing else can observe it, so the
                    // store happens here (after the old value's reserved read) and the
                    // field goes back to reading the box.
                    body.push(go`${through(live)} = ${value(i.value)}`);
                    storage.put(lens.view, live);
                } else storage.put(lens.view, datum(i.value));
                lens.finish(body);
                dataValues.set(i.out.id, old);
                values.set(i.out.id, () => read(low, old, id));
                return undefined;
            }
            case 'aslens': {
                const view = storage.own(datum(i.initial));
                places.set(i.backing, view);
                lenses.set(i.out.id, {
                    view,
                    finish: (output) => {
                        block(i.cleanup, output);
                    },
                });
                return undefined;
            }
        }
        return { expr, constructed };
    };
    return { defer, phi, snapshot, copyRead, lowerConstruct };
}
