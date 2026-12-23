// Check-scaling benchmark (docs/plans/shared-published-schemes-plan.md, Phase 1): how a cold check
// costs per declaration as a file grows. Run with `bun run bench:check-scaling`,
// optionally followed by the names of the shapes to measure.
//
// Four shapes, each generated as one file and checked through `analyzeProgram` with no cache:
//
//   one-line    `fn f(x) { x + i }`
//   five-line   a function with four `let`s and a result
//   two-case    `type T := [A, B(Int)]`
//   test        a function and a `test` block that calls it, one pair per declaration
//
// Each size is checked `runs` times and the fastest is reported, in milliseconds per declaration
// (a function-and-test pair counts as one declaration). Every generated file must check without
// diagnostics, or the run stops, so the benchmark never times an error path. Run it with
// LAMINAR_VERIFY_IR unset: internal IR checks would be timed too.
import { analyzeProgram } from '../src/module-check.ts';
import { splitOptions } from '../src/check-options.ts';
import { MemoryModuleHost } from '../src/module-graph.ts';
import type { SourceUnit } from '../src/sources.ts';

if (process.env.LAMINAR_VERIFY_IR === '1') throw new Error('unset LAMINAR_VERIFY_IR to benchmark');

const runs = 2;
const allShapes = {
    'one-line': { sizes: [100, 200, 400, 800], make: oneLine },
    'five-line': { sizes: [100, 200, 400, 800], make: fiveLine },
    'two-case': { sizes: [100, 200, 400, 800], make: twoCase },
    test: { sizes: [50, 100, 200], make: functionAndTest },
} as const;
type ShapeName = keyof typeof allShapes;
const wanted = process.argv.slice(2);
for (const name of wanted) if (!(name in allShapes)) throw new Error(`no shape named ${name}`);
const shapes = Object.fromEntries(
    Object.entries(allShapes).filter(([name]) => !wanted.length || wanted.includes(name)),
) as Partial<typeof allShapes>;

function oneLine(n: number): string {
    return Array.from({ length: n }, (_, i) => `fn f${i}(x) { x + ${i} }\n`).join('');
}

function fiveLine(n: number): string {
    return Array.from(
        { length: n },
        (_, i) =>
            `fn g${i}(x) {\n    let a = x + ${i}\n    let b = a * 2\n    let c = b - 1\n    let d = c + a\n    d\n}\n`,
    ).join('');
}

function twoCase(n: number): string {
    return Array.from({ length: n }, (_, i) => `type T${i} := [A${i}, B${i}(Int)]\n`).join('');
}

function functionAndTest(n: number): string {
    return Array.from(
        { length: n },
        (_, i) => `fn h${i}(x) { x + ${i} }\ntest "h${i}" {\n    let y = h${i}(1)\n    ()\n}\n`,
    ).join('');
}

function check(text: string): number {
    const root: SourceUnit = { id: '/app/main.lm', path: '/app/main.lm', text };
    const options = splitOptions({ host: new MemoryModuleHost({}) });
    const start = performance.now();
    const checked = analyzeProgram(root, options);
    const ms = performance.now() - start;
    if (checked.diagnostics.length > 0) {
        throw new Error(
            `generated program has ${checked.diagnostics.length} diagnostics, first: ${checked.diagnostics[0]!.message ?? JSON.stringify(checked.diagnostics[0])}`,
        );
    }
    return ms;
}

const wallStart = performance.now();

// Warm up every shape, so JIT compilation is not charged to the first timed size.
for (const shape of Object.values(shapes)) check(shape.make(50));

const table: Record<string, Record<number, number>> = {};
for (const [name, shape] of Object.entries(shapes) as [
    ShapeName,
    (typeof allShapes)[ShapeName],
][]) {
    table[name] = {};
    for (const n of shape.sizes) {
        const text = shape.make(n);
        let best = Infinity;
        for (let r = 0; r < runs; r++) best = Math.min(best, check(text));
        table[name]![n] = best / n;
    }
}

const sizes = [...new Set(Object.values(shapes).flatMap((s) => s.sizes))].sort((a, b) => a - b);
const header = ['shape', ...sizes.map((n) => String(n))];
console.log('Cold check, ms per declaration (best of ' + runs + ' runs):');
console.log(header.map((h) => h.padStart(12)).join(''));
for (const name of Object.keys(shapes)) {
    const cells = sizes.map((n) => {
        const v = table[name]![n];
        return (v === undefined ? '-' : v.toFixed(2)).padStart(12);
    });
    console.log(name.padStart(12) + cells.join(''));
}
console.log(`wall time ${((performance.now() - wallStart) / 1000).toFixed(1)} s`);
