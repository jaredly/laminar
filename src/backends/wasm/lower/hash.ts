import { constructorArity, layoutTypeName } from '@/src/concrete-ir/layout-definitions.ts';
import { reportingName } from '@/src/reporting.ts';
import {
    structuralHashMix1,
    structuralHashMix2,
    structuralHashOffset,
    structuralHashPrime,
    structuralHashTags as tags,
} from '@/src/structural-hash.ts';
import { call, func, get, i32, i64, iff, ins, set, type Instruction as I } from '../syntax.ts';
import { add, load, op, ret } from '../runtime.ts';
import { loadField, type FieldAccess } from '../layout.ts';
import { Builder, each, eachCons } from './builder.ts';
import {
    layout,
    physicalField,
    physicalFields,
    scalarRead,
    scalarType,
    tag,
    unsupported,
    variantLayout,
    type WasmLowering,
} from './module.ts';

const constant = (value: bigint) => i64(BigInt.asIntN(64, value));
const widen = (value: I) => op('i64.extend_i32_u', value);
const encoder = new TextEncoder();
const scalar = {
    i64: [tags.int, 8],
    bool: [tags.bool, 1],
    char: [tags.char, 4],
    u8: [tags.U8, 1],
    u32: [tags.U32, 4],
    u64: [tags.U64, 8],
} as const;
const hasherNames = new WeakMap<WasmLowering, Map<string, string>>();

export function keyHash(low: WasmLowering, b: Builder, id: string, value: I): I {
    const hash = b.local('i64');
    b.emit(set(hash, call(feeder(low, id), constant(structuralHashOffset), value)));
    const mix = (bits: number) =>
        op('i64.xor', get(hash), op('i64.shr_u', get(hash), i64(BigInt(bits))));
    b.emit(set(hash, op('i64.mul', mix(30), constant(structuralHashMix1))));
    b.emit(set(hash, op('i64.mul', mix(27), constant(structuralHashMix2))));
    return mix(31);
}

/** Feed one boxed value into the unfinished FNV state. Recursive fields call the same helper. */
function feeder(low: WasmLowering, id: string): string {
    let names = hasherNames.get(low);
    if (!names) hasherNames.set(low, (names = new Map()));
    const prior = names.get(id);
    if (prior) return prior;
    const name = 'hash_feed_' + names.size;
    names.set(id, name);
    const fn = func(name, 2, ['i64']);
    fn.params[0]!.type = 'i64';
    low.module.functions.push(fn);
    const b = new Builder(fn);
    const hash = 'p0',
        value = get('p1'),
        current = layout(low, id);
    const byte = (item: I) =>
        b.emit(
            set(hash, op('i64.mul', op('i64.xor', get(hash), item), constant(structuralHashPrime))),
        );
    const integer = (item: I, width: number) =>
        each(b, i32(width), (index) =>
            byte(
                op(
                    'i64.and',
                    op('i64.shr_u', item, widen(op('i32.mul', index, i32(8)))),
                    i64(255n),
                ),
            ),
        );
    const number = (item: number) => integer(i64(BigInt(item)), 8);
    const feed = (type: string, item: I) =>
        b.emit(set(hash, call(feeder(low, type), get(hash), item)));
    const feedScalar = (kind: keyof typeof scalar, raw: I, wide: boolean) => {
        const [tag, width] = scalar[kind];
        byte(i64(BigInt(tag)));
        integer(wide ? raw : widen(raw), width);
    };
    const feedField = (field: FieldAccess, base: I) => {
        const raw = loadField(field, base);
        if (field.access === 'inline')
            feedScalar(field.kind as keyof typeof scalar, raw, field.type === 'i64');
        else feed(field.layout, raw);
    };

    if (current.kind in scalar) {
        feedScalar(
            current.kind as keyof typeof scalar,
            scalarRead(low, id, value),
            scalarType(low, id) === 'i64',
        );
    } else if (current.kind === 'string') {
        byte(i64(BigInt(tags.string)));
        integer(widen(load(value, 4)), 8);
        each(b, load(value, 4), (index) =>
            byte(widen(ins('i32.load8_u', [add(load(value), index)]))),
        );
    } else if (current.kind === 'unit' || current.kind === 'record') {
        byte(i64(BigInt(tags.tuple)));
        number(current.fields.length);
        if (current.kind === 'record')
            physicalFields(low, id).forEach((field) => feedField(field, value));
    } else if (current.kind === 'union' && layoutTypeName(current) === 'List') {
        byte(i64(BigInt(tags.list)));
        const cons = tag(low, 'cons');
        const pair = variantLayout(low, id, 'cons');
        const head = physicalField(low, pair, 0);
        const tail = physicalField(low, pair, 1);
        const length = b.local();
        eachCons(b, cons, value, head, tail, () => b.emit(set(length, add(get(length), i32(1)))));
        integer(widen(get(length)), 8);
        eachCons(b, cons, value, head, tail, (pair) => feedField(head, pair));
    } else if (current.kind === 'union') {
        byte(i64(BigInt(tags.variant)));
        for (const field of current.fields) {
            const arm = b.into(() => {
                const bytes = encoder.encode(reportingName(field.name));
                number(bytes.length);
                bytes.forEach((part) => byte(i64(BigInt(part))));
                const count = constructorArity(
                    low.program.semantic.program.imports,
                    layoutTypeName(current),
                    field.name,
                );
                if (count === undefined)
                    return unsupported('Hashing an unknown constructor ' + field.name);
                number(count);
                const payload = load(value, 4),
                    payloadType = variantLayout(low, id, field.name);
                if (count === 1) feed(payloadType, payload);
                else if (count > 1)
                    physicalFields(low, payloadType).forEach((field) => feedField(field, payload));
                b.emit(ret(get(hash)));
            });
            b.emit(iff(op('i32.eq', load(value), i32(tag(low, field.name))), arm));
        }
        b.trap(5);
    } else return unsupported('Hashing a value that does not satisfy Hashable');
    b.emit(get(hash));
    return name;
}
