/**
 * The one table of scalar types. Everything that treats a type as a scalar, from bounds to
 * layouts, asks here, so a new one is a new row plus its operations.
 */
export const scalarTypes = {
    Number: { storage: 'f64' },
    Bool: { storage: 'bool' },
    String: { storage: 'string' },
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
export const handleStorage = scalarTypes.Number.storage;
