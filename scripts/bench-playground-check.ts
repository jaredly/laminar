// Benchmarks one playground check of `examples/platforms/hello-cli/draw.lm`, the document the
// playground perf plan tracks. Runs `checkPlaygroundSource` N times in one process, discards the
// first (cold) run, and reports the median of the rest plus how many definitions were elaborated
// per check. `bun run bench:playground` runs it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import '../web/bundled-platform-files.ts';
import { checkPlaygroundSource } from '../web/platform.ts';
import { ElaborationBuilder } from '../src/frontend/elaborated.ts';

const runs = 6;
const documentPath = '/playground/platforms/hello-cli/draw.lm';
const source = readFileSync(
    join(import.meta.dir, '../examples/platforms/hello-cli/draw.lm'),
    'utf8',
);

/**
 * Counts `ElaborationBuilder.finish` calls while `run` executes. Each call elaborates one
 * definition, including those performed by the requirement probe, so this is the work a check does.
 * Patches the prototype only for the duration of the call.
 */
function countElaborations<T>(run: () => T): { value: T; elaborations: number } {
    const original = ElaborationBuilder.prototype.finish;
    let elaborations = 0;
    ElaborationBuilder.prototype.finish = function (this: ElaborationBuilder, ...args) {
        elaborations++;
        return (original as (...a: unknown[]) => unknown).apply(this, args) as ReturnType<
            typeof original
        >;
    } as typeof original;
    try {
        return { value: run(), elaborations };
    } finally {
        ElaborationBuilder.prototype.finish = original;
    }
}

const times: number[] = [];
let elaborations = 0;
for (let i = 0; i < runs; i++) {
    const start = performance.now();
    const counted = countElaborations(() =>
        checkPlaygroundSource(source, { path: documentPath, typeErrors: 'strict' }),
    );
    const elapsed = performance.now() - start;
    if (counted.value.diagnostics.length)
        throw new Error(`draw.lm has ${counted.value.diagnostics.length} diagnostics`);
    elaborations = counted.elaborations;
    if (i > 0) times.push(elapsed);
}

const sorted = [...times].sort((a, b) => a - b);
const mid = sorted.length >> 1;
const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
console.log(`draw.lm playground check: ${runs} runs, first discarded`);
console.log(`median ms: ${median.toFixed(0)}`);
console.log(`samples ms: ${times.map((t) => t.toFixed(0)).join(', ')}`);
console.log(`elaborations per check: ${elaborations}`);
