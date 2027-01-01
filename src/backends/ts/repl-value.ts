import { OPENED, type SemanticType } from '@/src/frontend/elaborated.ts';
import { UnsupportedReplValue } from '@/src/runtime-values.ts';
import { scalarTypes } from '@/src/scalars.ts';
import { nominalCase, type IRScheme } from '@/src/typed-ir/typed-ir.ts';
import {
    Char,
    HashMap,
    HashSet,
    StringBuilder,
    Vector,
    reportedMarker,
    type Tagged,
} from './runtime.ts';

type ReplValue =
    | null
    | boolean
    | string
    | number
    | bigint
    | ReplValue[]
    | { kind: 'variant'; name: string; items: ReplValue[] }
    | { kind: 'function' };

const plainObject = (value: unknown): value is Record<string, unknown> => {
    if (!value || typeof value !== 'object') return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
};

const tagged = (value: unknown): value is Tagged =>
    plainObject(value) && typeof value.tag === 'string' && Array.isArray(value.items);

const unsupported = (reason: string): never => {
    throw new UnsupportedReplValue(`Cannot display this TypeScript result: ${reason}`);
};

/** Decode the raw compiled result (not resultProtocol JSON) for formatReplValue.
 * Pass the checked program's imports to resolve user-defined nominal constructor payloads.
 */
export function tsValueToReplValue(
    value: unknown,
    type: SemanticType,
    imports: readonly IRScheme[] = [],
): ReplValue {
    const active = new Set<object>();
    const decode = (value: unknown, type: SemanticType | undefined): ReplValue => {
        if (!value || typeof value !== 'object') return decodeValue(value, type);
        if (active.has(value)) return unsupported('cyclic value');
        active.add(value);
        try {
            return decodeValue(value, type);
        } finally {
            active.delete(value);
        }
    };
    const positional = (
        items: readonly unknown[],
        types: readonly SemanticType[],
        name: string,
    ) => {
        if (items.length !== types.length)
            return unsupported(`expected ${name} with ${types.length} items`);
        return Array.from(items, (item, i) => decode(item, types[i]));
    };
    const variant = (value: Tagged, types: readonly SemanticType[]): ReplValue => ({
        kind: 'variant',
        name: value.tag, // The shared formatter turns canonical identities into public names.
        items: positional(value.items, types, value.tag),
    });
    const list = (value: unknown, itemType: SemanticType | undefined): ReplValue[] => {
        const items: ReplValue[] = [];
        const seen = new Set<Tagged>();
        // A list's length is independent of its nesting depth; walk the spine iteratively.
        while (tagged(value) && value.tag === 'cons' && value.items.length === 2) {
            if (seen.has(value)) return unsupported('cyclic list');
            seen.add(value);
            items.push(decode(value.items[0], itemType));
            value = value.items[1];
        }
        if (tagged(value) && value.tag === 'nil' && value.items.length === 0) return items;
        return unsupported('expected a List ending in nil');
    };
    const decodeValue = (value: unknown, type: SemanticType | undefined): ReplValue => {
        const marker = reportedMarker(value);
        if (marker !== undefined) return marker;
        switch (type?.tag) {
            case 'fn':
                return typeof value === 'function'
                    ? { kind: 'function' }
                    : unsupported('expected a function');
            case 'tuple':
                if (type.items.length === 0 && value === null) return null;
                if (type.items.length > 0 && Array.isArray(value))
                    return positional(value, type.items, 'a tuple');
                return unsupported('expected a tuple or unit');
            case 'record': {
                if (type.rest) return unsupported('cannot determine all fields of an open record');
                // Generic TS preserves named fields; a positional record uses the same sorted field order.
                const fields = type.fields;
                if (Array.isArray(value))
                    return positional(
                        value,
                        fields.map((field) => field.type),
                        'a record',
                    );
                if (
                    plainObject(value) &&
                    Object.keys(value).length === fields.length &&
                    fields.every((field) => Object.hasOwn(value, field.name))
                )
                    return fields.map((field) => decode(value[field.name], field.type));
                return unsupported('record fields do not match the checked type');
            }
            case 'union': {
                if (tagged(value) && type.row.tag === 'record') {
                    const payload = type.row.fields.find((field) => field.name === value.tag)?.type;
                    if (payload?.tag === 'tuple') return variant(value, payload.items);
                }
                return unsupported('variant case does not match the checked union');
            }
            case 'con': {
                const { name, args } = type;
                switch (name) {
                    case 'Bool':
                        if (typeof value === 'boolean') return value;
                        break;
                    case 'String':
                        if (typeof value === 'string') return value;
                        break;
                    case 'Float':
                        if (typeof value === 'number') return value;
                        break;
                    case 'Int':
                    case 'U8':
                    case 'U32':
                    case 'U64':
                        if (
                            typeof value === 'bigint' ||
                            (typeof value === 'number' && Number.isSafeInteger(value))
                        ) {
                            const integer = BigInt(value);
                            const bits = scalarTypes[name].bits;
                            if (
                                integer ===
                                (name === 'Int'
                                    ? BigInt.asIntN(bits, integer)
                                    : BigInt.asUintN(bits, integer))
                            )
                                return value;
                        }
                        break;
                    case 'Char':
                        if (
                            value instanceof Char &&
                            Number.isInteger(value.code) &&
                            value.code >= 0 &&
                            value.code <= 0x10ffff &&
                            !(value.code >= 0xd800 && value.code <= 0xdfff)
                        )
                            return String.fromCodePoint(value.code);
                        break;
                    case 'List':
                        return list(value, args[0]);
                    case 'Vector':
                        if (value instanceof Vector)
                            return Array.from(value.items, (item) => decode(item, args[0]));
                        break;
                    case 'Map':
                        if (value instanceof HashMap)
                            return Array.from(value.table, ({ key, value }) => [
                                decode(key, args[0]),
                                decode(value, args[1]),
                            ]);
                        break;
                    case 'Set':
                        if (value instanceof HashSet)
                            return Array.from(value.table, ({ key }) => decode(key, args[0]));
                        break;
                    case 'StringBuilder':
                        if (value instanceof StringBuilder) return value.text;
                        break;
                    case 'Option':
                        if (tagged(value)) {
                            if (value.tag === 'None') return variant(value, []);
                            if (value.tag === 'Some' && args[0]) return variant(value, [args[0]]);
                        }
                        break;
                    case OPENED:
                        if (
                            tagged(value) &&
                            args[0]?.tag === 'con' &&
                            args[0].name === value.tag &&
                            args[1]
                        )
                            return variant(value, [args[1]]);
                        break;
                    default:
                        if (tagged(value)) {
                            const types = nominalCase(imports, type, value.tag);
                            if (types) return variant(value, types);
                        }
                        break;
                }
                return unsupported(`expected a supported ${name} value`);
            }
            default:
                return unsupported('cannot determine the value shape from its checked type');
        }
    };
    return decode(value, type);
}
