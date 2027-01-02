// The types every file has, by name, for the passes that run before the checker.

/** The types the language builds in, and how many arguments each takes. */
export const builtinTypeArity: Record<string, number> = {
    Int: 0,
    Float: 0,
    Char: 0,
    U8: 0,
    U32: 0,
    U64: 0,
    Bool: 0,
    String: 0,
    World: 0,
    Handle: 0,
    Chan: 1,
    Vector: 1,
    Map: 2,
    Set: 1,
    StringBuilder: 0,
};
export const isBuiltinTypeName = (name: string) => Object.hasOwn(builtinTypeArity, name);

/** The types that `preludeTypes` declares. */
export const isPreludeTypeName = (name: string) =>
    name === 'List' ||
    name === 'Option' ||
    name === 'Result' ||
    name === 'Ordering' ||
    name === 'Range';
