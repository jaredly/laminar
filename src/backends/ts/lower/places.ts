import { UNWRAP, type SemanticType } from '@/src/frontend/elaborated.ts';
import { cleanupPermissions } from '@/src/optimized-ir/permissions.ts';
import {
    wrapperStep,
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

/** A lens on a slot, which reads a `t` and is written with a `w`. */
export function slot(f: FunctionState, s: SlotRef, t: SemanticType, w: SemanticType = t): string {
    const { cast, type, typeArgs } = f.m;
    declareCell(f, s.place);
    const symbolic = f.symbolicPlaces.get(s.place);
    if (symbolic?.kind === 'focus') {
        symbolic.adapter ??= {
            name: f.spelling(`${s.place}/view-adapter`),
            source: `rt.ref${typeArgs([type(symbolic.read)])}(()=>${f.name(s.place)},v=>{${f.name(s.place)}=v})`,
        };
        const root = symbolic.adapter.name;
        return s.path.length
            ? `rt.project${typeArgs([type(t), type(w)])}(${root},${q(pathOf(f, s))})`
            : root;
    }
    const storage = f.lensPlaces.has(s.place) ? storedLens(f, s.place) : undefined;
    if (!s.path.length && !s.permit) {
        if (storage) return `rt.borrow${typeArgs([type(t), type(w)])}(${storage},[])`;
        const typed = f.typedPlaces.get(s.place);
        return `rt.ref${typeArgs([type(t), type(w)])}(()=>${typed ? f.name(s.place) : cast(f.name(s.place), `(${type(t)}) | Empty`)},v=>{${f.name(s.place)}=v})`;
    }
    if (storage) return `rt.borrow${typeArgs([type(t), type(w)])}(${storage},${q(pathOf(f, s))})`;
    return `rt.project${typeArgs([type(t), type(w)])}(rt.ref${typeArgs(['unknown', 'unknown'])}(()=>${f.name(s.place)},v=>{${f.name(s.place)}=v}),${q(pathOf(f, s))})`;
}

/**
 * The argument, for a store of a value of type `t`, that spares a vector the walk for holes. The
 * verifier only lets a complete value out of a place, and only lets a loan end with its place full.
 */
export function storedArgument(
    m: TsModule,
    stored: 'complete' | 'updated',
    t: SemanticType,
): string {
    return m.sparesWalk(t) ? `,${q(stored)}` : '';
}

/** Writes `value` at a physical path of the payload that a focus keeps in its own variable. */
export function writeFocus(
    f: FunctionState,
    focus: Extract<SymbolicView, { kind: 'focus' }>,
    path: readonly (string | number)[],
    value: string,
): string {
    const { cast, type } = f.m;
    const root = f.name(focus.place);
    return focus.owned && path.length === 1
        ? `(${cast(root, 'unknown[]', true)})[${path[0]}]=${value};`
        : `${root}=${cast(`rt.setPath(${root},${q(path)},${value})`, `${type(focus.read)} | Empty`)};`;
}

/** The value `v`, copied down to the leaves of `t`, in the shape a callee is given. */
export function materialize(v: string, t: SemanticType): string {
    return t.tag === 'tuple'
        ? t.items.length
            ? `[${t.items.map((x, k) => materialize(`(${v})[${k}]`, x))}]`
            : 'null'
        : t.tag === 'record'
          ? `{...(${v}),${t.fields.map((field) => `[${q(field.name)}]:${materialize(`(${v})[${q(field.name)}]`, field.type)}`)}}`
          : v;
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

export function finishView(f: FunctionState, id: string): string {
    const v = f.symbolicValues.get(id);
    return v?.kind === 'aggregate'
        ? v.borrowed
            ? ''
            : v.items.map((item) => finishView(f, item)).join('')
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
                ? (f.symbolicLoans.get(c.loan)?.close ??
                  `${debug ? `rt.read(${f.name(c.loan)});` : ''}${finishView(f, c.loan)}\n`)
                : c.kind === 'restored'
                  ? debug
                      ? `rt.restored(${slot(f, c.slot, c.type)}.peek());`
                      : ''
                  : c.kind === 'drop-place'
                    ? debug
                        ? `rt.dispose(${slot(f, c.slot, { tag: 'tuple', items: [] })}.replace(EMPTY));`
                        : ''
                    : c.kind === 'end'
                      ? endOwned(f.m, c.slot.place)
                      : fail('Cleanup'),
        )
        .join('');
}

export function unwindActions(f: FunctionState, steps: readonly UnwindStep[]): string {
    return (
        steps
            // A transparent argument is the caller's own lens handle, not a temporary
            // adapter: an intervening throw must not finish it. The adapter's discard was
            // already a no-op, so dropping the step preserves the original behavior.
            .filter((c) => !(c.kind === 'discard' && f.m.vectorAccess?.transparentAcquire(c.value)))
            .map((c) =>
                c.kind === 'discard'
                    ? f.plan.values.get(c.value)?.tag === 'flow'
                        ? finishLens(f.m, f.name(c.value))
                        : `rt.dispose(${f.name(c.value)});`
                    : actions(f, [c]),
            )
            .join('')
    );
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
        if (root?.kind === 'focus') return writeFocus(f, root, v.path, value);
    }
    if (v?.kind !== 'aggregate')
        // Generic aggregate ABI types exclude Empty at each child. The
        // verified shape maps the complete rebuilt value to that ABI;
        // TS cannot reduce Exclude<T, Empty> for a quantified T.
        return `${f.name(id)}.replace(${cast(value, 'never', true)}${storedArgument(f.m, 'updated', written)});${finishLens(f.m, f.name(id))}`;
    // The aggregate wrapper has no storage or host effects of its own.
    // Keep source-order writes and then source-order child completion.
    return `{const restored=${cast(value, type(written))};${v.items
        .map((item, k) => {
            const child = f.plan.values.get(item);
            const projected = v.tag === undefined ? `restored[${k}]` : `restored.items[${k}]`;
            return `${f.name(item)}.replace(${child?.tag === 'flow' ? cast(projected, type(child.write), true) : projected});`;
        })
        .join('')}${v.borrowed ? '' : v.items.map((item) => finishView(f, item)).join('')}}`;
}
