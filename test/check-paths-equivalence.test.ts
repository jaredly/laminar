// Characterization of the checking pipelines (graph-first-checking plan, phases 1, 2 and 4).
//
// Phases 1 and 2 ran every corpus program through the old single-file path (`analyze` directly)
// and through a one-unit graph (`analyzeProgram`), and made the two agree after normalizing
// the identity spelling (`unit/...` against `module/<source>/...`) and the graph's extra
// metadata. Phase 4 made `checkSourceWithItems` the graph path, so there is one path left. The
// single-file results are kept as `check-paths-equivalence.recorded.json`: for each program, the
// outcome and a hash of each facet (diagnostics, items, provenance, typed program), taken from
// the single-file path just before it was removed and normalized as below. Platform-header
// examples are recorded from the graph loader, whose result replaced the single-file gate's.
// Regenerate deliberately with `RECORD_CHECK_PATHS=1 bun test ./test/check-paths-equivalence.test.ts`
// and inspect what changed.
//
// `checkTests` is still the single-file loop until phase 5; its results are compared with
// `checkProgramTests` here, and a header example's tests are a known difference until then.
//
// REPL latency baseline (phase 1, before any change): `checkSourceWithItems` over
// examples/1-plain-fns.lm x50 took 354 ms (median of three 50-call batches after one warm-up;
// the batches were 432, 354 and 298 ms), i.e. about 7.1 ms per call. Phase 4 (one path, through
// the graph) measured 229 to 235 ms against 222 to 224 ms for the commit before it, alternating,
// median of five batches (the machine was quieter than for the baseline).
//
// Run: bun test ./test/check-paths-equivalence.test.ts
import { describe, expect, it } from 'bun:test';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
    checkSourceWithItems,
    checkTests,
    programSource,
    withPlatform,
    type SourceOptions,
} from '../src/frontend.ts';
import { checkProgramTests } from '../src/modules.ts';
import { CompileError } from '../src/core/errors.ts';
import { testPlatformSelection } from './platforms/test-platform.ts';

type Facet = 'tests';

type Reasons = Partial<Record<Facet, string>>;

const HEADER =
    'the `app { ... }` platform header: `checkTests` still parses with the single-file gate, which reports import-loader-required for it, while the graph loader reports platform/header-context and then an invalid-import-path for each `pf.X` import it cannot resolve. Both reject. The loader result is the one that survives; phase 5 routes `checkTests` through it, so there is nothing to unify.';

/**
 * Each known difference, by corpus case and facet, with why it exists. Only the single-file
 * gate's own handling of a platform header is left, in `checkTests`, until phase 5.
 */
const KNOWN_DIFFERENCES: Record<string, Reasons> = {};

// Examples that are platform applications: the single-file path never accepts their header.
const headerExamples = [
    'errors',
    'flow',
    'guess-my-number',
    'mandelbrot',
    'mandelbrot-pure',
    'server',
    'server-bounded',
    'server-pool',
    'server-workers',
    'snake',
    'tic-tac-toe',
    'tic-tac-toe-pure',
];
for (const file of headerExamples)
    KNOWN_DIFFERENCES[`examples/${file}.lm`] = {
        tests: HEADER,
    };

/**
 * Phase 2 decision: definition identity. The graph scheme won (`module/<source>/definition/...`
 * for definitions, `module/<source>/...` for the rest, `@<source>@Name` for declared types, with
 * `source` the default source id). The recorded results predate it and spell the single-file
 * path's `unit/...` and bare names, so the graph spelling is mapped onto that one, in program
 * text and in item and provenance ids. Printed item types are not mapped: a declared type must
 * still print as its authored name.
 */
function unifyIdentity<T>(value: T): T {
    const mapped = (text: string) =>
        text
            .replaceAll('module/source/definition/%40source%40', 'unit/definition/')
            .replaceAll('module/source/', 'unit/')
            .replaceAll('@source@', '');
    const walk = (v: unknown): unknown => {
        if (typeof v === 'string') return mapped(v);
        if (Array.isArray(v)) return v.map(walk);
        if (v instanceof Map) return new Map([...v].map(([k, x]) => [walk(k), walk(x)]));
        if (v && typeof v === 'object')
            return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
        return v;
    };
    return walk(value) as T;
}

/** Item ids and provenance are identities; the rest of an item is what a reader sees. */
const unifyItems = (items: readonly any[] | undefined) =>
    items?.map((item) => (item.id === undefined ? item : { ...item, id: unifyIdentity(item.id) }));

/**
 * Phase 2 decision: the graph path's program envelope is a superset of the single-file one, and
 * the extra metadata is kept: `displayName` on bindings, `sourceId` on origins, an (empty)
 * `hostedDeclarations`, and a test result's `source` and `sources`. The comparison drops those
 * keys so that it still sees every other difference. `ints` is not among them: both paths set
 * it only when the file or the caller declared it.
 */
function withoutGraphMetadata<T>(value: T): T {
    const walk = (v: unknown): unknown => {
        if (Array.isArray(v)) return v.map(walk);
        if (v instanceof Map) return new Map([...v].map(([k, x]) => [k, walk(x)]));
        if (v && typeof v === 'object')
            return Object.fromEntries(
                Object.entries(v)
                    .filter(
                        ([k, x]) =>
                            k !== 'displayName' &&
                            k !== 'sourceId' &&
                            k !== 'source' &&
                            k !== 'sources' &&
                            !(k === 'hostedDeclarations' && Array.isArray(x) && x.length === 0),
                    )
                    .map(([k, x]) => [k, walk(x)]),
            );
        return v;
    };
    return walk(value) as T;
}

/** What is compared of a program: its text with the identity scheme and graph metadata unified. */
const comparableProgram = (program: unknown) => withoutGraphMetadata(unifyIdentity(program));

type Outcome = {
    outcome: string;
    diagnostics?: unknown;
    items?: unknown;
    provenance?: unknown;
    program?: unknown;
    tests?: unknown;
};

type Case = {
    name: string;
    source: string;
    options?: SourceOptions;
};

/** Sorted-key JSON, with Map order kept (it can be meaningful) and bigints made explicit. */
function canon(value: unknown): unknown {
    if (value instanceof Map) return { __Map: [...value].map(([k, v]) => [canon(k), canon(v)]) };
    if (value instanceof Set) return { __Set: [...value].map(canon) };
    if (Array.isArray(value)) return value.map(canon);
    if (typeof value === 'bigint') return `${value}n`;
    if (typeof value === 'function') return '[function]';
    if (value && typeof value === 'object')
        return Object.fromEntries(
            Object.keys(value)
                .sort()
                .map((key) => [key, canon((value as Record<string, unknown>)[key])]),
        );
    return value;
}
const stable = (value: unknown) => JSON.stringify(canon(value), null, 1);

/** Diagnostics compared by code, stage, message and spans; sourceId is not compared. */
function normalizeDiagnostics(list: readonly any[]) {
    return list.map((d) => ({
        stage: d.stage,
        code: d.code,
        message: d.message,
        primary: d.primary ? { span: d.primary.span, label: d.primary.label } : null,
        related: (d.related ?? []).map((r: any) => ({ span: r.span, label: r.label })),
    }));
}

function attempt(run: () => Outcome): Outcome {
    try {
        return run();
    } catch (error) {
        if (error instanceof CompileError)
            return {
                outcome: `error ${error.code}`,
                diagnostics: normalizeDiagnostics(error.diagnostics),
            };
        return { outcome: `thrown ${String(error)}` };
    }
}

/** What `checkSourceWithItems` makes of a source: the outcome and each facet that is recorded. */
function check(source: string, options: SourceOptions = {}): Outcome {
    return attempt(() => {
        const r = checkSourceWithItems(source, { ...options, platform: testPlatformSelection() });
        return {
            outcome: 'ok',
            diagnostics: normalizeDiagnostics(r.diagnostics),
            items: r.items,
            provenance: { throws: r.throwProvenance, effects: r.effectProvenance },
            program: r.program,
        };
    });
}

/** The recorded form of an outcome: readable outcome, then a hash of each facet. */
const hash = (value: unknown) =>
    new Bun.CryptoHasher('sha256')
        .update(String(stable(value)))
        .digest('hex')
        .slice(0, 16);
const recordedForm = (o: Outcome) => ({
    outcome: o.outcome,
    diagnostics: hash(o.diagnostics),
    items: hash(unifyItems(o.items as any[])),
    provenance: hash(unifyIdentity(o.provenance)),
    program: hash(comparableProgram(o.program)),
});

function singleTests(source: string, options: SourceOptions = {}): Outcome {
    return attempt(() => {
        const results = checkTests(source, { ...options, platform: testPlatformSelection() });
        return { outcome: 'ok', tests: results };
    });
}

function graphTests(source: string, options: SourceOptions = {}): Outcome {
    return attempt(() => {
        const resolved = withPlatform(
            { ...options, platform: testPlatformSelection() },
            'test checking',
        );
        const results = checkProgramTests(programSource(source, resolved), resolved);
        return { outcome: 'ok', tests: results };
    });
}

const examplesDirectory = fileURLToPath(new URL('../examples/', import.meta.url));
const exampleCases: Case[] = readdirSync(examplesDirectory)
    .filter((file) => file.endsWith('.lm'))
    .sort()
    .map((file) => ({
        name: `examples/${file}`,
        source: readFileSync(examplesDirectory + file, 'utf8'),
    }));

const snippetCases: Case[] = [
    { name: 'type error', source: 'fn f(x) { x + "a" }\nf(1)' },
    {
        name: 'deferred errors',
        source: 'fn broke() { missing }\nfn fine(x) { x + 1 }\nfine(1)',
        options: { typeErrors: 'defer' },
    },
    {
        name: 'tests',
        source: 'fn add(a, b) { a + b }\ntest "adds" { add(1, 2)\n () }\ntest "more" { add(2, 2)\n () }',
    },
    {
        name: 'tests with a failing test body, deferred',
        source: 'fn add(a, b) { a + b }\ntest "broken" { 1 + true }\ntest "fine" { add(1, 2) }',
        options: { typeErrors: 'defer' },
    },
    {
        name: 'rejects',
        source: 'fn f(x) { x }\nrejects "type-mismatch" {\n    fn other() { 1 + true }\n}',
    },
    {
        name: 'rejects, deferred',
        source: 'fn bad() { missing }\ntest "unrelated" { () }\nrejects "type-mismatch" {\n    fn other() { 1 + true }\n}',
        options: { typeErrors: 'defer' },
    },
    {
        name: 'mut parameter, dual pragma',
        source: '// laminar: dual\nfn inc(~x) {\n    x := x + 1\n}\n{\n    let mut x = 2\n    inc(~x)\n    x\n}',
    },
    {
        name: 'mut parameter, pure mode',
        source: 'fn inc(~x) {\n    x := x + 1\n}\ninc(1)',
    },
    {
        name: 'mut parameter, dual mode option',
        source: 'fn bump(~x) {\n    x := x + 1\n}\n{\n    let mut x = 2\n    bump(~x)\n    x\n}',
        options: { mode: 'dual' },
    },
    {
        name: 'mode option against a pragma',
        source: '// laminar: pure\nfn id(x) { x }\nid(1)',
        options: { mode: 'dual' },
    },
    { name: 'pure pragma', source: '// laminar: pure\nfn id(x) { x }\nid(1)' },
    { name: 'dual pragma', source: '// laminar: dual\nfn id(x) { x }\nid(1)' },
    { name: 'ints exact pragma', source: '// laminar: ints exact\nfn f(x) { x + 1 }\nf(1)' },
    { name: 'ints default pragma', source: '// laminar: ints default\nfn f(x) { x + 1 }\nf(1)' },
    { name: 'ints unknown pragma', source: '// laminar: ints bogus\n1' },
    { name: 'ints option', source: 'fn f(x) { x + 1 }\nf(1)', options: { ints: 'exact' } },
    {
        name: 'hosted declaration without authority',
        source: 'hosted op :: (Int) => Int\nfn f(x) { op(x) }',
    },
    { name: 'import without a host', source: 'import Other\nfn f() { 1 }' },
    { name: 'import with alias, without a host', source: 'import ./Other as O\nfn g() { 2 }' },
    { name: 'import of a lowercase path, without a host', source: 'import other\nfn f() { 1 }' },
    { name: 'entry expression', source: 'fn main() { 1 }\nmain()' },
    {
        name: 'declared type in an item and the entry',
        source: 'type Tree := [Leaf(Int), Node(Tree, Tree)]\nfn leaf(n) { Tree.Leaf(n) }\nleaf(1)',
    },
    {
        name: 'argument mismatch in a method call',
        source: 'type T := Int\nimpl T { fn take(T.(n), x: String) { n } }\nfn f(t: T) { t.take(1) }',
    },
    {
        name: 'import with a lowercase alias, without a host',
        source: 'import Other as o\nfn f() { 1 }',
    },
];

const cases: Case[] = [...exampleCases, ...snippetCases];

function testDifferences(single: Outcome, graph: Outcome): Facet[] {
    const facets: Facet[] = [];
    if (single.outcome !== graph.outcome) facets.push('tests');
    else if (stable(comparableProgram(single.tests)) !== stable(comparableProgram(graph.tests)))
        facets.push('tests');
    return facets;
}

const recordedPath = fileURLToPath(
    new URL('./check-paths-equivalence.recorded.json', import.meta.url),
);
const recording = !!process.env.RECORD_CHECK_PATHS;
const recorded: Record<string, ReturnType<typeof recordedForm>> = recording
    ? {}
    : JSON.parse(readFileSync(recordedPath, 'utf8'));

describe('checking one source matches the recorded single-file results', () => {
    for (const testCase of cases) {
        it(testCase.name, () => {
            const now = recordedForm(check(testCase.source, testCase.options));
            if (recording) recorded[testCase.name] = now;
            else expect(now).toEqual(recorded[testCase.name]!);
        });
    }
    if (recording)
        it('writes the recording', () => {
            writeFileSync(recordedPath, JSON.stringify(recorded, null, 2) + '\n');
        });
    it('records exactly the corpus', () => {
        if (!recording)
            expect(Object.keys(recorded).sort()).toEqual(cases.map((c) => c.name).sort());
    });
});

describe('checkTests and checkProgramTests agree, up to the known differences', () => {
    for (const testCase of cases) {
        it(testCase.name, () => {
            // A source with no tests yields `[]` on both.
            const found = testDifferences(
                singleTests(testCase.source, testCase.options),
                graphTests(testCase.source, testCase.options),
            );
            const listed = KNOWN_DIFFERENCES[testCase.name] ?? {};
            for (const reason of Object.values(listed))
                expect(reason, `${testCase.name}: empty reason`).toBeTruthy();
            expect(found.sort()).toEqual(Object.keys(listed).sort() as Facet[]);
        });
    }
});
