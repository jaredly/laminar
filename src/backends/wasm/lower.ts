import { verifyIR } from '@/src/verification.ts';
import {
    maxCollectionBytes,
    maxCollectionLength,
    arrayResourceMessage,
} from '@/src/resource-limits.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { requireImport } from '@/src/runtime-imports.ts';
import { targetConfig, wasmEncoderVersion, BackendDiagnostic } from '@/src/backend/target.ts';
import { verifyConcreteProgram } from '@/src/concrete-ir/verify-concrete.ts';
import {
    concreteBlocks,
    type ConcreteABI,
    type ConcreteBlock,
    type ConcreteCode,
    type ConcreteInstruction,
    type ConcreteProgram,
    type ConcreteWrapper,
} from '@/src/concrete-ir/concrete-ir.ts';
import {
    positions,
    type IRPattern,
    type SlotRef,
    type Cleanup,
    type UnwindStep,
} from '@/src/typed-ir/typed-ir.ts';
import { reportingName, reportingDescriptors } from '@/src/reporting.ts';
import {
    call,
    f64,
    func,
    get,
    i32,
    i64,
    iff,
    ins,
    set,
    type Instruction as I,
    type ValueType,
    type WasmFunction,
    type WasmModule,
} from './syntax.ts';
import {
    BRIDGE_VERSION,
    TRAP_WIRE_DEPTH,
    HEADER_BYTES,
    HOST_IMPORT_MODULE,
    HOST_IMPORT_NAME,
    MAX_BRIDGE_FRAME_BYTES,
    STATUS_DECLARED_ERROR,
    STATUS_OK,
    fixedWidth,
    type WasmWireRecord,
    type WasmWireValue,
    DEFAULT_MAX_MEMORY_PAGES,
} from './bridge.ts';
import { LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';
import {
    runtime,
    load,
    store,
    op,
    at,
    add,
    global,
    globalSet,
    drop,
    ret,
    trap,
    reborrowTarget,
    reborrowTargetName,
} from './runtime.ts';
import { Builder, blockLoop, each, eachCons } from './lower/builder.ts';
import {
    type WasmLowering,
    type WasmOptions,
    children,
    constructorTag,
    layout,
    lensLayout,
    literal,
    scalarRead,
    scalarType,
    table,
    tag,
    text,
    unit,
    unsupported,
    variantLayout,
} from './lower/module.ts';
import { clone, disposer, display, equality, printer } from './lower/values.ts';

/**
 * Direct concrete-IR lowering. Values use an execution-scoped, boxed wasm32 representation.
 * All computation and control flow execute in Wasm; the host only formats scalar output.
 */
export function lowerWasm(program: ConcreteProgram, options: WasmOptions = {}): WasmModule {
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
    const module: WasmModule = {
        imports: [
            { name: 'print_number', params: ['f64'], results: [] },
            { name: 'print_int', params: ['i64'], results: [] },
            { name: 'print_word', params: ['i64', 'i32'], results: [] },
            { name: 'print_char', params: ['i32'], results: [] },
            { name: 'print_string', params: ['i32', 'i32'], results: [] },
            { name: 'write_string', params: ['i32', 'i32'], results: [] },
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
        ],
        memory: { min: 1, max },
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
        );
        module.exports.push(
            { name: 'bridge_version', kind: 'global', value: 'bridge_version' },
            { name: 'reset', kind: 'function', value: 'reset' },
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
    const low: WasmLowering = {
        program,
        options,
        module,
        layouts: new Map(program.layouts.map((l) => [l.id, l])),
        abis: new Map(program.abis.map((a) => [a.id, a])),
        codes: new Map(program.code.map((c, n) => [c.id, `code${n}`])),
        wrappers: new Map(program.wrappers.map((w, n) => [w.id, `wrapper${n}`])),
        tagNames: [
            ...new Set(
                program.layouts
                    .filter((l) => l.kind === 'union')
                    .flatMap((l) => l.fields.map((f) => f.name)),
            ),
        ].sort(),
        descriptors: reportingDescriptors(program.semantic.program.nominalTypes),
        dataEnd: 16,
        printerNames: new Map(),
        cloneNames: new Map(),
        equalityNames: new Map(),
        displayNames: new Map(),
        disposeNames: new Map(),
    };
    function raise(b: Builder, name: string, payload = unit): void {
        const spelling = low.tagNames.find((n) => reportingName(n) === name) ?? name;
        b.emit(globalSet('error', call('make_union', i32(tag(low, spelling)), payload)));
    }
    function native(
        b: Builder,
        definition: string,
        args: I[],
        argLayouts: string[],
        result: string,
    ): I {
        definition = runtimeDefinition(program.semantic.program, definition);
        requireImport(definition, 'wasm', program.target);
        const name = definition.startsWith('native/') ? definition.slice(7) : definition;
        const kind = argLayouts.length ? layout(low, argLayouts[0]).kind : 'unit';
        const t = argLayouts.length ? scalarType(low, argLayouts[0]) : 'i32';
        const a = args[0],
            c = args[1];
        const x = a && scalarRead(low, argLayouts[0], a),
            y = c && scalarRead(low, argLayouts[1], c);
        const box = (value: I, type = scalarType(low, result)) => b.scalar(value, type);
        const checked = (condition: I, error: string, payload?: () => I) => {
            const failure = b.into(() => {
                const data = payload
                    ? payload()
                    : [
                            'InvalidCharCode',
                            'InvalidArrayLength',
                            'InvalidRandomBound',
                            'IntConversion',
                        ].includes(error)
                      ? a
                      : error === 'NegativeShift'
                        ? c
                        : error === 'AssertionFailed'
                          ? text(
                                low,
                                b,
                                name === 'assert' ? 'The condition is false' : 'assertEqual failed',
                            )
                          : error === 'ResourceLimit'
                            ? text(low, b, arrayResourceMessage)
                            : unit;
                raise(b, error, data);
                b.emit(ret(unit));
            });
            b.emit(iff(condition, failure));
        };
        if (name === 'charList') {
            const cursor = b.local(),
                end = b.save(add(load(a), load(a, 4))),
                code = b.local(),
                byte = b.local();
            const nil = b.save(call('make_union', i32(tag(low, 'nil')), unit)),
                root = b.words([nil]),
                tail = b.local();
            b.emit(set(cursor, load(a)));
            b.emit(set(tail, root));
            const body = b.into(() => {
                b.emit(ins('br_if', [op('i32.ge_u', get(cursor), end)], 'charsEnd'));
                b.emit(set(byte, ins('i32.load8_u', [get(cursor)])));
                b.emit(set(cursor, add(get(cursor), i32(1))));
                const decode = (count: number, mask: number): I[] => {
                    const nested: I[] = [set(code, op('i32.and', get(byte), i32(mask)))];
                    for (let n = 1; n < count; n++)
                        nested.push(
                            set(
                                code,
                                op(
                                    'i32.or',
                                    op('i32.shl', get(code), i32(6)),
                                    op('i32.and', ins('i32.load8_u', [get(cursor)]), i32(63)),
                                ),
                            ),
                            set(cursor, add(get(cursor), i32(1))),
                        );
                    return nested;
                };
                b.emit(
                    iff(
                        op('i32.lt_u', get(byte), i32(128)),
                        [set(code, get(byte))],
                        [
                            iff(op('i32.lt_u', get(byte), i32(224)), decode(2, 31), [
                                iff(
                                    op('i32.lt_u', get(byte), i32(240)),
                                    decode(3, 15),
                                    decode(4, 7),
                                ),
                            ]),
                        ],
                    ),
                );
                const character = b.scalar(get(code), 'i32'),
                    pair = b.words([character, nil]),
                    node = b.save(call('make_union', i32(tag(low, 'cons')), pair));
                b.emit(store(get(tail), node));
                b.emit(set(tail, at(pair, 1)));
                b.emit(ins('br', [], 'chars'));
            });
            blockLoop(b, 'charsEnd', 'chars', body);
            return load(root);
        }
        if (name === '[::]') return b.words([i32(0), i32(0)]);
        if (name === '[:push:]') {
            const old = b.save(load(a, 4)),
                n = b.save(add(old, i32(1)));
            const data = b.save(call('allocate', op('i32.mul', n, i32(4))));
            b.emit(ins('memory.copy', [data, load(a), op('i32.mul', old, i32(4))]));
            b.emit(store(add(data, op('i32.mul', old, i32(4))), c));
            return b.words([data, n]);
        }
        if (name === 'array') {
            checked(op('i64.lt_s', x, i64(0n)), 'InvalidArrayLength');
            checked(
                op(
                    'i64.gt_u',
                    x,
                    i64(BigInt(Math.min(maxCollectionLength, Math.floor(maxCollectionBytes / 4)))),
                ),
                'ResourceLimit',
            );
            const n = b.save(op('i32.wrap_i64', x)),
                data = b.save(call('allocate', op('i32.mul', n, i32(4))));
            each(b, n, (k) =>
                b.emit(
                    store(add(data, op('i32.mul', k, i32(4))), call(clone(low, argLayouts[1]), c)),
                ),
            );
            return b.words([data, n]);
        }
        if (name === 'size') return box(op('i64.extend_i32_u', load(call('lens_get', a), 4)));
        if (name === '[]' || name === 'swapElements' || name === 'slice') {
            const lens = args[name === '[]' ? 1 : 2],
                vector = b.save(call('lens_get', lens));
            const length = op('i64.extend_i32_u', load(vector, 4));
            if (name === 'slice') {
                checked(
                    op('i32.or', op('i64.gt_u', x, y), op('i64.gt_u', y, length)),
                    'InvalidSlice',
                    () => {
                        const count = b.scalar(length, 'i64');
                        return b.words([c, count, a]);
                    },
                );
                return b.own(
                    b.words([
                        add(load(vector), op('i32.mul', op('i32.wrap_i64', x), i32(4))),
                        op('i32.wrap_i64', op('i64.sub', y, x)),
                    ]),
                );
            }
            checked(op('i64.ge_u', x, length), 'IndexOutOfBounds', () => {
                const count = b.scalar(length, 'i64');
                return b.words([a, count]);
            });
            const address = add(load(vector), op('i32.mul', op('i32.wrap_i64', x), i32(4)));
            if (name === '[]') return b.lens(0, address);
            checked(op('i64.ge_u', y, length), 'IndexOutOfBounds', () => {
                const count = b.scalar(length, 'i64');
                return b.words([c, count]);
            });
            const other = add(load(vector), op('i32.mul', op('i32.wrap_i64', y), i32(4))),
                old = b.save(load(address));
            b.emit(store(address, load(other)));
            b.emit(store(other, old));
            return unit;
        }
        if (name === 'dup') return call(clone(low, result), call('lens_get', a));
        if (name === 'fst') return b.project(a, 0);
        if (name === 'random') {
            checked(
                op('i32.or', op('i64.eqz', x), op('i64.ge_u', x, i64(4294967296n))),
                'InvalidRandomBound',
            );
            b.emit(
                globalSet(
                    'rng',
                    op('i32.xor', global('rng'), op('i32.shl', global('rng'), i32(13))),
                ),
            );
            b.emit(
                globalSet(
                    'rng',
                    op('i32.xor', global('rng'), op('i32.shr_u', global('rng'), i32(17))),
                ),
            );
            b.emit(
                globalSet(
                    'rng',
                    op('i32.xor', global('rng'), op('i32.shl', global('rng'), i32(5))),
                ),
            );
            return box(
                op('i64.extend_i32_u', op('i32.rem_u', global('rng'), op('i32.wrap_i64', x))),
            );
        }
        if (name === 'heapsize') return box(i64(0n));
        if (name === 'not') return box(op('i32.eqz', x));
        if (name === '==' || name === '!=' || name === 'assertEqual') {
            const eq = call(equality(low, argLayouts[0]), a, c);
            if (name === 'assertEqual') {
                checked(op('i32.eqz', eq), 'AssertionFailed');
                return unit;
            }
            return box(name === '==' ? eq : op('i32.eqz', eq));
        }
        if (name === 'assert') {
            checked(op('i32.eqz', x), 'AssertionFailed');
            return unit;
        }
        if (name === 'panic') {
            raise(b, 'Panic', a);
            b.emit(ret(unit));
            return unit;
        }
        if (name === 'getInput') {
            if (!low.module.imports.some((i) => i.name === 'read_line'))
                low.module.imports.push({
                    module: 'laminar',
                    name: 'read_line',
                    params: [],
                    results: ['i32'],
                });
            b.emit(call('write_string', load(a), load(a, 4)));
            return call('read_line');
        }
        if (name === 'print' || name === 'write') {
            if (kind !== 'string') unsupported(`${name} requires String`);
            b.emit(call('write_string', load(a), load(a, 4)));
            if (name === 'print') b.emit(call('putchar', i32(10)));
            return unit;
        }
        if (['+', '-', '*', '/', '%', '~-'].includes(name)) {
            if (kind === 'string') return unsupported('String concatenation');
            const base = { '+': 'add', '-': 'sub', '*': 'mul', '/': 'div', '%': 'rem' }[name];
            if (name === '~-') {
                let value =
                    t === 'f64'
                        ? op('f64.neg', x)
                        : op(`${t}.sub`, t === 'i64' ? i64(0n) : i32(0), x);
                if (kind === 'u8') value = op('i32.and', value, i32(255));
                return box(value);
            }
            const signed = kind === 'i64',
                float = t === 'f64';
            if ((name === '/' || name === '%') && !float) {
                checked(op(`${t}.eqz`, y), 'DivisionByZero');
                if (signed) {
                    // Wasm traps on MIN/-1; Laminar wraps that one quotient.
                    const out = b.local('i64');
                    b.emit(
                        iff(
                            op('i64.eq', y, i64(-1n)),
                            [set(out, name === '/' ? op('i64.sub', i64(0n), x) : i64(0n))],
                            [set(out, op(`i64.${base}_s`, x, y))],
                        ),
                    );
                    return box(get(out));
                }
            }
            let value =
                float && name === '%'
                    ? call('remainder', x, y)
                    : op(`${t}.${base}${['/', '%'].includes(name) && !float ? '_u' : ''}`, x, y);
            if (kind === 'u8') value = op('i32.and', value, i32(255));
            return box(value);
        }
        const cmp: Record<string, string> = { '<': 'lt', '>': 'gt', '<=': 'le', '>=': 'ge' };
        if (cmp[name])
            return box(
                op(`${t}.${cmp[name]}${t === 'f64' ? '' : kind === 'i64' ? '_s' : '_u'}`, x, y),
            );
        if (name === 'toFloat') return box(op('f64.convert_i64_s', x));
        if (name === 'charCode') return box(op('i64.extend_i32_u', x));
        if (name === 'charFromCode') {
            checked(
                op(
                    'i32.or',
                    op('i64.gt_u', x, i64(0x10ffffn)),
                    op('i32.and', op('i64.ge_u', x, i64(0xd800n)), op('i64.le_u', x, i64(0xdfffn))),
                ),
                'InvalidCharCode',
            );
            return box(op('i32.wrap_i64', x));
        }
        if (['round', 'floor', 'ceil', 'trunc'].includes(name)) {
            const rounded = b.save(
                name === 'round'
                    ? op(
                          'f64.add',
                          op('f64.floor', x),
                          op(
                              'f64.convert_i64_s',
                              op(
                                  'i64.extend_i32_u',
                                  op('f64.ge', op('f64.sub', x, op('f64.floor', x)), f64(0.5)),
                              ),
                          ),
                      )
                    : op(`f64.${name}`, x),
                'f64',
            );
            checked(
                op(
                    'i32.or',
                    op('f64.ne', rounded, rounded),
                    op(
                        'i32.or',
                        op('f64.lt', rounded, f64(-(2 ** 63))),
                        op('f64.ge', rounded, f64(2 ** 63)),
                    ),
                ),
                'IntConversion',
            );
            return box(op('i64.trunc_f64_s', rounded));
        }
        if (['toU8', 'toU32', 'toU64', 'toInt'].includes(name)) {
            const to = scalarType(low, result);
            let value =
                t === to ? x : to === 'i64' ? op('i64.extend_i32_u', x) : op('i32.wrap_i64', x);
            if (layout(low, result).kind === 'u8') value = op('i32.and', value, i32(255));
            return box(value);
        }
        const bit: Record<string, string> = {
            bitAnd: 'and',
            bitOr: 'or',
            bitXor: 'xor',
            bitShiftLeft: 'shl',
            bitShiftRight: 'shr_u',
            bitRotateLeft: 'rotl',
            bitRotateRight: 'rotr',
        };
        if (name === 'bitNot')
            return box(op(`${t}.xor`, x, t === 'i64' ? i64(-1n) : i32(kind === 'u8' ? 255 : -1)));
        if (bit[name]) {
            const width = kind === 'u8' ? 8 : t === 'i32' ? 32 : 64;
            let rhs = y;
            if (name.startsWith('bitShift') || name.startsWith('bitRotate')) {
                if (name.startsWith('bitShift'))
                    checked(op('i64.lt_s', y, i64(0n)), 'NegativeShift');
                rhs = t === 'i32' ? op('i32.wrap_i64', y) : y;
            }
            let value = op(`${t}.${bit[name]}`, x, rhs);
            if (name.startsWith('bitShift'))
                value = op(
                    'select',
                    t === 'i32' ? i32(0) : i64(0n),
                    value,
                    op('i64.ge_u', y, i64(BigInt(width))),
                );
            if (kind === 'u8' && name.startsWith('bitRotate')) {
                const count = op('i32.and', rhs, i32(7)),
                    back = op('i32.sub', i32(8), count);
                value =
                    name === 'bitRotateLeft'
                        ? op('i32.or', op('i32.shl', x, count), op('i32.shr_u', x, back))
                        : op('i32.or', op('i32.shr_u', x, count), op('i32.shl', x, back));
            }
            if (kind === 'u8') value = op('i32.and', value, i32(255));
            return box(value);
        }
        return unsupported(`Native import ${definition}`);
    }

    // ---- Private bridge (boundary mode) -------------------------------------------------------
    // Every distinct wire type (structure plus concrete layout ids) gets a lazily generated trio
    // of helpers `bridge_size_N`, `bridge_write_N` and `bridge_read_N`. The frame cursor and end
    // live in two private mutable globals so the helpers recurse without multi-value returns.
    // Encoding is size-then-write into one arena frame.
    /** A vector of zero-width elements is capped at this many elements (mirrors `bridge.ts`). */
    const ZERO_WIDTH_ELEMENT_CAP = 2 ** 24;
    const frameCap = i64(BigInt(MAX_BRIDGE_FRAME_BYTES));
    const bridgeCursor = () => global('bridge_cursor');
    const bridgeEnd = () => global('bridge_end');
    const bridgeAdvance = (bytes: I) => globalSet('bridge_cursor', add(bridgeCursor(), bytes));
    const u32Wide = (value: I): I => op('i64.extend_i32_u', value);
    type BridgeHelpers = { id: number; size?: string; write?: string; read?: string };
    const bridgeTypes = new Map<string, BridgeHelpers>();
    // Recursive nominals (`ref` wires) are named definitions: one helper trio per definition, called
    // by every position of it with the level one deeper. The level is an argument (`p1` of the
    // size and write helpers, `p0` of the read helper), never state, so nothing needs unwinding;
    // a definition's helper traps 9 when the level passes the cap.
    const wireDefinitions = boundary?.definitions ?? [];
    const wireMaxDepth = boundary?.maxDepth ?? LM_WIRE_MAX_DEPTH;
    const resolveWire = (wire: WasmWireValue): WasmWireValue =>
        wire.tag === 'ref'
            ? (wireDefinitions[wire.id] ?? unsupported(`Unknown wire definition ${wire.id}`))
            : wire;
    /** The level a helper of `wire` runs at when its caller is at `depth`. */
    const nextDepth = (wire: WasmWireValue, depth: I): I =>
        wire.tag === 'ref' ? add(depth, i32(1)) : depth;
    const requireWireDepth = (b: Builder, wire: WasmWireValue, depth: I): void => {
        if (wire.tag === 'ref')
            b.emit(iff(op('i32.gt_u', depth, i32(wireMaxDepth)), trap(TRAP_WIRE_DEPTH)));
    };
    const bridgeHelpers = (wire: WasmWireValue): BridgeHelpers => {
        const key = wire.tag === 'ref' ? `ref:${wire.id}` : JSON.stringify(wire);
        let entry = bridgeTypes.get(key);
        if (!entry) bridgeTypes.set(key, (entry = { id: bridgeTypes.size }));
        return entry;
    };

    /** The smallest encoded width of one value; mirrors `minimumWidth` in `bridge.ts`. */
    function bridgeMinWidth(wire: WasmWireValue, open: readonly number[] = []): number {
        switch (wire.tag) {
            case 'scalar':
                return fixedWidth(wire)!;
            case 'string':
            case 'bytes':
            case 'vector':
                return 4;
            case 'record':
                return wire.fields.reduce(
                    (sum, field) => sum + bridgeMinWidth(field.type, open),
                    0,
                );
            case 'union':
                return Math.min(
                    ...wire.cases.map(
                        (c) => 4 + c.payload.reduce((s, p) => s + bridgeMinWidth(p, open), 0),
                    ),
                );
            case 'ref':
                // Mirrors `minimumWidth` in `bridge.ts`: nothing while its own definition is open.
                return open.includes(wire.id)
                    ? 0
                    : bridgeMinWidth(resolveWire(wire), [...open, wire.id]);
        }
    }

    /** Trap 7 unless `bytes` bytes remain between the cursor and the frame end. */
    function requireBridgeBytes(b: Builder, bytes: I): void {
        b.emit(
            iff(
                op(
                    'i32.or',
                    op('i32.gt_u', bridgeCursor(), bridgeEnd()),
                    op('i32.lt_u', op('i32.sub', bridgeEnd(), bridgeCursor()), bytes),
                ),
                trap(7),
            ),
        );
    }

    /** The positional payload references of a union box `p`, for a case with `count` payloads. */
    const unionItems = (p: I, count: number): I[] =>
        count === 0
            ? []
            : count === 1
              ? [load(p, 4)]
              : Array.from({ length: count }, (_, n) => load(load(p, 4), n * 4));

    /**
     * The field tuple of a record value. A nominal record is a one-case union box `[tag, tuple]`
     * (its concrete constructor is `wire.nominal`); any other record is the tuple itself.
     */
    const recordFields = (wire: WasmWireRecord, p: I): I =>
        wire.nominal !== undefined ? load(p, 4) : p;

    /** Encoded size (an i64 expression) of one boxed value. */
    const bridgeSizeOf = (wire: WasmWireValue, value: I, depth: I): I => {
        const width = fixedWidth(wire);
        return width === undefined
            ? call(bridgeSize(wire), value, nextDepth(wire, depth))
            : i64(BigInt(width));
    };

    function bridgeSize(reference: WasmWireValue): string {
        const entry = bridgeHelpers(reference);
        if (entry.size) return entry.size;
        const name = (entry.size = `bridge_size_${entry.id}`);
        const wire = resolveWire(reference);
        const fn = func(name, 2, ['i64']),
            b = new Builder(fn),
            p = get('p0'),
            d = get('p1');
        low.module.functions.push(fn);
        requireWireDepth(b, reference, d);
        const total = b.local('i64');
        const grow = (amount: I) => {
            b.emit(set(total, op('i64.add', get(total), amount)));
            b.emit(iff(op('i64.gt_u', get(total), frameCap), trap(8)));
        };
        switch (wire.tag) {
            case 'scalar':
                b.emit(i64(BigInt(fixedWidth(wire)!)));
                return name;
            case 'string':
            case 'bytes':
                b.emit(op('i64.add', u32Wide(load(p, 4)), i64(4n)));
                return name;
            case 'vector':
                b.emit(set(total, i64(4n)));
                if (wire.container === 'list')
                    eachCons(b, tag(low, 'cons'), p, (pair) =>
                        grow(bridgeSizeOf(wire.element, load(pair), d)),
                    );
                else
                    each(b, load(p, 4), (k) =>
                        grow(
                            bridgeSizeOf(
                                wire.element,
                                load(add(load(p), op('i32.mul', k, i32(4)))),
                                d,
                            ),
                        ),
                    );
                break;
            case 'record':
                b.emit(set(total, i64(0n)));
                wire.fields.forEach((field, n) =>
                    grow(bridgeSizeOf(field.type, load(recordFields(wire, p), n * 4), d)),
                );
                break;
            case 'union':
                for (const entry of wire.cases) {
                    const side = b.into(() => {
                        b.emit(set(total, i64(4n)));
                        unionItems(p, entry.payload.length).forEach((item, n) =>
                            grow(bridgeSizeOf(entry.payload[n]!, item, d)),
                        );
                        b.emit(ret(get(total)));
                    });
                    b.emit(iff(op('i32.eq', load(p), i32(constructorTag(low, entry.name))), side));
                }
                // A tag outside the declared cases is unreachable after type checking.
                b.trap(4);
                return name;
        }
        b.emit(get(total));
        return name;
    }

    /** Write one boxed value of `wire`, which is `depth` levels deep, at the cursor. */
    const bridgeWriteOf = (wire: WasmWireValue, value: I, depth: I): I =>
        call(bridgeWrite(wire), value, nextDepth(wire, depth));

    function bridgeWrite(reference: WasmWireValue): string {
        const entry = bridgeHelpers(reference);
        if (entry.write) return entry.write;
        const name = (entry.write = `bridge_write_${entry.id}`);
        const wire = resolveWire(reference);
        const fn = func(name, 2, []),
            b = new Builder(fn),
            p = get('p0'),
            d = get('p1');
        low.module.functions.push(fn);
        requireWireDepth(b, reference, d);
        const put = (store: string, value: I, width: number) => {
            b.emit(ins(store, [bridgeCursor(), value]));
            b.emit(bridgeAdvance(i32(width)));
        };
        switch (wire.tag) {
            case 'scalar':
                switch (wire.scalar) {
                    case 'unit':
                        break;
                    case 'bool':
                    case 'u8':
                        put('i32.store8', load(p), 1);
                        break;
                    case 'u32':
                        put('i32.store', load(p), 4);
                        break;
                    case 'int':
                    case 'u64':
                        put('i64.store', ins('i64.load', [p]), 8);
                        break;
                    case 'float':
                        put('f64.store', ins('f64.load', [p]), 8);
                        break;
                }
                break;
            case 'string': {
                const length = b.save(load(p, 4));
                b.emit(store(bridgeCursor(), length));
                b.emit(ins('memory.copy', [add(bridgeCursor(), i32(4)), load(p), length]));
                b.emit(bridgeAdvance(add(i32(4), length)));
                break;
            }
            case 'bytes': {
                const count = b.save(load(p, 4));
                b.emit(store(bridgeCursor(), count));
                b.emit(bridgeAdvance(i32(4)));
                each(b, count, (k) =>
                    b.emit(
                        ins('i32.store8', [
                            add(bridgeCursor(), k),
                            load(load(add(load(p), op('i32.mul', k, i32(4))))),
                        ]),
                    ),
                );
                b.emit(bridgeAdvance(count));
                break;
            }
            case 'vector': {
                if (wire.container === 'list') {
                    // The count prefix comes first on the wire, so count the chain, then write it.
                    const count = b.local();
                    b.emit(set(count, i32(0)));
                    eachCons(b, tag(low, 'cons'), p, () =>
                        b.emit(set(count, add(get(count), i32(1)))),
                    );
                    b.emit(store(bridgeCursor(), get(count)));
                    b.emit(bridgeAdvance(i32(4)));
                    eachCons(b, tag(low, 'cons'), p, (pair) =>
                        b.emit(bridgeWriteOf(wire.element, load(pair), d)),
                    );
                    break;
                }
                const count = b.save(load(p, 4));
                b.emit(store(bridgeCursor(), count));
                b.emit(bridgeAdvance(i32(4)));
                each(b, count, (k) =>
                    b.emit(
                        bridgeWriteOf(
                            wire.element,
                            load(add(load(p), op('i32.mul', k, i32(4)))),
                            d,
                        ),
                    ),
                );
                break;
            }
            case 'record':
                wire.fields.forEach((field, n) =>
                    b.emit(bridgeWriteOf(field.type, load(recordFields(wire, p), n * 4), d)),
                );
                break;
            case 'union':
                for (const entry of wire.cases) {
                    const side = b.into(() => {
                        b.emit(store(bridgeCursor(), i32(entry.discriminator)));
                        b.emit(bridgeAdvance(i32(4)));
                        unionItems(p, entry.payload.length).forEach((item, n) =>
                            b.emit(bridgeWriteOf(entry.payload[n]!, item, d)),
                        );
                        b.emit(ins('return'));
                    });
                    b.emit(iff(op('i32.eq', load(p), i32(constructorTag(low, entry.name))), side));
                }
                b.trap(4);
                break;
        }
        return name;
    }

    /** Read one boxed value of `wire` at the cursor; unit needs no helper call. */
    const bridgeReadOf = (b: Builder, wire: WasmWireValue, depth: I): I =>
        (wire.tag === 'scalar' && wire.scalar === 'unit') ||
        // An empty record lowers to the unit layout and encodes as nothing.
        (wire.tag === 'record' && wire.fields.length === 0 && wire.nominal === undefined)
            ? unit
            : b.save(call(bridgeRead(wire), nextDepth(wire, depth)));

    function bridgeRead(reference: WasmWireValue): string {
        const entry = bridgeHelpers(reference);
        if (entry.read) return entry.read;
        const name = (entry.read = `bridge_read_${entry.id}`);
        const wire = resolveWire(reference);
        const fn = func(name, 1),
            b = new Builder(fn),
            d = get('p0');
        low.module.functions.push(fn);
        requireWireDepth(b, reference, d);
        const fixed = (type: ValueType, loadOp: string, width: number) => {
            requireBridgeBytes(b, i32(width));
            const value = b.scalar(ins(loadOp, [bridgeCursor()]), type);
            b.emit(bridgeAdvance(i32(width)));
            b.emit(value);
        };
        switch (wire.tag) {
            case 'scalar':
                switch (wire.scalar) {
                    case 'unit':
                        b.emit(unit);
                        break;
                    case 'bool':
                    case 'u8':
                        fixed('i32', 'i32.load8_u', 1);
                        break;
                    case 'u32':
                        fixed('i32', 'i32.load', 4);
                        break;
                    case 'int':
                    case 'u64':
                        fixed('i64', 'i64.load', 8);
                        break;
                    case 'float':
                        fixed('f64', 'f64.load', 8);
                        break;
                }
                break;
            case 'string': {
                requireBridgeBytes(b, i32(4));
                const length = b.save(load(bridgeCursor()));
                b.emit(bridgeAdvance(i32(4)));
                requireBridgeBytes(b, length);
                const bytes = b.save(call('allocate', length));
                // The result is built first: its words come out before the copy and the advance.
                const packed = b.words([bytes, length]);
                b.emit(ins('memory.copy', [bytes, bridgeCursor(), length]));
                b.emit(bridgeAdvance(length));
                b.emit(packed);
                break;
            }
            case 'bytes': {
                requireBridgeBytes(b, i32(4));
                const count = b.save(load(bridgeCursor()));
                b.emit(bridgeAdvance(i32(4)));
                requireBridgeBytes(b, count);
                // Guest Vector(U8) is unpacked: one boxed slot per byte.
                const data = b.save(call('allocate', op('i32.mul', count, i32(4))));
                each(b, count, (k) => {
                    const box = b.scalar(ins('i32.load8_u', [add(bridgeCursor(), k)]), 'i32');
                    b.emit(store(add(data, op('i32.mul', k, i32(4))), box));
                });
                // As for a string, the result is built before the advance.
                const packed = b.words([data, count]);
                b.emit(bridgeAdvance(count));
                b.emit(packed);
                break;
            }
            case 'vector': {
                requireBridgeBytes(b, i32(4));
                const count = b.save(load(bridgeCursor()));
                b.emit(bridgeAdvance(i32(4)));
                const minimum = bridgeMinWidth(wire.element);
                // A claimed count must fit the remaining bytes; zero-width elements get a cap.
                b.emit(
                    iff(
                        minimum > 0
                            ? op(
                                  'i64.gt_u',
                                  op('i64.mul', u32Wide(count), i64(BigInt(minimum))),
                                  u32Wide(op('i32.sub', bridgeEnd(), bridgeCursor())),
                              )
                            : op('i32.gt_u', count, i32(ZERO_WIDTH_ELEMENT_CAP)),
                        trap(7),
                    ),
                );
                if (wire.container === 'list') {
                    // Build the chain front to back: each new cell is linked through the previous
                    // cell's tail slot, so a list of any length decodes in O(1) stack. The tail
                    // slot starts at the root and ends holding a fresh `nil`.
                    const root = b.words([i32(0)]);
                    const tail = b.local();
                    b.emit(set(tail, root));
                    each(b, count, () => {
                        const head = bridgeReadOf(b, wire.element, d);
                        const pair = b.words([head, i32(0)]);
                        const cell = b.save(call('make_union', i32(tag(low, 'cons')), pair));
                        b.emit(store(get(tail), cell));
                        b.emit(set(tail, add(pair, i32(4))));
                    });
                    b.emit(store(get(tail), call('make_union', i32(tag(low, 'nil')), unit)));
                    b.emit(load(root));
                    break;
                }
                const data = b.save(call('allocate', op('i32.mul', count, i32(4))));
                each(b, count, (k) => {
                    const item = bridgeReadOf(b, wire.element, d);
                    b.emit(store(add(data, op('i32.mul', k, i32(4))), item));
                });
                b.emit(b.words([data, count]));
                break;
            }
            case 'record': {
                const fields = wire.fields.map((field) => bridgeReadOf(b, field.type, d));
                const tuple = fields.length ? b.words(fields) : unit;
                // A nominal record wraps its tuple in the one-case union box.
                b.emit(
                    wire.nominal !== undefined
                        ? call('make_union', i32(tag(low, wire.nominal)), tuple)
                        : tuple,
                );
                break;
            }
            case 'union': {
                requireBridgeBytes(b, i32(4));
                const discriminator = b.save(load(bridgeCursor()));
                b.emit(bridgeAdvance(i32(4)));
                for (const entry of wire.cases) {
                    const side = b.into(() => {
                        const items = entry.payload.map((payload) => bridgeReadOf(b, payload, d));
                        const reference =
                            items.length === 0
                                ? unit
                                : items.length === 1
                                  ? items[0]!
                                  : b.words(items);
                        const made = b.save(
                            call('make_union', i32(constructorTag(low, entry.name)), reference),
                        );
                        b.emit(ret(made));
                    });
                    b.emit(iff(op('i32.eq', discriminator, i32(entry.discriminator)), side));
                }
                // An unknown discriminator is a malformed frame.
                b.trap(7);
                break;
            }
        }
        return name;
    }

    /**
     * The encoded size of a top-level bridge payload as an i32, trapping 8 past the frame cap.
     * Nested helpers check as they accumulate; this covers fixed-width, string and bytes values.
     */
    function bridgeFrameSize(b: Builder, sizes: I[]): I {
        const total = b.save(
            sizes.reduce((sum, size) => op('i64.add', sum, size), i64(0n)),
            'i64',
        );
        b.emit(iff(op('i64.gt_u', total, frameCap), trap(8)));
        return b.save(op('i32.wrap_i64', total));
    }

    /** Trap 7 unless `[start, start + length)` lies inside linear memory and starts past zero. */
    function guardBridgeFrame(b: Builder, start: I, length: I): void {
        const memoryBytes = () => op('i32.shl', ins('memory.size'), i32(16));
        b.emit(
            iff(
                op(
                    'i32.or',
                    op('i32.lt_u', start, i32(8)),
                    op(
                        'i32.or',
                        op('i32.gt_u', start, memoryBytes()),
                        op('i32.gt_u', length, op('i32.sub', memoryBytes(), start)),
                    ),
                ),
                trap(7),
            ),
        );
    }

    /** Point the decoder at `[start, start + length)`. */
    const bridgeFrame = (b: Builder, start: I, length: I): void => {
        b.emit(globalSet('bridge_cursor', start));
        b.emit(globalSet('bridge_end', add(start, length)));
    };
    /** Trap 7 unless the decoder consumed its frame exactly. */
    const requireBridgeConsumed = (b: Builder): void => {
        b.emit(iff(op('i32.ne', bridgeCursor(), bridgeEnd()), trap(7)));
    };
    /** Trap 8 when a frame length exceeds the cap (the loader enforces the same limit). */
    const requireBridgeCap = (b: Builder, length: I): void => {
        b.emit(iff(op('i32.gt_u', length, i32(MAX_BRIDGE_FRAME_BYTES)), trap(8)));
    };

    /**
     * A hosted wrapper: encode the boxed arguments into an arena argument frame, call the private
     * import, then decode its outcome. Status 0 returns a fresh boxed result; status 1 maps the
     * one-based canonical discriminator to the concrete union tag by case name and sets `error`.
     * The caller owns the wrapper's arguments, so they are not disposed here.
     */
    function lowerHostWrapper(
        b: Builder,
        wrapper: Extract<ConcreteWrapper, { kind: 'host' }>,
        abi: ConcreteABI,
        args: I[],
    ): I {
        const host = boundary?.hosts.find((entry) => entry.definition === wrapper.definition);
        if (!host)
            return unsupported(`Missing bridge plan for hosted operation ${wrapper.definition}`);
        if (host.parameters.length !== args.length || abi.arguments.length !== args.length)
            return unsupported(`Hosted operation ${wrapper.definition} lost a parameter`);

        const frameLength = bridgeFrameSize(
            b,
            host.parameters.map((wire, index) => bridgeSizeOf(wire, args[index]!, i32(0))),
        );
        const frame = b.save(call('allocate', frameLength));
        b.emit(globalSet('bridge_cursor', frame));
        host.parameters.forEach((wire, index) => b.emit(bridgeWriteOf(wire, args[index]!, i32(0))));

        const response = b.save(call(HOST_IMPORT_NAME, i32(host.operationId), frame, frameLength));
        guardBridgeFrame(b, response, i32(HEADER_BYTES));
        const payloadLength = b.save(load(response));
        const status = b.save(load(response, 4));
        const payload = add(response, i32(HEADER_BYTES));
        requireBridgeCap(b, payloadLength);
        guardBridgeFrame(b, payload, payloadLength);

        const ok = b.into(() => {
            bridgeFrame(b, payload, payloadLength);
            const result = b.save(bridgeReadOf(b, host.result, i32(0)));
            requireBridgeConsumed(b);
            b.emit(ret(result));
        });
        b.emit(iff(op('i32.eq', status, i32(STATUS_OK)), ok));

        // A declared error's payload is a union value over the operation's error row; decoding
        // it builds the same union box a program's own `raise` would, so unwinding is unchanged.
        const declared = b.into(() => {
            if (host.errors) {
                bridgeFrame(b, payload, payloadLength);
                const error = b.save(bridgeReadOf(b, host.errors, i32(0)));
                requireBridgeConsumed(b);
                b.emit(globalSet('error', error));
                b.emit(ret(unit));
            } else b.trap(7);
        });
        b.emit(iff(op('i32.eq', status, i32(STATUS_DECLARED_ERROR)), declared));

        // Any other status is malformed.
        b.trap(7);
        return unit;
    }

    type Context = {
        b: Builder;
        values: Map<string, I>;
        places: Map<string, I>;
        loans: Map<string, I>;
        types: Map<string, string>;
        placeTypes: Map<string, string>;
        lensValues: Set<string>;
        handler: string;
        /**
         * Set when this function's body is being lowered inside a tail-call loop. `label` is
         * the loop's branch label, `parameters` the parameter locals (`p1`..) in call order,
         * and `tail` the output id of the self call that becomes the jump, so only that call is
         * rewritten and a self call elsewhere stays a call. Absent for a function that makes no
         * loopable self call.
         */
        tail?: { label: string; parameters: string[]; tail: string };
    };
    const contexts: Context[] = [];
    function context(fn: WasmFunction): Context {
        return {
            b: new Builder(fn),
            values: new Map(),
            places: new Map(),
            loans: new Map(),
            types: new Map(),
            placeTypes: new Map(),
            lensValues: new Set(),
            handler: 'exit',
        };
    }
    function callback(ctx: Context, emit: (c: Context) => void): { index: number; env: I } {
        const fn = func(`restore${contexts.length}`, 1),
            next = context(fn);
        contexts.push(next);
        low.module.functions.push(fn);
        let n = 0;
        const packed: I[] = [];
        for (const key of ['values', 'places', 'loans'] as const)
            for (const [id, value] of ctx[key]) {
                packed.push(value);
                next[key].set(id, load(get('p0'), n++ * 4));
            }
        next.types = new Map(ctx.types);
        next.placeTypes = new Map(ctx.placeTypes);
        next.lensValues = new Set(ctx.lensValues);
        const env = ctx.b.words(packed);
        emit(next);
        next.b.emit(i32(0));
        return { index: table(low, fn.name), env };
    }
    function defer(ctx: Context, lens: I, emit: (c: Context) => void): I {
        const cb = callback(ctx, emit);
        return ctx.b.lens(4, lens, 0, cb.index, cb.env);
    }
    function value(ctx: Context, id: string): I {
        return ctx.values.get(id) ?? unsupported(`Missing value ${id}`);
    }
    function ref(ctx: Context, slot: SlotRef): I {
        let lens = ctx.places.get(slot.place) ?? unsupported(`Missing place ${slot.place}`);
        // Paths are logical projections: a one-case union splits into its payload,
        // while a product splits into its fields. Read the current representation,
        // since a previous swap or call may have changed this slot's type.
        for (const n of positions(slot.path)) lens = ctx.b.lens(6, lens, n);
        return lens;
    }
    function refType(ctx: Context, slot: SlotRef): string | undefined {
        let id = ctx.placeTypes.get(slot.place);
        for (const n of positions(slot.path)) {
            if (!id) return;
            id = children(low, id)[n];
        }
        return id;
    }
    function clean(ctx: Context, cleanup: readonly (Cleanup | UnwindStep)[]): void {
        for (const c of cleanup) {
            if (c.kind === 'release') {
                const lens = ctx.loans.get(c.loan);
                if (lens) ctx.b.finish(lens);
            } else if (c.kind === 'end') {
                const lens = ctx.places.get(c.slot.place);
                if (lens) ctx.b.finish(lens);
            } else if (c.kind === 'drop-place') {
                const lens = ref(ctx, c.slot),
                    type = refType(ctx, c.slot);
                ctx.b.emit(
                    drop(
                        call(
                            'drop_value',
                            call('lens_get', lens),
                            i32(type ? table(low, disposer(low, type)) : 0),
                        ),
                    ),
                );
                ctx.b.emit(drop(call('lens_set', lens, unit)));
            } else if (c.kind === 'discard') {
                if (ctx.lensValues.has(c.value)) ctx.b.finish(value(ctx, c.value));
                else if (ctx.types.has(c.value))
                    ctx.b.emit(
                        drop(call(disposer(low, ctx.types.get(c.value)!), value(ctx, c.value))),
                    );
            }
        }
    }
    function bind(ctx: Context, p: IRPattern, input: I, id: string): void {
        const b = ctx.b;
        if (p.kind === 'bind') {
            ctx.places.set(p.slot.place, b.own(input));
            ctx.placeTypes.set(p.slot.place, id);
        } else if (p.kind === 'tuple')
            p.items.forEach((p, n) => bind(ctx, p, load(input, n * 4), children(low, id)[n]));
        else if (p.kind === 'constructor') {
            const v = variantLayout(low, id, p.name),
                payload = b.save(load(input, 4));
            if (p.items.length === 1) bind(ctx, p.items[0], payload, v);
            else p.items.forEach((p, n) => bind(ctx, p, load(payload, n * 4), children(low, v)[n]));
        } else if (p.kind === 'others') bind(ctx, p.inner, input, id);
        else if (p.kind === 'drop') b.emit(drop(call(disposer(low, id), input)));
        else if (p.kind !== 'literal') unsupported(`Pattern ${p.kind}`);
    }
    function condition(ctx: Context, p: IRPattern, input: I, id: string): I {
        if (p.kind === 'literal') {
            const v =
                typeof p.value === 'string' ? text(low, ctx.b, p.value) : literal(ctx.b, p.value);
            return call(equality(low, id), input, v);
        }
        if (p.kind === 'tuple')
            return p.items.reduce(
                (a, p, n) =>
                    op('i32.and', a, condition(ctx, p, load(input, n * 4), children(low, id)[n])),
                i32(1),
            );
        if (p.kind === 'constructor') {
            // Nested tests must be guarded by the tag, since the other case can have no payload.
            const out = ctx.b.local();
            const side = ctx.b.into(() => {
                const v = variantLayout(low, id, p.name),
                    payload = load(input, 4);
                const cond =
                    p.items.length === 1
                        ? condition(ctx, p.items[0], payload, v)
                        : p.items.reduce(
                              (a, p, n) =>
                                  op(
                                      'i32.and',
                                      a,
                                      condition(ctx, p, load(payload, n * 4), children(low, v)[n]),
                                  ),
                              i32(1),
                          );
                ctx.b.emit(set(out, cond));
            });
            ctx.b.emit(iff(op('i32.eq', load(input), i32(tag(low, p.name))), side));
            return get(out);
        }
        if (p.kind === 'others')
            return p.excluded.reduce(
                (a, n) => op('i32.and', a, op('i32.ne', load(input), i32(tag(low, n)))),
                i32(1),
            );
        return i32(1);
    }
    function endpoint(id: string): string {
        const l = layout(low, id),
            read = l.fields.find((f) => f.name === 'read'),
            tagged = l.fields.find((f) => f.kind === 'tag');
        if (tagged?.kind === 'tag') return tagged.layout;
        if (read && 'layout' in read && read.layout) return read.layout;
        const parts = l.fields
            .filter((f) => f.name.startsWith('item'))
            .map((f) => endpoint((f as { layout: string }).layout));
        const existing = program.layouts.find(
            (l) =>
                l.kind === 'record' &&
                l.fields.length === parts.length &&
                l.fields.every((f, n) => f.kind === 'value' && f.layout === parts[n]),
        );
        if (existing) return existing.id;
        const name = `read:${id}`;
        low.layouts.set(name, {
            id: name,
            key: '[null,null,"data"]',
            origin: { kind: 'aggregate', items: parts },
            kind: parts.length ? 'record' : 'unit',
            fields: parts.map((layout, n) => ({ kind: 'value', layout, name: `item${n}` })),
        });
        return name;
    }
    function focus(ctx: Context, p: IRPattern, lens: I): I {
        if (p.kind === 'literal' || (p.kind === 'tuple' && !p.items.length)) return ctx.b.own(unit);
        if (p.kind === 'tuple')
            return ctx.b.lens(
                1,
                ctx.b.words(p.items.map((p, n) => focus(ctx, p, ctx.b.project(lens, n)))),
                p.items.length,
            );
        if (p.kind === 'constructor') {
            const payload = ctx.b.project(lens, 1);
            return p.items.length === 1
                ? focus(ctx, p.items[0], payload)
                : ctx.b.lens(
                      1,
                      ctx.b.words(p.items.map((p, n) => focus(ctx, p, ctx.b.project(payload, n)))),
                      p.items.length,
                  );
        }
        return ctx.b.reborrow(lens);
    }
    /**
     * The instructions that turn a self tail call into a jump: reassign each parameter local to
     * the call's argument, then branch to the loop head. Returns undefined unless `i` is a
     * direct invoke of the enclosing code, in tail position, with arguments the loop can take.
     *
     * A pass of the loop reuses the frame, so a call may not be given anything that points into
     * it or that it must keep alive past the jump; those stay calls. The arguments are read
     * before any parameter is replaced, so an argument that is another parameter's own value is
     * safe to assign last.
     */
    function selfTailJump(ctx: Context, i: ConcreteInstruction): I[] | undefined {
        const tail = ctx.tail;
        if (!tail || i.op !== 'invoke' || i.out.id !== tail.tail) return undefined;
        // The arguments are evaluated into their own storage before the jump replaces any
        // parameter, so a plain value is safe to pass along.
        const args = i.args.map((v) => value(ctx, v));
        if (args.length !== tail.parameters.length) return undefined;
        return [
            ...tail.parameters.flatMap((p, n) => [set(p, args[n]!)]),
            ins('br', [], tail.label),
        ];
    }
    function block(ctx: Context, block: ConcreteBlock): I {
        const b = ctx.b;
        for (const i of block.instructions) {
            if (i.op === 'bind') {
                bind(ctx, i.pattern, value(ctx, i.value), ctx.types.get(i.value)!);
                continue;
            }
            if (i.op === 'borrow') {
                const loan =
                    program.semantic.program.units
                        .flatMap((u) => u.loans)
                        .find((l) => l.id === i.loan) ?? unsupported('Missing loan');
                const lens = value(ctx, i.lens);
                if (loan.owners) {
                    ctx.places.set(loan.place, lens);
                    ctx.placeTypes.set(loan.place, endpoint(ctx.types.get(i.lens)!));
                }
                ctx.loans.set(i.loan, lens);
                continue;
            }
            if (i.op === 'trap') {
                const diagnostics = (low.module.traps ??= []);
                const code = 10 + diagnostics.length;
                diagnostics.push(i.diagnostic);
                b.trap(code);
                continue;
            }
            const out = i.out.id,
                id = i.out.layout!;
            ctx.types.set(out, id);
            if (i.out.type.tag === 'flow') ctx.lensValues.add(out);
            let result: I;
            switch (i.op) {
                case 'constant':
                    result = literal(b, i.value);
                    break;
                case 'string': {
                    result = text(low, b, i.head);
                    for (const part of i.parts) {
                        result = b.save(
                            call(
                                'string_concat',
                                result,
                                call(
                                    display(low, ctx.types.get(part.value)!),
                                    value(ctx, part.value),
                                ),
                            ),
                        );
                        result = b.save(call('string_concat', result, text(low, b, part.tail)));
                    }
                    break;
                }
                case 'tuple':
                    result = b.words(i.items.map((v) => value(ctx, v)));
                    break;
                case 'construct': {
                    const inner =
                        i.items.length === 0
                            ? unit
                            : i.items.length === 1
                              ? value(ctx, i.items[0])
                              : b.words(i.items.map((v) => value(ctx, v)));
                    result = call('make_union', i32(tag(low, i.name)), inner);
                    break;
                }
                case 'move': {
                    const lens = ref(ctx, i.slot);
                    result = b.save(call('lens_get', lens));
                    b.emit(drop(call('lens_set', lens, unit)));
                    if (!i.slot.path.length) ctx.placeTypes.delete(i.slot.place);
                    break;
                }
                case 'scalar-read':
                case 'copy-read':
                    result = call(clone(low, id), call('lens_get', ref(ctx, i.slot)));
                    break;
                case 'acquire':
                    result = b.reborrow(ref(ctx, i.slot));
                    break;
                case 'lens-tuple':
                    result = b.lens(1, b.words(i.items.map((v) => value(ctx, v))), i.items.length);
                    break;
                case 'lens-construct': {
                    const payload =
                        i.items.length === 1
                            ? value(ctx, i.items[0])
                            : b.lens(1, b.words(i.items.map((v) => value(ctx, v))), i.items.length);
                    result = b.lens(3, payload, tag(low, i.name));
                    break;
                }
                case 'swap': {
                    const lens = value(ctx, i.lens);
                    result = b.save(call('lens_get', lens));
                    b.emit(drop(call('lens_set', lens, value(ctx, i.value))));
                    b.finish(lens);
                    break;
                }
                case 'give':
                    result =
                        ('loan' in i.from
                            ? ctx.loans.get(i.from.loan)
                            : ctx.places.get(i.from.place)) ?? unsupported('Missing owned lens');
                    break;
                case 'scope':
                    result = blockLower(ctx, i.body);
                    break;
                case 'aslens': {
                    const lens = b.own(value(ctx, i.initial));
                    ctx.places.set(i.backing, lens);
                    ctx.placeTypes.set(i.backing, ctx.types.get(i.initial)!);
                    const cleanup = i.cleanup;
                    result = defer(ctx, lens, (c) => {
                        const result = blockLower(c, cleanup);
                        c.b.emit(drop(call(disposer(low, cleanup.layout), result)));
                    });
                    break;
                }
                case 'make-callable': {
                    const callable = program.callables.find((c) => c.id === i.callable)!;
                    const env = b.words(i.captures.map((c) => value(ctx, c.value)));
                    result = b.words(
                        layout(low, callable.layout).fields.map((f) => {
                            if (f.name === 'environment') return env;
                            if (f.name === 'dispose')
                                return i32(table(low, low.wrappers.get(callable.dispose)!));
                            // A member that never escapes is only called directly; its
                            // indirect-call slots are empty, as in C and Go (0 is null).
                            const entry = callable.entries.find((e) => e.field === f.name);
                            return entry?.wrapper
                                ? i32(table(low, low.wrappers.get(entry.wrapper)!))
                                : i32(0);
                        }),
                    );
                    break;
                }
                case 'native':
                case 'invoke': {
                    if (i.detached) unsupported('Detached tasks');
                    // A self tail call in tail position becomes a jump to the loop head
                    // instead of a call, so the frame is reused rather than grown.
                    const tailJump = selfTailJump(ctx, i);
                    if (tailJump) {
                        tailJump.forEach((jump) => b.emit(jump));
                        result = unit;
                        break;
                    }
                    const abi = low.abis.get(i.abi)!;
                    const args = i.args.map((v) => value(ctx, v));
                    const adapters = i.args.filter((v) => ctx.lensValues.has(v));
                    if (i.field) {
                        const callee = value(ctx, i.callee),
                            fields = layout(low, ctx.types.get(i.callee)!).fields;
                        const env = load(
                                callee,
                                fields.findIndex((f) => f.name === 'environment') * 4,
                            ),
                            entry = load(callee, fields.findIndex((f) => f.name === i.field) * 4);
                        result = ins('call_indirect', [env, ...args, entry], args.length + 1);
                    } else {
                        const w = program.wrappers.find((w) => w.id === i.wrapper)!;
                        let env = i32(0);
                        if (i.op === 'invoke') {
                            const callee = value(ctx, i.callee),
                                fields = layout(low, ctx.types.get(i.callee)!).fields;
                            env = load(
                                callee,
                                fields.findIndex((f) => f.name === 'environment') * 4,
                            );
                        }
                        result = call(low.wrappers.get(w.id)!, env, ...args);
                    }
                    result = b.save(result);
                    // An uncaught call reports and aborts, so it traps even when the callee's
                    // declared row is empty and has no error ABI to check.
                    if (abi.error || i.uncaught) {
                        const failure = b.into(() => {
                            // Cleanups are user code, so none may run with this error pending.
                            const pending = b.save(global('error'));
                            b.emit(globalSet('error', i32(0)));
                            [...adapters].reverse().forEach((v) => b.finish(value(ctx, v)));
                            clean(ctx, i.unwind ?? []);
                            b.emit(globalSet('error', pending));
                            if (i.uncaught) b.trap(4);
                            else b.emit(ins('br', [], ctx.handler));
                        });
                        b.emit(iff(global('error'), failure));
                    }
                    if (ctx.lensValues.has(out)) {
                        if (adapters.length)
                            result = defer(ctx, result, (c) =>
                                [...adapters].reverse().forEach((v) => c.b.finish(value(c, v))),
                            );
                    } else [...adapters].reverse().forEach((v) => b.finish(value(ctx, v)));
                    break;
                }
                case 'case':
                case 'case-focus': {
                    const subjectId = ctx.types.get(i.value)!,
                        subjectLayout = i.op === 'case' ? subjectId : endpoint(subjectId);
                    const subject = b.save(
                        i.op === 'case'
                            ? value(ctx, i.value)
                            : call('lens_get', value(ctx, i.value)),
                    );
                    const joined = b.local(),
                        label = `case${b.fn.locals.length}`;
                    const before = {
                        places: new Map(ctx.places),
                        loans: new Map(ctx.loans),
                        placeTypes: new Map(ctx.placeTypes),
                    };
                    const branches = b.into(() => {
                        for (const arm of i.cases) {
                            ctx.places = new Map(before.places);
                            ctx.loans = new Map(before.loans);
                            ctx.placeTypes = new Map(before.placeTypes);
                            const test = condition(ctx, arm.pattern, subject, subjectLayout);
                            const branch = b.into(() => {
                                clean(ctx, arm.setup ?? []);
                                if ('place' in arm) {
                                    const lens = focus(ctx, arm.pattern, value(ctx, i.value));
                                    ctx.places.set(arm.place, lens);
                                    ctx.loans.set(arm.loan, lens);
                                    // The view layout follows the slots in its body; scalar and tuple projections use the same cells.
                                } else bind(ctx, arm.pattern, subject, subjectLayout);
                                const got = blockLower(ctx, arm.body);
                                b.emit(set(joined, got));
                                clean(ctx, arm.restored ?? []);
                                b.emit(ins('br', [], label));
                            });
                            b.emit(iff(test, branch));
                        }
                        b.trap(2);
                    });
                    b.emit({ op: 'block', immediate: label, args: [], then: branches });
                    ctx.places = before.places;
                    ctx.loans = before.loans;
                    ctx.placeTypes = before.placeTypes;
                    result = get(joined);
                    break;
                }
                case 'try': {
                    const resultLocal = b.local(),
                        label = `catch${b.fn.locals.length}`,
                        oldHandler = ctx.handler;
                    ctx.handler = label;
                    const attempt = b.into(() => b.emit(set(resultLocal, blockLower(ctx, i.body))));
                    ctx.handler = oldHandler;
                    b.emit({ op: 'block', immediate: label, args: [], then: attempt });
                    const handled = b.into(() => {
                        ctx.values.set(i.caught.id, b.save(global('error')));
                        ctx.types.set(i.caught.id, i.caught.layout);
                        // Clear the error before the handler's own code, which checks the same flag after
                        // each call and would take this error for one of its own. Two statements, since
                        // lowering the handler appends to `handled`.
                        b.emit(globalSet('error', i32(0)));
                        b.emit(set(resultLocal, blockLower(ctx, i.handler)));
                    });
                    b.emit(iff(global('error'), handled));
                    result = get(resultLocal);
                    break;
                }
                case 'throw': {
                    // Cleanups are user code, so the error becomes pending only after them.
                    const thrown = b.save(value(ctx, i.value));
                    clean(ctx, i.unwind);
                    b.emit(globalSet('error', thrown));
                    // Nothing can catch an uncaught throw: after the unwind it traps. The
                    // payload stays in the `error` global, undecoded (Phase 7).
                    if (i.uncaught) b.trap(4);
                    else b.emit(ins('br', [], ctx.handler));
                    result = unit;
                    break;
                }
                default:
                    return unsupported(`Concrete operation ${i.op}`);
            }
            const saved = b.save(result);
            if (!ctx.lensValues.has(out) && layout(low, id).kind !== 'unit')
                b.emit(store(op('i32.sub', saved, i32(4)), i32(table(low, disposer(low, id)))));
            ctx.values.set(out, saved);
        }
        let result = block.diverges ? unit : value(ctx, block.result);
        if (!block.diverges && ctx.lensValues.has(block.result) && block.cleanup.length)
            result = defer(ctx, result, (c) => clean(c, block.cleanup));
        else if (!block.diverges) clean(ctx, block.cleanup);
        return result;
    }
    const blockLower = block;
    /**
     * The output id of the self call this function makes in tail position, if any, or undefined
     * when it makes no loopable one. The call must be the last thing the body does, judged on
     * the lowered block tree with all of its cleanup in place, so a call whose result is used or
     * followed by a drop stays a call. The body is searched through the blocks a `case`,
     * `scope`, or `try` holds, since a recursive call sits in an arm.
     */
    function tailSelfCall(c: ConcreteCode): string | undefined {
        if (c.captures.length) return undefined;
        const selfInvoke = (i: ConcreteInstruction): string | undefined => {
            if (i.op !== 'invoke' || i.field || i.detached) return undefined;
            const w = program.wrappers.find((w) => w.id === i.wrapper);
            return w && w.kind === 'invoke' && w.code === c.id ? i.out.id : undefined;
        };
        // A pass of the loop reuses the frame, so nothing may be dropped or ended after the
        // call: such a call stays a call, using stack on each step. The check is on the block
        // that ends in the call, not the function body, whose own cleanup runs only when the
        // base case returns and drops parameters the loop reassigns anyway.
        const walk = (block: ConcreteBlock): string | undefined => {
            const instructions = block.instructions;
            const last = instructions[instructions.length - 1];
            if (last === undefined) return undefined;
            const self = selfInvoke(last);
            if (self !== undefined) return block.cleanup.length ? undefined : self;
            // The call may sit in an arm of a final `case`, `scope`, or `try`.
            for (const child of concreteBlocks(last)) {
                const found = walk(child);
                if (found !== undefined) return found;
            }
            return undefined;
        };
        return walk(c.body);
    }
    /**
     * The functions of constants. Each runs once, when the module is instantiated, and its
     * value lives in a global from then on: the arena is rewound to just past these values, so
     * nothing a run does reaches them, and a read is that same pointer.
     */
    const constantUnits = new Set(
        program.semantic.program.units.filter((u) => u.constant).map((u) => u.id),
    );
    const kept: { reader: string; build: string; pool: string }[] = [];
    for (const c of program.code) {
        const reader = low.codes.get(c.id)!;
        const permanent = c.function !== undefined && constantUnits.has(c.unit);
        if (permanent && c.parameters.length === 0)
            kept.push({ reader, build: `${reader}_build`, pool: `${reader}_pool` });
        const fn = func(
                permanent && c.parameters.length === 0 ? `${reader}_build` : reader,
                c.parameters.length + 1,
            ),
            ctx = context(fn),
            b = ctx.b;
        low.module.functions.push(fn);
        const bindParameters = () =>
            c.parameters.forEach((p, n) => {
                if (p.lensPlace) {
                    ctx.places.set(p.lensPlace, get(`p${n + 1}`));
                    ctx.placeTypes.set(p.lensPlace, endpoint(p.layout));
                } else bind(ctx, p.pattern, get(`p${n + 1}`), p.layout);
            });
        const selfCall = tailSelfCall(c);
        if (!selfCall) bindParameters();
        c.captures.forEach((capture, n) => {
            const captured = b.save(load(get('p0'), n * 4));
            ctx.places.set(
                capture.place,
                lensLayout(low, capture.layout)
                    ? captured
                    : b.own(call(clone(low, capture.layout), captured)),
            );
            ctx.placeTypes.set(
                capture.place,
                lensLayout(low, capture.layout) ? endpoint(capture.layout) : capture.layout,
            );
        });
        const result = b.local();
        if (selfCall) {
            // The body runs inside a loop. A self tail call reassigns the parameter locals
            // and jumps back here; the parameters are bound again on every pass, since a
            // pass reuses the frame. Only `return` leaves the loop, by falling through.
            const label = `tail${b.fn.locals.length}`;
            ctx.tail = {
                label,
                parameters: c.parameters.map((_, n) => `p${n + 1}`),
                tail: selfCall,
            };
            const loopBody = b.into(() => {
                bindParameters();
                b.emit(set(result, blockLower(ctx, c.body)));
                b.emit(ins('br', [], 'exit'));
            });
            const inner = [{ op: 'loop', args: [], immediate: label, then: loopBody }];
            b.emit({ op: 'block', args: [], immediate: 'exit', then: inner });
            b.emit(get(result));
            continue;
        }
        const inner = b.into(() => b.emit(set(result, blockLower(ctx, c.body))));
        b.emit({ op: 'block', args: [], immediate: 'exit', then: inner });
        b.emit(get(result));
    }
    for (const w of program.wrappers) {
        const abi = low.abis.get(w.abi)!,
            fn = func(low.wrappers.get(w.id)!, abi.arguments.length + 1),
            b = new Builder(fn);
        low.module.functions.push(fn);
        const args = abi.arguments.map((_, n) => get(`p${n + 1}`));
        if (w.kind === 'invoke') b.emit(call(low.codes.get(w.code)!, get('p0'), ...args));
        else if (w.kind === 'native')
            b.emit(native(b, w.definition, args, abi.arguments, abi.result));
        else if (w.kind === 'dispose') {
            w.captures.forEach((id, n) =>
                b.emit(drop(call(disposer(low, id), load(get('p0'), n * 4)))),
            );
            b.emit(unit);
        } else if (w.kind === 'adapt-lens-result')
            b.emit(call(low.wrappers.get(w.source)!, get('p0'), ...args));
        else if (w.kind === 'host') {
            if (!boundary) unsupported('Hosted platform operations');
            b.emit(lowerHostWrapper(b, w, abi, args));
        } else unsupported('Hosted platform operations');
    }
    for (const { reader, pool } of kept) {
        const read = func(reader, 1);
        read.body = [global(pool)];
        low.module.functions.push(read);
        low.module.globals.push({ name: pool, value: 0, mutable: true });
    }
    const arenaStart = Math.ceil(low.dataEnd / 8) * 8;
    if (arenaStart >= max * 65536)
        throw new BackendDiagnostic(
            'wasm-static-data-too-large',
            'Static data exceeds the memory limit',
        );
    low.module.memory.min = Math.max(1, Math.ceil(arenaStart / 65536));
    low.module.globals.find((g) => g.name === 'heap')!.value = arenaStart;
    // Where a run starts allocating: past the constants, which are made before any run.
    let arenaBase: I = i32(arenaStart);
    if (kept.length) {
        low.module.globals.push({ name: 'base', value: arenaStart, mutable: true });
        arenaBase = global('base');
        const start = func('constants_start', 0, []);
        start.body = [
            ...kept.map(({ build, pool }) => globalSet(pool, call(build, i32(0)))),
            globalSet('base', global('heap')),
        ];
        low.module.functions.push(start);
        low.module.start = 'constants_start';
    }
    if (boundary) {
        for (const [n, entry] of boundary.entries.entries()) {
            const thunk = func(`entry_${n}`, 2, ['i32']),
                tb = new Builder(thunk);
            low.module.functions.push(thunk);
            low.module.exports.push({ name: thunk.name, kind: 'function', value: thunk.name });
            const code = low.codes.get(program.entries[entry.entry] ?? '');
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
            const values = entry.parameters.map((wire) => bridgeReadOf(tb, wire, i32(0)));
            requireBridgeConsumed(tb);
            const value = tb.save(call(code, i32(0), ...values));
            // Encode before disposing, and before the loader's reset: the outcome lives in the arena.
            const outcomeOf = (status: number, size: I, write: () => void): I => {
                const length = bridgeFrameSize(tb, [size]);
                const outcome = tb.save(call('allocate', add(i32(HEADER_BYTES), length)));
                tb.emit(store(outcome, length));
                tb.emit(store(outcome, i32(status), 4));
                tb.emit(globalSet('bridge_cursor', add(outcome, i32(HEADER_BYTES))));
                write();
                return outcome;
            };
            if (entry.errors) {
                const errors = entry.errors;
                if (!errors.layout)
                    return unsupported(`Entry ${entry.symbol} has no concrete error layout`);
                // The declared row's union: the helpers find the case by tag (trap 4 if the tag
                // is not in the row), write its discriminator and payloads, and the box is
                // disposed and `error` cleared once the outcome is complete. No user code can see
                // the pending error here: wire types are plain data, so neither encoding nor
                // disposing one reaches a closure or a lens cleanup.
                const failure = tb.into(() => {
                    const outcome = outcomeOf(
                        STATUS_DECLARED_ERROR,
                        bridgeSizeOf(errors, global('error'), i32(0)),
                        () => tb.emit(bridgeWriteOf(errors, global('error'), i32(0))),
                    );
                    tb.emit(drop(call(disposer(low, errors.layout), global('error'))));
                    tb.emit(globalSet('error', i32(0)));
                    tb.emit(ret(outcome));
                });
                tb.emit(iff(global('error'), failure));
            } else tb.emit(iff(global('error'), trap(4)));
            if (!entry.result.layout)
                return unsupported(`Entry ${entry.symbol} has no concrete result layout`);
            const outcome = outcomeOf(STATUS_OK, bridgeSizeOf(entry.result, value, i32(0)), () =>
                tb.emit(bridgeWriteOf(entry.result, value, i32(0))),
            );
            tb.emit(drop(call(disposer(low, entry.result.layout), value)));
            tb.emit(outcome);
        }
    } else {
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
        main.body.unshift(globalSet('heap', arenaBase), globalSet('error', i32(0)));
        main.body.push(globalSet('heap', arenaBase));
    }
    if (boundary) {
        // The loader calls reset before it allocates the argument frame, and again after copying
        // an outcome. It is the only place the arena is rewound in boundary mode.
        const reset = func('reset', 0, []);
        reset.body = [globalSet('heap', arenaBase), globalSet('error', i32(0))];
        low.module.functions.push(reset);
    }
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
    return module;
}
