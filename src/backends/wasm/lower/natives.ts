import {
    arrayResourceMessage,
    maxCollectionBytes,
    maxCollectionLength,
} from '@/src/resource-limits.ts';
import type { ConcreteABI } from '@/src/concrete-ir/concrete-ir.ts';
import { assertEqualText, type DisplayShape } from '@/src/display-shape.ts';
import { appendLiteral, finishText, renderer } from './render.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { importName, requireImport, type RuntimeImport } from '@/src/runtime-imports.ts';
import { loadField, projectionContext, storeField, vectorBox } from '../layout.ts';
import {
    call,
    f64,
    get,
    i32,
    i64,
    iff,
    ins,
    set,
    type Instruction as I,
    type ValueType,
} from '../syntax.ts';
import { add, drop, global, globalSet, load, op, ret, store, trap } from '../runtime.ts';
import { Builder, blockLoop, each, eachCons } from './builder.ts';
import { endpoint } from './patterns.ts';
import {
    elementBytes,
    loadStorageField,
    maxPlanLength,
    planRecordLayout,
    storeStorageField,
    vectorPlan,
    type StoragePlan,
} from './storage.ts';
import { clone, disposer, equality } from './values.ts';
import { stringBuilderNatives } from './string-builders.ts';
import { tableNatives } from './table-natives.ts';
import {
    errorPayloadRecord,
    headerField,
    headerRecord,
    isWasmScalarKind,
    layout,
    listPairLayout,
    physicalFields,
    physicalLayout,
    raise,
    raises,
    scalarRead,
    scalarType,
    tableIndex,
    tag,
    text,
    unit,
    unsupported,
    variantLayout,
    type WasmLowering,
} from './module.ts';

/**
 * What a boxed native sees before its own code runs: its operands and their scalar reads. `kind`
 * and `t` describe the first argument. A result leaves as a box (`box`), or as an error
 * (`checked`).
 */
export type NativeCall = {
    readonly low: WasmLowering;
    readonly b: Builder;
    /** The native's name, without `native/`. */
    readonly name: string;
    readonly args: I[];
    readonly argLayouts: string[];
    readonly result: string;
    readonly kind: string;
    readonly t: ValueType;
    readonly a: I;
    readonly c: I;
    readonly x: I;
    readonly y: I;
    /** A new box for a scalar, of the result's type unless `type` is given. */
    readonly box: (value: I, type?: ValueType) => I;
    /**
     * Raises `error` with the payload that `payload` builds, when `condition` holds. Emits nothing
     * if the call cannot raise it, which its ABI says.
     */
    readonly checked: (condition: I, error: string, payload: () => I) => void;
    /** On `assertEqual`: how a failure spells its operands. */
    readonly display?: DisplayShape;
};

/**
 * What a raw scalar native sees: the scalar reads of its operands, their concrete layout kinds and
 * Wasm scalar types, and the result's concrete layout. It returns a raw scalar value, not a box.
 * A checked failure asks `pointer` for an operand's boxed pointer; only a failure path calls it.
 */
export type RawNativeCall = {
    readonly low: WasmLowering;
    readonly b: Builder;
    readonly name: string;
    readonly layouts: readonly string[];
    readonly kinds: readonly string[];
    readonly types: readonly ValueType[];
    /** The raw scalar read of each operand, in source order. */
    readonly values: readonly I[];
    readonly result: string;
    readonly resultKind: string;
    readonly resultType: ValueType;
    /** A boxed pointer for the operand at `index`, for a checked-error payload. */
    readonly pointer: (index: number) => I;
    /**
     * Raises `error` with the payload that `payload` builds, when `condition` holds. Emits nothing
     * if the call cannot raise it, which its ABI says.
     */
    readonly checked: (condition: I, error: string, payload: () => I) => void;
};

/**
 * A raw scalar operation shared by the boxed wrapper and the typed-operand call path. `accepts`
 * admits the concrete layout kinds for which `run` is exact; anything else falls back to the
 * boxed implementation or is refused.
 */
export type RawNativeSpec = {
    readonly accepts: (kinds: readonly string[], resultKind: string) => boolean;
    readonly run: (call: RawNativeCall) => I;
};

type NativeOperation = (n: NativeCall) => I;

/** One row of the native table: a boxed implementation, a raw scalar path, or both. */
export type NativeEntry = {
    readonly boxed?: NativeOperation;
    readonly raw?: RawNativeSpec;
};

const boxed = (boxed: NativeOperation): NativeEntry => ({ boxed });
const raw = (raw: RawNativeSpec): NativeEntry => ({ raw });

/** A resolved runtime identity for a native definition. */
export type ResolvedNative = {
    /** The canonical runtime definition, after runtime-service alias resolution. */
    readonly canonical: string;
    /** The runtime import name, and the key in the `natives` table. */
    readonly name: string;
    readonly runtime: RuntimeImport;
    readonly entry: NativeEntry;
};

/** Resolves a native definition to its canonical runtime identity, import metadata and table row. */
export function resolveNative(low: WasmLowering, definition: string): ResolvedNative {
    const canonical = runtimeDefinition(low.program.semantic.program, definition);
    const runtime = requireImport(canonical, 'wasm', low.program.target);
    const name = importName(canonical);
    const entry = natives.get(name) ?? unsupported(`Native import ${canonical}`);
    return { canonical, name, runtime, entry };
}

/** A native resolved for the raw scalar path: concrete operand layouts, kinds and types are fixed. */
export type ResolvedRawNative = {
    readonly native: ResolvedNative;
    readonly raw: RawNativeSpec;
    readonly kinds: readonly string[];
    readonly types: readonly ValueType[];
    readonly resultKind: string;
    readonly resultType: ValueType;
};

/**
 * Resolves the raw scalar path for one call. Only owned scalar operands and an owned scalar result
 * qualify; the runtime import's argument modes and the table entry's accepted layout kinds decide.
 */
export function resolveRawNative(
    low: WasmLowering,
    definition: string,
    argLayouts: readonly string[],
    resultLayout: string,
): ResolvedRawNative | undefined {
    const native = resolveNative(low, definition),
        spec = native.entry.raw;
    if (!spec) return undefined;
    if (
        !native.runtime.arguments.every((mode) => mode === 'owned') ||
        native.runtime.result !== 'owned' ||
        argLayouts.length !== native.runtime.arguments.length
    )
        return undefined;
    const kinds = argLayouts.map((id) => layout(low, id).kind),
        resultKind = layout(low, resultLayout).kind;
    if (!kinds.every(isWasmScalarKind) || !isWasmScalarKind(resultKind)) return undefined;
    if (!spec.accepts(kinds, resultKind)) return undefined;
    return {
        native,
        raw: spec,
        kinds,
        types: argLayouts.map((id) => scalarType(low, id)),
        resultKind,
        resultType: scalarType(low, resultLayout),
    };
}

/**
 * Lowers a call to a native into `b` and returns its boxed result. The checks that every native
 * makes run first, in this order, and then the native's own operation; a name without one is
 * refused. A scalar native uses its raw operation and boxes the result, so the boxed wrapper and
 * the typed call path share operation selection.
 */
export function lowerNative(
    low: WasmLowering,
    b: Builder,
    definition: string,
    args: I[],
    abi: ConcreteABI,
    display?: DisplayShape,
): I {
    const { arguments: argLayouts, result } = abi;
    const resolved = resolveNative(low, definition);
    const rawNative = resolveRawNative(low, definition, argLayouts, result);
    if (rawNative) {
        const values = args.map((a, n) => scalarRead(low, argLayouts[n]!, a));
        const call: RawNativeCall = {
            low,
            b,
            name: resolved.name,
            layouts: argLayouts,
            kinds: rawNative.kinds,
            types: rawNative.types,
            values,
            result,
            resultKind: rawNative.resultKind,
            resultType: rawNative.resultType,
            pointer: (index) => args[index]!,
            checked: (condition, error, payload) => {
                if (!raises(low, abi.id, error)) return;
                const failure = b.into(() => {
                    raise(low, b, error, payload());
                    b.emit(ret(unit));
                });
                b.emit(iff(condition, failure));
            },
        };
        return b.scalar(rawNative.raw.run(call), rawNative.resultType);
    }
    if (!resolved.entry.boxed) return unsupported(`Native import ${resolved.canonical}`);
    const kind = argLayouts.length ? layout(low, argLayouts[0]!).kind : 'unit';
    const t = argLayouts.length ? scalarType(low, argLayouts[0]!) : 'i32';
    const a = args[0],
        c = args[1];
    const x = a && scalarRead(low, argLayouts[0]!, a),
        y = c && scalarRead(low, argLayouts[1]!, c);
    const native: NativeCall = {
        low,
        b,
        name: resolved.name,
        args,
        argLayouts,
        ...(display ? { display } : {}),
        result,
        kind,
        t,
        a,
        c,
        x,
        y,
        box: (value, type = scalarType(low, result)) => b.scalar(value, type),
        checked: (condition, error, payload) => {
            if (!raises(low, abi.id, error)) return;
            const failure = b.into(() => {
                raise(low, b, error, payload());
                b.emit(ret(unit));
            });
            b.emit(iff(condition, failure));
        },
    };
    return resolved.entry.boxed(native);
}

/** A string's characters as a `List(Char)`: a `cons` cell for each, ending in `nil`. */
function charList({ low, b, a, argLayouts, result }: NativeCall): I {
    const bytesField = headerField(low, argLayouts[0]!, 0),
        lengthField = headerField(low, argLayouts[0]!, 1);
    const cursor = b.local(),
        end = b.save(add(loadField(bytesField, a), loadField(lengthField, a))),
        code = b.local(),
        byte = b.local();
    const nil = b.save(call('make_union', i32(tag(low, 'nil')), unit)),
        root = b.words([nil]),
        tail = b.local();
    const pairLayout = listPairLayout(low, result),
        pairFields = physicalFields(low, pairLayout),
        headField = pairFields[0]!,
        tailField = pairFields[1]!,
        pairSize = physicalLayout(low, pairLayout).size;
    b.emit(set(cursor, loadField(bytesField, a)));
    b.emit(set(tail, root));
    const body = b.into(() => {
        b.emit(ins('br_if', [op('i32.ge_u', get(cursor), end)], 'charsEnd'));
        b.emit(set(byte, ins('i32.load8_u', [get(cursor)])));
        b.emit(set(cursor, add(get(cursor), i32(1))));
        const decode = (count: number, mask: number): I[] => {
            const nested: I[] = [set(code, op('i32.and', get(byte), i32(mask)))];
            for (let n = 1; n < count; n++)
                nested.push(
                    set(
                        code,
                        op(
                            'i32.or',
                            op('i32.shl', get(code), i32(6)),
                            op('i32.and', ins('i32.load8_u', [get(cursor)]), i32(63)),
                        ),
                    ),
                    set(cursor, add(get(cursor), i32(1))),
                );
            return nested;
        };
        b.emit(
            iff(
                op('i32.lt_u', get(byte), i32(128)),
                [set(code, get(byte))],
                [
                    iff(op('i32.lt_u', get(byte), i32(224)), decode(2, 31), [
                        iff(op('i32.lt_u', get(byte), i32(240)), decode(3, 15), decode(4, 7)),
                    ]),
                ],
            ),
        );
        const pair = b.alloc(pairSize);
        b.emit(
            storeField(
                headField,
                pair,
                headField.access === 'inline' ? get(code) : b.scalar(get(code), 'i32'),
            ),
        );
        b.emit(storeField(tailField, pair, nil));
        const node = b.save(call('make_union', i32(tag(low, 'cons')), pair));
        b.emit(store(get(tail), node));
        b.emit(set(tail, add(pair, i32(tailField.offset))));
        b.emit(ins('br', [], 'chars'));
    });
    blockLoop(b, 'charsEnd', 'chars', body);
    return load(root);
}

/** `String.byteCount`: the UTF-8 byte length of a string box. */
function stringByteCount({ low, a, argLayouts, box }: NativeCall): I {
    return box(op('i64.extend_i32_u', loadField(headerField(low, argLayouts[0]!, 1), a)));
}

/** `String.charCount`: count bytes that begin a scalar value. */
function stringCharCount({ low, b, a, argLayouts, box }: NativeCall): I {
    const bytes = b.save(loadField(headerField(low, argLayouts[0]!, 0), a)),
        length = b.save(loadField(headerField(low, argLayouts[0]!, 1), a)),
        count = b.local();
    b.emit(set(count, i32(0)));
    each(b, length, (k) => {
        b.emit(
            iff(
                op(
                    'i32.ne',
                    op('i32.and', ins('i32.load8_u', [add(bytes, k)]), i32(0xc0)),
                    i32(0x80),
                ),
                [set(count, add(get(count), i32(1)))],
            ),
        );
    });
    return box(op('i64.extend_i32_u', get(count)));
}

/** `String.stripPrefix`: the suffix after a matching prefix in Some, else None. */
function stringStripPrefix({ low, b, a, c, argLayouts }: NativeCall): I {
    const bytes = b.save(loadField(headerField(low, argLayouts[0]!, 0), a)),
        length = b.save(loadField(headerField(low, argLayouts[0]!, 1), a)),
        prefixBytes = b.save(loadField(headerField(low, argLayouts[1]!, 0), c)),
        prefixLength = b.save(loadField(headerField(low, argLayouts[1]!, 1), c));
    const matches = b.save(call('string_has_prefix', bytes, length, prefixBytes, prefixLength));
    const result = b.local();
    const some = tag(low, 'Some'),
        none = tag(low, 'None');
    b.emit(set(result, call('make_union', i32(none), unit)));
    b.emit(
        iff(matches, [
            set(
                result,
                call(
                    'make_union',
                    i32(some),
                    call('string_slice', bytes, prefixLength, op('i32.sub', length, prefixLength)),
                ),
            ),
        ]),
    );
    return get(result);
}

/** `String.compare`: -1, 0 or 1 by the bytes of the two strings, then by their lengths. */
function stringCompare({ low, b, a, c, argLayouts, box }: NativeCall): I {
    const bytes = b.save(loadField(headerField(low, argLayouts[0]!, 0), a)),
        length = b.save(loadField(headerField(low, argLayouts[0]!, 1), a)),
        otherBytes = b.save(loadField(headerField(low, argLayouts[1]!, 0), c)),
        otherLength = b.save(loadField(headerField(low, argLayouts[1]!, 1), c));
    return box(
        op('i64.extend_i32_s', call('string_compare', bytes, length, otherBytes, otherLength)),
    );
}

/** `String.split`: literal non-overlapping fields, or scalar fields for an empty separator. */
function stringSplit({ low, b, a, c, result, argLayouts }: NativeCall): I {
    const cons = tag(low, 'cons'),
        nil = tag(low, 'nil');
    const bytesField = headerField(low, argLayouts[0]!, 0),
        lengthField = headerField(low, argLayouts[0]!, 1);
    const bytes = b.save(loadField(bytesField, a)),
        length = b.save(loadField(lengthField, a));
    const separatorField = headerField(low, argLayouts[1]!, 0),
        separatorLengthField = headerField(low, argLayouts[1]!, 1);
    const separator = b.save(loadField(separatorField, c)),
        separatorLength = b.save(loadField(separatorLengthField, c));
    const empty = b.save(call('make_union', i32(nil), unit));
    const head = b.local(),
        tail = b.local();
    const pairLayout = listPairLayout(low, result),
        pairFields = physicalFields(low, pairLayout),
        headField = pairFields[0]!,
        tailField = pairFields[1]!,
        pairSize = physicalLayout(low, pairLayout).size;
    b.emit(set(head, empty));
    b.emit(set(tail, i32(0)));
    const append = (piece: I): void => {
        const pair = b.alloc(pairSize);
        b.emit(storeField(headField, pair, piece));
        b.emit(storeField(tailField, pair, empty));
        const node = b.save(call('make_union', i32(cons), pair));
        b.emit(iff(get(tail), [store(get(tail), node)], [set(head, node)]));
        b.emit(set(tail, add(pair, i32(tailField.offset))));
    };
    const splitScalars = b.into(() => {
        const at = b.local();
        b.emit(set(at, i32(0)));
        const label = `scalarSplit${b.fn.locals.length}`;
        const body = b.into(() => {
            b.emit(ins('br_if', [op('i32.ge_u', get(at), length)], label + 'End'));
            const lead = b.save(ins('i32.load8_u', [add(bytes, get(at))]));
            const width = b.local();
            b.emit(set(width, i32(1)));
            b.emit(
                iff(op('i32.ge_u', lead, i32(128)), [
                    set(width, i32(2)),
                    iff(op('i32.ge_u', lead, i32(224)), [
                        set(width, i32(3)),
                        iff(op('i32.ge_u', lead, i32(240)), [set(width, i32(4))]),
                    ]),
                ]),
            );
            b.emit(
                iff(op('i32.gt_u', get(width), op('i32.sub', length, get(at))), [
                    set(width, op('i32.sub', length, get(at))),
                ]),
            );
            append(call('string_slice', bytes, get(at), get(width)));
            b.emit(set(at, add(get(at), get(width))));
            b.emit(ins('br', [], label));
        });
        blockLoop(b, label + 'End', label, body);
    });
    const splitLiteral = b.into(() => {
        const position = b.local(),
            start = b.local(),
            found = b.local();
        b.emit(set(position, i32(0)));
        b.emit(set(start, i32(0)));
        const label = `literalSplit${b.fn.locals.length}`;
        const body = b.into(() => {
            b.emit(
                set(
                    found,
                    call('string_find', bytes, length, separator, separatorLength, get(position)),
                ),
            );
            b.emit(ins('br_if', [op('i32.lt_s', get(found), i32(0))], label + 'End'));
            append(call('string_slice', bytes, get(start), op('i32.sub', get(found), get(start))));
            b.emit(set(start, add(get(found), separatorLength)));
            b.emit(set(position, get(start)));
            b.emit(ins('br', [], label));
        });
        blockLoop(b, label + 'End', label, body);
        append(call('string_slice', bytes, get(start), op('i32.sub', length, get(start))));
    });
    b.emit(iff(op('i32.eqz', separatorLength), splitScalars, splitLiteral));
    return get(head);
}

/** `String.join`: one allocation sized to the result, filled in two linear passes. */
function stringJoin({ low, b, a, c, argLayouts, result }: NativeCall): I {
    const cons = tag(low, 'cons');
    const pieceBytesField = headerField(low, argLayouts[1]!, 0),
        pieceLengthField = headerField(low, argLayouts[1]!, 1);
    const separator = b.save(loadField(pieceBytesField, c)),
        separatorLength = b.save(loadField(pieceLengthField, c));
    const pairFields = physicalFields(low, listPairLayout(low, argLayouts[0]!)),
        headField = pairFields[0]!,
        tailField = pairFields[1]!;
    const total = b.local(),
        count = b.local();
    b.emit(set(total, i32(0)));
    b.emit(set(count, i32(0)));
    eachCons(b, cons, a, headField, tailField, (pair, head) => {
        const piece = b.save(loadField(head, pair));
        b.emit(set(total, add(get(total), loadField(pieceLengthField, piece))));
        b.emit(set(count, add(get(count), i32(1))));
    });
    b.emit(
        iff(op('i32.gt_u', get(count), i32(0)), [
            set(
                total,
                add(get(total), op('i32.mul', op('i32.sub', get(count), i32(1)), separatorLength)),
            ),
        ]),
    );
    const data = b.save(call('allocate', get(total)));
    const offset = b.local(),
        first = b.local();
    b.emit(set(offset, i32(0)));
    b.emit(set(first, i32(1)));
    eachCons(b, cons, a, headField, tailField, (pair, head) => {
        b.emit(
            iff(op('i32.eqz', get(first)), [
                iff(op('i32.gt_u', separatorLength, i32(0)), [
                    ins('memory.copy', [add(data, get(offset)), separator, separatorLength]),
                    set(offset, add(get(offset), separatorLength)),
                ]),
            ]),
        );
        b.emit(set(first, i32(0)));
        const piece = b.save(loadField(head, pair));
        const pieceLength = b.save(loadField(pieceLengthField, piece));
        b.emit(
            iff(op('i32.gt_u', pieceLength, i32(0)), [
                ins('memory.copy', [
                    add(data, get(offset)),
                    loadField(pieceBytesField, piece),
                    pieceLength,
                ]),
                set(offset, add(get(offset), pieceLength)),
            ]),
        );
    });
    return headerRecord(low, b, result, data, get(total));
}

/** Whether a vector keeps each `U8` inline, as one byte. Otherwise it has a boxed slot for each. */
function inlineBytes(low: WasmLowering, vectorLayout: string): boolean {
    const plan = vectorPlan(low, vectorLayout);
    if (!plan) return false;
    if (plan.kind !== 'scalar' || plan.fields[0]?.kind !== 'u8' || plan.stride !== 1)
        return unsupported('Inline U8 storage is not one byte for each element');
    return true;
}

/** `String.toUtf8`: a new vector of the string's bytes, which shares nothing with the string. */
function stringToUtf8({ low, b, a, argLayouts, result }: NativeCall): I {
    const bytes = b.save(loadField(headerField(low, argLayouts[0]!, 0), a)),
        length = b.save(loadField(headerField(low, argLayouts[0]!, 1), a));
    const inline = inlineBytes(low, result),
        stride = inline ? 1 : 4;
    b.emit(iff(op('i32.gt_u', length, i32(maxPlanLength(stride))), trap(1)));
    const data = b.save(call('allocate', inline ? length : op('i32.mul', length, i32(stride))));
    if (inline) b.emit(ins('memory.copy', [data, bytes, length]));
    else
        each(b, length, (k) => {
            const box = b.scalar(ins('i32.load8_u', [add(bytes, k)]), 'i32');
            b.emit(store(add(data, op('i32.mul', k, i32(stride))), box));
        });
    return headerRecord(low, b, result, data, length);
}

/**
 * `String.fromUtf8`: `Ok` with a new string, or `Err` with where the focused bytes stop being
 * UTF-8. Inline bytes are checked where they are, and boxed ones are gathered first.
 */
function stringFromUtf8({ low, b, a, argLayouts, result }: NativeCall): I {
    const vectorLayout = endpoint(low, argLayouts[0]!);
    const vector = b.save(call('lens_get', a));
    const source = b.save(loadField(headerField(low, vectorLayout, 0), vector)),
        length = b.save(loadField(headerField(low, vectorLayout, 1), vector));
    const inline = inlineBytes(low, vectorLayout);
    const bytes = inline ? source : b.save(call('allocate', length));
    if (!inline)
        each(b, length, (k) =>
            b.emit(
                ins('i32.store8', [
                    add(bytes, k),
                    load(load(add(source, op('i32.mul', k, i32(4))))),
                ]),
            ),
        );
    const invalid = b.save(call('utf8_invalid_at', bytes, length)),
        made = b.local();
    const ok = b.into(() => {
        const text = inline
            ? call('string_slice', bytes, i32(0), length)
            : headerRecord(low, b, variantLayout(low, result, 'Ok'), bytes, length);
        b.emit(set(made, call('make_union', i32(tag(low, 'Ok')), text)));
    });
    const err = b.into(() => {
        const errorLayout = variantLayout(low, result, 'Err'),
            offset = physicalFields(low, errorLayout)[0];
        if (offset?.access !== 'inline') return unsupported('A UTF-8 error has no inline offset');
        const error = b.alloc(physicalLayout(low, errorLayout).size);
        b.emit(storeField(offset, error, op('i64.extend_i32_u', invalid)));
        b.emit(set(made, call('make_union', i32(tag(low, 'Err')), error)));
    });
    b.emit(iff(op('i32.eq', invalid, i32(-1)), ok, err));
    return get(made);
}

/** Writes a standard boxed element value into inline element storage. */
function storePlanElement(
    low: WasmLowering,
    b: Builder,
    plan: StoragePlan,
    address: I,
    pointer: I,
): void {
    if (plan.kind === 'scalar') {
        const field = plan.fields[0]!;
        b.emit(
            storeStorageField(field, address, scalarRead(low, plan.body ?? plan.layout, pointer)),
        );
        return;
    }
    const sourceFields = physicalFields(low, planRecordLayout(plan));
    const source =
        plan.body === undefined
            ? pointer
            : b.save(loadField(physicalFields(low, plan.layout)[1]!, pointer));
    plan.fields.forEach((field, n) => {
        const sourceField = sourceFields[n];
        if (!sourceField) return unsupported('Inline record source field is missing');
        const raw =
            sourceField.access === 'inline'
                ? loadField(sourceField, source)
                : scalarRead(low, field.layout, loadField(sourceField, source));
        b.emit(storeStorageField(field, address, raw));
    });
}

/** Materializes inline element storage as the standard boxed value. */
function materializePlanElement(low: WasmLowering, b: Builder, plan: StoragePlan, address: I): I {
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

/**
 * Appends one element to the vector header, doubling the element buffer when it is full. The
 * header is updated in place, so every holder of it sees the new data, length and capacity.
 */
export function appendVectorElement(
    b: Builder,
    header: I,
    plan: StoragePlan | undefined,
    storeElement: (address: I) => void,
): void {
    const stride = plan?.stride ?? 4,
        limit = maxPlanLength(stride);
    const old = b.save(load(header, vectorBox.length));
    b.emit(iff(op('i32.ge_u', old, i32(limit)), trap(1)));
    const capacity = b.save(load(header, vectorBox.capacity));
    const data = b.local();
    b.emit(
        iff(
            op('i32.lt_u', old, capacity),
            [set(data, load(header, vectorBox.data))],
            b.into(() => {
                const next = b.local();
                b.emit(set(next, i32(Math.min(4, limit))));
                b.emit(
                    iff(capacity, [
                        set(next, op('i32.mul', capacity, i32(2))),
                        iff(op('i32.gt_u', capacity, i32(Math.floor(limit / 2))), [
                            set(next, i32(limit)),
                        ]),
                    ]),
                );
                const grown = b.save(call('allocate', elementBytes(get(next), stride)));
                const outgrown = load(header, vectorBox.data);
                b.emit(ins('memory.copy', [grown, outgrown, elementBytes(old, stride)]));
                b.emit(store(header, grown, vectorBox.data));
                b.emit(store(header, get(next), vectorBox.capacity));
                b.emit(set(data, grown));
            }),
        ),
    );
    storeElement(add(get(data), elementBytes(old, stride)));
    b.emit(store(header, add(old, i32(1)), vectorBox.length));
}

/** `[:push:]`: consumes a vector and appends one element, growing by doubling when full. */
function push({ low, b, a, c, result }: NativeCall): I {
    const plan = vectorPlan(low, result);
    appendVectorElement(b, a, plan, (at) => {
        if (plan) storePlanElement(low, b, plan, at, c);
        else b.emit(store(at, c));
    });
    return a;
}

/** `vectorPush`: appends through a replaceable lens, updating the vector header in place. */
function pushLens({ low, b, a, c, argLayouts }: NativeCall): I {
    const vector = b.save(call('lens_get', a));
    const plan = vectorPlan(low, endpoint(low, argLayouts[0]!));
    appendVectorElement(b, vector, plan, (at) => {
        if (plan) storePlanElement(low, b, plan, at, c);
        else b.emit(store(at, c));
    });
    return unit;
}

/** `[:reverse:]`: turns a vector that its caller gives up round, where it is. */
function reverse({ low, b, a, argLayouts, result }: NativeCall): I {
    const dataField = headerField(low, argLayouts[0]!, 0),
        lengthField = headerField(low, argLayouts[0]!, 1);
    const plan = vectorPlan(low, result),
        stride = i32(plan?.stride ?? 4);
    const first = b.local(),
        last = b.local(),
        label = `reverse${b.fn.locals.length}`;
    const data = loadField(dataField, a);
    b.emit(set(first, data));
    b.emit(set(last, add(data, op('i32.mul', loadField(lengthField, a), stride))));
    const body = b.into(() => {
        b.emit(set(last, op('i32.sub', get(last), stride)));
        // An empty vector starts with `last` below `first`, which is zero at the least.
        b.emit(ins('br_if', [op('i32.ge_s', get(first), get(last))], label + 'end'));
        exchange(b, plan, get(first), get(last));
        b.emit(set(first, add(get(first), stride)));
        b.emit(ins('br', [], label));
    });
    blockLoop(b, label + 'end', label, body);
    return a;
}

/** `[:pop:]` and `vectorTakeLast`: takes the last element out of the focused vector. */
function pop({ low, b, a, argLayouts }: NativeCall): I {
    const vectorLayout = endpoint(low, argLayouts[0]!);
    const dataField = headerField(low, vectorLayout, 0),
        lengthField = headerField(low, vectorLayout, 1);
    const vector = b.save(call('lens_get', a));
    const plan = vectorPlan(low, vectorLayout);
    const length = b.save(loadField(lengthField, vector));
    b.emit(storeField(lengthField, vector, op('i32.sub', length, i32(1))));
    const address = b.save(
        add(
            loadField(dataField, vector),
            op('i32.mul', op('i32.sub', length, i32(1)), i32(plan?.stride ?? 4)),
        ),
    );
    return plan ? materializePlanElement(low, b, plan, address) : load(address);
}

/** Moves one element of a vector at `from` to `to`, shifting those between by one. */
export function moveVectorElements(
    low: WasmLowering,
    b: Builder,
    header: I,
    from: I,
    to: I,
    stride: number,
): void {
    const data = b.save(load(header));
    const i = b.save(op('i32.wrap_i64', from)),
        j = b.save(op('i32.wrap_i64', to));
    low.moveScratchBytes = Math.max(low.moveScratchBytes, stride);
    const scratch = global('vector_move_scratch');
    const at = (index: I) => add(data, elementBytes(index, stride));
    b.emit(
        iff(
            op('i32.ne', i, j),
            b.into(() => {
                b.emit(ins('memory.copy', [scratch, at(i), i32(stride)]));
                b.emit(
                    iff(
                        op('i32.lt_u', i, j),
                        b.into(() => {
                            b.emit(
                                ins('memory.copy', [
                                    at(i),
                                    at(add(i, i32(1))),
                                    elementBytes(op('i32.sub', j, i), stride),
                                ]),
                            );
                        }),
                        b.into(() => {
                            b.emit(
                                ins('memory.copy', [
                                    at(add(j, i32(1))),
                                    at(j),
                                    elementBytes(op('i32.sub', i, j), stride),
                                ]),
                            );
                        }),
                    ),
                );
                b.emit(ins('memory.copy', [at(j), scratch, i32(stride)]));
            }),
        ),
    );
}

/** `vectorMove`: moves the element at `from` to `to`, shifting those between by one. */
function moveLens({ low, b, a, args, argLayouts }: NativeCall): I {
    const from = scalarRead(low, argLayouts[1]!, args[1]!),
        to = scalarRead(low, argLayouts[2]!, args[2]!);
    const plan = vectorPlan(low, endpoint(low, argLayouts[0]!)),
        stride = plan?.stride ?? 4;
    const vector = b.save(call('lens_get', a));
    moveVectorElements(low, b, vector, from, to, stride);
    return unit;
}

/** Exchanges the elements at two addresses. */
function exchange(b: Builder, plan: StoragePlan | undefined, one: I, other: I): void {
    if (!plan) {
        const old = b.save(load(one));
        b.emit(store(one, load(other)));
        b.emit(store(other, old));
        return;
    }
    const pairs = plan.fields.map((field) => ({
        field,
        first: b.save(loadStorageField(field, one), field.type),
        second: b.save(loadStorageField(field, other), field.type),
    }));
    for (const { field, first, second } of pairs) {
        b.emit(storeStorageField(field, one, second));
        b.emit(storeStorageField(field, other, first));
    }
}

/** `array(n, element)`: a vector of `n` clones of the element. */
function array({ low, b, a, x, c, argLayouts, result, checked }: NativeCall): I {
    const plan = vectorPlan(low, result),
        stride = plan?.stride ?? 4;
    checked(op('i64.lt_s', x, i64(0n)), 'InvalidArrayLength', () => a);
    checked(
        op(
            'i64.gt_u',
            x,
            i64(BigInt(Math.min(maxCollectionLength, Math.floor(maxCollectionBytes / stride)))),
        ),
        'ResourceLimit',
        () => text(low, b, arrayResourceMessage),
    );
    const n = b.save(op('i32.wrap_i64', x)),
        data = b.save(call('allocate', stride === 1 ? n : op('i32.mul', n, i32(stride))));
    if (plan)
        each(b, n, (k) =>
            storePlanElement(
                low,
                b,
                plan,
                add(data, stride === 1 ? k : op('i32.mul', k, i32(stride))),
                c,
            ),
        );
    else
        each(b, n, (k) =>
            b.emit(store(add(data, op('i32.mul', k, i32(4))), call(clone(low, argLayouts[1]), c))),
        );
    return headerRecord(low, b, result, data, n);
}

function size({ low, box, a, argLayouts }: NativeCall): I {
    const vectorLayout = endpoint(low, argLayouts[0]!);
    const vector = call('lens_get', a);
    return box(op('i64.extend_i32_u', loadField(headerField(low, vectorLayout, 1), vector)));
}

/** Reads the vector that `lens` borrows into a local. Its length is an `i64`. */
function vectorAt(
    low: WasmLowering,
    b: Builder,
    lens: I,
    vectorLayout: string,
): { vector: I; length: I } {
    const vector = b.save(call('lens_get', lens));
    return {
        vector,
        length: op('i64.extend_i32_u', loadField(headerField(low, vectorLayout, 1), vector)),
    };
}

/**
 * Raises IndexOutOfBounds unless `index` is below `length`. The payload is the operand that
 * was given as `arg` and the length.
 */
function checkIndex({ low, b, checked }: NativeCall, index: I, arg: I, length: I): void {
    checked(op('i64.ge_u', index, length), 'IndexOutOfBounds', () => {
        const count = b.scalar(length, 'i64');
        return errorPayloadRecord(low, b, 'IndexOutOfBounds', [arg, count]);
    });
}

/** `[]`: a borrow of the element at `x`. */
function index(n: NativeCall): I {
    const { low, b, a, x, args, argLayouts } = n;
    const vectorLayout = endpoint(low, argLayouts[1]!);
    const { vector, length } = vectorAt(low, b, args[1], vectorLayout);
    checkIndex(n, x, a, length);
    const plan = vectorPlan(low, vectorLayout),
        stride = plan?.stride ?? 4;
    const dataField = headerField(low, vectorLayout, 0);
    const address = add(
        loadField(dataField, vector),
        op('i32.mul', op('i32.wrap_i64', x), i32(stride)),
    );
    if (!plan) return b.lens(0, address);
    // Unreachable under plan selection: every [] over a planned vector is direct. Keep a
    // read-only materialized cell so the emitted wrapper stays valid and value-preserving.
    const clone = materializePlanElement(low, b, plan, address);
    return b.lens(0, b.words([clone]));
}

/** `swapElements(~v, i, j)`: exchanges the two elements. */
function swapElements(n: NativeCall): I {
    const { low, b, args, argLayouts } = n;
    const first = args[1]!,
        second = args[2]!,
        x = scalarRead(low, argLayouts[1]!, first),
        y = scalarRead(low, argLayouts[2]!, second);
    const vectorLayout = endpoint(low, argLayouts[0]!);
    const { vector, length } = vectorAt(low, b, args[0]!, vectorLayout);
    const plan = vectorPlan(low, vectorLayout),
        stride = plan?.stride ?? 4;
    const dataField = headerField(low, vectorLayout, 0);
    checkIndex(n, x, first, length);
    const address = add(
        loadField(dataField, vector),
        op('i32.mul', op('i32.wrap_i64', x), i32(stride)),
    );
    checkIndex(n, y, second, length);
    const other = add(
        loadField(dataField, vector),
        op('i32.mul', op('i32.wrap_i64', y), i32(stride)),
    );
    exchange(b, plan, address, other);
    return unit;
}

/** `slice(~v, from, to)`: a borrow of the elements from `from` up to `to`. */
function slice(n: NativeCall): I {
    const { low, b, args, argLayouts, result, checked } = n;
    const from = args[1]!,
        to = args[2]!,
        x = scalarRead(low, argLayouts[1]!, from),
        y = scalarRead(low, argLayouts[2]!, to);
    const vectorLayout = endpoint(low, argLayouts[0]!);
    const { vector, length } = vectorAt(low, b, args[0]!, vectorLayout);
    checked(op('i32.or', op('i64.gt_u', x, y), op('i64.gt_u', y, length)), 'InvalidSlice', () => {
        const count = b.scalar(length, 'i64');
        return errorPayloadRecord(low, b, 'InvalidSlice', [to, count, from]);
    });
    const plan = vectorPlan(low, vectorLayout),
        stride = plan?.stride ?? 4;
    const dataField = headerField(low, vectorLayout, 0);
    const start = op('i32.mul', op('i32.wrap_i64', x), i32(stride));
    return b.own(
        headerRecord(
            low,
            b,
            result,
            add(loadField(dataField, vector), start),
            op('i32.wrap_i64', op('i64.sub', y, x)),
        ),
    );
}

function dup({ low, result, a }: NativeCall): I {
    return call(clone(low, result), call('lens_get', a));
}

/** `random(bound)`: a number from a xorshift generator, below `bound`. */
function random({ b, a, x, box, checked }: NativeCall): I {
    checked(
        op('i32.or', op('i64.eqz', x), op('i64.ge_u', x, i64(4294967296n))),
        'InvalidRandomBound',
        () => a,
    );
    b.emit(globalSet('rng', op('i32.xor', global('rng'), op('i32.shl', global('rng'), i32(13)))));
    b.emit(globalSet('rng', op('i32.xor', global('rng'), op('i32.shr_u', global('rng'), i32(17)))));
    b.emit(globalSet('rng', op('i32.xor', global('rng'), op('i32.shl', global('rng'), i32(5)))));
    return box(op('i64.extend_i32_u', op('i32.rem_u', global('rng'), op('i32.wrap_i64', x))));
}

/** The `IoError` for a failed console operation, whose message the host has put in a string. */
function ioError(
    { low, b, name, checked }: NativeCall,
    condition: I,
    message: I,
    resource: string,
) {
    checked(condition, 'IoError', () =>
        errorPayloadRecord(low, b, 'IoError', [
            message,
            text(low, b, name),
            text(low, b, resource),
        ]),
    );
}

/**
 * Writes a string on standard output, with a newline if `newline`. The host gives zero, or the
 * message of its failure.
 */
function writeOutput(n: NativeCall, newline: boolean): void {
    const { low, b, a, argLayouts } = n;
    const bytesField = headerField(low, argLayouts[0]!, 0),
        lengthField = headerField(low, argLayouts[0]!, 1);
    const failure = b.save(
        call(
            'write_string',
            loadField(bytesField, a),
            loadField(lengthField, a),
            i32(newline ? 1 : 0),
        ),
    );
    ioError(n, failure, failure, 'stdout');
}

/**
 * Reads a line of standard input into a string, after the prompt that the string holds. The host
 * gives the line, or the message of its failure with the low bit set; pointers are aligned.
 */
function getInput(n: NativeCall): I {
    const { low, b } = n;
    if (!low.module.imports.some((i) => i.name === 'read_line'))
        low.module.imports.push({
            module: 'laminar',
            name: 'read_line',
            params: [],
            results: ['i32'],
        });
    writeOutput(n, false);
    const line = b.save(call('read_line'));
    ioError(n, op('i32.and', line, i32(1)), op('i32.sub', line, i32(1)), 'stdin');
    return line;
}

/** `print` and `write`: a string on standard output, with a newline only for `print`. */
function output(n: NativeCall, newline: boolean): I {
    if (n.kind !== 'string') unsupported(`${n.name} requires String`);
    writeOutput(n, newline);
    return unit;
}

const NUMERIC_KINDS: ReadonlySet<string> = new Set(['i64', 'u64', 'u8', 'u32', 'f64']);
const INTEGER_KINDS: ReadonlySet<string> = new Set(['i64', 'u64', 'u8', 'u32']);
const WORD_KINDS: ReadonlySet<string> = new Set(['u8', 'u32', 'u64']);
const ORDERED_KINDS: ReadonlySet<string> = new Set(['i64', 'u64', 'u8', 'u32', 'f64', 'char']);
const SCALAR_KINDS: ReadonlySet<string> = new Set([
    'i64',
    'u64',
    'u8',
    'u32',
    'f64',
    'char',
    'bool',
]);

/** Two operands of one admitted kind, and a result of that same kind. */
const sameKind =
    (allowed: ReadonlySet<string>) =>
    (kinds: readonly string[], result: string): boolean =>
        kinds.length === 2 &&
        kinds[0] === kinds[1] &&
        allowed.has(kinds[0]!) &&
        result === kinds[0];

/** Two operands of one admitted kind, and a Bool result. */
const sameKindBool =
    (allowed: ReadonlySet<string>) =>
    (kinds: readonly string[], result: string): boolean =>
        kinds.length === 2 && kinds[0] === kinds[1] && allowed.has(kinds[0]!) && result === 'bool';

/** One operand of an admitted kind, and a result of that same kind. */
const unaryKind =
    (allowed: ReadonlySet<string>) =>
    (kinds: readonly string[], result: string): boolean =>
        kinds.length === 1 && allowed.has(kinds[0]!) && result === kinds[0];

/** `+`, `-`, `*`, `/` and `%`. A quotient or remainder traps on a zero divisor. */
function arithmetic(name: '+' | '-' | '*' | '/' | '%'): RawNativeSpec {
    const base = { '+': 'add', '-': 'sub', '*': 'mul', '/': 'div', '%': 'rem' }[name];
    return {
        accepts: sameKind(NUMERIC_KINDS),
        run: ({ b, kinds, types, values, checked }) => {
            const kind = kinds[0]!,
                t = types[0]!,
                x = values[0]!,
                y = values[1]!;
            const signed = kind === 'i64',
                float = t === 'f64';
            if ((name === '/' || name === '%') && !float) {
                checked(op(`${t}.eqz`, y), 'DivisionByZero', () => unit);
                if (signed) {
                    // Wasm traps on MIN/-1; Laminar wraps that one quotient.
                    const out = b.local('i64');
                    b.emit(
                        iff(
                            op('i64.eq', y, i64(-1n)),
                            [set(out, name === '/' ? op('i64.sub', i64(0n), x) : i64(0n))],
                            [set(out, op(`i64.${base}_s`, x, y))],
                        ),
                    );
                    return get(out);
                }
            }
            let value =
                float && name === '%'
                    ? call('remainder', x, y)
                    : op(`${t}.${base}${['/', '%'].includes(name) && !float ? '_u' : ''}`, x, y);
            if (kind === 'u8') value = op('i32.and', value, i32(255));
            return value;
        },
    };
}

/** `~-`: the negation, which wraps a `U8` to its eight bits. */
const negate: RawNativeSpec = {
    accepts: unaryKind(NUMERIC_KINDS),
    run: ({ kinds, types, values }) => {
        const kind = kinds[0]!,
            t = types[0]!,
            x = values[0]!;
        let value =
            t === 'f64' ? op('f64.neg', x) : op(`${t}.sub`, t === 'i64' ? i64(0n) : i32(0), x);
        if (kind === 'u8') value = op('i32.and', value, i32(255));
        return value;
    },
};

/** `<`, `>`, `<=` and `>=`. */
function compare(operation: 'lt' | 'gt' | 'le' | 'ge'): RawNativeSpec {
    return {
        accepts: sameKindBool(ORDERED_KINDS),
        run: ({ kinds, types, values }) => {
            const kind = kinds[0]!,
                t = types[0]!,
                x = values[0]!,
                y = values[1]!;
            return op(`${t}.${operation}${t === 'f64' ? '' : kind === 'i64' ? '_s' : '_u'}`, x, y);
        },
    };
}

/** `==` and `!=` for a concrete scalar: the same comparison as the equality helper uses. */
function equalityRaw(name: '==' | '!='): RawNativeSpec {
    return {
        accepts: sameKindBool(SCALAR_KINDS),
        run: ({ types, values }) => {
            const eq = op(`${types[0]!}.eq`, values[0]!, values[1]!);
            return name === '!=' ? op('i32.eqz', eq) : eq;
        },
    };
}

/** `not`: boolean negation. */
const not: RawNativeSpec = {
    accepts: (kinds, result) => kinds.length === 1 && kinds[0] === 'bool' && result === 'bool',
    run: ({ values }) => op('i32.eqz', values[0]!),
};

/** `toFloat`: the nearest Float to an Int. */
const toFloat: RawNativeSpec = {
    accepts: (kinds, result) => kinds.length === 1 && kinds[0] === 'i64' && result === 'f64',
    run: ({ values }) => op('f64.convert_i64_s', values[0]!),
};

/** `charCode`: the Unicode scalar value of a Char, as an Int. */
const charCode: RawNativeSpec = {
    accepts: (kinds, result) => kinds.length === 1 && kinds[0] === 'char' && result === 'i64',
    run: ({ values }) => op('i64.extend_i32_u', values[0]!),
};

/** `charFromCode`: a `Char` from a code point, which is at most 0x10FFFF and not a surrogate. */
const charFromCode: RawNativeSpec = {
    accepts: (kinds, result) => kinds.length === 1 && kinds[0] === 'i64' && result === 'char',
    run: ({ values, checked, pointer }) => {
        const x = values[0]!;
        checked(
            op(
                'i32.or',
                op('i64.gt_u', x, i64(0x10ffffn)),
                op('i32.and', op('i64.ge_u', x, i64(0xd800n)), op('i64.le_u', x, i64(0xdfffn))),
            ),
            'InvalidCharCode',
            () => pointer(0),
        );
        return op('i32.wrap_i64', x);
    },
};

/** `round`, `floor`, `ceil` and `trunc`: a `Float` to an `Int`, which traps out of range. */
function rounding(name: 'round' | 'floor' | 'ceil' | 'trunc'): RawNativeSpec {
    return {
        accepts: (kinds, result) => kinds.length === 1 && kinds[0] === 'f64' && result === 'i64',
        run: ({ b, values, checked, pointer }) => {
            const x = values[0]!;
            const rounded = b.save(
                name === 'round'
                    ? op(
                          'f64.add',
                          op('f64.floor', x),
                          op(
                              'f64.convert_i64_s',
                              op(
                                  'i64.extend_i32_u',
                                  op('f64.ge', op('f64.sub', x, op('f64.floor', x)), f64(0.5)),
                              ),
                          ),
                      )
                    : op(`f64.${name}`, x),
                'f64',
            );
            checked(
                op(
                    'i32.or',
                    op('f64.ne', rounded, rounded),
                    op(
                        'i32.or',
                        op('f64.lt', rounded, f64(-(2 ** 63))),
                        op('f64.ge', rounded, f64(2 ** 63)),
                    ),
                ),
                'IntConversion',
                () => pointer(0),
            );
            return op('i64.trunc_f64_s', rounded);
        },
    };
}

const floatToFloat = (kinds: readonly string[], result: string): boolean =>
    kinds.length === 1 && kinds[0] === 'f64' && result === 'f64';

/** `sqrt`, which is an instruction. */
const sqrt: RawNativeSpec = {
    accepts: floatToFloat,
    run: ({ values }) => op('f64.sqrt', values[0]!),
};

/**
 * `floatToBits`: the reinterpreted bits, with every NaN replaced by the canonical quiet NaN. The
 * operand is saved once, since it is read twice.
 */
const floatToBits: RawNativeSpec = {
    accepts: (kinds, result) => kinds.length === 1 && kinds[0] === 'f64' && result === 'u64',
    run: ({ b, values }) => {
        const x = b.save(values[0]!, 'f64');
        return op(
            'select',
            i64(0x7ff8000000000000n),
            op('i64.reinterpret_f64', x),
            op('f64.ne', x, x),
        );
    },
};

/** `floatFromBits`: the Float with the given bits, which is a reinterpretation. */
const floatFromBits: RawNativeSpec = {
    accepts: (kinds, result) => kinds.length === 1 && kinds[0] === 'u64' && result === 'f64',
    run: ({ values }) => op('f64.reinterpret_i64', values[0]!),
};

/**
 * `u64MulHigh`: the high 64 bits of the 128-bit product, from four 32 by 32 bit products. Each
 * product of two 32-bit halves fits in 64 bits, so `i64.mul` is exact on them. The middle sum
 * holds three values below 2^32 and cannot overflow.
 */
const u64MulHigh: RawNativeSpec = {
    accepts: (kinds, result) =>
        kinds.length === 2 && kinds[0] === 'u64' && kinds[1] === 'u64' && result === 'u64',
    run: ({ b, values }) => {
        const mask = i64(0xffffffffn),
            shift = i64(32n);
        const x = b.save(values[0]!, 'i64'),
            y = b.save(values[1]!, 'i64');
        const xl = b.save(op('i64.and', x, mask), 'i64'),
            xh = b.save(op('i64.shr_u', x, shift), 'i64'),
            yl = b.save(op('i64.and', y, mask), 'i64'),
            yh = b.save(op('i64.shr_u', y, shift), 'i64');
        const low = b.save(op('i64.mul', xl, yl), 'i64'),
            cross1 = b.save(op('i64.mul', xl, yh), 'i64'),
            cross2 = b.save(op('i64.mul', xh, yl), 'i64');
        const high = op('i64.mul', xh, yh);
        const middle = b.save(
            op(
                'i64.add',
                op('i64.add', op('i64.shr_u', low, shift), op('i64.and', cross1, mask)),
                op('i64.and', cross2, mask),
            ),
            'i64',
        );
        return op(
            'i64.add',
            op('i64.add', high, op('i64.shr_u', cross1, shift)),
            op('i64.add', op('i64.shr_u', cross2, shift), op('i64.shr_u', middle, shift)),
        );
    },
};

/** `sin` and `cos`: no instruction computes them, so a module that calls one imports it. */
function hostMath(name: 'sin' | 'cos'): RawNativeSpec {
    return {
        accepts: floatToFloat,
        run: ({ low, values }) => {
            if (!low.module.imports.some((i) => i.module === 'laminar' && i.name === name))
                low.module.imports.push({
                    module: 'laminar',
                    name,
                    params: ['f64'],
                    results: ['f64'],
                });
            return call(name, values[0]!);
        },
    };
}

/** `toU8`, `toU32`, `toU64` and `toInt`: the low bits of the result's width. */
function resize(targetKind: string): RawNativeSpec {
    return {
        accepts: (kinds, result) =>
            kinds.length === 1 && INTEGER_KINDS.has(kinds[0]!) && result === targetKind,
        run: ({ types, values, resultKind, resultType }) => {
            const t = types[0]!,
                x = values[0]!;
            let value =
                t === resultType
                    ? x
                    : resultType === 'i64'
                      ? op('i64.extend_i32_u', x)
                      : op('i32.wrap_i64', x);
            if (resultKind === 'u8') value = op('i32.and', value, i32(255));
            return value;
        },
    };
}

/** `bitNot`: bitwise complement within the word's width. */
const bitNot: RawNativeSpec = {
    accepts: unaryKind(WORD_KINDS),
    run: ({ kinds, types, values }) => {
        const kind = kinds[0]!,
            t = types[0]!,
            x = values[0]!;
        return op(`${t}.xor`, x, t === 'i64' ? i64(-1n) : i32(kind === 'u8' ? 255 : -1));
    },
};

/** `bitAnd`, `bitOr` and `bitXor`. */
function bitLogic(operation: 'and' | 'or' | 'xor'): RawNativeSpec {
    return {
        accepts: sameKind(WORD_KINDS),
        run: ({ kinds, types, values }) => {
            let value = op(`${types[0]!}.${operation}`, values[0]!, values[1]!);
            if (kinds[0] === 'u8') value = op('i32.and', value, i32(255));
            return value;
        },
    };
}

/**
 * `bitShiftLeft` and `bitShiftRight`. A negative count raises NegativeShift, and a count of the
 * width or more gives zero.
 */
function bitShift(operation: 'shl' | 'shr_u'): RawNativeSpec {
    return {
        accepts: (kinds, result) =>
            kinds.length === 2 &&
            WORD_KINDS.has(kinds[0]!) &&
            kinds[1] === 'i64' &&
            result === kinds[0],
        run: ({ kinds, types, values, checked, pointer }) => {
            const kind = kinds[0]!,
                t = types[0]!,
                x = values[0]!,
                y = values[1]!;
            const width = kind === 'u8' ? 8 : t === 'i32' ? 32 : 64;
            checked(op('i64.lt_s', y, i64(0n)), 'NegativeShift', () => pointer(1));
            const rhs = t === 'i32' ? op('i32.wrap_i64', y) : y;
            let value = op(`${t}.${operation}`, x, rhs);
            value = op(
                'select',
                t === 'i32' ? i32(0) : i64(0n),
                value,
                op('i64.ge_u', y, i64(BigInt(width))),
            );
            if (kind === 'u8') value = op('i32.and', value, i32(255));
            return value;
        },
    };
}

/** `bitRotateLeft` and `bitRotateRight`. A `U8` rotates within its eight bits. */
function bitRotate(operation: 'rotl' | 'rotr'): RawNativeSpec {
    return {
        accepts: (kinds, result) =>
            kinds.length === 2 &&
            WORD_KINDS.has(kinds[0]!) &&
            kinds[1] === 'i64' &&
            result === kinds[0],
        run: ({ kinds, types, values }) => {
            const kind = kinds[0]!,
                t = types[0]!,
                x = values[0]!,
                y = values[1]!;
            const rhs = t === 'i32' ? op('i32.wrap_i64', y) : y;
            let value = op(`${t}.${operation}`, x, rhs);
            if (kind === 'u8') {
                const count = op('i32.and', rhs, i32(7)),
                    back = op('i32.sub', i32(8), count);
                value =
                    operation === 'rotl'
                        ? op('i32.or', op('i32.shl', x, count), op('i32.shr_u', x, back))
                        : op('i32.or', op('i32.shr_u', x, count), op('i32.shl', x, back));
                value = op('i32.and', value, i32(255));
            }
            return value;
        },
    };
}

/** `heapsize`: the checked subset has no source heap, so it is always zero. */
const heapsizeRaw: RawNativeSpec = {
    accepts: (kinds, result) => kinds.length === 0 && result === 'i64',
    run: () => i64(0n),
};

/** `intMin` and `intMax`: the bounds of a 64-bit Int. */
const intBound = (value: bigint): RawNativeSpec => ({
    accepts: (kinds, result) => kinds.length === 0 && result === 'i64',
    run: () => i64(value),
});

/** `==`, `!=` and `assertEqual` compare with the layout of the first argument. */
function equalValues({ low, argLayouts, a, c }: NativeCall): I {
    return call(equality(low, argLayouts[0]), a, c);
}

function assertEqual(n: NativeCall): I {
    const { low, b, a, c, argLayouts, display, checked } = n;
    const shape = display ?? unsupported('assertEqual without the shape of its operands');
    const eq = equalValues(n);
    checked(op('i32.eqz', eq), 'AssertionFailed', () => {
        appendLiteral(low, b, assertEqualText.actual);
        b.emit(drop(call(renderer(low, shape, argLayouts[0]!), a)));
        appendLiteral(low, b, assertEqualText.expected);
        b.emit(drop(call(renderer(low, shape, argLayouts[1]!), c)));
        return b.save(finishText(low));
    });
    return unit;
}

function assert({ low, b, x, checked }: NativeCall): I {
    checked(op('i32.eqz', x), 'AssertionFailed', () => text(low, b, 'The condition is false'));
    return unit;
}

function panic({ low, b, a }: NativeCall): I {
    raise(low, b, 'Panic', a);
    b.emit(ret(unit));
    return unit;
}

/**
 * Every native the Wasm backend implements, by runtime import name. `random` has no import, so
 * `requireImport` refuses it before this table is read; it is listed all the same. Scalar rows
 * declare a raw path shared by their boxed wrapper; the rest declare a boxed implementation.
 */
export const natives: ReadonlyMap<string, NativeEntry> = new Map<string, NativeEntry>([
    ...Object.entries({ ...tableNatives, ...stringBuilderNatives }).map(
        ([name, native]): [string, NativeEntry] => [name, boxed(native)],
    ),
    ['charList', boxed(charList)],
    ['stringByteCount', boxed(stringByteCount)],
    ['stringCharCount', boxed(stringCharCount)],
    ['stringSplit', boxed(stringSplit)],
    ['stringJoin', boxed(stringJoin)],
    ['stringStripPrefix', boxed(stringStripPrefix)],
    ['stringToUtf8', boxed(stringToUtf8)],
    ['stringFromUtf8', boxed(stringFromUtf8)],
    ['stringCompare', boxed(stringCompare)],
    ['[::]', boxed(({ low, b, result }) => headerRecord(low, b, result, i32(0), i32(0)))],
    ['[:push:]', boxed(push)],
    ['[:reverse:]', boxed(reverse)],
    ['[:pop:]', boxed(pop)],
    ['vectorPush', boxed(pushLens)],
    ['vectorTakeLast', boxed(pop)],
    ['vectorMove', boxed(moveLens)],
    ['array', boxed(array)],
    ['size', boxed(size)],
    ['[]', boxed(index)],
    ['swapElements', boxed(swapElements)],
    ['slice', boxed(slice)],
    ['dup', boxed(dup)],
    [
        'fst',
        boxed(({ low, b, a, argLayouts }) => {
            const target = endpoint(low, argLayouts[0]!);
            const field = physicalFields(low, target)[0];
            return b.project(a, 0, field ? projectionContext(field) : 0);
        }),
    ],
    ['random', boxed(random)],
    ['heapsize', raw(heapsizeRaw)],
    ['getInput', boxed(getInput)],
    ['print', boxed((n) => output(n, true))],
    ['write', boxed((n) => output(n, false))],
    ['+', raw(arithmetic('+'))],
    ['-', raw(arithmetic('-'))],
    ['*', raw(arithmetic('*'))],
    ['/', raw(arithmetic('/'))],
    ['%', raw(arithmetic('%'))],
    ['~-', raw(negate)],
    ['<', raw(compare('lt'))],
    ['>', raw(compare('gt'))],
    ['<=', raw(compare('le'))],
    ['>=', raw(compare('ge'))],
    [
        '==',
        {
            raw: equalityRaw('=='),
            boxed: (n) => n.box(equalValues(n)),
        },
    ],
    [
        '!=',
        {
            raw: equalityRaw('!='),
            boxed: (n) => n.box(op('i32.eqz', equalValues(n))),
        },
    ],
    ['assertEqual', boxed(assertEqual)],
    ['assert', boxed(assert)],
    ['panic', boxed(panic)],
    ['not', raw(not)],
    ['intMin', raw(intBound(-(1n << 63n)))],
    ['intMax', raw(intBound((1n << 63n) - 1n))],
    ['toFloat', raw(toFloat)],
    ['floatToBits', raw(floatToBits)],
    ['floatFromBits', raw(floatFromBits)],
    ['u64MulHigh', raw(u64MulHigh)],
    ['charCode', raw(charCode)],
    ['charFromCode', raw(charFromCode)],
    ['round', raw(rounding('round'))],
    ['floor', raw(rounding('floor'))],
    ['ceil', raw(rounding('ceil'))],
    ['trunc', raw(rounding('trunc'))],
    ['sqrt', raw(sqrt)],
    ['sin', raw(hostMath('sin'))],
    ['cos', raw(hostMath('cos'))],
    ['toU8', raw(resize('u8'))],
    ['toU32', raw(resize('u32'))],
    ['toU64', raw(resize('u64'))],
    ['toInt', raw(resize('i64'))],
    ['bitAnd', raw(bitLogic('and'))],
    ['bitOr', raw(bitLogic('or'))],
    ['bitXor', raw(bitLogic('xor'))],
    ['bitNot', raw(bitNot)],
    ['bitShiftLeft', raw(bitShift('shl'))],
    ['bitShiftRight', raw(bitShift('shr_u'))],
    ['bitRotateLeft', raw(bitRotate('rotl'))],
    ['bitRotateRight', raw(bitRotate('rotr'))],
]);
