import { same, type Expr } from '@/src/backend/imperative/code.ts';
import type { Completion } from '@/src/backend/lens-forward.ts';
import { homogeneous, sameStorage } from '@/src/backend/lens-focus.ts';
import type { Data } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { fingerprint } from '../types.ts';
import { goText } from './code.ts';
import type { GoLowering } from './module.ts';
import { declare, defer, type FunctionState, type Lens } from './state.ts';
import { noFinish, read } from './storage.ts';

/** A lens as an argument of a call, and what ends it after the call. */
export type Adapter = { expression: Expr; finish: Completion };

/** The struct made for one call that a lens argument points into. */
type Backing = {
    readonly name: string;
    /** It is on the heap, since the call may keep a pointer into it. */
    readonly escapes: boolean;
    readonly fields: { name: string; type: string }[];
    /** What fills it before the call. */
    readonly initial: Statement[];
    /** What each endpoint denotes after the call: its own live storage or the backing. */
    readonly live: Map<string, Data>;
};

/**
 * Adapt input/output backing at calls. Escaping calls use heap backing, so
 * a returned continuation never retains a pointer into the caller frame.
 */
export function adapt(
    f: FunctionState,
    lens: Lens,
    id: string,
    escapes: boolean,
    body: Statement[],
): Adapter {
    const { low, locals, storage } = f;
    const { layout } = low.layouts;
    const { use } = low.names;
    const { go } = low.code;
    // A synchronous call over storage that needs no restoration can reuse
    // live endpoint addresses; the call's results stay in whatever it points at.
    const reusable = !escapes && lens.finish === noFinish && homogeneous(layout, id);
    if (reusable) {
        const data = storage.get(lens.view);
        const existing = f.physicalLenses.find(
            (p) => p.layout === id && sameStorage(storage, data, p.data),
        );
        if (existing) return { expression: existing.expression, finish: noFinish };
    }
    const name = locals.reference(goText`back${low.registry.nextHelper()}`);
    locals.mutable(name);
    const backing: Backing = { name, escapes, fields: [], initial: [], live: new Map() };
    const expression = pointInto(f, backing, lens, id, '');
    // Every endpoint was already live storage: there is nothing to stage.
    if (!backing.fields.length) return { expression, finish: lens.finish };
    const type = backingType(low, backing);
    body.push(
        locals.declaration(
            name,
            (escapes ? '*' : '') + type,
            escapes ? go`new(${use(type)})` : go`${use(type)}{}`,
            { zeroInitial: !escapes },
        ),
        ...backing.initial,
    );
    if (reusable) {
        const data = liveData(low, backing, id);
        return { expression, finish: () => storage.put(lens.view, data) };
    }
    const arg = declare(f, id, expression, body);
    return { expression: arg, finish: (body) => finishBacking(f, lens, arg, id, body) };
}

/** Gives what the call left in the backing that `arg` points into to the owner of `lens`. */
function finishBacking(
    f: FunctionState,
    lens: Lens,
    arg: string,
    id: string,
    body: Statement[],
): void {
    const { low } = f;
    // The backing was only lent; the owner holds what it did.
    if (!lens.readOnly) {
        const replacement = low.layouts.endpoint(id, 'replacement');
        const result = defer(
            f,
            replacement,
            () => read(low, written(low, arg, id), replacement),
            body,
        );
        f.storage.put(lens.view, result);
    }
    lens.finish(body);
}

/**
 * A lens of layout `id` on the part of `lens` at `path`, which adds to the backing a field for
 * each endpoint that needs one.
 */
function pointInto(f: FunctionState, backing: Backing, lens: Lens, id: string, path: string): Expr {
    const { low, storage } = f;
    const { type } = low.names;
    const { go, joinCode, member, zero } = low.code;
    const { name, escapes, fields, initial, live } = backing;
    const l = low.layouts.layout(id),
        input = l.fields.find((f) => f.name === 'read');
    if (input?.kind === 'pointer' && input.layout) {
        const output = l.fields.find((f) => f.name === 'replacement');
        const d = storage.get(storage.project(lens.view, path ? path.split('.').map(Number) : []));
        // An endpoint already over live storage is pointed at, not copied.
        if (
            lens.finish === noFinish &&
            !output &&
            !Array.isArray(d) &&
            d.layout === input.layout &&
            d.address &&
            // An escaping call may keep the pointer, so only a heap box's storage qualifies.
            (!escapes || d.heap)
        ) {
            live.set(path, d);
            return go`${type(id)}{read: ${d.address}}`;
        }
        const n = fields.length,
            r = `read${n}`,
            w = output ? `write${n}` : r;
        live.set(path, {
            expression: go`${name}.${member(w)}`,
            address: go`&${name}.${member(w)}`,
            lvalue: go`${name}.${member(w)}`,
            layout: output?.kind === 'pointer' && output.layout ? output.layout : input.layout,
        });
        fields.push({ name: r, type: type(input.layout) });
        const contents = read(low, d, input.layout);
        if (!same(contents, zero(input.layout)))
            initial.push(go`${name}.${member(r)} = ${contents}`);
        // Every adapter creates (or resets) its backing before
        // filling the read fields. Replacement fields start zero.
        if (output?.kind === 'pointer' && output.layout)
            fields.push({ name: w, type: type(output.layout) });
        return go`${type(id)}{read: &${name}.${member(r)}${output ? go`, replacement: &${name}.${member(w)}` : ''}}`;
    }
    return go`${type(id)}{${joinCode(
        l.fields
            .filter((f) => f.name.startsWith('item'))
            .map(
                (field, i) =>
                    go`${member(field.name)}: ${pointInto(f, backing, lens, (field as { layout: string }).layout, path ? path + '.' + i : String(i))}`,
            ),
        ', ',
    )}}`;
}

/** The type of a backing struct. Identical backings (same field types) share one definition. */
function backingType(low: GoLowering, { fields }: Backing): string {
    const { backingTypes, declare } = low.registry;
    const members = fields.map((f) => `${f.name} ${f.type}`);
    const key = members.join(';');
    const existing = backingTypes.get(key);
    if (existing) return existing;
    const label = fields
        .map((f) => f.type)
        .join('_')
        .replace(/[^A-Za-z_0-9]/g, '_')
        .slice(0, 50);
    const name = low.names.package.unique(`Backing_${label}_${fingerprint(key)}`);
    backingTypes.set(key, name);
    declare(
        name,
        `type ${name} struct {\n${members.map((m) => `\t${m}`).join('\n')}\n}`,
        fields.map((f) => f.type),
    );
    return name;
}

/** What a lens on `backing` denotes after the call, when no part of it has to be restored. */
const liveData = (low: GoLowering, backing: Backing, id: string, path = ''): Data =>
    backing.live.get(path) ??
    low.layouts
        .layout(id)
        .fields.filter((f) => f.name.startsWith('item'))
        .map((f, n) =>
            liveData(
                low,
                backing,
                (f as { layout: string }).layout,
                path ? path + '.' + n : String(n),
            ),
        );

/** What the call left at each endpoint of the lens `expr`. */
function written(low: GoLowering, expr: Expr, id: string): Data {
    const { dot, star } = low.code;
    const l = low.layouts.layout(id),
        output =
            l.fields.find((f) => f.name === 'replacement') ??
            l.fields.find((f) => f.name === 'read');
    if (output?.kind === 'pointer' && output.layout)
        return { expression: star(dot(expr, output.name)), layout: output.layout };
    return l.fields
        .filter((f) => f.name.startsWith('item'))
        .map((f) => written(low, dot(expr, f.name), (f as { layout: string }).layout));
}
