import type { Instance } from './typed-ir/typed-ir.ts';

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
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    bitOr: { category: 'word', directCall: false, mayThrow: false, suspends: false, hostIo: false },
    bitXor: {
        category: 'word',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    bitNot: {
        category: 'word',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    bitShiftLeft: {
        category: 'word',
        directCall: false,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    bitShiftRight: {
        category: 'word',
        directCall: false,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    bitRotateLeft: {
        category: 'word',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    bitRotateRight: {
        category: 'word',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    toU8: {
        category: 'conversion',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    toU32: {
        category: 'conversion',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    toU64: {
        category: 'conversion',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    toInt: {
        category: 'conversion',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    toFloat: {
        category: 'conversion',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    charCode: {
        category: 'conversion',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    charFromCode: {
        category: 'conversion',
        directCall: false,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    round: {
        category: 'conversion',
        directCall: false,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    floor: {
        category: 'conversion',
        directCall: false,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    ceil: {
        category: 'conversion',
        directCall: false,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
    trunc: {
        category: 'conversion',
        directCall: false,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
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
        directCall: false,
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
    charList: {
        category: 'collection',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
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
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    print: { category: 'io', directCall: false, mayThrow: false, suspends: false, hostIo: true },
    write: { category: 'io', directCall: false, mayThrow: false, suspends: false, hostIo: true },
    writeFile: {
        category: 'io',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: true,
    },
    readBytes: {
        category: 'io',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: true,
    },
    writeBytes: {
        category: 'io',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: true,
    },
    getInput: { category: 'io', directCall: false, mayThrow: false, suspends: true, hostIo: true },
    waitKey: { category: 'io', directCall: false, mayThrow: false, suspends: true, hostIo: true },
    listen: { category: 'io', directCall: false, mayThrow: true, suspends: false, hostIo: true },
    accept: { category: 'io', directCall: false, mayThrow: true, suspends: false, hostIo: true },
    recv: { category: 'io', directCall: false, mayThrow: true, suspends: false, hostIo: true },
    send: { category: 'io', directCall: false, mayThrow: true, suspends: false, hostIo: true },
    closeHandle: {
        category: 'io',
        directCall: false,
        mayThrow: true,
        suspends: false,
        hostIo: true,
    },
    spawn: { category: 'task', directCall: false, mayThrow: false, suspends: true, hostIo: false },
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
    chanRecv: {
        category: 'task',
        directCall: false,
        mayThrow: false,
        suspends: true,
        hostIo: false,
    },
    panic: { category: 'other', directCall: false, mayThrow: true, suspends: false, hostIo: false },
    heapsize: {
        category: 'other',
        directCall: false,
        mayThrow: false,
        suspends: false,
        hostIo: false,
    },
    random: {
        category: 'other',
        directCall: false,
        mayThrow: true,
        suspends: false,
        hostIo: false,
    },
});

/** The semantics of a native definition id, or undefined for anything else. */
export function nativeSemantics(definition: string): NativeSemantics | undefined {
    return definition.startsWith('native/')
        ? table.get(definition.slice('native/'.length))
        : undefined;
}

export function instanceSemantics(instance: Instance): NativeSemantics | undefined {
    return nativeSemantics(instance.definition);
}

export function nativeNamesInCategory(category: NativeCategory): readonly string[] {
    return [...table.values()].filter((n) => n.category === category).map((n) => n.name);
}
