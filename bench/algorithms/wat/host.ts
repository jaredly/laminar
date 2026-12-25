import { readFileSync } from 'node:fs';
// Appended with a call to execute() by bench/algorithms/build.ts, which tsc never sees.
// @ts-ignore
function execute(packed: boolean, shape: 'records' | 'scalar' | 'stream' | 'trace') {
    const [n, batches, ...values] = readFileSync(0, 'utf8').trim().split('\n').map(Number);
    if (values.length !== n || !(batches > 0)) throw Error('invalid input');
    const module = new WebAssembly.Module(readFileSync(import.meta.dir + '/program.wasm'));
    // Only float-format imports this; WebAssembly has no number formatting of its own.
    const formatNumber = (x: number, at: number) =>
        new TextEncoder().encodeInto(String(x), new Uint8Array(memory.buffer, at)).written;
    const { memory, run } = new WebAssembly.Instance(module, { host: { formatNumber } })
        .exports as {
        memory: WebAssembly.Memory;
        run: (
            n: number,
            batches: number,
            stride: number,
            out: number,
            scratch: number,
            kind: number,
        ) => [number, bigint];
    };
    const stride = packed ? 1 : 4;
    const out = (stride * n + 7) & ~7;
    const length = shape === 'records' ? 2 * n : shape === 'stream' ? n + 11 : n;
    const scratch = (out + stride * length + 7) & ~7;
    // Space for expression trees (up to 72 bytes per input), grid rows (68), AVL nodes (16),
    // queue growth, or 64 map slots.
    const pages = Math.ceil((scratch + 72 * n + 1536) / 65536);
    memory.grow(pages);
    const cells = packed ? new Uint8Array(memory.buffer) : new Int32Array(memory.buffer);
    cells.set(values);
    const [scalar, total] = run(
        n,
        batches,
        stride,
        out,
        scratch,
        shape === 'scalar' ? 0 : shape === 'records' ? 2 : 1,
    );
    const start = out / stride;
    const result =
        shape === 'scalar'
            ? scalar >>> 0
            : shape === 'records'
              ? Array.from({ length: n }, (_, i) => [
                    cells[start + 2 * i],
                    cells[start + 2 * i + 1],
                ])
              : Array.from(cells.subarray(start, start + length));
    console.log(JSON.stringify([result, Number(total)]));
}
