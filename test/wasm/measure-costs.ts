/**
 * Phase 1 measurement helper for docs/done/wasm-boxing-and-allocation-plan.md.
 *
 * Explicitly invoked, never by `bun test` itself:
 *
 *     bun test/wasm/measure-costs.ts                 # human summary, current verification setting
 *     bun test/wasm/measure-costs.ts --json          # JSON capture, current verification setting
 *     bun test/wasm/measure-costs.ts --capture-baseline test/wasm/cost-baselines.json
 *
 * It lowers the folded Wasm module with `lowerWasm`, instruments a copy between lowering and
 * `encodeWasm`, and runs both the ordinary and counted binaries with fresh instances. The
 * production host, lowered module, and ordinary binaries never contain counters.
 *
 * Allocation sites are classified from the folded instruction tree using a side table keyed by
 * allocation-call identity, without changing production lowering. Every Wasm allocation call is
 * redirected to a test-only wrapper for its category; the wrapper records entries, requested
 * bytes and aligned bytes including the eight-byte allocator header before calling `allocate`.
 * The allocator itself records totals, peak heap offset and memory growth. Host calls to the
 * exported `allocate` (for example `read_line` input frames) appear in the allocator totals and
 * the reconciliation `external` bucket.
 *
 * Counters are mutable i32 globals with an overflow flag. A negative counter or set overflow flag
 * marks the capture untrustworthy; tests require the flag to stay clear. Timings are descriptive
 * observations only.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { checkSource, compileWasmSource } from '../backend/checked-source.ts';
import { referenceRun } from '../backend/reference-run.ts';
import { compileWasmProgram } from '@/src/compiler.ts';
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { MemoryModuleHost } from '@/src/modules.ts';
import { detectTsTarget } from '@/src/backend/host.ts';
import { wasmTarget } from '@/src/backend/target.ts';
import { lowerWasm } from '@/src/backends/wasm/lower.ts';
import { encodeWasm } from '@/src/backends/wasm/encode.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import {
    call,
    func,
    get,
    i32,
    iff,
    ins,
    type Instruction as I,
    type WasmFunction,
    type WasmModule,
} from '@/src/backends/wasm/syntax.ts';
import { verifyIR } from '@/src/verification.ts';
import {
    addCounterGlobal,
    incrementCounterStatement,
    instrumentFunctionEntry,
} from './wasm-counters.ts';
import {
    expected as fixtureExpected,
    fixtures,
    input as fixtureInput,
    type Fixture,
    type Workload,
} from '@/bench/algorithms/fixtures.ts';

const repoRoot = resolve(import.meta.dir, '../..');
const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const bytesEqual = (a: Uint8Array, b: Uint8Array) =>
    a.length === b.length && a.every((byte, index) => byte === b[index]);

/** Normalize bigint/NaN/-0 differences between the reference evaluator and the JSON protocol. */
export const canonicalValue = (value: unknown): unknown => {
    if (typeof value === 'bigint')
        return Number.isSafeInteger(Number(value)) ? Number(value) : { bigint: value.toString() };
    if (typeof value === 'number')
        return Number.isNaN(value)
            ? { number: 'NaN' }
            : !Number.isFinite(value)
              ? { number: value < 0 ? '-Infinity' : 'Infinity' }
              : Object.is(value, -0)
                ? { number: '-0' }
                : value;
    if (Array.isArray(value)) return value.map(canonicalValue);
    if (value && typeof value === 'object')
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, canonicalValue(item)]),
        );
    return value;
};

// ---- Allocation site classification and instrumentation --------------------------------

export const ALLOCATION_CATEGORIES = [
    'scalarBox',
    'placeCell',
    'lensDescriptor',
    'tuple',
    'vectorData',
    'restorationEnvironment',
    'unclassified',
] as const;
export type AllocationCategory = (typeof ALLOCATION_CATEGORIES)[number];

const CATEGORY_IDS: Record<AllocationCategory, string> = {
    scalarBox: 'scalar_box',
    placeCell: 'place_cell',
    lensDescriptor: 'lens_descriptor',
    tuple: 'tuple',
    vectorData: 'vector_data',
    restorationEnvironment: 'restoration_environment',
    unclassified: 'unclassified',
};
const categoryCounter = (category: AllocationCategory, metric: string) =>
    `cost_${CATEGORY_IDS[category]}_${metric}`;
const categoryWrapper = (category: AllocationCategory) => `cost_allocate_${CATEGORY_IDS[category]}`;
const functionCounter = (slot: number, metric: string) => `cost_fn_${slot}_${metric}`;
const functionWrapper = (slot: number, category: AllocationCategory) =>
    `cost_allocate_fn_${slot}_${CATEGORY_IDS[category]}`;

const COUNTERS = {
    allocEntries: 'cost_alloc_entries',
    allocRequested: 'cost_alloc_requested',
    allocAligned: 'cost_alloc_aligned',
    peakHeap: 'cost_peak_heap',
    growthEvents: 'cost_growth_events',
    growthPages: 'cost_growth_pages',
    lensGet: 'cost_lens_get',
    lensSet: 'cost_lens_set',
    lensFinish: 'cost_lens_finish',
    dynamicCalls: 'cost_dynamic_calls',
    restorationCalls: 'cost_restoration_calls',
    disposerCalls: 'cost_disposer_calls',
    overflow: 'cost_overflow',
} as const;

type StoreInfo = { op: string; offset: number | undefined; value: I };
type Site = {
    fn: WasmFunction;
    alloc: I;
    local: string | undefined;
    size: number | undefined;
    stores: StoreInfo[];
};

const STORE_OPS = new Set(['i32.store', 'i64.store', 'f64.store', 'i32.store8']);
const isStore = (instruction: I) => STORE_OPS.has(instruction.op);
const isAllocateCall = (instruction: I) =>
    instruction.op === 'call' && instruction.immediate === 'allocate';
const isConstant = (instruction: I, value: number) =>
    instruction.op === 'i32.const' && Number(instruction.immediate) === value;

/** Allocate calls inside an instruction's operands, not inside its nested block arrays. */
const directAllocateCalls = (instruction: I, out: I[] = []): I[] => {
    if (isAllocateCall(instruction)) out.push(instruction);
    for (const argument of instruction.args) directAllocateCalls(argument, out);
    return out;
};

const visitInstructionArrays = (array: I[], visit: (array: I[], index: number) => void): void => {
    for (let index = 0; index < array.length; index++) visit(array, index);
    for (const instruction of array) {
        if (instruction.then) visitInstructionArrays(instruction.then, visit);
        if (instruction.else) visitInstructionArrays(instruction.else, visit);
    }
};

/** Stores immediately following an allocation that write through its returned local. */
const followingStores = (array: I[], index: number, local: string): StoreInfo[] => {
    const stores: StoreInfo[] = [];
    for (let at = index + 1; at < array.length; at++) {
        const instruction = array[at]!;
        if (!isStore(instruction)) break;
        const address = instruction.args[0];
        if (address?.op === 'local.get' && address.immediate === local) {
            stores.push({
                op: instruction.op,
                offset:
                    instruction.immediate === undefined ? undefined : Number(instruction.immediate),
                value: instruction.args[1]!,
            });
            continue;
        }
        // A disposer header store at local - 4 or local - 8 may precede value fields.
        if (
            address?.op === 'i32.sub' &&
            address.args[0]?.op === 'local.get' &&
            address.args[0].immediate === local &&
            address.args[1]?.op === 'i32.const'
        )
            continue;
        break;
    }
    return stores;
};

const collectSites = (module: WasmModule): Site[] => {
    const sites: Site[] = [];
    for (const fn of module.functions)
        visitInstructionArrays(fn.body, (array, index) => {
            const statement = array[index]!;
            const allocs = directAllocateCalls(statement);
            if (!allocs.length) return;
            const local =
                statement.op === 'local.set' &&
                statement.args.length === 1 &&
                isAllocateCall(statement.args[0]) &&
                allocs.length === 1
                    ? String(statement.immediate)
                    : undefined;
            for (const alloc of allocs) {
                const sizeInstruction = alloc.args[0];
                const size =
                    sizeInstruction?.op === 'i32.const'
                        ? Number(sizeInstruction.immediate)
                        : undefined;
                sites.push({
                    fn,
                    alloc,
                    local,
                    size,
                    stores: local ? followingStores(array, index, local) : [],
                });
            }
        });
    return sites;
};

const isLensDescriptor = (site: Site): boolean =>
    site.size === 24 &&
    site.stores.length === 6 &&
    site.stores.every((store, index) => store.offset === index * 4) &&
    site.stores[0]!.value.op === 'i32.const' &&
    Number(site.stores[0]!.value.immediate) >= 0 &&
    Number(site.stores[0]!.value.immediate) <= 6 &&
    isConstant(site.stores[5]!.value, 0);

const VECTOR_STRIDES = new Set([1, 4, 8, 16, 32]);
const isVectorStrideMul = (expression: I | undefined): boolean =>
    expression?.op === 'i32.mul' &&
    expression.args.length === 2 &&
    expression.args.some(
        (argument) => argument.op === 'i32.const' && VECTOR_STRIDES.has(Number(argument.immediate)),
    );

const siteKey = (site: Site) =>
    site.local === undefined ? undefined : `${site.fn.name}\0${site.local}`;

const classifySites = (sites: Site[]): Map<I, AllocationCategory> => {
    const cellTargets = new Set<string>();
    const restorationEnvironments = new Set<string>();
    for (const site of sites) {
        if (!isLensDescriptor(site)) continue;
        const kind = Number(site.stores[0]!.value.immediate);
        if (kind === 0) {
            const target = site.stores[1]!.value;
            if (target.op === 'local.get' && target.immediate !== undefined)
                cellTargets.add(`${site.fn.name}\0${String(target.immediate)}`);
        } else if (kind === 4) {
            const env = site.stores[4]!.value;
            if (env.op === 'local.get' && env.immediate !== undefined)
                restorationEnvironments.add(`${site.fn.name}\0${String(env.immediate)}`);
        }
    }
    const classify = (site: Site): AllocationCategory => {
        if (isLensDescriptor(site)) return 'lensDescriptor';
        const key = siteKey(site);
        if (key && restorationEnvironments.has(key)) return 'restorationEnvironment';
        if (key && cellTargets.has(key)) return 'placeCell';
        if (site.size !== undefined) {
            const first = site.stores[0];
            // Scalar stores omit the offset immediate; aggregate words stores always carry one.
            if (site.size === 8 && site.stores.length === 1 && first?.offset === undefined)
                return 'scalarBox';
            if (
                site.stores.length >= 2 &&
                site.stores.every(
                    (store, index) => store.op === 'i32.store' && store.offset === index * 4,
                ) &&
                site.stores.some((store) => store.value.op !== 'i32.const')
            )
                return 'tuple';
            return 'unclassified';
        }
        if (isVectorStrideMul(site.alloc.args[0])) return 'vectorData';
        return 'unclassified';
    };
    return new Map(sites.map((site) => [site.alloc, classify(site)]));
};

const globalGet = (name: string): I => ins('global.get', [], name);
const globalSet = (name: string, value: I): I => ins('global.set', [value], name);
const setLocal = (name: string, value: I): I => ins('local.set', [value], name);
const incrementOne = (name: string): I[] => [
    incrementCounterStatement(name),
    iff(ins('i32.lt_s', [globalGet(name), i32(0)]), [globalSet(COUNTERS.overflow, i32(1))]),
];
const addToGlobal = (name: string, delta: I, temp: string): I[] => [
    setLocal(temp, ins('i32.add', [globalGet(name), delta])),
    globalSet(name, get(temp)),
    iff(ins('i32.lt_s', [get(temp), i32(0)]), [globalSet(COUNTERS.overflow, i32(1))]),
];

const containsOp = (instruction: I, op: string): boolean =>
    instruction.op === op ||
    instruction.args.some((argument) => containsOp(argument, op)) ||
    (instruction.then ?? []).some((one) => containsOp(one, op)) ||
    (instruction.else ?? []).some((one) => containsOp(one, op));

const directlyContainsCallIndirect = (instruction: I): boolean =>
    instruction.op === 'call_indirect' || instruction.args.some(directlyContainsCallIndirect);

const instrumentCallIndirects = (array: I[], counter: string): I[] => {
    const out: I[] = [];
    for (const instruction of array) {
        if (directlyContainsCallIndirect(instruction)) out.push(...incrementOne(counter));
        out.push({
            ...instruction,
            then: instruction.then ? instrumentCallIndirects(instruction.then, counter) : undefined,
            else: instruction.else ? instrumentCallIndirects(instruction.else, counter) : undefined,
        });
    }
    return out;
};

/**
 * Rewrites an instruction tree. Avoids double-rewriting nested blocks: `rewriteInstruction`
 * already descends into `then` and `else`, so the outer loop only calls it.
 */
const rewriteAllocateInFunction = (
    body: I[],
    categories: Map<I, AllocationCategory>,
    functionWrappers?: Map<I, string>,
): void => {
    const rewriteInstruction = (instruction: I): void => {
        if (isAllocateCall(instruction)) {
            instruction.immediate =
                functionWrappers?.get(instruction) ??
                categoryWrapper(categories.get(instruction) ?? 'unclassified');
            return;
        }
        for (const argument of instruction.args) rewriteInstruction(argument);
        if (instruction.then) for (const nested of instruction.then) rewriteInstruction(nested);
        if (instruction.else) for (const nested of instruction.else) rewriteInstruction(nested);
    };
    for (const instruction of body) rewriteInstruction(instruction);
};

const instrumentGrowth = (fn: WasmFunction): void => {
    const temp = '__cost_tmp';
    const grow = '__cost_grow';
    fn.locals.push({ name: temp, type: 'i32' }, { name: grow, type: 'i32' });
    const growIndex = fn.body.findIndex((instruction) => containsOp(instruction, 'memory.grow'));
    if (growIndex < 0) throw Error(`${fn.name} has no memory.grow`);
    fn.body.splice(
        growIndex,
        1,
        setLocal(grow, i32(0)),
        iff(ins('i32.gt_u', [get('pages'), ins('memory.size')]), [
            setLocal(grow, ins('i32.sub', [get('pages'), ins('memory.size')])),
            iff(ins('i32.eq', [ins('memory.grow', [get(grow)]), i32(-1)]), [
                ins('call', [i32(1)], 'trap'),
                ins('unreachable'),
            ]),
        ]),
        iff(get(grow), [
            ...incrementOne(COUNTERS.growthEvents),
            ...addToGlobal(COUNTERS.growthPages, get(grow), temp),
        ]),
    );
};

const instrumentAllocate = (module: WasmModule): void => {
    const fn = module.functions.find((candidate) => candidate.name === 'allocate');
    if (!fn) throw Error('Missing runtime function allocate');
    const temp = '__cost_tmp';
    fn.locals.push({ name: temp, type: 'i32' });
    fn.body.unshift(
        ...incrementOne(COUNTERS.allocEntries),
        ...addToGlobal(COUNTERS.allocRequested, get('p0'), temp),
    );
    const endIndex = fn.body.findIndex(
        (instruction) => instruction.op === 'local.set' && instruction.immediate === 'end',
    );
    if (endIndex < 0) throw Error('allocate has no end assignment');
    fn.body.splice(
        endIndex + 1,
        0,
        ...addToGlobal(COUNTERS.allocAligned, ins('i32.sub', [get('end'), get('old')]), temp),
        iff(ins('i32.gt_u', [get('end'), globalGet(COUNTERS.peakHeap)]), [
            globalSet(COUNTERS.peakHeap, get('end')),
        ]),
    );
    instrumentGrowth(fn);
    const scratch = module.functions.find((candidate) => candidate.name === 'scratch_allocate');
    if (scratch) instrumentGrowth(scratch);
};

const categoryWrapperFunction = (category: AllocationCategory): WasmFunction => {
    const fn = func(categoryWrapper(category), 1);
    const temp = '__cost_tmp';
    fn.locals = [{ name: temp, type: 'i32' }];
    const aligned = ins('i32.and', [ins('i32.add', [get('p0'), i32(15)]), i32(-8)]);
    fn.body = [
        ...incrementOne(categoryCounter(category, 'entries')),
        ...addToGlobal(categoryCounter(category, 'requested'), get('p0'), temp),
        ...addToGlobal(categoryCounter(category, 'aligned'), aligned, temp),
        call('allocate', get('p0')),
    ];
    return fn;
};

export type FunctionAttribution = { name: string; origin: string };
export type InstrumentOptions = {
    /**
     * Also count allocation sites by the lowered function that contains them. The origin is
     * carried into the snapshot so attribution does not depend on a module function index.
     */
    functions?: readonly FunctionAttribution[];
};

/**
 * A counted copy of a lowered module. Classification and rewriting happen only on this copy;
 * the input module is cloned and untouched.
 */
export function instrumentModule(
    module: WasmModule,
    instrumentOptions: InstrumentOptions = {},
): WasmModule {
    const counted = structuredClone(module);
    const heapInitial = counted.globals.find((global) => global.name === 'heap')?.value;
    if (heapInitial === undefined) throw Error('Module has no heap global');
    for (const name of [
        COUNTERS.allocEntries,
        COUNTERS.allocRequested,
        COUNTERS.allocAligned,
        COUNTERS.growthEvents,
        COUNTERS.growthPages,
        COUNTERS.lensGet,
        COUNTERS.lensSet,
        COUNTERS.lensFinish,
        COUNTERS.dynamicCalls,
        COUNTERS.restorationCalls,
        COUNTERS.disposerCalls,
        COUNTERS.overflow,
    ])
        addCounterGlobal(counted, name);
    addCounterGlobal(counted, COUNTERS.peakHeap, heapInitial);
    for (const category of ALLOCATION_CATEGORIES)
        for (const metric of ['entries', 'requested', 'aligned'])
            addCounterGlobal(counted, categoryCounter(category, metric));

    const sites = collectSites(counted);
    const categories = classifySites(sites);
    const functionSlots = new Map(
        instrumentOptions.functions?.map((entry, slot) => [entry.name, slot]) ?? [],
    );
    const functionWrappers = new Map<I, string>();
    const attributedWrappers: WasmFunction[] = [];
    if (instrumentOptions.functions) {
        const used = new Map<string, { slot: number; categories: Set<AllocationCategory> }>();
        for (const site of sites) {
            const slot = functionSlots.get(site.fn.name);
            if (slot === undefined) continue;
            let entry = used.get(site.fn.name);
            if (!entry) {
                entry = { slot, categories: new Set() };
                used.set(site.fn.name, entry);
            }
            const category = categories.get(site.alloc) ?? 'unclassified';
            entry.categories.add(category);
            functionWrappers.set(site.alloc, functionWrapper(slot, category));
        }
        for (const { slot, categories: usedCategories } of used.values()) {
            for (const metric of ['entries', 'requested', 'aligned'])
                addCounterGlobal(counted, functionCounter(slot, metric));
            for (const category of usedCategories) {
                const fn = func(functionWrapper(slot, category), 1);
                const temp = '__cost_tmp';
                fn.locals = [{ name: temp, type: 'i32' }];
                const aligned = ins('i32.and', [ins('i32.add', [get('p0'), i32(15)]), i32(-8)]);
                fn.body = [
                    ...incrementOne(functionCounter(slot, 'entries')),
                    ...addToGlobal(functionCounter(slot, 'requested'), get('p0'), temp),
                    ...addToGlobal(functionCounter(slot, 'aligned'), aligned, temp),
                    call(categoryWrapper(category), get('p0')),
                ];
                attributedWrappers.push(fn);
            }
        }
    }
    for (const fn of counted.functions)
        rewriteAllocateInFunction(fn.body, categories, functionWrappers);

    instrumentAllocate(counted);
    instrumentFunctionEntry(counted, 'lens_get', COUNTERS.lensGet, COUNTERS.overflow, true);
    instrumentFunctionEntry(counted, 'lens_set', COUNTERS.lensSet, COUNTERS.overflow, true);
    instrumentFunctionEntry(counted, 'lens_finish', COUNTERS.lensFinish, COUNTERS.overflow, true);
    for (const fn of counted.functions) {
        const counter =
            fn.name === 'lens_finish'
                ? COUNTERS.restorationCalls
                : fn.name === 'drop_value' || fn.name.startsWith('dispose')
                  ? COUNTERS.disposerCalls
                  : COUNTERS.dynamicCalls;
        fn.body = instrumentCallIndirects(fn.body, counter);
    }
    for (const category of ALLOCATION_CATEGORIES)
        counted.functions.push(categoryWrapperFunction(category));
    counted.functions.push(...attributedWrappers);
    return counted;
}

// ---- Cost snapshot -----------------------------------------------------------------------

export type CategoryBytes = { entries: number; requestedBytes: number; alignedBytes: number };
export type FunctionCost = CategoryBytes & { origin: string };
export type CostSnapshot = {
    allocations: {
        entries: number;
        requestedBytes: number;
        alignedBytes: number;
        byCategory: Record<AllocationCategory, CategoryBytes>;
        external: CategoryBytes;
    };
    heap: {
        startOffset: number;
        peakOffset: number;
        highWaterBytes: number;
        cumulativeBytes: number;
        growthEvents: number;
        growthPages: number;
        growthBytes: number;
        finalMemoryBytes: number;
        finalMemoryPages: number;
    };
    /** Present when the module exposes the private bridge scratch globals. */
    scratch?: { capacityBytes: number; highWaterBytes: number };
    lensOps: { get: number; set: number; finish: number };
    dynamicCalls: { wrapper: number; restoration: number; disposer: number };
    overflow: boolean;
    reconciled: boolean;
    /** Present when instrumentation attributed allocation sites by lowered function. */
    functions?: FunctionCost[];
};

export const readCostCounters = (
    instance: WebAssembly.Instance,
    startOffset: number,
    module: WasmModule,
    functions?: readonly FunctionAttribution[],
): CostSnapshot => {
    const exports = instance.exports as Record<string, unknown>;
    let overflow = false;
    const read = (name: string): number => {
        const global = exports[name] as WebAssembly.Global | undefined;
        if (!global) throw Error(`Missing counter export ${name}`);
        const raw = Number(global.value);
        if (raw < 0) overflow = true;
        return raw >>> 0;
    };
    overflow ||= Number((exports[COUNTERS.overflow] as WebAssembly.Global).value) !== 0;
    const entries = read(COUNTERS.allocEntries);
    const requestedBytes = read(COUNTERS.allocRequested);
    const alignedBytes = read(COUNTERS.allocAligned);
    let siteEntries = 0,
        siteRequested = 0,
        siteAligned = 0;
    const byCategory = {} as Record<AllocationCategory, CategoryBytes>;
    for (const category of ALLOCATION_CATEGORIES) {
        const bucket = {
            entries: read(categoryCounter(category, 'entries')),
            requestedBytes: read(categoryCounter(category, 'requested')),
            alignedBytes: read(categoryCounter(category, 'aligned')),
        };
        byCategory[category] = bucket;
        siteEntries += bucket.entries;
        siteRequested += bucket.requestedBytes;
        siteAligned += bucket.alignedBytes;
    }
    if (siteEntries > entries || siteRequested > requestedBytes || siteAligned > alignedBytes)
        throw Error(
            `Allocation buckets exceed allocator totals: sites=${JSON.stringify({ siteEntries, siteRequested, siteAligned })} totals=${JSON.stringify({ entries, requestedBytes, alignedBytes })}`,
        );
    const external = {
        entries: entries - siteEntries,
        requestedBytes: requestedBytes - siteRequested,
        alignedBytes: alignedBytes - siteAligned,
    };
    const peakOffset = read(COUNTERS.peakHeap);
    const growthEvents = read(COUNTERS.growthEvents);
    const growthPages = read(COUNTERS.growthPages);
    const memory = exports.memory as WebAssembly.Memory;
    const finalMemoryBytes = memory.buffer.byteLength;
    const finalMemoryPages = finalMemoryBytes / 65536;
    const scratchCapacity = exports.scratch_capacity as WebAssembly.Global | undefined;
    const scratchHighWater = exports.scratch_high_water as WebAssembly.Global | undefined;
    const scratch =
        scratchCapacity && scratchHighWater
            ? {
                  capacityBytes: Number(scratchCapacity.value) >>> 0,
                  highWaterBytes: Number(scratchHighWater.value) >>> 0,
              }
            : undefined;
    let attributed: FunctionCost[] | undefined;
    if (functions) {
        attributed = [];
        for (const [slot, entry] of functions.entries()) {
            const counter = functionCounter(slot, 'entries');
            if (!exports[counter]) continue;
            const bucket = {
                entries: read(counter),
                requestedBytes: read(functionCounter(slot, 'requested')),
                alignedBytes: read(functionCounter(slot, 'aligned')),
            };
            if (bucket.entries || bucket.requestedBytes || bucket.alignedBytes)
                attributed.push({ origin: entry.origin, ...bucket });
        }
        attributed.sort(
            (a, b) =>
                b.alignedBytes - a.alignedBytes ||
                b.entries - a.entries ||
                a.origin.localeCompare(b.origin),
        );
    }
    return {
        allocations: { entries, requestedBytes, alignedBytes, byCategory, external },
        heap: {
            startOffset,
            peakOffset,
            highWaterBytes: Math.max(0, peakOffset - startOffset),
            cumulativeBytes: alignedBytes,
            growthEvents,
            growthPages,
            growthBytes: growthPages * 65536,
            finalMemoryBytes,
            finalMemoryPages,
        },
        ...(scratch ? { scratch } : {}),
        lensOps: {
            get: read(COUNTERS.lensGet),
            set: read(COUNTERS.lensSet),
            finish: read(COUNTERS.lensFinish),
        },
        dynamicCalls: {
            wrapper: read(COUNTERS.dynamicCalls),
            restoration: read(COUNTERS.restorationCalls),
            disposer: read(COUNTERS.disposerCalls),
        },
        overflow,
        reconciled:
            siteEntries + external.entries === entries &&
            siteRequested + external.requestedBytes === requestedBytes &&
            siteAligned + external.alignedBytes === alignedBytes &&
            module.memory.min + growthPages <= finalMemoryPages,
        ...(attributed ? { functions: attributed } : {}),
    };
};

// ---- Uninstrumented binary analysis ------------------------------------------------------

export const CODE_CATEGORIES = [
    'generated',
    'constantBuild',
    'wrapper',
    'printer',
    'display',
    'clone',
    'disposer',
    'equality',
    'restore',
    'bridge',
    'failure',
    'runtime',
    'entry',
    'other',
] as const;
export type CodeCategory = (typeof CODE_CATEGORIES)[number];
export type BodyCategorySummary = { functions: number; bytes: number };
export const HELPER_CATEGORIES = [
    'wrapper',
    'printer',
    'display',
    'clone',
    'disposer',
    'equality',
    'restore',
    'bridge',
    'failure',
] as const;
export type HelperCategory = (typeof HELPER_CATEGORIES)[number];
export type BinaryBreakdown = {
    binaryBytes: number;
    codeSectionBytes: number;
    customSectionBytes: number;
    totalBodyBytes: number;
    bodies: Record<CodeCategory, BodyCategorySummary>;
    /** Reusable helper bodies: wrappers, printers, clone/display/equality/disposer/restore/bridge/failure. */
    helpers: BodyCategorySummary;
    /** The largest function bodies by encoded bytes, deterministic by name for ties. */
    largestBodies: { name: string; bytes: number }[];
};

const runtimeFunctionNames = new Set([
    'allocate',
    'lens_get',
    'lens_set',
    'lens_finish',
    'word_length',
    'write_word',
    'make_union',
    'drop_value',
    'reborrow_target',
    'relocate_scratch',
    'scratch_reset',
    'scratch_allocate',
]);

const codeCategory = (name: string): CodeCategory => {
    if (/^code\d+(?:_direct)?$/.test(name)) return 'generated';
    if (/^code\d+_build$/.test(name)) return 'constantBuild';
    if (/^wrapper\d+$/.test(name)) return 'wrapper';
    if (/^print\d+$/.test(name)) return 'printer';
    if (name === 'keep_string' || name === 'show_float') return 'display';
    if (/^copy\d+$/.test(name)) return 'clone';
    if (/^dispose\d+$/.test(name)) return 'disposer';
    if (/^equal\d+$/.test(name)) return 'equality';
    if (/^restore\d+$/.test(name)) return 'restore';
    if (/^bridge_(?:size|write|read)_\d+$/.test(name)) return 'bridge';
    if (/^failcleanup\d+$/.test(name)) return 'failure';
    if (runtimeFunctionNames.has(name)) return 'runtime';
    if (
        name === 'main' ||
        name === 'reset' ||
        name === 'constants_start' ||
        /^entry_\d+$/.test(name)
    )
        return 'entry';
    return 'other';
};

const readUnsigned = (bytes: Uint8Array, position: number): [number, number] => {
    let value = 0,
        shift = 0;
    for (;;) {
        const byte = bytes[position++]!;
        value |= (byte & 0x7f) << shift;
        if (!(byte & 0x80)) return [value >>> 0, position];
        shift += 7;
    }
};

/** Parse sections and function bodies of an uninstrumented Wasm binary. */
export function binaryBreakdown(
    bytes: Uint8Array,
    functionNames: readonly string[],
): BinaryBreakdown {
    let position = 8;
    let codeSectionBytes = 0,
        customSectionBytes = 0;
    let bodySizes: number[] = [];
    while (position < bytes.length) {
        const id = bytes[position++]!;
        const [payloadLength, payloadStart] = readUnsigned(bytes, position);
        const payloadEnd = payloadStart + payloadLength;
        if (id === 10) {
            codeSectionBytes = payloadLength;
            let at = payloadStart;
            const [count, bodiesStart] = readUnsigned(bytes, at);
            at = bodiesStart;
            bodySizes = [];
            for (let body = 0; body < count; body++) {
                const [size, next] = readUnsigned(bytes, at);
                bodySizes.push(size);
                at = next + size;
            }
            if (at !== payloadEnd) throw Error('Code section body lengths do not match payload');
        } else if (id === 0) {
            customSectionBytes += payloadLength;
        }
        position = payloadEnd;
    }
    if (bodySizes.length !== functionNames.length)
        throw Error(
            `Binary has ${bodySizes.length} function bodies, module has ${functionNames.length}`,
        );
    const bodies = Object.fromEntries(
        CODE_CATEGORIES.map((category) => [category, { functions: 0, bytes: 0 }]),
    ) as Record<CodeCategory, BodyCategorySummary>;
    let totalBodyBytes = 0;
    bodySizes.forEach((size, index) => {
        const category = codeCategory(functionNames[index]!);
        bodies[category].functions++;
        bodies[category].bytes += size;
        totalBodyBytes += size;
    });
    const helpers: BodyCategorySummary = { functions: 0, bytes: 0 };
    for (const category of HELPER_CATEGORIES) {
        helpers.functions += bodies[category].functions;
        helpers.bytes += bodies[category].bytes;
    }
    const largestBodies = bodySizes
        .map((size, index) => ({ name: functionNames[index]!, bytes: size }))
        .sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
        .slice(0, 8);
    return {
        binaryBytes: bytes.length,
        codeSectionBytes,
        customSectionBytes,
        totalBodyBytes,
        bodies,
        helpers,
        largestBodies,
    };
}

// ---- Fixtures ----------------------------------------------------------------------------

export type SmallFixture = {
    name: string;
    /** The fixed data size, if any; iteration counts vary independently of it. */
    dataSize: number | null;
    source: (iterations: number) => string;
};
export const SMALL_ITERATIONS = [0, 1, 8, 64] as const;

export const SMALL_FIXTURES: readonly SmallFixture[] = [
    {
        name: 'scalar recurrence',
        dataSize: null,
        source: (
            n,
        ) => `fn rec(n, x, y) { if n == 0 { x } else { rec(n - 1, y, (x * 3 + y) % 1000000007) } }
{ rec(${n}, 1, 2) }`,
    },
    {
        name: 'fixed vector reads and swaps',
        dataSize: 8,
        source: (n) => `fn spin(i, n, acc, mut ~v) {
  if i == n { acc } else {
    let a = dup(~v[i % 8])
    let b = dup(~v[(i + 3) % 8])
    Vector.swapElements(i % 8, (i + 5) % 8, ~v)
    spin(i + 1, n, (acc * 31 + a * 7 + b) % 1000000007, ~v)
  }
}
{
  let mut v = [:3, 1, 4, 1, 5, 9, 2, 6:]
  let acc = spin(0, ${n}, 0, ~v)
  (acc, v)
}`,
    },
    {
        name: 'pairs copied into scratch',
        dataSize: 8,
        source: (n) => `fn copy(i, n, mut ~src, mut ~scratch) {
  if i == n { () } else {
    let j = i % 8
    scratch[j] := dup(~src[(j + 1) % 8])
    copy(i + 1, n, ~src, ~scratch)
  }
}
{
  let mut src = [:(1, 10), (2, 20), (3, 30), (4, 40), (5, 50), (6, 60), (7, 70), (8, 80):]
  let mut scratch = Vector.array(8, (0, 0))
  copy(0, ${n}, ~src, ~scratch)
  (src, scratch)
}`,
    },
    {
        name: 'value allocated in the last iteration',
        dataSize: null,
        source: (n) => `fn build(n, acc) {
  let cell = (dup(n), dup(acc))
  if n == 0 { cell } else { build(n - 1, (acc + n) % 1000000007) }
}
fn readAt(i, mut ~v) { dup(~v[i]) }
{
  let last = build(${n}, 0)
  print("built")
  try {
    let mut v = [:7:]
    let extra = readAt(${n}, ~v)
    (last, extra)
  } catch { IndexOutOfBounds({index, length}) -> (last, index + length) }
}`,
    },
];

export type WorkloadCase = {
    name: string;
    workload: 'mergesort' | 'avl-tree';
    fixtureId: string;
    batches: number;
};
export const WORKLOAD_CASES: readonly WorkloadCase[] = [
    {
        name: 'sort-random-256 batches 1',
        workload: 'mergesort',
        fixtureId: 'sort-random-256',
        batches: 1,
    },
    {
        name: 'avl-tree-sorted-256 batches 1',
        workload: 'avl-tree',
        fixtureId: 'avl-tree-sorted-256',
        batches: 1,
    },
    {
        name: 'sort-random-256 batches 8',
        workload: 'mergesort',
        fixtureId: 'sort-random-256',
        batches: 8,
    },
    {
        name: 'avl-tree-sorted-256 batches 2',
        workload: 'avl-tree',
        fixtureId: 'avl-tree-sorted-256',
        batches: 2,
    },
];

const fixtures256 = fixtures([256], 1729);
const fixtureById = (id: string): Fixture => {
    const fixture = fixtures256.find((candidate) => candidate.id === id);
    if (!fixture) throw Error(`Missing fixture ${id}`);
    return fixture;
};

// ---- Measurement -------------------------------------------------------------------------

export type Outcome = { results: unknown; output: string };
export type Measurement = {
    name: string;
    outcome: Outcome;
    binary: BinaryBreakdown;
    binaryHash: string;
    binaryBytes: number;
    valid: boolean;
    countedMatchesOrdinary: boolean;
    counters: CostSnapshot;
    timings: { compileMs: number; runMs: number };
};
export type SmallMeasurement = Measurement & {
    iterations: number;
    dataSize: number | null;
    sourceHash: string;
};
export type WorkloadMeasurement = Measurement & {
    workload: Workload;
    fixtureId: string;
    batches: number;
    inputHash: string;
    sourceHash: string;
};
export type Capture = {
    verification: boolean;
    smallCases: SmallMeasurement[];
    workloads: WorkloadMeasurement[];
};

type PreparedProgram = {
    module: WasmModule;
    ordinaryBytes: Uint8Array<ArrayBuffer>;
    countedBytes: Uint8Array<ArrayBuffer>;
    compileMs: number;
};

const stdinFactory = (text: string) => {
    const lines = text.split('\n');
    let cursor = 0;
    return () => lines[cursor++] ?? '';
};

const prepareLowered = (
    module: WasmModule,
    bytes: Uint8Array<ArrayBuffer>,
    compileMs: number,
): PreparedProgram => {
    const unchecked = encodeWasm(module);
    if (!bytesEqual(unchecked, bytes))
        throw Error('Re-encoding the uninstrumented lowered module changed the binary');
    const counted = encodeWasm(instrumentModule(module));
    if (!bytesEqual(encodeWasm(module), bytes))
        throw Error('Instrumentation mutated the production lowered module');
    return { module, ordinaryBytes: bytes, countedBytes: counted, compileMs };
};

const runSingle = (
    prepared: PreparedProgram,
    label: string,
    stdin: string | undefined,
    expectedOutcome: (outcome: Outcome) => void,
): Measurement => {
    const runStart = performance.now();
    const ordinary = runWasm(
        prepared.ordinaryBytes,
        stdin === undefined ? {} : { stdin: stdinFactory(stdin) },
    );
    const runMs = performance.now() - runStart;
    const counted = runWasm(
        prepared.countedBytes,
        stdin === undefined ? {} : { stdin: stdinFactory(stdin) },
    );
    if (
        ordinary.text !== counted.text ||
        JSON.stringify(ordinary.results) !== JSON.stringify(counted.results)
    )
        throw Error(`${label}: counted build disagreed with ordinary build`);
    const outcome: Outcome = {
        results: canonicalValue(ordinary.results),
        output: ordinary.output,
    };
    expectedOutcome(outcome);
    const valid =
        WebAssembly.validate(prepared.ordinaryBytes) && WebAssembly.validate(prepared.countedBytes);
    if (!valid) throw Error(`${label}: wasm binary failed validation`);
    const startOffset = prepared.module.globals.find((global) => global.name === 'heap')!.value;
    const counters = readCostCounters(counted.instance, startOffset, prepared.module);
    const binary = binaryBreakdown(
        prepared.ordinaryBytes,
        prepared.module.functions.map((fn) => fn.name),
    );
    return {
        name: label,
        outcome,
        binary,
        binaryHash: sha256(prepared.ordinaryBytes),
        binaryBytes: prepared.ordinaryBytes.length,
        valid,
        countedMatchesOrdinary: true,
        counters,
        timings: { compileMs: prepared.compileMs, runMs },
    };
};

export type SmallMeasureOptions = {
    /** Test-only build that poisons reclaimed arena bytes before reuse. */
    poisonReclaimed?: boolean;
};

export const measureSmall = (
    fixture: SmallFixture,
    iterations: number,
    measureOptions: SmallMeasureOptions = {},
): SmallMeasurement => {
    const source = checkedEntry(fixture.source(iterations));
    const poison = measureOptions.poisonReclaimed === true;
    const compileStart = performance.now();
    const compiled = compileWasmSource(source, {
        maxMemoryPages: 4096,
        optimization: { optimize: true },
        ...(poison ? { poisonReclaimed: true } : {}),
    });
    const module = lowerWasm(compiled.concrete(), {
        maxMemoryPages: 4096,
        ...(poison ? { poisonReclaimed: true } : {}),
    });
    const compileMs = performance.now() - compileStart;
    const prepared = prepareLowered(module, compiled.bytes, compileMs);
    const reference = referenceRun(checkSource(source));
    const measurement = runSingle(
        prepared,
        `${fixture.name} @ ${iterations}`,
        undefined,
        (outcome) => {
            if (
                JSON.stringify(canonicalValue(reference.result)) !==
                    JSON.stringify(canonicalValue((outcome.results as unknown[])[0])) ||
                reference.output !== outcome.output
            )
                throw Error(
                    `${fixture.name} @ ${iterations}: Wasm outcome disagreed with reference: wasm=${JSON.stringify(outcome)} reference=${JSON.stringify({ results: [canonicalValue(reference.result)], output: reference.output })}`,
                );
        },
    );
    return {
        ...measurement,
        iterations,
        dataSize: fixture.dataSize,
        sourceHash: sha256(source),
    };
};

type WorkloadBuild = {
    source: string;
    concrete: ConcreteProgram;
    prepared: PreparedProgram;
};
const workloadBuilds = new Map<Workload, WorkloadBuild | { error: Error }>();

/** The checked concrete program for a benchmark workload, shared by size and cost tests. */
export const workloadConcrete = (workload: Workload): WorkloadBuild => {
    try {
        return prepareWorkload(workload);
    } catch (error) {
        throw error instanceof Error ? error : Error(String(error));
    }
};

const prepareWorkload = (workload: Workload): WorkloadBuild => {
    const cached = workloadBuilds.get(workload);
    if (cached) {
        if ('error' in cached) throw cached.error;
        return cached;
    }
    try {
        const benchRoot = join(repoRoot, 'bench/algorithms');
        const platformRoot = join(benchRoot, 'platform');
        // Source line endings and paths must not change the captured baseline.
        const readText = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
        const text = (name: string) => readText(join(platformRoot, name));
        const source = checkedEntry(
            readText(join(benchRoot, 'laminar/io.lm')) +
                '\n' +
                readText(join(benchRoot, `laminar/${workload}.lm`)),
        );
        // The order of the compiled functions follows the module paths, so the paths that the compiler
        // sees must not depend on where the repository is checked out.
        const virtualRoot = '/laminar/bench/algorithms';
        const virtualPlatform = `${virtualRoot}/platform`;
        const contractPath = `${virtualPlatform}/platform.lm`;
        const configPath = `${virtualPlatform}/platform.json`;
        const applicationPath = `${virtualRoot}/laminar/${workload}.lm`;
        const host = new MemoryModuleHost({
            [contractPath]: text('platform.lm'),
            [configPath]: text('platform.json'),
            [`${virtualPlatform}/Console.lm`]: text('Console.lm'),
        });
        const compileStart = performance.now();
        const project = preparePlatformProject({
            root: { id: applicationPath, path: applicationPath, text: source },
            contract: { id: contractPath, path: contractPath, text: text('platform.lm') },
            config: { id: configPath, path: configPath, text: text('platform.json') },
            host,
            profile: 'ts-node',
            target: detectTsTarget(),
            typeErrors: 'strict',
        });
        const compiled = compileWasmProgram(project.program, project.checked.graph.sources, {
            target: wasmTarget({ stdin: true }),
            maxMemoryPages: 16384,
            optimization: { optimize: true },
        });
        const concrete = compiled.concrete();
        const module = lowerWasm(concrete, { maxMemoryPages: 16384 });
        const compileMs = performance.now() - compileStart;
        const prepared = prepareLowered(module, compiled.bytes, compileMs);
        const result = { source, concrete, prepared };
        workloadBuilds.set(workload, result);
        return result;
    } catch (error) {
        const failure = error instanceof Error ? error : Error(String(error));
        workloadBuilds.set(workload, { error: failure });
        throw failure;
    }
};

export const measureWorkload = (definition: WorkloadCase): WorkloadMeasurement => {
    const fixture = fixtureById(definition.fixtureId);
    if (fixture.workload !== definition.workload)
        throw Error(`${definition.fixtureId} is ${fixture.workload}, not ${definition.workload}`);
    const { source, prepared } = prepareWorkload(definition.workload);
    const stdin = fixtureInput(fixture, definition.batches);
    const expectedResult = fixtureExpected(fixture, definition.batches);
    const measured = runSingle(prepared, definition.name, stdin, (outcome) => {
        const wrapper = (outcome.results as unknown[])[0] as
            | { kind?: string; name?: string; items?: unknown[] }
            | undefined;
        if (wrapper?.kind !== 'variant' || wrapper.name !== 'CorpusReturned')
            throw Error(`${definition.name}: unexpected corpus outcome ${JSON.stringify(outcome)}`);
        const actual = wrapper.items?.[0];
        if (
            JSON.stringify(canonicalValue(actual)) !==
            JSON.stringify(canonicalValue(expectedResult))
        )
            throw Error(`${definition.name}: Wasm result disagreed with fixture expectation`);
        if (outcome.output !== '')
            throw Error(
                `${definition.name}: unexpected program output ${JSON.stringify(outcome.output)}`,
            );
    });
    return {
        ...measured,
        workload: definition.workload,
        fixtureId: definition.fixtureId,
        batches: definition.batches,
        inputHash: sha256(stdin),
        sourceHash: sha256(source),
    };
};

/** Measure the small cases and the reproduced benchmark workloads under the current env. */
export function captureCosts(): Capture {
    const smallCases: SmallMeasurement[] = [];
    for (const fixture of SMALL_FIXTURES)
        for (const iterations of SMALL_ITERATIONS)
            smallCases.push(measureSmall(fixture, iterations));
    const workloads = WORKLOAD_CASES.map(measureWorkload);
    return { verification: verifyIR, smallCases, workloads };
}

/** Remove descriptive timings before comparing captures or baselines. */
export const stableCapture = (capture: Capture): unknown => ({
    verification: capture.verification,
    smallCases: capture.smallCases.map(({ timings: _timings, ...rest }) => rest),
    workloads: capture.workloads.map(({ timings: _timings, ...rest }) => rest),
});

/** The allocation category with the most entries, and the entries it accounts for. */
export const dominantCategory = (
    counters: CostSnapshot,
): { category: AllocationCategory; entries: number } => {
    let best: AllocationCategory = 'unclassified';
    for (const category of ALLOCATION_CATEGORIES)
        if (
            counters.allocations.byCategory[category].entries >
            counters.allocations.byCategory[best].entries
        )
            best = category;
    return { category: best, entries: counters.allocations.byCategory[best].entries };
};

// ---- CLI ---------------------------------------------------------------------------------

const scriptPath = resolve(import.meta.dir, 'measure-costs.ts');
const setupPath = join(repoRoot, 'test/setup.ts');

const runChild = (verified: boolean, args: string[]): unknown => {
    const env = { ...process.env };
    delete env.LAMINAR_VERIFY_IR;
    const command = [process.execPath];
    if (verified) command.push(`--preload=${setupPath}`);
    command.push(scriptPath, ...args);
    const child = spawnSync(command[0]!, command.slice(1), {
        cwd: repoRoot,
        env,
        encoding: 'utf8',
        timeout: 300_000,
    });
    if (child.status !== 0)
        throw Error(
            `measure-costs child failed (${verified ? 'verified' : 'normal'}):\n${child.stderr || child.stdout}`,
        );
    return JSON.parse(child.stdout);
};

const main = (): void => {
    const args = process.argv.slice(2);
    if (args.includes('--capture-baseline')) {
        const index = args.indexOf('--capture-baseline');
        const output = resolve(args[index + 1] ?? 'test/wasm/cost-baselines.json');
        const normal = runChild(false, ['--json']);
        const verified = runChild(true, ['--json']);
        writeFileSync(
            output,
            JSON.stringify({ schemaVersion: 2, normal, verified }, null, 2) + '\n',
        );
        console.log(`Wrote ${output}`);
        return;
    }
    const capture = captureCosts();
    if (args.includes('--json')) {
        console.log(JSON.stringify(capture, null, 2));
        return;
    }
    console.log(
        `verification=${capture.verification} smallCases=${capture.smallCases.length} workloads=${capture.workloads.length}`,
    );
    for (const workload of capture.workloads) {
        const dominant = dominantCategory(workload.counters);
        console.log(
            `${workload.name}: allocations=${workload.counters.allocations.entries} aligned=${workload.counters.allocations.alignedBytes} peak=${workload.counters.heap.peakOffset} dominant=${dominant.category}:${dominant.entries} binary=${workload.binary.binaryBytes} code=${workload.binary.codeSectionBytes} hash=${workload.binaryHash.slice(0, 12)}`,
        );
    }
};

if (import.meta.main) main();
