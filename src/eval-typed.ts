import { runtimeDefinition } from './runtime-services.ts';
import { verifyIR } from './verification.ts';
import {
    markReported,
    reportedMarker,
    reportingName,
    reportingDescriptors,
    reportingDescriptor,
} from './reporting.ts';
import {
    maxCollectionLength,
    maxCollectionBytes,
    arrayResourceMessage,
    isHostOutOfMemory,
    outOfMemoryPrefix,
} from './resource-limits.ts';
import { assertEqualText } from './display-shape.ts';
import { displayChar, displayFloat, displayValue } from './frontend/display.ts';
import { UNWRAP, type SemanticType, type Step } from './frontend/elaborated.ts';
import { freezeChecked } from './frontend/elaborated.ts';
import {
    pathNames,
    armPatterns,
    decodeLiteral,
    eachElements,
    eachSource,
    nestedBlocks,
    nominalCase,
    subpatterns,
    type CharValue,
    type WordValue,
} from './typed-ir/typed-ir.ts';
import { borrowedArguments, borrowedParameters } from './typed-ir/place-semantics.ts';
import { BackendDiagnostic } from './backend/target.ts';
import { ConstantDiagnostic, constantName, decodeConstant } from './constants.ts';
import { CANCELLED } from './core/semantic.ts';
import { keepsArgument, waits as mayWait } from './typed-ir/hosted-waits.ts';
import { nativeSemantics } from './native-semantics.ts';
import type {
    TypedProgram,
    IRUnit,
    IRFunction,
    IRBlock,
    IRArmPattern,
    IRPattern,
    SlotRef,
    Cleanup,
    Instruction,
    UnwindStep,
    LoopEach,
} from './typed-ir/typed-ir.ts';
import { verifyTypedProgram } from './typed-ir/verify-ir.ts';
import {
    channel,
    enter,
    INTERRUPTED,
    schedule,
    type Channel,
    type HostRequest,
    type HostReply,
    type Run,
    type Taken,
    type Task,
} from './eval-tasks.ts';
import { requireImport } from './runtime-imports.ts';
import { LaminarThrow } from './runtime/errors.ts';
import type { DefinitionTable } from './runtime/definition-table.ts';
import {
    flowFingerprint,
    programDefinitionFingerprints,
    typeFingerprint,
    unitSchemeFingerprint,
} from './runtime/fingerprint.ts';
import {
    charList,
    construct,
    equal,
    fieldNames,
    interpolated,
    list,
    lists,
    mapItems,
    named,
    report,
    scalarFailure,
    scalarNative,
    stringByteCount,
    stringCharCount,
    stringCompare,
    stringJoin,
    stringSplit,
    stringStripPrefix,
} from './runtime-values.ts';
import { decodeUtf8, encodeUtf8 } from './scalars.ts';
import { nativeDefinition, isNative } from './definition-names.ts';
import { OpenTable } from './open-table.ts';
import { hashStructural, type StructuralHashValue } from './structural-hash.ts';

const EMPTY = Symbol('empty-place');
type Variant = { kind: 'variant'; name: string; items: Data[] };
export type FunctionValue = {
    kind: 'function';
    unit: IRUnit;
    fn: IRFunction;
    captures: Map<string, Data>;
    /** Captured owned lenses: only a call can end them, so the closure cannot be dropped. */
    lenses: Map<string, Lens>;
    reusable: boolean;
    used: boolean;
    /** Dependencies supplied where it was injected; otherwise its caller's. */
    supplied?: ReadonlyMap<string, Data>;
};
type NativeValue = {
    kind: 'native';
    name: string;
    throws?: SemanticType;
    /** A selected platform operation implemented outside the evaluator. */
    foreign?: ForeignOperation;
    /** Where a cancelled task is told instead of performing the operation. */
    interruptible?: boolean;
};
/**
 * Elements are always initialized: index lenses keep every element full. `view` marks the
 * focus of one `slice`, which must be what is there when that focus ends.
 */
type VectorValue = { kind: 'vector'; items: Data[]; view?: symbol };
type MapValue = { kind: 'map'; table: OpenTable<Data, Data> };
type SetValue = { kind: 'set'; table: OpenTable<Data, Data> };
/** Text and its length in UTF-8 bytes. An append makes a new one, so nothing else sees it. */
type BuilderValue = { readonly kind: 'builder'; readonly text: string; readonly bytes: number };
export type ReferenceValue =
    | number
    /** An `Int` too large for a number to hold exactly; any other is reported as a number. */
    | bigint
    | boolean
    | string
    | null
    | ReferenceValue[]
    | Variant
    | FunctionValue
    | NativeValue;
export type Data =
    | CharValue
    | WordValue
    /** A `Float`, or a channel handle. */
    | number
    /** An `Int`, kept within 64 bits. */
    | bigint
    | boolean
    | string
    | null
    | Data[]
    | Variant
    | FunctionValue
    | NativeValue
    | VectorValue
    | MapValue
    | SetValue
    | BuilderValue
    | typeof EMPTY;
type Lens = {
    kind: 'lens';
    peek(): Data;
    replace(value: Data): Data;
    /** Ending a lens runs its producer's cleanup, which may block. */
    finish(): Run<void>;
    project(path: Step[]): Lens;
    /** It is only read, and may be of a shared value: replacing what it focuses is an error. */
    readOnly?: true;
    /**
     * The lens this one only forwards to, with nothing of its own to end. A reference to this
     * one refers to that instead, so passing a lens on in a loop does not build a chain.
     */
    forwards?: Lens;
};
export type Argument = Data | Lens;
/**
 * What code that threw gives instead of a result. By then it has done its unwinding, so each
 * caller only has to do its own and pass this on, up to a `try`.
 */
export type Raised = { kind: 'raised'; error: Data; origin?: string };
/** What a foreign operation may ask of its host beyond the evaluator's host options. */
export type ForeignOperationHost = { readonly stdout: (text: string) => void };
/**
 * A host implementation of one selected platform operation, keyed by its canonical definition
 * identity in `ReferenceOptions.foreign`. It may return its result directly, or return a generator
 * that runs on the evaluator's generator, so it can yield `input`, `key`, or an embedding-specific
 * `platform` request and receive the driver's reply. The evaluator stays platform-neutral: it only
 * supplies the operation's arguments and a host stdout channel, and interprets whatever value the
 * operation returns.
 */
export type ForeignOperation = (
    args: readonly Argument[],
    host: ForeignOperationHost,
) => Generator<HostRequest, Argument | Raised, unknown> | Argument | Raised;
/** Whether a foreign hook returned a generator (an iterator) rather than a plain result. */
function isForeignRun(value: unknown): value is Generator<HostRequest, Argument | Raised, unknown> {
    return (
        typeof value === 'object' &&
        value !== null &&
        typeof (value as { next?: unknown }).next === 'function' &&
        typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function'
    );
}
/**
 * A `LaminarThrow` from a foreign hook, in the evaluator's form: the case named by its tag with
 * its payload items. The adapter has already converted each payload to this engine's form.
 */
function raisedFrom(thrown: LaminarThrow): Raised {
    const { tag, items } = thrown.value as { tag: string; items: Data[] };
    return { kind: 'raised', error: construct(tag, items) };
}
/**
 * Run a generator hook so that a `LaminarThrow` raised inside it, at any yield, becomes the
 * `Raised` it names. Anything else propagates unchanged.
 */
function* catchingForeign(
    run: Generator<HostRequest, Argument | Raised, unknown>,
): Generator<HostRequest, Argument | Raised, unknown> {
    try {
        return yield* run;
    } catch (failure) {
        if (failure instanceof LaminarThrow) return raisedFrom(failure);
        throw failure;
    }
}
/** Raise a checked error by case name from a foreign operation, with its named payload fields. */
export function foreignError(name: string, fields: Readonly<Record<string, Data>>): Raised {
    const names = Object.keys(fields).sort();
    return {
        kind: 'raised',
        error: construct(name, [
            named(
                names.map((field) => fields[field]!),
                names,
            ),
        ]),
    };
}
type Frame = {
    places: Map<string, Lens>;
    values: Map<string, Argument>;
    /** Values that a `borrow-read` gave: the place they were read from still holds them. */
    borrowed: Set<string>;
    loans: Map<string, Lens>;
    /** Owned lenses this call was handed, by place, until it ends or moves them. */
    held: Map<string, Lens>;
    /** The dependencies the code running here can read. */
    needs: ReadonlyMap<string, Data>;
};
const frame = (): Frame => ({
    places: new Map(),
    values: new Map(),
    borrowed: new Set(),
    loans: new Map(),
    held: new Map(),
    needs: new Map(),
});
/**
 * What a hot session observes while a program runs. Active frames enter and leave by defining
 * unit; closures report their defining unit; produced value types are recorded against the
 * frame's defining unit. Optional everywhere: a plain run never calls it.
 */
export type LiveTracker = {
    /**
     * Enter a frame. The unit and its generation let a tracker record the version the code was
     * compiled against even when the live program has already been swapped.
     */
    enter(definition: string, unit?: IRUnit, generation?: ReadonlyMap<string, string>): void;
    leave(definition: string): void;
    closure(definition: string, unit?: IRUnit, generation?: ReadonlyMap<string, string>): void;
    type(scope: string, fingerprint: string): void;
};
/**
 * Resolve and register definitions through a table instead of the program's own map, and report
 * liveness. Absent, the evaluator behaves exactly as a plain run does.
 */
export type RuntimeLink = {
    table: DefinitionTable;
    /** Definitions of this program to evaluate and register; absent means every one. */
    definitions?: ReadonlySet<string>;
    /** Evaluate definitions only, not the program's expression units. */
    definitionsOnly?: boolean;
    live?: LiveTracker;
    /**
     * The program generation each unit was loaded with, so old code (a closure or expression
     * frame from an earlier load) resolves the fingerprints it was compiled against. A hot
     * session shares one across loads; a single run may omit it.
     */
    unitFingerprints?: WeakMap<IRUnit, ReadonlyMap<string, string>>;
};
/**
 * Evaluate the program's constants (`IRUnit.constant`) instead of running it, each once, in
 * program order, with a read of one (a `call` that names it) taking the value already found.
 * Nothing else runs: no expression units, and no host service, effect or task, so a native
 * that needs one stops the evaluation. A failure is a `ConstantDiagnostic` at the initializer.
 */
export type ConstantRun = {
    /** Instructions one constant may run, not counting those of the constants it reads. */
    maxSteps: number;
    /**
     * Receives a constant's value when it has one, readers' constants after their own, with the
     * origin of its initializer. Throwing a `ConstantDiagnostic` stops the evaluation.
     */
    settle(unit: IRUnit, value: Data, initializer: string, reads: ReadonlySet<string>): void;
    /**
     * The value of a constant already evaluated elsewhere, which is taken as it is instead of
     * running its initializer. `settle` is not called for it.
     */
    known?(definition: string): Data | undefined;
};
export type ReferenceOptions = {
    /** Evaluate constants only: see `ConstantRun`. */
    constants?: ConstantRun;
    /** Resolve and register definitions through a hot-reload table. */
    link?: RuntimeLink;
    /** In hot mode, yield a `poll` host request every this many instructions. */
    pollEvery?: number;
    /** Execution trace is useful for checking sequencing and diagnosing reference failures. */
    onStep?: (origin: string, operation: Instruction['op']) => void;
    /** Reporting metadata after a checked error's unwind; never changes its source payload. */
    onRaise?: (origin: string) => void;
    /** An unused affine environment is disposed; invocation transfers its captures instead. */
    onDisposeClosure?: () => void;
    /** Deterministic test guard, not a semantic recursion restriction. */
    maxSteps?: number;
    // The evaluator is platform-neutral, so it has no I/O of its own: using a missing
    // service is a runtime error. `node-host.ts` supplies them all under Node and Bun.
    /** Host stdout for `write`, `print` and `getInput` prompts. */
    stdout?: (text: string) => void;
    /** Host line input for `getInput`, without its newline. */
    stdin?: () => string;
    /** Host key input for `waitKey`: one byte as a string, or "" at a timeout or end of input. */
    key?: (milliseconds: number) => string;
    /** Seed for `random` (read as an unsigned integer); defaults to the clock. */
    seed?: number;
    /** Host file output for `writeFile` and `writeBytes`. */
    writeFileSync?: (name: string, contents: Uint8Array) => void;
    /** Host file input for `readBytes`. */
    readFileSync?: (name: string) => Uint8Array;
    /**
     * Host implementations of selected platform operations, by canonical definition identity.
     * Foreign operations are not runtime imports, so the evaluator can only run them when a
     * caller (a test host or embedding driver) supplies them here.
     */
    foreign?: ReadonlyMap<string, ForeignOperation>;
};

const emptyBuilder: BuilderValue = { kind: 'builder', text: '', bytes: 0 };

const nothing = function* (): Run<void> {};

/** Erased runtime values still carry array shape and constructor identity metadata. */
function hashValue(value: Data): StructuralHashValue {
    if (Array.isArray(value)) {
        const kind = lists.has(value) ? 'list' : fieldNames.has(value) ? 'record' : 'tuple';
        return { kind, items: value.map(hashValue) };
    }
    if (
        value === null ||
        typeof value === 'bigint' ||
        typeof value === 'boolean' ||
        typeof value === 'string'
    )
        return value;
    if (typeof value === 'object') {
        if (value.kind === 'char' || value.kind === 'word') return value;
        if (value.kind === 'variant')
            return {
                kind: 'variant',
                name: reportingName(value.name),
                items: value.items.map(hashValue),
            };
    }
    throw new BackendDiagnostic('reference-runtime', 'Expected a Hashable key');
}

/** A value as source would write it. */
const describe = (v: Data): string => {
    const marker = reportedMarker(v);
    if (marker) return marker;
    const all = (items: Data[]) => items.map(describe).join(', ');
    if (Array.isArray(v)) {
        if (lists.has(v)) return `[${all(v)}]`;
        const names = fieldNames.get(v);
        return names
            ? `{${v.map((item, i) => `${names[i]}: ${describe(item)}`).join(', ')}}`
            : `(${all(v)})`;
    }
    if (v && typeof v === 'object') {
        if (v.kind === 'vector') return `[:${all(v.items)}:]`;
        if (v.kind === 'map')
            return (
                'Map([' +
                [...v.table].map(({ key, value }) => describe([key, value])).join(', ') +
                '])'
            );
        if (v.kind === 'set') return 'Set([' + all([...v.table].map(({ key }) => key)) + '])';
        if (v.kind === 'builder') return `StringBuilder(${displayValue(v.text, true)})`;
        if (v.kind === 'variant')
            return v.items.length
                ? `${reportingName(v.name)}(${all(v.items)})`
                : reportingName(v.name);
        if (v.kind === 'char') return displayChar(String.fromCodePoint(v.code));
        if (v.kind === 'word') return String(v.value);
    }
    if (typeof v === 'number') return displayFloat(v);
    return displayValue(v, true);
};
const position = (v: Data[], step: Step): number =>
    typeof step === 'string' ? (fieldNames.get(v)?.indexOf(step) ?? -1) : step;
/** A nominal value over a record, which \`UNWRAP\`, or its position 0, steps into. */
const wraps = (v: Data, step: Step) =>
    (step === UNWRAP || step === 0) &&
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    v.kind === 'variant' &&
    v.items.length === 1
        ? v
        : undefined;

export type { HostRequest, HostReply } from './eval-tasks.ts';

/** A paused or running program. Pass `next` the answer to the request it last yielded. */
export type Execution = Generator<HostRequest, ReferenceValue, unknown>;

/** Run to completion, answering input requests immediately from `stdin` and `key`. */
export function executeTypedProgram(
    program: TypedProgram,
    options: ReferenceOptions = {},
): ReferenceValue {
    const execution = startTypedProgram(program, options);
    let step = execution.next();
    while (!step.done) {
        const request = step.value;
        // A hot session's safe point needs no host input; keep running.
        if (request.op === 'poll') {
            step = execution.next(undefined);
            continue;
        }
        const missing = (service: string): never => {
            throw new BackendDiagnostic(
                'reference-runtime',
                `The host does not provide \`${service}\``,
            );
        };
        if (request.op === 'platform') return missing(request.kind);
        if (request.op === 'input' ? !options.stdin : !options.key)
            missing(request.op === 'input' ? 'stdin' : 'key');
        let reply: HostReply;
        try {
            reply = request.op === 'input' ? options.stdin!() : options.key!(request.milliseconds);
        } catch (error) {
            reply = {
                kind: 'host-error',
                message: error instanceof Error ? error.message : String(error),
            };
        }
        step = execution.next(reply);
    }
    return step.value;
}

/**
 * Executes only typed IR. It does not call source inference, AST lowering, or the old evaluator.
 * Nothing runs until the first `next`. The program pauses at each input request, so a host that
 * cannot block can answer later; to stop a paused program, drop it.
 *
 * `program` is read as it runs, not copied, so the caller must not change it until the run is
 * over, nor while a closure that the run made can still be called.
 */
export function* startTypedProgram(
    program: TypedProgram,
    options: Omit<ReferenceOptions, 'stdin' | 'key'> = {},
): Execution {
    try {
        return yield* runTypedProgram(program, options);
    } catch (error) {
        // Not a language error: no `catch` in the program sees it.
        if (!isHostOutOfMemory(error)) throw error;
        throw new BackendDiagnostic('out-of-memory', `${outOfMemoryPrefix}evaluation`);
    }
}

function* runTypedProgram(
    program: TypedProgram,
    options: Omit<ReferenceOptions, 'stdin' | 'key'>,
): Execution {
    let rng = 0;
    // The evaluator writes nothing to the program. Verification runs a frozen copy, to prove it
    // without freezing what the caller holds. A linked run is always of a copy:
    // `unitFingerprints` is keyed by unit, and units are shared between the programs of a session.
    if (verifyIR || options.link) program = freezeChecked(structuredClone(program));
    // Validate the entire compilation unit before executing any effects.
    if (verifyIR) verifyTypedProgram(program);
    const descriptors = reportingDescriptors(program.nominalTypes);
    const mark = <T>(value: T, type: SemanticType): T =>
        markReported(value, reportingDescriptor(type, descriptors));
    const definitions = new Map<string, FunctionValue>();
    const valueTypes = new Map<
        IRUnit,
        Map<string, import('./frontend/elaborated.ts').SemanticFlow>
    >();
    const indexUnitTypes = (
        unit: IRUnit,
    ): Map<string, import('./frontend/elaborated.ts').SemanticFlow> => {
        const types = new Map<string, import('./frontend/elaborated.ts').SemanticFlow>();
        const index = (b: IRBlock): void =>
            b.instructions.forEach((i) => {
                if ('out' in i) types.set(i.out.id, i.out.type);
                if (i.op === 'try') types.set(i.caught.id, i.caught.type);
                if (i.op === 'loop' && i.each)
                    eachElements(i.each).forEach((e) => types.set(e.id, e.type));
                nestedBlocks(i).forEach(index);
            });
        index(unit.entry);
        unit.functions.forEach((f) => index(f.body));
        valueTypes.set(unit, types);
        return types;
    };
    for (const unit of program.units) indexUnitTypes(unit);
    // A closure registered by an earlier program carries that program's unit, which this run
    // did not index; its code still needs the call contracts its own instructions name.
    const typesFor = (unit: IRUnit) => valueTypes.get(unit) ?? indexUnitTypes(unit);
    const link = options.link;
    const live = link?.live;
    const pollEvery = options.pollEvery;
    // A `global` instance of a program definition resolves with that definition's own scheme
    // fingerprint, not the instantiated call type, so generic code shares one table entry.
    const definitionFingerprints = link ? programDefinitionFingerprints(program) : undefined;
    // Code from an earlier load (a closure, or a frame a path kept alive) must resolve the
    // fingerprints it was compiled against, so the generation is recorded per unit, not read
    // from whatever program a later run happens to execute inside.
    const unitFingerprints = link
        ? (link.unitFingerprints ??= new WeakMap<IRUnit, ReadonlyMap<string, string>>())
        : undefined;
    if (unitFingerprints && definitionFingerprints)
        for (const unit of program.units) unitFingerprints.set(unit, definitionFingerprints);
    const constants = options.constants;
    /**
     * The constants the program was finalized with (`finalize-constants.ts`), each decoded the
     * first time it is read and then kept for the whole run: every read of one is that value
     * itself, which nothing changes, and no initializer or builder runs for it.
     */
    // A hot session keeps each generation's code on that generation's definitions, so its reads
    // run the builder that the closure was made with, as they run any definition.
    const pool =
        constants || link
            ? undefined
            : program.constants && new Map(program.constants.map((e) => [e.definition, e]));
    const permanent = new Map<string, Data>();
    /**
     * Mark each opaque value in a decoded constant. A value that runs is marked as the instruction
     * that made it finishes, but no instruction made these. It comes before they are frozen, which
     * they are under verification.
     */
    const markConstant = (value: Data, type: SemanticType): void => {
        const each = (items: readonly Data[], typeAt: (n: number) => SemanticType | undefined) =>
            items.forEach((item, n) => {
                const held = typeAt(n);
                if (held) markConstant(item, held);
            });
        if (!value || typeof value !== 'object') return;
        mark(value, type);
        if (Array.isArray(value)) {
            if (type.tag === 'tuple') each(value, (n) => type.items[n]);
            else if (type.tag === 'con') each(value, () => type.args[0]);
            else if (type.tag === 'record') {
                const names = fieldNames.get(value) ?? [];
                each(value, (n) => type.fields.find((f) => f.name === names[n])?.type);
            }
        } else if (value.kind === 'vector') {
            if (type.tag === 'con') each(value.items, () => type.args[0]);
        } else if (value.kind === 'variant') {
            if (type.tag === 'con') {
                const payload = nominalCase(program.imports, type, value.name);
                each(value.items, (n) => payload?.[n]);
            } else if (type.tag === 'union' && type.row.tag === 'record') {
                const payload = type.row.fields.find((f) => f.name === value.name)?.type;
                if (payload?.tag === 'tuple') each(value.items, (n) => payload.items[n]);
            }
        }
    };
    const permanentValue = (definition: string): Data | undefined => {
        let value = permanent.get(definition);
        if (value === undefined) {
            const kept = pool?.get(definition);
            if (!kept) return undefined;
            // Every read shares it. Under verification it is frozen, so that a write through any
            // alias is a fault here rather than a changed constant.
            value = decodeConstant(kept.value);
            if (descriptors.size) markConstant(value, kept.type);
            freezeChecked(value);
            permanent.set(definition, value);
        }
        return value;
    };
    let sincePoll = 0;
    let steps = 0;
    const error = (message: string, origin?: string): never => {
        throw new BackendDiagnostic('reference-runtime', message, origin);
    };
    /** A constant reached a platform operation, which has nothing to run on at compile time. */
    const failHost = (definition: string, origin: string): never => {
        throw new BackendDiagnostic(
            'constant-host',
            `the initializer uses \`${constantName(definition)}\`, which is not available at compile time`,
            origin,
        );
    };
    const host = <K extends 'stdout' | 'writeFileSync' | 'readFileSync'>(
        service: K,
    ): NonNullable<ReferenceOptions[K]> =>
        options[service] ?? error(`The host does not provide \`${service}\``);
    const isLens = (v: Argument): v is Lens =>
        !!v && typeof v === 'object' && !Array.isArray(v) && 'kind' in v && v.kind === 'lens';
    const data = (v: Argument): Data => (isLens(v) ? error('Expected an owned value') : v);
    const lens = (v: Argument): Lens => (isLens(v) ? v : error('Expected a lens'));
    /**
     * Values found to have no empty place in them. Emptying a place copies what holds it
     * (`setPath`), so they stay that way, and a value built up in steps is not walked again at
     * each one.
     */
    const known = new WeakSet<object>();
    const full = (v: Data): boolean => {
        if (v === EMPTY) return false;
        if (!v || typeof v !== 'object') return true;
        const items = Array.isArray(v) ? v : v.kind === 'variant' ? v.items : undefined;
        if (!items || known.has(v)) return true;
        if (!items.every(full)) return false;
        known.add(v);
        return true;
    };
    const owned = (v: Data): Data => (full(v) ? v : error('Read from an empty place'));
    const logical = (v: Data): Data =>
        v === EMPTY
            ? null
            : Array.isArray(v)
              ? mapItems(v, logical)
              : v && typeof v === 'object' && v.kind === 'variant'
                ? { ...v, items: v.items.map(logical) }
                : v;
    const take = (f: Frame, id: string): Argument => {
        if (!f.values.has(id)) return error(`Temporary ${id} is unavailable`);
        const v = f.values.get(id)!;
        f.values.delete(id);
        return v;
    };
    const getPath = (v: Data, path: Step[]): Data => {
        if (!path.length) return v;
        const wrapper = wraps(v, path[0]!);
        if (wrapper) return getPath(wrapper.items[0]!, path.slice(1));
        const at = Array.isArray(v) ? position(v, path[0]!) : -1;
        if (!Array.isArray(v) || at < 0 || at >= v.length)
            return error('Projection into missing tuple storage');
        return getPath(v[at]!, path.slice(1));
    };
    const setPath = (v: Data, path: Step[], replacement: Data): Data => {
        if (!path.length) return replacement;
        const wrapper = wraps(v, path[0]!);
        if (wrapper)
            return { ...wrapper, items: [setPath(wrapper.items[0]!, path.slice(1), replacement)] };
        const at = Array.isArray(v) ? position(v, path[0]!) : -1;
        if (!Array.isArray(v) || at < 0 || at >= v.length)
            return error('Update of missing tuple storage');
        return mapItems(v, (item, i) =>
            i === at ? setPath(item, path.slice(1), replacement) : item,
        );
    };
    const view = (
        peek: () => Data,
        replace: (v: Data) => Data,
        finish: () => Run<void> = nothing,
    ): Lens => {
        const result: Lens = {
            kind: 'lens',
            peek,
            replace,
            finish,
            project(path) {
                if (!path.length) return result;
                return view(
                    () => getPath(peek(), path),
                    (value) => {
                        const previous = peek(),
                            old = getPath(previous, path);
                        replace(setPath(previous, path, value));
                        return old;
                    },
                    finish,
                );
            },
        };
        return result;
    };
    /**
     * `lens`, only to be read. A lens of a shared value is one, and so is any that a parameter
     * written `~A` takes: whatever builds a view of it, nothing puts anything back through it.
     */
    const reading = (lens: Lens): Lens => {
        if (lens.readOnly) return lens;
        const result: Lens = {
            kind: 'lens',
            readOnly: true,
            peek: () => lens.peek(),
            replace: () => error('A read-only lens was written'),
            finish: lens.finish,
            project: (path) => (path.length ? reading(lens.project(path)) : result),
        };
        return result;
    };
    /** `lens`, only to be read if it is built from `parts` that are. */
    const readingLike = (lens: Lens, ...parts: Lens[]): Lens =>
        parts.some((part) => part.readOnly) ? reading(lens) : lens;
    const cell = (initial: Data): Lens => {
        let value = initial;
        return view(
            () => value,
            (next) => {
                const old = value;
                value = next;
                return old;
            },
        );
    };
    const scoped = (inner: Lens, close: () => Run<void>): Lens => {
        let finished = false;
        return readingLike(
            view(
                () => inner.peek(),
                (v) => inner.replace(v),
                function* () {
                    if (finished) return error('Restoration executed twice');
                    finished = true;
                    yield* enter(inner.finish());
                    yield* enter(close());
                },
            ),
            inner,
        );
    };
    const reference = (f: Frame, r: SlotRef): Lens => {
        const place = f.places.get(r.place) ?? error(`Unknown or retired place ${r.place}`);
        const base = place.forwards ?? place;
        // References into a borrowed parameter do not own the caller's cleanup continuation.
        const whole = readingLike(
            view(
                () => base.peek(),
                (v) => base.replace(v),
            ),
            base,
        );
        whole.forwards = base;
        return whole.project(pathNames(r.path));
    };
    const move = (v: Lens): Data => {
        const old = owned(v.peek());
        v.replace(EMPTY);
        return old;
    };
    const tupleLens = (items: Lens[]): Lens =>
        view(
            () => (items.length ? items.map((v) => v.peek()) : null),
            (value) => {
                if (!items.length) {
                    if (value !== EMPTY && value !== null) error('Invalid unit lens replacement');
                    return null;
                }
                if (value !== EMPTY && (!Array.isArray(value) || value.length !== items.length))
                    error('Tuple lens arity mismatch');
                return items.map((v, i) =>
                    v.replace(value === EMPTY ? EMPTY : (value as Data[])[i]),
                );
            },
            function* () {
                for (const item of [...items].reverse()) yield* enter(item.finish());
            },
        );
    /**
     * A lens on each element of the list that `whole` is of. A list is an array here, so what is
     * written goes into one copy of it, which each pass puts back as it ends its lens.
     */
    const listElements = function* (whole: Lens): Generator<Lens, void> {
        const before = owned(whole.peek());
        if (!Array.isArray(before)) return error('Expected a list');
        const items = whole.readOnly ? before : list([...before]);
        for (let at = 0; at < items.length; at++) {
            let written = false;
            yield readingLike(
                view(
                    () => items[at]!,
                    (value) => {
                        const old = items[at]!;
                        items[at] = value;
                        written = true;
                        return old;
                    },
                    function* () {
                        if (written) whole.replace(items);
                    },
                ),
                whole,
            );
        }
    };
    /**
     * What each pass over a table is given: the occupied slots, by number. The table is found
     * once, as the loop starts, and the loop's loan keeps its slots where they are.
     */
    const tableSlots = function* (
        each: LoopEach & { kind: 'table' },
        whole: Lens,
    ): Generator<[string, Argument][], void> {
        const found = owned(whole.peek());
        if (
            !found ||
            typeof found !== 'object' ||
            Array.isArray(found) ||
            (found.kind !== 'map' && found.kind !== 'set')
        )
            return error('Expected a map or a set');
        const { table } = found;
        const { key, value, take } = each;
        for (let at = 0; at < table.capacity; at++) {
            if (!table.at(at)) continue;
            const given: [string, Argument][] = [];
            if (take) {
                const slot = table.take(at);
                if (key) given.push([key.id, slot.key]);
                if (value) given.push([value.id, slot.value]);
            } else {
                if (key) {
                    const held = view(
                        () => table.at(at)!.key,
                        () => error('A key of a table was written'),
                    );
                    given.push([key.id, reading(held)]);
                }
                if (value) {
                    const held = view(
                        () => table.at(at)!.value,
                        (next) => table.setValue(at, next),
                    );
                    given.push([value.id, readingLike(held, whole)]);
                }
            }
            yield given;
        }
    };
    /** What a `loop` with `each` gives each pass, by the temporary it is. */
    const passes = function* (each: LoopEach, whole: Lens): Generator<[string, Argument][], void> {
        if (each.kind === 'table') yield* tableSlots(each, whole);
        else for (const element of listElements(whole)) yield [[each.element.id, element]];
    };
    const constructorParts = (name: string, v: Data): Data[] => {
        if (name === 'nil' && Array.isArray(v) && !v.length) return [];
        if (name === 'cons' && Array.isArray(v) && v.length) return [v[0], list(v.slice(1))];
        if (
            v &&
            typeof v === 'object' &&
            !Array.isArray(v) &&
            v.kind === 'variant' &&
            v.name === name
        )
            return v.items;
        return error('Constructor lens tag mismatch');
    };
    /** A tag plus one lens per field. It has no storage of its own: reading builds the value
     * from the fields, and replacing routes each field of a value with the same tag back. */
    const constructorLens = (name: string, items: Lens[], type: SemanticType): Lens =>
        view(
            () =>
                mark(
                    construct(
                        name,
                        items.map((v) => v.peek()),
                    ),
                    type,
                ),
            (value) => {
                if (value === EMPTY)
                    return mark(
                        construct(
                            name,
                            items.map((v) => v.replace(EMPTY)),
                        ),
                        type,
                    );
                const parts = constructorParts(name, value);
                if (parts.length !== items.length) error('Constructor lens arity mismatch');
                return mark(
                    construct(
                        name,
                        items.map((v, i) => v.replace(parts[i])),
                    ),
                    type,
                );
            },
            function* () {
                for (const item of [...items].reverse()) yield* enter(item.finish());
            },
        );
    const dispose = (v: Data): void => {
        if (Array.isArray(v)) v.forEach(dispose);
        else if (v && typeof v === 'object') {
            if (v.kind === 'variant' || v.kind === 'vector') v.items.forEach(dispose);
            else if (v.kind === 'map' || v.kind === 'set') disposeEntries(v.table);
            else if (v.kind === 'function' && !v.reusable) {
                if (v.used) return error('Closure disposed or invoked twice');
                if (v.lenses.size) return error('Dropped a closure that holds an owned lens');
                v.used = true;
                v.captures.forEach(dispose);
                v.captures.clear();
                options.onDisposeClosure?.();
            }
        }
    };
    const disposeEntries = (table: OpenTable<Data, Data>): void => {
        for (const { key, value } of table) {
            dispose(key);
            dispose(value);
        }
    };
    const patternParts = (p: IRPattern, v: Data): Data[] => {
        if (p.kind === 'tuple')
            return p.items.length === 0 && v === null
                ? []
                : Array.isArray(v)
                  ? v
                  : error('Tuple pattern shape mismatch');
        if (p.kind === 'record') {
            if (!Array.isArray(v)) return error('Record pattern shape mismatch');
            const at = (name: string) => {
                const i = position(v, name);
                return i < 0 ? error('Record pattern names a missing field') : i;
            };
            const taken = new Set(p.fields.map((f) => at(f.name)));
            const names = fieldNames.get(v)!;
            const others = names.map((_, i) => i).filter((i) => !taken.has(i));
            // Without `rest`, the other fields are dropped one at a time.
            const unnamed = p.rest
                ? [
                      named(
                          others.map((i) => v[i]!),
                          others.map((i) => names[i]!),
                      ),
                  ]
                : others.map((i) => v[i]!);
            return [...p.fields.map((f) => v[at(f.name)]!), ...unnamed];
        }
        if (p.kind === 'constructor' || p.kind === 'variant') {
            if (p.name === 'nil') return [];
            if (p.name === 'cons' && Array.isArray(v) && v.length) {
                const rest = list(v.slice(1));
                if (known.has(v)) known.add(rest);
                return [v[0], rest];
            }
            if (
                v &&
                typeof v === 'object' &&
                !Array.isArray(v) &&
                v.kind === 'variant' &&
                v.name === p.name
            )
                return v.items;
        }
        return error('Constructor pattern shape mismatch');
    };
    const matches = (p: IRPattern, v: Data): boolean => {
        switch (p.kind) {
            case 'bind':
            case 'drop':
            case 'others':
                return true;
            case 'literal':
                return typeof p.value === 'object'
                    ? equal(decodeLiteral(p.value), v)
                    : p.value === v;
            case 'tuple':
                return (
                    (p.items.length === 0 && v === null) ||
                    (Array.isArray(v) &&
                        v.length === p.items.length &&
                        p.items.every((q, i) => matches(q, v[i])))
                );
            case 'record':
                return (
                    Array.isArray(v) &&
                    p.fields.every((f) => matches(f.pattern, v[position(v, f.name)]!))
                );
            case 'variant':
            case 'constructor': {
                if (p.name === 'nil') return Array.isArray(v) && !v.length;
                if (p.name === 'cons')
                    return (
                        Array.isArray(v) &&
                        !!v.length &&
                        matches(p.items[0], v[0]) &&
                        // Whatever the rest is, most patterns take it, so it need not be made.
                        (['bind', 'drop'].includes(p.items[1].kind) ||
                            matches(p.items[1], list(v.slice(1))))
                    );
                return (
                    !!v &&
                    typeof v === 'object' &&
                    !Array.isArray(v) &&
                    v.kind === 'variant' &&
                    v.name === p.name &&
                    v.items.length === p.items.length &&
                    p.items.every((q, i) => matches(q, v.items[i]))
                );
            }
        }
    };
    /** `borrowed`: something else holds `v`, so nothing here disposes the parts left unnamed. */
    const bind = (f: Frame, p: IRPattern, v: Data, borrowed = false): void => {
        switch (p.kind) {
            case 'bind':
                f.places.set(p.slot.place, cell(v));
                return;
            // A value is a label and what it holds, whatever type it has.
            case 'others':
                bind(f, p.inner, v, borrowed);
                return;
            case 'drop':
            case 'literal':
                if (!borrowed) dispose(v);
                return;
            case 'tuple':
            case 'constructor':
            case 'variant': {
                if (!p.items.length) {
                    if (!borrowed) dispose(v);
                    return;
                }
                const parts = patternParts(p, v);
                p.items.forEach((q, i) => bind(f, q, parts[i], borrowed));
                return;
            }
            case 'record': {
                const parts = patternParts(p, v),
                    items = subpatterns(p);
                items.forEach((q, i) => bind(f, q, parts[i]!, borrowed));
                if (!borrowed) parts.slice(items.length).forEach(dispose);
                return;
            }
        }
    };
    /** What a focus arm borrows of a value its pattern matched; see `focusViewType`. */
    const viewOf = (p: IRPattern, v: Data): Data => {
        switch (p.kind) {
            case 'bind':
            case 'drop':
            case 'others':
                return v;
            case 'literal':
                return null;
            case 'record': {
                const parts = patternParts(p, v);
                const items = p.fields.map((f, n) => viewOf(f.pattern, parts[n]!));
                return items.length ? items : null;
            }
            default: {
                if (!p.items.length) return null;
                const parts = patternParts(p, v);
                const items = p.items.map((q, n) => viewOf(q, parts[n]!));
                return p.kind !== 'tuple' && items.length === 1 ? items[0]! : items;
            }
        }
    };
    /** The value a focus puts back: `viewOf` run backwards, through the written pattern. */
    const rebuild = (p: IRPattern, v: Data): Data => {
        const part = (n: number): Data => (v as Data[])[n]!;
        switch (p.kind) {
            case 'bind':
            case 'drop':
            case 'others':
                return v;
            case 'literal':
                return p.value && typeof p.value === 'object' ? decodeLiteral(p.value) : p.value;
            case 'record':
                return named(
                    p.fields.map((f, n) => rebuild(f.pattern, part(n))),
                    p.fields.map((f) => f.name),
                );
            case 'tuple':
                return p.items.length ? p.items.map((q, n) => rebuild(q, part(n))) : null;
            default:
                return mark(
                    construct(
                        p.name,
                        p.items.length === 1
                            ? [rebuild(p.items[0]!, v)]
                            : p.items.map((q, n) => rebuild(q, part(n))),
                    ),
                    p.type,
                );
        }
    };
    /** The parts of `v` that `p` binds, each with the slot it binds. */
    const boundParts = (p: IRPattern, v: Data): { slot: SlotRef; part: Data }[] => {
        if (p.kind === 'bind') return [{ slot: p.slot, part: v }];
        if (p.kind === 'record') {
            const parts = patternParts(p, v);
            return p.fields.flatMap((f, n) => boundParts(f.pattern, parts[n]!));
        }
        if (!('items' in p) || !p.items.length) return [];
        const parts = patternParts(p, v);
        return p.items.flatMap((q, n) => boundParts(q, parts[n]!));
    };
    /** What a focus arm of several patterns borrows of what `p` matched: the parts that all name. */
    const sharedView = (p: IRPattern, v: Data): Data => {
        const parts = boundParts(p, v);
        if (parts.length === 1 && !parts[0]!.slot.path.length) return parts[0]!.part;
        const items: Data[] = [];
        for (const { slot, part } of parts) items[slot.path[0] as number] = part;
        return items.length ? items : null;
    };
    /**
     * What such an arm puts back: `matched` with each part that `p`, the written form of the pattern
     * that matched it, binds taken from the view. The rest of `matched` was never lent, so it goes
     * back as it was.
     */
    const rebuildAround = (p: IRPattern, matched: Data, view: Data): Data => {
        const parts = (items: IRPattern[]) => {
            const held = patternParts(p, matched);
            return items.map((q, n) => rebuildAround(q, held[n]!, view));
        };
        switch (p.kind) {
            case 'bind':
                return p.slot.path.length ? (view as Data[])[p.slot.path[0] as number]! : view;
            case 'record':
                return named(
                    parts(p.fields.map((f) => f.pattern)),
                    p.fields.map((f) => f.name),
                );
            case 'tuple':
                return p.items.length ? parts(p.items) : null;
            case 'constructor':
            case 'variant':
                return mark(construct(p.name, p.items.length ? parts(p.items) : []), p.type);
            default:
                return matched;
        }
    };
    /** Only ending a lens runs program code; everything else a cleanup does is immediate. */
    const ends = (action: Cleanup) => action.kind === 'release' || action.kind === 'end';
    /** Run `actions`, through the scheduler when one of them ends a lens. */
    const cleanup = (f: Frame, actions: Cleanup[]): Run<void> | undefined => {
        if (actions.some(ends)) return cleanupLenses(f, actions);
        actions.forEach((action) => discard(f, action));
        return undefined;
    };
    const discard = (f: Frame, action: Cleanup): void => {
        if (action.kind !== 'restored' && action.kind !== 'drop-place')
            return error('A lens can only end on the scheduler');
        const v = reference(f, action.slot);
        if (action.kind === 'restored') owned(v.peek());
        else dispose(v.replace(EMPTY));
    };
    const cleanupLenses = function* (f: Frame, actions: Cleanup[]): Run<void> {
        for (const action of actions) {
            if (action.kind === 'release') {
                const borrowed = f.loans.get(action.loan) ?? error('Missing lexical loan');
                owned(borrowed.peek());
                yield* enter(borrowed.finish());
                f.loans.delete(action.loan);
            } else if (action.kind === 'end') {
                const owner = f.held.get(action.slot.place) ?? error('No owned lens to end');
                owned(owner.peek());
                f.held.delete(action.slot.place);
                yield* enter(owner.finish());
            } else discard(f, action);
        }
    };
    const materialize = (v: Data, t: SemanticType): Data => {
        if (v === EMPTY)
            return t.tag === 'tuple' && t.items.length === 0
                ? null
                : error('Non-unit empty input to a call');
        if (t.tag === 'tuple' && t.items.length && Array.isArray(v))
            return mapItems(v, (x, i) => materialize(x, t.items[i]!));
        // Records are stored as the tuple of their name-sorted fields.
        // An open record's type does not list every field the value holds.
        if (t.tag === 'record' && Array.isArray(v))
            return mapItems(v, (x, i) => {
                const field = t.fields.find((f) => f.name === fieldNames.get(v)?.[i]);
                return field ? materialize(x, field.type) : x;
            });
        return v;
    };
    const copy = (v: Data): Data => {
        if (Array.isArray(v)) return mapItems(v, copy);
        if (v && typeof v === 'object') {
            if (v.kind === 'variant') return { ...v, items: v.items.map(copy) };
            // A copy of a view is a vector of its own.
            if (v.kind === 'vector') return { kind: 'vector', items: v.items.map(copy) };
            if (v.kind === 'map' || v.kind === 'set')
                return { kind: v.kind, table: v.table.copy(copy, copy) };
            if (v.kind === 'char' || v.kind === 'word' || v.kind === 'builder') return v;
            // An import holds nothing.
            if (v.kind === 'native') return v;
            // A closure is consumed by its call, so each copy owns its own captures. A reusable
            // definition has none to consume.
            if (v.kind === 'function' && !v.lenses.size)
                return v.reusable
                    ? v
                    : {
                          ...v,
                          captures: new Map([...v.captures].map(([k, c]) => [k, copy(c)])),
                          used: false,
                      };
            throw new BackendDiagnostic(
                'unsupported-reference-dup',
                'Duplication of this value is not supported',
            );
        }
        return v;
    };
    /** Channels by handle, numbered from 1 as the Go runtime numbers them. */
    const channels = new Map<number, Channel>();
    /** Tasks by handle. */
    const tasks = new Map<number, Task>();
    let lastTask = 0;
    const taskAt = (handle: Data): Task =>
        tasks.get(handle as number) ?? error('not a task handle');
    const channelAt = (handle: Data): Channel =>
        channels.get(handle as number) ?? error('not a channel handle');
    const vector = (v: Data): VectorValue =>
        v && typeof v === 'object' && !Array.isArray(v) && v.kind === 'vector'
            ? v
            : error('Expected a vector');
    const hashTable = (
        argument: Argument,
        kind: 'map' | 'set',
        writable = false,
    ): OpenTable<Data, Data> => {
        const focus = lens(argument);
        if (writable && focus.readOnly) return error('A read-only lens was written');
        const value = owned(focus.peek());
        if (value && typeof value === 'object' && !Array.isArray(value) && value.kind === kind)
            return value.table;
        return error('Expected a ' + kind);
    };
    const builder = (v: Data): BuilderValue =>
        v && typeof v === 'object' && !Array.isArray(v) && v.kind === 'builder'
            ? v
            : error('Expected a string builder');
    /** Put a builder with this text where the focused one was, which is returned. */
    const updateBuilder = (argument: Argument, next: (old: BuilderValue) => BuilderValue) => {
        const focus = lens(argument);
        if (focus.readOnly) return error('A read-only lens was written');
        const old = builder(owned(focus.peek()));
        focus.replace(next(old));
        return old;
    };
    /** The natives that may have to wait for another task or for the host. */
    const ioFailure = (operation: string, resource: string, failure: unknown): Raised => ({
        kind: 'raised',
        error: construct('IoError', [
            named(
                [failure instanceof Error ? failure.message : String(failure), operation, resource],
                ['message', 'operation', 'resource'],
            ),
        ]),
    });
    const hostCall = <T>(operation: string, resource: string, call: () => T): T | Raised => {
        try {
            return call();
        } catch (failure) {
            if (failure instanceof BackendDiagnostic) throw failure;
            return ioFailure(operation, resource, failure);
        }
    };
    const interruptions = new Map<string, boolean>();
    /** Whether a cancelled task is told before the platform operation `of`, which may wait. */
    const interruptible = ({
        definition,
        type,
    }: {
        definition: string;
        type: SemanticType;
    }): boolean => {
        const known = interruptions.get(definition);
        if (known !== undefined) return known;
        const found = mayWait(type) && !keepsArgument(program, type);
        interruptions.set(definition, found);
        return found;
    };
    /** The natives that ask something of the scheduler. */
    const waits = new Set([
        ...['taskStart', 'taskWait', 'taskWaitAll', 'taskEnd'],
        ...['chanSend', 'chanSendLinear', 'chanRecv', 'sleep', 'getInput', 'waitKey'],
    ]);
    /** What a wait gave, which for a cancelled task is to throw the reserved case. */
    const waited = (given: unknown): Data | Raised =>
        given === INTERRUPTED
            ? { kind: 'raised', error: construct(CANCELLED, [true]) }
            : ((given ?? null) as Data);
    /** Whether a native needs nothing of the host and has the same result every time. */
    const hostless = (name: string): boolean => {
        const found = nativeSemantics(nativeDefinition(name));
        return !!found && !found.hostIo && !found.suspends && name !== 'heapsize';
    };
    /** What a started task does. All it can throw is that it was cancelled, which gives nothing. */
    const work = function* (called: ReturnType<typeof invoke>): Run<Data | undefined> {
        const returned = 'run' in called ? yield* enter(called.run) : called.value;
        if (!isRaised(returned)) return owned(data(returned));
        const { error: thrown } = returned;
        return thrown === null || typeof thrown !== 'object' || !('name' in thrown)
            ? error('A task threw no case')
            : thrown.name === CANCELLED
              ? undefined
              : error(`A task threw ${describe(thrown)}`);
    };
    const wait = function* (
        name: string,
        args: Argument[],
        needs: ReadonlyMap<string, Data>,
    ): Run<Argument | Raised> {
        const number = (n: number) => data(args[n]) as number;
        const milliseconds = () => Number(data(args[0]) as bigint);
        switch (name) {
            case 'taskStart': {
                // The function is read here, on the task that starts it, and its call runs on its
                // own. It gets its own copy of what it can read.
                const supplied = new Map<string, Data>(
                    [...needs].map(([name, v]) => [name, copy(v)]),
                );
                const run = work(invoke(data(args[0]!), [], supplied));
                const handle = ++lastTask;
                tasks.set(handle, (yield { op: 'start', run }) as Task);
                return handle;
            }
            case 'taskWait': {
                const tasks = (data(args[0]!) as Data[]).map(taskAt);
                const taken = yield { op: 'wait', tasks };
                if (taken === INTERRUPTED) return waited(taken);
                const { at, result } = taken as Taken;
                return [BigInt(at), result as Data];
            }
            case 'taskWaitAll': {
                const tasks = (data(args[0]!) as Data[]).map(taskAt);
                const failed = yield { op: 'waitAll', tasks };
                return failed === INTERRUPTED ? waited(failed) : BigInt(failed as number);
            }
            case 'taskEnd': {
                const left = (yield { op: 'end', task: taskAt(number(0)) }) as Data | undefined;
                tasks.delete(number(0));
                if (left !== undefined) dispose(left);
                return null;
            }
            case 'chanSend': {
                const value = owned(data(args[1]!));
                return waited(yield { op: 'send', channel: channelAt(number(0)), value });
            }
            case 'chanSendLinear': {
                const value = owned(data(args[1]!));
                yield { op: 'send', channel: channelAt(number(0)), value, keeps: true };
                return null;
            }
            case 'chanRecv':
                return waited(yield { op: 'receive', channel: channelAt(number(0)) });
            case 'getInput': {
                const stdout = host('stdout');
                const printed = hostCall(name, 'stdout', () => stdout(data(args[0]!) as string));
                if (printed && isRaised(printed)) return printed;
                const reply = (yield { op: 'input' }) as HostReply;
                return typeof reply === 'string'
                    ? reply
                    : {
                          kind: 'raised',
                          error: construct('IoError', [
                              named(
                                  [reply.message, name, 'stdin'],
                                  ['message', 'operation', 'resource'],
                              ),
                          ]),
                      };
            }
            case 'waitKey': {
                const reply = (yield { op: 'key', milliseconds: milliseconds() }) as HostReply;
                return typeof reply === 'string'
                    ? reply
                    : {
                          kind: 'raised',
                          error: construct('IoError', [
                              named(
                                  [reply.message, name, 'stdin'],
                                  ['message', 'operation', 'resource'],
                              ),
                          ]),
                      };
            }
            default:
                return waited(yield { op: 'sleep', milliseconds: milliseconds() });
        }
    };
    /**
     * Call a function value. A closure, or a native that waits, gives code to run on the
     * scheduler; any other native has run by the time this returns.
     */
    const invoke = (
        callee: Data,
        args: Argument[],
        needs: ReadonlyMap<string, Data>,
        /** Whether the task has just been asked if it is cancelled: see `hosted`. */
        told = false,
    ): { run: Run<Argument | Raised> } | { value: Argument | Raised } => {
        if (
            !callee ||
            typeof callee !== 'object' ||
            Array.isArray(callee) ||
            (callee.kind !== 'function' && callee.kind !== 'native')
        )
            return error('Calling a non-function');
        if (callee.kind === 'function')
            return { run: call(callee, args, callee.supplied ?? needs) };
        if (callee.foreign) {
            if (callee.interruptible && !told) return { run: hosted(callee, args, needs) };
            let result: ReturnType<ForeignOperation>;
            try {
                result = callee.foreign(args, {
                    get stdout() {
                        return host('stdout');
                    },
                });
            } catch (failure) {
                if (failure instanceof LaminarThrow) return { value: raisedFrom(failure) };
                throw failure;
            }
            // A synchronous hook gives its result now; a generator hook runs on the evaluator,
            // and a throw from it, at any step, is caught where the call was made.
            return isForeignRun(result) ? { run: catchingForeign(result) } : { value: result };
        }
        if (constants && !hostless(callee.name))
            throw new BackendDiagnostic(
                'constant-host',
                `the initializer uses \`${callee.name}\`, which needs the host`,
            );
        if (waits.has(callee.name)) return { run: wait(callee.name, args, needs) };
        const raised = (label: string, payload: Data[] = []): { value: Raised } => ({
            value: { kind: 'raised', error: construct(label, payload) },
        });
        const first = args[0] === undefined || isLens(args[0]) ? null : data(args[0]);
        const second = args[1] === undefined || isLens(args[1]) ? null : data(args[1]);
        const word = (v: Data): bigint | undefined =>
            v && typeof v === 'object' && !Array.isArray(v) && v.kind === 'word'
                ? v.value
                : undefined;
        const failed = scalarFailure(callee.name, (n) => (n ? second : first));
        if (failed) return raised(failed.label, failed.payload as Data[]);
        if (callee.name === 'random' && ((first as bigint) < 1n || (first as bigint) >= 2n ** 32n))
            return raised('InvalidRandomBound', [first]);
        if (callee.name === 'panic') return raised('Panic', [owned(first)]);
        if (callee.name === 'array' && (first as bigint) < 0n) {
            dispose(second);
            return raised('InvalidArrayLength', [first]);
        }
        // A reference vector stores host references (one eight-byte logical slot per
        // element). Payload copies and process-wide OOM remain separate accounting.
        if (
            callee.name === 'array' &&
            ((first as bigint) > BigInt(maxCollectionLength) ||
                (first as bigint) > BigInt(Math.floor(maxCollectionBytes / 8)))
        ) {
            dispose(second);
            return raised('ResourceLimit', [arrayResourceMessage]);
        }
        if (callee.name === '[]' || callee.name === 'swapElements') {
            const lensAt = callee.name === '[]' ? 1 : 0;
            const parent = lens(args[lensAt]!);
            const length = BigInt(vector(parent.peek()).items.length);
            const indexes = (callee.name === '[]' ? [first] : [args[1], args[2]]) as Data[];
            for (const index of indexes)
                if ((index as bigint) < 0n || (index as bigint) >= length)
                    return raised('IndexOutOfBounds', [
                        named([index, length], ['index', 'length']),
                    ]);
        }
        if (callee.name === 'slice') {
            const length = BigInt(vector(lens(args[0]!).peek()).items.length);
            const start = data(args[1]),
                end = data(args[2]);
            if (
                (start as bigint) < 0n ||
                (end as bigint) < (start as bigint) ||
                (end as bigint) > length
            )
                return raised('InvalidSlice', [
                    named([end, length, start], ['end', 'length', 'start']),
                ]);
        }
        if (callee.name === 'assert')
            return first ? { value: null } : raised('AssertionFailed', ['The condition is false']);
        if (callee.name === 'assertEqual') {
            const same = equal(first, second);
            const message = same
                ? ''
                : assertEqualText.actual +
                  describe(first) +
                  assertEqualText.expected +
                  describe(second);
            dispose(first);
            dispose(second);
            return same ? { value: null } : raised('AssertionFailed', [message]);
        }
        if (callee.name === 'print' || callee.name === 'write') {
            const stdout = host('stdout');
            const printed = hostCall(callee.name, 'stdout', () => {
                stdout(String(first) + (callee.name === 'print' ? '\n' : ''));
                return null;
            });
            return { value: printed };
        }
        if (callee.name === 'writeFile' || callee.name === 'writeBytes') {
            const write = host('writeFileSync');
            const items = vector(
                callee.name === 'writeFile' ? owned(second) : lens(args[1]!).peek(),
            ).items;
            if (callee.name === 'writeFile') {
                const bad = items.findIndex(
                    (item) => (item as bigint) < 0n || (item as bigint) >= 256n,
                );
                if (bad >= 0) {
                    const value = items[bad]!;
                    dispose(second);
                    return raised('InvalidByte', [named([BigInt(bad), value], ['index', 'value'])]);
                }
            }
            const bytes = Uint8Array.from(
                items.map((item) => Number(callee.name === 'writeFile' ? item : word(item))),
            );
            const written = hostCall(callee.name, first as string, () => {
                write(first as string, bytes);
                return null;
            });
            if (callee.name === 'writeFile') dispose(second);
            return { value: written };
        }
        if (callee.name === 'readBytes') {
            const read = host('readFileSync');
            const bytes = hostCall(callee.name, first as string, () => read(first as string));
            if (!(bytes instanceof Uint8Array)) return { value: bytes };
            return {
                value: {
                    kind: 'vector',
                    items: Array.from(bytes, (b): WordValue => ({
                        kind: 'word',
                        type: 'U8',
                        value: BigInt(b),
                    })),
                },
            };
        }
        return { value: native(callee.name, args) };
    };
    /**
     * A platform operation that may wait. Here the host does, and with it every task, so the only
     * place that a cancelled task can be told is before it.
     */
    const hosted = function* (
        callee: NativeValue,
        args: Argument[],
        needs: ReadonlyMap<string, Data>,
    ): Run<Argument | Raised> {
        const asked = waited(yield { op: 'interruption' });
        if (isRaised(asked)) return asked;
        const called = invoke(callee, args, needs, true);
        return 'run' in called ? yield* enter(called.run) : called.value;
    };
    const native = (name: string, args: Argument[]): Argument => {
        const int = (n: number): bigint => {
            const v = data(args[n]);
            return typeof v === 'bigint' ? v : error('Expected an Int');
        };
        const scalar = scalarNative(name, (n) => data(args[n]!), error);
        if (scalar !== undefined) return scalar;
        switch (name) {
            case 'dup':
                return copy(owned(lens(args[0]).peek()));
            case 'taskDetach':
                taskAt(data(args[0]!)).detached = true;
                return null;
            case 'chanNew': {
                const handle = channels.size + 1;
                channels.set(handle, channel());
                return handle;
            }
            case 'write': {
                host('stdout')(data(args[0]) as string);
                return null;
            }
            case 'writeFile': {
                const bytes = vector(owned(data(args[1]))).items.map((item) => {
                    const b = item;
                    return typeof b === 'bigint' && b >= 0n && b < 256n
                        ? Number(b)
                        : error('writeFile bytes must be integers in [0, 255]');
                });
                host('writeFileSync')(data(args[0]) as string, Uint8Array.from(bytes));
                return null;
            }
            case 'random': {
                const bound = Number(int(0));
                if (bound < 1 || bound >= 2 ** 32)
                    return error('random bound must be an integer in [1, 2^32)');
                if (rng === 0) {
                    rng = (options.seed ?? Date.now()) >>> 0 || 2463534242;
                }
                rng = (rng ^ (rng << 13)) >>> 0;
                rng = (rng ^ (rng >>> 17)) >>> 0;
                rng = (rng ^ (rng << 5)) >>> 0;
                return BigInt(rng % bound);
            }
            case 'print': {
                host('stdout')(`${data(args[0]) as string}\n`);
                return null;
            }
            case 'fst': {
                const parent = lens(args[0]);
                // The call boundary owns argument completion. A native
                // projection must not also retain that same continuation.
                return readingLike(
                    view(
                        () => parent.peek(),
                        (value) => parent.replace(value),
                    ).project([0]),
                    parent,
                );
            }
            case 'mapNew':
            case 'setNew':
                return {
                    kind: name === 'mapNew' ? 'map' : 'set',
                    table: new OpenTable<Data, Data>(
                        (key) => hashStructural(hashValue(key)),
                        equal,
                        (message) => {
                            throw new BackendDiagnostic('resource-limit', message);
                        },
                    ),
                };
            case 'mapSize':
            case 'setSize':
                return BigInt(hashTable(args[0]!, name === 'mapSize' ? 'map' : 'set').size);
            case 'mapContains':
            case 'setContains': {
                const table = hashTable(args[0]!, name === 'mapContains' ? 'map' : 'set');
                return table.get(owned(data(args[1]!))) !== undefined;
            }
            case 'mapGet': {
                const found = hashTable(args[0]!, 'map').get(owned(data(args[1]!)));
                return found ? construct('Some', [copy(found.value)]) : construct('None', []);
            }
            case 'mapInsert': {
                const key = owned(data(args[1]!));
                const old = hashTable(args[0]!, 'map', true).insert(key, owned(data(args[2]!)));
                if (!old) return construct('None', []);
                dispose(key);
                return construct('Some', [old.value]);
            }
            case 'setInsert': {
                const key = owned(data(args[1]!));
                const old = hashTable(args[0]!, 'set', true).insert(key, null);
                if (old) dispose(key);
                return !old;
            }
            case 'mapRemove':
            case 'setRemove': {
                const map = name === 'mapRemove';
                const removed = hashTable(args[0]!, map ? 'map' : 'set', true).remove(
                    owned(data(args[1]!)),
                );
                if (removed) dispose(removed.key);
                if (!map) return !!removed;
                return removed ? construct('Some', [removed.value]) : construct('None', []);
            }
            case 'mapClear':
            case 'setClear': {
                const table = hashTable(args[0]!, name === 'mapClear' ? 'map' : 'set', true);
                disposeEntries(table);
                table.clear();
                return null;
            }
            case 'mapKeys':
            case 'setToList':
                return list(
                    Array.from(hashTable(args[0]!, name === 'mapKeys' ? 'map' : 'set'), ({ key }) =>
                        copy(key),
                    ),
                );
            case 'mapValues':
                return list(Array.from(hashTable(args[0]!, 'map'), ({ value }) => copy(value)));
            case 'mapEntries':
                return list(
                    Array.from(hashTable(args[0]!, 'map'), ({ key, value }) => [
                        copy(key),
                        copy(value),
                    ]),
                );
            case 'array': {
                const length = Number(int(0)),
                    init = owned(data(args[1]));
                if (length < 0) return error('array length must be a non-negative integer');
                const items = Array.from({ length }, () => copy(init));
                dispose(init);
                return { kind: 'vector', items };
            }
            case 'size':
                return BigInt(vector(lens(args[0]).peek()).items.length);
            case '[::]':
                return { kind: 'vector', items: [] };
            case '[:push:]': {
                const v = vector(owned(data(args[0])));
                return { kind: 'vector', items: [...v.items, owned(data(args[1]))] };
            }
            case '[:reverse:]': {
                const v = vector(owned(data(args[0])));
                return { kind: 'vector', items: v.items.toReversed() };
            }
            case '[:pop:]': {
                const parent = lens(args[0]);
                const { items } = vector(owned(parent.peek()));
                if (!items.length) return error('No element to take');
                // The vector is this place's alone, as `[:reverse:]` made it.
                return items.pop()!;
            }
            case 'vectorPush': {
                const parent = lens(args[0]);
                if (parent.readOnly) return error('A read-only lens was written');
                const { items } = vector(owned(parent.peek()));
                items.push(owned(data(args[1])));
                return null;
            }
            case 'vectorTakeLast': {
                const parent = lens(args[0]);
                if (parent.readOnly) return error('A read-only lens was written');
                const { items } = vector(owned(parent.peek()));
                if (!items.length) return error('No element to take');
                return owned(items.pop()!);
            }
            case 'vectorMove': {
                const parent = lens(args[0]);
                if (parent.readOnly) return error('A read-only lens was written');
                const { items } = vector(owned(parent.peek()));
                const from = Number(int(1)),
                    to = Number(int(2));
                if (from < 0 || to < 0 || from >= items.length || to >= items.length)
                    return error('Vector index out of bounds');
                const [moved] = items.splice(from, 1);
                items.splice(to, 0, moved!);
                return null;
            }
            case '[]': {
                const at = Number(int(0)),
                    parent = lens(args[1]);
                const items = () => vector(parent.peek()).items;
                if (at < 0 || at >= items().length) return error('Vector index out of bounds');
                // As with fst, argument completion belongs to the call boundary.
                return readingLike(
                    view(
                        () => items()[at]!,
                        (value) => {
                            const old = items()[at]!;
                            parent.replace({
                                ...vector(parent.peek()),
                                items: items().map((v, i) => (i === at ? value : v)),
                            });
                            return old;
                        },
                    ),
                    parent,
                );
            }
            case 'swapElements': {
                const parent = lens(args[0]),
                    i = Number(int(1)),
                    j = Number(int(2));
                const whole = vector(parent.peek()),
                    items = [...whole.items];
                if (i < 0 || j < 0 || i >= items.length || j >= items.length)
                    return error('Vector index out of bounds');
                [items[i], items[j]] = [items[j]!, items[i]!];
                parent.replace({ ...whole, items });
                return null;
            }
            case 'slice': {
                const parent = lens(args[0]),
                    start = Number(int(1)),
                    end = Number(int(2));
                const whole = vector(parent.peek());
                if (start < 0 || end < start || end > whole.items.length)
                    return error('Slice bounds out of range');
                const token = Symbol('slice');
                // The owner stays borrowed while the view lives, so the view can hold its
                // elements and put them back at the end, as nothing else can look meanwhile.
                const focus = cell({
                    kind: 'vector',
                    items: whole.items.slice(start, end),
                    view: token,
                });
                return view(
                    () => focus.peek(),
                    (value) => focus.replace(value),
                    function* () {
                        const last = vector(focus.peek());
                        if (last.view !== token || last.items.length !== end - start)
                            return error('A slice view was replaced or resized');
                        const current = vector(parent.peek());
                        const items = [...current.items];
                        items.splice(start, end - start, ...last.items);
                        parent.replace({ ...current, items });
                    },
                );
            }
            case 'readBytes': {
                const bytes = host('readFileSync')(data(args[0]) as string);
                return {
                    kind: 'vector',
                    items: Array.from(bytes, (b): WordValue => ({
                        kind: 'word',
                        type: 'U8',
                        value: BigInt(b),
                    })),
                };
            }
            case 'writeBytes': {
                const bytes = vector(lens(args[1]).peek()).items.map((item) =>
                    Number((item as WordValue).value),
                );
                host('writeFileSync')(data(args[0]) as string, Uint8Array.from(bytes));
                return null;
            }
            case 'charList': {
                const s = data(args[0]);
                return typeof s === 'string' ? charList(s) : error('charList requires a string');
            }
            case 'stringCharCount': {
                const s = data(args[0]);
                return typeof s === 'string'
                    ? BigInt(stringCharCount(s))
                    : error('stringCharCount requires a string');
            }
            case 'stringByteCount': {
                const s = data(args[0]);
                return typeof s === 'string'
                    ? BigInt(stringByteCount(s))
                    : error('stringByteCount requires a string');
            }
            case 'stringSplit': {
                const text = data(args[0]),
                    separator = data(args[1]);
                if (typeof text !== 'string' || typeof separator !== 'string')
                    return error('stringSplit requires two strings');
                return list(stringSplit(text, separator));
            }
            case 'stringJoin': {
                const parts = data(args[0]),
                    separator = data(args[1]);
                if (
                    !Array.isArray(parts) ||
                    typeof separator !== 'string' ||
                    parts.some((part) => typeof part !== 'string')
                )
                    return error('stringJoin requires a list of strings and a string');
                return stringJoin(parts as string[], separator);
            }
            case 'stringCompare': {
                const left = data(args[0]),
                    right = data(args[1]);
                return typeof left === 'string' && typeof right === 'string'
                    ? BigInt(stringCompare(left, right))
                    : error('stringCompare requires two strings');
            }
            case 'stringStripPrefix': {
                const text = data(args[0]),
                    prefix = data(args[1]);
                if (typeof text !== 'string' || typeof prefix !== 'string')
                    return error('stringStripPrefix requires two strings');
                const rest = stringStripPrefix(text, prefix);
                return rest === undefined ? construct('None', []) : construct('Some', [rest]);
            }
            case 'stringToUtf8': {
                const text = data(args[0]);
                if (typeof text !== 'string') return error('stringToUtf8 requires a string');
                return {
                    kind: 'vector',
                    items: encodeUtf8(text).map((b): WordValue => ({
                        kind: 'word',
                        type: 'U8',
                        value: BigInt(b),
                    })),
                };
            }
            case 'stringFromUtf8': {
                const decoded = decodeUtf8(
                    vector(lens(args[0]).peek()).items.map((item) => (item as WordValue).value),
                );
                return 'text' in decoded
                    ? construct('Ok', [decoded.text])
                    : construct('Err', [named([BigInt(decoded.offset)], ['offset'])]);
            }
            case 'stringBuilderNew':
                return emptyBuilder;
            case 'stringBuilderAppend': {
                const added = interpolated(owned(data(args[1]!)));
                const length = stringByteCount(added);
                updateBuilder(args[0]!, ({ text, bytes }) => {
                    if (bytes + length > maxCollectionBytes)
                        throw new BackendDiagnostic(
                            'resource-limit',
                            'string builder exceeds the supported collection size',
                        );
                    return { kind: 'builder', text: text + added, bytes: bytes + length };
                });
                return null;
            }
            case 'stringBuilderTake':
                return updateBuilder(args[0]!, () => emptyBuilder).text;
            case 'stringBuilderByteCount':
                return BigInt(builder(owned(lens(args[0]!).peek())).bytes);
            // Reference frames are ordinary JS storage; no heap allocation primitive is supported here.
            case 'heapsize':
                return 0n;
            default:
                throw new BackendDiagnostic(
                    'unsupported-reference-import',
                    `No typed IR implementation for ${name}`,
                );
        }
    };
    /** The arguments that a call at a function type borrows, in this program. */
    const lentAt = (type: SemanticType & { tag: 'fn' }, handed?: number[]): number[] =>
        program.borrowsShared ? borrowedArguments(type, handed) : [];
    const borrowedBy = (f: IRFunction): number[] =>
        program.borrowsShared ? borrowedParameters(f) : [];
    const call = function* (
        callee: FunctionValue,
        args: Argument[],
        needs: ReadonlyMap<string, Data>,
    ): Run<Argument | Raised> {
        if (!callee.reusable && callee.used) return error('Closure invoked twice');
        if (!callee.reusable) callee.used = true;
        const f = frame();
        f.needs = needs;
        const hold = (place: string, owner: Lens) => {
            f.places.set(place, owner);
            f.held.set(place, owner);
        };
        callee.captures.forEach((value, place) => f.places.set(place, cell(value)));
        callee.lenses.forEach((owner, place) => hold(place, owner));
        if (!callee.reusable) {
            callee.captures.clear();
            callee.lenses.clear();
        }
        const borrowed = borrowedBy(callee.fn);
        callee.fn.parameters.forEach((p, i) => {
            const type = callee.fn.type.args[i]!;
            if (p.lensPlace && type.tag === 'flow' && type.lensMode === 'own')
                hold(p.lensPlace, lens(args[i]));
            else if (p.lensPlace)
                f.places.set(
                    p.lensPlace,
                    type.tag === 'flow' && type.lensMode === 'read'
                        ? reading(lens(args[i]))
                        : lens(args[i]),
                );
            else bind(f, p.pattern, owned(data(args[i])), borrowed.includes(i));
        });
        const frameDefinition = live ? callee.unit.definition : undefined;
        if (live && frameDefinition)
            live.enter(
                frameDefinition,
                callee.unit,
                unitFingerprints?.get(callee.unit) ?? definitionFingerprints,
            );
        let result: Argument | Raised;
        try {
            result = yield* enter(executeBlock(callee.unit, callee.fn.body, f));
        } finally {
            // Balanced even when the call suspends and later resumes, or throws.
            if (live && frameDefinition) live.leave(frameDefinition);
        }
        const settled = () => {
            if (f.held.size) error('A function kept an owned lens without ending it');
        };
        // A returned lens may still rest on one, until its own restoration ends it.
        if (!isRaised(result) && isLens(result))
            return scoped(result, function* () {
                settled();
            });
        settled();
        return result;
    };
    const isRaised = (v: Argument | Raised): v is Raised =>
        !!v && typeof v === 'object' && !Array.isArray(v) && v.kind === 'raised';
    /** Leave the scopes between a throw point and its handler. */
    const unwind = function* (f: Frame, steps: readonly UnwindStep[]): Run<void> {
        for (const step of steps) {
            if (step.kind !== 'discard') {
                const pending = cleanup(f, [step]);
                if (pending) yield* enter(pending);
                continue;
            }
            const v = take(f, step.value);
            if (!isLens(v)) dispose(v);
            else if (v.finish !== nothing) yield* enter(v.finish());
        }
    };
    const executeBlock = function* (u: IRUnit, b: IRBlock, f: Frame): Run<Argument | Raised> {
        const oldPlaces = new Set(f.places.keys());
        const liveScope = live ? (u.definition ?? u.id) : undefined;
        /**
         * Call an already-read callable. A direct native call uses this same path, so its
         * arguments finish, checked errors unwind, and a computed lens result scopes alike.
         */
        const performCall = function* (
            fn: Data,
            args: Argument[],
            signature: SemanticType & { tag: 'fn' },
            unwindSteps: UnwindStep[] | undefined,
            origin: string,
            /** The arguments that it lends. A native owns what it takes. */
            lent: number[],
        ): Run<Argument | Raised> {
            // The two sides may disagree, as `adapt-borrows` wrappers settle in compiled code.
            const kept =
                fn && typeof fn === 'object' && !Array.isArray(fn) && fn.kind === 'function'
                    ? borrowedBy(fn.fn)
                    : [];
            for (const n of lent) if (!kept.includes(n)) args[n] = copy(owned(data(args[n]!)));
            const given = kept.filter((n) => !lent.includes(n)).map((n) => data(args[n]!));
            // Reify an empty unit focus as a unit value at the call boundary.
            // The callee's input contract describes initialized values, not caller availability.
            args.forEach((arg, n) => {
                if (isLens(arg)) {
                    const t = signature.args[n];
                    if (t.tag !== 'flow') error('Call mode mismatch');
                    // Nothing moves out of a read-only place, so it holds no empty unit.
                    if (!arg.readOnly)
                        arg.replace(
                            materialize(arg.peek(), (t as typeof t & { tag: 'flow' }).read),
                        );
                }
            });
            let called: ReturnType<typeof invoke>;
            try {
                called = invoke(fn, args, f.needs);
            } catch (e) {
                // A native runs here, so a trap in one is this call's.
                if (e instanceof BackendDiagnostic) e.node ??= origin;
                throw e;
            }
            const returned: Argument | Raised =
                'run' in called ? yield* enter(called.run) : called.value;
            given.forEach((v) => dispose(owned(v)));
            // An owned argument is the callee's to end.
            const borrowed = args.flatMap((arg, n) => {
                const t = signature.args[n]!;
                return isLens(arg) && !(t.tag === 'flow' && t.lensMode === 'own')
                    ? [{ arg, released: !!signature.released?.includes(n) }]
                    : [];
            });
            const finish = function* (ended: typeof borrowed): Run<void> {
                // Lenses end like nested scopes, the last argument first.
                for (const { arg } of [...ended].reverse()) {
                    owned(arg.peek());
                    if (arg.finish !== nothing) yield* enter(arg.finish());
                }
            };
            if (isRaised(returned)) {
                // A callee that threw left its lenses as a return would have.
                yield* enter(finish(borrowed));
                yield* enter(unwind(f, unwindSteps ?? error('Unexpected throw', origin)));
                returned.origin ??= origin;
                options.onRaise?.(returned.origin);
                return returned;
            }
            let result: Argument = returned;
            if (!borrowed.length) return result;
            if (!isLens(result)) {
                yield* enter(finish(borrowed));
                return result;
            }
            // What the result does not keep borrowed ends now; the rest ends with it.
            yield* enter(finish(borrowed.filter((b) => b.released)));
            const retained = borrowed.filter((b) => !b.released);
            return retained.length ? scoped(result, () => finish(retained)) : result;
        };
        for (const i of b.instructions) {
            if (constants && ++steps > constants.maxSteps)
                throw new BackendDiagnostic(
                    'constant-budget',
                    `the initializer runs more than ${constants.maxSteps} steps without finishing`,
                    i.origin,
                );
            if (!constants && ++steps > (options.maxSteps ?? 1_000_000))
                throw new BackendDiagnostic(
                    'reference-step-limit',
                    'Reference execution step limit exceeded',
                    i.origin,
                );
            options.onStep?.(i.origin, i.op);
            // A hot session's safe point; it is not a language step of its own.
            if (pollEvery && ++sincePoll >= pollEvery) {
                sincePoll = 0;
                yield { op: 'poll' };
            }
            if (i.op === 'bind') {
                bind(f, i.pattern, owned(data(take(f, i.value))));
                if (live && liveScope)
                    live.type(liveScope, typeFingerprint(i.pattern.type, u.signature.quantified));
                continue;
            }
            if (i.op === 'borrow') {
                const borrowed = lens(take(f, i.lens));
                f.loans.set(i.loan, borrowed);
                const loan = u.loans.find((l) => l.id === i.loan)!;
                if (loan.owners) f.places.set(loan.place, borrowed);
                continue;
            }
            let result: Argument;
            switch (i.op) {
                case 'constant':
                    result =
                        i.value && typeof i.value === 'object' ? decodeLiteral(i.value) : i.value;
                    break;
                case 'string':
                    result =
                        i.head +
                        i.parts.map((p) => interpolated(data(take(f, p.value))) + p.tail).join('');
                    break;
                case 'tuple': {
                    const items = i.items.map((id) => owned(data(take(f, id))));
                    result =
                        i.out.type.tag === 'plain' && i.out.type.value.tag === 'record'
                            ? named(
                                  items,
                                  i.out.type.value.fields.map((field) => field.name),
                              )
                            : items;
                    break;
                }
                case 'record': {
                    const fields = new Map<string, Data>();
                    for (const part of i.parts) {
                        if (part.kind === 'field') {
                            const value = part.value ? owned(data(take(f, part.value))) : undefined;
                            if (part.op !== 'extend' && fields.has(part.name))
                                dispose(fields.get(part.name)!);
                            if (part.op === 'remove') fields.delete(part.name);
                            else fields.set(part.name, value!);
                            continue;
                        }
                        let source: Data;
                        if ('slot' in part.source) {
                            // Emptied fields are removed or replaced by a later part.
                            source = reference(f, part.source.slot).replace(EMPTY);
                        } else source = owned(data(take(f, part.source.value)));
                        if (!Array.isArray(source)) return error('Spread of a non-record');
                        const names = source.length ? fieldNames.get(source) : [];
                        if (!names) return error('Spread of a non-record', i.origin);
                        names.forEach((name, n) => fields.set(name, (source as Data[])[n]!));
                    }
                    const names = [...fields.keys()].sort();
                    result = named(
                        names.map((name) => fields.get(name)!),
                        names,
                    );
                    break;
                }
                case 'variant':
                case 'construct':
                    result = construct(
                        i.name,
                        i.items.map((id) => owned(data(take(f, id)))),
                    );
                    break;
                case 'global': {
                    const runtime = runtimeDefinition(program, i.instance.definition);
                    if (
                        isNative(runtime) &&
                        (i.out.type.tag !== 'plain' || i.out.type.value.tag !== 'fn')
                    )
                        throw new BackendDiagnostic(
                            'unsupported-reference-import',
                            'Native constants require an explicit runtime value provider',
                            i.origin,
                        );
                    const throws =
                        i.out.type.tag === 'plain' && i.out.type.value.tag === 'fn'
                            ? i.out.type.value.throws
                            : undefined;
                    if (isNative(runtime))
                        result = {
                            kind: 'native',
                            name: requireImport(runtime, 'reference').name,
                            throws,
                        };
                    else {
                        const foreign = options.foreign?.get(i.instance.definition);
                        if (foreign)
                            result = {
                                kind: 'native',
                                name: i.instance.definition,
                                throws,
                                foreign,
                                interruptible: interruptible(i.instance),
                            };
                        else if (link && unitFingerprints) {
                            // The table matches the signature this code was compiled against.
                            const generation = unitFingerprints.get(u) ?? definitionFingerprints;
                            const fingerprint = generation?.get(i.instance.definition);
                            const entry = fingerprint
                                ? link.table.resolve(i.instance.definition, fingerprint)
                                : undefined;
                            result = entry
                                ? (entry.value as FunctionValue)
                                : error(
                                      `Unavailable definition \`${constantName(
                                          i.instance.definition,
                                      )}\`: no implementation is loaded in this run`,
                                      i.origin,
                                  );
                        } else
                            result =
                                definitions.get(i.instance.definition) ??
                                (constants
                                    ? failHost(i.instance.definition, i.origin)
                                    : error(
                                          `Unavailable definition \`${constantName(
                                              i.instance.definition,
                                          )}\`: no implementation is loaded in this run`,
                                          i.origin,
                                      ));
                    }
                    break;
                }
                case 'move':
                    result = move(reference(f, i.slot));
                    break;
                case 'copy-read':
                case 'scalar-read':
                    result = copy(owned(reference(f, i.slot).peek()));
                    break;
                case 'borrow-read':
                    result = owned(reference(f, i.slot).peek());
                    f.borrowed.add(i.out.id);
                    break;
                case 'acquire': {
                    const place = reference(f, i.slot);
                    result = u.shared?.includes(i.slot.place) ? reading(place) : place;
                    break;
                }
                case 'lens-tuple': {
                    const items = i.items.map((id) => lens(take(f, id)));
                    result = readingLike(tupleLens(items), ...items);
                    break;
                }
                case 'lens-variant':
                case 'lens-construct': {
                    const items = i.items.map((id) => lens(take(f, id)));
                    result = readingLike(
                        constructorLens(
                            i.name,
                            items,
                            i.out.type.tag === 'flow' ? i.out.type.read : i.out.type.value,
                        ),
                        ...items,
                    );
                    break;
                }
                case 'give': {
                    // The lens leaves with its pending restoration; nothing runs here.
                    const [holders, key] =
                        'loan' in i.from ? [f.loans, i.from.loan] : [f.held, i.from.place];
                    result = holders.get(key) ?? error('No owned lens to move', i.origin);
                    holders.delete(key);
                    break;
                }
                case 'swap': {
                    const target = lens(take(f, i.lens)),
                        replacement = owned(data(take(f, i.value)));
                    result = logical(target.replace(replacement));
                    yield* enter(target.finish());
                    break;
                }
                case 'closure': {
                    const fn =
                        u.functions.find((v) => v.id === i.function) ??
                        error('Missing closure code');
                    const captures = new Map<string, Data>(),
                        lenses = new Map<string, Lens>();
                    for (const c of i.captures) {
                        const value = take(f, c.value);
                        if (isLens(value)) lenses.set(c.place, value);
                        else captures.set(c.place, owned(value));
                    }
                    result = {
                        kind: 'function',
                        unit: u,
                        fn,
                        captures,
                        lenses,
                        reusable: false,
                        used: false,
                    };
                    if (live)
                        live.closure(
                            u.definition ?? u.id,
                            u,
                            unitFingerprints?.get(u) ?? definitionFingerprints,
                        );
                    break;
                }
                case 'call': {
                    const fn = data(take(f, i.callee)),
                        args = i.args.map((id) => take(f, id));
                    if (constants && i.constant !== undefined) {
                        // Whoever the callee is, the value is the constant's, found once.
                        result = yield* readConstant(i.constant, i.origin);
                        break;
                    }
                    const kept = i.constant === undefined ? undefined : permanentValue(i.constant);
                    if (kept !== undefined) {
                        // A finalized program's constant: the value kept for the run, which
                        // is shared, so nothing here copies it or lets a read change it.
                        result = kept;
                        break;
                    }
                    const sourceCallType = typesFor(u).get(i.callee)!;
                    if (sourceCallType.tag !== 'plain' || sourceCallType.value.tag !== 'fn')
                        return error('Missing concrete call contract');
                    const returned = yield* performCall(
                        fn,
                        args,
                        sourceCallType.value,
                        i.unwind,
                        i.origin,
                        lentAt(sourceCallType.value, i.handed),
                    );
                    if (isRaised(returned)) {
                        // Nothing at this boundary names the case, so no `catch` sees it.
                        if (i.uncaught)
                            throw new BackendDiagnostic(
                                'uncaught-error',
                                describe(returned.error),
                                returned.origin ?? i.origin,
                            );
                        return returned;
                    }
                    result = returned;
                    break;
                }
                case 'native': {
                    const signature = i.instance.type;
                    if (signature.tag !== 'fn') return error('Native is not callable', i.origin);
                    const fn: NativeValue = {
                        kind: 'native',
                        name: requireImport(
                            runtimeDefinition(program, i.instance.definition),
                            'reference',
                        ).name,
                        throws: signature.throws,
                    };
                    const args = i.args.map((id) => take(f, id));
                    const returned = yield* performCall(
                        fn,
                        args,
                        signature,
                        i.unwind,
                        i.origin,
                        [],
                    );
                    if (isRaised(returned)) {
                        if (i.uncaught)
                            throw new BackendDiagnostic(
                                'uncaught-error',
                                describe(returned.error),
                                returned.origin ?? i.origin,
                            );
                        return returned;
                    }
                    result = returned;
                    break;
                }
                case 'aslens': {
                    const backing = cell(owned(data(take(f, i.initial))));
                    f.places.set(i.backing, backing);
                    result = scoped(backing, function* () {
                        const ran = yield* enter(executeBlock(u, i.cleanup, f));
                        if (isRaised(ran)) return error('A cleanup threw', i.origin);
                        dispose(owned(data(ran)));
                        f.places.delete(i.backing);
                    });
                    break;
                }
                case 'scope': {
                    const inner = yield* enter(executeBlock(u, i.body, f));
                    if (isRaised(inner)) return inner;
                    result = inner;
                    break;
                }
                case 'loop': {
                    const given = i.each && passes(i.each, lens(take(f, eachSource(i.each))));
                    for (;;) {
                        if (given) {
                            const next = given.next();
                            if (next.done) break;
                            for (const [id, part] of next.value) f.values.set(id, part);
                        }
                        const again = yield* enter(executeBlock(u, i.body, f));
                        if (isRaised(again)) return again;
                        if (data(again) === false) break;
                    }
                    result = null;
                    break;
                }
                case 'trap':
                    throw new BackendDiagnostic(
                        constants ? 'constant-trap' : i.diagnostic.code,
                        constants
                            ? `the initializer reaches a type error (${i.diagnostic.code}): ${i.diagnostic.message}`
                            : i.diagnostic.message,
                        i.origin,
                        i.diagnostic.source,
                    );
                case 'throw': {
                    const thrown = owned(data(take(f, i.value)));
                    yield* enter(unwind(f, i.unwind));
                    // Nothing at this boundary names the case: it is not a language error, so
                    // no `catch` sees it. Report it and abort the run.
                    if (i.uncaught)
                        throw new BackendDiagnostic('uncaught-error', describe(thrown), i.origin);
                    options.onRaise?.(i.origin);
                    return { kind: 'raised', error: thrown, origin: i.origin };
                }
                case 'try': {
                    const before = new Set(f.places.keys());
                    if (i.masked) yield { op: 'mask', by: 1 };
                    let inner = yield* enter(executeBlock(u, i.body, f));
                    if (i.masked) yield { op: 'mask', by: -1 };
                    if (isRaised(inner)) {
                        // The way here emptied whatever the body declared.
                        for (const key of f.places.keys())
                            if (!before.has(key)) f.places.delete(key);
                        f.values.set(i.caught.id, inner.error);
                        if (live && liveScope)
                            live.type(
                                liveScope,
                                flowFingerprint(i.caught.type, u.signature.quantified),
                            );
                        inner = yield* enter(executeBlock(u, i.handler, f));
                        if (isRaised(inner)) return inner;
                    }
                    result = inner;
                    break;
                }
                case 'need': {
                    const held = f.needs.get(i.name);
                    if (held === undefined) return error(`No dependency ${i.name}`, i.origin);
                    result = copy(held);
                    break;
                }
                case 'supply': {
                    const value = owned(data(take(f, i.value)));
                    result =
                        value &&
                        typeof value === 'object' &&
                        !Array.isArray(value) &&
                        value.kind === 'function'
                            ? { ...value, supplied: new Map(f.needs) }
                            : value;
                    break;
                }
                case 'widen':
                    result = take(f, i.value);
                    break;
                case 'inject': {
                    const value = owned(data(take(f, i.value)));
                    const surrounding = f.needs;
                    f.needs = new Map(surrounding).set(i.name, value);
                    const inner = yield* enter(executeBlock(u, i.body, f));
                    f.needs = surrounding;
                    dispose(value);
                    if (isRaised(inner)) return inner;
                    result = inner;
                    break;
                }
                case 'case':
                case 'case-focus': {
                    const owner = i.op === 'case-focus' ? lens(take(f, i.value)) : undefined;
                    const value = owned(owner ? owner.peek() : data(take(f, i.value)));
                    const arms: { pattern: IRArmPattern; body: IRBlock }[] = i.cases;
                    // Testing moves and lends nothing. What matches first is all that binds.
                    let which = -1;
                    const at = arms.findIndex((c) => {
                            which = armPatterns(c.pattern).findIndex((p) => matches(p, value));
                            return which >= 0;
                        }),
                        arm = i.cases[at];
                    if (!arm)
                        throw new BackendDiagnostic(
                            'unmatched-case',
                            'No case arm matched',
                            i.origin,
                        );
                    const before = new Set(f.places.keys());
                    const matched = armPatterns(arm.pattern)[which]!;
                    if (i.op === 'case') bind(f, matched, value, f.borrowed.delete(i.value));
                    else {
                        const { place, loan, pattern, written } = i.cases[at]!;
                        const several = pattern.kind === 'or',
                            left = armPatterns(written)[which]!;
                        const view = several ? sharedView(matched, value) : viewOf(matched, value);
                        const held = readingLike(cell(view), owner!);
                        const focus = scoped(held, function* () {
                            // What the owner held went into the view, so nothing is disposed.
                            // One that is only read holds it still.
                            if (!owner!.readOnly) {
                                const now = owned(held.peek());
                                owner!.replace(
                                    several ? rebuildAround(left, value, now) : rebuild(left, now),
                                );
                            }
                            yield* enter(owner!.finish());
                        });
                        f.places.set(place, focus);
                        f.loans.set(loan, focus);
                    }
                    const inner = yield* enter(executeBlock(u, arm.body, f));
                    if (isRaised(inner)) {
                        for (const key of f.places.keys())
                            if (!before.has(key)) f.places.delete(key);
                        return inner;
                    }
                    result = inner;
                    const setup = cleanup(f, arm.setup ?? []);
                    if (setup) yield* enter(setup);
                    const close = function* (): Run<void> {
                        const restored = cleanup(f, arm.restored ?? []);
                        if (restored) yield* enter(restored);
                        for (const key of f.places.keys())
                            if (!before.has(key)) f.places.delete(key);
                    };
                    if (isLens(result)) result = scoped(result, close);
                    else yield* enter(close());
                    break;
                }
            }
            if (i.out.type.tag === 'plain') mark(result, i.out.type.value);
            f.values.set(i.out.id, result);
            if (live && liveScope)
                live.type(liveScope, flowFingerprint(i.out.type, u.signature.quantified));
        }
        const result = take(f, b.result);
        const retire = () => {
            for (const key of f.places.keys()) if (!oldPlaces.has(key)) f.places.delete(key);
        };
        if (isLens(result))
            return scoped(result, function* () {
                const pending = cleanup(f, b.cleanup);
                if (pending) yield* enter(pending);
                retire();
            });
        const pending = cleanup(f, b.cleanup);
        if (pending) yield* enter(pending);
        retire();
        return result;
    };
    /** The constants being evaluated, each with where it was read from. */
    const forcing: {
        definition: string;
        initializer: string;
        readAt?: string;
        reads: Set<string>;
    }[] = [];
    const evaluated = new Map<string, Data>();
    /** A failure while evaluating a constant, as a diagnostic at that constant's initializer. */
    const failedConstant = (failure: unknown): unknown => {
        const current = forcing.at(-1);
        if (!current) return failure;
        const constant = (code: string, message: string, node?: string) =>
            new ConstantDiagnostic(
                code,
                `The constant \`${constantName(current.definition)}\` cannot be evaluated: ${message}`,
                current.initializer,
                current.definition,
                node && node !== current.initializer ? [{ node, label: 'it stops here' }] : [],
            );
        // The host's own stack ran out, in the evaluator or in keeping the value.
        if (failure instanceof RangeError)
            return constant('constant-budget', 'its value is nested too deeply');
        if (!(failure instanceof BackendDiagnostic) || failure instanceof ConstantDiagnostic)
            return failure;
        // Evaluation stopped where it was, so the constant it was in is the one at fault.
        const code =
            failure.code === 'uncaught-error'
                ? 'constant-uncaught'
                : failure.code.startsWith('constant-')
                  ? failure.code
                  : 'constant-failed';
        return constant(code, failure.message, failure.node);
    };
    /**
     * The value of a constant, evaluating it first if that has not been done. A failure stops
     * the compilation, whichever constant read it, and is reported at the initializer of the
     * constant that failed (`failedConstant`).
     */
    const readConstant = function* (definition: string, readAt?: string): Run<Data> {
        forcing.at(-1)?.reads.add(definition);
        if (evaluated.has(definition)) return evaluated.get(definition)!;
        const given = constants!.known?.(definition);
        if (given !== undefined) {
            evaluated.set(definition, given);
            return given;
        }
        const fn = definitions.get(definition) ?? error('Unavailable constant', readAt);
        const initializer = fn.fn.body.origin;
        const at = forcing.findIndex((c) => c.definition === definition);
        if (at >= 0) {
            const chain = [...forcing.slice(at).map((c) => c.definition), definition];
            const reads = [...forcing.slice(at + 1).map((c) => c.readAt), readAt];
            throw new ConstantDiagnostic(
                'constant-cycle',
                `The constant \`${constantName(definition)}\` is read while it is being evaluated: ${chain.map(constantName).join(' -> ')}`,
                initializer,
                definition,
                reads.flatMap((node, n) =>
                    node
                        ? [{ node, label: `\`${constantName(chain[n + 1]!)}\` is read here` }]
                        : [],
                ),
            );
        }
        const reads = new Set<string>();
        forcing.push({ definition, initializer, readAt, reads });
        const outer = steps;
        steps = 0;
        const returned = yield* enter(call(fn, [], new Map()));
        if (isRaised(returned))
            throw new BackendDiagnostic(
                'constant-uncaught',
                `an error escapes the initializer: ${describe(returned.error)}`,
                returned.origin,
            );
        const value = owned(data(returned));
        constants!.settle(fn.unit, value, initializer, reads);
        evaluated.set(definition, value);
        steps = outer;
        forcing.pop();
        return value;
    };
    /**
     * The program's units run on the main task: first every definition, which only makes its
     * function, so that any code may name any of them, and then the expressions in order.
     */
    const main = function* (): Run<Argument> {
        function* run(u: IRUnit): Run<Argument> {
            const ran: Argument | Raised = yield* enter(executeBlock(u, u.entry, frame()));
            if (isRaised(ran)) return error('An error nothing caught');
            return ran;
        }
        for (const u of program.units) {
            if (!u.definition) continue;
            if (link?.definitions && !link.definitions.has(u.definition)) continue;
            const value = data(yield* run(u));
            if (
                !value ||
                typeof value !== 'object' ||
                Array.isArray(value) ||
                value.kind !== 'function' ||
                value.captures.size
            )
                return error('A reusable definition must be a closed function');
            value.reusable = true;
            definitions.set(u.definition, value);
            // The table is keyed by what this definition *is*, not by its source text.
            if (link) link.table.register(u.definition, unitSchemeFingerprint(u), value);
        }
        if (constants) {
            // Every constant, used or not, in program order. Nothing else runs.
            for (const u of program.units)
                if (u.constant && u.definition) yield* readConstant(u.definition);
            return null;
        }
        // The result is the last expression's, which is the entry a compiled program runs,
        // or in a file with none, the last definition.
        const expressions = link?.definitionsOnly ? [] : program.units.filter((u) => !u.definition);
        const last = program.units.at(-1);
        let result: Argument =
            !expressions.length && last?.definition
                ? (definitions.get(last.definition) ?? null)
                : null;
        for (const u of expressions) {
            // Earlier expression roots are affine results discarded by this last-result test runner.
            // Reusable definitions own no captures and are not disposed here.
            dispose(data(result));
            result = yield* run(u);
        }
        return result;
    };
    let result: Argument;
    try {
        result = yield* schedule(main(), () => {
            throw new BackendDiagnostic(
                'reference-deadlock',
                'Every task is blocked, so none can ever continue',
            );
        });
    } catch (failure) {
        throw failedConstant(failure);
    }
    return report(owned(data(result))) as ReferenceValue;
}
