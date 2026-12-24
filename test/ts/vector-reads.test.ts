// Phases 1 and 3 of docs/plans/ts-benchmark-improvements-plan.md. These fixtures describe the
// vector field reads the AVL tree and mergesort benchmarks depend on. Phase 1 locked down
// observable semantics; Phase 3 additionally asserts that eligible readers emit one checked
// element read with no element lens, field adapter, tuple reconstruction or write-back, while
// ineligible readers keep the generic body. Adapter traffic is counted by
// test/ts/measure-vector-reads.ts; timings never participate in pass/fail here.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { checkedEntry, successfulValue } from '@/src/entry-boundary.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { buildTs } from '@/src/backends/ts/build.ts';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import { gate } from './phase6-gate.ts';
import {
    benchmarkFunctionBody,
    lowerBenchmark,
    pureReadSource,
    transparentSources,
    vectorReadSources,
    type BenchmarkWorkload,
} from './vector-read-bench.ts';

setDefaultTimeout(180_000);

const dual = (source: string) => checkSource(source);

const functionBody = (code: string, name: string): string => {
    const starts = [`function ${name}`, `function* ${name}`]
        .map((signature) => code.indexOf(signature))
        .filter((start) => start >= 0);
    if (!starts.length) throw Error(`Missing ${name} in emitted code`);
    const start = Math.min(...starts);
    const next = code.indexOf('\nfunction ', start + 1);
    return code.slice(start, next < 0 ? undefined : next);
};

const lowered = (source: string, options: Parameters<typeof lowerTs>[1] = {}) =>
    lowerTs(dual(checkedEntry(source)), options).code;

type Fixture = { name: string; source: string; expected: unknown; functions: string[] };

// Four readers over a vector of `(key, left, right, height)` tuples. `height` keeps the
// benchmark's negative-index guard: a null child (-1) has height 0 without reading.
const avlReaders: Fixture = {
    name: 'AVL key, left, right and guarded height readers',
    source: vectorReadSources.avlReaders,
    expected: [10, 1, 2, 3, 0, 20],
    functions: ['key', 'left', 'right', 'height'],
};

// The sort's generic tuple-key helper, called on indexed element borrows.
const pairKey: Fixture = {
    name: 'generic pair-key reader over indexed elements',
    source: vectorReadSources.pairKey,
    expected: [9, 3, 7],
    functions: ['key'],
};

// Two consecutive comparisons of the shape merge uses to choose a run, including equal keys.
const comparisons: Fixture = {
    name: 'two consecutive key comparisons',
    source: vectorReadSources.comparisons,
    expected: [true, false],
    functions: ['key', 'compareBoth'],
};

// A tail-recursive loop forwarding one borrowed vector while reading a fixed vector each pass.
const loopForwarding: Fixture = {
    name: 'loop forwarding one vector',
    source: vectorReadSources.loopForwarding,
    // (10 + 4 + 20 + 7) twice.
    expected: 82,
    functions: ['key', 'sumKeys'],
};

// The merge copy loop: one pair copied from the source vector into a scratch vector.
const pairCopy: Fixture = {
    name: 'pair copied between two vectors',
    source: vectorReadSources.pairCopy,
    expected: [
        [
            [9, 0],
            [3, 1],
            [7, 2],
        ],
        [
            [9, 0],
            [3, 1],
            [7, 2],
        ],
    ],
    functions: ['copy'],
};

// Checked failures from an eligible reader: empty vector, negative index, index == length and a
// valid read. The catch reports the original index and the typed length, so a fast read that
// changed either payload would change the result.
const errorReads = `fn key(i, mut ~nodes) { let (k, _, _, _) = ~nodes[i]
 dup(~k) }
fn outcome(i, mut ~nodes) {
  try { key(i, ~nodes) } catch { IndexOutOfBounds({index, length}) -> index * 100 + length }
}
{ let mut empty = Vector.array(0, (0, -1, -1, 1))
  let mut two = Vector.array(2, (0, -1, -1, 1))
  two[0] := (5, -1, -1, 1)
  two[1] := (9, -1, -1, 1)
  (outcome(0, ~empty), outcome(-1, ~two), outcome(2, ~two), outcome(1, ~two)) }`;

const errorFixture: Fixture = {
    name: 'empty, negative and past-end reads keep their checked payloads',
    source: errorReads,
    expected: [0, -98, 202, 9],
    functions: ['key', 'outcome'],
};

// Two consecutive reads of sibling fields across an update: the second read of `left` observes
// the new storage and `key` stays intact.
const siblingUpdate = `fn key(i, mut ~nodes) { let (k, _, _, _) = ~nodes[i]
 dup(~k) }
fn left(i, mut ~nodes) { let (_, l, _, _) = ~nodes[i]
 dup(~l) }
fn setLeft(i, v, mut ~nodes) { let (_, l, _, _) = ~nodes[i]
 l := dup(v)
 () }
{ let mut nodes = Vector.array(1, (0, -1, -1, 1))
  nodes[0] := (5, -1, -1, 1)
  let firstLeft = left(0, ~nodes)
  let firstKey = key(0, ~nodes)
  setLeft(0, 7, ~nodes)
  let secondLeft = left(0, ~nodes)
  let secondKey = key(0, ~nodes)
  (firstLeft, firstKey, secondLeft, secondKey) }`;

const siblingFixture: Fixture = {
    name: 'two consecutive reads observe a sibling update',
    source: siblingUpdate,
    expected: [-1, 5, 7, 5],
    functions: ['key', 'left'],
};

// The same reader body reached through an injected dependency: no compiler-created array root,
// so it must keep the generic element lens and copy.
const opaqueReader = `fn key(i, mut ~nodes) { let (k, _, _, _) = ~nodes[i]
 dup(~k) }
fn useKey(i, mut ~nodes) { key(i, ~nodes) }
fn run() { let mut v = dup(#nodes)
  useKey(0, ~v) }
{ inject nodes = Vector.array(1, (0, -1, -1, 1))
  run() }`;

const opaqueFixture: Fixture = {
    name: 'an opaque caller keeps the generic reader',
    source: opaqueReader,
    expected: 0,
    functions: ['key'],
};

// A first-class use is not a direct call, so the reader stays generic. It returns a closure,
// so only the emitted body is asserted below; it does not join the evaluator gate.
const firstClassReader = `fn key(i, mut ~nodes) { let (k, _, _, _) = ~nodes[i]
 dup(~k) }
{ let mut nodes = Vector.array(1, (0, -1, -1, 1))
  let f = key
  (key(0, ~nodes), f) }`;

const fixtures = [
    avlReaders,
    pairKey,
    comparisons,
    loopForwarding,
    pairCopy,
    errorFixture,
    siblingFixture,
    opaqueFixture,
];

describe('vector read fixtures match hand-derived semantics', () => {
    for (const fixture of fixtures)
        it(fixture.name, () => {
            const value = successfulValue(
                executeTypedProgram(dual(checkedEntry(fixture.source)), {
                    maxSteps: 20_000_000,
                    seed: 7,
                }),
            );
            expect(value).toEqual(fixture.expected);
        });
});

describe('compiled TypeScript matches the reference evaluator', () => {
    it('runs every fixture in default and exact integers, debug and release', () => {
        gate(
            fixtures.map((fixture) => ({ name: fixture.name, source: fixture.source })),
            'vector-reads',
            [true, false],
        );
    });
});

describe('emission keeps each reader in its own function', () => {
    for (const fixture of fixtures)
        it(fixture.name, () => {
            const code = lowered(fixture.source);
            for (const name of fixture.functions) {
                const body = functionBody(code, name);
                expect(body.length).toBeGreaterThan(0);
            }
        });

    it('keeps the height negative-index guard before any read', () => {
        const body = functionBody(lowered(avlReaders.source), 'height');
        expect(body).toContain('<0');
        expect(body).toContain('return 0');
    });

    it('keeps both comparisons in the merge-shaped reader', () => {
        const body = functionBody(lowered(comparisons.source), 'compareBoth');
        expect(body.match(/scalarOrder\("<=",/g)?.length).toBe(2);
    });
});

describe('eligible readers emit direct checked reads without write-back', () => {
    const generic = ['rt.element', 'rt.borrow', 'rt.copy', '.replace('];

    it('reads each AVL field through one checked element read', () => {
        const code = lowered(avlReaders.source);
        for (const name of ['key', 'left', 'right', 'height']) {
            const body = functionBody(code, name);
            expect(body).toContain('rt.readElement');
            for (const absent of generic) expect(body).not.toContain(absent);
        }
        const height = functionBody(code, 'height');
        expect(height.indexOf('<0')).toBeLessThan(height.indexOf('rt.readElement'));
    });

    it('uses the checked scalar read in pair-key, comparison and mergesort keys', () => {
        const bodies = [
            functionBody(lowered(pairKey.source), 'key'),
            functionBody(lowered(comparisons.source), 'key'),
            benchmarkFunctionBody(lowerBenchmark('mergesort').code, 'key'),
        ];
        for (const body of bodies) {
            expect(body).toContain('rt.scalarRead');
            for (const absent of ['rt.borrow', 'rt.copy', '.replace('])
                expect(body).not.toContain(absent);
        }
    });

    it('captures the real AVL readers without adapters', () => {
        const code = lowerBenchmark('avl-tree').code;
        for (const name of ['key', 'left', 'right']) {
            const body = benchmarkFunctionBody(code, name);
            expect(body).toContain('rt.readElement');
            for (const absent of generic) expect(body).not.toContain(absent);
        }
        const height = benchmarkFunctionBody(code, 'height');
        expect(height).toContain('rt.readElement');
        expect(height.indexOf('<0')).toBeLessThan(height.indexOf('rt.readElement'));
        for (const absent of generic) expect(height).not.toContain(absent);
    });

    it('keeps the mergesort run comparison short-circuited', () => {
        const merge = benchmarkFunctionBody(lowerBenchmark('mergesort').code, 'merge');
        expect(merge).toContain('scalarOrder("<="');
        // Both exhausted-run tests remain, so a skipped run is never indexed.
        expect(merge.match(/ >= /g)?.length).toBe(2);
    });

    it('keeps generic bodies for an opaque caller and a first-class use', () => {
        for (const source of [opaqueReader, firstClassReader]) {
            const body = functionBody(lowered(source), 'key');
            expect(body).toContain('rt.element');
            expect(body).toContain('rt.borrow');
            expect(body).not.toContain('rt.readElement');
        }
    });

    it('keeps the generic body in debug, optimization-disabled and suspending builds', () => {
        const modes = [
            lowered(avlReaders.source, { debug: true }),
            lowered(avlReaders.source, { optimization: { optimize: false } }),
            lowered(avlReaders.source, { suspending: true }),
        ];
        for (const code of modes) {
            const body = functionBody(code, 'key');
            expect(body).toContain('rt.element');
            expect(body).not.toContain('rt.readElement');
        }
    });
});

// Count calls from generated code into the public runtime object, exactly as the Phase 1
// measurement helper does. The counted build returns its counters in the program result.
const instrument = (code: string): string => {
    const anchor = 'const rt = createRuntime({debug:false});';
    if (!code.includes(anchor)) throw Error('Missing runtime anchor in generated code');
    return code.replace(
        anchor,
        anchor +
            `
const __counts={borrowEmpty:0,borrowPath:0,element:0,scalarRead:0,copy:0,put:0};
const __rt=rt as any;
const __orig={borrow:__rt.borrow,element:__rt.element,scalarRead:__rt.scalarRead,copy:__rt.copy,put:(Vector.prototype as any).put};
__rt.borrow=(source:any,path:any,...rest:any[])=>{(path&&path.length?__counts.borrowPath++:__counts.borrowEmpty++);return __orig.borrow(source,path,...rest);};
__rt.element=(...args:any[])=>{__counts.element++;return __orig.element(...args);};
__rt.scalarRead=(...args:any[])=>{__counts.scalarRead++;return __orig.scalarRead(...args);};
__rt.copy=(...args:any[])=>{__counts.copy++;return __orig.copy(...args);};
(Vector.prototype as any).put=function(this:any,index:any,value:any){__counts.put++;return __orig.put.call(this,index,value);};
(globalThis as any).__laminarVectorReadCounts=__counts;
`,
    );
};

const countedPureRead = (iterations: number): string => {
    const code = instrument(compileTs(dual(checkedEntry(pureReadSource(iterations)))).code);
    const entry = 'return program();}';
    if (!code.includes(entry)) throw Error('Missing program entry in generated code');
    return code.replace(
        entry,
        'return [program(),(globalThis as any).__laminarVectorReadCounts];}',
    );
};

describe('an eligible pure read performs no writes', () => {
    // `resultProtocol` reports an object as its values in sorted key order.
    const countKeys = [
        'borrowEmpty',
        'borrowPath',
        'copy',
        'element',
        'put',
        'scalarRead',
    ] as const;
    const countsOf = (value: unknown): Record<string, number> =>
        Object.fromEntries(countKeys.map((key, index) => [key, (value as number[])[index]!]));

    it('adds zero Vector.put, element lens and copy calls over setup', () => {
        const iterations = 32;
        const ordinary = compileTs(dual(checkedEntry(pureReadSource(iterations)))).code;
        const build = buildTs([
            { name: 'p3_pure_ordinary', source: ordinary, stdin: '' },
            { name: 'p3_pure_counted', source: countedPureRead(iterations), stdin: '' },
            { name: 'p3_pure_setup', source: countedPureRead(0), stdin: '' },
        ]);
        try {
            const run = (name: string) =>
                build.runs.find(
                    (candidate) => candidate.name === name && candidate.runtime === 'bun',
                )!;
            const outcome = (name: string) => run(name).result as { result: any };
            const ordinaryValue = outcome('p3_pure_ordinary').result;
            const [countedValue, countedCounts] = outcome('p3_pure_counted').result as [
                unknown,
                number[],
            ];
            const counts = countsOf(countedCounts);
            const setup = countsOf(outcome('p3_pure_setup').result[1]);
            expect(countedValue).toEqual(ordinaryValue);
            const delta = Object.fromEntries(
                Object.entries(counts).map(([key, value]) => [key, value - setup[key]!]),
            );
            expect(delta.put).toBe(0);
            expect(delta.element).toBe(0);
            expect(delta.copy).toBe(0);
            // The read itself still happens through the checked scalar path.
            expect(delta.scalarRead).toBeGreaterThan(0);
        } finally {
            build.cleanup();
        }
    });
});

// Capture the real corpus with the benchmark's checked entry and platform. The measurement
// helper imports the same lowering, so structural assertions here describe the code it counts.
describe('real benchmark bodies are capturable', () => {
    const bodies = (workload: BenchmarkWorkload, names: readonly string[]) => {
        const { code } = lowerBenchmark(workload);
        return Object.fromEntries(names.map((name) => [name, benchmarkFunctionBody(code, name)]));
    };

    it('captures the AVL readers with the guarded height', () => {
        const avl = bodies('avl-tree', ['key', 'left', 'right', 'height']);
        for (const [name, body] of Object.entries(avl)) {
            expect([name, body.length > 0]).toEqual([name, true]);
            expect(body).toContain('nodes');
        }
        expect(avl.height).toContain('<0');
    });

    it('captures the sort key, merge and copy loops', () => {
        const sort = bodies('mergesort', ['key', 'merge', 'copyRange']);
        for (const [name, body] of Object.entries(sort)) {
            expect([name, body.length > 0]).toEqual([name, true]);
        }
        expect(sort.key).toContain('item');
        expect(sort.merge).toContain('scratch');
        expect(sort.merge).toContain('scalarOrder("<="');
        expect(sort.copyRange).toContain('scratch');
    });
});

// Phase 4: a direct call over the caller's own lens parameter passes the handle itself. The
// callee must be proven not to finish, consume, capture or return it, and the caller's storage
// must be reachable only through compiler-created handles. Otherwise the adapter stays.
describe('phase 4 transparent call arguments', () => {
    // The counted build returns its counters in the same sorted order as the Phase 1 helper.
    const countsOf = (value: unknown): Record<string, number> =>
        Object.fromEntries(
            (['borrowEmpty', 'borrowPath', 'copy', 'element', 'put', 'scalarRead'] as const).map(
                (key, index) => [key, (value as number[])[index]!],
            ),
        );
    const countAt = (iterations: number): Record<string, number> => {
        const ordinary = compileTs(dual(checkedEntry(pureReadSource(iterations)))).code;
        const build = buildTs([
            { name: `p4_pure_${iterations}_ordinary`, source: ordinary, stdin: '' },
            {
                name: `p4_pure_${iterations}_counted`,
                source: countedPureRead(iterations),
                stdin: '',
            },
        ]);
        try {
            const run = (name: string) =>
                build.runs.find(
                    (candidate) => candidate.name === name && candidate.runtime === 'bun',
                )!;
            const outcome = (name: string) => run(name).result as { result: any };
            const ordinaryValue = outcome(`p4_pure_${iterations}_ordinary`).result;
            const [countedValue, counts] = outcome(`p4_pure_${iterations}_counted`).result as [
                unknown,
                number[],
            ];
            expect(countedValue).toEqual(ordinaryValue);
            return countsOf(counts);
        } finally {
            build.cleanup();
        }
    };

    it('creates no empty-path adapter per forwarded-vector iteration', () => {
        const small = countAt(32);
        const large = countAt(256);
        // Setup traffic cancels; a trusted tail loop adds nothing per pass.
        expect(large.borrowEmpty! - small.borrowEmpty!).toBe(0);
        expect(large.borrowPath! - small.borrowPath!).toBe(0);
        expect(large.element! - small.element!).toBe(0);
        expect(large.copy! - small.copy!).toBe(0);
        expect(large.put! - small.put!).toBe(0);
        expect(large.scalarRead! - small.scalarRead!).toBeGreaterThan(0);
    });

    it('passes the caller handle to AVL readers and setters directly', () => {
        const code = lowerBenchmark('avl-tree').code;
        const update = benchmarkFunctionBody(code, 'update');
        for (const name of ['left', 'right', 'height'])
            expect(update).toMatch(new RegExp(`${name}<[^>]*>\\([^,]+, nodes as unknown as Lens`));
        const insert = benchmarkFunctionBody(code, 'insert');
        expect(insert).toMatch(/key<[^>]*>\([^,]+, nodes as unknown as Lens/);
        expect(insert).toMatch(/insert<[^>]*>\([^,]+, [^,]+, nodes as unknown as Lens/);
        expect(insert).toMatch(/setLeft<[^>]*>\([^,]+, [^,]+, nodes as unknown as Lens/);
        expect(insert).toMatch(/setRight<[^>]*>\([^,]+, [^,]+, nodes as unknown as Lens/);
        expect(insert).toMatch(/balance<[^>]*>\([^,]+, nodes as unknown as Lens/);
        // The owned `mut ~next` parameter is forwarded as its own handle too.
        expect(insert).toContain('next as unknown as Lens');
    });

    it('passes the sort run handles directly and stages tail rebinding', () => {
        const code = lowerBenchmark('mergesort').code;
        for (const name of ['runs', 'passes'])
            expect(benchmarkFunctionBody(code, name)).not.toContain('rt.borrow');
        const merge = benchmarkFunctionBody(code, 'merge');
        // Both tail branches stage the caller handles directly, with no adapter.
        expect(
            merge.match(
                /const tmp_\d+ = a_2 as Lens<unknown,unknown>;const tmp_\d+ = scratch_2 as Lens<unknown,unknown>;/g,
            )?.length,
        ).toBe(2);
        // The four remaining borrows build element lenses for `key(~a[i])` and `scratch[k] := `.
        // The two `dup(~a[i])` read their element directly.
        expect(merge.match(/rt\.borrow/g)?.length).toBe(4);
        expect(merge.match(/rt\.readElement/g)?.length).toBe(2);
        const runs = benchmarkFunctionBody(code, 'runs');
        expect(runs).toContain('merge<');
        expect(runs).toContain('copyRange<');
        expect(benchmarkFunctionBody(code, 'passes')).toContain('runs<');
    });

    it('keeps the loop-forwarding body free of adapters and preparation', () => {
        const body = functionBody(lowered(vectorReadSources.loopForwarding), 'sumKeys');
        expect(body).not.toContain('rt.borrow');
        expect(body).not.toContain('.replace(');
        expect(body).not.toContain('.finish()');
        expect(body).toContain('key<');
        expect(body).toContain('sumKeys<');
    });

    it('keeps preparation for a tuple parameter whose materialization is not inert', () => {
        const source = transparentSources.tupleForward;
        const body = functionBody(lowered(source), 'caller');
        expect(body).toContain('rt.borrow');
        expect(body).toContain('.replace(');
        expect(body).toContain('bump<');
        const value = successfulValue(
            executeTypedProgram(dual(checkedEntry(source)), { maxSteps: 20_000_000, seed: 7 }),
        );
        expect(value).toEqual([2, 2]);
        gate([{ name: 'phase4 tuple forward', source }], 'phase4_tuple_forward', [true, false]);
    });

    it('keeps an opaque incoming lens adapter observable and finishes once', () => {
        const source =
            compileTs(dual(checkedEntry(transparentSources.opaqueFirstClass))).code.replace(
                'export function main(',
                'export function programMain(',
            ) +
            `
let events = '';
export function main() {
    const out = (programMain as any)({});
    let current: any = out.items[0][0];
    const incoming: any = {
        peek: () => current,
        replace(value: any) { events += 'replace;'; const old = current; current = value; return old; },
        finish() { events += 'finish;'; },
    };
    forward(0, incoming);
    incoming.finish();
    return [events, current.items?.[0]?.[0]];
}`;
        const build = buildTs([{ name: 'p4_opaque', source, stdin: '' }]);
        try {
            const run = build.runs.find(
                (candidate) => candidate.name === 'p4_opaque' && candidate.runtime === 'bun',
            )!;
            const [events, key] = (run.result as { result: [string, number] }).result;
            expect(key).toBe(5);
            expect(events).toContain('replace;');
            expect(events.match(/finish;/g)?.length).toBe(1);
        } finally {
            build.cleanup();
        }
    });

    const adversarial = [
        {
            name: 'a later argument throws after a transparent first argument',
            source: transparentSources.laterArgumentThrows,
            expected: 701,
        },
        {
            name: 'tail calls forward permuted loans without early rebinding',
            source: transparentSources.permutedLoans,
            expected: 60,
        },
    ];

    it('preserves checked-error identity and permuted forwarding', () => {
        for (const fixture of adversarial) {
            const value = successfulValue(
                executeTypedProgram(dual(checkedEntry(fixture.source)), {
                    maxSteps: 20_000_000,
                    seed: 7,
                }),
            );
            expect(value).toEqual(fixture.expected);
        }
        gate(
            adversarial.map(({ name, source }) => ({ name, source })),
            'phase4_adversarial',
            [true, false],
        );
    });

    it('keeps the throw fixture cleanup-free at the transparent argument', () => {
        const body = functionBody(lowered(transparentSources.laterArgumentThrows), 'run');
        expect(body).not.toContain('rt.borrow');
        expect(body).not.toContain('.replace(');
        // The throwing second argument still propagates its checked error.
        expect(body).toContain('key<');
        expect(body).toContain('catch');
    });

    it('runs an eligible reader through the type-free JavaScript backend', () => {
        const program = dual(checkedEntry(vectorReadSources.avlReaders));
        const expected = successfulValue(
            executeTypedProgram(program, { maxSteps: 20_000_000, seed: 7 }),
        );
        const compiled = compileTsJavaScript(program);
        const raw = compiled.program.main();
        // The checked entry wraps the program value in its `CorpusReturned` variant.
        const value = Array.isArray(raw) ? raw : (raw as { items: unknown[] }).items[0];
        expect(value).toEqual(expected);
    });
});
