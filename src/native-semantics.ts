import type { Instance } from './typed-ir/typed-ir.ts';
import { nativeName } from './definition-names.ts';

/**
 * Target-independent classification of a runtime native. Backends still own numeric
 * realization and code generation; this says what language operation the native is and
 * whether the optimizer may spell it as a direct call.
 */
export type NativeCategory =
    | 'arithmetic'
    | 'comparison'
    | 'boolean'
    | 'conversion'
    | 'math'
    | 'word'
    | 'collection'
    | 'io'
    | 'task'
    | 'other';

export type NativeSemantics = {
    readonly name: string;
    readonly category: NativeCategory;
    /**
     * The operation may be produced as a direct `native` instruction: arguments are already
     * values in source order, the instance fixes the dictionary, and nothing about the call
     * is shared, detached, suspending, or hidden behind the first-class native value.
     */
    readonly directCall: boolean;
    /** It can raise a checked language error, so a call says how to unwind. */
    readonly mayThrow: boolean;
    readonly suspends: boolean;
    readonly hostIo: boolean;
};

const semantics = (
    entries: Record<string, Omit<NativeSemantics, 'name'>>,
): Map<string, NativeSemantics> =>
    new Map(Object.entries(entries).map(([name, entry]) => [name, { name, ...entry }]));

const hashCollection = {
    category: 'collection',
    directCall: false,
    mayThrow: false,
    suspends: false,
    hostIo: false,
} as const;

const stringBuilder = {
    category: 'collection',
    directCall: true,
    mayThrow: false,
    suspends: false,
    hostIo: false,
} as const;

const table = semantics({
    '+': {
        category: 'arithmetic',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    '-': {
        category: 'arithmetic',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    '*': {
        category: 'arithmetic',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    '/': {
        category: 'arithmetic',
        directCall: true,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    '%': {
        category: 'arithmetic',
        directCall: true,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    '~-': {
        category: 'arithmetic',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    '==': {
        category: 'comparison',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    '!=': {
        category: 'comparison',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    '<': {
        category: 'comparison',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    '>': {
        category: 'comparison',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    '<=': {
        category: 'comparison',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    '>=': {
        category: 'comparison',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    not: { category: 'boolean', directCall: true, mayThrow: false, suspends: false, hostIo: false },
    assert: {
        category: 'boolean',
        directCall: true,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    assertEqual: {
        category: 'boolean',
        directCall: true,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    bitAnd: {
        category: 'word',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    bitOr: { category: 'word', directCall: true, mayThrow: false, suspends: false, hostIo: false },
    bitXor: {
        category: 'word',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    bitNot: {
        category: 'word',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    bitShiftLeft: {
        category: 'word',
        directCall: true,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    bitShiftRight: {
        category: 'word',
        directCall: true,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    bitRotateLeft: {
        category: 'word',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    bitRotateRight: {
        category: 'word',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    toU8: {
        category: 'conversion',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    toU32: {
        category: 'conversion',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    toU64: {
        category: 'conversion',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    toInt: {
        category: 'conversion',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    toFloat: {
        category: 'conversion',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    charCode: {
        category: 'conversion',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    charFromCode: {
        category: 'conversion',
        directCall: true,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    round: {
        category: 'conversion',
        directCall: true,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    floor: {
        category: 'conversion',
        directCall: true,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    ceil: {
        category: 'conversion',
        directCall: true,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    trunc: {
        category: 'conversion',
        directCall: true,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    intMin: {
        category: 'other',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    intMax: {
        category: 'other',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    floatToBits: {
        category: 'conversion',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    floatFromBits: {
        category: 'conversion',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    u64MulHigh: {
        category: 'word',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    sqrt: {
        category: 'math',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    sin: {
        category: 'math',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    cos: {
        category: 'math',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    mapNew: hashCollection,
    mapSize: hashCollection,
    mapContains: hashCollection,
    mapGet: hashCollection,
    mapInsert: hashCollection,
    mapRemove: hashCollection,
    mapClear: hashCollection,
    mapKeys: hashCollection,
    mapValues: hashCollection,
    mapEntries: hashCollection,
    setNew: hashCollection,
    setSize: hashCollection,
    setContains: hashCollection,
    setInsert: hashCollection,
    setRemove: hashCollection,
    setClear: hashCollection,
    setToList: hashCollection,
    array: {
        category: 'collection',
        directCall: false,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    size: {
        category: 'collection',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    '[]': {
        category: 'collection',
        directCall: true,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    swapElements: {
        category: 'collection',
        directCall: false,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    slice: {
        category: 'collection',
        directCall: false,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    vectorPush: {
        category: 'collection',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    vectorTakeLast: {
        category: 'collection',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    vectorMove: {
        category: 'collection',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    '[::]': {
        category: 'collection',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    '[:push:]': {
        category: 'collection',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    '[:reverse:]': {
        category: 'collection',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    '[:pop:]': {
        category: 'collection',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    charList: {
        category: 'collection',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    stringCharCount: {
        category: 'collection',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    stringByteCount: {
        category: 'collection',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    stringSplit: {
        category: 'collection',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    stringJoin: {
        category: 'collection',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    stringStripPrefix: {
        category: 'collection',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    stringToUtf8: {
        category: 'collection',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    stringCompare: {
        category: 'collection',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    stringFromUtf8: {
        category: 'collection',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    stringBuilderNew: stringBuilder,
    stringBuilderAppend: stringBuilder,
    stringBuilderTake: stringBuilder,
    stringBuilderByteCount: stringBuilder,
    fst: {
        category: 'collection',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    snd: {
        category: 'collection',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    dup: {
        category: 'collection',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    print: { category: 'io', directCall: true, mayThrow: true, suspends: false, hostIo: true },
    write: { category: 'io', directCall: false, mayThrow: true, suspends: false, hostIo: true },
    getInput: { category: 'io', directCall: false, mayThrow: true, suspends: true, hostIo: true },
    sleep: { category: 'task', directCall: false, mayThrow: false, suspends: true, hostIo: false },
    chanNew: {
        category: 'task',
        directCall: false,
        mayThrow: false,
        suspends: true,
        hostIo: false,
    },
    chanSend: {
        category: 'task',
        directCall: false,
        mayThrow: false,
        suspends: true,
        hostIo: false,
    },
    chanSendLinear: {
        category: 'task',
        directCall: false,
        mayThrow: false,
        suspends: true,
        hostIo: false,
    },
    chanRecv: {
        category: 'task',
        directCall: false,
        mayThrow: false,
        suspends: true,
        hostIo: false,
    },
    taskStart: {
        category: 'task',
        directCall: false,
        mayThrow: false,
        suspends: true,
        hostIo: false,
    },
    taskWait: {
        category: 'task',
        directCall: false,
        mayThrow: false,
        suspends: true,
        hostIo: false,
    },
    taskWaitAll: {
        category: 'task',
        directCall: false,
        mayThrow: false,
        suspends: true,
        hostIo: false,
    },
    taskEnd: {
        category: 'task',
        directCall: false,
        mayThrow: false,
        suspends: true,
        hostIo: false,
    },
    taskDetach: {
        category: 'task',
        directCall: false,
        mayThrow: false,
        suspends: true,
        hostIo: false,
    },
    panic: { category: 'other', directCall: false, mayThrow: true, suspends: false, hostIo: false },
    heapsize: {
        category: 'other',
        directCall: true,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
});

/** The semantics of a native definition id, or undefined for anything else. */
export function nativeSemantics(definition: string): NativeSemantics | undefined {
    const name = nativeName(definition);
    return name === undefined ? undefined : table.get(name);
}

export function instanceSemantics(instance: Instance): NativeSemantics | undefined {
    return nativeSemantics(instance.definition);
}

export function nativeNamesInCategory(category: NativeCategory): readonly string[] {
    return [...table.values()].filter((n) => n.category === category).map((n) => n.name);
}
