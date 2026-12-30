import { structuralEqual } from '@/src/structural-equal.ts';
import { same, type Expr } from '@/src/backend/imperative/code.ts';
import type { Completion } from '@/src/backend/lens-forward.ts';
import { homogeneous, sameStorage } from '@/src/backend/lens-focus.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import type { Data } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { cText } from './code.ts';
import type { CLowering } from './module.ts';
import { cell, declare, storeLent, type FunctionState, type Lens } from './state.ts';
import { noFinish, read } from './storage.ts';

/** A lens as an argument of a call, and what ends it after the call. */
export type Adapter = { expression: string; finish: Completion };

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
    const { storage } = f;
    const { layout } = f.low.layouts;
    // A synchronous call over storage that needs no restoration can reuse
    // live endpoint addresses; the call's results stay in whatever it points at.
    const reusable = !escapes && lens.finish === noFinish && homogeneous(layout, id);
    if (reusable) {
        // An incoming lens is passed on as it is, with nothing left to write back after the call.
        storeLent(f, lens.view, body);
        const data = storage.get(lens.view);
        const existing = f.parameters.find(
            (p) => p.layout === id && sameStorage(storage, data, p.live),
        );
        if (existing) return { expression: existing.expression, finish: noFinish };
    }
    return (
        passAddress(f, lens, id, escapes, body) ?? passBacking(f, lens, id, escapes, reusable, body)
    );
}

/**
 * A same-layout lens over live storage (a field of an in-place box, or an
 * incoming lens) is passed by address: nothing is copied or restored.
 */
function passAddress(
    f: FunctionState,
    lens: Lens,
    id: string,
    escapes: boolean,
    body: Statement[],
): Adapter | undefined {
    const { storage } = f;
    const { type } = f.low.names;
    const l = f.low.layouts.layout(id),
        input = l.fields.find((f) => f.name === 'read');
    if (
        input?.kind !== 'pointer' ||
        !input.layout ||
        l.fields.some((f) => f.name === 'replacement')
    )
        return undefined;
    const live = storage.get(lens.view);
    // An escaping call may keep the pointer, so only storage a heap box owns qualifies.
    if (
        Array.isArray(live) ||
        !live.address ||
        live.layout !== input.layout ||
        (escapes && !live.heap)
    )
        return undefined;
    return {
        expression: declare(f, id, f.low.code.cc`(${type(id)}){.read=${live.address}}`, body),
        finish: (body) => {
            // Putting back what is there would take the place apart, and then it is written whole.
            if (!lens.readOnly && !structuralEqual(storage.get(lens.view), live))
                storage.put(lens.view, live);
            lens.finish(body);
        },
    };
}

/** The struct made for one call that a lens argument points into. */
type Backing = {
    readonly name: string;
    /** It is on the heap, since the call may keep a pointer into it. */
    readonly escapes: boolean;
    readonly fields: { name: string; type: string; layout: string }[];
    /** What fills it before the call. */
    readonly initial: Statement[];
    /** What each endpoint denotes after the call: its own live storage or the backing. */
    readonly live: Map<string, Data>;
};

/** Passes a lens on a backing struct, whose final contents go back to what `lens` is of. */
function passBacking(
    f: FunctionState,
    lens: Lens,
    id: string,
    escapes: boolean,
    reusable: boolean,
    body: Statement[],
): Adapter {
    const { low, storage } = f;
    const { endpoint } = low.layouts;
    const { use } = low.names;
    const { cc } = low.code;
    const name = f.locals.reference(`back${low.registry.nextHelper()}`);
    const backing: Backing = { name, escapes, fields: [], initial: [], live: new Map() };
    const expression = pointInto(f, backing, lens, id, '');
    // Every endpoint was already live storage: there is nothing to stage.
    if (!backing.fields.length)
        return {
            expression: declare(f, id, expression, body, undefined, { pure: true, inline: true }),
            finish: lens.finish,
        };
    cell(
        f,
        name,
        backingType(low, backing) + (escapes ? ' *' : ''),
        escapes ? cc`${use('allocate_context')}(sizeof *${name})` : undefined,
        body,
    );
    body.push(...backing.initial);
    const arg = declare(f, id, expression, body);
    if (reusable) {
        const data = liveData(low, backing, id);
        return { expression: arg, finish: () => storage.put(lens.view, data) };
    }
    return {
        expression: arg,
        finish: (body) => {
            // When the lens is read-only the backing was only lent; the owner holds what it did.
            if (!lens.readOnly) {
                const replacement = endpoint(id, 'replacement');
                // Copy before freeing backing; subsequent versions never reference freed memory.
                const result = declare(
                    f,
                    replacement,
                    read(low, written(low, arg, id), replacement),
                    body,
                );
                storage.put(lens.view, { expression: result, layout: replacement });
            }
            lens.finish(body);
            if (escapes) body.push(cc`${use('release_context')}(${name});`);
        },
    };
}

/**
 * A lens of layout `id` on the part of `lens` at `path`, which adds to the backing a field for
 * each endpoint that needs one.
 */
function pointInto(f: FunctionState, backing: Backing, lens: Lens, id: string, path: string): Expr {
    const { low, storage } = f;
    const { type } = low.names;
    const { cc, joinCode, member, zero } = low.code;
    const { name, escapes, fields, initial, live } = backing;
    const l = low.layouts.layout(id),
        input = l.fields.find((f) => f.name === 'read');
    if (input?.kind === 'pointer' && input.layout) {
        const output = l.fields.find((f) => f.name === 'replacement');
        const d = storage.get(storage.project(lens.view, path ? path.split('.').map(Number) : []));
        // An endpoint already over live storage is pointed at, not copied.
        if (
            !escapes &&
            lens.finish === noFinish &&
            !output &&
            !Array.isArray(d) &&
            d.layout === input.layout &&
            d.address
        ) {
            live.set(path, d);
            return cc`(${type(id)}){.read=${d.address}}`;
        }
        const n = fields.length,
            r = `read${n}`,
            w = output ? `write${n}` : r,
            arrow = escapes ? '->' : '.';
        const access = cc`${name}${arrow}${r}`;
        live.set(path, {
            expression: access,
            address: cc`&${name}${arrow}${w}`,
            layout: output?.kind === 'pointer' && output.layout ? output.layout : input.layout,
        });
        fields.push({ name: r, type: type(input.layout), layout: input.layout });
        // Heap backing is not zeroed; stack backing is, so only a nonzero
        // value needs writing there.
        const contents = read(low, d, input.layout);
        if (escapes || !same(contents, zero(input.layout)))
            initial.push(cc`${access} = ${contents};`);
        if (output?.kind === 'pointer' && output.layout) {
            fields.push({ name: w, type: type(output.layout), layout: output.layout });
            if (escapes) initial.push(cc`${name}->${w} = ${zero(output.layout)};`);
        }
        return cc`(${type(id)}){.read=&${name}${arrow}${r}${output ? cc`, .replacement=&${name}${arrow}${w}` : ''}}`;
    }
    return cc`(${type(id)}){${
        joinCode(
            l.fields
                .filter((f) => f.name.startsWith('item'))
                .map(
                    (field, i) =>
                        cc`.${member(field.name)}=${pointInto(f, backing, lens, (field as { layout: string }).layout, path ? path + '.' + i : String(i))}`,
                ),
            ', ',
        ) || '0'
    }}`;
}

/** The type of a backing struct. Identical backings (same field types) share one definition. */
function backingType(low: CLowering, { fields }: Backing): string {
    const { refs, type, use } = low.names;
    const { auxTypes, backingTypes } = low.registry;
    const key = fields.map((f) => `${f.type} ${f.name};`).join(' ');
    const existing = backingTypes.get(key);
    if (existing) return use(existing);
    const name = low.names.package.unique(
        `Backing_${fields
            .map((f) => f.type)
            .join('_')
            .replace(/[^A-Za-z_0-9]/g, '_')
            .slice(0, 60)}`,
    );
    backingTypes.set(key, name);
    // Other bodies share this definition, so its types are its own, not this one's.
    refs.within(name, () => fields.forEach((f) => type(f.layout)));
    auxTypes.push(new Declaration(name, cText`typedef struct { ${key} } ${name};`));
    return use(name);
}

/** What a lens on `backing` denotes after the call, when no part of it has to be restored. */
const liveData = (low: CLowering, backing: Backing, id: string, path = ''): Data =>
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
function written(low: CLowering, expr: Expr, id: string): Data {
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
