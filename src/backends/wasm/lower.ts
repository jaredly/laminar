import { wasmRecordSize } from './layout.ts';
import { verifyIR } from '@/src/verification.ts';
import {
    maxCollectionBytes,
    maxCollectionLength,
    arrayResourceMessage,
} from '@/src/resource-limits.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { requireImport } from '@/src/runtime-imports.ts';
import { BackendDiagnostic, targetConfig, wasmEncoderVersion } from '@/src/backend/target.ts';
import { verifyConcreteProgram } from '@/src/concrete-ir/verify-concrete.ts';
import {
    type ConcreteABI,
    type ConcreteProgram,
    type ConcreteBlock,
    type ConcreteInstruction,
    type ConcreteLayout,
    type ConcreteWrapper,
} from '@/src/concrete-ir/concrete-ir.ts';
import { constructorArity } from '@/src/concrete-ir/layout-definitions.ts';
import {
    decodeLiteral,
    positions,
    type IRPattern,
    type SlotRef,
    type Cleanup,
    type UnwindStep,
} from '@/src/typed-ir/typed-ir.ts';
import { reportingName, reportingDescriptors, layoutReportingDescriptor } from '@/src/reporting.ts';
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
    type ValueType,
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
    type WasmBoundary,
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
    transparentLensKind,
} from './runtime.ts';

const unsupported = (message: string): never => {
    throw new BackendDiagnostic('unsupported-wasm', message);
};
class Builder {
    constructor(
        readonly fn: WasmFunction,
        public body = fn.body,
    ) {}
    local(type: ValueType = 'i32'): string {
        const name = `v${this.fn.locals.length}`;
        this.fn.locals.push({ name, type });
        return name;
    }
    save(value: I, type: ValueType = 'i32'): I {
        const name = this.local(type);
        this.body.push(set(name, value));
        return get(name);
    }
    alloc(size: number): I {
        return this.save(call('allocate', i32(Math.max(size, 8))));
    }
    words(values: I[]): I {
        const p = this.alloc(wasmRecordSize(values.length));
        values.forEach((v, n) => this.body.push(store(p, v, n * 4)));
        return p;
    }
    scalar(value: I, type: ValueType): I {
        const p = this.alloc(8);
        this.body.push(ins(`${type}.store`, [p, value]));
        return p;
    }
    /** Construct a descriptor other than a transparent borrow; use `reborrow` for kind 5. */
    lens(kind: 0 | 1 | 2 | 3 | 4 | 6, target: I, n = 0, callback = 0, env = i32(0)): I {
        return this.words([i32(kind), target, i32(n), i32(callback), env, i32(0)]);
    }
    /**
     * A fresh transparent borrow of `target` (kind 5, no callback, its own finished flag).
     *
     * Invariant: a transparent descriptor's target is never another transparent descriptor.
     * `reborrow_target` collapses one immediate kind-5 link, so `new -> borrowed -> destination`
     * is built as `new -> destination` while `borrowed` stays intact for its other users. Reads
     * and writes delegate to the target unchanged, so removing that hop preserves the location;
     * the stored target pointer keeps later replacements of the location visible.
     *
     * Returning the incoming handle itself instead of a fresh descriptor would be wrong: the
     * handle and its parent would share one finished flag, so finishing either would mark the
     * other finished, `lens_finish` on the child would release the parent's borrow before its
     * restoration ran, and a second finish would be silently skipped. Always allocate anew; the
     * arena keeps the target alive for the whole execution.
     */
    reborrow(target: I): I {
        return this.words([
            i32(transparentLensKind),
            call(reborrowTargetName, target),
            i32(0),
            i32(0),
            i32(0),
            i32(0),
        ]);
    }
    own(value: I): I {
        return this.lens(0, this.words([value]));
    }
    project(lens: I, n: number): I {
        return this.lens(2, lens, n);
    }
    finish(lens: I): void {
        this.body.push(drop(call('lens_finish', lens)));
    }
}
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
};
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
    const layouts = new Map(program.layouts.map((l) => [l.id, l]));
    const layout = (id: string): ConcreteLayout =>
        layouts.get(id) ?? unsupported(`Unknown layout ${id}`);
    const abis = new Map(program.abis.map((a) => [a.id, a]));
    const codes = new Map(program.code.map((c, n) => [c.id, `code${n}`]));
    const wrappers = new Map(program.wrappers.map((w, n) => [w.id, `wrapper${n}`]));
    const tagNames = [
        ...new Set(
            program.layouts
                .filter((l) => l.kind === 'union')
                .flatMap((l) => l.fields.map((f) => f.name)),
        ),
    ].sort();
    const tag = (name: string) => {
        const n = tagNames.indexOf(name);
        return n < 0 ? unsupported(`Unknown constructor ${name}`) : n + 1;
    };
    /**
     * The concrete tag for a checked-error case name. The canonical case name is the host-facing
     * identity; the concrete union's tag numbering is independent, so resolve it exactly as
     * `raise` does (through the reporting name).
     */
    const constructorTag = (name: string): number =>
        tag(tagNames.find((n) => reportingName(n) === name) ?? name);
    const table = (name: string) => {
        let n = module.table.indexOf(name);
        if (n < 0) {
            n = module.table.length;
            module.table.push(name);
        }
        return n + 1;
    };
    const unit = i32(8);
    const lensLayout = (id: string) => JSON.parse(layout(id).key)[2] === 'lens';
    const scalarType = (id: string): ValueType =>
        ['i64', 'u64'].includes(layout(id).kind)
            ? 'i64'
            : layout(id).kind === 'f64'
              ? 'f64'
              : 'i32';
    const scalarRead = (id: string, p: I): I => ins(`${scalarType(id)}.load`, [p]);
    const literal = (b: Builder, v: Parameters<typeof decodeLiteral>[0] | boolean | null): I => {
        if (v === null) return unit;
        if (typeof v === 'boolean') return b.scalar(i32(Number(v)), 'i32');
        const decoded = decodeLiteral(v);
        if (typeof decoded === 'number') return b.scalar(f64(decoded), 'f64');
        if (typeof decoded === 'bigint') return b.scalar(i64(decoded), 'i64');
        if (decoded.kind === 'char') return b.scalar(i32(decoded.code), 'i32');
        return b.scalar(
            decoded.type === 'U64'
                ? i64(BigInt.asIntN(64, decoded.value))
                : i32(Number(decoded.value)),
            decoded.type === 'U64' ? 'i64' : 'i32',
        );
    };
    let dataEnd = 16;
    const text = (b: Builder, value: string): I => {
        const bytes = new TextEncoder().encode(value),
            offset = dataEnd;
        module.data.push({ offset, bytes });
        dataEnd += bytes.length;
        return b.words([i32(offset), i32(bytes.length)]);
    };
    const emitText = (body: I[], text: string) => {
        for (const c of text) body.push(call('putchar', i32(c.codePointAt(0)!)));
    };
    const variant = (id: string, name: string) =>
        layout(id).fields.find((f) => f.name === name) ?? unsupported(`No variant ${name}`);
    const variantLayout = (id: string, name: string) => {
        const f = variant(id, name);
        return 'layout' in f && f.layout ? f.layout : unsupported('Missing payload');
    };
    const children = (id: string) =>
        layout(id).fields.map((f) =>
            'layout' in f && f.layout ? f.layout : unsupported('Not a data field'),
        );
    const printerNames = new Map<string, string>(),
        cloneNames = new Map<string, string>(),
        equalityNames = new Map<string, string>();
    const descriptors = reportingDescriptors(program.semantic.program.nominalTypes);
    function each(b: Builder, count: I, emit: (index: I) => void): void {
        const k = b.local(),
            saved = b.body,
            body: I[] = [],
            label = `loop${b.fn.locals.length}`;
        saved.push(set(k, i32(0)));
        b.body = body;
        body.push(ins('br_if', [op('i32.ge_u', get(k), count)], label + 'end'));
        emit(get(k));
        body.push(set(k, add(get(k), i32(1))), ins('br', [], label));
        b.body = saved;
        saved.push({
            op: 'block',
            args: [],
            immediate: label + 'end',
            then: [{ op: 'loop', args: [], immediate: label, then: body }],
        });
    }
    /**
     * Loop over the `cons` cells of a guest `List` (the prelude `nil | cons(head, tail)` union:
     * a union box `[tag, pair]` whose pair is `[head, tail]`), calling `emit` with the pair's
     * reference. It is a plain loop, never a recursive call, so stack use is independent of the
     * list's length.
     */
    function eachCons(b: Builder, head: I, emit: (pair: I) => void): void {
        const node = b.local(),
            pair = b.local(),
            saved = b.body,
            body: I[] = [],
            label = `chain${b.fn.locals.length}`;
        saved.push(set(node, head));
        b.body = body;
        body.push(
            ins('br_if', [op('i32.ne', load(get(node)), i32(tag('cons')))], label + 'end'),
            set(pair, load(get(node), 4)),
        );
        emit(get(pair));
        body.push(set(node, load(get(pair), 4)), ins('br', [], label));
        b.body = saved;
        saved.push({
            op: 'block',
            args: [],
            immediate: label + 'end',
            then: [{ op: 'loop', args: [], immediate: label, then: body }],
        });
    }
    const element = (id: string) => (layout(id).fields[0] as { layout: string }).layout;
    function printer(id: string): string {
        const existing = printerNames.get(id);
        if (existing) return existing;
        const name = `print${printerNames.size}`;
        printerNames.set(id, name);
        const fn = func(name, 1, []),
            b = new Builder(fn),
            l = layout(id),
            p = get('p0');
        module.functions.push(fn);
        const opaque = layoutReportingDescriptor(l.key, descriptors);
        if (opaque) {
            emitText(b.body, JSON.stringify(opaque.opaque));
            return name;
        }
        if (l.kind === 'unit') emitText(b.body, 'null');
        else if (l.kind === 'bool')
            b.body.push(
                iff(
                    load(p),
                    (() => {
                        const out: I[] = [];
                        emitText(out, 'true');
                        return out;
                    })(),
                    (() => {
                        const out: I[] = [];
                        emitText(out, 'false');
                        return out;
                    })(),
                ),
            );
        else if (l.kind === 'i64' || l.kind === 'f64')
            b.body.push(call(l.kind === 'i64' ? 'print_int' : 'print_number', scalarRead(id, p)));
        else if (['u8', 'u32', 'u64'].includes(l.kind))
            b.body.push(
                call(
                    'print_word',
                    l.kind === 'u64' ? scalarRead(id, p) : op('i64.extend_i32_u', load(p)),
                    i32(l.kind === 'u8' ? 8 : l.kind === 'u32' ? 32 : 64),
                ),
            );
        else if (l.kind === 'char') b.body.push(call('print_char', load(p)));
        else if (l.kind === 'string') b.body.push(call('print_string', load(p), load(p, 4)));
        else if (l.kind === 'record') {
            if (program.callables.some((c) => c.layout === id)) {
                emitText(b.body, options.singleValue ? '{"$":"function"}' : '"<function>"');
                return name;
            }
            emitText(b.body, '[');
            children(id).forEach((child, n) => {
                if (n) emitText(b.body, ',');
                b.body.push(call(printer(child), load(p, n * 4)));
            });
            emitText(b.body, ']');
        } else if (l.kind === 'union') {
            const isList =
                l.fields
                    .map((f) => f.name)
                    .sort()
                    .join(',') === 'cons,nil';
            if (isList) {
                const node = b.local(),
                    first = b.local();
                b.body.push(set(node, p), set(first, i32(1)));
                emitText(b.body, '[');
                const v = variantLayout(id, 'cons'),
                    c = children(v),
                    loopBody: I[] = [];
                loopBody.push(
                    ins('br_if', [op('i32.eq', load(get(node)), i32(tag('nil')))], 'end'),
                );
                loopBody.push(
                    iff(op('i32.eqz', get(first)), [call('putchar', i32(44))]),
                    set(first, i32(0)),
                    call(printer(c[0]), load(load(get(node), 4))),
                    set(node, load(load(get(node), 4), 4)),
                    ins('br', [], 'again'),
                );
                b.body.push({
                    op: 'block',
                    args: [],
                    immediate: 'end',
                    then: [{ op: 'loop', args: [], immediate: 'again', then: loopBody }],
                });
                emitText(b.body, ']');
            } else {
                for (const f of l.fields) {
                    const side: I[] = [],
                        v = variantLayout(id, f.name);
                    emitText(
                        side,
                        `{"kind":"variant","name":${JSON.stringify(reportingName(f.name))},"items":[`,
                    );
                    const arity =
                        constructorArity(program.semantic.program.imports, l.key, f.name) ??
                        (layout(v).kind === 'unit' ? 0 : 1);
                    if (arity === 1) side.push(call(printer(v), load(p, 4)));
                    else if (arity > 1)
                        children(v).forEach((c, n) => {
                            if (n) emitText(side, ',');
                            side.push(call(printer(c), load(load(p, 4), n * 4)));
                        });
                    emitText(side, ']}');
                    b.body.push(
                        iff(op('i32.eq', load(p), i32(tag(f.name))), [...side, ins('return')]),
                    );
                }
                b.body.push(...trap(5));
            }
        } else if (l.kind === 'vector') {
            emitText(b.body, '[');
            each(b, load(p, 4), (k) => {
                b.body.push(
                    iff(k, [call('putchar', i32(44))]),
                    call(printer(element(id)), load(add(load(p), op('i32.mul', k, i32(4))))),
                );
            });
            emitText(b.body, ']');
        } else unsupported(`Printing ${l.kind}`);
        return name;
    }
    function clone(id: string): string {
        const old = cloneNames.get(id);
        if (old) return old;
        const name = `copy${cloneNames.size}`;
        cloneNames.set(id, name);
        const fn = func(name, 1),
            b = new Builder(fn),
            p = get('p0'),
            l = layout(id);
        module.functions.push(fn);
        if (l.kind === 'record' && !program.callables.some((c) => c.layout === id))
            b.body.push(b.words(children(id).map((c, n) => call(clone(c), load(p, n * 4)))));
        else if (l.kind === 'union') {
            for (const f of l.fields) {
                const side = new Builder(fn, []);
                const v = side.save(
                    call('make_union', load(p), call(clone(variantLayout(id, f.name)), load(p, 4))),
                );
                side.body.push(ret(v));
                b.body.push(iff(op('i32.eq', load(p), i32(tag(f.name))), side.body));
            }
            b.body.push(...trap(5));
        } else if (l.kind === 'vector') {
            const length = b.save(load(p, 4)),
                data = b.save(call('allocate', op('i32.mul', length, i32(4))));
            each(b, length, (k) =>
                b.body.push(
                    store(
                        add(data, op('i32.mul', k, i32(4))),
                        call(clone(element(id)), load(add(load(p), op('i32.mul', k, i32(4))))),
                    ),
                ),
            );
            b.body.push(b.words([data, length]));
        } else b.body.push(p); // Scalars and immutable strings are shared; environments are immutable capture snapshots.
        return name;
    }
    function equality(id: string): string {
        const old = equalityNames.get(id);
        if (old) return old;
        const name = `equal${equalityNames.size}`;
        equalityNames.set(id, name);
        const fn = func(name, 2),
            b = new Builder(fn),
            p = get('p0'),
            q = get('p1'),
            l = layout(id);
        module.functions.push(fn);
        let result: I = i32(1);
        if (l.kind === 'record')
            result = children(id).reduce(
                (a, c, n) => op('i32.and', a, call(equality(c), load(p, n * 4), load(q, n * 4))),
                result,
            );
        else if (l.kind === 'union') {
            b.body.push(iff(op('i32.ne', load(p), load(q)), [ret(i32(0))]));
            for (const f of l.fields)
                b.body.push(
                    iff(op('i32.eq', load(p), i32(tag(f.name))), [
                        ret(call(equality(variantLayout(id, f.name)), load(p, 4), load(q, 4))),
                    ]),
                );
            b.body.push(...trap(5));
            return name;
        } else if (l.kind === 'vector') {
            b.body.push(iff(op('i32.ne', load(p, 4), load(q, 4)), [ret(i32(0))]));
            each(b, load(p, 4), (k) =>
                b.body.push(
                    iff(
                        op(
                            'i32.eqz',
                            call(
                                equality(element(id)),
                                load(add(load(p), op('i32.mul', k, i32(4)))),
                                load(add(load(q), op('i32.mul', k, i32(4)))),
                            ),
                        ),
                        [ret(i32(0))],
                    ),
                ),
            );
        } else if (l.kind === 'string')
            result = call('string_equal', load(p), load(p, 4), load(q), load(q, 4));
        else if (l.kind !== 'unit')
            result = op(`${scalarType(id)}.eq`, scalarRead(id, p), scalarRead(id, q));
        b.body.push(result);
        return name;
    }
    const displays = new Map<string, string>();
    function display(id: string, nested = false): string {
        const key = `${id}:${nested}`,
            old = displays.get(key);
        if (old) return old;
        const fn = func(`display${displays.size}`, 1),
            b = new Builder(fn),
            l = layout(id),
            p = get('p0');
        displays.set(key, fn.name);
        module.functions.push(fn);
        let result: I;
        if (l.kind === 'unit') result = text(b, '()');
        else if (l.kind === 'string')
            result = nested ? call('quote_string', load(p), load(p, 4)) : p;
        else if (l.kind === 'record') {
            result = text(b, '(');
            children(id).forEach((child, n) => {
                if (n) result = b.save(call('string_concat', result, text(b, ', ')));
                result = b.save(
                    call('string_concat', result, call(display(child, true), load(p, n * 4))),
                );
            });
            result = call('string_concat', result, text(b, ')'));
        } else if (l.kind === 'bool') {
            const out = b.local();
            const yes = new Builder(fn, []),
                no = new Builder(fn, []);
            yes.body.push(set(out, text(yes, 'true')));
            no.body.push(set(out, text(no, 'false')));
            b.body.push(iff(load(p), yes.body, no.body));
            result = get(out);
        } else if (l.kind === 'f64') result = call('format_number', scalarRead(id, p));
        else if (l.kind === 'i64') result = call('format_int', scalarRead(id, p));
        else if (l.kind === 'char') result = call('format_char', load(p));
        else if (['u8', 'u32', 'u64'].includes(l.kind))
            result = call(
                'format_word',
                l.kind === 'u64' ? scalarRead(id, p) : op('i64.extend_i32_u', load(p)),
            );
        else return unsupported(`String interpolation of ${l.kind}`);
        b.body.push(result);
        return fn.name;
    }
    function raise(b: Builder, name: string, payload = unit): void {
        const spelling = tagNames.find((n) => reportingName(n) === name) ?? name;
        b.body.push(globalSet('error', call('make_union', i32(tag(spelling)), payload)));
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
        const kind = argLayouts.length ? layout(argLayouts[0]).kind : 'unit';
        const t = argLayouts.length ? scalarType(argLayouts[0]) : 'i32';
        const a = args[0],
            c = args[1];
        const x = a && scalarRead(argLayouts[0], a),
            y = c && scalarRead(argLayouts[1], c);
        const box = (value: I, type = scalarType(result)) => b.scalar(value, type);
        const checked = (condition: I, error: string, payload?: (side: Builder) => I) => {
            const side = new Builder(b.fn, []);
            const data = payload
                ? payload(side)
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
                            side,
                            name === 'assert' ? 'The condition is false' : 'assertEqual failed',
                        )
                      : error === 'ResourceLimit'
                        ? text(side, arrayResourceMessage)
                        : unit;
            raise(side, error, data);
            side.body.push(ret(unit));
            b.body.push(iff(condition, side.body));
        };
        if (name === 'charList') {
            const cursor = b.local(),
                end = b.save(add(load(a), load(a, 4))),
                code = b.local(),
                byte = b.local();
            const nil = b.save(call('make_union', i32(tag('nil')), unit)),
                root = b.words([nil]),
                tail = b.local();
            b.body.push(set(cursor, load(a)), set(tail, root));
            const saved = b.body,
                body: I[] = [];
            b.body = body;
            body.push(
                ins('br_if', [op('i32.ge_u', get(cursor), end)], 'charsEnd'),
                set(byte, ins('i32.load8_u', [get(cursor)])),
                set(cursor, add(get(cursor), i32(1))),
            );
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
            body.push(
                iff(
                    op('i32.lt_u', get(byte), i32(128)),
                    [set(code, get(byte))],
                    [
                        iff(op('i32.lt_u', get(byte), i32(224)), decode(2, 31), [
                            iff(op('i32.lt_u', get(byte), i32(240)), decode(3, 15), decode(4, 7)),
                        ]),
                    ],
                ),
            );
            const character = b.scalar(get(code), 'i32'),
                pair = b.words([character, nil]),
                node = b.save(call('make_union', i32(tag('cons')), pair));
            body.push(store(get(tail), node), set(tail, at(pair, 1)), ins('br', [], 'chars'));
            b.body = saved;
            saved.push({
                op: 'block',
                immediate: 'charsEnd',
                args: [],
                then: [{ op: 'loop', immediate: 'chars', args: [], then: body }],
            });
            return load(root);
        }
        if (name === '[::]') return b.words([i32(0), i32(0)]);
        if (name === '[:push:]') {
            const old = b.save(load(a, 4)),
                n = b.save(add(old, i32(1)));
            const data = b.save(call('allocate', op('i32.mul', n, i32(4))));
            b.body.push(
                ins('memory.copy', [data, load(a), op('i32.mul', old, i32(4))]),
                store(add(data, op('i32.mul', old, i32(4))), c),
            );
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
                b.body.push(
                    store(add(data, op('i32.mul', k, i32(4))), call(clone(argLayouts[1]), c)),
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
                    (side) => side.words([c, side.scalar(length, 'i64'), a]),
                );
                return b.own(
                    b.words([
                        add(load(vector), op('i32.mul', op('i32.wrap_i64', x), i32(4))),
                        op('i32.wrap_i64', op('i64.sub', y, x)),
                    ]),
                );
            }
            checked(op('i64.ge_u', x, length), 'IndexOutOfBounds', (side) =>
                side.words([a, side.scalar(length, 'i64')]),
            );
            const address = add(load(vector), op('i32.mul', op('i32.wrap_i64', x), i32(4)));
            if (name === '[]') return b.lens(0, address);
            checked(op('i64.ge_u', y, length), 'IndexOutOfBounds', (side) =>
                side.words([c, side.scalar(length, 'i64')]),
            );
            const other = add(load(vector), op('i32.mul', op('i32.wrap_i64', y), i32(4))),
                old = b.save(load(address));
            b.body.push(store(address, load(other)), store(other, old));
            return unit;
        }
        if (name === 'dup') return call(clone(result), call('lens_get', a));
        if (name === 'fst') return b.project(a, 0);
        if (name === 'random') {
            checked(
                op('i32.or', op('i64.eqz', x), op('i64.ge_u', x, i64(4294967296n))),
                'InvalidRandomBound',
            );
            b.body.push(
                globalSet(
                    'rng',
                    op('i32.xor', global('rng'), op('i32.shl', global('rng'), i32(13))),
                ),
                globalSet(
                    'rng',
                    op('i32.xor', global('rng'), op('i32.shr_u', global('rng'), i32(17))),
                ),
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
            const eq = call(equality(argLayouts[0]), a, c);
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
            b.body.push(ret(unit));
            return unit;
        }
        if (name === 'getInput') {
            if (!module.imports.some((i) => i.name === 'read_line'))
                module.imports.push({
                    module: 'laminar',
                    name: 'read_line',
                    params: [],
                    results: ['i32'],
                });
            b.body.push(call('write_string', load(a), load(a, 4)));
            return call('read_line');
        }
        if (name === 'print' || name === 'write') {
            if (kind !== 'string') unsupported(`${name} requires String`);
            b.body.push(call('write_string', load(a), load(a, 4)));
            if (name === 'print') b.body.push(call('putchar', i32(10)));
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
                    b.body.push(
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
            const to = scalarType(result);
            let value =
                t === to ? x : to === 'i64' ? op('i64.extend_i32_u', x) : op('i32.wrap_i64', x);
            if (layout(result).kind === 'u8') value = op('i32.and', value, i32(255));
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
    /**
     * The head layout when `id` is the prelude `nil | cons(head, tail)` list union (a `cons`
     * pair `[head, tail]` whose tail is the same layout), otherwise undefined.
     */
    function consList(id: string): string | undefined {
        const l = layout(id);
        if (l.kind !== 'union' || l.fields.length !== 2) return undefined;
        const cons = l.fields.find((f) => f.name === 'cons');
        if (!cons || !l.fields.some((f) => f.name === 'nil')) return undefined;
        const pairId = 'layout' in cons ? cons.layout : undefined;
        const pair = pairId ? layout(pairId) : undefined;
        if (!pairId || !pair || pair.kind !== 'record' || pair.fields.length !== 2)
            return undefined;
        const [head, tail] = children(pairId);
        return tail === id ? head : undefined;
    }
    const disposeNames = new Map<string, string>();
    function disposer(id: string): string {
        const old = disposeNames.get(id);
        if (old) return old;
        const name = `dispose${disposeNames.size}`;
        disposeNames.set(id, name);
        const fn = func(name, 1),
            b = new Builder(fn),
            l = layout(id),
            p = get('p0');
        module.functions.push(fn);
        if (lensLayout(id)) b.finish(p);
        else if (l.kind === 'record') {
            const callable = program.callables.find((c) => c.layout === id);
            if (callable) {
                const env = l.fields.findIndex((f) => f.name === 'environment'),
                    dispose = l.fields.findIndex((f) => f.name === 'dispose');
                b.body.push(
                    iff(load(p, dispose * 4), [
                        drop(ins('call_indirect', [load(p, env * 4), load(p, dispose * 4)], 1)),
                    ]),
                );
            } else
                children(id).forEach((c, n) =>
                    b.body.push(drop(call('drop_value', load(p, n * 4), i32(table(disposer(c)))))),
                );
        } else if (consList(id)) {
            // A `nil | cons(head, List)` chain is disposed by a loop: recursing through the tail
            // would bound a list's length by the Wasm call stack.
            const head = consList(id)!;
            const node = b.local();
            b.body.push(set(node, p));
            const saved = b.body,
                body: I[] = [];
            b.body = body;
            body.push(
                ins('br_if', [op('i32.ne', load(get(node)), i32(tag('cons')))], 'disposeEnd'),
                drop(call('drop_value', load(load(get(node), 4)), i32(table(disposer(head))))),
                set(node, load(load(get(node), 4), 4)),
                ins('br', [], 'disposeLoop'),
            );
            b.body = saved;
            saved.push({
                op: 'block',
                args: [],
                immediate: 'disposeEnd',
                then: [{ op: 'loop', args: [], immediate: 'disposeLoop', then: body }],
            });
        } else if (l.kind === 'union')
            for (const f of l.fields)
                b.body.push(
                    iff(op('i32.eq', load(p), i32(tag(f.name))), [
                        drop(
                            call(
                                'drop_value',
                                load(p, 4),
                                i32(table(disposer(variantLayout(id, f.name)))),
                            ),
                        ),
                    ]),
                );
        else if (l.kind === 'vector')
            each(b, load(p, 4), (k) =>
                b.body.push(
                    drop(
                        call(
                            'drop_value',
                            load(add(load(p), op('i32.mul', k, i32(4)))),
                            i32(table(disposer(element(id)))),
                        ),
                    ),
                ),
            );
        b.body.push(i32(0));
        return name;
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
            b.body.push(iff(op('i32.gt_u', depth, i32(wireMaxDepth)), trap(TRAP_WIRE_DEPTH)));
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
        b.body.push(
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
        module.functions.push(fn);
        requireWireDepth(b, reference, d);
        const total = b.local('i64');
        const grow = (to: Builder, amount: I) =>
            to.body.push(
                set(total, op('i64.add', get(total), amount)),
                iff(op('i64.gt_u', get(total), frameCap), trap(8)),
            );
        switch (wire.tag) {
            case 'scalar':
                b.body.push(i64(BigInt(fixedWidth(wire)!)));
                return name;
            case 'string':
            case 'bytes':
                b.body.push(op('i64.add', u32Wide(load(p, 4)), i64(4n)));
                return name;
            case 'vector':
                b.body.push(set(total, i64(4n)));
                if (wire.container === 'list')
                    eachCons(b, p, (pair) => grow(b, bridgeSizeOf(wire.element, load(pair), d)));
                else
                    each(b, load(p, 4), (k) =>
                        grow(
                            b,
                            bridgeSizeOf(
                                wire.element,
                                load(add(load(p), op('i32.mul', k, i32(4)))),
                                d,
                            ),
                        ),
                    );
                break;
            case 'record':
                b.body.push(set(total, i64(0n)));
                wire.fields.forEach((field, n) =>
                    grow(b, bridgeSizeOf(field.type, load(recordFields(wire, p), n * 4), d)),
                );
                break;
            case 'union':
                for (const entry of wire.cases) {
                    const side = new Builder(fn, []);
                    side.body.push(set(total, i64(4n)));
                    unionItems(p, entry.payload.length).forEach((item, n) =>
                        grow(side, bridgeSizeOf(entry.payload[n]!, item, d)),
                    );
                    side.body.push(ret(get(total)));
                    b.body.push(
                        iff(op('i32.eq', load(p), i32(constructorTag(entry.name))), side.body),
                    );
                }
                // A tag outside the declared cases is unreachable after type checking.
                b.body.push(...trap(4));
                return name;
        }
        b.body.push(get(total));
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
        module.functions.push(fn);
        requireWireDepth(b, reference, d);
        const put = (store: string, value: I, width: number) =>
            b.body.push(ins(store, [bridgeCursor(), value]), bridgeAdvance(i32(width)));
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
                b.body.push(
                    store(bridgeCursor(), length),
                    ins('memory.copy', [add(bridgeCursor(), i32(4)), load(p), length]),
                    bridgeAdvance(add(i32(4), length)),
                );
                break;
            }
            case 'bytes': {
                const count = b.save(load(p, 4));
                b.body.push(store(bridgeCursor(), count), bridgeAdvance(i32(4)));
                each(b, count, (k) =>
                    b.body.push(
                        ins('i32.store8', [
                            add(bridgeCursor(), k),
                            load(load(add(load(p), op('i32.mul', k, i32(4))))),
                        ]),
                    ),
                );
                b.body.push(bridgeAdvance(count));
                break;
            }
            case 'vector': {
                if (wire.container === 'list') {
                    // The count prefix comes first on the wire, so count the chain, then write it.
                    const count = b.local();
                    b.body.push(set(count, i32(0)));
                    eachCons(b, p, () => b.body.push(set(count, add(get(count), i32(1)))));
                    b.body.push(store(bridgeCursor(), get(count)), bridgeAdvance(i32(4)));
                    eachCons(b, p, (pair) =>
                        b.body.push(bridgeWriteOf(wire.element, load(pair), d)),
                    );
                    break;
                }
                const count = b.save(load(p, 4));
                b.body.push(store(bridgeCursor(), count), bridgeAdvance(i32(4)));
                each(b, count, (k) =>
                    b.body.push(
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
                    b.body.push(bridgeWriteOf(field.type, load(recordFields(wire, p), n * 4), d)),
                );
                break;
            case 'union':
                for (const entry of wire.cases) {
                    const side = new Builder(fn, []);
                    side.body.push(
                        store(bridgeCursor(), i32(entry.discriminator)),
                        bridgeAdvance(i32(4)),
                    );
                    unionItems(p, entry.payload.length).forEach((item, n) =>
                        side.body.push(bridgeWriteOf(entry.payload[n]!, item, d)),
                    );
                    side.body.push(ins('return'));
                    b.body.push(
                        iff(op('i32.eq', load(p), i32(constructorTag(entry.name))), side.body),
                    );
                }
                b.body.push(...trap(4));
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
        module.functions.push(fn);
        requireWireDepth(b, reference, d);
        const fixed = (type: ValueType, loadOp: string, width: number) => {
            requireBridgeBytes(b, i32(width));
            const value = b.scalar(ins(loadOp, [bridgeCursor()]), type);
            b.body.push(bridgeAdvance(i32(width)), value);
        };
        switch (wire.tag) {
            case 'scalar':
                switch (wire.scalar) {
                    case 'unit':
                        b.body.push(unit);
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
                b.body.push(bridgeAdvance(i32(4)));
                requireBridgeBytes(b, length);
                const bytes = b.save(call('allocate', length));
                b.body.push(
                    ins('memory.copy', [bytes, bridgeCursor(), length]),
                    bridgeAdvance(length),
                    b.words([bytes, length]),
                );
                break;
            }
            case 'bytes': {
                requireBridgeBytes(b, i32(4));
                const count = b.save(load(bridgeCursor()));
                b.body.push(bridgeAdvance(i32(4)));
                requireBridgeBytes(b, count);
                // Guest Vector(U8) is unpacked: one boxed slot per byte.
                const data = b.save(call('allocate', op('i32.mul', count, i32(4))));
                each(b, count, (k) => {
                    const box = b.scalar(ins('i32.load8_u', [add(bridgeCursor(), k)]), 'i32');
                    b.body.push(store(add(data, op('i32.mul', k, i32(4))), box));
                });
                b.body.push(bridgeAdvance(count), b.words([data, count]));
                break;
            }
            case 'vector': {
                requireBridgeBytes(b, i32(4));
                const count = b.save(load(bridgeCursor()));
                b.body.push(bridgeAdvance(i32(4)));
                const minimum = bridgeMinWidth(wire.element);
                // A claimed count must fit the remaining bytes; zero-width elements get a cap.
                b.body.push(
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
                    b.body.push(set(tail, root));
                    each(b, count, () => {
                        const head = bridgeReadOf(b, wire.element, d);
                        const pair = b.words([head, i32(0)]);
                        const cell = b.save(call('make_union', i32(tag('cons')), pair));
                        b.body.push(store(get(tail), cell), set(tail, add(pair, i32(4))));
                    });
                    b.body.push(
                        store(get(tail), call('make_union', i32(tag('nil')), unit)),
                        load(root),
                    );
                    break;
                }
                const data = b.save(call('allocate', op('i32.mul', count, i32(4))));
                each(b, count, (k) =>
                    b.body.push(
                        store(
                            add(data, op('i32.mul', k, i32(4))),
                            bridgeReadOf(b, wire.element, d),
                        ),
                    ),
                );
                b.body.push(b.words([data, count]));
                break;
            }
            case 'record': {
                const fields = wire.fields.map((field) => bridgeReadOf(b, field.type, d));
                const tuple = fields.length ? b.words(fields) : unit;
                // A nominal record wraps its tuple in the one-case union box.
                b.body.push(
                    wire.nominal !== undefined
                        ? call('make_union', i32(tag(wire.nominal)), tuple)
                        : tuple,
                );
                break;
            }
            case 'union': {
                requireBridgeBytes(b, i32(4));
                const discriminator = b.save(load(bridgeCursor()));
                b.body.push(bridgeAdvance(i32(4)));
                for (const entry of wire.cases) {
                    const side = new Builder(fn, []);
                    const items = entry.payload.map((payload) => bridgeReadOf(side, payload, d));
                    const reference =
                        items.length === 0
                            ? unit
                            : items.length === 1
                              ? items[0]!
                              : side.words(items);
                    const made = side.save(
                        call('make_union', i32(constructorTag(entry.name)), reference),
                    );
                    side.body.push(ret(made));
                    b.body.push(
                        iff(op('i32.eq', discriminator, i32(entry.discriminator)), side.body),
                    );
                }
                // An unknown discriminator is a malformed frame.
                b.body.push(...trap(7));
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
        b.body.push(iff(op('i64.gt_u', total, frameCap), trap(8)));
        return b.save(op('i32.wrap_i64', total));
    }

    /** Trap 7 unless `[start, start + length)` lies inside linear memory and starts past zero. */
    function guardBridgeFrame(b: Builder, start: I, length: I): void {
        const memoryBytes = () => op('i32.shl', ins('memory.size'), i32(16));
        b.body.push(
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
    const bridgeFrame = (start: I, length: I): I[] => [
        globalSet('bridge_cursor', start),
        globalSet('bridge_end', add(start, length)),
    ];
    /** Trap 7 unless the decoder consumed its frame exactly. */
    const requireBridgeConsumed = (b: Builder): void => {
        b.body.push(iff(op('i32.ne', bridgeCursor(), bridgeEnd()), trap(7)));
    };
    /** Trap 8 when a frame length exceeds the cap (the loader enforces the same limit). */
    const requireBridgeCap = (b: Builder, length: I): void => {
        b.body.push(iff(op('i32.gt_u', length, i32(MAX_BRIDGE_FRAME_BYTES)), trap(8)));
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
        b.body.push(globalSet('bridge_cursor', frame));
        host.parameters.forEach((wire, index) =>
            b.body.push(bridgeWriteOf(wire, args[index]!, i32(0))),
        );

        const response = b.save(call(HOST_IMPORT_NAME, i32(host.operationId), frame, frameLength));
        guardBridgeFrame(b, response, i32(HEADER_BYTES));
        const payloadLength = b.save(load(response));
        const status = b.save(load(response, 4));
        const payload = add(response, i32(HEADER_BYTES));
        requireBridgeCap(b, payloadLength);
        guardBridgeFrame(b, payload, payloadLength);

        const ok = new Builder(b.fn, []);
        ok.body.push(...bridgeFrame(payload, payloadLength));
        const result = ok.save(bridgeReadOf(ok, host.result, i32(0)));
        requireBridgeConsumed(ok);
        ok.body.push(ret(result));
        b.body.push(iff(op('i32.eq', status, i32(STATUS_OK)), ok.body));

        // A declared error's payload is a union value over the operation's error row; decoding
        // it builds the same union box a program's own `raise` would, so unwinding is unchanged.
        const declared = new Builder(b.fn, []);
        if (host.errors) {
            declared.body.push(...bridgeFrame(payload, payloadLength));
            const error = declared.save(bridgeReadOf(declared, host.errors, i32(0)));
            requireBridgeConsumed(declared);
            declared.body.push(globalSet('error', error), ret(unit));
        } else declared.body.push(...trap(7));
        b.body.push(iff(op('i32.eq', status, i32(STATUS_DECLARED_ERROR)), declared.body));

        // Any other status is malformed.
        b.body.push(...trap(7));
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
         * Lenses that do nothing when they end, so skipping the end cannot be observed: borrows
         * and owned slots, and lenses built only from those. A parameter counts too, since the
         * caller ends every lens it passed.
         */
        quiet: WeakSet<I>;
        /**
         * How a self tail call becomes a jump: `label` is the loop's branch label, `parameters`
         * the parameter locals (`p1`..) in call order, and `code` the function being lowered.
         * `jumped` records that a call did, so that the body needs its loop. Absent in a closure
         * with captures and in a lens cleanup, which keep their calls.
         */
        tail?: { code: string; label: string; parameters: string[]; jumped: boolean };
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
            quiet: new WeakSet(),
            handler: 'exit',
        };
    }
    function callback(ctx: Context, emit: (c: Context) => void): { index: number; env: I } {
        const fn = func(`restore${contexts.length}`, 1),
            next = context(fn);
        contexts.push(next);
        module.functions.push(fn);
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
        next.b.body.push(i32(0));
        return { index: table(fn.name), env };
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
            id = children(id)[n];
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
                ctx.b.body.push(
                    drop(
                        call(
                            'drop_value',
                            call('lens_get', lens),
                            i32(type ? table(disposer(type)) : 0),
                        ),
                    ),
                );
                ctx.b.body.push(drop(call('lens_set', lens, unit)));
            } else if (c.kind === 'discard') {
                if (ctx.lensValues.has(c.value)) ctx.b.finish(value(ctx, c.value));
                else if (ctx.types.has(c.value))
                    ctx.b.body.push(
                        drop(call(disposer(ctx.types.get(c.value)!), value(ctx, c.value))),
                    );
            }
        }
    }
    function bind(ctx: Context, p: IRPattern, input: I, id: string): void {
        const b = ctx.b;
        if (p.kind === 'bind') {
            const slot = b.own(input);
            ctx.quiet.add(slot);
            ctx.places.set(p.slot.place, slot);
            ctx.placeTypes.set(p.slot.place, id);
        } else if (p.kind === 'tuple')
            p.items.forEach((p, n) => bind(ctx, p, load(input, n * 4), children(id)[n]));
        else if (p.kind === 'constructor') {
            const v = variantLayout(id, p.name),
                payload = b.save(load(input, 4));
            if (p.items.length === 1) bind(ctx, p.items[0], payload, v);
            else p.items.forEach((p, n) => bind(ctx, p, load(payload, n * 4), children(v)[n]));
        } else if (p.kind === 'others') bind(ctx, p.inner, input, id);
        else if (p.kind === 'drop') b.body.push(drop(call(disposer(id), input)));
        else if (p.kind !== 'literal') unsupported(`Pattern ${p.kind}`);
    }
    function condition(ctx: Context, p: IRPattern, input: I, id: string): I {
        if (p.kind === 'literal') {
            const v = typeof p.value === 'string' ? text(ctx.b, p.value) : literal(ctx.b, p.value);
            return call(equality(id), input, v);
        }
        if (p.kind === 'tuple')
            return p.items.reduce(
                (a, p, n) =>
                    op('i32.and', a, condition(ctx, p, load(input, n * 4), children(id)[n])),
                i32(1),
            );
        if (p.kind === 'constructor') {
            // Nested tests must be guarded by the tag, since the other case can have no payload.
            // The result is cleared first: a looped self tail call keeps the locals of its last pass.
            const out = ctx.b.local(),
                saved = ctx.b.body,
                side: I[] = [];
            ctx.b.body = side;
            const v = variantLayout(id, p.name),
                payload = load(input, 4);
            const cond =
                p.items.length === 1
                    ? condition(ctx, p.items[0], payload, v)
                    : p.items.reduce(
                          (a, p, n) =>
                              op(
                                  'i32.and',
                                  a,
                                  condition(ctx, p, load(payload, n * 4), children(v)[n]),
                              ),
                          i32(1),
                      );
            side.push(set(out, cond));
            ctx.b.body = saved;
            saved.push(set(out, i32(0)), iff(op('i32.eq', load(input), i32(tag(p.name))), side));
            return get(out);
        }
        if (p.kind === 'others')
            return p.excluded.reduce(
                (a, n) => op('i32.and', a, op('i32.ne', load(input), i32(tag(n)))),
                i32(1),
            );
        return i32(1);
    }
    function endpoint(id: string): string {
        const l = layout(id),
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
        layouts.set(name, {
            id: name,
            key: '[null,null,"data"]',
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
     * Whether skipping this cleanup cannot be observed. Only ending a lens runs program code. A drop
     * never does: a value that holds an owned lens is linear, so it is consumed rather than dropped.
     */
    function quietCleanup(ctx: Context, c: Cleanup | UnwindStep): boolean {
        const lens =
            c.kind === 'release'
                ? ctx.loans.get(c.loan)
                : c.kind === 'end'
                  ? ctx.places.get(c.slot.place)
                  : c.kind === 'discard' && ctx.lensValues.has(c.value)
                    ? ctx.values.get(c.value)
                    : undefined;
        return lens === undefined || ctx.quiet.has(lens);
    }
    /**
     * The instructions that turn a self call in tail position into a jump: reassign each parameter
     * local to the call's argument, then branch to the loop head. Returns undefined when `i` must
     * stay a call. `after` is every cleanup due between the call and the function's return.
     *
     * A jump never comes back, so whatever follows the call is skipped. That is allowed only when
     * skipping it cannot be observed: nothing in `after` may end a lens that has something to restore,
     * no lens argument may need ending, and no enclosing `try` may have to catch the call's
     * error. A skipped drop is fine, since this backend frees nothing during a run.
     *
     * The arguments are saved in their own locals before any parameter is replaced, so an argument
     * that is another parameter's value is safe to pass along.
     */
    function selfTailJump(
        ctx: Context,
        i: Extract<ConcreteInstruction, { op: 'native' | 'invoke' }>,
        after: readonly Cleanup[],
    ): I[] | undefined {
        const tail = ctx.tail;
        if (!tail || i.op !== 'invoke' || i.field || i.detached) return undefined;
        const wrapper = program.wrappers.find((w) => w.id === i.wrapper);
        if (wrapper?.kind !== 'invoke' || wrapper.code !== tail.code) return undefined;
        const args = i.args.map((v) => value(ctx, v));
        if (args.length !== tail.parameters.length) return undefined;
        if (ctx.handler !== 'exit' && (abis.get(i.abi)!.error || i.uncaught)) return undefined;
        if (i.args.some((v, n) => ctx.lensValues.has(v) && !ctx.quiet.has(args[n]!)))
            return undefined;
        if (![...after, ...(i.unwind ?? [])].every((c) => quietCleanup(ctx, c))) return undefined;
        tail.jumped = true;
        return [...tail.parameters.map((p, n) => set(p, args[n]!)), ins('br', [], tail.label)];
    }
    /**
     * `after` is given for a block in tail position, and lists the cleanups due between the end of
     * this block and the function's return.
     */
    function block(ctx: Context, block: ConcreteBlock, after?: readonly Cleanup[]): I {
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
                const diagnostics = (module.traps ??= []);
                const code = 10 + diagnostics.length;
                diagnostics.push(i.diagnostic);
                b.body.push(...trap(code));
                continue;
            }
            const out = i.out.id,
                id = i.out.layout!;
            // The last instruction is in tail position when the block returns its value. One unit
            // value is as good as another.
            const rest =
                after &&
                i === block.instructions.at(-1) &&
                (out === block.result ||
                    (layout(id).kind === 'unit' && layout(block.layout).kind === 'unit'))
                    ? [...block.cleanup, ...after]
                    : undefined;
            ctx.types.set(out, id);
            if (i.out.type.tag === 'flow') ctx.lensValues.add(out);
            let result: I;
            switch (i.op) {
                case 'constant':
                    result = literal(b, i.value);
                    break;
                case 'string': {
                    result = text(b, i.head);
                    for (const part of i.parts) {
                        result = b.save(
                            call(
                                'string_concat',
                                result,
                                call(display(ctx.types.get(part.value)!), value(ctx, part.value)),
                            ),
                        );
                        result = b.save(call('string_concat', result, text(b, part.tail)));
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
                    result = call('make_union', i32(tag(i.name)), inner);
                    break;
                }
                case 'move': {
                    const lens = ref(ctx, i.slot);
                    result = b.save(call('lens_get', lens));
                    b.body.push(drop(call('lens_set', lens, unit)));
                    if (!i.slot.path.length) ctx.placeTypes.delete(i.slot.place);
                    break;
                }
                case 'scalar-read':
                case 'copy-read':
                    result = call(clone(id), call('lens_get', ref(ctx, i.slot)));
                    break;
                case 'acquire':
                    result = b.reborrow(ref(ctx, i.slot));
                    ctx.quiet.add(result);
                    break;
                case 'lens-tuple':
                    result = b.lens(1, b.words(i.items.map((v) => value(ctx, v))), i.items.length);
                    if (i.items.every((v) => ctx.quiet.has(value(ctx, v)))) ctx.quiet.add(result);
                    break;
                case 'lens-construct': {
                    const payload =
                        i.items.length === 1
                            ? value(ctx, i.items[0])
                            : b.lens(1, b.words(i.items.map((v) => value(ctx, v))), i.items.length);
                    result = b.lens(3, payload, tag(i.name));
                    if (i.items.every((v) => ctx.quiet.has(value(ctx, v)))) ctx.quiet.add(result);
                    break;
                }
                case 'swap': {
                    const lens = value(ctx, i.lens);
                    result = b.save(call('lens_get', lens));
                    b.body.push(drop(call('lens_set', lens, value(ctx, i.value))));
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
                    result = blockLower(ctx, i.body, rest);
                    break;
                case 'aslens': {
                    const lens = b.own(value(ctx, i.initial));
                    ctx.places.set(i.backing, lens);
                    ctx.placeTypes.set(i.backing, ctx.types.get(i.initial)!);
                    const cleanup = i.cleanup;
                    result = defer(ctx, lens, (c) => {
                        const result = blockLower(c, cleanup);
                        c.b.body.push(drop(call(disposer(cleanup.layout), result)));
                    });
                    break;
                }
                case 'make-callable': {
                    const callable = program.callables.find((c) => c.id === i.callable)!;
                    const env = b.words(i.captures.map((c) => value(ctx, c.value)));
                    result = b.words(
                        layout(callable.layout).fields.map((f) => {
                            if (f.name === 'environment') return env;
                            if (f.name === 'dispose')
                                return i32(table(wrappers.get(callable.dispose)!));
                            // A member that never escapes is only called directly; its
                            // indirect-call slots are empty, as in C and Go (0 is null).
                            const entry = callable.entries.find((e) => e.field === f.name);
                            return entry?.wrapper
                                ? i32(table(wrappers.get(entry.wrapper)!))
                                : i32(0);
                        }),
                    );
                    break;
                }
                case 'native':
                case 'invoke': {
                    if (i.detached) unsupported('Detached tasks');
                    // A self call in tail position becomes a jump to the loop head instead of a
                    // call, so the frame is reused rather than grown.
                    const tailJump = rest && selfTailJump(ctx, i, rest);
                    if (tailJump) {
                        b.body.push(...tailJump);
                        result = unit;
                        break;
                    }
                    const abi = abis.get(i.abi)!;
                    const args = i.args.map((v) => value(ctx, v));
                    const adapters = i.args.filter((v) => ctx.lensValues.has(v));
                    if (i.field) {
                        const callee = value(ctx, i.callee),
                            fields = layout(ctx.types.get(i.callee)!).fields;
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
                                fields = layout(ctx.types.get(i.callee)!).fields;
                            env = load(
                                callee,
                                fields.findIndex((f) => f.name === 'environment') * 4,
                            );
                        }
                        result = call(wrappers.get(w.id)!, env, ...args);
                    }
                    result = b.save(result);
                    // An uncaught call reports and aborts, so it traps even when the callee's
                    // declared row is empty and has no error ABI to check.
                    if (abi.error || i.uncaught) {
                        const saved = b.body,
                            failure: I[] = [];
                        b.body = failure;
                        // Cleanups are user code, so none may run with this error pending.
                        const pending = b.save(global('error'));
                        failure.push(globalSet('error', i32(0)));
                        [...adapters].reverse().forEach((v) => b.finish(value(ctx, v)));
                        clean(ctx, i.unwind ?? []);
                        failure.push(globalSet('error', pending));
                        if (i.uncaught) failure.push(...trap(4));
                        else failure.push(ins('br', [], ctx.handler));
                        b.body = saved;
                        b.body.push(iff(global('error'), failure));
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
                        label = `case${b.fn.locals.length}`,
                        saved = b.body;
                    const branches: I[] = [];
                    b.body = branches;
                    const before = {
                        places: new Map(ctx.places),
                        loans: new Map(ctx.loans),
                        placeTypes: new Map(ctx.placeTypes),
                    };
                    for (const arm of i.cases) {
                        ctx.places = new Map(before.places);
                        ctx.loans = new Map(before.loans);
                        ctx.placeTypes = new Map(before.placeTypes);
                        const test = condition(ctx, arm.pattern, subject, subjectLayout),
                            branch: I[] = [];
                        b.body = branch;
                        clean(ctx, arm.setup ?? []);
                        if ('place' in arm) {
                            const lens = focus(ctx, arm.pattern, value(ctx, i.value));
                            ctx.quiet.add(lens);
                            ctx.places.set(arm.place, lens);
                            ctx.loans.set(arm.loan, lens);
                            // The view layout follows the slots in its body; scalar and tuple projections use the same cells.
                        } else bind(ctx, arm.pattern, subject, subjectLayout);
                        const got = blockLower(
                            ctx,
                            arm.body,
                            rest && [...(arm.restored ?? []), ...rest],
                        );
                        branch.push(set(joined, got));
                        clean(ctx, arm.restored ?? []);
                        branch.push(ins('br', [], label));
                        b.body = branches;
                        branches.push(iff(test, branch));
                    }
                    branches.push(...trap(2));
                    b.body = saved;
                    b.body.push({ op: 'block', immediate: label, args: [], then: branches });
                    ctx.places = before.places;
                    ctx.loans = before.loans;
                    ctx.placeTypes = before.placeTypes;
                    result = get(joined);
                    break;
                }
                case 'try': {
                    const resultLocal = b.local(),
                        label = `catch${b.fn.locals.length}`,
                        oldHandler = ctx.handler,
                        saved = b.body,
                        attempt: I[] = [];
                    ctx.handler = label;
                    b.body = attempt;
                    attempt.push(set(resultLocal, blockLower(ctx, i.body, rest)));
                    b.body = saved;
                    ctx.handler = oldHandler;
                    saved.push({ op: 'block', immediate: label, args: [], then: attempt });
                    const handled: I[] = [];
                    b.body = handled;
                    ctx.values.set(i.caught.id, b.save(global('error')));
                    ctx.types.set(i.caught.id, i.caught.layout);
                    // Clear the error before the handler's own code, which checks the same flag after
                    // each call and would take this error for one of its own. Two statements, since
                    // lowering the handler appends to `handled`.
                    handled.push(globalSet('error', i32(0)));
                    handled.push(set(resultLocal, blockLower(ctx, i.handler, rest)));
                    b.body = saved;
                    saved.push(iff(global('error'), handled));
                    result = get(resultLocal);
                    break;
                }
                case 'throw': {
                    // Cleanups are user code, so the error becomes pending only after them.
                    const thrown = b.save(value(ctx, i.value));
                    clean(ctx, i.unwind);
                    b.body.push(globalSet('error', thrown));
                    // Nothing can catch an uncaught throw: after the unwind it traps. The
                    // payload stays in the `error` global, undecoded (Phase 7).
                    if (i.uncaught) b.body.push(...trap(4));
                    else b.body.push(ins('br', [], ctx.handler));
                    result = unit;
                    break;
                }
                default:
                    return unsupported(`Concrete operation ${i.op}`);
            }
            const saved = b.save(result);
            if (ctx.quiet.has(result)) ctx.quiet.add(saved);
            if (!ctx.lensValues.has(out) && layout(id).kind !== 'unit')
                b.body.push(store(op('i32.sub', saved, i32(4)), i32(table(disposer(id)))));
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
     * The functions of constants. Each runs once, when the module is instantiated, and its
     * value lives in a global from then on: the arena is rewound to just past these values, so
     * nothing a run does reaches them, and a read is that same pointer.
     */
    const constantUnits = new Set(
        program.semantic.program.units.filter((u) => u.constant).map((u) => u.id),
    );
    const kept: { reader: string; build: string; pool: string }[] = [];
    for (const c of program.code) {
        const reader = codes.get(c.id)!;
        const permanent = c.function !== undefined && constantUnits.has(c.unit);
        if (permanent && c.parameters.length === 0)
            kept.push({ reader, build: `${reader}_build`, pool: `${reader}_pool` });
        const fn = func(
                permanent && c.parameters.length === 0 ? `${reader}_build` : reader,
                c.parameters.length + 1,
            ),
            ctx = context(fn),
            b = ctx.b;
        module.functions.push(fn);
        const outer = b.body,
            binding: I[] = [];
        b.body = binding;
        c.parameters.forEach((p, n) => {
            const parameter = get(`p${n + 1}`);
            if (p.lensPlace) {
                ctx.quiet.add(parameter);
                ctx.places.set(p.lensPlace, parameter);
                ctx.placeTypes.set(p.lensPlace, endpoint(p.layout));
            } else bind(ctx, p.pattern, parameter, p.layout);
        });
        c.captures.forEach((capture, n) => {
            const captured = b.save(load(get('p0'), n * 4));
            ctx.places.set(
                capture.place,
                lensLayout(capture.layout)
                    ? captured
                    : b.own(call(clone(capture.layout), captured)),
            );
            ctx.placeTypes.set(
                capture.place,
                lensLayout(capture.layout) ? endpoint(capture.layout) : capture.layout,
            );
        });
        const result = b.local(),
            inner: I[] = [];
        if (!c.captures.length)
            ctx.tail = {
                code: c.id,
                label: `tail${b.fn.locals.length}`,
                parameters: c.parameters.map((_, n) => `p${n + 1}`),
                jumped: false,
            };
        b.body = inner;
        inner.push(set(result, blockLower(ctx, c.body, [])));
        b.body = outer;
        if (ctx.tail?.jumped) {
            // A jump reassigns the parameter locals and comes back here. The parameters are bound
            // again on every pass, since a pass reuses the frame. The base case leaves the loop.
            const pass = [...binding, ...inner, ins('br', [], 'exit')];
            inner.splice(0, inner.length, {
                op: 'loop',
                args: [],
                immediate: ctx.tail.label,
                then: pass,
            });
        } else outer.push(...binding);
        outer.push({ op: 'block', args: [], immediate: 'exit', then: inner }, get(result));
    }
    for (const w of program.wrappers) {
        const abi = abis.get(w.abi)!,
            fn = func(wrappers.get(w.id)!, abi.arguments.length + 1),
            b = new Builder(fn);
        module.functions.push(fn);
        const args = abi.arguments.map((_, n) => get(`p${n + 1}`));
        if (w.kind === 'invoke') b.body.push(call(codes.get(w.code)!, get('p0'), ...args));
        else if (w.kind === 'native')
            b.body.push(native(b, w.definition, args, abi.arguments, abi.result));
        else if (w.kind === 'dispose') {
            w.captures.forEach((id, n) =>
                b.body.push(drop(call(disposer(id), load(get('p0'), n * 4)))),
            );
            b.body.push(unit);
        } else if (w.kind === 'adapt-lens-result')
            b.body.push(call(wrappers.get(w.source)!, get('p0'), ...args));
        else if (w.kind === 'host') {
            if (!boundary) unsupported('Hosted platform operations');
            b.body.push(lowerHostWrapper(b, w, abi, args));
        } else unsupported('Hosted platform operations');
    }
    for (const { reader, pool } of kept) {
        const read = func(reader, 1);
        read.body = [global(pool)];
        module.functions.push(read);
        module.globals.push({ name: pool, value: 0, mutable: true });
    }
    const arenaStart = Math.ceil(dataEnd / 8) * 8;
    if (arenaStart >= max * 65536)
        throw new BackendDiagnostic(
            'wasm-static-data-too-large',
            'Static data exceeds the memory limit',
        );
    module.memory.min = Math.max(1, Math.ceil(arenaStart / 65536));
    module.globals.find((g) => g.name === 'heap')!.value = arenaStart;
    // Where a run starts allocating: past the constants, which are made before any run.
    let arenaBase: I = i32(arenaStart);
    if (kept.length) {
        module.globals.push({ name: 'base', value: arenaStart, mutable: true });
        arenaBase = global('base');
        const start = func('constants_start', 0, []);
        start.body = [
            ...kept.map(({ build, pool }) => globalSet(pool, call(build, i32(0)))),
            globalSet('base', global('heap')),
        ];
        module.functions.push(start);
        module.start = 'constants_start';
    }
    if (boundary) {
        for (const [n, entry] of boundary.entries.entries()) {
            const thunk = func(`entry_${n}`, 2, ['i32']),
                tb = new Builder(thunk);
            module.functions.push(thunk);
            module.exports.push({ name: thunk.name, kind: 'function', value: thunk.name });
            const code = codes.get(program.entries[entry.entry] ?? '');
            if (!code) return unsupported(`Entry ${entry.symbol} has no concrete code`);
            // The loader has already called reset; the thunk must not reset the arena. It does own
            // the per-entry guest state, so a repeatable instance starts every entry from the same
            // state: no pending error and no stale decoder window from an earlier entry. (`heap` is
            // the loader's reset; `rng` deliberately continues, as a stream of draws should.)
            tb.body.push(
                globalSet('error', i32(0)),
                globalSet('bridge_cursor', i32(0)),
                globalSet('bridge_end', i32(0)),
            );
            guardBridgeFrame(tb, get('p0'), get('p1'));
            requireBridgeCap(tb, get('p1'));
            tb.body.push(...bridgeFrame(get('p0'), get('p1')));
            const values = entry.parameters.map((wire) => bridgeReadOf(tb, wire, i32(0)));
            requireBridgeConsumed(tb);
            const value = tb.save(call(code, i32(0), ...values));
            // Encode before disposing, and before the loader's reset: the outcome lives in the arena.
            const outcomeOf = (status: number, size: I, write: () => void): I => {
                const length = bridgeFrameSize(tb, [size]);
                const outcome = tb.save(call('allocate', add(i32(HEADER_BYTES), length)));
                tb.body.push(
                    store(outcome, length),
                    store(outcome, i32(status), 4),
                    globalSet('bridge_cursor', add(outcome, i32(HEADER_BYTES))),
                );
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
                const failure = new Builder(thunk, []);
                const saved = tb.body;
                tb.body = failure.body;
                const outcome = outcomeOf(
                    STATUS_DECLARED_ERROR,
                    bridgeSizeOf(errors, global('error'), i32(0)),
                    () => tb.body.push(bridgeWriteOf(errors, global('error'), i32(0))),
                );
                tb.body.push(
                    drop(call(disposer(errors.layout), global('error'))),
                    globalSet('error', i32(0)),
                    ret(outcome),
                );
                tb.body = saved;
                tb.body.push(iff(global('error'), failure.body));
            } else tb.body.push(iff(global('error'), trap(4)));
            if (!entry.result.layout)
                return unsupported(`Entry ${entry.symbol} has no concrete result layout`);
            const outcome = outcomeOf(STATUS_OK, bridgeSizeOf(entry.result, value, i32(0)), () =>
                tb.body.push(bridgeWriteOf(entry.result, value, i32(0))),
            );
            tb.body.push(drop(call(disposer(entry.result.layout), value)), outcome);
        }
    } else {
        if (options.exitCode && (options.dispatch || program.entries.length !== 1))
            unsupported('An exit status requires exactly one entry');
        const main = func('main', options.dispatch ? 1 : 0, options.exitCode ? ['i32'] : []),
            b = new Builder(main);
        module.functions.push(main);
        if (options.dispatch)
            b.body.push(iff(op('i32.ge_u', get('p0'), i32(program.entries.length)), trap(6)));
        for (const [n, entry] of program.entries.entries()) {
            const c = program.code.find((c) => c.id === entry)!;
            if (c.parameters.length) unsupported('Entry parameters need an explicit host adapter');
            const saved = b.body,
                body: I[] = [];
            b.body = body;
            const value = b.save(call(codes.get(entry)!, i32(0)));
            body.push(iff(global('error'), trap(4)));
            if (options.exitCode) {
                if (layout(c.body.layout).kind !== 'i64')
                    unsupported('An exit status requires Int');
                const status = b.save(op('i32.wrap_i64', ins('i64.load', [value])));
                body.push(drop(call(disposer(c.body.layout), value)), status);
            } else {
                body.push(
                    options.singleValue ? call('result_begin') : call('putchar', i32(30)),
                    call(printer(c.body.layout), value),
                    options.singleValue ? call('result_end') : call('putchar', i32(10)),
                    drop(call(disposer(c.body.layout), value)),
                );
            }
            b.body = saved;
            if (options.dispatch) saved.push(iff(op('i32.eq', get('p0'), i32(n)), body));
            else saved.push(...body);
        }
        main.body.unshift(globalSet('heap', arenaBase), globalSet('error', i32(0)));
        main.body.push(globalSet('heap', arenaBase));
    }
    if (boundary) {
        // The loader calls reset before it allocates the argument frame, and again after copying
        // an outcome. It is the only place the arena is rewound in boundary mode.
        const reset = func('reset', 0, []);
        reset.body = [globalSet('heap', arenaBase), globalSet('error', i32(0))];
        module.functions.push(reset);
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
    if (module.functions.some((f) => references(f.body))) module.functions.push(reborrowTarget());
    return module;
}
