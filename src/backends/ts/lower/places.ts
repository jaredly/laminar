import { UNWRAP, type SemanticType } from '@/src/frontend/elaborated.ts';
import { cleanupPermissions } from '@/src/optimized-ir/permissions.ts';
import {
    wrapperStep,
    type Cleanup,
    type SlotRef,
    type UnwindStep,
} from '@/src/typed-ir/typed-ir.ts';
import type { FunctionState } from './function.ts';
import { fail, type TsModule } from './module.ts';

const q = JSON.stringify;

/** The path of a slot in the TypeScript value that its place holds now. */
export function pathOf(f: FunctionState, s: SlotRef): (string | number)[] {
    let t = f.placeTypes.get(s.place);
    const path: (string | number)[] = [];
    for (const step of s.path) {
        const wrap = t && wrapperStep(f.m.program.imports, t, step);
        if (wrap) {
            path.push('items', 0);
            t = wrap.held;
        } else if (step === UNWRAP) {
            // The verifier already proved this is a wrapper projection. A prior
            // type-changing write may have changed its held type since binding.
            path.push('items', 0);
            t = undefined;
        } else {
            path.push(step);
            t =
                t?.tag === 'tuple'
                    ? t.items[step as number]
                    : t?.tag === 'record'
                      ? t.fields.find((field) => field.name === step)?.type
                      : undefined;
        }
    }
    return path;
}

/** Declares a cell for `place`, unless it is a lens parameter or a symbolic view. */
export function declareCell(f: FunctionState, place: string): void {
    if (!f.plan.directLensParameters.has(place) && !f.symbolicPlaces.has(place))
        f.locals.add(place);
}

/** The lens kept in `place`, with a type that says so. */
export function storedLens(f: FunctionState, place: string): string {
    return f.plan.directLensParameters.has(place)
        ? f.name(place)
        : `(${f.m.cast(f.name(place), 'Lens<unknown,unknown>')})`;
}

/**
 * A lens on a slot, which reads a `t` and is written with a `w`. The path is walked where this is
 * evaluated, so that has to be where the lens is used: see `waiting` in `BlockState`.
 *
 * A lens that a place holds is passed on as it is. A whole local has no object to point into, so its
 * lens is a pair of functions over the variable.
 */
export function slot(f: FunctionState, s: SlotRef, t: SemanticType, w: SemanticType = t): string {
    const { cast, type, typeArgs } = f.m;
    declareCell(f, s.place);
    const types = typeArgs([type(t), type(w)]);
    const symbolic = f.symbolicPlaces.get(s.place);
    if (s.path.length) {
        const path = pathOf(f, s);
        if (f.lensPlaces.has(s.place))
            return `rt.part${types}(${storedLens(f, s.place)},${q(path)})`;
        return pointer(f, s.place, path, types);
    }
    if (symbolic?.kind === 'focus') {
        symbolic.adapter ??= {
            name: f.spelling(`${s.place}/view-adapter`),
            source: `rt.ref${typeArgs([type(symbolic.read)])}(()=>${f.name(s.place)},v=>{${f.name(s.place)}=v})`,
        };
        return symbolic.adapter.name;
    }
    if (f.lensPlaces.has(s.place)) {
        const wanted = f.m.flow({ tag: 'flow', read: t, write: w });
        return declaredLens(f, s.place) === wanted
            ? f.name(s.place)
            : cast(f.name(s.place), wanted, true);
    }
    const typed = f.typedPlaces.get(s.place);
    return `rt.ref${types}(()=>${typed ? f.name(s.place) : cast(f.name(s.place), `(${type(t)}) | Empty`)},v=>{${f.name(s.place)}=v})`;
}

/** A pointer into the value that the variable of `place` holds. */
export function pointer(
    f: FunctionState,
    place: string,
    path: readonly (string | number)[],
    types = '',
): string {
    const parent = path.slice(0, -1);
    const object = parent.length ? `rt.getPath(${f.name(place)},${q(parent)})` : f.name(place);
    return `rt.slot${types}(${object},${q(path.at(-1))})`;
}

/** The type that a parameter which is a lens was declared with, if the place is the parameter. */
function declaredLens(f: FunctionState, place: string): string | undefined {
    if (!f.plan.directLensParameters.has(place)) return undefined;
    const t = f.fn.type.args[f.fn.parameters.findIndex((p) => p.lensPlace === place)];
    return t && f.m.flow(t);
}

/** The lens `id`, for a holder that will finish it: one that is only lent is kept from that. */
export function passedOn(f: FunctionState, id: string): string {
    return f.plan.endings.of.get(id) === 'lent' ? `rt.lent(${f.name(id)})` : f.name(id);
}

/** Runs statements as an expression. */
export function wrap(m: TsModule, body: string): string {
    return m.suspending ? `yield* (function*(){${body}})()` : `(()=>{${body}})()`;
}

export function closeFn(m: TsModule, body: string): string {
    return m.suspending ? `function*(){${body}}` : `()=>{${body}}`;
}

// Suspended work yields; direct code calls the synchronous form.
export function finishLens(m: TsModule, value: string): string {
    return m.suspending ? `yield* rt.endLens(${value});` : `${value}.finish();`;
}

/** Finishes the lens `id`, if whoever holds it has to. */
export function finishView(f: FunctionState, id: string): string {
    const { of, parts } = f.plan.endings;
    if (of.get(id) !== 'ends') return '';
    const v = f.symbolicValues.get(id);
    const items = v?.kind === 'aggregate' ? v.items : parts.get(id);
    // An aggregate has no completion of its own. Its parts end in source order.
    return items ? items.map((item) => finishView(f, item)).join('') : finishLens(f.m, f.name(id));
}

function endOwned(m: TsModule, place: string): string {
    return m.suspending
        ? `yield* rt.endOwned(ownedState,${q(place)});`
        : `ownedState.end(${q(place)});`;
}

/** Keeps work in `pending` until the eventual result of a tail call or a context is known. */
export function pendingEntry(
    m: TsModule,
    ok: string,
    lens: string,
    prepare: string,
    raised: string,
    sameCompletion = false,
): string {
    return m.symbolicViews && sameCompletion
        ? `{const complete=${closeFn(m, ok)};pending.push({ok:complete,lens:complete,prepare:${closeFn(m, prepare)},raised:${closeFn(m, raised)}});}`
        : m.suspending
          ? `pending.push({ok:function*(){${ok}},lens:function*(){${lens}},prepare:function*(){${prepare}},raised:function*(){${raised}}});`
          : `pending.push({ok:()=>{${ok}},lens:()=>{${lens}},prepare:()=>{${prepare}},raised:()=>{${raised}}});`;
}

export function actions(f: FunctionState, steps: readonly Cleanup[]): string {
    const { debug } = f.m.options;
    return (
        debug
            ? steps
            : cleanupPermissions(steps, f.plan.values)
                  .filter((c) => c.release === 'retain')
                  .map((c) => c.step as Cleanup)
    )
        .map((c) =>
            c.kind === 'release'
                ? (f.symbolicLoans.get(c.loan)?.close ??
                  `${debug ? `rt.read(${f.name(c.loan)});` : ''}${finishView(f, c.loan)}\n`)
                : c.kind === 'restored'
                  ? debug
                      ? `rt.restored((${slot(f, c.slot, c.type)}).peek());`
                      : ''
                  : c.kind === 'drop-place'
                    ? debug
                        ? `rt.dispose((${slot(f, c.slot, { tag: 'tuple', items: [] })}).replace(EMPTY));`
                        : ''
                    : c.kind === 'end'
                      ? endOwned(f.m, c.slot.place)
                      : fail('Cleanup'),
        )
        .join('');
}

export function unwindActions(f: FunctionState, steps: readonly UnwindStep[]): string {
    return steps
        .map((c) =>
            c.kind === 'discard'
                ? f.plan.values.get(c.value)?.tag === 'flow'
                    ? finishView(f, c.value)
                    : `rt.dispose(${f.name(c.value)});`
                : actions(f, [c]),
        )
        .join('');
}

// Immutable backing requires reconstruction, but not a runtime cell or
// scoped lens. Keep the typed payload and completion until an ABI escape.
export function readView(f: FunctionState, id: string): string {
    const v = f.symbolicValues.get(id);
    if (v?.kind === 'root' && f.symbolicPlaces.get(v.root)?.kind === 'focus')
        return f.m.cast(`rt.getPath(${f.name(v.root)},${q(v.path)})`, f.m.type(v.read));
    return v?.kind === 'aggregate'
        ? v.tag === undefined
            ? v.items.length
                ? `[${v.items.map((item) => readView(f, item))}]`
                : 'null'
            : `{tag:${q(v.tag)},items:[${v.items.map((item) => readView(f, item))}]}`
        : `rt.read(${f.name(id)})`;
}

/** Puts `value` back through the lens `id`, and finishes it. */
export function restoreView(
    f: FunctionState,
    id: string,
    value: string,
    written: SemanticType,
): string {
    const { cast, type } = f.m;
    const v = f.symbolicValues.get(id);
    if (f.plan.reading.lenses.has(id))
        return v?.kind === 'root' && f.symbolicPlaces.get(v.root)?.kind === 'focus'
            ? ''
            : finishView(f, id);
    if (v?.kind === 'root') {
        const root = f.symbolicPlaces.get(v.root);
        if (root?.kind === 'focus')
            return v.path.length
                ? `${pointer(f, v.root, v.path)}.replace(${value});`
                : `${f.name(v.root)}=${cast(value, `${type(root.read)} | Empty`, true)};`;
    }
    if (v?.kind !== 'aggregate')
        // Generic aggregate ABI types exclude Empty at each child. The
        // verified shape maps the complete rebuilt value to that ABI;
        // TS cannot reduce Exclude<T, Empty> for a quantified T.
        return `${f.name(id)}.replace(${cast(value, 'never', true)});${finishView(f, id)}`;
    // The aggregate wrapper has no storage or host effects of its own.
    // Keep source-order writes and then source-order child completion.
    return `{const restored=${cast(value, type(written))};${v.items
        .map((item, k) => {
            const child = f.plan.values.get(item);
            const projected = v.tag === undefined ? `restored[${k}]` : `restored.items[${k}]`;
            return `${f.name(item)}.replace(${child?.tag === 'flow' ? cast(projected, type(child.write), true) : projected});`;
        })
        .join('')}${finishView(f, id)}}`;
}
