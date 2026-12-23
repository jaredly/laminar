import {
    maxCollectionBytes,
    maxCollectionLength,
    arrayResourceMessage,
} from '@/src/resource-limits.ts';
import { reportingName } from '@/src/reporting.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { requireImport } from '@/src/runtime-imports.ts';
import {
    concreteBlocks,
    type ConcreteBlock,
    type ConcreteCode,
    type ConcreteInstruction,
    type ConcreteProgram,
} from '@/src/concrete-ir/concrete-ir.ts';
import {
    positions,
    type IRPattern,
    type SlotRef,
    type Cleanup,
    type UnwindStep,
} from '@/src/typed-ir/typed-ir.ts';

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
    type WasmFunction,
    type WasmModule,
} from './syntax.ts';
import { load, store, op, at, add, global, globalSet, drop, ret } from './runtime.ts';
import {
    checkOptions,
    finishModule,
    startModule,
    type WasmLowering,
    type WasmOptions,
    children,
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

/**
 * Direct concrete-IR lowering. Values use an execution-scoped, boxed wasm32 representation.
 * All computation and control flow execute in Wasm; the host only formats scalar output.
 */ import { Builder, blockLoop, each } from './lower/builder.ts';
import { clone, disposer, display, equality } from './lower/values.ts';
import { addEntries } from './lower/entries.ts';
import { lowerHostWrapper } from './lower/wire.ts';

/**
 * Direct concrete-IR lowering. Values use an execution-scoped, boxed wasm32 representation.
 * All computation and control flow execute in Wasm; the host only formats scalar output.
 */
export function lowerWasm(program: ConcreteProgram, options: WasmOptions = {}): WasmModule {
    const maxPages = checkOptions(program, options);
    const low = startModule(program, options, maxPages);
    lowerFunctions(low);
    addEntries(low);
    return finishModule(low);
}

/**
 * Lowers the concrete code and the wrappers into `low.module`. The closures here share one scope
 * (`native` and `block` take the function context), so they stay together until their phases move
 * them out.
 */
function lowerFunctions(low: WasmLowering): void {
    const program = low.program;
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
    for (const c of program.code) {
        const reader = low.codes.get(c.id)!;
        const permanent = c.function !== undefined && constantUnits.has(c.unit);
        if (permanent && c.parameters.length === 0)
            low.constants.push({ reader, build: `${reader}_build`, pool: `${reader}_pool` });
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
            if (!low.options.boundary) unsupported('Hosted platform operations');
            b.emit(lowerHostWrapper(low, b, w, abi, args));
        } else unsupported('Hosted platform operations');
    }
}
