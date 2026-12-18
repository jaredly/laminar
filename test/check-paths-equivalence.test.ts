// Characterization of the two checking pipelines (graph-first-checking plan, phase 1).
//
// "single" is the current single-file path: `checkSourceWithItems` / `checkTests` in
// `src/frontend.ts` with no host, which calls `analyze` directly. "graph" is a test-only entry
// that routes the same source through `analyzeProgram` on a one-unit graph, and derives items
// and provenance from the root unit the way `describeSourceItems` does. Each corpus program is
// run through both; any facet that differs must be listed in `KNOWN_DIFFERENCES` with a reason,
// and a listed difference that no longer occurs fails the test, so the list stays exact.
//
// REPL latency baseline (phase 1, before any change): `checkSourceWithItems` over
// examples/1-plain-fns.lm x50 takes 354 ms (median of three 50-call batches after one warm-up;
// the batches were 432, 354 and 298 ms), i.e. about 7.1 ms per call.
//
// Run: bun test ./test/check-paths-equivalence.test.ts
import { describe, expect, it } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
    checkSourceWithItems,
    checkTests,
    describeSourceItems,
    programSource,
    withPlatform,
    type SourceOptions,
} from '../src/frontend.ts';
import { analyzeProgram, checkProgramTests, lowerCheckedProgram } from '../src/modules.ts';
import { resolvePolicy } from '../src/frontend/policy.ts';
import { CompileError } from '../src/core/errors.ts';
import { testPlatformSelection } from './platforms/test-platform.ts';

type Facet = 'outcome' | 'diagnostics' | 'items' | 'provenance' | 'program' | 'tests' | 'testKeys';

type Reasons = Partial<Record<Facet, string>>;

const IDENTITY =
    'definition identities: the single-file path names its unit `unit` (`unit/definition/<name>`); the graph path names it from the source (`module/<source>/definition/...`). Same names and types, different identity strings. Phase 2 chooses one.';
const ENVELOPE =
    'program envelope: the graph path lowers `units` with graph-form identities and a `sourceId` on each origin, adds `hostedDeclarations`, and always sets `ints` (`default` when undeclared). The single-file path sets `ints` only when the source declares it and has no `hostedDeclarations`.';
const TEST_ENVELOPE =
    'test results: a graph result carries its `source` and `sources` envelope, which the single-file result does not; its test programs get `ints` the same way ENVELOPE describes.';
const ITEMS_HOST =
    'host-backed checkSourceWithItems returns `items: []` and empty provenance (the `hasProgramHost` branch of src/frontend.ts). The graph probe describes the root unit, so only the host route omits them.';
const HEADER =
    'the `app { ... }` platform header: the single-file parse gate reports import-loader-required, and the graph loader reports platform/header-context (plus invalid-import-path for `pf.X` imports). Both reject; phase 6 deletes the single-file gate.';
const SPAN_IMPORT =
    'import-loader-required span: the single-file gate marks the 6-character `import` keyword; the graph loader marks one character at the item start.';
const MODE_SPAN =
    'mode-mismatch span: the graph loader attaches a primary span (offset 0) to a resolvePolicy error (`mark(rootSource, 0)` in src/module-graph.ts); the single-file path leaves it without a primary span.';
const HOSTED_MESSAGE =
    'wording: the single-file gate says "Effect and hosted declarations require ...", the graph loader says "Hosted declarations require ..."; both use platform/unauthorized-hosted.';
const INTS_MESSAGE =
    'wording: the single-file path says "Unknown integer mode bogus" (frontend declaredInts); the graph loader says "Unknown integer policy \"bogus\"" (module-graph). Both use unknown-ints.';
const LOWERCASE_IMPORT =
    'outcome and code: the graph loader validates the import path before the host check, so a lowercase import with no host is import-path there; the single-file gate reports import-loader-required.';

/**
 * Each known difference, by corpus case and facet, with why it exists. Phase 2 triages these:
 * the list is expected to shrink to empty or to justified entries.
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
        outcome: HEADER,
        diagnostics: HEADER,
        tests: HEADER,
    };

// Checked identically on both paths except for the identity and envelope differences.
for (const name of [
    'examples/1-plain-fns.lm',
    'examples/2-little-lens.lm',
    'examples/bump.lm',
    'examples/deep-update.lm',
    'examples/dual-share.lm',
    'examples/generic.lm',
    'examples/records.lm',
    'pure pragma',
    'dual pragma',
    'ints exact pragma',
    'ints default pragma',
    'entry expression',
    'deferred errors',
    'mut parameter, dual pragma',
    'mut parameter, dual mode option',
])
    KNOWN_DIFFERENCES[name] = { items: IDENTITY, provenance: IDENTITY, program: ENVELOPE };

KNOWN_DIFFERENCES['examples/unions.lm'] = {
    items: IDENTITY,
    provenance: IDENTITY,
    program: `${ENVELOPE} Nominal types are also named differently: the graph path qualifies \`Tree\` with its source (\`@<source>@Tree\`).`,
};
KNOWN_DIFFERENCES['tests'] = {
    items: IDENTITY,
    provenance: IDENTITY,
    program: ENVELOPE,
    tests: ENVELOPE,
    testKeys: TEST_ENVELOPE,
};
KNOWN_DIFFERENCES['tests with a failing test body, deferred'] = {
    items: IDENTITY,
    provenance: IDENTITY,
    program: ENVELOPE,
    tests: ENVELOPE,
    testKeys: TEST_ENVELOPE,
};
KNOWN_DIFFERENCES['rejects'] = {
    items: IDENTITY,
    provenance: IDENTITY,
    program: ENVELOPE,
    testKeys: TEST_ENVELOPE,
};
KNOWN_DIFFERENCES['rejects, deferred'] = {
    program: ENVELOPE,
    tests: ENVELOPE,
    testKeys: TEST_ENVELOPE,
};
KNOWN_DIFFERENCES['ints unknown pragma'] = { diagnostics: INTS_MESSAGE };
KNOWN_DIFFERENCES['ints option'] = { items: ITEMS_HOST, provenance: ITEMS_HOST };
KNOWN_DIFFERENCES['hosted declaration without authority'] = { diagnostics: HOSTED_MESSAGE };
KNOWN_DIFFERENCES['import without a host'] = { diagnostics: SPAN_IMPORT };
KNOWN_DIFFERENCES['import with alias, without a host'] = { diagnostics: SPAN_IMPORT };
KNOWN_DIFFERENCES['import of a lowercase path, without a host'] = {
    outcome: LOWERCASE_IMPORT,
    diagnostics: LOWERCASE_IMPORT,
    tests: LOWERCASE_IMPORT,
};
KNOWN_DIFFERENCES['mode option against a pragma'] = { diagnostics: MODE_SPAN };

type Outcome = {
    outcome: string;
    diagnostics?: unknown;
    items?: unknown;
    provenance?: unknown;
    program?: unknown;
    tests?: unknown;
    testKeys?: unknown;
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

function singleCheck(source: string, options: SourceOptions = {}): Outcome {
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

/** The test-only graph entry: the same source as a one-unit program graph. */
function graphCheck(source: string, options: SourceOptions = {}): Outcome {
    return attempt(() => {
        const resolved = withPlatform(
            { ...options, platform: testPlatformSelection() },
            'checking',
        );
        const checked = analyzeProgram(programSource(source, resolved), resolved);
        const marks = resolvePolicy(source, resolved.mode).linearTypes;
        const described = describeSourceItems(source, checked.root, marks);
        return {
            outcome: 'ok',
            diagnostics: normalizeDiagnostics(checked.diagnostics),
            items: described.items,
            provenance: {
                throws: described.throwProvenance,
                effects: described.effectProvenance,
            },
            program: lowerCheckedProgram(checked),
        };
    });
}

/** The property names of each result: the only shape the two paths are compared by. */
function keysOf(results: readonly object[]): unknown {
    return results.map((r) => Object.keys(r).sort());
}

function singleTests(source: string, options: SourceOptions = {}): Outcome {
    return attempt(() => {
        const results = checkTests(source, { ...options, platform: testPlatformSelection() });
        return { outcome: 'ok', tests: results, testKeys: keysOf(results) };
    });
}

function graphTests(source: string, options: SourceOptions = {}): Outcome {
    return attempt(() => {
        const resolved = withPlatform(
            { ...options, platform: testPlatformSelection() },
            'test checking',
        );
        const results = checkProgramTests(programSource(source, resolved), resolved);
        return { outcome: 'ok', tests: results, testKeys: keysOf(results) };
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
];

const cases: Case[] = [...exampleCases, ...snippetCases];

function differences(single: Outcome, graph: Outcome): Facet[] {
    const facets: Facet[] = [];
    if (single.outcome !== graph.outcome) facets.push('outcome');
    const compare = (facet: Facet, a: unknown, b: unknown) => {
        if (stable(a) !== stable(b)) facets.push(facet);
    };
    compare('diagnostics', single.diagnostics, graph.diagnostics);
    compare('items', single.items, graph.items);
    compare('provenance', single.provenance, graph.provenance);
    compare('program', single.program, graph.program);
    return facets;
}

/** Graph results carry their source envelope; the program itself is compared without it. */
function withoutEnvelope(results: unknown): unknown {
    return Array.isArray(results)
        ? results.map((r) => {
              const { source: _source, sources: _sources, ...rest } = r as Record<string, unknown>;
              return rest;
          })
        : results;
}

function testDifferences(single: Outcome, graph: Outcome): Facet[] {
    const facets: Facet[] = [];
    if (single.outcome !== graph.outcome) facets.push('tests');
    else if (stable(withoutEnvelope(single.tests)) !== stable(withoutEnvelope(graph.tests)))
        facets.push('tests');
    if (stable(single.testKeys) !== stable(graph.testKeys)) facets.push('testKeys');
    return facets;
}

describe('single-file and graph checking agree, up to the known differences', () => {
    for (const testCase of cases) {
        it(testCase.name, () => {
            const single = singleCheck(testCase.source, testCase.options);
            const graph = graphCheck(testCase.source, testCase.options);
            const found = differences(single, graph);
            // The test entries are checked alongside: a source with no tests yields `[]` on both.
            const singleT = singleTests(testCase.source, testCase.options);
            const graphT = graphTests(testCase.source, testCase.options);
            found.push(...testDifferences(singleT, graphT));
            const listed = KNOWN_DIFFERENCES[testCase.name] ?? {};
            for (const reason of Object.values(listed))
                expect(reason, `${testCase.name}: empty reason`).toBeTruthy();
            expect(found.sort()).toEqual(Object.keys(listed).sort() as Facet[]);
        });
    }
});
