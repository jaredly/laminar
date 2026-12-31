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
import { goText } from './code.ts';
import { unsupported } from './layouts.ts';
import type { GoLowering } from './module.ts';

const scalars = {
    i64: [tags.int, 8],
    bool: [tags.bool, 1],
    char: [tags.char, 4],
    u8: [tags.U8, 1],
    u32: [tags.U32, 4],
    u64: [tags.U64, 8],
} as const;

/** Hash a concrete key using the canonical byte encoding. */
export function hashKey(low: GoLowering, value: string, id: string): string {
    const name = low.registry.vectorHelper('table_hash', id, (name) => ({
        signature: goText`func ${name}(value ${low.names.type(id)}) uint64`,
        body: [
            goText`hash := ${feed(low, id)}(0x${structuralHashOffset.toString(16)}, value)`,
            goText`hash = (hash ^ (hash >> 30)) * 0x${structuralHashMix1.toString(16)}`,
            goText`hash = (hash ^ (hash >> 27)) * 0x${structuralHashMix2.toString(16)}`,
            'return hash ^ (hash >> 31)',
        ],
    }));
    return `${name}(${value})`;
}

function feed(low: GoLowering, id: string): string {
    const { layout, program, variant, tagOf } = low.layouts;
    const { type, tagValue } = low.names;
    const { dot, payload } = low.code;
    const l = layout(id);
    const putByte = (value: string) =>
        `hash = (hash ^ uint64(byte(${value}))) * 0x${structuralHashPrime.toString(16)}`;
    const putInt = (value: string, width: number): Statement => ({
        head: `for bits := uint(0); bits < ${width * 8}; bits += 8`,
        body: [putByte(`uint64(${value}) >> bits`)],
    });
    const putValue = (value: string, type: string) => `hash = ${feed(low, type)}(hash, ${value})`;
    const fieldType = (id: string, n: number): string => {
        const f = layout(id).fields[n];
        return f?.kind === 'value' ? f.layout : unsupported('Malformed hashable aggregate');
    };
    return low.registry.vectorHelper('table_hash_feed', id, (name) => {
        const body: Statement[] = [];
        if (l.kind === 'bool') {
            body.push(
                putByte(String(tags.bool)),
                {
                    head: 'if value',
                    body: [putByte('1')],
                },
                { head: 'else', body: [putByte('0')] },
            );
        } else if (l.kind in scalars) {
            const [tag, width] = scalars[l.kind as keyof typeof scalars];
            body.push(putByte(String(tag)), putInt('value', width));
        } else if (l.kind === 'string') {
            body.push(putByte(String(tags.string)), putInt('len(value)', 8), {
                head: 'for i := 0; i < len(value); i++',
                body: [putByte('value[i]')],
            });
        } else if (l.kind === 'unit' || l.kind === 'record') {
            body.push(putByte(String(tags.tuple)), putInt(String(l.fields.length), 8));
            l.fields.forEach((f, i) =>
                body.push(putValue(String(dot('value', f.name)), fieldType(id, i))),
            );
        } else if (l.kind === 'union') {
            if (layoutTypeName(l) === 'List') {
                const cons = tagOf(id, 'cons');
                const cell = variant(id, cons).layout;
                const part = payload('value', id, cons);
                const cursor = payload('cursor', id, cons);
                body.push(
                    putByte(String(tags.list)),
                    'var length uint64',
                    {
                        head: `for cursor := value; cursor.tag == ${tagValue(id, cons)}; cursor = ${dot(cursor, layout(cell).fields[1]!.name)}`,
                        body: ['length++'],
                    },
                    putInt('length', 8),
                    {
                        head: `for value.tag == ${tagValue(id, cons)}`,
                        body: [
                            putValue(
                                String(dot(part, layout(cell).fields[0]!.name)),
                                fieldType(cell, 0),
                            ),
                            `value = ${dot(part, layout(cell).fields[1]!.name)}`,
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
                    const text = reportingName(name);
                    const arm: Statement = {
                        head: `if value.tag == ${tagValue(id, n)}`,
                        body: [
                            putInt(String(new TextEncoder().encode(text).length), 8),
                            ...Array.from(new TextEncoder().encode(text), (b) =>
                                putByte(String(b)),
                            ),
                            putInt(String(arity), 8),
                            ...(arity === 1
                                ? [putValue(String(data), dataType)]
                                : Array.from({ length: arity }, (_, i) =>
                                      putValue(
                                          String(dot(data, layout(dataType).fields[i]!.name)),
                                          fieldType(dataType, i),
                                      ),
                                  )),
                            'return hash',
                        ],
                    };
                    body.push(arm);
                });
            }
        } else return unsupported('Hashing a value that does not satisfy Hashable');
        body.push('return hash');
        return { signature: goText`func ${name}(hash uint64, value ${type(id)}) uint64`, body };
    });
}
