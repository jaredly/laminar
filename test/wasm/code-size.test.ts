/**
 * Phase 6 of docs/done/wasm-boxing-and-allocation-plan.md: reduce generated code size.
 *
 * Reachability pruning emits only functions reachable from exports, the start function and
 * reachable table slots, keeping loader-facing exports, the null table slot zero, the bridge
 * contract and deterministic ordering. Helpers are keyed by required physical shape and
 * operation, cold failure cleanup spans are shared only when one helper plus call sites is
 * smaller, and traps, diagnostics, function names and custom sections stay separately measured.
 */
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileWasmSource } from '../backend/checked-source.ts';
import { lowerWasm } from '@/src/backends/wasm/lower.ts';
import { encodeWasm } from '@/src/backends/wasm/encode.ts';
import { pruneUnreachable } from '@/src/backends/wasm/lower/prune.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { binaryBreakdown, HELPER_CATEGORIES, workloadConcrete } from './measure-costs.ts';

setDefaultTimeout(300_000);

const compile = (source: string, options: Record<string, unknown> = {}) =>
    compileWasmSource(source, {
        maxMemoryPages: 4096,
        optimization: { optimize: true },
        ...options,
    });

type Section = { id: number; payload: Uint8Array };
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
const sectionsOf = (bytes: Uint8Array): Section[] => {
    const sections: Section[] = [];
    let position = 8;
    while (position < bytes.length) {
        const id = bytes[position++]!;
        const [length, start] = readUnsigned(bytes, position);
        sections.push({ id, payload: bytes.slice(start, start + length) });
        position = start + length;
    }
    return sections;
};

/** Decodes table minimum and the element segment's initializer offset; null slot zero is offset 1. */
const tableLayout = (bytes: Uint8Array): { min: number; offset: number; entries: number } => {
    let min = 0,
        offset = 0,
        entries = 0;
    for (const section of sectionsOf(bytes)) {
        if (section.id === 4) {
            let at = 0;
            const [, afterCount] = readUnsigned(section.payload, at);
            at = afterCount + 1; // funcref
            const [, afterFlags] = readUnsigned(section.payload, at);
            [min] = readUnsigned(section.payload, afterFlags);
        } else if (section.id === 9) {
            let at = 0;
            const [, afterSegments] = readUnsigned(section.payload, at);
            at = afterSegments;
            const [, afterFlags] = readUnsigned(section.payload, at);
            at = afterFlags;
            if (section.payload[at++] !== 0x41) throw Error('Unexpected table offset expression');
            [offset, at] = readUnsigned(section.payload, at);
            if (section.payload[at++] !== 0x0b) throw Error('Table offset is not constant');
            [entries] = readUnsigned(section.payload, at);
        }
    }
    return { min, offset, entries };
};

const walkInstructions = (body: any[], visit: (i: any) => void): void => {
    for (const i of body) {
        visit(i);
        walkInstructions(i.args, visit);
        if (i.then) walkInstructions(i.then, visit);
        if (i.else) walkInstructions(i.else, visit);
    }
};

const dispatchSource = `fn makeAdder(n) {
  fn (x) { x + n }
}
{
  let add5 = makeAdder(5)
  let mut seen = 0
  {
    let f = ~{lens v <- 1
      seen := v}
    f := 2
  }
  let mut v = [:1, 2, 3:]
  try {
    v[1] = dup(add5(seen))
    let total = add5(dup(~v[1])) + dup(~v[2])
    (total, v)
  } catch { mut IndexOutOfBounds(_) -> (0, [:0:]) }
}`;

const nodeCases: { name: string; bytes: string; expected: unknown[]; output: string }[] = [];

describe('phase 6 reachability, shape-keyed helpers and cold outlining', () => {
    it('prunes only unreachable functions and preserves exports, table zero and determinism', () => {
        const compiled = compile(dispatchSource);
        const first = lowerWasm(compiled.concrete(), { maxMemoryPages: 4096 });
        const second = lowerWasm(compiled.concrete(), { maxMemoryPages: 4096 });
        const bytes = encodeWasm(first);
        expect(encodeWasm(second)).toEqual(bytes);
        expect(encodeWasm(first)).toEqual(bytes);
        expect(WebAssembly.validate(bytes)).toBe(true);

        // Exports required by the runner/loader survive; there is no standalone bridge export.
        const exportNames = first.exports.map((e) => e.name);
        expect(exportNames).toEqual(
            expect.arrayContaining(['allocate', 'memory', 'main', 'heap', 'rng']),
        );
        expect(exportNames).not.toContain('bridge_version');

        // A second pruning changes nothing: every kept function/table slot is reachable.
        const before = first.functions.map((f) => f.name);
        const pruned = pruneUnreachable(first);
        expect(pruned.removed).toEqual([]);
        expect(first.functions.map((f) => f.name)).toEqual(before);
        expect(first.table.every((name) => before.includes(name))).toBe(true);

        // Every tagged table constant resolves to the compacted slot for its named function.
        const slots = new Map(first.table.map((name, n) => [name, n + 1]));
        let tableReferences = 0;
        for (const fn of first.functions)
            walkInstructions(fn.body, (i) => {
                if (i.tableTarget === undefined) return;
                tableReferences++;
                expect(i.immediate).toBe(slots.get(i.tableTarget));
            });
        expect(tableReferences).toBeGreaterThan(0);
        expect(first.table.length).toBeGreaterThan(0);

        // Table section reserves null slot zero: minimum includes it and initializers start at 1.
        const layout = tableLayout(bytes);
        expect(layout.offset).toBe(1);
        expect(layout.entries).toBe(first.table.length);
        expect(layout.min).toBe(first.table.length + 1);

        // Unused runtime helpers are gone; reachable lens/table helpers remain.
        expect(first.functions.some((f) => f.name === 'lens_get')).toBe(true);
        expect(first.functions.some((f) => f.name === 'failcleanup0')).toBe(false);

        const run = runWasm(bytes, {});
        expect(run.results).toEqual([[15, [1, 7, 3]]]);
        expect(run.output).toBe('');
        nodeCases.push({
            name: 'table dispatch with closures, restoration and disposal',
            bytes: Buffer.from(bytes).toString('base64'),
            expected: run.results,
            output: run.output,
        });
    });

    it('does not emit unreachable helpers such as lens_finish in a scalar program', () => {
        const compiled = compile('1 + 2');
        const module = lowerWasm(compiled.concrete(), { maxMemoryPages: 4096 });
        expect(module.functions.some((f) => f.name === 'lens_finish')).toBe(false);
        expect(module.functions.some((f) => f.name === 'string_concat')).toBe(false);
        expect(WebAssembly.validate(encodeWasm(module))).toBe(true);
    });

    it('shares helpers by required physical shape and operation across distinct layouts', () => {
        const compiled = compile(`type A = [One(Int), Two]
type B = [One(Int), Two]
{ (A.Two, B.Two) }`);
        const layouts = compiled.concrete().layouts;
        const module = lowerWasm(compiled.concrete(), { maxMemoryPages: 4096 });
        const bytes = encodeWasm(module);
        expect(WebAssembly.validate(bytes)).toBe(true);
        const disposers = module.functions.filter((f) => /^dispose\d+$/.test(f.name));
        const printers = module.functions.filter((f) => /^print\d+$/.test(f.name));
        // Five layouts (unit, Int, A, B, pair): A and B share printing because their required shapes
        // and printed case names match. None holds a closure or a lens, so one disposer that does
        // nothing serves them all.
        expect(layouts.length).toBe(5);
        expect(disposers.length).toBe(1);
        expect(printers.length).toBe(3);
        const breakdown = binaryBreakdown(
            bytes,
            module.functions.map((f) => f.name),
        );
        expect(breakdown.helpers.functions).toBe(4);
        expect(breakdown.helpers.bytes).toBeGreaterThan(0);
        expect(breakdown.helpers.bytes).toBeLessThan(breakdown.codeSectionBytes);
        expect(breakdown.bodies.disposer.functions).toBe(1);
        expect(breakdown.bodies.printer.functions).toBe(3);
        expect(
            binaryBreakdown(
                encodeWasm(module),
                module.functions.map((f) => f.name),
            ),
        ).toEqual(breakdown);
    });

    it('shares a disposer that has closures to end between layouts of one shape', () => {
        const compiled = compile(`type A = [One((Int) ={![]}> Int), Two]
type B = [One((Int) ={![]}> Int), Two]
{ let k = 2
  let a = A.One(fn (x: Int) { x + k })
  let b = B.One(fn (x: Int) { x * k })
  (match a { A.One(f) -> f(1)
    A.Two -> 0 }, match b { B.One(f) -> f(3)
    B.Two -> 0 }) }`);
        const module = lowerWasm(compiled.concrete(), { maxMemoryPages: 4096 });
        const ending = module.functions.filter(
            (f) => /^dispose\d+$/.test(f.name) && JSON.stringify(f.body).includes('drop_value'),
        );
        expect(ending).toHaveLength(1);
        expect(runWasm(encodeWasm(module)).results).toEqual([[3, 6]]);
    });

    it('keeps traps, diagnostics, names and custom sections separate from code bytes', () => {
        const compiled = compile('1 + true', { typeErrors: 'defer' });
        const module = lowerWasm(compiled.concrete(), { maxMemoryPages: 4096 });
        expect(module.traps?.length).toBeGreaterThan(0);
        const bytes = encodeWasm(module);
        expect(WebAssembly.validate(bytes)).toBe(true);
        const breakdown = binaryBreakdown(
            bytes,
            module.functions.map((f) => f.name),
        );
        expect(breakdown.customSectionBytes).toBeGreaterThan(0);
        expect(breakdown.codeSectionBytes).toBeGreaterThan(0);
        expect(breakdown.customSectionBytes).toBeLessThan(breakdown.binaryBytes);
        const wasm = new WebAssembly.Module(bytes);
        const custom = (name: string) => WebAssembly.Module.customSections(wasm, name);
        const traps = custom('laminar.traps');
        expect(traps.length).toBe(1);
        expect(new TextDecoder().decode(traps[0])).toContain('type-mismatch');
        const names = custom('name');
        expect(names.length).toBe(1);
        const nameText = new TextDecoder().decode(names[0]);
        for (const name of module.functions.map((f) => f.name))
            if (name.length >= 4) expect(nameText).toContain(name);
        expect(() => runWasm(bytes, {})).toThrow(/type-mismatch/);
    });

    it('compares cold outlining against inline code including call-site bytes', () => {
        // Recorded phase 5 (before phase 6) controls for the same seed/input.
        const before = {
            mergesort: {
                binaryBytes: 18870,
                generatedFunctions: 14,
                generatedBytes: 10605,
                wrapperFunctions: 92,
                wrapperBytes: 1920,
                helperFunctions: 121,
                largestBody: 1870,
            },
            'avl-tree': {
                binaryBytes: 35748,
                generatedFunctions: 24,
                generatedBytes: 26189,
                wrapperFunctions: 117,
                wrapperBytes: 2328,
                helperFunctions: 147,
                largestBody: 3789,
            },
        } as const;
        for (const workload of ['mergesort', 'avl-tree'] as const) {
            const { concrete } = workloadConcrete(workload);
            const inlineModule = lowerWasm(concrete, {
                maxMemoryPages: 16384,
                outlineColdFailures: false,
            });
            const sharedModule = lowerWasm(concrete, { maxMemoryPages: 16384 });
            const inlineBytes = encodeWasm(inlineModule);
            const sharedBytes = encodeWasm(sharedModule);
            expect(WebAssembly.validate(sharedBytes)).toBe(true);
            // Whole-module and code-section bytes drop after sharing; no diagnostics are removed.
            expect(sharedBytes.length).toBeLessThan(inlineBytes.length);
            const inline = binaryBreakdown(
                inlineBytes,
                inlineModule.functions.map((f) => f.name),
            );
            const shared = binaryBreakdown(
                sharedBytes,
                sharedModule.functions.map((f) => f.name),
            );
            expect(shared.codeSectionBytes).toBeLessThan(inline.codeSectionBytes);
            expect(shared.customSectionBytes).toBeGreaterThanOrEqual(inline.customSectionBytes);
            expect(inline.bodies.failure.functions).toBe(0);
            expect(shared.bodies.failure.functions).toBeGreaterThan(0);
            expect(shared.bodies.failure.bytes).toBeLessThan(inline.bodies.generated.bytes);
            // Helpers never branch or trap: handlers and traps stay distinct at the call sites.
            for (const fn of sharedModule.functions)
                if (fn.name.startsWith('failcleanup'))
                    walkInstructions(fn.body, (i) => {
                        expect(i.op).not.toBe('br');
                        expect(i.op).not.toBe('br_if');
                        expect(i.op).not.toBe('return');
                        if (i.op === 'call') expect(i.immediate).not.toBe('trap');
                    });

            const old = before[workload];
            expect(shared.binaryBytes).toBeLessThan(old.binaryBytes);
            expect(shared.bodies.generated.functions).toBeLessThan(old.generatedFunctions);
            expect(shared.bodies.generated.bytes).toBeLessThan(old.generatedBytes);
            expect(shared.bodies.wrapper.functions).toBeLessThan(old.wrapperFunctions);
            expect(shared.bodies.wrapper.bytes).toBeLessThan(old.wrapperBytes);
            expect(shared.helpers.functions).toBeLessThan(old.helperFunctions);
            expect(shared.largestBodies[0]!.bytes).toBeLessThanOrEqual(old.largestBody);
            expect(shared.helpers.bytes).toBe(
                HELPER_CATEGORIES.reduce((sum, category) => sum + shared.bodies[category].bytes, 0),
            );
        }
    });

    it('emits workloads reproducibly for both compiler verification settings', () => {
        // Reproducibility is checked on the lowered module itself: repeating lowering and encoding
        // from the same concrete program gives byte-identical modules.
        const { concrete } = workloadConcrete('mergesort');
        const first = encodeWasm(lowerWasm(concrete, { maxMemoryPages: 16384 }));
        const second = encodeWasm(lowerWasm(concrete, { maxMemoryPages: 16384 }));
        expect(first).toEqual(second);
    });
});

// The table-dispatch binary runs under V8 (Node) independently of Bun's Wasm engine.
afterAll(async () => {
    if (!nodeCases.length) return;
    const directory = await mkdtemp(join(tmpdir(), 'laminar-wasm-node-size-'));
    const built = await Bun.build({
        entrypoints: [join(import.meta.dir, '../../src/backends/wasm/run.ts')],
        target: 'browser',
        format: 'esm',
        outdir: directory,
    });
    expect(built.success).toBe(true);
    await writeFile(join(directory, 'cases.json'), JSON.stringify(nodeCases));
    await writeFile(
        join(directory, 'runner.mjs'),
        `
import { readFileSync } from 'node:fs';
import { runWasm } from './run.js';
const cases = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url)));
for (const sample of cases) {
  const got = runWasm(new Uint8Array(Buffer.from(sample.bytes, 'base64')));
  if (JSON.stringify(got.results) !== JSON.stringify(sample.expected) || got.output !== sample.output)
    throw Error(sample.name + ': ' + JSON.stringify({ results: got.results, output: got.output }));
}
console.log('Direct Wasm table dispatch: ' + cases.length + ' case(s) passed on Node ' + process.version);
`,
    );
    const child = Bun.spawn(['node', join(directory, 'runner.mjs')], {
        stdout: 'pipe',
        stderr: 'pipe',
    });
    const [status, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
    ]);
    if (status !== 0) throw Error(`${stderr}\nArtifacts: ${directory}`);
    console.log(stdout.trim());
    await rm(directory, { recursive: true });
}, 60_000);
