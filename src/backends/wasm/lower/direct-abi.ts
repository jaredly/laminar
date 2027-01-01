import {
    concreteBlocks,
    type ConcreteBlock,
    type ConcreteCode,
    type ConcreteInstruction,
} from '@/src/concrete-ir/concrete-ir.ts';
import { armPatterns, positions, type IRPattern } from '@/src/typed-ir/typed-ir.ts';
import { children, layout, scalarKind, scalarType, type WasmLowering } from './module.ts';
import { resolveNative } from './natives.ts';
import { endpoint } from './patterns.ts';
import type { ValueType } from '../syntax.ts';

/**
 * The private direct ABI of one concrete parameter. A scalar value crosses as a raw Wasm value.
 * An owned or read-only borrowed record/vector crosses as its boxed pointer; a mutable borrow of
 * nested storage uses the same pointer (its inline fields and vector buffer are written in place),
 * while a write that replaces the whole place uses the address of its storage word. A mutable
 * scalar place uses the address of its scalar storage plus a runtime storage-kind word. Everything
 * else keeps the boxed pointer ABI.
 */
export type DirectParamForm =
    | { readonly kind: 'scalar'; readonly layout: string; readonly type: ValueType }
    | {
          readonly kind: 'scalar-value';
          readonly layout: string;
          readonly valueLayout: string;
          readonly type: ValueType;
      }
    | {
          readonly kind: 'scalar-storage';
          readonly layout: string;
          readonly valueLayout: string;
          readonly type: ValueType;
      }
    | {
          readonly kind: 'pointer';
          readonly layout: string;
          readonly valueLayout: string;
          readonly lens: boolean;
          readonly mutable: boolean;
          readonly bindDirect: boolean;
      }
    | {
          readonly kind: 'storage';
          readonly layout: string;
          readonly valueLayout: string;
      }
    | { readonly kind: 'boxed'; readonly layout: string; readonly lens: boolean };

export type DirectResultForm =
    | { readonly kind: 'scalar'; readonly layout: string; readonly type: ValueType }
    | { readonly kind: 'pointer'; readonly layout: string; readonly type: 'i32' };

export type DirectCodePlan = {
    readonly codeId: string;
    readonly params: readonly DirectParamForm[];
    readonly result: DirectResultForm;
    readonly hasCaptures: boolean;
};

/** The Wasm types of one direct parameter's physical arguments. */
export function directParamTypes(form: DirectParamForm): ValueType[] {
    switch (form.kind) {
        case 'scalar':
        case 'scalar-value':
            return [form.type];
        case 'scalar-storage':
            return ['i32', 'i32'];
        default:
            return ['i32'];
    }
}

/** Scalar storage tags passed beside a mutable scalar place. */
export const directScalarStorage = {
    /** Typed scalar bytes at the address (inline field or stable local cell). */
    direct: 0,
    /** A four-byte word holding a boxed scalar reference. */
    wordSlot: 1,
} as const;

export function directResultOf(low: WasmLowering, c: ConcreteCode): DirectResultForm {
    const scalar = scalarKind(low, c.body.layout);
    return scalar
        ? { kind: 'scalar', layout: c.body.layout, type: scalarType(low, c.body.layout) }
        : { kind: 'pointer', layout: c.body.layout, type: 'i32' };
}

/** Whether a layout is a record (including a one-case nominal record box) or a vector. */
export function directAggregateLayout(low: WasmLowering, id: string): boolean {
    const l = layout(low, id);
    if (l.kind === 'vector') return true;
    if (l.kind === 'record') return l.origin.kind === 'data' || l.origin.kind === 'aggregate';
    // A nominal record is erased to a one-case union whose only field is the record body and whose
    // name is the type's own name. A source union's case names differ from its type name.
    if (l.kind === 'union' && l.origin.kind === 'data' && l.origin.type.tag === 'con') {
        const only = l.fields.length === 1 ? l.fields[0] : undefined;
        return only !== undefined && only.name === l.origin.type.name;
    }
    return false;
}

type Prov = { readonly root: string; readonly path: readonly number[] | null };
type RootKind = 'param' | 'place';

function collectValueLayouts(code: ConcreteCode): Map<string, string> {
    const layouts = new Map<string, string>();
    const walk = (block: ConcreteBlock): void => {
        for (const i of block.instructions) {
            const out =
                'out' in i ? (i as { out?: { id: string; layout?: string } }).out : undefined;
            if (out?.layout) layouts.set(out.id, out.layout);
            if (i.op === 'try') layouts.set(i.caught.id, i.caught.layout);
            if (i.op === 'loop' && i.each) layouts.set(i.each.element.id, i.each.element.layout);
            for (const nested of concreteBlocks(i)) walk(nested);
        }
        if (!block.diverges) layouts.set(block.result, block.layout);
    };
    walk(code.body);
    return layouts;
}

function patternPlaces(
    low: WasmLowering,
    pattern: IRPattern,
    layoutId: string,
    out: { place: string; layout: string }[],
): void {
    switch (pattern.kind) {
        case 'bind':
            if (pattern.slot.path.length === 0)
                out.push({ place: pattern.slot.place, layout: layoutId });
            break;
        case 'tuple':
            children(low, layoutId).forEach((child, n) => {
                if (pattern.items[n]) patternPlaces(low, pattern.items[n]!, child, out);
            });
            break;
        case 'constructor':
        case 'variant': {
            const field = layout(low, layoutId).fields.find((f) => f.name === pattern.name);
            const variantId = field && 'layout' in field && field.layout ? field.layout : undefined;
            if (!variantId) break;
            if (pattern.items.length === 1) patternPlaces(low, pattern.items[0]!, variantId, out);
            else
                children(low, variantId).forEach((child, n) => {
                    if (pattern.items[n]) patternPlaces(low, pattern.items[n]!, child, out);
                });
            break;
        }
        case 'others':
            patternPlaces(low, pattern.inner, layoutId, out);
            break;
        default:
            break;
    }
}

function rootKey(kind: RootKind, value: string): string {
    return `${kind}:${value}`;
}

function combinePath(
    prefix: readonly number[] | null | undefined,
    suffix: readonly unknown[] | null | undefined,
): readonly number[] | null {
    if (prefix === null || suffix === null) return null;
    const path = [...(prefix ?? []), ...(suffix ?? []).map((n) => Number(n))];
    return path;
}

type ScanMaps = {
    readonly valueProv: Map<string, Prov>;
    readonly placeProv: Map<string, Prov>;
    readonly loanProv: Map<string, Prov>;
};

function seedMaps(low: WasmLowering, code: ConcreteCode): ScanMaps {
    const valueProv = new Map<string, Prov>();
    const placeProv = new Map<string, Prov>();
    const loanProv = new Map<string, Prov>();
    const ownPlace = (place: string) => {
        if (!placeProv.has(place))
            placeProv.set(place, { root: rootKey('place', place), path: [] });
    };
    code.parameters.forEach((p, n) => {
        if (p.lensPlace) {
            placeProv.set(p.lensPlace, { root: rootKey('param', String(n)), path: [] });
            return;
        }
        const places: { place: string; layout: string }[] = [];
        patternPlaces(low, p.pattern, p.layout, places);
        for (const one of places) {
            placeProv.set(one.place, { root: rootKey('param', String(n)), path: [] });
        }
    });
    code.captures.forEach((capture) => ownPlace(capture.place));
    return { valueProv, placeProv, loanProv };
}

function scanCode(
    low: WasmLowering,
    code: ConcreteCode,
    currentForms: ReadonlyMap<string, readonly DirectParamForm[]>,
): {
    rootWrites: Set<string>;
    nestedWrites: Set<string>;
    unsupported: Set<string>;
} {
    const valueLayouts = collectValueLayouts(code);
    const maps = seedMaps(low, code);
    const { valueProv, placeProv, loanProv } = maps;
    const rootWrites = new Set<string>();
    const nestedWrites = new Set<string>();
    const unsupported = new Set<string>();

    const isLens = (id: string | undefined): boolean =>
        id !== undefined && low.layouts.get(id)?.origin.kind === 'lens';
    const markUnsupportedProv = (prov: Prov | undefined): void => {
        if (prov) unsupported.add(prov.root);
    };
    const markWriteProv = (prov: Prov): void => {
        if (prov.path !== null && prov.path.length === 0) rootWrites.add(prov.root);
        else nestedWrites.add(prov.root);
    };

    const wrapperName = (i: Extract<ConcreteInstruction, { op: 'native' | 'invoke' }>) => {
        const wrapper = i.wrapper ? low.wrapperDefinitions.get(i.wrapper) : undefined;
        if (!wrapper) return undefined;
        if (wrapper.kind === 'native') {
            try {
                return resolveNative(low, wrapper.definition).name;
            } catch {
                return undefined;
            }
        }
        return wrapper.kind;
    };

    const visitBlock = (block: ConcreteBlock): void => {
        for (const i of block.instructions) visit(i);
        if (!block.diverges) {
            const resultProv = valueProv.get(block.result);
            if (resultProv && isLens(valueLayouts.get(block.result)))
                markUnsupportedProv(resultProv);
        }
    };

    const visit = (i: ConcreteInstruction): void => {
        const out = 'out' in i ? (i as { out?: { id: string; layout: string } }).out : undefined;
        switch (i.op) {
            case 'acquire': {
                const place = placeProv.get(i.slot.place);
                const prov = place
                    ? {
                          root: place.root,
                          path: combinePath(place.path, positions(i.slot.path)),
                      }
                    : { root: rootKey('place', i.slot.place), path: positions(i.slot.path) };
                if (out) valueProv.set(out.id, prov);
                break;
            }
            case 'borrow': {
                const prov = valueProv.get(i.lens);
                if (prov) {
                    loanProv.set(i.loan, prov);
                    const loan = low.loans.get(i.loan);
                    if (loan?.place && !placeProv.has(loan.place)) placeProv.set(loan.place, prov);
                    for (const owner of loan?.owners ?? [])
                        if (!placeProv.has(owner.place)) placeProv.set(owner.place, prov);
                }
                break;
            }
            case 'lens-tuple':
            case 'lens-construct': {
                let inherited: Prov | undefined;
                for (const item of i.items) {
                    const prov = valueProv.get(item);
                    if (prov) {
                        inherited = { root: prov.root, path: null };
                        // A composite lens holds references to several places; treating any escape
                        // as a direct token would lose the composite descriptor.
                        if (i.op === 'lens-construct' || i.items.length > 1)
                            unsupported.add(prov.root);
                    }
                }
                if (out && inherited) valueProv.set(out.id, inherited);
                break;
            }
            case 'bind': {
                const valueLayout = valueLayouts.get(i.value) ?? '';
                const places: { place: string; layout: string }[] = [];
                patternPlaces(low, i.pattern, valueLayout, places);
                const prov = valueProv.get(i.value);
                for (const one of places) {
                    if (prov && isLens(valueLayout)) placeProv.set(one.place, prov);
                    else if (!placeProv.has(one.place))
                        placeProv.set(one.place, {
                            root: rootKey('place', one.place),
                            path: [],
                        });
                }
                break;
            }
            case 'scalar-read':
            case 'copy-read':
            case 'borrow-read':
                break;
            case 'move': {
                const base = placeProv.get(i.slot.place);
                const prov = base
                    ? { root: base.root, path: combinePath(base.path, positions(i.slot.path)) }
                    : undefined;
                if (prov) markWriteProv(prov);
                break;
            }
            case 'swap': {
                const prov = valueProv.get(i.lens);
                if (prov) {
                    markWriteProv(prov);
                    const valueLayout = i.value ? valueLayouts.get(i.value) : undefined;
                    const outLayout = out?.layout;
                    if (
                        valueLayout &&
                        outLayout &&
                        valueLayout !== outLayout &&
                        layout(low, valueLayout).kind !== 'unit'
                    )
                        unsupported.add(prov.root);
                }
                break;
            }
            case 'give': {
                const prov =
                    'loan' in i.from ? loanProv.get(i.from.loan) : placeProv.get(i.from.place);
                markUnsupportedProv(prov);
                break;
            }
            case 'aslens': {
                const prov = valueProv.get(i.initial);
                markUnsupportedProv(prov);
                const backing = placeProv.get(i.backing);
                if (backing) markUnsupportedProv(backing);
                for (const hold of i.holds ?? []) {
                    const hp = placeProv.get(hold.place);
                    if (hp) markUnsupportedProv(hp);
                }
                visitBlock(i.cleanup);
                break;
            }
            case 'make-callable': {
                for (const capture of i.captures) markUnsupportedProv(valueProv.get(capture.value));
                break;
            }
            case 'string': {
                for (const part of i.parts) markUnsupportedProv(valueProv.get(part.value));
                break;
            }
            case 'tuple':
            case 'construct': {
                for (const item of i.items) {
                    const prov = valueProv.get(item);
                    if (prov) markUnsupportedProv(prov);
                }
                break;
            }
            case 'loop': {
                if (i.each) {
                    const prov = valueProv.get(i.each.list);
                    markUnsupportedProv(prov);
                }
                visitBlock(i.body);
                break;
            }
            case 'scope': {
                visitBlock(i.body);
                if (out) {
                    const prov = valueProv.get(i.body.result);
                    if (prov && isLens(out.layout)) valueProv.set(out.id, prov);
                }
                break;
            }
            case 'case': {
                const subjectProv = valueProv.get(i.value);
                if (subjectProv && isLens(valueLayouts.get(i.value)))
                    markUnsupportedProv(subjectProv);
                const subjectLayout = valueLayouts.get(i.value) ?? '';
                for (const arm of i.cases) {
                    for (const p of armPatterns(arm.pattern)) {
                        const places: { place: string; layout: string }[] = [];
                        patternPlaces(low, p, subjectLayout, places);
                        for (const one of places) {
                            if (!placeProv.has(one.place))
                                placeProv.set(one.place, {
                                    root: rootKey('place', one.place),
                                    path: [],
                                });
                        }
                    }
                    visitBlock(arm.body);
                    if (out && isLens(out.layout)) {
                        const armProv = valueProv.get(arm.body.result);
                        if (armProv) valueProv.set(out.id, armProv);
                    }
                }
                break;
            }
            case 'case-focus': {
                const prov = valueProv.get(i.value);
                markUnsupportedProv(prov);
                for (const arm of i.cases) {
                    const armProv = placeProv.get(arm.place);
                    if (armProv) markUnsupportedProv(armProv);
                    visitBlock(arm.body);
                }
                break;
            }
            case 'try': {
                visitBlock(i.body);
                visitBlock(i.handler);
                if (out) {
                    const p1 = valueProv.get(i.body.result);
                    const p2 = valueProv.get(i.handler.result);
                    const p = p1 ?? p2;
                    if (p && isLens(out.layout)) valueProv.set(out.id, provUnion(p, p2));
                }
                break;
            }
            case 'throw': {
                markUnsupportedProv(valueProv.get(i.value));
                break;
            }
            case 'trap':
            case 'constant':
                break;
            case 'native':
            case 'invoke': {
                const name = wrapperName(i);
                const wrapper = i.wrapper ? low.wrapperDefinitions.get(i.wrapper) : undefined;
                const lensProv: Prov[] = [];
                i.args.forEach((arg, index) => {
                    const prov = valueProv.get(arg);
                    if (!prov) return;
                    lensProv.push(prov);
                    if (i.op === 'native') {
                        if (
                            name === '[]' ||
                            name === 'size' ||
                            name === 'dup' ||
                            name === 'slice' ||
                            name === 'fst'
                        )
                            return;
                        if (name === 'swapElements' && index === 2) {
                            nestedWrites.add(prov.root);
                            return;
                        }
                        unsupported.add(prov.root);
                        return;
                    }
                    if (wrapper?.kind === 'invoke' && !('field' in i && i.field !== undefined)) {
                        const target = currentForms.get(wrapper.code);
                        if (!target) {
                            unsupported.add(prov.root);
                            return;
                        }
                        const form = target[index];
                        if (!form) {
                            unsupported.add(prov.root);
                            return;
                        }
                        if (form.kind === 'boxed') {
                            unsupported.add(prov.root);
                            return;
                        }
                        if (form.kind === 'scalar-storage' || form.kind === 'storage') {
                            if (prov.path !== null && prov.path.length === 0)
                                rootWrites.add(prov.root);
                            else nestedWrites.add(prov.root);
                        } else if (form.kind === 'pointer' && form.lens && form.mutable) {
                            nestedWrites.add(prov.root);
                        }
                        return;
                    }
                    unsupported.add(prov.root);
                });
                if (out && isLens(out.layout)) {
                    if (
                        i.op === 'native' &&
                        (name === '[]' || name === 'slice' || name === 'fst' || name === 'dup')
                    ) {
                        let inherited = lensProv[0];
                        for (const prov of lensProv.slice(1))
                            if (inherited) inherited = provUnion(inherited, prov);
                        if (inherited) valueProv.set(out.id, { root: inherited.root, path: null });
                    } else if (wrapper?.kind === 'invoke' && i.op === 'invoke') {
                        for (const prov of lensProv) unsupported.add(prov.root);
                    } else {
                        for (const prov of lensProv) unsupported.add(prov.root);
                    }
                }
                break;
            }
            default:
                break;
        }
        // Discarding a direct token is a no-op; lowering skips disposers for direct values and
        // falls back to the normal cleanup only where no direct token was bound.
    };

    function provUnion(a: Prov, b: Prov | undefined): Prov {
        if (!b) return a;
        if (a.root !== b.root) return { root: a.root, path: null };
        return { root: a.root, path: combinePath(a.path, b.path) };
    }

    visitBlock(code.body);
    return { rootWrites, nestedWrites, unsupported };
}

/**
 * Whether the lens, or one of the parts of a tuple lens, may leave a value of another type behind.
 * A direct parameter is read and written at one layout, so such a lens is passed as its descriptor.
 * A lens layout has a `replacement` field only where its type changes.
 */
const changesType = (low: WasmLowering, lensLayout: string): boolean =>
    layout(low, lensLayout).fields.some(
        (field) =>
            field.name === 'replacement' ||
            (field.name.startsWith('item') &&
                'layout' in field &&
                !!field.layout &&
                changesType(low, field.layout)),
    );

/** Classifies the one private direct ABI of every concrete code in the program. */
export function classifyDirectCodes(low: WasmLowering): Map<string, DirectCodePlan> {
    const forms = new Map<string, DirectParamForm[]>();
    const initial = (c: ConcreteCode): DirectParamForm[] =>
        c.parameters.map((p) => {
            if (p.lensPlace) {
                if (changesType(low, p.layout))
                    return { kind: 'boxed', layout: p.layout, lens: true };
                const valueLayout = endpoint(low, p.layout);
                const scalar = scalarKind(low, valueLayout);
                if (scalar)
                    return {
                        kind: 'scalar-value',
                        layout: p.layout,
                        valueLayout,
                        type: scalarType(low, valueLayout),
                    };
                if (directAggregateLayout(low, valueLayout))
                    return {
                        kind: 'pointer',
                        layout: p.layout,
                        valueLayout,
                        lens: true,
                        mutable: false,
                        bindDirect: true,
                    };
                return { kind: 'boxed', layout: p.layout, lens: true };
            }
            if (scalarKind(low, p.layout))
                return { kind: 'scalar', layout: p.layout, type: scalarType(low, p.layout) };
            if (directAggregateLayout(low, p.layout))
                return {
                    kind: 'pointer',
                    layout: p.layout,
                    valueLayout: p.layout,
                    lens: false,
                    mutable: false,
                    bindDirect: true,
                };
            return { kind: 'boxed', layout: p.layout, lens: false };
        });
    for (const c of low.program.code) forms.set(c.id, initial(c));
    const rootWrites = new Map<string, Set<string>>();
    const nestedWrites = new Map<string, Set<string>>();
    const unsupported = new Map<string, Set<string>>();
    let changed = true;
    for (let iteration = 0; changed && iteration < low.program.code.length * 2 + 8; iteration++) {
        changed = false;
        for (const c of low.program.code) {
            const scan = scanCode(low, c, forms);
            const prevRoot = rootWrites.get(c.id) ?? new Set<string>();
            const prevNested = nestedWrites.get(c.id) ?? new Set<string>();
            const prevUnsupported = unsupported.get(c.id) ?? new Set<string>();
            const mergedRoot = new Set([...prevRoot, ...scan.rootWrites]);
            const mergedNested = new Set([...prevNested, ...scan.nestedWrites]);
            const mergedUnsupported = new Set([...prevUnsupported, ...scan.unsupported]);
            rootWrites.set(c.id, mergedRoot);
            nestedWrites.set(c.id, mergedNested);
            unsupported.set(c.id, mergedUnsupported);
            // Re-derive the forms from the monotone flags.
            const derived = c.parameters.map((p, n): DirectParamForm => {
                const root = rootKey('param', String(n));
                const unsup = mergedUnsupported.has(root);
                if (p.lensPlace) {
                    if (changesType(low, p.layout))
                        return { kind: 'boxed', layout: p.layout, lens: true };
                    const valueLayout = endpoint(low, p.layout);
                    const scalar = scalarKind(low, valueLayout);
                    if (scalar) {
                        if (unsup) return { kind: 'boxed', layout: p.layout, lens: true };
                        if (mergedRoot.has(root) || mergedNested.has(root))
                            return {
                                kind: 'scalar-storage',
                                layout: p.layout,
                                valueLayout,
                                type: scalarType(low, valueLayout),
                            };
                        return {
                            kind: 'scalar-value',
                            layout: p.layout,
                            valueLayout,
                            type: scalarType(low, valueLayout),
                        };
                    }
                    if (directAggregateLayout(low, valueLayout)) {
                        if (unsup) return { kind: 'boxed', layout: p.layout, lens: true };
                        if (mergedRoot.has(root))
                            return { kind: 'storage', layout: p.layout, valueLayout };
                        return {
                            kind: 'pointer',
                            layout: p.layout,
                            valueLayout,
                            lens: true,
                            mutable: mergedNested.has(root),
                            bindDirect: true,
                        };
                    }
                    return { kind: 'boxed', layout: p.layout, lens: true };
                }
                if (scalarKind(low, p.layout))
                    return { kind: 'scalar', layout: p.layout, type: scalarType(low, p.layout) };
                if (directAggregateLayout(low, p.layout))
                    return {
                        kind: 'pointer',
                        layout: p.layout,
                        valueLayout: p.layout,
                        lens: false,
                        mutable: mergedNested.has(root) || mergedRoot.has(root),
                        bindDirect: !unsup,
                    };
                return { kind: 'boxed', layout: p.layout, lens: false };
            });
            const previous = forms.get(c.id)!;
            if (JSON.stringify(previous) !== JSON.stringify(derived)) {
                forms.set(c.id, derived);
                changed = true;
            }
        }
    }
    const plans = new Map<string, DirectCodePlan>();
    for (const c of low.program.code) {
        plans.set(c.id, {
            codeId: c.id,
            params: forms.get(c.id)!,
            result: directResultOf(low, c),
            hasCaptures: c.captures.length > 0,
        });
    }
    low.directPlans = plans;
    return plans;
}
