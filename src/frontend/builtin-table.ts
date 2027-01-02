// The public builtin spellings and their existing native identities, as pure data: the
// checker and the builtin module table share it without importing either.
export type BuiltinSourceEntry = { native: string } & (
    | { visibility: 'member'; owner: string; member: string }
    /** `module` is the one compiler-supplied module that sees the native. */
    | { visibility: 'library'; module: string }
    | { visibility: 'global' | 'intrinsic' | 'service' | 'internal' }
);

/** Every native must have an explicit source-visibility decision, including retained globals. */
export const builtinSourceInventory: readonly BuiltinSourceEntry[] = [
    { native: 'array', visibility: 'member', owner: 'Vector', member: 'array' },
    { native: 'size', visibility: 'member', owner: 'Vector', member: 'size' },
    { native: 'swapElements', visibility: 'member', owner: 'Vector', member: 'swapElements' },
    { native: 'slice', visibility: 'member', owner: 'Vector', member: 'slice' },
    { native: 'vectorPush', visibility: 'member', owner: 'Vector', member: 'push' },
    { native: 'mapNew', visibility: 'member', owner: 'Map', member: 'empty' },
    { native: 'mapSize', visibility: 'member', owner: 'Map', member: 'size' },
    { native: 'mapContains', visibility: 'member', owner: 'Map', member: 'contains' },
    { native: 'mapGet', visibility: 'member', owner: 'Map', member: 'get' },
    { native: 'mapInsert', visibility: 'member', owner: 'Map', member: 'insert' },
    { native: 'mapRemove', visibility: 'member', owner: 'Map', member: 'remove' },
    { native: 'mapClear', visibility: 'member', owner: 'Map', member: 'clear' },
    { native: 'mapKeys', visibility: 'member', owner: 'Map', member: 'keys' },
    { native: 'mapValues', visibility: 'member', owner: 'Map', member: 'values' },
    { native: 'mapEntries', visibility: 'member', owner: 'Map', member: 'entries' },
    { native: 'setNew', visibility: 'member', owner: 'Set', member: 'empty' },
    { native: 'setSize', visibility: 'member', owner: 'Set', member: 'size' },
    { native: 'setContains', visibility: 'member', owner: 'Set', member: 'contains' },
    { native: 'setInsert', visibility: 'member', owner: 'Set', member: 'insert' },
    { native: 'setRemove', visibility: 'member', owner: 'Set', member: 'remove' },
    { native: 'setClear', visibility: 'member', owner: 'Set', member: 'clear' },
    { native: 'setToList', visibility: 'member', owner: 'Set', member: 'toList' },
    { native: 'charList', visibility: 'member', owner: 'String', member: 'charList' },
    { native: 'stringCharCount', visibility: 'member', owner: 'String', member: 'charCount' },
    { native: 'stringByteCount', visibility: 'member', owner: 'String', member: 'byteCount' },
    { native: 'stringSplit', visibility: 'member', owner: 'String', member: 'split' },
    { native: 'stringJoin', visibility: 'member', owner: 'String', member: 'join' },
    {
        native: 'stringStripPrefix',
        visibility: 'member',
        owner: 'String',
        member: 'stripPrefix',
    },
    { native: 'stringToUtf8', visibility: 'member', owner: 'String', member: 'toUtf8' },
    { native: 'stringFromUtf8', visibility: 'member', owner: 'String', member: 'fromUtf8' },
    { native: 'stringBuilderNew', visibility: 'member', owner: 'StringBuilder', member: 'empty' },
    {
        native: 'stringBuilderAppend',
        visibility: 'member',
        owner: 'StringBuilder',
        member: 'append',
    },
    { native: 'stringBuilderTake', visibility: 'member', owner: 'StringBuilder', member: 'take' },
    {
        native: 'stringBuilderByteCount',
        visibility: 'member',
        owner: 'StringBuilder',
        member: 'byteCount',
    },
    { native: 'charCode', visibility: 'member', owner: 'Char', member: 'code' },
    { native: 'charFromCode', visibility: 'member', owner: 'Char', member: 'fromCode' },
    { native: 'toFloat', visibility: 'member', owner: 'Float', member: 'fromInt' },
    { native: 'round', visibility: 'member', owner: 'Float', member: 'round' },
    { native: 'floor', visibility: 'member', owner: 'Float', member: 'floor' },
    { native: 'ceil', visibility: 'member', owner: 'Float', member: 'ceil' },
    { native: 'trunc', visibility: 'member', owner: 'Float', member: 'trunc' },
    { native: 'sqrt', visibility: 'member', owner: 'Float', member: 'sqrt' },
    { native: 'floatToBits', visibility: 'member', owner: 'Float', member: 'toBits' },
    { native: 'floatFromBits', visibility: 'member', owner: 'Float', member: 'fromBits' },
    { native: 'u64MulHigh', visibility: 'member', owner: 'U64', member: 'mulHigh' },
    { native: 'sin', visibility: 'member', owner: 'Float', member: 'sin' },
    { native: 'cos', visibility: 'member', owner: 'Float', member: 'cos' },
    { native: 'toInt', visibility: 'member', owner: 'Int', member: 'fromInteger' },
    { native: 'toU8', visibility: 'member', owner: 'U8', member: 'fromInteger' },
    { native: 'toU32', visibility: 'member', owner: 'U32', member: 'fromInteger' },
    { native: 'toU64', visibility: 'member', owner: 'U64', member: 'fromInteger' },
    { native: 'not', visibility: 'member', owner: 'Bool', member: 'not' },
    ...[
        '+',
        '-',
        '*',
        '/',
        '%',
        '~-',
        '==',
        '!=',
        '<',
        '>',
        '>=',
        '<=',
        '[]',
        '[::]',
        '[:push:]',
        // How a `for mut x` loop takes elements out (`src/typed-ir/lower-typed.ts`). No source spells them.
        '[:reverse:]',
        '[:pop:]',
    ].map((native): BuiltinSourceEntry => ({ native, visibility: 'intrinsic' })),
    ...[
        // General-purpose operations.
        'dup',
        'fst',
        'panic',
        'assert',
        'assertEqual',
        // Polymorphic word operations retain their generic signatures.
        'bitAnd',
        'bitOr',
        'bitXor',
        'bitNot',
        'bitShiftLeft',
        'bitShiftRight',
        'bitRotateLeft',
        'bitRotateRight',
    ].map((native): BuiltinSourceEntry => ({ native, visibility: 'global' })),
    // Compiler runtime-service templates. Only an explicit platform's runtimeServices table
    // binds these names; they are never part of the default source prelude.
    ...['getInput', 'print', 'write', 'heapsize', 'sleep', 'chanNew', 'chanSend', 'chanRecv'].map(
        (native): BuiltinSourceEntry => ({ native, visibility: 'service' }),
    ),
    // What the compiler's own `Task` library is written with. Only that module sees them.
    ...['taskStart', 'taskWait', 'taskWaitAll', 'taskEnd', 'taskDetach'].map(
        (native): BuiltinSourceEntry => ({
            native,
            visibility: 'library',
            module: 'laminar:task',
        }),
    ),
    // The `Int` range of the target, which only the number library asks for.
    ...['intMin', 'intMax'].map((native): BuiltinSourceEntry => ({
        native,
        visibility: 'library',
        module: 'laminar:number',
    })),
    // What the compiler's own `Vector` library is written with.
    ...['vectorTakeLast', 'vectorMove'].map((native): BuiltinSourceEntry => ({
        native,
        visibility: 'library',
        module: 'laminar:vector',
    })),
    // Only the compiler names it, once a program is checked: `src/specialize/held-sends.ts`.
    { native: 'chanSendLinear', visibility: 'internal' },
    // What the compiler's own `laminar:order` library is written with.
    { native: 'stringCompare', visibility: 'library', module: 'laminar:order' },
];

/** Old spellings are diagnostic hints only, never source bindings. */
export const movedBuiltinNames = new Map(
    builtinSourceInventory.flatMap((entry) =>
        entry.visibility === 'member'
            ? [[entry.native, `${entry.owner}.${entry.member}`] as const]
            : [],
    ),
);
