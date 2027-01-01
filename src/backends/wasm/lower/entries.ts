import { BackendDiagnostic } from '@/src/backend/target.ts';
import {
    HEADER_BYTES,
    STATUS_DECLARED_ERROR,
    STATUS_OK,
    type WasmBoundaryEntry,
} from '../bridge.ts';
import { add, drop, global, globalSet, op, ret, store, trap } from '../runtime.ts';
import { call, func, get, i32, iff, ins, type Instruction as I } from '../syntax.ts';
import { Builder } from './builder.ts';
import { builderList, type WasmLowering, layout, unsupported } from './module.ts';
import { disposer, printer } from './values.ts';
import {
    bridgeFrame,
    bridgeFrameSize,
    bridgeReadOf,
    bridgeSizeOf,
    bridgeWriteOf,
    guardBridgeFrame,
    requireBridgeCap,
    requireBridgeConsumed,
} from './wire.ts';

/**
 * What runs after the code and the wrappers: the constants, the arena, the entry points and
 * `reset`. In boundary mode the entry points are thunks; otherwise there is one `main`.
 */
export function addEntries(low: WasmLowering): void {
    addConstantReaders(low);
    const base = addArena(low);
    const boundary = low.options.boundary;
    if (boundary) {
        for (const [n, entry] of boundary.entries.entries()) addEntryThunk(low, n, entry);
        addReset(low, base);
    } else addMain(low, base);
}

/** A reader for each constant. It returns the value that the constant's build left in its pool. */
function addConstantReaders(low: WasmLowering): void {
    for (const { reader, pool } of low.constants) {
        const read = func(reader, 1);
        read.body = [global(pool)];
        low.module.functions.push(read);
        low.module.globals.push({ name: pool, value: 0, mutable: true });
    }
}

/**
 * Sizes the memory for the static data, and returns where a run starts allocating: past the
 * constants, which are made before any run.
 */
function addArena(low: WasmLowering): I {
    const scratchStart = Math.ceil(low.dataEnd / 8) * 8;
    const arenaStart = scratchStart + low.moveScratchBytes;
    if (arenaStart >= low.maxPages * 65536)
        throw new BackendDiagnostic(
            'wasm-static-data-too-large',
            'Static data exceeds the memory limit',
        );
    if (low.moveScratchBytes)
        low.module.globals.push({
            name: 'vector_move_scratch',
            value: scratchStart,
            mutable: false,
        });
    low.module.memory.min = Math.max(1, Math.ceil(arenaStart / 65536));
    low.module.globals.find((g) => g.name === 'heap')!.value = arenaStart;
    if (!low.constants.length) return i32(arenaStart);
    low.module.globals.push({ name: 'base', value: arenaStart, mutable: true });
    addConstantStart(low);
    return global('base');
}

/** The start function builds each constant once, then records where the arena begins. */
function addConstantStart(low: WasmLowering): void {
    const start = func('constants_start', 0, []);
    start.body = [
        ...low.constants.map(({ build, pool }) => globalSet(pool, call(build, i32(0)))),
        globalSet('base', global('heap')),
    ];
    low.module.functions.push(start);
    low.module.start = 'constants_start';
}

/**
 * One entry thunk. It decodes the arguments, calls the entry, and encodes its outcome, or its
 * declared error, into the arena for the host to read.
 */
function addEntryThunk(low: WasmLowering, n: number, entry: WasmBoundaryEntry): void {
    const thunk = func(`entry_${n}`, 2, ['i32']),
        tb = new Builder(thunk);
    low.module.functions.push(thunk);
    low.module.exports.push({ name: thunk.name, kind: 'function', value: thunk.name });
    const code = low.codes.get(low.program.entries[entry.entry] ?? '');
    if (!code) return unsupported(`Entry ${entry.symbol} has no concrete code`);
    // The loader has already called reset; the thunk must not reset the arena. It does own
    // the per-entry guest state, so a repeatable instance starts every entry from the same
    // state: no pending error and no stale decoder window from an earlier entry. (`heap` is
    // the loader's reset; `rng` deliberately continues, as a stream of draws should.)
    tb.emit(globalSet('error', i32(0)));
    tb.emit(globalSet('bridge_cursor', i32(0)));
    tb.emit(globalSet('bridge_end', i32(0)));
    guardBridgeFrame(tb, get('p0'), get('p1'));
    requireBridgeCap(tb, get('p1'));
    bridgeFrame(tb, get('p0'), get('p1'));
    const values = entry.parameters.map((wire) => bridgeReadOf(low, tb, wire, i32(0)));
    requireBridgeConsumed(tb);
    // The input frame has been decoded into ordinary values; release its scratch bytes before
    // user code can make hosted calls. The ordinary arena is deliberately untouched.
    tb.emit(globalSet('scratch_cursor', global('scratch_base')));
    const value = tb.save(call(code, i32(0), ...values));
    if (entry.errors) addDeclaredError(low, tb, entry, entry.errors);
    else tb.emit(iff(global('error'), trap(4)));
    if (!entry.result.layout) unsupported(`Entry ${entry.symbol} has no concrete result layout`);
    const outcome = encodeOutcome(
        tb,
        STATUS_OK,
        bridgeSizeOf(low, entry.result, value, i32(0)),
        () => tb.emit(bridgeWriteOf(low, entry.result, value, i32(0))),
    );
    tb.emit(drop(call(disposer(low, entry.result.layout), value)));
    tb.emit(outcome);
}

/**
 * The branch of an entry thunk that returns a pending error. The declared row's union: the
 * helpers find the case by tag (trap 4 if the tag is not in the row), write its discriminator
 * and payloads, and the box is disposed and `error` cleared once the outcome is complete. No
 * user code can see the pending error here: wire types are plain data, so neither encoding nor
 * disposing one reaches a closure or a lens cleanup.
 */
function addDeclaredError(
    low: WasmLowering,
    tb: Builder,
    entry: WasmBoundaryEntry,
    errors: NonNullable<WasmBoundaryEntry['errors']>,
): void {
    if (!errors.layout) unsupported(`Entry ${entry.symbol} has no concrete error layout`);
    const failure = tb.into(() => {
        const outcome = encodeOutcome(
            tb,
            STATUS_DECLARED_ERROR,
            bridgeSizeOf(low, errors, global('error'), i32(0)),
            () => tb.emit(bridgeWriteOf(low, errors, global('error'), i32(0))),
        );
        tb.emit(drop(call(disposer(low, errors.layout), global('error'))));
        tb.emit(globalSet('error', i32(0)));
        tb.emit(ret(outcome));
    });
    tb.emit(iff(global('error'), failure));
}

/** Encode before disposing, and before the loader's reset: the outcome lives in the scratch frame. */
function encodeOutcome(b: Builder, status: number, size: I, write: () => void): I {
    const length = bridgeFrameSize(b, [size]);
    b.emit(globalSet('scratch_cursor', global('scratch_base')));
    const outcome = b.save(call('scratch_allocate', add(i32(HEADER_BYTES), length)));
    b.emit(store(outcome, length));
    b.emit(store(outcome, i32(status), 4));
    b.emit(globalSet('bridge_cursor', add(outcome, i32(HEADER_BYTES))));
    write();
    // Encoding may allocate value temporaries and move the scratch region; the frame started at
    // the scratch base, so return its current address rather than the pre-write local.
    return global('scratch_base');
}

/**
 * The standalone `main`. It runs the one entry, or with `dispatch` the entry at the index it is
 * given, then prints the value, or returns it as an exit status.
 */
function addMain(low: WasmLowering, base: I): void {
    const { program, options } = low;
    if (options.exitCode && (options.dispatch || program.entries.length !== 1))
        unsupported('An exit status requires exactly one entry');
    const main = func('main', options.dispatch ? 1 : 0, options.exitCode ? ['i32'] : []),
        b = new Builder(main);
    low.module.functions.push(main);
    if (options.dispatch)
        b.emit(iff(op('i32.ge_u', get('p0'), i32(program.entries.length)), trap(6)));
    for (const [n, entry] of program.entries.entries()) {
        const c = program.code.find((c) => c.id === entry)!;
        if (c.parameters.length) unsupported('Entry parameters need an explicit host adapter');
        const body = b.into(() => {
            const value = b.save(call(low.codes.get(entry)!, i32(0)));
            b.emit(iff(global('error'), trap(4)));
            if (options.exitCode) {
                if (layout(low, c.body.layout).kind !== 'i64')
                    unsupported('An exit status requires Int');
                const status = b.save(op('i32.wrap_i64', ins('i64.load', [value])));
                b.emit(drop(call(disposer(low, c.body.layout), value)));
                b.emit(status);
            } else {
                b.emit(options.singleValue ? call('result_begin') : call('putchar', i32(30)));
                b.emit(call(printer(low, c.body.layout), value));
                b.emit(options.singleValue ? call('result_end') : call('putchar', i32(10)));
                b.emit(drop(call(disposer(low, c.body.layout), value)));
            }
        });
        if (options.dispatch) b.emit(iff(op('i32.eq', get('p0'), i32(n)), body));
        else body.forEach((one) => b.emit(one));
    }
    main.body.unshift(...emptyArena(low, base), globalSet('error', i32(0)));
    main.body.push(globalSet('heap', base));
}

/** Gives back all that a run allocated. */
const emptyArena = (low: WasmLowering, base: I): I[] => [
    globalSet('heap', base),
    ...(low.builders ? [globalSet(builderList, i32(0))] : []),
];

/**
 * The loader calls reset before it allocates the argument frame, and again after copying an
 * outcome. It is the only place the arena is rewound in boundary mode.
 */
function addReset(low: WasmLowering, base: I): void {
    const reset = func('reset', 0, []);
    reset.body = [
        ...emptyArena(low, base),
        globalSet('error', i32(0)),
        globalSet('scratch_cursor', global('scratch_base')),
    ];
    low.module.functions.push(reset);
}
