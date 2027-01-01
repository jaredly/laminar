/**
 * Test-only cost measurement for a bundled platform application on direct Wasm.
 *
 * Phase 1 of docs/done/reduce-asteroids-wasm-memory.md: build the bundled game-2d Asteroids
 * application, stub its hosted drawing operations through the private bridge codec, and run
 * `platformPlayStart`, one stress frame (`keysPressed: ['2']`), one steady frame, and the
 * scripted raise with `=` to the advertised maximum 16,000 asteroids (32,000 needs about 99 MiB
 * and was removed from the advertised range). A separate fresh instance measures classic mode
 * (start plus one frame). The ordinary and instrumented binaries run the same
 * sequence; the instrumented copy reports the allocator categories and per-function attribution
 * from ./measure-costs.ts. Process timings are observations only, never gates.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { verifyIR } from '@/src/verification.ts';
import { planWasmBoundary } from '@/src/backends/wasm/boundary.ts';
import {
    readArgumentFrame,
    readOutcomeFrame,
    STATUS_OK,
    writeArgumentFrame,
    writeOutcomeFrame,
    type WasmBoundary,
    type WireScope,
} from '@/src/backends/wasm/bridge.ts';
import { encodeWasm } from '@/src/backends/wasm/encode.ts';
import { lowerWasm } from '@/src/backends/wasm/lower.ts';
import type { WasmFunction, WasmModule } from '@/src/backends/wasm/syntax.ts';
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { decodeDefinitionIdentity } from '@/src/frontend/identity.ts';
import '../../web/bundled-platform-files.ts';
import {
    playgroundSourcePath,
    prepareBundledPlatform,
    selectedBundledPlatform,
} from '../../web/bundled-platforms.ts';
import {
    ALLOCATION_CATEGORIES,
    canonicalValue,
    instrumentModule,
    readCostCounters,
    type CategoryBytes,
    type CostSnapshot,
    type FunctionAttribution,
    type FunctionCost,
} from './measure-costs.ts';

export const GAME2D_APPLICATION = 'examples/platforms/game-2d/apps/asteroids.lm';
const repoRoot = resolve(import.meta.dir, '../..');

const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const bytesEqual = (a: Uint8Array, b: Uint8Array) =>
    a.length === b.length && a.every((byte, index) => byte === b[index]);

const codeLabel = (
    units: ReadonlyMap<string, ConcreteProgram['semantic']['program']['units'][number]>,
    instances: ReadonlyMap<string, string>,
    code: ConcreteProgram['code'][number],
): string => {
    const unit = units.get(code.unit);
    const fn = code.function
        ? unit?.functions.find((entry) => entry.id === code.function)
        : undefined;
    const identity = fn?.origin ?? instances.get(code.unit) ?? code.unit;
    const decoded = decodeDefinitionIdentity(identity);
    if (!decoded) return `${identity}${code.function ? '' : ':entry'}`;
    const file = decoded.sourceId.split('/').at(-1) ?? decoded.sourceId;
    const path = decoded.path.join('.');
    const match = /^(.*)\/n(\d+)$/.exec(path);
    const name = match ? (match[2] === '0' ? match[1]! : `${match[1]}#${match[2]}`) : path;
    return `${file}:${name}${code.function ? '' : ':entry'}`;
};

/** Label each lowered function from its concrete origin, not its post-prune module index. */
const functionAttributions = (
    concrete: ConcreteProgram,
    boundary: WasmBoundary,
    module: WasmModule,
): FunctionAttribution[] => {
    const units = new Map(concrete.semantic.program.units.map((unit) => [unit.id, unit]));
    const instances = new Map(concrete.semantic.instances.map((entry) => [entry.id, entry.source]));
    const codeLabels = new Map(
        concrete.code.map((code) => [code.id, codeLabel(units, instances, code)]),
    );
    const wrapperLabel = (wrapper: ConcreteProgram['wrappers'][number]): string => {
        const id = wrapper.id.replace(/^wrapper_/, '');
        switch (wrapper.kind) {
            case 'invoke':
                return `wrapper:invoke:${codeLabels.get(wrapper.code) ?? wrapper.code}#${id}`;
            case 'native':
                return `wrapper:native:${wrapper.definition}#${id}`;
            case 'host': {
                const decoded = decodeDefinitionIdentity(wrapper.definition);
                const name = decoded
                    ? `${decoded.sourceId.split('/').at(-1) ?? decoded.sourceId}:${decoded.path.join('.')}`
                    : wrapper.definition;
                return `wrapper:host:${name}#${id}`;
            }
            case 'adapt-lens-result':
                return `wrapper:adapt-lens-result:${wrapper.source}#${id}`;
            case 'adapt-borrows':
                return `wrapper:adapt-borrows:${wrapper.source}#${id}`;
            case 'dispose':
                return `wrapper:dispose#${id}`;
        }
    };
    const wrapperLabels = new Map(
        concrete.wrappers.map((wrapper) => [wrapper.id, wrapperLabel(wrapper)]),
    );
    return module.functions.map((fn: WasmFunction) => {
        const code = /^code(\d+)(_direct)?$/.exec(fn.name);
        if (code) {
            const concreteCode = concrete.code[Number(code[1])];
            const label = (concreteCode && codeLabels.get(concreteCode.id)) ?? `code:${code[1]}`;
            return { name: fn.name, origin: `${label}${code[2] ? '#direct' : ''}` };
        }
        const wrapper = /^wrapper(\d+)$/.exec(fn.name);
        if (wrapper) {
            const concreteWrapper = concrete.wrappers[Number(wrapper[1])];
            return {
                name: fn.name,
                origin:
                    (concreteWrapper && wrapperLabels.get(concreteWrapper.id)) ??
                    `wrapper:${wrapper[1]}`,
            };
        }
        const entry = /^entry_(\d+)$/.exec(fn.name);
        if (entry) {
            return {
                name: fn.name,
                origin: `entry:${boundary.entries[Number(entry[1])]?.symbol ?? entry[1]}`,
            };
        }
        return { name: fn.name, origin: fn.name };
    });
};

type PlatformPlan = {
    boundary: WasmBoundary;
    concrete: ConcreteProgram;
    module: WasmModule;
    ordinaryBytes: Uint8Array<ArrayBuffer>;
    countedBytes: Uint8Array<ArrayBuffer>;
    functions: FunctionAttribution[];
    maxMemoryPages: number;
    compileMs: number;
};

const prepareGame2d = (): PlatformPlan => {
    const compileStart = performance.now();
    const path = playgroundSourcePath(GAME2D_APPLICATION);
    const source = readFileSync(join(repoRoot, GAME2D_APPLICATION), 'utf8');
    const bundled = selectedBundledPlatform(source, path);
    if (bundled === undefined) throw Error(`No bundled platform selected for ${path}`);
    const project = prepareBundledPlatform({ id: path, path, text: source }, bundled, {
        profile: 'wasm-direct-browser',
        typeErrors: 'strict',
    });
    project.spec.assembly = {
        root: project.platform.root,
        profile: 'wasm-direct-browser',
        declaration: {
            module: 'host/wasm',
            entry: 'driver.mjs',
            ...(project.operations.length ? { operations: 'host.mjs' } : {}),
            ...(project.adapter.assembly ?? {}),
        },
    };
    const validated = project.validate();
    if (!validated.ok)
        throw Error(
            `game-2d boundary rejected: ${validated.diagnostics
                .map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`)
                .join('\n')}`,
        );
    const boundary = validated.value;
    const assembly = boundary.assemblySection;
    const maxMemoryPages =
        assembly?.profile === 'wasm-direct-browser' || assembly?.profile === 'wasm-direct-node'
            ? assembly.section.maxMemoryPages
            : undefined;
    if (maxMemoryPages === undefined)
        throw Error('game-2d wasm-direct-browser adapter does not configure maxMemoryPages');
    const planned = planWasmBoundary(boundary, {
        optimization: { optimize: true },
        optimizationMemo: project.moduleOptions.optimization,
    });
    const module = lowerWasm(planned.concrete, {
        boundary: planned.boundary,
        maxMemoryPages,
    });
    const ordinaryBytes = encodeWasm(module);
    const attributed = functionAttributions(planned.concrete, planned.boundary, module);
    const countedBytes = encodeWasm(instrumentModule(module, { functions: attributed }));
    if (!bytesEqual(encodeWasm(module), ordinaryBytes))
        throw Error('Instrumentation mutated the production lowered module');
    const compileMs = performance.now() - compileStart;
    return {
        boundary: planned.boundary,
        concrete: planned.concrete,
        module,
        ordinaryBytes,
        countedBytes,
        functions: attributed,
        maxMemoryPages,
        compileMs,
    };
};

type HostSummary = {
    calls: number;
    digest: string;
    counts: Record<string, number>;
};

type GameInput = {
    dt: number;
    time: number;
    width: number;
    height: number;
    mouseX: number;
    mouseY: number;
    mouseDown: string[];
    mousePressed: string[];
    mouseReleased: string[];
    keysDown: string[];
    keysPressed: string[];
    keysReleased: string[];
    touchesDown: unknown[];
    touchesPressed: unknown[];
    touchesReleased: unknown[];
    wheel: number;
    quit: boolean;
};

const gameInput = (keysPressed: string[] = []): GameInput => ({
    dt: 1 / 60,
    time: 0,
    width: 1200,
    height: 800,
    mouseX: 0,
    mouseY: 0,
    mouseDown: [],
    mousePressed: [],
    mouseReleased: [],
    keysDown: [],
    keysPressed,
    keysReleased: [],
    touchesDown: [],
    touchesPressed: [],
    touchesReleased: [],
    wheel: 0,
    quit: false,
});

const encodeNumber = (value: number): unknown =>
    Number.isNaN(value)
        ? { number: 'NaN' }
        : value === Infinity
          ? { number: 'Infinity' }
          : value === -Infinity
            ? { number: '-Infinity' }
            : Object.is(value, -0)
              ? { number: '-0' }
              : value;

type Runner = {
    invoke(index: number, args: readonly unknown[]): unknown;
    snapshot?: () => CostSnapshot;
    hostSummary(): HostSummary;
    memory(): WebAssembly.Memory;
};

const instantiateRunner = (
    boundary: WasmBoundary,
    bytes: Uint8Array,
    options: {
        countedModule?: WasmModule;
        functions?: readonly FunctionAttribution[];
    } = {},
): Runner => {
    const scope: WireScope = { definitions: boundary.definitions, maxDepth: boundary.maxDepth };
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    const encoder = new TextEncoder();
    let instance!: WebAssembly.Instance;
    let memory!: WebAssembly.Memory;
    const hostCounts: Record<string, number> = {};
    let hostCalls = 0;
    const hostDigest = createHash('sha256');
    const shown: string[] = [];

    const region = (pointer: number, length: number): Uint8Array =>
        new Uint8Array(memory.buffer, pointer, length);
    const text = (pointer: number, length: number): string =>
        decoder.decode(region(pointer, length));
    const allocate = (size: number): number =>
        (instance.exports.allocate as (size: number) => number)(size);
    const formattedBytes = (encoded: Uint8Array): number => {
        const pointer = allocate(encoded.length);
        const result = allocate(8);
        region(pointer, encoded.length).set(encoded);
        const view = new DataView(memory.buffer);
        view.setUint32(result, pointer, true);
        view.setUint32(result + 4, encoded.length, true);
        return result;
    };
    const encoded = (value: string): Uint8Array => encoder.encode(value);

    const hostResult = (symbol: string): unknown => {
        if (symbol.startsWith('draw')) return null;
        if (symbol === 'driverConfigureBrowser') return null;
        if (symbol === 'driverNextBrowserFrame') return gameInput();
        throw Error(`game-2d measurement has no stub for hosted operation ${symbol}`);
    };
    const serviceHostCall = (
        operationId: number,
        argsPointer: number,
        argsLength: number,
    ): number => {
        const host = boundary.hosts[operationId];
        if (!host) throw Error(`Unknown hosted operation id ${operationId}`);
        const view = new DataView(memory.buffer);
        const values = readArgumentFrame(
            host.parameters,
            view,
            argsPointer,
            argsPointer + argsLength,
            scope,
        );
        hostCalls++;
        hostCounts[host.symbol] = (hostCounts[host.symbol] ?? 0) + 1;
        hostDigest.update(host.symbol);
        hostDigest.update('\0');
        hostDigest.update(JSON.stringify(canonicalValue(values)));
        hostDigest.update('\n');
        const response = writeOutcomeFrame(host.result, hostResult(host.symbol), scope);
        (instance.exports.scratch_reset as () => void)();
        const pointer = (instance.exports.scratch_allocate as (size: number) => number)(
            response.length,
        );
        region(pointer, response.length).set(response);
        return pointer;
    };

    const plumbing = {
        read_line: () => formattedBytes(new Uint8Array(0)),
        print_number: () => {},
        print_int: () => {},
        print_word: () => {},
        print_char: () => {},
        print_string: () => {},
        write_string: () => 0,
        string_equal: (p: number, n: number, q: number, m: number) =>
            Number(text(p, n) === text(q, m)),
        format_number: (n: number) => formattedBytes(encoded(JSON.stringify(encodeNumber(n)))),
        format_int: (n: bigint) => formattedBytes(encoded(String(n))),
        format_word: (n: bigint) => formattedBytes(encoded(String(BigInt.asUintN(64, n)))),
        format_char: (n: number) => formattedBytes(encoded(String.fromCodePoint(n))),
        quote_string: (p: number, n: number) => formattedBytes(encoded(JSON.stringify(text(p, n)))),
        display_text: (p: number, n: number) => void shown.push(text(p, n)),
        display_quoted: (p: number, n: number) => void shown.push(JSON.stringify(text(p, n))),
        display_char: (n: number) => void shown.push(`'${String.fromCodePoint(n)}'`),
        display_float: (n: number) => void shown.push(String(n)),
        display_int: (n: bigint) => void shown.push(String(n)),
        display_word: (n: bigint) => void shown.push(String(BigInt.asUintN(64, n))),
        display_finish: () => formattedBytes(encoded(shown.splice(0).join(''))),
        remainder: (a: number, b: number) => a % b,
        sin: Math.sin,
        cos: Math.cos,
        putchar: () => {},
        trap: () => {},
    };

    const module = new WebAssembly.Module(bytes);
    instance = new WebAssembly.Instance(module, {
        laminar: plumbing as unknown as WebAssembly.Imports[string],
        laminar_host: { host_call: serviceHostCall },
    });
    memory = instance.exports.memory as WebAssembly.Memory;
    (instance.exports.reset as () => void)();
    const startOffset = Number((instance.exports.heap as WebAssembly.Global).value);

    return {
        invoke(index, args) {
            const entry = boundary.entries[index];
            if (!entry) throw Error(`Unknown entry index ${index}`);
            (instance.exports.reset as () => void)();
            const frame = writeArgumentFrame(entry.parameters, args, scope);
            const pointer = (instance.exports.scratch_allocate as (size: number) => number)(
                frame.length,
            );
            if (frame.length) region(pointer, frame.length).set(frame);
            const outcomePointer = (
                instance.exports[`entry_${index}`] as (pointer: number, length: number) => number
            )(pointer, frame.length);
            const view = new DataView(memory.buffer);
            const payloadLength = view.getUint32(outcomePointer, true);
            const total = 8 + payloadLength;
            const copy = new Uint8Array(total);
            copy.set(new Uint8Array(memory.buffer, outcomePointer, total));
            (instance.exports.reset as () => void)();
            const outcome = readOutcomeFrame(
                entry.result,
                entry.errors,
                new DataView(copy.buffer),
                0,
                total,
                scope,
            );
            if (outcome.status !== STATUS_OK)
                throw Error(
                    `entry ${entry.symbol} returned declared error ${JSON.stringify(outcome.error)}`,
                );
            return outcome.value;
        },
        ...(options.countedModule
            ? {
                  snapshot: () =>
                      readCostCounters(
                          instance,
                          startOffset,
                          options.countedModule!,
                          options.functions,
                      ),
              }
            : {}),
        hostSummary: () => ({
            calls: hostCalls,
            digest: hostDigest.copy().digest('hex'),
            counts: { ...hostCounts },
        }),
        memory: () => memory,
    };
};

const subtractBytes = (before: CategoryBytes, after: CategoryBytes): CategoryBytes => ({
    entries: after.entries - before.entries,
    requestedBytes: after.requestedBytes - before.requestedBytes,
    alignedBytes: after.alignedBytes - before.alignedBytes,
});

const subtractFunctions = (
    before: readonly FunctionCost[] | undefined,
    after: readonly FunctionCost[] | undefined,
): FunctionCost[] => {
    const totalByOrigin = (entries: readonly FunctionCost[] | undefined) => {
        const totals = new Map<string, CategoryBytes>();
        for (const entry of entries ?? []) {
            const previous = totals.get(entry.origin) ?? {
                entries: 0,
                requestedBytes: 0,
                alignedBytes: 0,
            };
            totals.set(entry.origin, {
                entries: previous.entries + entry.entries,
                requestedBytes: previous.requestedBytes + entry.requestedBytes,
                alignedBytes: previous.alignedBytes + entry.alignedBytes,
            });
        }
        return totals;
    };
    const previous = totalByOrigin(before);
    const result: FunctionCost[] = [];
    for (const [origin, entry] of totalByOrigin(after)) {
        const old = previous.get(origin) ?? {
            entries: 0,
            requestedBytes: 0,
            alignedBytes: 0,
        };
        const bucket = subtractBytes(old, entry);
        if (bucket.entries || bucket.requestedBytes || bucket.alignedBytes)
            result.push({ origin, ...bucket });
    }
    result.sort(
        (a, b) =>
            b.alignedBytes - a.alignedBytes ||
            b.entries - a.entries ||
            a.origin.localeCompare(b.origin),
    );
    return result;
};

const subtractSnapshot = (
    before: CostSnapshot,
    after: CostSnapshot,
    minMemoryPages: number,
): CostSnapshot => {
    const byCategory = {} as Record<(typeof ALLOCATION_CATEGORIES)[number], CategoryBytes>;
    let siteEntries = 0,
        siteRequested = 0,
        siteAligned = 0;
    for (const category of ALLOCATION_CATEGORIES) {
        const bucket = subtractBytes(
            before.allocations.byCategory[category],
            after.allocations.byCategory[category],
        );
        byCategory[category] = bucket;
        siteEntries += bucket.entries;
        siteRequested += bucket.requestedBytes;
        siteAligned += bucket.alignedBytes;
    }
    const external = subtractBytes(before.allocations.external, after.allocations.external);
    const entries = after.allocations.entries - before.allocations.entries;
    const requestedBytes = after.allocations.requestedBytes - before.allocations.requestedBytes;
    const alignedBytes = after.allocations.alignedBytes - before.allocations.alignedBytes;
    const growthEvents = after.heap.growthEvents - before.heap.growthEvents;
    const growthPages = after.heap.growthPages - before.heap.growthPages;
    const functions = subtractFunctions(before.functions, after.functions);
    return {
        allocations: { entries, requestedBytes, alignedBytes, byCategory, external },
        heap: {
            startOffset: after.heap.startOffset,
            peakOffset: after.heap.peakOffset,
            highWaterBytes: after.heap.highWaterBytes,
            cumulativeBytes: alignedBytes,
            growthEvents,
            growthPages,
            growthBytes: growthPages * 65536,
            finalMemoryBytes: after.heap.finalMemoryBytes,
            finalMemoryPages: after.heap.finalMemoryPages,
        },
        ...(after.scratch ? { scratch: after.scratch } : {}),
        lensOps: {
            get: after.lensOps.get - before.lensOps.get,
            set: after.lensOps.set - before.lensOps.set,
            finish: after.lensOps.finish - before.lensOps.finish,
        },
        dynamicCalls: {
            wrapper: after.dynamicCalls.wrapper - before.dynamicCalls.wrapper,
            restoration: after.dynamicCalls.restoration - before.dynamicCalls.restoration,
            disposer: after.dynamicCalls.disposer - before.dynamicCalls.disposer,
        },
        overflow: before.overflow || after.overflow,
        reconciled:
            siteEntries + external.entries === entries &&
            siteRequested + external.requestedBytes === requestedBytes &&
            siteAligned + external.alignedBytes === alignedBytes &&
            minMemoryPages + growthPages <= after.heap.finalMemoryPages,
        functions,
    };
};

export type PlatformPhaseName = 'start' | 'classic' | 'stress' | 'steady' | 'stress16000';
export type PlatformPhaseMeasurement = {
    name: PlatformPhaseName;
    counters: CostSnapshot;
    timings: { runMs: number };
};
export type PlatformModeObservation = {
    done: boolean;
    stress: boolean;
    stressCount: number;
    asteroidCount: number;
    boidCount: number;
    bulletCount: number;
    sparkCount: number;
    popupCount: number;
    score: number;
    lives: number;
    wave: number;
    over: boolean;
    faults: number;
};
export type PlatformProgramMeasurement = {
    application: string;
    maxMemoryPages: number;
    verification: boolean;
    valid: boolean;
    countedMatchesOrdinary: boolean;
    done: Record<PlatformPhaseName, boolean>;
    observations: Record<'classic' | 'stress' | 'steady' | 'stress16000', PlatformModeObservation>;
    outcomeHash: string;
    host: HostSummary;
    phases: PlatformPhaseMeasurement[];
    total: CostSnapshot;
    timings: { compileMs: number; runMs: number };
};

const observationOf = (outcome: unknown): PlatformModeObservation => {
    const played = outcome as { state?: Record<string, unknown>; done?: unknown };
    type Fields = Record<string, unknown>;
    const state = (played.state ?? {}) as Fields;
    const game = (state.game ?? {}) as Fields;
    const field = (game.field ?? {}) as Fields;
    const number = (value: unknown): number => Number(value);
    const count = (pool: unknown): number => number((pool as Fields | undefined)?.count);
    return {
        done: Boolean(played.done),
        stress: Boolean(game.stress),
        stressCount: number(game.stressCount),
        asteroidCount: count(field.rocks),
        boidCount: count(field.boids),
        bulletCount: count(game.bullets),
        sparkCount: count(field.sparks),
        popupCount: count(field.popups),
        score: number(field.score),
        lives: number(game.lives),
        wave: number(game.wave),
        over: Boolean(game.over),
        faults: number(state.faults),
    };
};

type Played = { state: unknown; done: boolean };

export const measureGame2dProgram = (): PlatformProgramMeasurement => {
    const plan = prepareGame2d();
    const entryIndex = (symbol: string): number => {
        const index = plan.boundary.entries.findIndex((entry) => entry.symbol === symbol);
        if (index < 0) throw Error(`game-2d boundary has no entry ${symbol}`);
        return index;
    };
    const startIndex = entryIndex('platformPlayStart');
    const frameIndex = entryIndex('platformPlayFrame');

    type MainPhase = 'start' | 'stress' | 'steady' | 'stress16000';
    type SequenceCallbacks = {
        beforePhase?: (name: MainPhase) => void;
        afterPhase?: (name: MainPhase, runMs: number) => void;
    };
    const runMainSequence = (runner: Runner, callbacks: SequenceCallbacks = {}) => {
        const timed = <T>(name: MainPhase, run: () => T): T => {
            callbacks.beforePhase?.(name);
            const started = performance.now();
            const value = run();
            callbacks.afterPhase?.(name, performance.now() - started);
            return value;
        };
        const start = timed('start', () => runner.invoke(startIndex, [])) as Played;
        const stress = timed(
            'stress',
            () => runner.invoke(frameIndex, [start.state, gameInput(['2'])]) as Played,
        );
        const steady = timed(
            'steady',
            () => runner.invoke(frameIndex, [stress.state, gameInput()]) as Played,
        );
        // The UI raises stress with "=", doubling the count each time. Two setup frames reach
        // 8,000; the third press resets to the advertised maximum of 16,000 and draws it.
        let raised = steady.state;
        for (let press = 0; press < 2; press++)
            raised = (runner.invoke(frameIndex, [raised, gameInput(['='])]) as Played).state;
        const stress16000 = timed(
            'stress16000',
            () => runner.invoke(frameIndex, [raised, gameInput(['='])]) as Played,
        );
        return {
            outcomes: { start, stress, steady, stress16000 },
            host: runner.hostSummary(),
            done: {
                start: start.done,
                stress: stress.done,
                steady: steady.done,
                stress16000: stress16000.done,
            },
        };
    };

    const runClassicSequence = (runner: Runner) => {
        const started = performance.now();
        const start = runner.invoke(startIndex, []) as Played;
        const classic = runner.invoke(frameIndex, [start.state, gameInput()]) as Played;
        return {
            outcomes: { start, classic },
            host: runner.hostSummary(),
            done: { start: start.done, classic: classic.done },
            runMs: performance.now() - started,
        };
    };

    const ordinary = instantiateRunner(plan.boundary, plan.ordinaryBytes);
    const ordinaryTimings: Record<MainPhase, number> = {
        start: 0,
        stress: 0,
        steady: 0,
        stress16000: 0,
    };
    const ordinaryRun = runMainSequence(ordinary, {
        afterPhase: (name, runMs) => {
            ordinaryTimings[name] = runMs;
        },
    });
    const counted = instantiateRunner(plan.boundary, plan.countedBytes, {
        countedModule: plan.module,
        functions: plan.functions,
    });
    const countedTimings: Record<MainPhase, number> = {
        start: 0,
        stress: 0,
        steady: 0,
        stress16000: 0,
    };
    const initial = counted.snapshot!();
    const phaseBefore: Partial<Record<MainPhase, CostSnapshot>> = {};
    const phaseAfter: Partial<Record<MainPhase, CostSnapshot>> = {};
    const countedRun = runMainSequence(counted, {
        beforePhase: (name) => {
            phaseBefore[name] = counted.snapshot!();
        },
        afterPhase: (name, runMs) => {
            countedTimings[name] = runMs;
            phaseAfter[name] = counted.snapshot!();
        },
    });

    const ordinaryOutcome = canonicalValue(ordinaryRun.outcomes);
    const countedOutcome = canonicalValue(countedRun.outcomes);
    const sameOutcome = JSON.stringify(ordinaryOutcome) === JSON.stringify(countedOutcome);
    const sameHost =
        ordinaryRun.host.calls === countedRun.host.calls &&
        ordinaryRun.host.digest === countedRun.host.digest &&
        JSON.stringify(ordinaryRun.host.counts) === JSON.stringify(countedRun.host.counts);

    // Classic runs on its own fresh instances, so its peak is not masked by stress high-water.
    const classicOrdinaryRun = runClassicSequence(
        instantiateRunner(plan.boundary, plan.ordinaryBytes),
    );
    const classicCounted = instantiateRunner(plan.boundary, plan.countedBytes, {
        countedModule: plan.module,
        functions: plan.functions,
    });
    const classicInitial = classicCounted.snapshot!();
    const classicCountedRun = runClassicSequence(classicCounted);
    const classicAfter = classicCounted.snapshot!();
    const classicOrdinaryOutcome = canonicalValue(classicOrdinaryRun.outcomes);
    const classicCountedOutcome = canonicalValue(classicCountedRun.outcomes);
    const sameClassicOutcome =
        JSON.stringify(classicOrdinaryOutcome) === JSON.stringify(classicCountedOutcome);
    const sameClassicHost =
        classicOrdinaryRun.host.calls === classicCountedRun.host.calls &&
        classicOrdinaryRun.host.digest === classicCountedRun.host.digest &&
        JSON.stringify(classicOrdinaryRun.host.counts) ===
            JSON.stringify(classicCountedRun.host.counts);

    const countedMatchesOrdinary = sameOutcome && sameHost && sameClassicOutcome && sameClassicHost;
    // Keep the original start/stress/steady hash so earlier behavior stays pinned.
    const outcomeHash = sha256(
        JSON.stringify(
            canonicalValue({
                start: ordinaryRun.outcomes.start,
                stress: ordinaryRun.outcomes.stress,
                steady: ordinaryRun.outcomes.steady,
            }),
        ),
    );
    if (!countedMatchesOrdinary)
        throw Error(
            `game-2d: counted build disagreed with ordinary build (outcome=${sameOutcome} host=${sameHost} classicOutcome=${sameClassicOutcome} classicHost=${sameClassicHost})`,
        );

    const phase = (
        name: PlatformPhaseName,
        before: CostSnapshot,
        after: CostSnapshot,
        runMs: number,
    ) => ({
        name,
        counters: subtractSnapshot(before, after, plan.module.memory.min),
        timings: { runMs },
    });
    const phases: PlatformPhaseMeasurement[] = [
        phase('start', initial, phaseAfter.start!, countedTimings.start),
        phase('classic', classicInitial, classicAfter, classicCountedRun.runMs),
        phase('stress', phaseAfter.start!, phaseAfter.stress!, countedTimings.stress),
        phase('steady', phaseAfter.stress!, phaseAfter.steady!, countedTimings.steady),
        phase(
            'stress16000',
            phaseBefore.stress16000!,
            phaseAfter.stress16000!,
            countedTimings.stress16000,
        ),
    ];
    const final = phaseAfter.stress16000!;
    const total = subtractSnapshot(initial, final, plan.module.memory.min);
    const valid =
        WebAssembly.validate(plan.ordinaryBytes) && WebAssembly.validate(plan.countedBytes);
    if (!valid) throw Error('game-2d: instrumented or ordinary binary failed validation');
    return {
        application: GAME2D_APPLICATION,
        maxMemoryPages: plan.maxMemoryPages,
        verification: verifyIR,
        valid,
        countedMatchesOrdinary,
        done: {
            ...ordinaryRun.done,
            classic: classicOrdinaryRun.done.classic,
        },
        observations: {
            classic: observationOf(classicCountedRun.outcomes.classic),
            stress: observationOf(countedRun.outcomes.stress),
            steady: observationOf(countedRun.outcomes.steady),
            stress16000: observationOf(countedRun.outcomes.stress16000),
        },
        outcomeHash,
        host: ordinaryRun.host,
        phases,
        total,
        timings: {
            compileMs: plan.compileMs,
            runMs:
                ordinaryTimings.start +
                ordinaryTimings.stress +
                ordinaryTimings.steady +
                ordinaryTimings.stress16000 +
                classicOrdinaryRun.runMs,
        },
    };
};

/** Remove descriptive timings before comparing or recording a measurement. */
export const stablePlatformMeasurement = (measurement: PlatformProgramMeasurement): unknown => {
    const { timings: _timings, phases, ...rest } = measurement;
    return {
        ...rest,
        phases: phases.map(({ timings: _phaseTimings, ...phase }) => phase),
    };
};

const main = (): void => {
    const args = process.argv.slice(2);
    const measurement = measureGame2dProgram();
    if (args.includes('--capture-baseline')) {
        const index = args.indexOf('--capture-baseline');
        const output = resolve(args[index + 1] ?? 'test/wasm/game2d-cost-baseline.json');
        writeFileSync(
            output,
            JSON.stringify(
                {
                    schemaVersion: 1,
                    // The outcome-table gates: classic <= 8 MiB, stress 2,000 <= 56 MiB, and the
                    // advertised 16,000 maximum <= 60 MiB, all under the adapter's 64 MiB
                    // (1,024-page) linear-memory limit.
                    gates: {
                        maxMemoryPages: measurement.maxMemoryPages,
                        startMaxPages: 128,
                        classicMaxPages: 128,
                        stressMaxPages: 896,
                        steadyMaxPages: 896,
                        stress16000MaxPages: 960,
                    },
                    baseline: stablePlatformMeasurement(measurement),
                },
                null,
                2,
            ) + '\n',
        );
        console.log(`Wrote ${output}`);
        return;
    }
    console.log(JSON.stringify(measurement, null, 2));
};

if (import.meta.main) main();
