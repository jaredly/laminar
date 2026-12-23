import { isEncodedWord, isEncodedChar, decodeLiteral } from '@/src/typed-ir/typed-ir.ts';
import { variantPointers } from '@/src/backend/lens-storage.ts';
import { cBytes, appendFunction } from '../strings.ts';
import type { Statement } from '../syntax.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Data } from '../storage.ts';
import type { FunctionContext, Lowerable, Lowered } from './function.ts';
import type { LowerContext } from './context.ts';

/** Constructing, projecting and moving values. Moved verbatim out of `lowerC`; `ctx` and `fn` carry what these bodies read. */
export function constructFamily(ctx: LowerContext, fn: FunctionContext) {
    const {
        cc,
        dot,
        drop,
        duplicate,
        endpoint,
        joinCode,
        layout,
        member,
        noFinish,
        payload,
        read,
        shareValue,
        storage,
        sumParts,
        tagOf,
        tagValue,
        type,
        unit,
        unsupported,
        use,
        variant,
        zero,
    } = ctx;
    const {
        block,
        cell,
        declare,
        fresh,
        home,
        inPlaceCells,
        lensSlots,
        lenses,
        literal,
        locals,
        outputLayouts,
        places,
        reading,
        ref,
        rememberHome,
        through,
        value,
        values,
    } = fn;
    const lowerConstruct = (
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
        /** Constructing, projecting and moving values. */
        switch (i.op) {
            case 'aslens': {
                const payload = outputLayouts.get(i.initial)!;
                const view = storage.own({
                    expression: value(i.initial),
                    layout: payload,
                });
                places.set(i.backing, view);
                lenses.set(i.out.id, {
                    view,
                    finish: (output) => {
                        const result = block(i.cleanup, output);
                        drop({ expression: result, layout: i.cleanup.layout }, output);
                    },
                });
                return undefined;
            }
            case 'constant':
                expr = literal(i.value, id);
                // The shared passes fold Ints, Floats and Bools; others are text.
                if (i.value !== null && !isEncodedChar(i.value) && !isEncodedWord(i.value))
                    expr = locals.scalar(
                        String(expr),
                        typeof i.value === 'boolean'
                            ? i.value
                            : (decodeLiteral(i.value) as number | bigint),
                    );
                pure = true;
                break;
            case 'string': {
                const head = cBytes(i.head);
                if (!i.parts.length) {
                    expr = cc`${use('string_new')}(${head.literal}, ${head.length})`;
                    break;
                }
                // Parts were evaluated in source order; appending consumes each one.
                const builder = fresh();
                cell(builder, 'string_builder', undefined, body);
                body.push(
                    cc`${use('builder_bytes')}(&${builder}, ${head.literal}, ${head.length});`,
                );
                const bytes = (text: string) => {
                    const { literal, length } = cBytes(text);
                    body.push(cc`${use('builder_bytes')}(&${builder}, ${literal}, ${length});`);
                };
                const append = (id: string, expr: Expr, nested: boolean) => {
                    const l = layout(id);
                    if (l.kind === 'unit') {
                        body.push(cc`(void)${expr};`);
                        bytes('()');
                    } else if (l.kind === 'record') {
                        bytes('(');
                        l.fields.forEach((f, i) => {
                            if (f.kind !== 'value')
                                return unsupported('Invalid tuple display layout');
                            if (i) bytes(', ');
                            append(f.layout, dot(expr, f.name), true);
                        });
                        bytes(')');
                    } else {
                        const name =
                            nested && l.kind === 'string'
                                ? 'builder_quoted'
                                : appendFunction(l.kind);
                        body.push(cc`${use(name)}(&${builder}, ${expr});`);
                    }
                };
                for (const part of i.parts) {
                    append(outputLayouts.get(part.value)!, value(part.value), false);
                    bytes(part.tail);
                }
                expr = cc`${use('builder_finish')}(&${builder})`;
                break;
            }
            case 'construct': {
                const n = tagOf(id, i.name),
                    v = variant(id, n);
                let contents =
                    i.items.length === 0
                        ? zero(v.layout)
                        : i.items.length === 1
                          ? value(i.items[0]!)
                          : cc`(${type(v.layout)}){${joinCode(i.items.map(value), ', ')}}`;
                if (v.boxed) {
                    const box = fresh();
                    cell(
                        box,
                        `${type(v.layout)} *`,
                        cc`${use('allocate_context')}(sizeof *${box})`,
                        body,
                    );
                    body.push(cc`*${box} = ${contents};`);
                    contents = box;
                }
                expr = cc`(${type(id)}){.tag=${tagValue(id, n)}, .as.v${n}=${contents}}`;
                // A by-value union nothing reads builds no side effect.
                removable = !v.boxed;
                break;
            }
            case 'tuple':
                expr = cc`(${type(id)}){${joinCode(i.items.map(value), ', ') || '0'}}`;
                removable = true;
                break;
            case 'copy-read':
            case 'scalar-read': {
                // Language scalars include immutable String. Its C backing
                // still requires owned-copy or shared-retain semantics.
                const source = read(storage.get(ref(i.slot)), id);
                expr =
                    i.out.type.tag === 'plain' && i.out.type.mode === 'shared'
                        ? shareValue(source, id)
                        : duplicate(source, id);
                break;
            }
            case 'move':
                removable = true;
                rememberHome(ref(i.slot));
                expr = read(storage.get(ref(i.slot)), id);
                storage.put(ref(i.slot), {
                    expression: zero(unit.id),
                    layout: unit.id,
                });
                break;
            case 'acquire':
                lensSlots.set(i.out.id, i.slot);
                lenses.set(i.out.id, {
                    view: ref(i.slot),
                    finish: noFinish,
                    readOnly: reading.lenses.has(i.out.id),
                });
                return undefined;
            case 'lens-tuple':
                // A tuple of lenses that need no restoration needs none itself.
                lenses.set(i.out.id, {
                    view: i.items.map((v) => lenses.get(v)!.view),
                    readOnly: reading.lenses.has(i.out.id),
                    finish: i.items.every((v) => lenses.get(v)!.finish === noFinish)
                        ? noFinish
                        : (body) => i.items.forEach((v) => lenses.get(v)!.finish(body)),
                });
                return undefined;
            case 'lens-construct': {
                // A constructor of lenses has no storage of its own. Its temporary
                // holds the value built from the field lenses' current contents (a
                // read, not a move: ownership stays explicit in the IR), and
                // restoration checks the tag and writes each payload field back.
                const union = endpoint(id, 'read');
                const n = tagOf(union, i.name),
                    v = variant(union, n);
                if (v.boxed) return unsupported('Constructor lens over a boxed variant');
                const fields = i.items.map((item) => lenses.get(item)!);
                const contents = (): Expr => {
                    const items = fields.map((f) => storage.get(f.view));
                    if (items.length === 0) return zero(v.layout);
                    if (items.length === 1) return read(items[0]!, v.layout);
                    const types = layout(v.layout).fields;
                    return cc`(${type(v.layout)}){${joinCode(
                        items.map((d, k) => read(d, (types[k] as { layout: string }).layout)),
                        ', ',
                    )}}`;
                };
                const view = storage.own({
                    expression: cc`(${type(union)}){.tag=${tagValue(union, n)}, .as.v${n}=${contents()}}`,
                    layout: union,
                });
                // Over a scattered layout, field lenses that are addresses into storage
                // that outlives the frame need no temporary: the lens is the tag and
                // those addresses, and whoever restores it writes through them.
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
                    if (leaves.length === pointers.length && live.every((a) => a !== undefined))
                        direct = declare(
                            id,
                            cc`(${type(id)}){.tag=${tagValue(union, n)}${joinCode(
                                pointers.map((p, k) => cc`, .${member(p.name)}=${live[k]!}`),
                                '',
                            )}}`,
                            body,
                            fresh(),
                            // Unused when the arm needs a callback instead, so prunable.
                            { pure: true },
                        );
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
                        output.push({
                            head: cc`if (${dot(replacement.expression, 'tag')} != ${tagValue(union, n)})`,
                            body: ['abort();'],
                        });
                        const inner: Data = {
                            expression: payload(replacement.expression, union, n),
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
                expr = read(contents, id);
                // The old value is only read here; an unused one is just dropped.
                declare(id, expr, body, name, { pure: true });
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
                    // store happens here and the field goes back to reading the box.
                    body.push(cc`${through(live)} = ${value(i.value)};`);
                    storage.put(lens.view, live);
                } else
                    storage.put(lens.view, {
                        expression: value(i.value),
                        layout: outputLayouts.get(i.value)!,
                    });
                lens.finish(body);
                values.set(i.out.id, name);
                return undefined;
            }
        }
        return { expr, pure, removable, effect };
    };
    return { lowerConstruct };
}
