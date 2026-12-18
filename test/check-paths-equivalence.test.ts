// Characterization of the checking pipelines (graph-first-checking plan, phases 1, 2, 4 and 5).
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
// Phase 5 made `checkTests` the same one-unit graph (`checkProgramTests`). Its recorded results
// (the `tests` section of the same file) were taken from the single-file loop at the parent
// commit, for the whole corpus except the platform-header examples: those are recorded from the
// loader, which rejects them where the single-file gate did (`import-loader-required` against
// `platform/header-context`). The corpus gained cases for impls, nested types, opaque types,
// refused impls, `rejects` blocks that name the file's declarations, and host-backed imports
// before the switch, so that a gap in the graph path shows as a difference here. The 12 header
// examples under `tests` are the loader's result, merged in by hand after recording at the parent.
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
import { checkSourceWithItems, checkTests, type SourceOptions } from '../src/frontend.ts';
import { MemoryModuleHost } from '../src/modules.ts';
import { CompileError } from '../src/core/errors.ts';
import { testPlatformSelection } from './platforms/test-platform.ts';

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
    options?: SourceOptions & { dependencies?: boolean };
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

/** What `checkTests` makes of a source: each test's name, and the program or rejection result. */
function tests(source: string, options: Case['options'] = {}): Outcome {
    return attempt(() => ({
        outcome: 'ok',
        tests: checkTests(source, { ...options, platform: testPlatformSelection() }),
    }));
}

const recordedTests = (o: Outcome) => ({
    outcome: o.outcome,
    diagnostics: hash(o.diagnostics),
    names: (o.tests as { name: string }[] | undefined)?.map((t) => t.name),
    tests: hash(comparableProgram(o.tests)),
});

/** A unit checked as `/app/main.lm` with these modules beside it. */
const mainOptions = (
    files: Record<string, string>,
    extra: Case['options'] = {},
): Case['options'] => ({
    source: { id: '/app/main.lm', path: '/app/main.lm' },
    host: new MemoryModuleHost(files),
    ...extra,
});

const stackModule = `type Stack(a) := List(a)
impl Stack {
 const empty = Stack.([])
 fn push(stack, item) { let Stack.(items) = stack
 Stack.([item, ...items]) }
 fn of(items) { fill(empty, items) }
}
fn fill(stack, items) { match items { [] -> stack
 [item, ...rest] -> fill(Stack.push(stack, item), rest) } }
test "same" { assertEqual(fill(Stack.empty, []), Stack.empty) }
rejects "type-mismatch" { 1 + true }`;

function hostedCases(): Case[] {
    const files = { '/app/Stack.lm': stackModule };
    const cell = {
        '/app/left/Cell.lm': `type Cell := []
impl Cell { type Box := { value: Int }
type Choice := [Yes(Box), No]
fn make(n) { Choice.Yes(Box.{value: n}) }
fn get(choice) { match choice { Choice.Yes(Box.{value}) -> value
 Choice.No -> 0 } } }`,
        '/app/right/Cell.lm': 'type Cell := Int\nimpl Cell { fn get(Cell.(n)) { n } }',
    };
    const sameStack =
        'import Stack as S\ntest "same" { assertEqual(S.push(S.empty, 1), S.of([1])) }';
    return [
        {
            name: 'hosted: a test that uses an import',
            source: sameStack,
            options: mainOptions(files),
        },
        {
            name: 'hosted: the same, selecting dependency tests',
            source: sameStack,
            options: mainOptions(files, { dependencies: true }),
        },
        {
            name: 'hosted: rejects with imports, exposed names and private helpers',
            source: `import Stack as S exposing [empty]
fn privateHelper(x) { S.push(empty, x) }
rejects "type-mismatch" { privateHelper(1) == S.of([true]) }
rejects "unknown-member" { S.fill(empty, []) }
test "uses" { assertEqual(privateHelper(1), S.of([1])) }`,
            options: mainOptions(files),
        },
        {
            name: 'hosted: imports of equal basenames and nested types, with tests',
            source: `import left/Cell as A
import right/Cell as B
test "both" { assertEqual((A.get(A.make(4)), B.get(B.(5))), (4, 5)) }`,
            options: mainOptions(cell, { dependencies: true }),
        },
        {
            name: 'hosted: a test that only the root uses, over a module with its own tests',
            source: 'import Stack\ntest "unrelated" { () }',
            options: mainOptions(files, { dependencies: true }),
        },
        {
            name: 'hosted: a deferred error in an import, tests of the root',
            source: 'import Broken\ntest "unrelated" { () }',
            options: mainOptions(
                { '/app/Broken.lm': 'type Broken := []\nimpl Broken { fn bad() { missing } }' },
                { typeErrors: 'defer' },
            ),
        },
    ];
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
    // Declarations whose identities differ between the paths: impls, nested and opaque types, and
    // the impls the checker refuses. Each has tests, so the program built for a test names them.
    {
        name: 'impl members with tests',
        source: `type Counter := Int
impl Counter {
    const zero = Counter.(0)
    fn add(Counter.(n), amount) { Counter.(n + amount) }
    fn value(Counter.(n)) { n }
}
fn total() { Counter.zero.add(3).add(4).value() }
test "adds" { assertEqual(Counter.zero.add(3).value(), 3) }
test "receiver chain" { assertEqual(total(), 7) }
rejects "unknown-member" { Counter.zero.missing() }`,
    },
    {
        name: 'generic type with an impl and tests',
        source: `type Box(a) := { value: a }
impl Box {
    fn make(v) { Box.({value: v}) }
    fn get(Box.({value})) { value }
}
test "int" { assertEqual(Box.get(Box.make(1)), 1) }
test "string" { assertEqual(Box.get(Box.make("a")), "a") }`,
    },
    {
        name: 'nested types and their members, with tests',
        source: `type Shape := Int
impl Shape {
    type Box := { w: Int, h: Int }
    type Choice := [Yes(Box), No]
    fn area(Box.{w, h}) { w * h }
    fn pick(n: Int) { if dup(~n) > 0 then Choice.Yes(Box.{w: n, h: 2}) else Choice.No }
}
fn unwrap(c) { match c { Shape.Choice.Yes(b) -> Shape.area(b)\n Shape.Choice.No -> 0 } }
test "pick" { assertEqual(unwrap(Shape.pick(3)), 6) }`,
    },
    {
        name: 'opaque type with derived equality and tests',
        source: `type opaque Token := String
impl Token {
    derive eq
    fn make(text) { Token.(text) }
}
test "same" { assertEqual(Token.make("a"), Token.make("a")) }
rejects "type-mismatch" { Token.make(1) }`,
    },
    {
        name: 'recursive declared type with tests',
        source: `type Tree := [Leaf(Int), Node(Tree, Tree)]
fn sum(t) { match t { Tree.Leaf(n) -> n\n Tree.Node(l, r) -> sum(l) + sum(r) } }
test "sum" { assertEqual(sum(Tree.Node(Tree.Leaf(1), Tree.Leaf(2))), 3) }`,
    },
    {
        name: 'duplicate impl, an error',
        source: `type Id := Int
impl Id { fn zero() 0 }
impl Id { fn one() 1 }
test "zero" { assertEqual(Id.zero(), 0) }`,
    },
    {
        name: 'refused impl, deferred, with tests that use its names',
        source: `type Id := Int
impl Id { fn zero() 0 }
impl Id { fn one() 1 }
fn useZero() { Id.zero() }
fn useOne() { Id.one() }
test "zero" { assertEqual(useZero(), 0) }
test "one" { assertEqual(useOne(), 1) }
test "fine" { assertEqual(1, 1) }`,
        options: { typeErrors: 'defer' },
    },
    {
        name: 'impl on an alias and on a prelude type, deferred, with tests',
        source: `type Id := Int
type Wrapped = Id
impl Wrapped { fn next(n) { n + 1 } }
impl List { fn size2(l) { 2 } }
test "fine" { assertEqual(1, 1) }
test "uses" { assertEqual(Wrapped.next(1), 2) }`,
        options: { typeErrors: 'defer' },
    },
    {
        name: 'a test that does not type-check, in an impl module, deferred',
        source: `type Counter := Int
impl Counter { fn value(Counter.(n)) { n } }
test "bad" { assertEqual(Counter.value(1), 1) }
test "good" { assertEqual(Counter.value(Counter.(1)), 1) }`,
        options: { typeErrors: 'defer' },
    },
    {
        name: 'tests with a later definition and a constant',
        source: `const limit = 3
test "uses later" { assertEqual(later(limit), 4) }
fn later(x) { x + 1 }
rejects "type-mismatch" { later(true) }`,
    },
    {
        name: 'tests with an effect and a throw',
        source: `fn risky(n: Int) { if dup(~n) > 0 then throw Boom else n }
fn guarded(n: Int) { try { risky(n) } catch { Boom -> 0 } }
test "catches" { assertEqual(guarded(1), 0) }
test "passes" { assertEqual(guarded(0), 0) }`,
    },
    // A `rejects` block sees the declarations of its file by a different spelling on the graph
    // path (identities); these are the rules of an `impl` that look names up as written.
    {
        name: 'rejects: an impl of a type of the file, and one of an imported type',
        source: `type T := Int
impl T { fn one() 1 }
rejects "impl-without-type" { impl T { fn two() 2 } }
rejects "type-mismatch" { impl T {} }
rejects "impl-without-type" { impl List {} }`,
    },
    {
        name: 'rejects: members that hide a definition or a type of the file',
        source: `type Q := Int
fn helper() 2
rejects "member-shadows" { type U := Int
 impl U { fn helper() 1 } }
rejects "member-shadows" { type T := Int
 impl T { type Q := Int } }
rejects "member-shadows" { type T := Int
 impl T { fn helper() 1 } }`,
    },
    {
        name: 'rejects: constants of the file, and members of its impl',
        source: `const a = 1
type P := Int
impl P { const c = a }
rejects "type-mismatch" { const d = (a, P.c)
 fn f() { let (x, y) = d
 x + "s" } }
rejects "member-shadows" { type U := Int
 impl U { fn a() 1 } }
rejects "duplicate-definition" { const a = 2 }
rejects "constant-place" { { P.c := 1 } }`,
    },
    {
        name: 'rejects: with imports and an impl, hosted',
        source: `import Stack as S
type T := Int
impl T { fn one() 1 }
rejects "impl-without-type" { impl T {} }
rejects "impl-without-type" { impl S {} }`,
        options: mainOptions({ '/app/Stack.lm': stackModule }),
    },
    {
        name: 'tests under an ints option',
        source: 'fn f(x) { x + 1 }\ntest "adds" { assertEqual(f(1), 2) }',
        options: { ints: 'exact' },
    },
    {
        name: 'tests under an ints pragma',
        source: '// laminar: ints exact\nfn f(x) { x + 1 }\ntest "adds" { assertEqual(f(1), 2) }',
    },
    {
        name: 'tests under an unknown ints pragma',
        source: '// laminar: ints bogus\ntest "adds" { assertEqual(1, 1) }',
    },
    {
        name: 'tests in dual mode with a mut parameter',
        source: `// laminar: dual
fn inc(~x) { x := x + 1 }
test "inc" { let mut x = 1
    inc(~x)
    assertEqual(x, 2) }`,
    },
    // Imports. A host makes the unit a module graph on both paths already; these keep the merged
    // imports and the other units' elaborations in what a test is built from.
    ...hostedCases(),
];

const cases: Case[] = [...exampleCases, ...snippetCases];

const recordedPath = fileURLToPath(
    new URL('./check-paths-equivalence.recorded.json', import.meta.url),
);
const recording = !!process.env.RECORD_CHECK_PATHS;
const recorded: {
    check: Record<string, ReturnType<typeof recordedForm>>;
    tests: Record<string, ReturnType<typeof recordedTests>>;
} = recording ? { check: {}, tests: {} } : JSON.parse(readFileSync(recordedPath, 'utf8'));

describe('checking one source matches the recorded single-file results', () => {
    for (const testCase of cases) {
        it(testCase.name, () => {
            const now = recordedForm(check(testCase.source, testCase.options));
            if (recording) recorded.check[testCase.name] = now;
            else expect(now).toEqual(recorded.check[testCase.name]!);
        });
    }
    it('records exactly the corpus', () => {
        if (!recording)
            expect(Object.keys(recorded.check).sort()).toEqual(cases.map((c) => c.name).sort());
    });
});

describe('checking the tests of one source matches the recorded single-file results', () => {
    for (const testCase of cases) {
        it(testCase.name, () => {
            // A source with no tests yields `[]`.
            const now = recordedTests(tests(testCase.source, testCase.options));
            if (recording) recorded.tests[testCase.name] = now;
            else expect(now).toEqual(recorded.tests[testCase.name]!);
        });
    }
    if (recording)
        it('writes the recording', () => {
            writeFileSync(recordedPath, JSON.stringify(recorded, null, 2) + '\n');
        });
    it('records exactly the corpus', () => {
        if (!recording)
            expect(Object.keys(recorded.tests).sort()).toEqual(cases.map((c) => c.name).sort());
    });
});
