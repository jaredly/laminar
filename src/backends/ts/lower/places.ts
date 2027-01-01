import { UNWRAP, type SemanticType } from '@/src/frontend/elaborated.ts';
import { cleanupPermissions } from '@/src/optimized-ir/permissions.ts';
import {
    wrapperStep,
    stepName,
    type Cleanup,
    type SlotRef,
    type UnwindStep,
} from '@/src/typed-ir/typed-ir.ts';
import type { SymbolicView } from '../views.ts';
import type { FunctionState } from './function.ts';
import { fail, type TsModule } from './module.ts';

const q = JSON.stringify;

/** The path of a slot in the TypeScript value that its place holds now. */
export function pathOf(f: FunctionState, s: SlotRef): (string | number)[] {
    let t = f.placeTypes.get(s.place);
    const path: (string | number)[] = [];
    for (const step of s.path) {
        const wrap = t && wrapperStep(f.m.program.imports, t, stepName(step));
        if (wrap) {
            path.push('items', 0);
            t = wrap.held;
        } else if (step === UNWRAP) {
            // The verifier already proved this is a wrapper projection. A prior
            // type-changing write may have changed its held type since binding.
            path.push('items', 0);
            t = undefined;
        } else {
            const name = stepName(step);
            path.push(name);
            t =
                t?.tag === 'tuple'
                    ? t.items[name as number]
                    : t?.tag === 'record'
                      ? t.fields.find((field) => field.name === name)?.type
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
    if (symbolic?.kind === 'focus') return focusLens(f, symbolic, pathOf(f, s), t, w);
    if (s.path.length) {
        const path = pathOf(f, s);
        if (f.lensPlaces.has(s.place))
            return `rt.part${types}(${storedLens(f, s.place)},${q(path)})`;
        return pointer(f, s.place, path, types);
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
    return pointerInto(f.name(place), path, types);
}

function pointerInto(value: string, path: readonly (string | number)[], types: string): string {
    const parent = path.slice(0, -1);
    const object = parent.length ? `rt.getPath(${value},${q(parent)})` : value;
    return `rt.slot${types}(${object},${q(path.at(-1))})`;
}

/** The text of a part of an object that a pattern has shown to be there. */
export const member = (object: string, path: readonly (string | number)[]): string =>
    object + path.map((step) => (step === 'items' ? '.items' : `[${q(step)}]`)).join('');

type Focus = Extract<SymbolicView, { kind: 'focus' }>;

/** The field of an arm's view that `path` is in, and the rest of the path. */
export function focusField(focus: Focus, path: readonly (string | number)[]) {
    const field = focus.fields.find(({ view }) => view.every((step, k) => path[k] === step));
    return field && { field, rest: path.slice(field.view.length) };
}

/**
 * A lens on `path` of an arm's view, whose names are pointers into what the arm matched. One that is
 * only written to needs no type `t`.
 */
export function focusLens(
    f: FunctionState,
    focus: Focus,
    path: readonly (string | number)[],
    t?: SemanticType,
    w = t,
): string {
    const { cast, flow, type, typeArgs } = f.m;
    const types = t && w ? typeArgs([type(t), type(w)]) : '';
    const found = focusField(focus, path);
    if (found && 'object' in found.field) {
        const { object, key } = found.field;
        return found.rest.length
            ? pointerInto(member(object, [key]), found.rest, types)
            : `rt.slot${types}(${object},${q(key)})`;
    }
    const wanted = t && w ? flow({ tag: 'flow', read: t, write: w }) : 'Lens<unknown,unknown>';
    if (found && 'lens' in found.field) {
        const { lens } = found.field;
        if (found.rest.length) return `rt.part${types}(${erasedLens(f, lens)},${q(found.rest)})`;
        const held = f.plan.values.get(lens);
        return held && flow(held) === wanted ? f.name(lens) : cast(f.name(lens), wanted, true);
    }
    // Several names at once: a lens made of theirs.
    let within = focus.type;
    for (const step of path)
        within = within.tag === 'tuple' ? within.items[step as number]! : fail('View path');
    const items = within.tag === 'tuple' ? within.items : fail('View path');
    const parts = items.map((item, k) => focusLens(f, focus, [...path, k], item, item));
    return cast(`rt.tupleLens([${parts}]${f.m.asConst})`, wanted, true);
}

const erasedLens = (f: FunctionState, id: string) =>
    `(${f.m.cast(f.name(id), 'Lens<unknown,never>', true)})`;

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
    // An aggregate has no completion of its own. Its parts end last to first, as nested scopes do.
    return items
        ? [...items]
              .reverse()
              .map((item) => finishView(f, item))
              .join('')
        : finishLens(f.m, f.name(id));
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
                ? (f.pointingLoans.get(c.loan)?.close ??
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

/**
 * What the lens `id` is of, for a match to point into. Reading it here does not need the lens itself
 * where the place it is on is known.
 */
export function targetText(f: FunctionState, id: string): string {
    const v = f.symbolicValues.get(id);
    if (v?.kind === 'aggregate') {
        const items = `[${v.items.map((item) => targetText(f, item))}]`;
        if (v.tag !== undefined) return `{tag:${q(v.tag)},items:${items}}`;
        return v.items.length ? items : 'null';
    }
    const focus = v?.kind === 'root' && !f.m.options.debug && f.symbolicPlaces.get(v.root);
    if (focus && focus.kind === 'focus') {
        const found = focusField(focus, v.path);
        if (found && 'object' in found.field) {
            const whole = member(found.field.object, [found.field.key]);
            const part = found.rest.length ? `rt.getPath(${whole},${q(found.rest)})` : whole;
            return f.m.cast(part, f.m.type(v.read), true);
        }
    }
    return `rt.target(${f.name(id)})`;
}
