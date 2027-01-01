import { expect, it } from 'bun:test';
import { encodeWasm, signed, unsigned } from '@/src/backends/wasm/encode.ts';
import { func, get, i32, i64, f64, ins, type WasmModule } from '@/src/backends/wasm/syntax.ts';
import { printWasm } from '@/src/backends/wasm/print.ts';
import { wasmTarget, targetConfig, targetKey } from '@/src/backend/target.ts';
import { wasmLayout } from '@/src/backends/wasm/layout.ts';
import { compileWasmSource } from '../backend/checked-source.ts';

function fixture(): WasmModule {
    const good = func('good', 1);
    good.body = [get('p0')];
    const wrong = func('wrong', 0, ['f64']);
    wrong.body = [f64(1)];
    const indirect = func('indirect', 1);
    indirect.body = [ins('call_indirect', [i32(42), get('p0')], 1)];
    const pair = func('pair', 0, ['i32', 'i64']);
    pair.body = [i32(-1), i64(-9223372036854775808n)];
    const memory = func('grow', 0);
    memory.body = [
        ins('drop', [ins('memory.grow', [i32(1)])]),
        ins('i32.store8', [i32(65536), i32(257)]),
        ins('i32.load8_u', [i32(65536)]),
    ];
    return {
        imports: [],
        functions: [good, wrong, indirect, pair, memory],
        table: ['good', 'wrong'],
        memory: { min: 1, max: 2 },
        globals: [],
        data: [],
        exports: ['indirect', 'pair', 'grow'].map((name) => ({
            name,
            kind: 'function',
            value: name,
        })),
    };
}
it('validates table signatures, null entries, memory growth and multi-value results', () => {
    const bytes = encodeWasm(fixture());
    expect(bytes).toEqual(encodeWasm(fixture()));
    const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes));
    const { indirect, pair, grow } = instance.exports as Record<string, CallableFunction>;
    expect(indirect(1)).toBe(42);
    expect(() => indirect(0)).toThrow(WebAssembly.RuntimeError);
    expect(() => indirect(2)).toThrow(WebAssembly.RuntimeError);
    expect(pair()).toEqual([-1, -9223372036854775808n]);
    expect(grow()).toBe(1);
    expect(
        new TextDecoder().decode(
            WebAssembly.Module.customSections(new WebAssembly.Module(bytes), 'name')[0],
        ),
    ).toContain('indirect');
});
it('encodes signed boundaries and unsigned lengths', () => {
    expect(unsigned(624485)).toEqual([0xe5, 0x8e, 0x26]);
    expect(signed(-624485n)).toEqual([0x9b, 0xf1, 0x59]);
    expect(() => unsigned(-1)).toThrow();
    const module = fixture();
    module.functions[0].body = [i32(0xffffffff)];
    const instance = new WebAssembly.Instance(new WebAssembly.Module(encodeWasm(module)));
    expect((instance.exports.indirect as CallableFunction)(1)).toBe(-1);
});
it('names invalid function bodies in engine diagnostics', () => {
    const module = fixture();
    module.functions[0].name = 'broken';
    module.functions[0].body = [i64(1n)];
    module.table[0] = 'broken';
    const bytes = encodeWasm(module);
    expect(() => new WebAssembly.Module(bytes)).toThrow(WebAssembly.CompileError);
    // V8 reports function names in validation errors; JSC reports function indices.
    const probe = Bun.spawnSync([
        'node',
        '-e',
        `
      const bytes = Buffer.from(process.argv[1], 'base64');
      try { new WebAssembly.Module(bytes); process.exit(1); }
      catch (error) { if (!String(error).includes('broken')) throw error; }
    `,
        Buffer.from(bytes).toString('base64'),
    ]);
    expect(probe.exitCode).toBe(0);
    expect(printWasm(module)).toContain('(func $broken');
});
it('rejects signatures wider than the host contract', () => {
    const module = fixture();
    module.functions.push(func('wide', 1001));
    expect(() => encodeWasm(module)).toThrow(/1000 parameters/);
});
it('validates and keys the direct target independently of runtime', () => {
    const target = wasmTarget();
    expect(targetKey(target)).not.toBe(targetKey(wasmTarget({ runtime: 'wasm-browser' })));
    for (const bad of [
        { pointerBits: 64 },
        { byteOrder: 'big' },
        { runtime: 'native' },
        { triple: 'wasm32-wasi' },
        { features: [] },
    ])
        expect(() => targetConfig({ ...target, ...bad } as typeof target)).toThrow(/Wasm|feature/);
});
it('uses explicit eight-byte arena alignment and reference fields', () => {
    const compiled = compileWasmSource('(1, true, ())');
    const concrete = compiled.concrete();
    const layouts = new Map(concrete.layouts.map((layout) => [layout.id, layout]));
    for (const layout of concrete.layouts) {
        const physical = wasmLayout(layout, (id) => layouts.get(id));
        expect(physical.size % physical.alignment).toBe(0);
        expect(
            physical.fields.every(
                (field) =>
                    field.offset % field.align === 0 && field.offset + field.size <= physical.size,
            ),
        ).toBe(true);
    }
});
