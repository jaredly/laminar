/**
 * Phase 1 measurement helper for docs/plans/ts-benchmark-improvements-plan.md.
 *
 * Explicitly invoked, never by `bun test`:
 *
 *     bun test/ts/measure-vector-reads.ts [results-directory]
 *
 * The default results directory is `test/ts/results/vector-reads-<timestamp>`; it must not
 * already exist. The helper:
 *  - diagnoses the optimized IR the compiler sees (index operations, loans, field paths,
 *    copy-read/scalar-read, releases, unwind uses, calls and concrete argument types);
 *  - counts generated calls into `borrow` (empty and path), `element`, `scalarRead`, `copy`,
 *    `swap` and `Vector.put`, and checks a test-only counted build returns the ordinary values;
 *  - measures a pure read after initialization so preparation writes are visible without
 *    semantic writes;
 *  - records standalone source, runtime prefix, workload body and minified bundle bytes,
 *    compilation time and raw fresh-process samples. Timings are observations only.
 *
 * Both compiler revisions compared by the plan must use the launcher saved in the results
 * directory; it is part of this helper's output.
 */
import { factsOf } from '@/src/optimized-ir/facts.ts';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkSource } from '../backend/checked-source.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { compileTs } from '@/src/compiler.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { runtimeSource } from '@/src/backends/ts/build.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { nestedBlocks, type Instruction, type IRBlock } from '@/src/typed-ir/typed-ir.ts';
import type { SemanticFlow, SemanticType } from '@/src/frontend/elaborated.ts';
import type { OptimizedProgram } from '@/src/optimized-ir/optimized-ir.ts';
import type { TypedProgram } from '@/src/typed-ir/typed-ir.ts';
import { fixtures, input } from '@/bench/algorithms/fixtures.ts';
import {
    benchmarkFunctionBody,
    benchmarkSource,
    prepareBenchmark,
    pureReadSource,
    vectorReadSources,
    type BenchmarkWorkload,
} from './vector-read-bench.ts';

const repoRoot = resolve(import.meta.dir, '../..');
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const short = (id: string) => id.replace(/^.*\//, '');

// Counts only calls generated code makes through the public runtime object; helpers the runtime
// closes over stay uncounted, matching the spike's "calls from generated code" boundary.
const instrument = (code: string): string => {
    const anchor = 'const rt = createRuntime({debug:false});';
    if (!code.includes(anchor)) throw Error(`Missing runtime anchor in generated code`);
    return code.replace(
        anchor,
        anchor +
            `
const __vectorReadCounts={borrowEmpty:0,borrowPath:0,element:0,scalarRead:0,copy:0,swap:0,put:0};
const __vectorReadOriginals={borrow:rt.borrow,element:rt.element,scalarRead:rt.scalarRead,copy:rt.copy,swap:rt.swap,put:Vector.prototype.put};
rt.borrow=(source,path,...rest)=>{(path&&path.length?__vectorReadCounts.borrowPath++:__vectorReadCounts.borrowEmpty++);return __vectorReadOriginals.borrow(source,path,...rest)};
rt.element=(...args)=>{__vectorReadCounts.element++;return __vectorReadOriginals.element(...args)};
rt.scalarRead=(...args)=>{__vectorReadCounts.scalarRead++;return __vectorReadOriginals.scalarRead(...args)};
rt.copy=(...args)=>{__vectorReadCounts.copy++;return __vectorReadOriginals.copy(...args)};
rt.swap=(...args)=>{__vectorReadCounts.swap++;return __vectorReadOriginals.swap(...args)};
Vector.prototype.put=function(index,value){__vectorReadCounts.put++;return __vectorReadOriginals.put.call(this,index,value)};
(globalThis as any).__laminarVectorReadCounts=__vectorReadCounts;
`,
    );
};

const launcher = `
import { readFileSync as __readInput } from 'node:fs';
const __lines=__readInput(0,'utf8').split('\\n');let __cursor=0;
let __stdout='';
const __result=main({stdin:()=>__lines[__cursor++]??'',stdout:(text:string)=>{__stdout+=text}});
console.log('\\u001e'+JSON.stringify({result:{kind:'variant',name:__result.tag,items:resultProtocol(__result.items)},stdout:__stdout,counts:(globalThis as any).__laminarVectorReadCounts}));
`;

const describeType = (t: SemanticType | SemanticFlow | undefined): string => {
    if (!t) return 'unknown';
    switch (t.tag) {
        case 'plain':
            return describeType(t.value) + (t.mode === 'shared' ? '@shared' : '');
        case 'variable':
            return t.rigid ? `'${short(t.id)}` : short(t.id);
        case 'con':
            return t.args.length ? `${t.name}<${t.args.map(describeType).join(', ')}>` : t.name;
        case 'tuple':
            return `(${t.items.map(describeType).join(', ')})`;
        case 'record':
            return `{${t.fields.map((f) => `${f.name}: ${describeType(f.type)}`).join(', ')}}`;
        case 'union':
            return `union ${describeType(t.row)}`;
        case 'fn':
            return `fn(${t.args.map(describeType).join(', ')}) -> ${describeType(t.result)}`;
        case 'needs':
            return `needs ${t.entries.map((e) => `${e.name}: ${describeType(e.type)}`).join(', ')}`;
        case 'flow': {
            const read = describeType(t.read),
                write = describeType(t.write);
            return read === write ? read : `${read} ~> ${write}`;
        }
    }
};

type CleanupStep =
    | { kind: 'drop-place' | 'end'; slot: { place: string; path: readonly (string | number)[] } }
    | { kind: 'release'; loan: string }
    | {
          kind: 'restored';
          slot: { place: string; path: readonly (string | number)[] };
          type: SemanticType;
      }
    | { kind: 'discard'; value: string };
const describeCleanup = (step: CleanupStep) =>
    step.kind === 'release'
        ? { kind: step.kind, loan: short(step.loan) }
        : step.kind === 'discard'
          ? { kind: step.kind, value: short(step.value) }
          : {
                kind: step.kind,
                place: short(step.slot.place),
                path: step.slot.path,
                ...('type' in step ? { type: describeType(step.type) } : {}),
            };

const collectValueTypes = (program: TypedProgram): Map<string, SemanticFlow> => {
    const types = new Map<string, SemanticFlow>();
    const walk = (block: IRBlock) => {
        for (const instruction of block.instructions) {
            if ('out' in instruction) types.set(instruction.out.id, instruction.out.type);
            for (const nested of nestedBlocks(instruction)) walk(nested);
        }
    };
    for (const unit of program.units) {
        walk(unit.entry);
        for (const fn of unit.functions) walk(fn.body);
    }
    return types;
};

type FunctionDiagnostic = ReturnType<typeof diagnose>;
/**
 * What the compiler sees after optimization for one source function: the ordered operations,
 * the index native with its operand types and materialization facts, loans and field paths,
 * copy-read/scalar-read effects, normal and checked-throw releases, unwind uses and direct
 * calls with concrete argument types.
 */
function diagnose(optimized: OptimizedProgram, name: string) {
    const program = optimized.body;
    // Standalone fixtures are `unit/definition/<name>`; platform modules percent-encode the
    // definition as `...%40<name>` within the module path.
    const unit = program.units.find(
        (u) =>
            u.definition === `unit/definition/${name}` ||
            u.definition?.endsWith(`/${name}`) ||
            u.definition?.endsWith(`@${name}`) ||
            u.definition?.endsWith(`%40${name}`),
    );
    const fn = unit?.functions[0];
    if (!unit || !fn) return { name, found: false as const };
    const valueTypes = collectValueTypes(program);
    const facts = new Map(factsOf(optimized).instructions.map((f) => [f.instruction, f] as const));
    const operations: string[] = [];
    const indexReads: {
        index: string;
        vector: string;
        materialization: readonly string[] | null;
        completion: string;
    }[] = [];
    const loans: { operation: string; path: readonly (string | number)[]; permit: string }[] = [];
    const fieldPaths: (string | number)[][] = [];
    const reads: {
        operation: string;
        path: readonly (string | number)[];
        effects: readonly string[] | 'unknown' | null;
        provenance: unknown;
    }[] = [];
    const releases: unknown[] = [];
    const unwind: { operation: string; phase: 'normal' | 'checked-throw'; steps: unknown }[] = [];
    const calls: { operation: string; callee: string; args: string[] }[] = [];
    const walk = (block: IRBlock) => {
        for (const cleanup of block.cleanup) releases.push(describeCleanup(cleanup));
        for (const instruction of block.instructions) {
            const native =
                instruction.op === 'native'
                    ? runtimeDefinition(program, instruction.instance.definition)
                    : undefined;
            operations.push(native ? `${instruction.op}:${native}` : instruction.op);
            if (instruction.op === 'native' && native === 'native/[]') {
                const completion = facts.get(instruction)?.completion;
                indexReads.push({
                    index: describeType(valueTypes.get(instruction.args[0]!)),
                    vector: describeType(valueTypes.get(instruction.args[1]!)),
                    materialization: facts.get(instruction)?.call?.materialization ?? null,
                    completion: typeof completion === 'string' ? completion : 'cleanup',
                });
            }
            if ('slot' in instruction && instruction.slot) {
                if (instruction.slot.path.length) fieldPaths.push([...instruction.slot.path]);
                if (instruction.slot.permit)
                    loans.push({
                        operation: instruction.op,
                        path: instruction.slot.path,
                        permit: short(instruction.slot.permit),
                    });
            }
            if (instruction.op === 'copy-read' || instruction.op === 'scalar-read')
                reads.push({
                    operation: instruction.op,
                    path: instruction.slot.path,
                    effects: facts.get(instruction)?.effects ?? null,
                    provenance: facts.get(instruction)?.provenance,
                });
            if ('unwind' in instruction && instruction.unwind?.length)
                unwind.push({
                    operation: instruction.op,
                    phase: 'normal',
                    steps: instruction.unwind.map(describeCleanup),
                });
            const call = facts.get(instruction)?.call;
            if (call?.checkedThrow.unwind.length)
                unwind.push({
                    operation: instruction.op,
                    phase: 'checked-throw',
                    steps: call.checkedThrow.unwind.map(describeCleanup),
                });
            if (instruction.op === 'call' || instruction.op === 'native')
                calls.push({
                    operation: instruction.op,
                    callee:
                        instruction.op === 'call'
                            ? describeType(valueTypes.get(instruction.callee))
                            : (native ?? 'unknown'),
                    args: instruction.args.map((arg) => describeType(valueTypes.get(arg))),
                });
            for (const nested of nestedBlocks(instruction as Instruction)) walk(nested);
        }
    };
    walk(fn.body);
    return {
        name,
        found: true as const,
        operations,
        indexReads,
        unitLoans: unit.loans.map((loan) => ({
            id: short(loan.id),
            place: short(loan.place),
            path: loan.path,
        })),
        loans,
        fieldPaths,
        reads,
        releases,
        unwind,
        calls,
    };
}

const diagnosticNames: Record<BenchmarkWorkload, string[]> = {
    'avl-tree': ['key', 'left', 'right', 'height', 'update', 'insert', 'audit'],
    mergesort: ['key', 'merge', 'copyRange', 'fill'],
};
const fixtureDiagnostics: { name: string; source: string; functions: string[] }[] = [
    { name: 'avl readers', source: vectorReadSources.avlReaders, functions: ['key', 'height'] },
    { name: 'pair key', source: vectorReadSources.pairKey, functions: ['key'] },
    { name: 'comparisons', source: vectorReadSources.comparisons, functions: ['compareBoth'] },
    { name: 'loop forwarding', source: vectorReadSources.loopForwarding, functions: ['sumKeys'] },
    { name: 'pair copy', source: vectorReadSources.pairCopy, functions: ['copy'] },
];

const git = (...args: string[]) => {
    const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
    return result.status === 0 ? (result.stdout ?? '').trim() : 'unavailable';
};

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const output = resolve(
    process.argv[2] ?? join(import.meta.dir, 'results', `vector-reads-${stamp}`),
);
if (existsSync(output)) throw Error(`Results directory already exists: ${output}`);
mkdirSync(output, { recursive: true });

const write = (name: string, value: string) => writeFileSync(join(output, name), value);
write('launcher.ts', launcher);

const runProgram = (file: string, stdin = '') => {
    const started = performance.now();
    const result = spawnSync(process.execPath, [file], {
        input: stdin,
        encoding: 'utf8',
        timeout: 120_000,
    });
    const wallMs = performance.now() - started;
    if (result.status !== 0)
        throw Error(
            `Program failed (${file}):\n${result.stdout}\n${result.stderr}\nArtifacts: ${output}`,
        );
    const marker = result.stdout.lastIndexOf('\u001e');
    if (marker < 0) throw Error(`No result protocol from ${file}; artifacts: ${output}`);
    const parsed = JSON.parse(result.stdout.slice(marker + 1)) as {
        result: unknown;
        stdout: string;
        counts?: Record<string, number>;
    };
    return { ...parsed, wallMs };
};

const compareCounted = (ordinaryFile: string, countedFile: string, stdin: string) => {
    const ordinary = runProgram(ordinaryFile, stdin);
    const counted = runProgram(countedFile, stdin);
    const same =
        JSON.stringify({ result: ordinary.result, stdout: ordinary.stdout }) ===
        JSON.stringify({ result: counted.result, stdout: counted.stdout });
    if (!same) throw Error(`Counted build changed the result; artifacts: ${output}`);
    if (!counted.counts) throw Error(`Counted build recorded no counts; artifacts: ${output}`);
    return { counts: counted.counts, same: true as const };
};

const corpusFixtures = fixtures([256], 1729);
const fixtureIds: Record<BenchmarkWorkload, string> = {
    'avl-tree': 'avl-tree-sorted-256',
    mergesort: 'sort-random-256',
};
const phase = { phase: 1, plan: 'docs/plans/ts-benchmark-improvements-plan.md' };

const runtime = runtimeSource();
const environment = {
    ...phase,
    generatedAt: new Date().toISOString(),
    compiler: {
        revision: git('rev-parse', 'HEAD'),
        dirty: git('status', '--porcelain') !== '',
        root: repoRoot,
    },
    runtime: {
        bun: Bun.version,
        packageVersion: (
            JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
                version: string;
            }
        ).version,
        sourceBytes: Buffer.byteLength(runtime),
        sourceHash: hash(runtime),
    },
    integerMode: 'default',
    fixtureSeed: 1729,
    fixtureSize: 256,
    resultsDirectory: output,
};

type WorkloadResult = {
    workload: BenchmarkWorkload;
    fixture: { id: string; values: number; batches: number; inputHash: string };
    sourceHash: string;
    compile: { prepareMs: number; compileMs: number };
    bytes: {
        standaloneSource: number;
        runtimePrefix: number;
        workloadBody: number;
        minifiedBundle: number;
    };
    counts: Record<string, number>;
    countedMatchesOrdinary: boolean;
    samplesMs: number[];
    diagnostics: FunctionDiagnostic[];
    emitted: Record<string, string>;
    writeDuringRead: boolean;
};

const workloads: WorkloadResult[] = [];
for (const workload of ['avl-tree', 'mergesort'] as const) {
    const fixture = corpusFixtures.find((f) => f.id === fixtureIds[workload]);
    if (!fixture) throw Error(`Missing corpus fixture ${fixtureIds[workload]}`);
    const stdin = input(fixture, 1);
    const source = benchmarkSource(workload);

    const prepareStart = performance.now();
    const program = prepareBenchmark(workload);
    const prepareMs = performance.now() - prepareStart;
    const compileStart = performance.now();
    const compiled = compileTs(program);
    const compileMs = performance.now() - compileStart;
    if (!compiled.code.startsWith(runtime))
        throw Error(`Compiled ${workload} does not start with the runtime prefix`);
    const prefixBytes = Buffer.byteLength(runtime);
    const standaloneBytes = Buffer.byteLength(compiled.code);

    const ordinaryFile = join(output, `${workload}-ordinary.ts`);
    const countedFile = join(output, `${workload}-counted.ts`);
    for (const [name, text] of Object.entries(compiled.supportFiles)) write(name, text);
    write(`${workload}-ordinary.ts`, compiled.code + launcher);
    write(`${workload}-counted.ts`, instrument(compiled.code) + launcher);
    const { counts, same } = compareCounted(ordinaryFile, countedFile, stdin);

    const samplesMs: number[] = [];
    for (let sample = 0; sample < 5; sample++)
        samplesMs.push(runProgram(ordinaryFile, stdin).wallMs);

    const bundle = await Bun.build({ entrypoints: [ordinaryFile], target: 'bun', minify: true });
    if (!bundle.success || !bundle.outputs[0])
        throw Error(`Minified bundle failed: ${bundle.logs.join('\n')}`);
    const minified = await bundle.outputs[0].text();
    write(`${workload}.min.js`, minified);

    const diagnostics = diagnosticNames[workload].map((name) => diagnose(compiled.optimized, name));
    const emitted = Object.fromEntries(
        diagnosticNames[workload].map((name) => [name, benchmarkFunctionBody(compiled.code, name)]),
    );
    const fieldReader = emitted.key!;
    const writeDuringRead =
        fieldReader.includes('.replace(') && fieldReader.includes('rt.copy(rt.read(');

    const result: WorkloadResult = {
        workload,
        fixture: {
            id: fixture.id,
            values: fixture.values.length,
            batches: 1,
            inputHash: hash(stdin),
        },
        sourceHash: hash(source),
        compile: { prepareMs, compileMs },
        bytes: {
            standaloneSource: standaloneBytes,
            runtimePrefix: prefixBytes,
            workloadBody: standaloneBytes - prefixBytes - 1,
            minifiedBundle: Buffer.byteLength(minified),
        },
        counts,
        countedMatchesOrdinary: same,
        samplesMs,
        diagnostics,
        emitted,
        writeDuringRead,
    };
    workloads.push(result);
    console.log(
        `${workload}: ${JSON.stringify(counts)} bytes=${JSON.stringify(result.bytes)} compileMs=${compileMs.toFixed(1)}`,
    );
    console.log(
        `${workload}: generic key reader writes during read = ${writeDuringRead}; samplesMs=${samplesMs.map((ms) => ms.toFixed(1)).join(',')}`,
    );
}

// Pure read after initialization: compile the same fixture at 0 and 128 iterations. Setup
// traffic cancels, leaving adapter calls and preparation writes caused only by reads.
const pureReadIterations = 128;
const pureRead = (iterations: number) => {
    const compiled = compileTs(checkSource(checkedEntry(pureReadSource(iterations))));
    const ordinaryFile = join(output, `pure-read-${iterations}-ordinary.ts`);
    const countedFile = join(output, `pure-read-${iterations}-counted.ts`);
    for (const [name, text] of Object.entries(compiled.supportFiles)) write(name, text);
    write(`pure-read-${iterations}-ordinary.ts`, compiled.code + launcher);
    write(`pure-read-${iterations}-counted.ts`, instrument(compiled.code) + launcher);
    return {
        compiled,
        ordinaryFile,
        countedFile,
        ...compareCounted(ordinaryFile, countedFile, ''),
    };
};
const pureSetup = pureRead(0);
const pureExercised = pureRead(pureReadIterations);
const readDelta = Object.fromEntries(
    Object.keys(pureExercised.counts).map((key) => [
        key,
        pureExercised.counts[key]! - pureSetup.counts[key]!,
    ]),
);
const pureDiagnostics = ['key', 'exercise'].map((name) =>
    diagnose(pureExercised.compiled.optimized, name),
);
console.log(`pure read after initialization: delta=${JSON.stringify(readDelta)}`);

const fixtureHashInputs = Object.fromEntries(
    Object.entries(vectorReadSources).map(([name, source]) => [name, hash(source)]),
);
const evidence = {
    ...environment,
    fixtures: {
        hashes: {
            ...fixtureHashInputs,
            pureRead0: hash(pureReadSource(0)),
            pureRead128: hash(pureReadSource(pureReadIterations)),
        },
        diagnostics: fixtureDiagnostics.map(({ name, source, functions }) => {
            const compiled = lowerTs(checkSource(checkedEntry(source)));
            return {
                name,
                functions: functions.map((fn) => diagnose(compiled.optimized, fn)),
                emitted: Object.fromEntries(
                    functions.map((fn) => {
                        const start = compiled.code.indexOf(`function ${fn}`);
                        const next = compiled.code.indexOf('\nfunction ', start + 1);
                        return [
                            fn,
                            start < 0
                                ? ''
                                : compiled.code.slice(start, next < 0 ? undefined : next),
                        ];
                    }),
                ),
            };
        }),
    },
    workloads,
    pureRead: {
        iterations: pureReadIterations,
        setupCounts: pureSetup.counts,
        readCounts: pureExercised.counts,
        readDelta,
        readPerformedSemanticWrites: false,
        preparationWritesDuringRead: readDelta.put ?? 0,
        countedMatchesOrdinary: pureExercised.same && pureSetup.same,
        diagnostics: pureDiagnostics,
    },
    exitCheck: {
        currentGenericFieldReaderWritesDuringRead: workloads.some((w) => w.writeDuringRead),
        loweringPath:
            'src/backends/ts/lower.ts:1721-1793 copy-read/scalar-read (lens branch emits adapter.replace(materialize(adapter.peek())) then rt.copy(rt.read(adapter))); element parents are borrowed by slot() at 881-907 and prepared by the call/native argument preparation at 1979-1989 (tail calls at 1524-1536)',
        adapterTraffic: Object.fromEntries(
            workloads.map((w) => [
                w.workload,
                {
                    borrowEmpty: w.counts.borrowEmpty,
                    borrowPath: w.counts.borrowPath,
                    element: w.counts.element,
                    copy: w.counts.copy,
                },
            ]),
        ),
    },
};
write('results.json', JSON.stringify(evidence, null, 2) + '\n');
console.log(`Wrote ${join(output, 'results.json')}`);
