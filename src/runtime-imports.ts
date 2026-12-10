import { runtimeErrorRow, type RuntimeErrorName } from './runtime-errors.ts';
import { BackendDiagnostic, type TargetConfig } from './backend/target.ts';
import type { NumberPredicate } from './frontend/constraints.ts';
import {
    Solver,
    FIXED,
    SHARED,
    CHANNEL,
    con,
    fn,
    plain,
    reads,
    flow,
    tuple,
    type FlowTy,
    type Ty,
} from './frontend/types.ts';

/** How a call boundary treats an argument or result: transferred data, or a lens capability. */
export type ImportConvention = 'owned' | 'lens';
/** Host services an import needs beyond the backend's own allocation and traps. */
export type HostCapability = 'stdout' | 'stdin' | 'files' | 'threads' | 'network';
export type ImportBackend = 'reference' | 'c' | 'go' | 'ts' | 'wasm';

/**
 * One runtime import. The source signature is the only typing authority; the
 * conventions restate its plain/flow structure for backends and are checked against
 * it. Source arity is the signature's arity: no backend passes a hidden context.
 */
export type RuntimeImport = {
    name: string;
    signature: (s: Solver) => Ty;
    arguments: readonly ImportConvention[];
    result: ImportConvention;
    capability?: HostCapability;
    /** What the signature's first type variable must be. */
    bound?: NumberPredicate;
    /** Backends with an implementation. Every claim is exercised by tests. */
    backends: readonly ImportBackend[];
    semantics: string;
};

const int = con('Int'),
    float = con('Float'),
    char = con('Char'),
    bool = con('Bool'),
    byte = con('U8'),
    string = con('String');
const all = ['reference', 'c', 'go'] as const;
/** An operator on two values of one numeric or ordered type; the result is that type, or `result`. */
const operator = (
    name: string,
    bound: 'Numeric' | 'Ordered',
    semantics: string,
    result?: Ty,
): RuntimeImport => ({
    name,
    signature: (s) => {
        const a = s.fresh();
        return fn([reads(a), reads(a)], plain(result ?? a));
    },
    arguments: ['owned', 'owned'],
    result: 'owned',
    bound,
    backends: all,
    semantics,
});

/** A native from one scalar to another. */
const scalar = (name: string, from: Ty, to: Ty, semantics: string): RuntimeImport => ({
    name,
    signature: () => fn([reads(from)], plain(to)),
    arguments: ['owned'],
    result: 'owned',
    backends: all,
    semantics,
});

/** A bit operation on two words of one type. */
const bits = (name: string, semantics: string): RuntimeImport => ({
    ...operator(name, 'Numeric', semantics),
    bound: 'Word',
});

/** A shift or rotation of a word by an `Int` number of bits. */
const shifting = (name: string, semantics: string): RuntimeImport => ({
    name,
    signature: (s) => {
        const a = s.fresh();
        return fn([reads(a), reads(int)], plain(a));
    },
    arguments: ['owned', 'owned'],
    result: 'owned',
    bound: 'Word',
    backends: all,
    semantics,
});

/** A conversion between whole-number types, which keeps the low bits of the result's width. */
const resizing = (name: string, to: Ty): RuntimeImport => ({
    name,
    signature: (s) => {
        const a = s.fresh();
        return fn([reads(a)], plain(to));
    },
    arguments: ['owned'],
    result: 'owned',
    bound: 'Integer',
    backends: all,
    semantics: `The ${(to as { name: string }).name} equal to a whole number modulo 2 to the power of its width. A word is zero-extended and an Int sign-extended; never traps`,
});

/** `==` and `!=` compare any two values of one type that holds no callable. */
const equality = (name: string, semantics: string): RuntimeImport => ({
    name,
    signature: (s) => {
        const a = s.fresh();
        return fn([reads(a), reads(a)], plain(bool));
    },
    arguments: ['owned', 'owned'],
    result: 'owned',
    backends: all,
    semantics,
});

const importDefinitions: readonly RuntimeImport[] = [
    operator('+', 'Numeric', 'Addition: an Int wraps; a Float is IEEE-754 double addition'),
    operator('-', 'Numeric', 'Subtraction: an Int wraps; a Float is IEEE-754 double subtraction'),
    operator(
        '*',
        'Numeric',
        'Multiplication: an Int wraps; a Float is IEEE-754 double multiplication',
    ),
    operator(
        '/',
        'Numeric',
        'Division: an Int truncates toward zero, wraps for the least Int over -1 and throws DivisionByZero on a zero divisor; a Float is IEEE-754 double division',
    ),
    operator(
        '%',
        'Numeric',
        'ECMAScript remainder: truncated division, the result has the dividend sign. An Int throws DivisionByZero on a zero divisor',
    ),
    {
        name: '~-',
        signature: (s) => {
            const a = s.fresh();
            return fn([reads(a)], plain(a));
        },
        arguments: ['owned'],
        result: 'owned',
        bound: 'Numeric',
        backends: all,
        semantics: 'Source `-x`: negation. An Int wraps; a Float changes sign, zero included',
    },
    bits('bitAnd', 'Bitwise AND of two words'),
    bits('bitOr', 'Bitwise OR of two words'),
    bits('bitXor', 'Bitwise exclusive OR of two words'),
    {
        name: 'bitNot',
        signature: (s) => {
            const a = s.fresh();
            return fn([reads(a)], plain(a));
        },
        arguments: ['owned'],
        result: 'owned',
        bound: 'Word',
        backends: all,
        semantics: 'Bitwise complement of a word, within its width',
    },
    shifting(
        'bitShiftLeft',
        'Shifts a word left, discarding high bits. A count of its width or more gives 0; a negative count throws NegativeShift',
    ),
    shifting(
        'bitShiftRight',
        'Shifts a word right, filling with zeros. A count of its width or more gives 0; a negative count throws NegativeShift',
    ),
    shifting(
        'bitRotateLeft',
        'Rotates a word left by the count modulo its width; a negative count rotates right',
    ),
    shifting(
        'bitRotateRight',
        'Rotates a word right by the count modulo its width; a negative count rotates left',
    ),
    resizing('toU8', con('U8')),
    resizing('toU32', con('U32')),
    resizing('toU64', con('U64')),
    resizing('toInt', int),
    equality(
        '==',
        'Structural equality; numbers compare as IEEE-754 doubles (NaN is unequal to itself)',
    ),
    equality('!=', 'Structural inequality, the negation of `==`'),
    operator('<', 'Ordered', 'Ordered comparison; Floats compare as IEEE-754 doubles', bool),
    operator('>', 'Ordered', 'Ordered comparison; Floats compare as IEEE-754 doubles', bool),
    operator('>=', 'Ordered', 'Ordered comparison; Floats compare as IEEE-754 doubles', bool),
    operator('<=', 'Ordered', 'Ordered comparison; Floats compare as IEEE-754 doubles', bool),
    {
        name: 'not',
        signature: () => fn([reads(bool)], plain(bool)),
        arguments: ['owned'],
        result: 'owned',
        backends: all,
        semantics: 'Boolean negation',
    },
    scalar('toFloat', int, float, 'The nearest Float to an Int'),
    scalar('charCode', char, int, 'The Unicode scalar value of a Char'),
    scalar(
        'charFromCode',
        int,
        char,
        'The Char with a Unicode scalar value; throws InvalidCharCode for a surrogate or a value outside Unicode',
    ),
    scalar(
        'round',
        float,
        int,
        'The nearest Int, halves toward +Infinity; throws IntConversion if that is no Int',
    ),
    scalar(
        'floor',
        float,
        int,
        'The greatest Int no more than the Float; throws IntConversion if there is none',
    ),
    scalar(
        'ceil',
        float,
        int,
        'The least Int no less than the Float; throws IntConversion if there is none',
    ),
    scalar(
        'trunc',
        float,
        int,
        'The Float without its fraction; throws IntConversion if that is no Int',
    ),
    {
        name: 'panic',
        signature: (s) => fn([reads(string)], plain(s.fresh())),
        arguments: ['owned'],
        result: 'owned',
        backends: all,
        semantics: 'Never returns: throws Panic with the consumed string as the message',
    },
    {
        name: 'assert',
        signature: () => fn([reads(bool)], plain(tuple())),
        arguments: ['owned'],
        result: 'owned',
        backends: all,
        semantics: 'Throws AssertionFailed if the consumed condition is false',
    },
    {
        // Operands and bounds are those of `==`; see `builtinTypes`.
        ...equality(
            'assertEqual',
            'Throws AssertionFailed unless the operands are equal as `==` compares them',
        ),
        signature: (s) => {
            const a = s.fresh();
            return fn([reads(a), reads(a)], plain(tuple()));
        },
    },
    {
        name: 'heapsize',
        signature: () => fn([], plain(int)),
        arguments: [],
        result: 'owned',
        backends: all,
        semantics: 'Size of the explicit source heap; the checked subset has none, so always 0',
    },
    {
        name: 'fst',
        signature: (s) => {
            const a = s.fresh(),
                b = s.fresh(),
                replacement = s.fresh();
            return fn([flow(tuple(a, b), tuple(replacement, b))], flow(a, replacement));
        },
        arguments: ['lens'],
        result: 'lens',
        backends: all,
        semantics: 'Projects the first component of a pair focus; the second is untouched',
    },
    {
        name: 'dup',
        signature: (s) => {
            const a = s.fresh();
            return fn([flow(a, a, s.fresh())], plain(a));
        },
        arguments: ['lens'],
        result: 'owned',
        backends: all,
        semantics: 'Deep copy of the focused data, which is restored unchanged',
    },
    {
        name: 'array',
        signature: (s) => {
            const a = s.fresh();
            return fn([reads(int), plain(a)], plain(con('Vector', a)));
        },
        arguments: ['owned', 'owned'],
        result: 'owned',
        backends: all,
        semantics:
            'A vector of the given length (a non-negative integer, else throws InvalidArrayLength), each element a deep copy of the consumed value',
    },
    {
        name: 'size',
        signature: (s) => {
            const v = con('Vector', s.fresh());
            return fn([flow(v, v, s.fresh())], plain(int));
        },
        arguments: ['lens'],
        result: 'owned',
        backends: all,
        semantics: 'Number of elements of the focused vector, which is restored unchanged',
    },
    {
        name: '[]',
        signature: (s) => {
            const a = s.fresh(),
                v = con('Vector', a);
            return fn([reads(int), flow(v, v, s.fresh())], flow(a, a));
        },
        arguments: ['owned', 'lens'],
        result: 'lens',
        backends: all,
        semantics:
            'Source `v[i]`: focuses element i of the vector focus; throws IndexOutOfBounds unless i is in [0, length)',
    },
    {
        name: 'swapElements',
        signature: (s) => {
            const v = con('Vector', s.fresh());
            return fn([reads(int), reads(int), flow(v, v, s.fresh())], plain(tuple()));
        },
        arguments: ['owned', 'owned', 'lens'],
        result: 'owned',
        backends: all,
        semantics:
            'Exchanges elements i and j of the vector focus by moving them, so nothing is copied; throws IndexOutOfBounds unless both are in [0, length). Equal indexes leave the vector as it was',
    },
    {
        name: 'slice',
        signature: (s) => {
            const v = con('Vector', s.fresh());
            return fn([reads(int), reads(int), flow(v, v, s.fresh())], flow(v, v, FIXED));
        },
        arguments: ['owned', 'owned', 'lens'],
        result: 'lens',
        backends: all,
        semantics:
            'Focuses elements [start, end) of the vector focus as a vector over the same storage, without copying; throws InvalidSlice unless 0 <= start <= end <= size. Elements can be read and written. The fixed view cannot be replaced or resized',
    },
    {
        name: '[::]',
        signature: (s) => fn([], plain(con('Vector', s.fresh()))),
        arguments: [],
        result: 'owned',
        backends: all,
        semantics: 'Source `[::]`: an empty vector',
    },
    {
        name: '[:push:]',
        signature: (s) => {
            const a = s.fresh(),
                v = con('Vector', a);
            return fn([plain(v), plain(a)], plain(v));
        },
        arguments: ['owned', 'owned'],
        result: 'owned',
        backends: all,
        semantics: 'Source `[:a, b:]` items: consumes a vector and appends one element',
    },
    {
        name: 'charList',
        signature: () => fn([reads(string)], plain(con('List', char))),
        arguments: ['owned'],
        result: 'owned',
        backends: all,
        semantics: 'Consumes a string and lists its Unicode code points',
    },
    {
        name: 'getInput',
        signature: () => fn([reads(string)], plain(string)),
        arguments: ['owned'],
        result: 'owned',
        capability: 'stdin',
        backends: all,
        semantics:
            'Writes the consumed prompt to stdout, then reads one stdin line without its newline (end of input ends the line)',
    },
    {
        name: 'print',
        signature: () => fn([reads(string)], plain(tuple())),
        arguments: ['owned'],
        result: 'owned',
        capability: 'stdout',
        backends: all,
        semantics: 'Writes the consumed string and a newline to stdout',
    },
    {
        name: 'write',
        signature: () => fn([reads(string)], plain(tuple())),
        arguments: ['owned'],
        result: 'owned',
        capability: 'stdout',
        backends: all,
        semantics: 'Writes the consumed string to stdout with no newline, then flushes stdout',
    },
    {
        name: 'writeFile',
        signature: () => fn([reads(string), plain(con('Vector', int))], plain(tuple())),
        arguments: ['owned', 'owned'],
        result: 'owned',
        capability: 'files',
        backends: all,
        semantics:
            'Consumes a path and a vector of byte values and writes the bytes to that file, replacing it. Every element must be an integer in [0, 255] and the file must be writable; invalid bytes throw InvalidByte and host failures throw IoError',
    },
    {
        name: 'readBytes',
        signature: () => fn([reads(string)], plain(con('Vector', byte))),
        arguments: ['owned'],
        result: 'owned',
        capability: 'files',
        backends: all,
        semantics:
            'Consumes a path and gives the bytes of that file, packed. Nothing is decoded. Throws IoError unless the file can be read',
    },
    {
        name: 'writeBytes',
        signature: (s) => {
            const v = con('Vector', byte);
            return fn([reads(string), flow(v, v, s.fresh())], plain(tuple()));
        },
        arguments: ['owned', 'lens'],
        result: 'owned',
        capability: 'files',
        backends: all,
        semantics:
            'Consumes a path and writes the bytes of the focused vector or view to that file, replacing it; the vector is restored unchanged. Throws IoError unless the file is writable',
    },
    {
        name: 'spawn',
        // Spawning performs whatever the task may, beside spawning it.
        signature: (s) => {
            const task = fn([], plain(tuple())) as Ty & { tag: 'fn' };
            const spawn = fn([plain(task)], plain(tuple())) as Ty & { tag: 'fn' };
            s.effects.include(task.effects, spawn.effects, -1, 'call');
            return spawn;
        },
        arguments: ['owned'],
        result: 'owned',
        capability: 'threads',
        backends: ['reference', 'go', 'ts'],
        semantics:
            'Consumes a task and runs it concurrently, returning at once. The task owns everything it captured: a closure may move or share values but never borrow, so no two tasks reach the same mutable data',
    },
    {
        name: 'sleep',
        signature: () => fn([reads(int)], plain(tuple())),
        arguments: ['owned'],
        result: 'owned',
        capability: 'threads',
        backends: ['reference', 'go', 'ts'],
        semantics: 'Blocks the calling task for the given milliseconds; other tasks keep running',
    },
    {
        name: 'chanNew',
        signature: (s) => fn([], plain(con(CHANNEL, s.fresh()))),
        arguments: [],
        result: 'owned',
        capability: 'threads',
        backends: ['reference', 'go', 'ts'],
        semantics:
            'A new unbuffered channel of values of one type, named by a handle. Sending and receiving block until the other side arrives',
    },
    {
        name: 'chanSend',
        signature: (s) => {
            const a = s.fresh();
            return fn([reads(con(CHANNEL, a)), plain(a)], plain(tuple()));
        },
        arguments: ['owned', 'owned'],
        result: 'owned',
        capability: 'threads',
        backends: ['reference', 'go', 'ts'],
        semantics:
            'Moves a value onto a channel, blocking until a task receives it. A function sent this way must be called exactly once by whoever receives it',
    },
    {
        name: 'chanRecv',
        signature: (s) => {
            const a = s.fresh();
            return fn([reads(con(CHANNEL, a))], plain(a));
        },
        arguments: ['owned'],
        result: 'owned',
        capability: 'threads',
        backends: ['reference', 'go', 'ts'],
        semantics: 'Receives a value from a channel, blocking until a task sends one',
    },
    {
        name: 'listen',
        signature: () => fn([reads(int)], plain(int)),
        arguments: ['owned'],
        result: 'owned',
        capability: 'network',
        backends: ['go'],
        semantics:
            'Listens for TCP connections on the port and returns a handle; throws InvalidPort for an invalid port or IoError if the port cannot be bound',
    },
    {
        name: 'accept',
        signature: () => fn([reads(int)], plain(int)),
        arguments: ['owned'],
        result: 'owned',
        capability: 'network',
        backends: ['go'],
        semantics: 'Waits for a connection on a listener handle and returns a handle for it',
    },
    {
        name: 'recv',
        signature: () => fn([reads(int)], plain(string)),
        arguments: ['owned'],
        result: 'owned',
        capability: 'network',
        backends: ['go'],
        semantics:
            'Reads what one read of the connection returns, up to 8192 bytes, as text; "" at end of input; InvalidHandle or IoError on failure when no bytes were read',
    },
    {
        name: 'send',
        signature: () => fn([reads(int), reads(string)], plain(tuple())),
        arguments: ['owned', 'owned'],
        result: 'owned',
        capability: 'network',
        backends: ['go'],
        semantics:
            'Writes all text to the connection; throws InvalidHandle or IoError on failure (partial writes may remain)',
    },
    {
        name: 'closeHandle',
        signature: () => fn([reads(int)], plain(tuple())),
        arguments: ['owned'],
        result: 'owned',
        capability: 'network',
        backends: ['go'],
        semantics: 'Closes a listener or connection handle; closing twice is harmless',
    },
    {
        name: 'waitKey',
        signature: () => fn([reads(int)], plain(string)),
        arguments: ['owned'],
        result: 'owned',
        capability: 'stdin',
        backends: all,
        semantics:
            'Flushes stdout, then waits up to the given milliseconds for one byte of stdin and returns it as a string; returns "" on timeout or end of input. On a terminal, input is unbuffered and unechoed during the wait only. The reference evaluator ignores the timeout',
    },
    {
        name: 'random',
        signature: () => fn([reads(int)], plain(int)),
        arguments: ['owned'],
        result: 'owned',
        backends: all,
        semantics:
            'A pseudo-random integer in [0, n) for an integer n in [1, 2^32), else throws InvalidRandomBound. xorshift32 (13, 17, 5) over a seed taken from LAMINAR_SEED when set (read as an unsigned integer; 0 becomes 2463534242), else from the clock, so a fixed seed gives the same sequence on every backend',
    },
];

/** Each contract becomes part of the registry signature before inference/generalization. */
const checkedErrors: Partial<Record<string, RuntimeErrorName[]>> = {
    print: ['IoError'],
    write: ['IoError'],
    getInput: ['IoError'],
    waitKey: ['IoError'],
    readBytes: ['IoError'],
    writeBytes: ['IoError'],
    writeFile: ['IoError', 'InvalidByte'],
    listen: ['InvalidPort', 'IoError'],
    accept: ['InvalidHandle', 'IoError'],
    recv: ['InvalidHandle', 'IoError'],
    send: ['InvalidHandle', 'IoError'],
    closeHandle: ['InvalidHandle', 'IoError'],
    array: ['InvalidArrayLength', 'ResourceLimit'],
    '[]': ['IndexOutOfBounds'],
    swapElements: ['IndexOutOfBounds'],
    slice: ['InvalidSlice'],
    '/': ['DivisionByZero'],
    '%': ['DivisionByZero'],
    bitShiftLeft: ['NegativeShift'],
    bitShiftRight: ['NegativeShift'],
    charFromCode: ['InvalidCharCode'],
    round: ['IntConversion'],
    floor: ['IntConversion'],
    ceil: ['IntConversion'],
    trunc: ['IntConversion'],
    random: ['InvalidRandomBound'],
    panic: ['Panic'],
    assert: ['AssertionFailed'],
    assertEqual: ['AssertionFailed'],
};
/** Verifiers use the same contract that builds source signatures. */
export const runtimeImportErrors = (definition: string): readonly RuntimeErrorName[] =>
    checkedErrors[importName(definition)] ?? [];
const tsImports = new Set([
    '[::]',
    '[:push:]',
    'array',
    'size',
    '[]',
    'swapElements',
    'slice',
    'write',
    'getInput',
    'waitKey',
    'random',
    'readBytes',
    'writeBytes',
    'writeFile',
    '+',
    '-',
    '*',
    '/',
    '%',
    '~-',
    'bitAnd',
    'bitOr',
    'bitXor',
    'bitNot',
    'bitShiftLeft',
    'bitShiftRight',
    'bitRotateLeft',
    'bitRotateRight',
    'toU8',
    'toU32',
    'toU64',
    'toInt',
    '==',
    '!=',
    '<',
    '>',
    '<=',
    '>=',
    'not',
    'toFloat',
    'charCode',
    'charFromCode',
    'round',
    'floor',
    'ceil',
    'trunc',
    'panic',
    'assert',
    'assertEqual',
    'heapsize',
    'dup',
    'fst',
    'charList',
    'print',
]);
/** Direct Wasm owns these implementations; host I/O beyond stdout is unavailable. */
const wasmImports = new Set([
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
    '<=',
    '>=',
    'not',
    'bitAnd',
    'bitOr',
    'bitXor',
    'bitNot',
    'bitShiftLeft',
    'bitShiftRight',
    'bitRotateLeft',
    'bitRotateRight',
    'toU8',
    'toU32',
    'toU64',
    'toInt',
    'toFloat',
    'charCode',
    'charFromCode',
    'round',
    'floor',
    'ceil',
    'trunc',
    'assert',
    'assertEqual',
    'panic',
    'random',
    'heapsize',
    'fst',
    'dup',
    'charList',
    '[::]',
    '[:push:]',
    'array',
    'size',
    '[]',
    'swapElements',
    'slice',
    'print',
    'write',
]);
export const runtimeImports: readonly RuntimeImport[] = importDefinitions.map((original) => {
    let entry: RuntimeImport = tsImports.has(original.name)
        ? { ...original, backends: [...original.backends, 'ts'] }
        : original;
    if (wasmImports.has(entry.name)) entry = { ...entry, backends: [...entry.backends, 'wasm'] };
    const errors = checkedErrors[entry.name];
    return errors
        ? {
              ...entry,
              signature: (s) => {
                  const type = entry.signature(s);
                  if (type.tag !== 'fn') throw Error('A runtime import must be a function');
                  return { ...type, throws: runtimeErrorRow(...errors) };
              },
          }
        : entry;
});

/** Natives a backend may spell as an infix operator: scalar operands, no effects, no traps. */
export const infixImports: readonly string[] = [
    '+',
    '-',
    '*',
    '/',
    '==',
    '!=',
    '<',
    '>',
    '>=',
    '<=',
];

const byName = new Map(runtimeImports.map((i) => [i.name, i]));

/** Host capabilities each runtime profile provides. */
export const runtimeCapabilities: Record<TargetConfig['runtime'], readonly HostCapability[]> = {
    native: ['stdout', 'stdin', 'files'],
    'wasm-node': ['stdout'],
    'wasm-browser': ['stdout'],
    go: ['stdout', 'stdin', 'files', 'threads', 'network'],
    // The JS/TS runtime provides cooperative tasks and channels, not OS threads.
    js: ['stdout', 'stdin', 'files', 'network', 'threads'],
    'emscripten-node': ['stdout', 'stdin', 'files'],
    // Browser builds have console output but no synchronous line input.
    'emscripten-browser': ['stdout'],
};

/** Strip the `native/` definition prefix used in typed IR. */
export function importName(definition: string): string {
    return definition.startsWith('native/') ? definition.slice(7) : definition;
}

/**
 * The single availability check: the import exists, the backend implements it,
 * and (given a target) the target's runtime provides its host capability.
 */
export function requireImport(
    definition: string,
    backend: ImportBackend,
    target?: TargetConfig,
    origin?: string,
): RuntimeImport {
    const name = importName(definition);
    const entry = byName.get(name);
    if (!entry)
        throw new BackendDiagnostic(
            'unknown-import',
            `No runtime import registered for ${name}`,
            origin,
        );
    if (!entry.backends.includes(backend))
        throw new BackendDiagnostic(
            'unsupported-import',
            `Runtime import ${name} has no ${backend} implementation`,
            origin,
        );
    if (
        target &&
        entry.capability &&
        !runtimeCapabilities[target.runtime].includes(entry.capability)
    )
        throw new BackendDiagnostic(
            'unavailable-capability',
            `Runtime import ${name} needs ${entry.capability}, which the ${target.runtime} runtime does not provide`,
            origin,
        );
    return entry;
}

/** Whether any of the given import definitions performs host I/O. */
export const usesHost = (definitions: Iterable<string>): boolean =>
    [...definitions].some((d) => !!byName.get(importName(d))?.capability);

const variables = (t: Ty | FlowTy, into = new Set<number>()): Set<number> => {
    switch (t.tag) {
        case 'meta':
        case 'rigid':
            into.add(t.id);
            break;
        case 'con':
            t.args.forEach((a) => variables(a, into));
            break;
        case 'tuple':
            t.items.forEach((a) => variables(a, into));
            break;
        case 'record':
            t.fields.forEach((f) => variables(f.type, into));
            if (t.rest) variables(t.rest, into);
            break;
        case 'union':
            variables(t.row, into);
            break;
        case 'fn':
            t.args.forEach((a) => variables(a, into));
            variables(t.result, into);
            break;
        case 'plain':
            variables(t.value, into);
            break;
        case 'flow':
            variables(t.read, into);
            variables(t.write, into);
            break;
    }
    return into;
};

/**
 * A `reads` parameter promises the native does not keep its argument. A native can only keep a
 * value of a generic type by putting it in its result or another owned argument, so a type
 * variable of a `reads` parameter may not appear in either; use an owned parameter instead.
 */
export function checkReads(entry: RuntimeImport, type: Ty): void {
    if (type.tag !== 'fn') return;
    // A number is a scalar: reading one and giving back another keeps nothing.
    if (entry.bound) return;
    const kept = new Set<number>();
    variables(type.result, kept);
    type.args.forEach((a) => a.tag === 'plain' && a.mode !== SHARED && variables(a, kept));
    type.args.forEach((a) => {
        // A channel is only a handle: reading one reads nothing of what it carries.
        if (a.tag === 'plain' && a.value.tag === 'con' && a.value.name === CHANNEL) return;
        if (a.tag === 'plain' && a.mode === SHARED && [...variables(a)].some((v) => kept.has(v)))
            throw new BackendDiagnostic(
                'invalid-import',
                `Runtime import ${entry.name} reads a generic argument it may keep; make that parameter owned`,
            );
    });
}

/** Conventions must restate the signature: plain is owned, flow is lens. */
export function checkConventions(entry: RuntimeImport, type: Ty): void {
    const convention = (f: FlowTy): ImportConvention => (f.tag === 'plain' ? 'owned' : 'lens');
    if (
        type.tag !== 'fn' ||
        type.args.length !== entry.arguments.length ||
        type.args.some((a, i) => convention(a) !== entry.arguments[i]) ||
        convention(type.result) !== entry.result
    )
        throw new BackendDiagnostic(
            'invalid-import',
            `Runtime import ${entry.name} conventions disagree with its signature`,
        );
}
