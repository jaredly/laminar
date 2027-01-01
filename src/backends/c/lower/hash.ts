import type { Expr } from '@/src/backend/imperative/code.ts';
import { constructorArity, layoutTypeName } from '@/src/concrete-ir/layout-definitions.ts';
import { reportingName } from '@/src/reporting.ts';
import {
    structuralHashMix1,
    structuralHashMix2,
    structuralHashOffset,
    structuralHashPrime,
    structuralHashTags as tags,
} from '@/src/structural-hash.ts';
import type { Statement } from '../syntax.ts';
import { cText } from './code.ts';
import { unsupported } from './layouts.ts';
import type { CLowering } from './module.ts';

const constant = (value: bigint) => `UINT64_C(0x${value.toString(16)})`;
const encoder = new TextEncoder();
const scalars = {
    i64: [tags.int, 8],
    bool: [tags.bool, 1],
    char: [tags.char, 4],
    u8: [tags.U8, 1],
    u32: [tags.U32, 4],
    u64: [tags.U64, 8],
} as const;

/** Hash one key in its concrete layout. Aggregate helpers thread the unfinished FNV state. */
export function hashKey(low: CLowering, value: Expr, id: string): Expr {
    const { cc } = low.code;
    const hash = low.registry.nativeHelper(
        'table_hash',
        id,
        () => 'uint64_t',
        () => `${low.names.type(id)} value`,
        (body) =>
            body.push(
                cc`uint64_t hash = ${feed(low, id)}(${constant(structuralHashOffset)}, value);`,
                cc`hash = (hash ^ (hash >> 30)) * ${constant(structuralHashMix1)};`,
                cc`hash = (hash ^ (hash >> 27)) * ${constant(structuralHashMix2)};`,
                'return hash ^ (hash >> 31);',
            ),
    );
    return cc`${hash}(${value})`;
}

function feed(low: CLowering, id: string): string {
    const { layout, program, variant } = low.layouts;
    const { tagValue, type } = low.names;
    const { cc, field, payload } = low.code;
    const l = layout(id);
    const putByte = (value: Expr) =>
        cc`hash = (hash ^ (uint8_t)(${value})) * ${constant(structuralHashPrime)};`;
    const putInt = (value: Expr, width: number): Statement => ({
        head: cText`for (unsigned byte = 0; byte < ${width}; byte++)`,
        body: [putByte(cc`(uint64_t)(${value}) >> (8 * byte)`)],
    });
    const putValue = (value: Expr, type: string) => cc`hash = ${feed(low, type)}(hash, ${value});`;
    const fieldType = (id: string, n: number): string => {
        const f = layout(id).fields[n];
        return f?.kind === 'value' ? f.layout : unsupported('Malformed hashable aggregate');
    };
    return low.registry.nativeHelper(
        'table_hash_feed',
        id,
        () => 'uint64_t',
        () => `uint64_t hash, ${type(id)} value`,
        (body) => {
            if (l.kind in scalars) {
                const [tag, width] = scalars[l.kind as keyof typeof scalars];
                body.push(putByte(tag.toString()), putInt('value', width));
            } else if (l.kind === 'string') {
                body.push(
                    putByte(String(tags.string)),
                    'size_t length = value ? value->length : 0;',
                    putInt('length', 8),
                    {
                        head: 'for (size_t i = 0; i < length; i++)',
                        body: [putByte('value->bytes[i]')],
                    },
                );
            } else if (l.kind === 'unit' || l.kind === 'record') {
                if (l.kind === 'unit') body.push('(void)value;');
                body.push(putByte(String(tags.tuple)), putInt(String(l.fields.length), 8));
                l.fields.forEach((_, i) =>
                    body.push(putValue(field('value', i), fieldType(id, i))),
                );
            } else if (l.kind === 'union') {
                if (layoutTypeName(l) === 'List') {
                    const cons = low.layouts.tagOf(id, 'cons');
                    const cell = variant(id, cons).layout;
                    const part = payload('value', id, cons);
                    body.push(
                        putByte(String(tags.list)),
                        'uint64_t length = 0;',
                        {
                            head: cc`for (${type(id)} cursor = value; cursor.tag == ${tagValue(id, cons)}; cursor = ${field(payload('cursor', id, cons), 1)})`,
                            body: ['length++;'],
                        },
                        putInt('length', 8),
                        {
                            head: cc`while (value.tag == ${tagValue(id, cons)})`,
                            body: [
                                putValue(field(part, 0), fieldType(cell, 0)),
                                cc`value = ${field(part, 1)};`,
                            ],
                        },
                    );
                } else {
                    body.push(putByte(String(tags.variant)));
                    l.fields.forEach(({ name }, n) => {
                        const data = payload('value', id, n);
                        const dataType = variant(id, n).layout;
                        const arity = constructorArity(
                            program.semantic.generic.imports,
                            layoutTypeName(l),
                            name,
                        );
                        if (arity === undefined)
                            return unsupported(`Unknown hashable constructor ${name}`);
                        const bytes = encoder.encode(reportingName(name));
                        body.push({
                            head: cc`if (value.tag == ${tagValue(id, n)})`,
                            body: [
                                putInt(String(bytes.length), 8),
                                ...Array.from(bytes, (byte) => putByte(String(byte))),
                                putInt(String(arity), 8),
                                ...(arity === 1
                                    ? [putValue(data, dataType)]
                                    : Array.from({ length: arity }, (_, i) =>
                                          putValue(field(data, i), fieldType(dataType, i)),
                                      )),
                                'return hash;',
                            ],
                        });
                    });
                    body.push('abort();');
                    return;
                }
            } else {
                return unsupported('Hashing a value that does not satisfy Hashable');
            }
            body.push('return hash;');
        },
    );
}
