import { BackendDiagnostic } from '@/src/backend/target.ts';
import { child, key } from '@/src/keys.ts';
import type { Instruction, ValueType, WasmModule } from './syntax.ts';
export function unsigned(value: number): number[] {
    if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff)
        throw Error(`Invalid u32 ${value}`);
    const out: number[] = [];
    do {
        const byte = value % 128;
        value = Math.floor(value / 128);
        out.push(byte | (value ? 128 : 0));
    } while (value);
    return out;
}
export function signed(value: bigint): number[] {
    const out: number[] = [];
    for (;;) {
        const byte = Number(value & 127n);
        value >>= 7n;
        const done = (value === 0n && !(byte & 64)) || (value === -1n && !!(byte & 64));
        out.push(byte | (done ? 0 : 128));
        if (done) return out;
    }
}
const vector = (items: number[][]) => [...unsigned(items.length), ...items.flat()];
const string = (s: string) => {
    const bytes = [...new TextEncoder().encode(s)];
    return [...unsigned(bytes.length), ...bytes];
};
const types: Record<ValueType, number> = { i32: 0x7f, i64: 0x7e, f64: 0x7c };
const ops: Record<string, number> = {
    unreachable: 0,
    nop: 1,
    return: 0x0f,
    drop: 0x1a,
    select: 0x1b,
    'i32.eqz': 0x45,
    'i32.eq': 0x46,
    'i32.ne': 0x47,
    'i32.lt_s': 0x48,
    'i32.lt_u': 0x49,
    'i32.gt_s': 0x4a,
    'i32.gt_u': 0x4b,
    'i32.le_s': 0x4c,
    'i32.le_u': 0x4d,
    'i32.ge_s': 0x4e,
    'i32.ge_u': 0x4f,
    'i64.eqz': 0x50,
    'i64.eq': 0x51,
    'i64.ne': 0x52,
    'i64.lt_s': 0x53,
    'i64.lt_u': 0x54,
    'i64.gt_s': 0x55,
    'i64.gt_u': 0x56,
    'i64.le_s': 0x57,
    'i64.le_u': 0x58,
    'i64.ge_s': 0x59,
    'i64.ge_u': 0x5a,
    'f64.eq': 0x61,
    'f64.ne': 0x62,
    'f64.lt': 0x63,
    'f64.gt': 0x64,
    'f64.le': 0x65,
    'f64.ge': 0x66,
    'i32.add': 0x6a,
    'i32.sub': 0x6b,
    'i32.mul': 0x6c,
    'i32.div_u': 0x6e,
    'i32.rem_u': 0x70,
    'i32.and': 0x71,
    'i32.or': 0x72,
    'i32.xor': 0x73,
    'i32.shl': 0x74,
    'i32.shr_s': 0x75,
    'i32.shr_u': 0x76,
    'i32.rotl': 0x77,
    'i32.rotr': 0x78,
    'i64.add': 0x7c,
    'i64.sub': 0x7d,
    'i64.mul': 0x7e,
    'i64.div_s': 0x7f,
    'i64.div_u': 0x80,
    'i64.rem_s': 0x81,
    'i64.rem_u': 0x82,
    'i64.and': 0x83,
    'i64.or': 0x84,
    'i64.xor': 0x85,
    'i64.shl': 0x86,
    'i64.shr_u': 0x88,
    'i64.rotl': 0x89,
    'i64.rotr': 0x8a,
    'f64.abs': 0x99,
    'f64.neg': 0x9a,
    'f64.ceil': 0x9b,
    'f64.floor': 0x9c,
    'f64.trunc': 0x9d,
    'f64.nearest': 0x9e,
    'f64.sqrt': 0x9f,
    'f64.add': 0xa0,
    'f64.sub': 0xa1,
    'f64.mul': 0xa2,
    'f64.div': 0xa3,
    'f64.min': 0xa4,
    'f64.max': 0xa5,
    'i32.wrap_i64': 0xa7,
    'i64.extend_i32_s': 0xac,
    'i64.extend_i32_u': 0xad,
    'i64.trunc_f64_s': 0xb0,
    'f64.convert_i64_s': 0xb9,
    'f64.convert_i64_u': 0xba,
    'i64.reinterpret_f64': 0xbd,
    'f64.reinterpret_i64': 0xbf,
};
const memoryOps: Record<string, [number, number]> = {
    'i32.load': [0x28, 2],
    'i64.load': [0x29, 3],
    'f64.load': [0x2b, 3],
    'i32.load8_u': [0x2d, 0],
    'i32.store': [0x36, 2],
    'i64.store': [0x37, 3],
    'f64.store': [0x39, 3],
    'i32.store8': [0x3a, 0],
};
/** Deterministic binary emission; no assembler or external toolchain. */
export function encodeWasm(module: WasmModule): Uint8Array<ArrayBuffer> {
    const signatures: { params: ValueType[]; results: ValueType[] }[] = [];
    const signatureIndex = new Map<string, number>();
    const signature = (params: ValueType[], results: ValueType[]) => {
        if (params.length > 1000 || results.length > 1000)
            throw new BackendDiagnostic(
                'wasm-signature-too-wide',
                'Wasm signatures are limited to 1000 parameters and results',
            );
        const signatureKey = key(
            'signature',
            child(key('params', ...params)),
            child(key('results', ...results)),
        );
        let n = signatureIndex.get(signatureKey);
        if (n === undefined) {
            n = signatures.length;
            signatures.push({ params, results });
            signatureIndex.set(signatureKey, n);
        }
        return n;
    };
    const imported = module.imports.map((i) => signature(i.params, i.results));
    const defined = module.functions.map((f) =>
        signature(
            f.params.map((p) => p.type),
            f.results,
        ),
    );
    const indirect = new Map<number, number>();
    const scan = (body: Instruction[]) =>
        body.forEach((i) => {
            if (i.op === 'call_indirect') {
                const n = Number(i.immediate);
                indirect.set(n, signature(Array(n).fill('i32'), ['i32']));
            }
            scan(i.args);
            scan(i.then ?? []);
            scan(i.else ?? []);
        });
    module.functions.forEach((f) => scan(f.body));
    const functions = new Map(
        [...module.imports.map((i) => i.name), ...module.functions.map((f) => f.name)].map(
            (n, i) => [n, i],
        ),
    );
    const globals = new Map(module.globals.map((g, i) => [g.name, i]));
    const resolve = (map: Map<string, number>, name: unknown) => {
        const n = map.get(String(name));
        if (n === undefined) throw Error(`Unknown Wasm name ${String(name)}`);
        return n;
    };
    const bodies = module.functions.map((f) => {
        const locals = new Map([...f.params, ...f.locals].map((l, i) => [l.name, i]));
        const encode = (i: Instruction, labels: string[] = []): number[] => {
            const args = i.args.flatMap((a) => encode(a, labels)),
                imm = i.immediate;
            if (i.op === 'i32.const' || i.op === 'i64.const')
                return [
                    ...args,
                    i.op === 'i32.const' ? 0x41 : 0x42,
                    ...signed(BigInt.asIntN(i.op === 'i32.const' ? 32 : 64, BigInt(imm!))),
                ];
            if (i.op === 'f64.const') {
                const b = new ArrayBuffer(8);
                new DataView(b).setFloat64(0, Number(imm), true);
                return [...args, 0x44, ...new Uint8Array(b)];
            }
            if (i.op === 'local.get' || i.op === 'local.set' || i.op === 'local.tee')
                return [
                    ...args,
                    { 'local.get': 0x20, 'local.set': 0x21, 'local.tee': 0x22 }[i.op]!,
                    ...unsigned(resolve(locals, imm)),
                ];
            if (i.op === 'global.get' || i.op === 'global.set')
                return [
                    ...args,
                    i.op === 'global.get' ? 0x23 : 0x24,
                    ...unsigned(resolve(globals, imm)),
                ];
            if (i.op === 'call') return [...args, 0x10, ...unsigned(resolve(functions, imm))];
            if (i.op === 'call_indirect')
                return [...args, 0x11, ...unsigned(indirect.get(Number(imm))!), 0];
            if (i.op === 'block' || i.op === 'loop' || i.op === 'if') {
                const nested = [String(imm ?? ''), ...labels];
                return [
                    ...args,
                    i.op === 'block' ? 2 : i.op === 'loop' ? 3 : 4,
                    0x40,
                    ...(i.then ?? []).flatMap((a) => encode(a, nested)),
                    ...(i.op === 'if' && i.else?.length
                        ? [5, ...i.else.flatMap((a) => encode(a, nested))]
                        : []),
                    0x0b,
                ];
            }
            if (i.op === 'br' || i.op === 'br_if') {
                const n = labels.indexOf(String(imm));
                if (n < 0) throw Error(`Unknown label ${imm}`);
                return [...args, i.op === 'br' ? 0x0c : 0x0d, ...unsigned(n)];
            }
            if (i.op === 'memory.size' || i.op === 'memory.grow')
                return [...args, i.op === 'memory.size' ? 0x3f : 0x40, 0];
            if (i.op === 'memory.copy') return [...args, 0xfc, 0x0a, 0, 0];
            if (memoryOps[i.op]) {
                const [op, align] = memoryOps[i.op];
                return [...args, op, align, ...unsigned(Number(imm ?? 0))];
            }
            if (ops[i.op] === undefined) throw Error(`Unsupported Wasm opcode ${i.op}`);
            return [...args, ops[i.op]];
        };
        const body = [
            ...vector(f.locals.map((l) => [1, types[l.type]])),
            ...f.body.flatMap((i) => encode(i)),
            0x0b,
        ];
        return [...unsigned(body.length), ...body];
    });
    const bytes: number[] = [0, 97, 115, 109, 1, 0, 0, 0];
    const section = (id: number, payload: number[]) => {
        bytes.push(id, ...unsigned(payload.length));
        for (const byte of payload) bytes.push(byte);
    };
    section(
        1,
        vector(
            signatures.map((s) => [
                0x60,
                ...vector(s.params.map((t) => [types[t]])),
                ...vector(s.results.map((t) => [types[t]])),
            ]),
        ),
    );
    if (module.imports.length)
        section(
            2,
            vector(
                module.imports.map((i, n) => [
                    ...string(i.module),
                    ...string(i.name),
                    0,
                    ...unsigned(imported[n]),
                ]),
            ),
        );
    section(3, vector(defined.map(unsigned)));
    section(4, vector([[0x70, 0, ...unsigned(module.table.length + 1)]]));
    section(5, vector([[1, ...unsigned(module.memory.min), ...unsigned(module.memory.max)]]));
    section(
        6,
        vector(
            module.globals.map((g) => [
                0x7f,
                Number(g.mutable),
                0x41,
                ...signed(BigInt(g.value)),
                0x0b,
            ]),
        ),
    );
    section(
        7,
        vector(
            module.exports.map((e) => [
                ...string(e.name),
                e.kind === 'function' ? 0 : e.kind === 'memory' ? 2 : 3,
                ...unsigned(
                    e.kind === 'function'
                        ? resolve(functions, e.value)
                        : e.kind === 'global'
                          ? resolve(globals, e.value)
                          : 0,
                ),
            ]),
        ),
    );
    if (module.start !== undefined) section(8, unsigned(resolve(functions, module.start)));
    if (module.table.length)
        section(
            9,
            vector([
                [
                    0,
                    0x41,
                    1,
                    0x0b,
                    ...vector(module.table.map((n) => unsigned(resolve(functions, n)))),
                ],
            ]),
        );
    section(10, vector(bodies));
    if (module.data.length)
        section(
            11,
            vector(
                module.data.map((d) => [
                    0,
                    0x41,
                    ...signed(BigInt(d.offset)),
                    0x0b,
                    ...unsigned(d.bytes.length),
                    ...d.bytes,
                ]),
            ),
        );
    const names = vector([...functions].map(([name, n]) => [...unsigned(n), ...string(name)]));
    section(0, [...string('name'), 1, ...unsigned(names.length), ...names]);
    if (module.traps?.length)
        section(0, [
            ...string('laminar.traps'),
            ...new TextEncoder().encode(JSON.stringify(module.traps)),
        ]);
    return new Uint8Array(bytes);
}
