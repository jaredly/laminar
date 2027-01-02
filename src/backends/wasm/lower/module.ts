import type {
    CallableLayout,
    ConcreteABI,
    ConcreteLayout,
    ConcreteProgram,
    ConcreteWrapper,
} from '@/src/concrete-ir/concrete-ir.ts';
import { reportingDescriptors, reportingName } from '@/src/reporting.ts';
import { structuralEqual } from '@/src/structural-equal.ts';
import { decodeLiteral, type IRUnit } from '@/src/typed-ir/typed-ir.ts';
import { BackendDiagnostic, targetConfig, wasmEncoderVersion } from '@/src/backend/target.ts';
import { verifyIR } from '@/src/verification.ts';
import { verifyConcreteProgram } from '@/src/concrete-ir/verify-concrete.ts';
import {
    call,
    f64,
    i32,
    i64,
    ins,
    type Instruction as I,
    type ValueType,
    type WasmModule,
} from '../syntax.ts';
import {
    BRIDGE_VERSION,
    DEFAULT_MAX_MEMORY_PAGES,
    HOST_IMPORT_MODULE,
    HOST_IMPORT_NAME,
    type WasmBoundary,
} from '../bridge.ts';
import { globalSet, reborrowTarget, reborrowTargetName, runtime } from '../runtime.ts';
import {
    referenceField,
    storeField,
    stringBox,
    wasmLayout,
    wasmRecordSize,
    type FieldAccess,
    type WasmLayout,
} from '../layout.ts';
import { wordRecordLayouts } from '../word-records.ts';
import { outlineFailures } from './failure-outline.ts';
import { pruneUnreachable } from './prune.ts';
import type { Builder } from './builder.ts';
import type { StoragePlan } from './storage.ts';

export type WasmOptions = {
    /** Hard bound on the execution arena, in 64KiB pages. */ maxMemoryPages?: number;
    dispatch?: boolean;
    /** Return a single Int entry as an i32 status instead of writing the result protocol. */
    exitCode?: boolean;
    /**
     * Report the single entry's value through bracketed `result_begin`/`result_end` imports
     * instead of the U+001E/newline text protocol, so the host can keep program stdout and the
     * result apart. The printer's structure is unchanged; the host tags its numeric imports and
     * the callable placeholder is the object `{"$":"function"}`. Incompatible with `dispatch`,
     * `exitCode` and `boundary`, and it needs exactly one entry.
     */
    singleValue?: boolean;
    /**
     * An explicit platform boundary. When present, the module exports entry thunks and the private
     * bridge instead of standalone `main`; hosted operations lower through `laminar_host.host_call`.
     */
    boundary?: WasmBoundary;
    /**
     * Share repeated cold failure cleanup sequences in helpers when they shrink the module.
     * Set false to keep every sequence inline; used for size comparisons in tests.
     */
    outlineColdFailures?: boolean;
    /**
     * Test-only: overwrite reclaimed arena bytes with 0xA5 before rewinding, so a stale read
     * through a pointer into a reclaimed region is exposed. Production builds leave it unset.
     */
    poisonReclaimed?: boolean;
};

/**
 * What lowering reads and grows for one module. The helpers that work on it are top-level
 * functions that take it first, so this type holds state only.
 */
export type WasmLowering = {
    readonly program: ConcreteProgram;
    readonly options: WasmOptions;
    readonly module: WasmModule;
    /** Layouts by id. `endpoint` adds the `read:` layouts it invents. */
    readonly layouts: Map<string, ConcreteLayout>;
    /** The records with no inline field. See `word-records.ts`. */
    readonly wordRecords: Set<string>;
    readonly abis: Map<string, ConcreteABI>;
    /** The function name of each concrete code (`code${n}`) and wrapper (`wrapper${n}`). */
    readonly codes: Map<string, string>;
    readonly wrappers: Map<string, string>;
    readonly wrapperDefinitions: Map<string, ConcreteWrapper>;
    readonly callables: Map<string, CallableLayout>;
    /** The loans of every unit. */
    readonly loans: Map<string, IRUnit['loans'][number]>;
    /** Union case names, sorted. A name's tag is its index here plus one. */
    readonly tagNames: string[];
    readonly descriptors: ReturnType<typeof reportingDescriptors>;
    /** Whether the program has a `StringBuilder`, whose buffers a rewind has to look at. */
    readonly builders: boolean;
    /** The first free byte of static data. */
    dataEnd: number;
    /** One helper per layout, named by how many were made before it. */
    readonly printerNames: Map<string, string>;
    readonly cloneNames: Map<string, string>;
    readonly equalityNames: Map<string, string>;
    readonly displayNames: Map<string, string>;
    /** The functions that render an assertion's operands, by layout and shape. */
    readonly renderNames: Map<string, string>;
    readonly disposeNames: Map<string, string>;
    /** How many `restore` functions there are, which numbers the next one. */
    restores: number;
    /** The memory bound, in pages. */
    readonly maxPages: number;
    /** Bridge helpers by wire type. Only boundary mode fills it. */
    readonly bridges: Map<string, BridgeHelpers>;
    /** Each constant's reader, the function that builds it, and the global that keeps its value. */
    readonly constants: { reader: string; build: string; pool: string }[];
    /** Private inline element storage plans, selected per whole program before lowering. */
    storagePlans: Map<string, StoragePlan>;
    /** Bytes reserved in static memory for `vectorMove`'s held element copy. */
    moveScratchBytes: number;
    /** The private direct ABI of each concrete code, classified before lowering. */
    directPlans: Map<string, import('./direct-abi.ts').DirectCodePlan>;
};

/** The helpers for one wire type. A missing name is made the first time the helper is needed. */
export type BridgeHelpers = { id: number; size?: string; write?: string; read?: string };

export const unit = i32(8);

/** The global that heads the list of grown builder buffers: see `string-builders.ts`. */
export const builderList = 'builders';

export const unsupported = (message: string): never => {
    throw new BackendDiagnostic('unsupported-wasm', message);
};

export const layout = (low: WasmLowering, id: string): ConcreteLayout =>
    low.layouts.get(id) ?? unsupported(`Unknown layout ${id}`);

/** The physical layout of a concrete layout, from `layout.ts`. */
export const physicalLayout = (low: WasmLowering, id: string): WasmLayout =>
    wasmLayout(layout(low, id), (child) => low.layouts.get(child), low.wordRecords.has(id));

export const physicalFields = (low: WasmLowering, id: string): readonly FieldAccess[] =>
    physicalLayout(low, id).fields;

export const physicalField = (low: WasmLowering, id: string, index: number): FieldAccess => {
    const field = physicalFields(low, id)[index];
    return field ?? unsupported(`Missing physical field ${index} of ${id}`);
};

/** The first two physical header fields of a union, vector or string layout. */
export const headerField = (low: WasmLowering, id: string, index: 0 | 1): FieldAccess =>
    physicalField(low, id, index);

/**
 * Allocates a runtime header using the physical layout offsets. A vector header also has a
 * capacity, which is its length: the data buffer of a new vector holds nothing more.
 */
export function headerRecord(low: WasmLowering, b: Builder, id: string, first: I, second: I): I {
    const physical = physicalLayout(low, id);
    if (physical.fields.length < 2) unsupported(`Layout ${id} has no two-word header`);
    const box = b.alloc(physical.size);
    b.emit(storeField(physical.fields[0]!, box, first));
    b.emit(storeField(physical.fields[1]!, box, second));
    const capacity = physical.fields[2];
    if (capacity) b.emit(storeField(capacity, box, second));
    return box;
}

/** The record layout of a list's `cons` payload. */
export const listPairLayout = (low: WasmLowering, listLayout: string): string =>
    variantLayout(low, listLayout, 'cons');

/** The payload layout of a checked error case, when its union declares it. */
export const errorPayloadLayout = (low: WasmLowering, name: string): string | undefined => {
    for (const l of low.layouts.values()) {
        if (l.kind !== 'union') continue;
        const field = l.fields.find((f) => f.name === name);
        if (field && 'layout' in field && field.layout) return field.layout;
    }
    return undefined;
};

/** Two concrete layouts with the same physical shape, compared by identity and recorded origin. */
export function sameLayout(low: WasmLowering, a: string, b: string): boolean {
    if (a === b) return true;
    const la = layout(low, a),
        lb = layout(low, b);
    if (la.kind !== lb.kind) return false;
    return structuralEqual(la.origin, lb.origin);
}

export const tag = (low: WasmLowering, name: string): number => {
    const n = low.tagNames.indexOf(name);
    return n < 0 ? unsupported(`Unknown constructor ${name}`) : n + 1;
};

/**
 * The concrete tag for a checked-error case name. The canonical case name is the host-facing
 * identity; the concrete union's tag numbering is independent, so the name is resolved through
 * the reporting name.
 */
export const constructorTag = (low: WasmLowering, name: string): number =>
    tag(low, low.tagNames.find((n) => reportingName(n) === name) ?? name);

/** Whether what has this ABI may raise `name`: a native's arguments can rule out some errors. */
export const raises = (low: WasmLowering, abi: string, name: string): boolean => {
    const { error } = low.abis.get(abi)!;
    return !!error && layout(low, error).fields.some((f) => f.name === name);
};

/** Sets the error global to a checked-error case with `payload`. The caller then returns. */
export function raise(low: WasmLowering, b: Builder, name: string, payload: I): void {
    b.emit(globalSet('error', call('make_union', i32(constructorTag(low, name)), payload)));
}

/**
 * Raises a checked error whose payload is a record of the given boxed field values. Inline scalar
 * fields are read from their boxes and stored typed into the record body; reference fields keep
 * their pointer words. A non-record payload keeps the direct reference shape.
 */
export function errorPayloadRecord(
    low: WasmLowering,
    b: Builder,
    name: string,
    values: readonly I[],
): I {
    const payloadLayout = errorPayloadLayout(low, name);
    const payload = payloadLayout ? layout(low, payloadLayout) : undefined;
    if (!payloadLayout || !payload || payload.kind !== 'record')
        return values.length === 1 ? values[0]! : b.words([...values]);
    const physical = physicalLayout(low, payloadLayout);
    if (physical.fields.length !== values.length)
        unsupported(
            `Error payload ${name} has ${physical.fields.length} fields, not ${values.length}`,
        );
    const record = b.alloc(physical.size);
    physical.fields.forEach((field, n) => {
        const value = values[n]!;
        b.emit(
            storeField(
                field,
                record,
                field.access === 'inline' ? scalarRead(low, field.layout, value) : value,
            ),
        );
    });
    return record;
}

export function raiseRecord(
    low: WasmLowering,
    b: Builder,
    name: string,
    values: readonly I[],
): void {
    raise(low, b, name, errorPayloadRecord(low, b, name, values));
}

/** The index of a static function in the table, from one. Slot zero is null. */
export const table = (low: WasmLowering, name: string): number => {
    const names = low.module.table;
    let n = names.indexOf(name);
    if (n < 0) {
        n = names.length;
        names.push(name);
    }
    return n + 1;
};

/** A table slot as an i32 constant tagged with its target, so pruning can compact the table. */
export const tableIndex = (low: WasmLowering, name: string): I => ({
    op: 'i32.const',
    args: [],
    immediate: table(low, name),
    tableTarget: name,
});

/** Static bytes for a string, and the boxed string that points at them. */
export const text = (low: WasmLowering, b: Builder, value: string): I => {
    const bytes = new TextEncoder().encode(value),
        offset = low.dataEnd;
    low.module.data.push({ offset, bytes });
    low.dataEnd += bytes.length;
    const box = b.alloc(wasmRecordSize(stringBox.size));
    b.emit(storeField(referenceField('', stringBox.bytes), box, i32(offset)));
    b.emit(storeField(referenceField('', stringBox.length), box, i32(bytes.length)));
    return box;
};

/** The concrete layout kinds that a single Wasm scalar value can hold. */
const wasmScalarKinds: ReadonlySet<string> = new Set([
    'i64',
    'u64',
    'u8',
    'u32',
    'f64',
    'char',
    'bool',
]);

/** Whether a concrete layout kind is a single Wasm scalar (not String). */
export const isWasmScalarKind = (kind: string): boolean => wasmScalarKinds.has(kind);

/** The concrete layout kind when it is a single Wasm scalar, otherwise undefined. */
export const scalarKind = (low: WasmLowering, id: string): string | undefined => {
    const kind = layout(low, id).kind;
    return wasmScalarKinds.has(kind) ? kind : undefined;
};

/**
 * A scalar literal as a raw Wasm value, with the value type the layout stores. Returns undefined
 * for unit, strings and literals whose Wasm type does not match the layout.
 */
export const literalScalar = (
    low: WasmLowering,
    id: string,
    v: Parameters<typeof decodeLiteral>[0] | boolean | string | null,
): { readonly type: ValueType; readonly value: I } | undefined => {
    if (v === null || typeof v === 'string' || !scalarKind(low, id)) return undefined;
    let type: ValueType, value: I;
    if (typeof v === 'boolean') {
        type = 'i32';
        value = i32(Number(v));
    } else {
        const decoded = decodeLiteral(v);
        if (typeof decoded === 'number') {
            type = 'f64';
            value = f64(decoded);
        } else if (typeof decoded === 'bigint') {
            type = 'i64';
            value = i64(decoded);
        } else if (decoded.kind === 'char') {
            type = 'i32';
            value = i32(decoded.code);
        } else {
            type = decoded.type === 'U64' ? 'i64' : 'i32';
            value =
                decoded.type === 'U64'
                    ? i64(BigInt.asIntN(64, decoded.value))
                    : i32(Number(decoded.value));
        }
    }
    return type === scalarType(low, id) ? { type, value } : undefined;
};

export const literal = (b: Builder, v: Parameters<typeof decodeLiteral>[0] | boolean | null): I => {
    if (v === null) return unit;
    if (typeof v === 'boolean') return b.scalar(i32(Number(v)), 'i32');
    const decoded = decodeLiteral(v);
    if (typeof decoded === 'number') return b.scalar(f64(decoded), 'f64');
    if (typeof decoded === 'bigint') return b.scalar(i64(decoded), 'i64');
    if (decoded.kind === 'char') return b.scalar(i32(decoded.code), 'i32');
    return b.scalar(
        decoded.type === 'U64' ? i64(BigInt.asIntN(64, decoded.value)) : i32(Number(decoded.value)),
        decoded.type === 'U64' ? 'i64' : 'i32',
    );
};

export const variant = (low: WasmLowering, id: string, name: string) =>
    layout(low, id).fields.find((f) => f.name === name) ?? unsupported(`No variant ${name}`);

export const variantLayout = (low: WasmLowering, id: string, name: string): string => {
    const f = variant(low, id, name);
    return 'layout' in f && f.layout ? f.layout : unsupported('Missing payload');
};

export const children = (low: WasmLowering, id: string): string[] =>
    layout(low, id).fields.map((f) =>
        'layout' in f && f.layout ? f.layout : unsupported('Not a data field'),
    );

/** The layout of a vector's or a `read:` box's element, which is its only field. */
export const element = (low: WasmLowering, id: string): string =>
    (layout(low, id).fields[0] as { layout: string }).layout;

export const lensLayout = (low: WasmLowering, id: string): boolean =>
    layout(low, id).origin.kind === 'lens';

/** Whether a lens layout is a composite tuple/constructor lens rather than one location. */
export const compositeLensLayout = (low: WasmLowering, id: string): boolean => {
    const l = layout(low, id);
    return l.origin.kind === 'lens' && !l.fields.some((field) => field.name === 'read');
};

export const scalarType = (low: WasmLowering, id: string): ValueType =>
    ['i64', 'u64'].includes(layout(low, id).kind)
        ? 'i64'
        : layout(low, id).kind === 'f64'
          ? 'f64'
          : 'i32';

export const scalarRead = (low: WasmLowering, id: string, p: I): I =>
    ins(`${scalarType(low, id)}.load`, [p]);

/**
 * Rejects what cannot be lowered, and returns the memory bound in pages. Each check says what
 * it refuses, so an invalid combination of options is an error before any code is made.
 */
export function checkOptions(program: ConcreteProgram, options: WasmOptions): number {
    targetConfig(program.target);
    if (program.target.abi !== 'wasm' || program.target.toolchain.version !== wasmEncoderVersion)
        throw new BackendDiagnostic(
            'invalid-target',
            'Direct Wasm requires the current wasmTarget() profile',
        );
    if (verifyIR) verifyConcreteProgram(program);
    const max = options.maxMemoryPages ?? DEFAULT_MAX_MEMORY_PAGES;
    if (!Number.isInteger(max) || max < 1 || max > 32767)
        throw new BackendDiagnostic('invalid-wasm-memory', 'maxMemoryPages must be in [1, 32767]');
    const boundary = options.boundary;
    if (options.singleValue && (options.dispatch || options.exitCode || boundary))
        throw new BackendDiagnostic(
            'invalid-wasm-options',
            'A single result value is incompatible with dispatch, an exit status and a platform boundary',
        );
    if (options.singleValue && program.entries.length !== 1)
        throw new BackendDiagnostic(
            'invalid-wasm-options',
            'A single result value requires exactly one entry',
        );
    return max;
}

/** Finds items by id. If several have the same id, the first one is found. */
function byId<Item extends { id: string }>(items: readonly Item[]): Map<string, Item> {
    const found = new Map<string, Item>();
    for (const item of items) if (!found.has(item.id)) found.set(item.id, item);
    return found;
}

/**
 * The module before any code: its imports, memory, globals and exports, the additions a platform
 * boundary makes, and the runtime.
 */
export function startModule(
    program: ConcreteProgram,
    options: WasmOptions,
    maxPages: number,
): WasmLowering {
    const boundary = options.boundary;
    const builders = program.layouts.some((l) => l.kind === 'string_builder');
    const module: WasmModule = {
        imports: [
            { name: 'print_number', params: ['f64'], results: [] },
            { name: 'print_int', params: ['i64'], results: [] },
            { name: 'print_word', params: ['i64', 'i32'], results: [] },
            { name: 'print_char', params: ['i32'], results: [] },
            { name: 'print_string', params: ['i32', 'i32'], results: [] },
            { name: 'write_string', params: ['i32', 'i32', 'i32'], results: ['i32'] },
            { name: 'string_equal', params: ['i32', 'i32', 'i32', 'i32'], results: ['i32'] },
            { name: 'format_number', params: ['f64'], results: ['i32'] },
            { name: 'format_int', params: ['i64'], results: ['i32'] },
            { name: 'format_word', params: ['i64'], results: ['i32'] },
            { name: 'format_char', params: ['i32'], results: ['i32'] },
            { name: 'quote_string', params: ['i32', 'i32'], results: ['i32'] },
            { name: 'remainder', params: ['f64', 'f64'], results: ['f64'] },
            { name: 'putchar', params: ['i32'], results: [] },
            { name: 'trap', params: ['i32'], results: [] },
            ...(options.singleValue
                ? [
                      { name: 'result_begin', params: [], results: [] },
                      { name: 'result_end', params: [], results: [] },
                  ]
                : []),
        ].map((i) => ({ ...i, module: 'laminar' })) as WasmModule['imports'],
        functions: [],
        globals: [
            { name: 'heap', value: 16, mutable: true },
            { name: 'error', value: 0, mutable: true },
            { name: 'rng', value: -1831433054, mutable: true },
            ...(builders ? [{ name: builderList, value: 0, mutable: true }] : []),
        ],
        memory: { min: 1, max: maxPages },
        table: [],
        data: [],
        exports: [
            { name: 'allocate', kind: 'function', value: 'allocate' },
            { name: 'memory', kind: 'memory', value: '' },
            { name: 'main', kind: 'function', value: 'main' },
            { name: 'heap', kind: 'global', value: 'heap' },
            { name: 'rng', kind: 'global', value: 'rng' },
        ],
    };
    if (boundary) {
        // Boundary mode replaces standalone `main` with private bridge exports.
        module.exports = module.exports.filter((entry) => entry.name !== 'main');
        module.globals.push(
            { name: 'bridge_version', value: BRIDGE_VERSION, mutable: false },
            { name: 'bridge_cursor', value: 0, mutable: true },
            { name: 'bridge_end', value: 0, mutable: true },
            { name: 'scratch_base', value: 0, mutable: true },
            { name: 'scratch_capacity', value: 0, mutable: true },
            { name: 'scratch_cursor', value: 0, mutable: true },
            { name: 'scratch_high_water', value: 0, mutable: true },
        );
        module.exports.push(
            { name: 'bridge_version', kind: 'global', value: 'bridge_version' },
            { name: 'reset', kind: 'function', value: 'reset' },
            { name: 'scratch_reset', kind: 'function', value: 'scratch_reset' },
            { name: 'scratch_allocate', kind: 'function', value: 'scratch_allocate' },
            { name: 'scratch_base', kind: 'global', value: 'scratch_base' },
            { name: 'scratch_capacity', kind: 'global', value: 'scratch_capacity' },
            { name: 'scratch_cursor', kind: 'global', value: 'scratch_cursor' },
            { name: 'scratch_high_water', kind: 'global', value: 'scratch_high_water' },
        );
        if (boundary.hosts.length)
            module.imports.push({
                module: HOST_IMPORT_MODULE,
                name: HOST_IMPORT_NAME,
                params: ['i32', 'i32', 'i32'],
                results: ['i32'],
            });
    }
    runtime(module);
    const layouts = new Map(program.layouts.map((l) => [l.id, l]));
    const wordRecords = wordRecordLayouts(
        program,
        (id) => layouts.get(id) ?? unsupported(`Unknown layout ${id}`),
    );
    return {
        program,
        wordRecords,
        options,
        module,
        layouts,
        abis: new Map(program.abis.map((a) => [a.id, a])),
        codes: new Map(program.code.map((c, n) => [c.id, `code${n}`])),
        wrappers: new Map(program.wrappers.map((w, n) => [w.id, `wrapper${n}`])),
        wrapperDefinitions: byId(program.wrappers),
        callables: byId(program.callables),
        loans: byId(program.semantic.program.units.flatMap((u) => u.loans)),
        tagNames: [
            ...new Set(
                program.layouts
                    .filter((l) => l.kind === 'union')
                    .flatMap((l) => l.fields.map((f) => f.name)),
            ),
        ].sort(),
        descriptors: reportingDescriptors(program.semantic.program.nominalTypes),
        builders,
        dataEnd: 16,
        printerNames: new Map(),
        cloneNames: new Map(),
        equalityNames: new Map(),
        displayNames: new Map(),
        renderNames: new Map(),
        disposeNames: new Map(),
        restores: 0,
        maxPages,
        bridges: new Map(),
        constants: [],
        storagePlans: new Map(),
        moveScratchBytes: 0,
        directPlans: new Map(),
    };
}

/** The canonicalizing helper, last, if a lowered body calls it. */
export function finishModule(low: WasmLowering): WasmModule {
    // The canonicalizing helper is private and needs no import, export, table entry or
    // allocation. Emit it only when a lowered body calls it, so programs without reborrows do
    // not grow. The encoder resolves calls by name, so appending it last is fine.
    const references = (body: I[]): boolean =>
        body.some(
            (i) =>
                (i.op === 'call' && i.immediate === reborrowTargetName) ||
                references(i.args) ||
                references(i.then ?? []) ||
                references(i.else ?? []),
        );
    if (low.module.functions.some((f) => references(f.body)))
        low.module.functions.push(reborrowTarget());
    // Emit only functions reachable from exports, the start function and reachable table slots,
    // then share repeated cold failure cleanup spans among the survivors.
    pruneUnreachable(low.module);
    if (low.options.outlineColdFailures !== false) outlineFailures(low.module);
    return low.module;
}
