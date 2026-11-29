/**
 * The one table of scalar types. Everything that treats a type as a scalar, from bounds to
 * layouts, asks here, so a new one is a new row plus its operations.
 */
export const scalarTypes = {
    Int: { storage: 'i64', kind: 'signed', bits: 64, numeric: true, ordered: true },
    Float: { storage: 'f64', kind: 'float', bits: 64, numeric: true, ordered: true },
    Char: { storage: 'char', kind: 'char', bits: 32, numeric: false, ordered: true },
    Bool: { storage: 'bool', kind: 'bool', bits: 1, numeric: false, ordered: false },
    String: { storage: 'string', kind: 'string', bits: undefined, numeric: false, ordered: false },
} as const;

export type ScalarType = keyof typeof scalarTypes;
export type ScalarStorage = (typeof scalarTypes)[ScalarType]['storage'];

export const scalarStorages: readonly ScalarStorage[] = Object.values(scalarTypes).map(
    (s) => s.storage,
);

export const isScalarType = (name: string): name is ScalarType => Object.hasOwn(scalarTypes, name);

export const isScalarStorage = (kind: string): kind is ScalarStorage =>
    (scalarStorages as readonly string[]).includes(kind);

/** The storage of a scalar type, or undefined for any other. */
export const scalarStorage = (name: string): ScalarStorage | undefined =>
    isScalarType(name) ? scalarTypes[name].storage : undefined;

/** A channel is a handle, whatever it carries, and this is how a handle is stored. */
export const handleStorage = scalarTypes.Int.storage;

/** Whether a type satisfies `Numeric`, which arithmetic needs. */
export const isNumericType = (name: string): boolean => isScalarType(name) && scalarTypes[name].numeric;

/** Whether a type satisfies `Ordered`, which `<` and its kin need. */
export const isOrderedType = (name: string): boolean => isScalarType(name) && scalarTypes[name].ordered;

export const minInt = -(2n ** 63n);
export const maxInt = 2n ** 63n - 1n;
