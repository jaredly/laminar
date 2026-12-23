/**
 * Phase 1 of docs/plans/ts-benchmark-improvements-plan.md: lower the real benchmark corpus with
 * the benchmark's own platform, so vector-reads.test.ts and measure-vector-reads.ts inspect the
 * same generated code. Keeping this outside the test file lets the explicitly invoked
 * measurement helper import it without registering tests.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { compileTs } from '@/src/compiler.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { MemoryModuleHost } from '@/src/modules.ts';
import { detectTsTarget } from '@/src/backend/host.ts';
import type { TypedProgram } from '@/src/typed-ir/typed-ir.ts';

export type BenchmarkWorkload = 'avl-tree' | 'mergesort';

/**
 * Minimal dual-mode sources for the readers the benchmarks depend on. The test file gives each
 * its hand-derived result; the measurement helper diagnoses the same optimized code.
 */
export const vectorReadSources = {
    avlReaders: `// laminar: dual
fn key(i, mut ~nodes) { let (k, _, _, _) = ~nodes[i]
 dup(~k) }
fn left(i, mut ~nodes) { let (_, l, _, _) = ~nodes[i]
 dup(~l) }
fn right(i, mut ~nodes) { let (_, _, r, _) = ~nodes[i]
 dup(~r) }
fn height(i, mut ~nodes) { if i < 0 then 0 else { let (_, _, _, h) = ~nodes[i]
 dup(~h) } }
{ let mut nodes = Vector.array(4, (0, -1, -1, 1))
  nodes[0] := (10, 1, 2, 3)
  nodes[1] := (4, -1, 3, 2)
  nodes[2] := (20, -1, -1, 1)
  nodes[3] := (7, -1, -1, 1)
  (key(0, ~nodes), left(0, ~nodes), right(0, ~nodes), height(0, ~nodes), height(-1, ~nodes), key(2, ~nodes)) }`,
    pairKey: `// laminar: dual
fn key(mut ~item) { let (k, _) = ~item
 dup(~k) }
{ let mut items = Vector.array(3, (0, 0))
  items[0] := (9, 5)
  items[1] := (3, 8)
  items[2] := (7, 1)
  (key(~items[0]), key(~items[1]), key(~items[2])) }`,
    comparisons: `// laminar: dual
fn key(mut ~item) { let (k, _) = ~item
 dup(~k) }
fn compareBoth(i, j, k, mut ~a) {
  let first = key(~a[i]) <= key(~a[j])
  let second = key(~a[j]) <= key(~a[k])
  (first, second)
}
{ let mut a = Vector.array(3, (0, 0))
  a[0] := (5, 0)
  a[1] := (5, 1)
  a[2] := (2, 2)
  compareBoth(0, 1, 2, ~a) }`,
    loopForwarding: `// laminar: dual
fn key(i, mut ~nodes) { let (k, _, _, _) = ~nodes[i]
 dup(~k) }
fn sumKeys(i, end, acc, mut ~nodes) {
  if i == end then acc else {
    sumKeys(i + 1, end, acc + key(i % 4, ~nodes), ~nodes)
  }
}
{ let mut nodes = Vector.array(4, (0, -1, -1, 1))
  nodes[0] := (10, 1, 2, 3)
  nodes[1] := (4, -1, 3, 2)
  nodes[2] := (20, -1, -1, 1)
  nodes[3] := (7, -1, -1, 1)
  sumKeys(0, 8, 0, ~nodes) }`,
    pairCopy: `// laminar: dual
fn copy(i, end, mut ~a, mut ~scratch) {
  if i == end then () else {
    scratch[i] := dup(~a[i])
    copy(i + 1, end, ~a, ~scratch)
  }
}
{ let mut a = Vector.array(3, (0, 0))
  let mut scratch = Vector.array(3, (0, 0))
  a[0] := (9, 0)
  a[1] := (3, 1)
  a[2] := (7, 2)
  copy(0, 3, ~a, ~scratch)
  (a, scratch) }`,
} as const;

/**
 * A pure read after initialization: the entry constructs and fills a vector, then `exercise`
 * reads it `iterations` times without writing. Compiling it at 0 and N iterations lets the
 * measurement helper subtract setup traffic and see preparation writes caused by reads.
 *
 * The entry constructs `Vector.array` directly rather than receiving a `setup()` call result:
 * Phase 3's eligibility analysis seeds only compiler-created array locals, and a call result is
 * opaque to it. Construction is semantically identical, so this fixture exercises an eligible
 * reader root while measuring the same read loop.
 */
export const pureReadSource = (iterations: number) => `// laminar: dual
fn key(i, mut ~nodes) { let (k, _, _, _) = ~nodes[i]
 dup(~k) }
fn exercise(i, end, acc, mut ~nodes) {
  if i == end then acc else { exercise(i + 1, end, acc + key(i % 4, ~nodes), ~nodes) }
}
{ let mut nodes = Vector.array(4, (0, -1, -1, 1))
  nodes[0] := (10, 1, 2, 3)
  nodes[1] := (4, -1, 3, 2)
  nodes[2] := (20, -1, -1, 1)
  nodes[3] := (7, -1, -1, 1)
  exercise(0, ${iterations}, 0, ~nodes) }`;

/**
 * Phase 4 adversarial fixtures. `laterArgumentThrows` evaluates a transparent first argument
 * and then a throwing second argument; `permutedLoans` forwards two lens parameters in swapped
 * positions across a tail call; `opaqueFirstClass` makes the forwarding parameter reachable
 * first-class, so its adapter and preparation must remain.
 */
export const transparentSources = {
    laterArgumentThrows: `// laminar: dual
fn key(i, mut ~nodes) { let (k, _, _, _) = ~nodes[i]
 dup(~k) }
fn first(mut ~nodes, x) { () }
fn run(i, mut ~nodes) { let _ = first(~nodes, key(i, ~nodes))
  0 }
{ let mut nodes = Vector.array(1, (5, -1, -1, 1))
  try { run(7, ~nodes) } catch { IndexOutOfBounds({index, length}) -> index * 100 + length } }`,
    permutedLoans: `// laminar: dual
fn key(i, mut ~nodes) { let (k, _, _, _) = ~nodes[i]
 dup(~k) }
fn swappass(i, end, acc, mut ~a, mut ~b) {
  if i == end then acc else { swappass(i + 1, end, acc + key(0, ~a), ~b, ~a) }
}
{ let mut a = Vector.array(1, (10, -1, -1, 1))
  let mut b = Vector.array(1, (20, -1, -1, 1))
  swappass(0, 4, 0, ~a, ~b) }`,
    opaqueFirstClass: `// laminar: dual
fn key(i, mut ~nodes) { let (k, _) = ~nodes[i]
 dup(~k) }
fn forward(i, mut ~nodes) { key(i, ~nodes) }
{ let mut nodes = Vector.array(1, (5, 1))
  let f = forward
  (nodes, f) }`,
    // A tuple read makes the identity preparation observable: materialization rebuilds the
    // value, so the adapter and preparation must remain even though the callee only writes.
    tupleForward: `// laminar: dual
fn bump(mut ~pair) { let (a, b) = ~pair
 a := a + 1
 () }
fn caller(mut ~pair) { bump(~pair) }
{ let mut pair = (1, 2)
  caller(~pair)
  pair }`,
} as const;

export const benchmarkRoot = resolve(import.meta.dir, '../../bench/algorithms');

/** The corpus source exactly as bench/algorithms/build.ts assembles it, before the entry wrapper. */
export function benchmarkSource(workload: BenchmarkWorkload): string {
    return (
        readFileSync(join(benchmarkRoot, 'laminar/io.lm'), 'utf8') +
        '\n' +
        readFileSync(join(benchmarkRoot, `laminar/${workload}.lm`), 'utf8')
    );
}

/** Check and assemble a workload against the benchmark platform, as the runner does for ts-node. */
export function prepareBenchmark(workload: BenchmarkWorkload): TypedProgram {
    const platformRoot = join(benchmarkRoot, 'platform');
    const platformText = (name: string) => readFileSync(join(platformRoot, name), 'utf8');
    const contractPath = join(platformRoot, 'platform.lm');
    const configPath = join(platformRoot, 'platform.json');
    const applicationPath = join(benchmarkRoot, 'laminar', `${workload}.lm`);
    const host = new MemoryModuleHost({
        [contractPath]: platformText('platform.lm'),
        [configPath]: platformText('platform.json'),
        [join(platformRoot, 'Console.lm')]: platformText('Console.lm'),
    });
    return preparePlatformProject({
        root: {
            id: applicationPath,
            path: applicationPath,
            text: checkedEntry(benchmarkSource(workload)),
        },
        contract: { id: contractPath, path: contractPath, text: platformText('platform.lm') },
        config: { id: configPath, path: configPath, text: platformText('platform.json') },
        host,
        profile: 'ts-node',
        target: detectTsTarget(),
        typeErrors: 'strict',
    }).program;
}

/** Generated standalone TypeScript for a real workload. */
export function lowerBenchmark(workload: BenchmarkWorkload) {
    return compileTs(prepareBenchmark(workload));
}

/** The emitted body of one generated function, from its declaration to the next one. */
export function benchmarkFunctionBody(code: string, name: string): string {
    const start = code.indexOf(`function ${name}`);
    if (start < 0) throw Error(`Missing ${name} in generated benchmark code`);
    const next = code.indexOf('\nfunction ', start + 1);
    return code.slice(start, next < 0 ? undefined : next);
}
