import { cellContext, fieldAddress, loadField, storeField, type InlineField } from '../layout.ts';
import { add, drop, load, op, store } from '../runtime.ts';
import { call, get, i32, iff, ins, set, type Instruction as I } from '../syntax.ts';
import {
    children,
    layout,
    physicalField,
    physicalFields,
    physicalLayout,
    sameLayout,
    scalarKind,
    scalarRead,
    scalarType,
    tableIndex,
    tag,
    unit,
    unsupported,
    type WasmLowering,
} from './module.ts';
import {
    boxedValue,
    inlineValue,
    pointerWord,
    readScalar,
    scalarValue,
    unitValue,
    type FunctionState,
    type LensValue,
    type LoweredValue,
    type ScalarValue,
} from './state.ts';
import {
    loadStorageField,
    planFieldPath,
    planRecordLayout,
    storeStorageField,
    planForElement,
    type StorageField,
    type StoragePlan,
} from './storage.ts';
import { clone, disposer } from './values.ts';

/**
 * One direct place is a base reference plus a physical path. Every path step records the concrete
 * layouts on both sides, not only a byte offset: layouts of equal byte size can still hold
 * different values and must not be confused. A word slot holds a reference to a boxed value;
 * inline element storage holds the typed field value directly.
 */
export type PlaceFieldStep =
    | {
          readonly kind: 'field';
          readonly fromLayout: string;
          readonly toLayout: string;
          readonly offset: number;
      }
    | {
          readonly kind: 'inline-field';
          readonly fromLayout: string;
          readonly toLayout: string;
          readonly field: InlineField;
      };

export type VectorIndexStep = {
    readonly kind: 'index';
    readonly fromLayout: string;
    readonly toLayout: string;
    readonly index: I;
    readonly stride: number;
};

export type PlaceStep = VectorIndexStep | PlaceFieldStep;

export type DirectPlaceBase =
    | { readonly kind: 'lens'; readonly layout: string; readonly lens: LensValue }
    | {
          readonly kind: 'vector';
          readonly layout: string;
          readonly pointer: I;
          readonly plan?: StoragePlan;
      }
    /** A pointer to a boxed aggregate value (owned or borrowed by a direct ABI). */
    | {
          readonly kind: 'boxed';
          readonly layout: string;
          readonly pointer: I;
          /** For an owned parameter, the Wasm local that holds the pointer and can be replaced. */
          readonly ownedLocal?: string;
      }
    /** The address of a four-byte word slot holding a boxed value pointer. */
    | { readonly kind: 'word-slot'; readonly layout: string; readonly address: I }
    /** A planned inline record element passed directly by a private call. */
    | {
          readonly kind: 'inline-element';
          readonly layout: string;
          readonly address: I;
          readonly plan: StoragePlan;
      }
    /** A raw scalar value held by a read-only direct scalar lens parameter. */
    | { readonly kind: 'scalar-value'; readonly layout: string; readonly value: I }
    /**
     * The address of scalar storage. `dynamic` is a runtime tag when the caller's storage kind is
     * only known at the call (0 typed scalar bytes, 1 boxed scalar word slot).
     */
    | {
          readonly kind: 'scalar-storage';
          readonly layout: string;
          readonly address: I;
          readonly field: StorageField;
          readonly dynamic?: I;
      };

export type DirectPlace = {
    readonly layout: string;
    readonly base: DirectPlaceBase;
    readonly path: readonly PlaceStep[];
};

/** Compatibility name for the lowering token maps. */
export type DirectAccess = DirectPlace;

export type ResolvedPlace =
    | { readonly kind: 'lens'; readonly layout: string; readonly lens: LensValue }
    | { readonly kind: 'word-slot'; readonly layout: string; readonly address: I }
    | {
          readonly kind: 'inline-field';
          readonly layout: string;
          readonly address: I;
          readonly field: StorageField;
      }
    | {
          readonly kind: 'inline-element';
          readonly layout: string;
          readonly address: I;
          readonly plan: StoragePlan;
      }
    | {
          readonly kind: 'scalar-value';
          readonly layout: string;
          readonly value: I;
      }
    | {
          readonly kind: 'scalar-dynamic';
          readonly layout: string;
          readonly address: I;
          readonly field: StorageField;
          readonly wordSlot: I;
      };

type Location =
    | ResolvedPlace
    | { readonly kind: 'boxed'; readonly layout: string; readonly pointer: I }
    | {
          readonly kind: 'vector';
          readonly layout: string;
          readonly pointer: I;
          readonly plan?: StoragePlan;
      };

const dataShape = (low: WasmLowering, id: string): boolean => {
    const origin = layout(low, id).origin;
    return origin.kind === 'data' || origin.kind === 'aggregate';
};

/**
 * The physical steps for a logical projection path through fixed records and one-case unions, or
 * through one field of an inline element plan. Each step keeps the concrete layouts from
 * `layout.ts` so equal-size unrelated layouts cannot be substituted.
 */
export function placeFieldSteps(
    low: WasmLowering,
    startLayout: string,
    rawPath: readonly unknown[],
    plan?: StoragePlan,
): { steps: PlaceFieldStep[]; layout: string } | undefined {
    let current = startLayout;
    let currentPlan = plan;
    if (currentPlan && !sameLayout(low, currentPlan.layout, current)) return undefined;
    const steps: PlaceFieldStep[] = [];
    if (currentPlan?.body !== undefined) {
        if (!rawPath.length) return { steps, layout: current };
        const mapped = planFieldPath(currentPlan, rawPath);
        if (!mapped) return undefined;
        const field = mapped.field;
        steps.push({
            kind: 'inline-field',
            fromLayout: currentPlan.layout,
            toLayout: field.layout,
            field,
        });
        return { steps, layout: field.layout };
    }
    for (const raw of rawPath) {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 0) return undefined;
        if (currentPlan) {
            if (currentPlan.kind === 'scalar') return undefined;
            const mapped = planFieldPath(currentPlan, [n]);
            if (!mapped) return undefined;
            const field = mapped.field;
            steps.push({
                kind: 'inline-field',
                fromLayout: currentPlan.layout,
                toLayout: field.layout,
                field,
            });
            current = field.layout;
            currentPlan = undefined;
            continue;
        }
        const l = layout(low, current);
        if (!dataShape(low, current)) return undefined;
        if (l.kind === 'record') {
            const fields = children(low, current);
            if (n >= fields.length) return undefined;
            const physical = physicalFields(low, current)[n];
            if (!physical) return undefined;
            const to = fields[n]!;
            if (physical.access === 'inline')
                steps.push({
                    kind: 'inline-field',
                    fromLayout: current,
                    toLayout: to,
                    field: physical,
                });
            else
                steps.push({
                    kind: 'field',
                    fromLayout: current,
                    toLayout: to,
                    offset: physical.offset,
                });
            current = to;
        } else if (l.kind === 'union') {
            if (l.fields.length !== 1 || n !== 0) return undefined;
            const field = l.fields[0] as { layout?: string } | undefined;
            if (!field?.layout) return undefined;
            const offset = physicalField(low, current, 1).offset;
            steps.push({
                kind: 'field',
                fromLayout: current,
                toLayout: field.layout,
                offset,
            });
            current = field.layout;
        } else return undefined;
    }
    return { steps, layout: current };
}

function endpointPlan(low: WasmLowering, place: DirectPlace): StoragePlan | undefined {
    if (place.base.kind === 'inline-element') {
        if (place.path.length !== 0) return undefined;
        return sameLayout(low, place.base.plan.layout, place.layout) ? place.base.plan : undefined;
    }
    if (place.base.kind !== 'vector' || !place.base.plan) return undefined;
    if (place.path.length !== 1) return undefined;
    const [step] = place.path;
    if (step?.kind !== 'index') return undefined;
    return sameLayout(low, place.base.plan.layout, step.toLayout) ? place.base.plan : undefined;
}

/** Extends a direct place by a logical projection path. */
export function extendDirectPlace(
    low: WasmLowering,
    place: DirectPlace,
    rawPath: readonly unknown[],
): DirectPlace | undefined {
    if (!rawPath.length) return place;
    const plan = endpointPlan(low, place);
    const shape = placeFieldSteps(low, place.layout, rawPath, plan);
    if (!shape) return undefined;
    return {
        layout: shape.layout,
        base: place.base,
        path: [...place.path, ...shape.steps],
    };
}

/** A direct place rooted at an existing lens argument, before its projection path. */
export function directPlaceForLens(
    low: WasmLowering,
    lens: LensValue,
    layoutId: string,
    rawPath: readonly unknown[],
): DirectPlace | undefined {
    if (lens.composite || lens.maybeComposite) return undefined;
    const shape = placeFieldSteps(low, layoutId, rawPath);
    if (!shape) return undefined;
    return {
        layout: shape.layout,
        base: { kind: 'lens', layout: layoutId, lens },
        path: shape.steps,
    };
}

function resolveDirectPlace(f: FunctionState, place: DirectPlace): ResolvedPlace {
    const { b, low } = f;
    const base = place.base;
    let loc: Location;
    if (base.kind === 'lens') {
        if (!place.path.length) return { kind: 'lens', layout: base.layout, lens: base.lens };
        loc = {
            kind: 'boxed',
            layout: base.layout,
            pointer: b.save(call('lens_get', base.lens.pointer)),
        };
    } else if (base.kind === 'vector') {
        loc = {
            kind: 'vector',
            layout: base.layout,
            pointer: base.pointer,
            ...(base.plan ? { plan: base.plan } : {}),
        };
    } else if (base.kind === 'inline-element') {
        if (!sameLayout(low, base.plan.layout, base.layout))
            return unsupported('Inline element direct place layout mismatch');
        loc = {
            kind: 'inline-element',
            layout: base.layout,
            address: base.address,
            plan: base.plan,
        };
    } else if (base.kind === 'boxed') {
        if (!place.path.length)
            return unsupported('A direct place path cannot leave a boxed value');
        loc =
            layout(low, base.layout).kind === 'vector'
                ? { kind: 'vector', layout: base.layout, pointer: base.pointer }
                : { kind: 'boxed', layout: base.layout, pointer: base.pointer };
    } else if (base.kind === 'word-slot') {
        if (!place.path.length)
            return { kind: 'word-slot', layout: base.layout, address: base.address };
        loc = { kind: 'word-slot', layout: base.layout, address: base.address };
    } else if (base.kind === 'scalar-value') {
        if (place.path.length) return unsupported('Scalar value direct place has a path');
        return { kind: 'scalar-value', layout: base.layout, value: base.value };
    } else {
        if (place.path.length) return unsupported('Scalar storage direct place has a path');
        if (!sameLayout(low, base.field.layout, base.layout))
            return unsupported('Scalar storage layout mismatch');
        if (base.dynamic)
            return {
                kind: 'scalar-dynamic',
                layout: base.layout,
                address: base.address,
                field: base.field,
                wordSlot: base.dynamic,
            };
        return {
            kind: 'inline-field',
            layout: base.layout,
            address: base.address,
            field: base.field,
        };
    }
    for (const step of place.path) {
        if (step.kind === 'index') {
            if (loc.kind === 'word-slot') {
                if (!sameLayout(low, loc.layout, step.fromLayout))
                    return unsupported('Direct place index path mismatch');
                if (layout(low, loc.layout).kind !== 'vector')
                    return unsupported('Direct place index on a non-vector word slot');
                loc = {
                    kind: 'vector',
                    layout: loc.layout,
                    pointer: b.save(load(loc.address)),
                };
            }
            if (loc.kind !== 'vector' || !sameLayout(low, loc.layout, step.fromLayout))
                return unsupported('Direct place index path mismatch');
            const address = b.save(
                add(
                    load(loc.pointer),
                    op('i32.mul', op('i32.wrap_i64', step.index), i32(step.stride)),
                ),
            );
            if (loc.plan) {
                if (loc.plan.kind === 'scalar') {
                    const storageField: StorageField = loc.plan.fields[0]!;
                    if (!sameLayout(low, storageField.layout, step.toLayout))
                        return unsupported('Direct place inline layout mismatch');
                    loc = {
                        kind: 'inline-field',
                        layout: step.toLayout,
                        address,
                        field: storageField,
                    };
                } else {
                    if (!sameLayout(low, loc.plan.layout, step.toLayout))
                        return unsupported('Direct place inline record mismatch');
                    loc = {
                        kind: 'inline-element',
                        layout: step.toLayout,
                        address,
                        plan: loc.plan,
                    };
                }
            } else loc = { kind: 'word-slot', layout: step.toLayout, address };
            continue;
        }
        if (step.kind === 'field') {
            if (loc.kind === 'word-slot') {
                loc = {
                    kind: 'boxed',
                    layout: loc.layout,
                    pointer: b.save(load(loc.address)),
                };
            }
            if (loc.kind !== 'boxed' || !sameLayout(low, loc.layout, step.fromLayout))
                return unsupported('Direct place field path mismatch');
            const address = b.save(
                step.offset === 0 ? loc.pointer : add(loc.pointer, i32(step.offset)),
            );
            loc = { kind: 'word-slot', layout: step.toLayout, address };
            continue;
        }
        if (loc.kind === 'word-slot') {
            if (!sameLayout(low, loc.layout, step.fromLayout))
                return unsupported('Direct place inline field path mismatch');
            loc = { kind: 'boxed', layout: loc.layout, pointer: b.save(load(loc.address)) };
        }
        if (!sameLayout(low, step.toLayout, step.field.layout))
            return unsupported('Direct place inline field layout mismatch');
        if (loc.kind === 'boxed') {
            if (!sameLayout(low, loc.layout, step.fromLayout))
                return unsupported('Direct place inline field path mismatch');
            loc = {
                kind: 'inline-field',
                layout: step.toLayout,
                address: loc.pointer,
                field: step.field,
            };
            continue;
        }
        if (loc.kind !== 'inline-element' || !sameLayout(low, loc.layout, step.fromLayout))
            return unsupported('Direct place inline field path mismatch');
        if (!sameLayout(low, loc.plan.layout, step.fromLayout))
            return unsupported('Direct place inline field layout mismatch');
        loc = {
            kind: 'inline-field',
            layout: step.toLayout,
            address: loc.address,
            field: step.field,
        };
    }
    if (loc.kind === 'boxed' || loc.kind === 'vector')
        return unsupported('Direct place path leaves its base');
    return loc;
}

/** Materializes an inline element as the standard boxed value, for a conversion boundary. */
export function materializeInline(f: FunctionState, plan: StoragePlan, address: I): I {
    const { b, low } = f;
    if (plan.kind === 'scalar') {
        const field = plan.fields[0]!;
        return b.materializeScalar(
            loadStorageField(field, address),
            field.type,
            tableIndex(low, disposer(low, field.layout)),
        );
    }
    const bodyLayout = planRecordLayout(plan);
    const physical = physicalLayout(low, bodyLayout);
    const record = b.alloc(physical.size);
    plan.fields.forEach((field, n) => {
        const dest = physical.fields[n];
        if (!dest || dest.access !== 'inline')
            return unsupported('Inline record storage field is not inline');
        b.emit(storeField(dest, record, loadStorageField(field, address)));
    });
    b.disposerHeader(record, tableIndex(low, disposer(low, bodyLayout)));
    if (plan.body === undefined) return record;
    const name = layout(low, plan.layout).fields[0]?.name;
    if (name === undefined) return unsupported('Nominal record storage has no body case');
    const boxed = b.save(call('make_union', i32(tag(low, name)), record));
    b.disposerHeader(boxed, tableIndex(low, disposer(low, plan.layout)));
    return boxed;
}

/** Reads each scalar field of an inline record element into a scalar local. */
export function inlineFieldsFrom(f: FunctionState, plan: StoragePlan, address: I): ScalarValue[] {
    return plan.fields.map((field) => {
        const raw = f.b.save(loadStorageField(field, address), field.type);
        return scalarValue(field.layout, field.type, raw);
    });
}

/** Writes a replacement value of the element layout into inline element storage. */
export function writeInlineElement(
    f: FunctionState,
    plan: StoragePlan,
    address: I,
    input: LoweredValue,
): void {
    const { low, b } = f;
    if (input.kind === 'inline') {
        if (
            input.fields.length !== plan.fields.length ||
            !sameLayout(low, input.layout, plan.layout)
        )
            return unsupported('Inline value layout does not match element storage');
        plan.fields.forEach((field, n) =>
            b.emit(storeStorageField(field, address, input.fields[n]!.value)),
        );
        return;
    }
    if (plan.kind === 'scalar') {
        const field = plan.fields[0]!;
        if (input.kind === 'scalar') {
            if (!sameLayout(low, input.layout, field.layout))
                return unsupported('Scalar swap layout mismatch');
            b.emit(storeStorageField(field, address, input.value));
            return;
        }
        if (input.kind === 'boxed') {
            if (!sameLayout(low, input.layout, plan.layout))
                return unsupported('Boxed swap layout mismatch');
            b.emit(storeStorageField(field, address, scalarRead(low, field.layout, input.pointer)));
            return;
        }
        return unsupported(`Cannot store a ${input.kind} value in inline scalar storage`);
    }
    if (input.kind === 'boxed' && sameLayout(low, input.layout, plan.layout)) {
        const sourceFields = physicalFields(low, planRecordLayout(plan));
        const source =
            plan.body === undefined
                ? input.pointer
                : b.save(loadField(physicalField(low, plan.layout, 1), input.pointer));
        plan.fields.forEach((field, n) => {
            const sourceField = sourceFields[n];
            if (!sourceField) return unsupported('Inline record source field is missing');
            const raw =
                sourceField.access === 'inline'
                    ? loadField(sourceField, source)
                    : scalarRead(low, field.layout, loadField(sourceField, source));
            b.emit(storeStorageField(field, address, raw));
        });
        return;
    }
    return unsupported(`Cannot store a ${input.kind} value in inline record storage`);
}

function readResolvedScalar(
    f: FunctionState,
    resolved: ResolvedPlace,
    outLayout: string,
): LoweredValue {
    const { low } = f;
    if (scalarKind(low, outLayout) === undefined)
        return unsupported('Direct place scalar read requires a scalar layout');
    if (resolved.kind === 'inline-field') {
        if (!sameLayout(low, resolved.field.layout, outLayout))
            return unsupported('Direct place field read layout mismatch');
        return scalarValue(
            outLayout,
            resolved.field.type,
            loadStorageField(resolved.field, resolved.address),
        );
    }
    const type = scalarType(low, outLayout);
    if (resolved.kind === 'word-slot') {
        const pointer = f.b.save(load(resolved.address));
        return scalarValue(outLayout, type, scalarRead(low, outLayout, pointer), pointer);
    }
    if (resolved.kind === 'lens') {
        const pointer = f.b.save(call('lens_get', resolved.lens.pointer));
        return scalarValue(outLayout, type, scalarRead(low, outLayout, pointer), pointer);
    }
    if (resolved.kind === 'scalar-value') {
        if (!sameLayout(low, resolved.layout, outLayout))
            return unsupported('Scalar value read layout mismatch');
        return scalarValue(outLayout, scalarType(low, outLayout), resolved.value);
    }
    if (resolved.kind === 'scalar-dynamic') {
        if (
            !sameLayout(low, resolved.layout, outLayout) ||
            !sameLayout(low, resolved.field.layout, outLayout)
        )
            return unsupported('Scalar storage read layout mismatch');
        const out = f.b.local(type);
        const word = [set(out, scalarRead(low, outLayout, load(resolved.address)))];
        const direct = [set(out, loadStorageField(resolved.field, resolved.address))];
        f.b.emit(iff(resolved.wordSlot, word, direct));
        return scalarValue(outLayout, type, get(out));
    }
    return unsupported('Direct place scalar read on an inline aggregate');
}

/** Reads one scalar from a direct place, using typed loads for inline storage. */
export function readDirectPlaceScalar(
    f: FunctionState,
    place: DirectPlace,
    outLayout: string,
): LoweredValue {
    if (!sameLayout(f.low, place.layout, outLayout))
        return unsupported('Direct place scalar read layout mismatch');
    return readResolvedScalar(f, resolveDirectPlace(f, place), outLayout);
}

/** Loads the boxed reference currently stored in a direct place. */
export function readDirectPlacePointer(
    f: FunctionState,
    place: DirectPlace,
    expectedLayout: string,
    operation: string,
): I {
    const { low, b } = f;
    if (!sameLayout(low, place.layout, expectedLayout))
        return unsupported(`${operation} layout mismatch`);
    if (!place.path.length) {
        if (place.base.kind === 'boxed') return b.save(place.base.pointer);
        if (place.base.kind === 'vector') return b.save(place.base.pointer);
        if (place.base.kind === 'word-slot') return b.save(load(place.base.address));
    }
    const resolved = resolveDirectPlace(f, place);
    switch (resolved.kind) {
        case 'word-slot':
            return b.save(load(resolved.address));
        case 'lens':
            return b.save(call('lens_get', resolved.lens.pointer));
        case 'inline-element':
            return b.save(materializeInline(f, resolved.plan, resolved.address));
        case 'inline-field':
            return b.save(
                b.materializeScalar(
                    loadStorageField(resolved.field, resolved.address),
                    resolved.field.type,
                    tableIndex(low, disposer(low, resolved.field.layout)),
                ),
            );
        case 'scalar-value': {
            const type = scalarType(low, resolved.layout);
            return b.save(
                b.materializeScalar(
                    resolved.value,
                    type,
                    tableIndex(low, disposer(low, resolved.layout)),
                ),
            );
        }
        case 'scalar-dynamic': {
            const out = b.local();
            const wordSlot = b.into(() => b.emit(set(out, load(resolved.address))));
            const direct = b.into(() =>
                b.emit(
                    set(
                        out,
                        b.materializeScalar(
                            loadStorageField(resolved.field, resolved.address),
                            resolved.field.type,
                            tableIndex(low, disposer(low, resolved.field.layout)),
                        ),
                    ),
                ),
            );
            b.emit(iff(resolved.wordSlot, wordSlot, direct));
            return get(out);
        }
    }
}

/**
 * Materializes a generic lens descriptor for a direct token that reaches a boxed call argument.
 * A stable word slot reads and writes its boxed reference through a kind-zero cell lens; other
 * tokens stay inside proven direct consumers and are not converted here.
 */
export function genericDirectTokenLens(f: FunctionState, place: DirectPlace): I | undefined {
    if (place.path.length) return undefined;
    const base = place.base;
    if (base.kind === 'word-slot') return f.b.save(f.b.lens(0, base.address));
    if (base.kind === 'scalar-storage') {
        // A word slot holds a reference to a box, which is access code 0.
        const typed = i32(cellContext(base.field));
        const context = base.dynamic
            ? ins('i32.mul', [typed, ins('i32.eqz', [base.dynamic])])
            : typed;
        return f.b.save(f.b.lens(0, base.address, 0, 0, context));
    }
    return undefined;
}

/**
 * What a callee takes for a record that has an inline element plan: the address of its fields,
 * because it may be an element of a vector. For a value elsewhere that is the record pointer, and a
 * nominal record keeps it inside its box.
 */
export function recordBodyPointer(f: FunctionState, layoutId: string, pointer: I): I {
    const { low, b } = f;
    const plan = planForElement(low, layoutId);
    if (plan?.kind !== 'record' || plan.body === undefined) return b.save(pointer);
    return b.save(loadField(physicalField(low, layoutId, 1), pointer));
}

/** Reads a pointer to the boxed value a direct place names, for a direct call argument. */
export function directPointerPlace(
    f: FunctionState,
    place: DirectPlace,
    expectedLayout: string,
): I | undefined {
    const { low, b } = f;
    if (!sameLayout(low, place.layout, expectedLayout)) return undefined;
    if (!place.path.length) {
        const base = place.base;
        if (base.kind === 'boxed' || base.kind === 'vector')
            return recordBodyPointer(f, expectedLayout, base.pointer);
        if (base.kind === 'word-slot')
            return recordBodyPointer(f, expectedLayout, load(base.address));
        if (base.kind === 'lens')
            return recordBodyPointer(f, expectedLayout, call('lens_get', base.lens.pointer));
        if (base.kind === 'inline-element' && base.plan.kind === 'record')
            return b.save(base.address);
        return undefined;
    }
    const resolved = resolveDirectPlace(f, place);
    if (resolved.kind === 'word-slot')
        return recordBodyPointer(f, expectedLayout, load(resolved.address));
    if (resolved.kind === 'inline-element' && resolved.plan.kind === 'record')
        return b.save(resolved.address);
    return undefined;
}

/** The storage word address of a mutable record/vector direct call argument. */
export function directStorageAddressPlace(
    f: FunctionState,
    place: DirectPlace,
    expectedLayout: string,
): I | undefined {
    const { low, b } = f;
    if (!sameLayout(low, place.layout, expectedLayout)) return undefined;
    // With an element plan the callee writes the fields, not the word that refers to them.
    const slot = (address: I): I =>
        planForElement(low, expectedLayout)?.kind === 'record'
            ? recordBodyPointer(f, expectedLayout, load(address))
            : b.save(address);
    if (!place.path.length) {
        if (place.base.kind === 'word-slot') return slot(place.base.address);
        if (place.base.kind === 'inline-element' && place.base.plan.kind === 'record')
            return b.save(place.base.address);
        return undefined;
    }
    const resolved = resolveDirectPlace(f, place);
    if (resolved.kind === 'word-slot') return slot(resolved.address);
    if (resolved.kind === 'inline-element' && resolved.plan.kind === 'record')
        return b.save(resolved.address);
    return undefined;
}

/** The scalar storage address and runtime kind of a mutable scalar direct call argument. */
export function directScalarStoragePlace(
    f: FunctionState,
    place: DirectPlace,
    expectedLayout: string,
): { readonly address: I; readonly wordSlot: I } | undefined {
    const { low, b } = f;
    if (!sameLayout(low, place.layout, expectedLayout)) return undefined;
    if (!place.path.length) {
        if (place.base.kind === 'scalar-storage') {
            if (place.base.dynamic)
                return {
                    address: b.save(place.base.address),
                    wordSlot: b.save(place.base.dynamic),
                };
            return { address: b.save(place.base.address), wordSlot: i32(0) };
        }
        if (place.base.kind === 'word-slot')
            return { address: b.save(place.base.address), wordSlot: i32(1) };
        if (place.base.kind === 'scalar-value') return undefined;
    }
    const resolved = resolveDirectPlace(f, place);
    if (resolved.kind === 'inline-field')
        return {
            address: b.save(fieldAddress(resolved.field, resolved.address)),
            wordSlot: i32(0),
        };
    if (resolved.kind === 'word-slot')
        return { address: b.save(resolved.address), wordSlot: i32(1) };
    if (resolved.kind === 'scalar-dynamic')
        return {
            address: b.save(resolved.address),
            wordSlot: b.save(resolved.wordSlot),
        };
    return undefined;
}

/** Duplicates a direct place value, cloning aggregates only when an owned copy is needed. */
export function dupDirectPlace(
    f: FunctionState,
    place: DirectPlace,
    outLayout: string,
    outId: string,
): LoweredValue {
    const { low } = f;
    if (!sameLayout(low, place.layout, outLayout)) return unsupported('Direct dup layout mismatch');
    if (scalarKind(low, outLayout) !== undefined)
        return readResolvedScalar(f, resolveDirectPlace(f, place), outLayout);
    if (!place.path.length && place.base.kind === 'boxed')
        return boxedValue(outLayout, call(clone(low, outLayout), place.base.pointer));
    if (!place.path.length && place.base.kind === 'vector')
        return boxedValue(outLayout, call(clone(low, outLayout), place.base.pointer));
    if (!place.path.length && place.base.kind === 'word-slot')
        return boxedValue(outLayout, call(clone(low, outLayout), load(place.base.address)));
    const resolved = resolveDirectPlace(f, place);
    if (resolved.kind === 'inline-element') {
        if (resolved.plan.kind !== 'record')
            return unsupported('Direct dup on a non-record inline element');
        if (f.inlineValues.has(outId))
            return inlineValue(
                outLayout,
                resolved.plan,
                inlineFieldsFrom(f, resolved.plan, resolved.address),
            );
        return boxedValue(outLayout, materializeInline(f, resolved.plan, resolved.address));
    }
    let pointer: I;
    if (resolved.kind === 'word-slot') pointer = load(resolved.address);
    else if (resolved.kind === 'lens') pointer = call('lens_get', resolved.lens.pointer);
    else return unsupported('Direct dup on an inline scalar field');
    return boxedValue(outLayout, call(clone(low, outLayout), pointer));
}

/** Copies a direct place value at a copy-read boundary. */
export function copyReadDirectPlace(
    f: FunctionState,
    place: DirectPlace,
    outLayout: string,
): LoweredValue {
    const { low } = f;
    if (!sameLayout(low, place.layout, outLayout))
        return unsupported('Direct copy-read layout mismatch');
    if (scalarKind(low, outLayout) !== undefined)
        return readResolvedScalar(f, resolveDirectPlace(f, place), outLayout);
    if (!place.path.length && place.base.kind === 'boxed')
        return boxedValue(outLayout, call(clone(low, outLayout), place.base.pointer));
    if (!place.path.length && place.base.kind === 'vector')
        return boxedValue(outLayout, call(clone(low, outLayout), place.base.pointer));
    if (!place.path.length && place.base.kind === 'word-slot')
        return boxedValue(outLayout, call(clone(low, outLayout), load(place.base.address)));
    const resolved = resolveDirectPlace(f, place);
    if (resolved.kind === 'inline-element' && resolved.plan.kind === 'record')
        return boxedValue(outLayout, materializeInline(f, resolved.plan, resolved.address));
    let pointer: I;
    if (resolved.kind === 'word-slot') pointer = load(resolved.address);
    else if (resolved.kind === 'lens') pointer = call('lens_get', resolved.lens.pointer);
    else return unsupported('Direct copy-read on an inline scalar field');
    return boxedValue(outLayout, call(clone(low, outLayout), pointer));
}

/** Moves the value out of a direct place, clearing a boxed word slot or owned local. */
export function moveDirectPlace(
    f: FunctionState,
    place: DirectPlace,
    outLayout: string,
): LoweredValue {
    const { low, b } = f;
    if (!sameLayout(low, place.layout, outLayout))
        return unsupported('Direct move layout mismatch');
    if (scalarKind(low, outLayout) !== undefined)
        return readResolvedScalar(f, resolveDirectPlace(f, place), outLayout);
    if (!place.path.length && place.base.kind === 'word-slot') {
        const old = b.save(load(place.base.address));
        b.emit(store(place.base.address, unit));
        return boxedValue(outLayout, old);
    }
    if (!place.path.length && place.base.kind === 'boxed') {
        if (place.base.ownedLocal) {
            const old = b.save(place.base.pointer);
            b.emit(set(place.base.ownedLocal, unit));
            return boxedValue(outLayout, old);
        }
        return boxedValue(outLayout, b.save(place.base.pointer));
    }
    if (!place.path.length && place.base.kind === 'vector') {
        return boxedValue(outLayout, b.save(place.base.pointer));
    }
    if (!place.path.length && place.base.kind === 'lens') {
        const old = b.save(call('lens_get', place.base.lens.pointer));
        b.emit(drop(call('lens_set', place.base.lens.pointer, unit)));
        return boxedValue(outLayout, old);
    }
    const resolved = resolveDirectPlace(f, place);
    if (resolved.kind === 'word-slot') {
        const old = b.save(load(resolved.address));
        b.emit(store(resolved.address, unit));
        return layout(low, outLayout).kind === 'unit' ? unitValue(old) : boxedValue(outLayout, old);
    }
    if (resolved.kind === 'inline-element') {
        const old = b.save(materializeInline(f, resolved.plan, resolved.address));
        return boxedValue(outLayout, old);
    }
    return unsupported('Direct move on an unaddressable place');
}

/**
 * Swaps a value into a direct place, keeping the old value when the result observes it and
 * replacing word-slot references instead of mutating a possibly shared scalar box.
 */
export function swapDirectPlace(
    f: FunctionState,
    place: DirectPlace,
    input: LoweredValue,
    valueLayout: string | undefined,
    outLayout: string,
    dead: boolean,
): LoweredValue {
    const { low, b } = f;
    if (
        !valueLayout ||
        !sameLayout(low, place.layout, valueLayout) ||
        !sameLayout(low, place.layout, outLayout)
    )
        return unsupported('Direct swap layout mismatch');
    const resolved = resolveDirectPlace(f, place);
    const skipOld =
        dead &&
        (scalarKind(low, place.layout) !== undefined ||
            resolved.kind === 'inline-field' ||
            resolved.kind === 'scalar-dynamic' ||
            (resolved.kind === 'inline-element' && resolved.plan.dispose === false));
    if (resolved.kind === 'scalar-value')
        return unsupported('Cannot swap into a read-only scalar value');
    if (resolved.kind === 'scalar-dynamic') {
        if (
            !sameLayout(low, resolved.field.layout, outLayout) ||
            !sameLayout(low, resolved.field.layout, place.layout)
        )
            return unsupported('Direct scalar storage swap layout mismatch');
        const old = skipOld ? undefined : b.local(resolved.field.type);
        if (old !== undefined) {
            const word = b.into(() =>
                b.emit(set(old, scalarRead(low, outLayout, load(resolved.address)))),
            );
            const direct = b.into(() =>
                b.emit(set(old, loadStorageField(resolved.field, resolved.address))),
            );
            b.emit(iff(resolved.wordSlot, word, direct));
        }
        const replacement = b.save(readScalar(f, input, 'swap value'), resolved.field.type);
        const storeWord = b.into(() => {
            const boxed = b.materializeScalar(
                replacement,
                resolved.field.type,
                tableIndex(low, disposer(low, resolved.field.layout)),
            );
            b.emit(store(resolved.address, boxed));
        });
        const storeDirect = b.into(() =>
            b.emit(storeStorageField(resolved.field, resolved.address, replacement)),
        );
        b.emit(iff(resolved.wordSlot, storeWord, storeDirect));
        return skipOld ? unitValue() : scalarValue(outLayout, resolved.field.type, get(old!));
    }
    if (resolved.kind === 'inline-field') {
        if (!sameLayout(low, resolved.field.layout, outLayout))
            return unsupported('Direct field swap layout mismatch');
        const old = skipOld
            ? undefined
            : b.save(loadStorageField(resolved.field, resolved.address), resolved.field.type);
        const replacement = readScalar(f, input, 'swap value');
        b.emit(storeStorageField(resolved.field, resolved.address, replacement));
        return skipOld ? unitValue() : scalarValue(outLayout, resolved.field.type, old!);
    }
    if (resolved.kind === 'inline-element') {
        if (resolved.plan.kind !== 'record')
            return unsupported('Direct swap on a non-record inline element');
        const old = skipOld
            ? undefined
            : b.save(materializeInline(f, resolved.plan, resolved.address));
        writeInlineElement(f, resolved.plan, resolved.address, input);
        return skipOld ? unitValue() : boxedValue(outLayout, old!);
    }
    if (resolved.kind === 'word-slot') {
        const old = skipOld ? undefined : b.save(load(resolved.address));
        const replacement = pointerWord(f, input, 'swap value');
        b.emit(store(resolved.address, replacement));
        if (skipOld) return unitValue();
        return layout(low, outLayout).kind === 'unit'
            ? unitValue(old!)
            : boxedValue(outLayout, old!);
    }
    if (resolved.kind === 'lens') {
        const old = skipOld ? undefined : b.save(call('lens_get', resolved.lens.pointer));
        const replacement = pointerWord(f, input, 'swap value');
        b.emit(drop(call('lens_set', resolved.lens.pointer, replacement)));
        if (skipOld) return unitValue();
        return layout(low, outLayout).kind === 'unit'
            ? unitValue(old!)
            : boxedValue(outLayout, old!);
    }
    if (!place.path.length && place.base.kind === 'boxed' && place.base.ownedLocal) {
        const old = skipOld ? undefined : b.save(place.base.pointer);
        const replacement = pointerWord(f, input, 'swap value');
        b.emit(set(place.base.ownedLocal, replacement));
        if (skipOld) return unitValue();
        return layout(low, outLayout).kind === 'unit'
            ? unitValue(old!)
            : boxedValue(outLayout, old!);
    }
    return unsupported('Direct swap on an unaddressable boxed place');
}
