// Platform unions task 01, stage 5: the Laminar snapshot writer (examples/platforms/tea-ui/platform/
// Snapshot.lm) for lists and payload unions. The writer is ordinary Laminar over `Schema.Input`; the
// generated JavaScript `encodeInput` is the other implementation of the same byte format, so every
// value below must give identical bytes from both, tag 9 for a list and tag 10 (name, count, values)
// for a case. Large inputs are built inside the Laminar program (huge literals hit the grammar limit)
// and run through the compiled TypeScript backend, where a deep non-tail recursion would overflow.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyzeProgram, checkProgram, MemoryModuleHost } from './module-check.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { compileTs } from './backend/checked-source.ts';
import { buildTs } from '../src/backends/ts/build.ts';
import { generateSchemaArtifact } from '../src/schema-js.ts';
import { declarationIdentity } from '../src/frontend/identity.ts';

setDefaultTimeout(300_000);

const snapshotModule = readFileSync(
    join(import.meta.dir, '../examples/platforms/tea-ui/platform/Snapshot.lm'),
    'utf8',
);

const shapeModule = `type opaque Shape := [
    Zed
    Circle(Int)
    Rect(Int, Int)
    Labeled(String, List(Int), Option(Float))
    Nest(List(Shape2))
]
type opaque Shape2 := [Dot, Pair(Int, Int)]
impl Shape2 {
    derive schema
}
impl Shape {
    derive schema
}
`;

const modelModule = `import Shape
type opaque Model := {
    counts: List(Int),
    shapes: List(Shape),
    grid: List(List(U8)),
    main: Option(Shape),
}
impl Model {
    derive schema
}
`;

const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const host = () =>
    new MemoryModuleHost({
        '/app/Model.lm': modelModule,
        '/app/Shape.lm': shapeModule,
        '/app/Snapshot.lm': snapshotModule,
    });
const interfaces = analyzeProgram(root('import Model\nimport Shape\nimport Snapshot\n1'), {
    host: host(),
    mode: 'dual',
}).interfaces;

type JsResult = { ok: boolean; bytes?: Uint8Array };
const encoderOf = (name: string) => {
    const artifact = generateSchemaArtifact(
        interfaces.values(),
        declarationIdentity(`/app/${name}.lm`, [name]),
        { typeName: `${name}Input` },
    );
    return new Function(`${artifact.runtime}\nreturn ${artifact.encodeInput};`)() as (
        value: unknown,
    ) => JsResult;
};
const encodeModel = encoderOf('Model');
const encodeShape = encoderOf('Shape');

const execute = (program: string, maxSteps = 2_000_000_000) =>
    executeTypedProgram(checkProgram(root(program), { host: host(), mode: 'dual' }), { maxSteps });

// The bytes of a vector as a list, built back to front so the helper itself is tail recursive.
const helpers = `import Model
import Shape
import Snapshot
fn listOf(i: Int, mut ~bytes: mut ~Vector(U8), acc: List(Int)): List(Int) {
    if i < 0 then { acc } else {
        let byte = try { Int.fromInteger(dup(~bytes[i])) } catch { _ -> 0 - 3 }
        listOf(i - 1, ~bytes, [byte, ...acc])
    }
}
fn bytesOf(result: Schema.Result(Vector(U8), String)): List(Int) {
    match result {
        Schema.Result.Ok(bytes) -> {
            let mut out = dup(bytes)
            listOf(Vector.size(~out) - 1, ~out, [])
        }
        Schema.Result.Err(_) -> [0 - 1]
    }
}
// The writer's internal arithmetic is flagged as possibly dividing by zero, so each call is caught.
fn written(input: Schema.Input): List(Int) {
    try { bytesOf(Snapshot.encodeInput(input)) } catch { _ -> [0 - 4] }
}
fn saved(schema: Schema(t), input: Schema.Input): List(Int) {
    match Schema.decode(schema, input) {
        Schema.Result.Ok(value) -> try { bytesOf(Snapshot.save(schema, value)) } catch { _ -> [0 - 4] }
        Schema.Result.Err(_) -> [0 - 2]
    }
}
`;

const int = (value: string) => `Schema.Input.IInteger("${value}")`;
const list = (...items: string[]) => `Schema.Input.IList([${items.join(', ')}])`;
const kase = (name: string, ...items: string[]) =>
    `Schema.Input.ICase("${name}", [${items.join(', ')}])`;
const some = (inner: string) => `Schema.Input.ISome(${inner})`;
const none = 'Schema.Input.INone';
const record = (...entries: [string, string][]) =>
    `Schema.Input.IRecord([${entries.map(([k, v]) => `("${k}", ${v})`).join(', ')}])`;
const modelInput = (parts: { counts?: string; shapes?: string; grid?: string; main?: string }) =>
    record(
        ['counts', parts.counts ?? list()],
        ['shapes', parts.shapes ?? list()],
        ['grid', parts.grid ?? list()],
        ['main', parts.main ?? none],
    );

const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
const text = (value: string) => [...u32(value.length), ...Buffer.from(value)];

describe('Snapshot.lm writer: lists and payload unions', () => {
    it('writes tag 9 for a list and tag 10 for a case with the pinned layout', () => {
        const got = execute(`${helpers}
[
    written(${list(int('1'), int('2'))}),
    written(${kase('Zed')}),
    written(${kase('Rect', int('2'), int('3'))}),
    written(${list()}),
]`) as number[][];
        expect(got[0]).toEqual([9, ...u32(2), 3, ...text('1'), 3, ...text('2')]);
        expect(got[1]).toEqual([10, ...text('Zed'), ...u32(0)]);
        expect(got[2]).toEqual([10, ...text('Rect'), ...u32(2), 3, ...text('2'), 3, ...text('3')]);
        expect(got[3]).toEqual([9, ...u32(0)]);
    });

    const cases: { name: string; value: any; input: string; root: 'Model' | 'Shape' }[] = [
        {
            name: 'a nullary case',
            root: 'Shape',
            value: { tag: 'Zed' },
            input: kase('Zed'),
        },
        {
            name: 'a case with payloads of every kind',
            root: 'Shape',
            value: { tag: 'Labeled', items: ['q', ['1', '-2'], { tag: 'Some', value: 1.5 }] },
            input: kase(
                'Labeled',
                `Schema.Input.IString("q")`,
                list(int('1'), int('-2')),
                some('Schema.Input.IFloat(1.5)'),
            ),
        },
        {
            name: 'a case holding a list of cases',
            root: 'Shape',
            value: {
                tag: 'Nest',
                items: [[{ tag: 'Dot' }, { tag: 'Pair', items: ['7', '8'] }, { tag: 'Dot' }]],
            },
            input: kase('Nest', list(kase('Dot'), kase('Pair', int('7'), int('8')), kase('Dot'))),
        },
        {
            name: 'a model with empty lists',
            root: 'Model',
            value: { counts: [], shapes: [], grid: [], main: { tag: 'None' } },
            input: modelInput({}),
        },
        {
            name: 'a model with nested lists and an optional case',
            root: 'Model',
            value: {
                counts: ['1', '-2', '3'],
                shapes: [
                    { tag: 'Zed' },
                    { tag: 'Circle', items: ['5'] },
                    { tag: 'Rect', items: ['2', '3'] },
                ],
                grid: [[1], [], [2, 3]],
                main: { tag: 'Some', value: { tag: 'Rect', items: ['1', '1'] } },
            },
            input: modelInput({
                counts: list(int('1'), int('-2'), int('3')),
                shapes: list(
                    kase('Zed'),
                    kase('Circle', int('5')),
                    kase('Rect', int('2'), int('3')),
                ),
                grid: list(list(int('1')), list(), list(int('2'), int('3'))),
                main: some(kase('Rect', int('1'), int('1'))),
            }),
        },
    ];

    for (const one of cases) {
        it(`agrees with the generated encodeInput byte for byte: ${one.name}`, () => {
            const js = (one.root === 'Model' ? encodeModel : encodeShape)(one.value);
            expect(js.ok).toBe(true);
            const [direct, viaSave] = execute(`${helpers}
[written(${one.input}), saved(${one.root}.schema(), ${one.input})]`) as number[][];
            expect(direct).toEqual([...js.bytes!]);
            // The full path (decode, encode, write) lands on the same bytes.
            expect(viaSave).toEqual([...js.bytes!]);
        });
    }

    it('refuses a non-finite float inside a list or a case payload', () => {
        const got = execute(`${helpers}
fn failure(input: Schema.Input): String {
    try {
        match Snapshot.encodeInput(input) {
            Schema.Result.Err(message) -> message
            Schema.Result.Ok(_) -> "ok"
        }
    } catch { _ -> "caught" }
}
fn blow(x: Float, times: Int): Float { if times == 0 then { x } else { blow(x * x, times - 1) } }
{
    let inf = blow(10.0, 10)
    [
        failure(Schema.Input.IList([Schema.Input.IFloat(1.0), Schema.Input.IFloat(inf)])),
        failure(Schema.Input.ICase("Labeled", [Schema.Input.IFloat(inf)])),
    ]
}`) as string[];
        expect(got[0]).toContain('non-finite');
        expect(got[1]).toContain('non-finite');
    });
});

// A model of `count` integers and `count` cases, built inside the program (a literal that long hits
// the grammar's work limit), written by `Snapshot.encodeInput`, and reduced to the byte count and a
// rolling checksum so a compiled run can report it as a number.
const bigProgram = (count: number) => `import Model
import Shape
import Snapshot
fn range(from: Int, to: Int, acc: List(Int)): List(Int) {
    if to < from then { acc } else { range(from, to - 1, [to, ...acc]) }
}
// Built front to back and reversed, so every loop is a self tail call: the writer's own
// limits, not the test's list construction, decide how long a list may be.
fn reverseInputs(xs: List(Schema.Input), acc: List(Schema.Input)): List(Schema.Input) {
    match xs {
        [] -> acc
        [x, ...rest] -> reverseInputs(rest, [x, ...acc])
    }
}
fn ints(items: List(Int), acc: List(Schema.Input)): List(Schema.Input) {
    match items {
        [] -> reverseInputs(acc, [])
        [n, ...rest] -> ints(rest, [Schema.Input.IInteger("\${n}"), ...acc])
    }
}
fn even(n: Int): Bool { try { n % 2 == 0 } catch { _ -> false } }
fn shapes(items: List(Int), acc: List(Schema.Input)): List(Schema.Input) {
    match items {
        [] -> reverseInputs(acc, [])
        [n, ...rest] -> {
            let one = if even(n) then { Schema.Input.ICase("Zed", []) } else {
                Schema.Input.ICase("Circle", [Schema.Input.IInteger("\${n}")])
            }
            shapes(rest, [one, ...acc])
        }
    }
}
fn checksum(i: Int, mut ~bytes: mut ~Vector(U8), sum: Int): Int {
    if i == Vector.size(~bytes) then { sum } else {
        let byte = try { Int.fromInteger(dup(~bytes[i])) } catch { _ -> 0 }
        let next = try { (sum * 31 + byte) % 1000003 } catch { _ -> 0 }
        checksum(i + 1, ~bytes, next)
    }
}
fn measure(input: Schema.Input): List(Int) {
    try {
        match Snapshot.encodeInput(input) {
            Schema.Result.Err(_) -> [0 - 1]
            Schema.Result.Ok(bytes) -> {
                let mut out = dup(bytes)
                [Vector.size(~out), checksum(0, ~out, 7)]
            }
        }
    } catch { _ -> [0 - 4] }
}
{
    let numbers = range(1, ${count}, [])
    measure(Schema.Input.IRecord([
        ("counts", Schema.Input.IList(ints(numbers, []))),
        ("shapes", Schema.Input.IList(shapes(numbers, []))),
        ("grid", Schema.Input.IList([])),
        ("main", Schema.Input.INone),
    ]))
}`;

/** What the generated JavaScript encoder says about the same model, in `measure`'s terms. */
const expectedMeasure = (count: number): number[] => {
    const js = encodeModel({
        counts: Array.from({ length: count }, (_, index) => String(index + 1)),
        shapes: Array.from({ length: count }, (_, index) =>
            (index + 1) % 2 === 0 ? { tag: 'Zed' } : { tag: 'Circle', items: [String(index + 1)] },
        ),
        grid: [],
        main: { tag: 'None' },
    });
    expect(js.ok).toBe(true);
    let sum = 7;
    for (const byte of js.bytes!) sum = (sum * 31 + byte) % 1000003;
    return [js.bytes!.length, sum];
};

describe('Snapshot.lm writer: long lists', () => {
    // The writer makes no list of bytes and loops with self tail calls, so its stack depth is the
    // nesting depth. The reference evaluator copies a list on every pattern match, so it is only
    // exercised at a modest size; the compiled TypeScript run is the real test.
    it('saves 150 integers and 150 cases like the generated encoder (reference evaluator)', () => {
        expect(execute(bigProgram(150))).toEqual(expectedMeasure(150));
    });

    it('saves 20000 integers and 20000 cases like the generated encoder (compiled TypeScript)', () => {
        const count = 20000;
        const program = checkProgram(root(bigProgram(count)), { host: host(), mode: 'dual' });
        const compiled = compileTs(program);
        const build = buildTs([{ name: 'snapshot_big', source: compiled.code, stdin: '' }]);
        try {
            expect(build.runs.length).toBeGreaterThan(0);
            for (const run of build.runs) {
                const outcome = run.result as {
                    result?: unknown;
                    trap?: string;
                    runtimeFailure?: string;
                };
                expect([run.runtime, outcome.runtimeFailure, outcome.trap]).toEqual([
                    run.runtime,
                    undefined,
                    undefined,
                ]);
                expect([run.runtime, outcome.result]).toEqual([
                    run.runtime,
                    expectedMeasure(count),
                ]);
            }
        } finally {
            build.cleanup();
        }
    });
});

describe('other Schema.Descriptor / Schema.Input consumers still compile', () => {
    // The command-line decoder walks every descriptor kind; the library arrives through a module
    // that derives a schema (the platform build does the same), in dual mode like generated codecs.
    it('the image-draw command-line decoder handles the list and union kinds', () => {
        const dir = join(import.meta.dir, '../examples/platforms/image-draw');
        const checked = checkProgram(root('import Shape\nimport Cli\n1'), {
            host: new MemoryModuleHost({
                '/app/Shape.lm': shapeModule,
                '/app/Cli.lm': readFileSync(join(dir, 'Cli.lm'), 'utf8'),
                '/app/Text.lm': readFileSync(join(dir, 'Text.lm'), 'utf8'),
            }),
            mode: 'dual',
        });
        expect(checked).toBeDefined();
    });
});

// ---- Recursive types (platform unions 04, stage 5): the writer and the generated encoder agree ----

const treeModule = `type Tree := [Leaf(Int), Branch(List(Tree))]
impl Tree {
    derive schema
}
`;
const chainModule = `type Chain := [End, Link(Int, Chain)]
impl Chain {
    derive schema
}
`;
const pairModule = `type opaque A := [AEnd, AMore(B)]
type opaque B := {items: List(A), n: Int}
impl A {
    derive schema
}
impl B {
    derive schema
}
`;
const docModule = `import Tree
type Doc := {title: String, body: Option(Doc), kids: List(Doc), tree: Tree}
impl Doc {
    derive schema
}
`;

const recursiveHost = () =>
    new MemoryModuleHost({
        '/app/Tree.lm': treeModule,
        '/app/Chain.lm': chainModule,
        '/app/A.lm': pairModule,
        '/app/Doc.lm': docModule,
        '/app/Snapshot.lm': snapshotModule,
    });
const recursiveImports = 'import Tree\nimport Chain\nimport A\nimport Doc\nimport Snapshot\n';
const recursiveInterfaces = analyzeProgram(root(`${recursiveImports}1`), {
    host: recursiveHost(),
    mode: 'dual',
}).interfaces;
const recursiveEncoder = (file: string, name: string) => {
    const artifact = generateSchemaArtifact(
        recursiveInterfaces.values(),
        declarationIdentity(`/app/${file}.lm`, [name]),
        { typeName: `${name}Input` },
    );
    return new Function(`${artifact.runtime}\nreturn ${artifact.encodeInput};`)() as (
        value: unknown,
    ) => JsResult & { errors?: { code: string; path: string[]; expected: string }[] };
};
const encodeTree = recursiveEncoder('Tree', 'Tree');
const encodeChain = recursiveEncoder('Chain', 'Chain');
const encodeA = recursiveEncoder('A', 'A');
const encodeDoc = recursiveEncoder('Doc', 'Doc');

const executeRecursive = (program: string, maxSteps = 2_000_000_000) =>
    executeTypedProgram(checkProgram(root(program), { host: recursiveHost(), mode: 'dual' }), {
        maxSteps,
    });

const recursiveHelpers = `${recursiveImports}${helpers.replace(/^import .*\n/gmu, '')}
fn chainInput(n: Int): Schema.Input {
    if n == 0 then { Schema.Input.ICase("End", []) } else {
        Schema.Input.ICase("Link", [Schema.Input.IInteger("1"), chainInput(n - 1)])
    }
}
fn treeInput(n: Int): Schema.Input {
    if n == 0 then { Schema.Input.ICase("Leaf", [Schema.Input.IInteger("1")]) } else {
        Schema.Input.ICase("Branch", [Schema.Input.IList([treeInput(n - 1)])])
    }
}
// The writer's verdict as text, and whether what it wrote is read back by the reader.
fn verdict(schema: Schema(t), input: Schema.Input): String {
    match Schema.decode(schema, input) {
        Schema.Result.Err(_) -> "invalid"
        Schema.Result.Ok(value) -> try {
            match Snapshot.save(schema, value) {
                Schema.Result.Err(message) -> message
                Schema.Result.Ok(bytes) -> {
                    let mut out = dup(bytes)
                    match Snapshot.restore(schema, ~out) {
                        Schema.Result.Ok(_) -> "ok"
                        Schema.Result.Err(errors) -> "restore:\${Schema.errorsText(errors)}"
                    }
                }
            }
        } catch { _ -> "caught" }
    }
}
`;

const chainJs = (links: number): unknown => {
    let value: unknown = { tag: 'End' };
    for (let index = 0; index < links; index++) value = { tag: 'Link', items: ['1', value] };
    return value;
};
const treeJs = (branches: number): unknown => {
    let value: unknown = { tag: 'Leaf', items: ['1'] };
    for (let index = 0; index < branches; index++) value = { tag: 'Branch', items: [[value]] };
    return value;
};

describe('Snapshot.lm writer: recursive types', () => {
    const leafJs = (n: number) => ({ tag: 'Leaf', items: [String(n)] });
    const branchJs = (...kids: unknown[]) => ({ tag: 'Branch', items: [kids] });
    const leafLm = (n: number) => kase('Leaf', int(String(n)));
    const branchLm = (...kids: string[]) => kase('Branch', list(...kids));
    const docJs = (title: string, body: unknown, kids: unknown[], tree: unknown) => ({
        title,
        body,
        kids,
        tree,
    });
    const docLm = (title: string, body: string, kids: string[], tree: string) =>
        record(
            ['title', `Schema.Input.IString("${title}")`],
            ['body', body],
            ['kids', list(...kids)],
            ['tree', tree],
        );
    const innerJs = docJs('inner', { tag: 'None' }, [], leafJs(0));
    const innerLm = docLm('inner', none, [], leafLm(0));
    const cases: {
        name: string;
        encode: (value: unknown) => JsResult;
        schema: string;
        value: unknown;
        input: string;
    }[] = [
        {
            name: 'a leaf',
            encode: encodeTree,
            schema: 'Tree',
            value: leafJs(4),
            input: leafLm(4),
        },
        {
            name: 'a tree with empty, nested and sibling branches',
            encode: encodeTree,
            schema: 'Tree',
            value: branchJs(leafJs(1), branchJs(), branchJs(leafJs(2), branchJs(leafJs(3)))),
            input: branchLm(leafLm(1), branchLm(), branchLm(leafLm(2), branchLm(leafLm(3)))),
        },
        {
            name: 'a chain',
            encode: encodeChain,
            schema: 'Chain',
            value: chainJs(3),
            input: 'chainInput(3)',
        },
        {
            name: 'the mutually recursive pair',
            encode: encodeA,
            schema: 'A',
            value: {
                tag: 'AMore',
                items: [
                    {
                        items: [{ tag: 'AEnd' }, { tag: 'AMore', items: [{ items: [], n: '2' }] }],
                        n: '1',
                    },
                ],
            },
            input: kase(
                'AMore',
                record(
                    [
                        'items',
                        list(
                            kase('AEnd'),
                            kase('AMore', record(['items', list()], ['n', int('2')])),
                        ),
                    ],
                    ['n', int('1')],
                ),
            ),
        },
        {
            name: 'a record that holds itself in an option and a list',
            encode: encodeDoc,
            schema: 'Doc',
            value: docJs(
                'outer',
                { tag: 'Some', value: innerJs },
                [innerJs, docJs('b', { tag: 'None' }, [], branchJs(leafJs(5)))],
                leafJs(9),
            ),
            input: docLm(
                'outer',
                some(innerLm),
                [innerLm, docLm('b', none, [], branchLm(leafLm(5)))],
                leafLm(9),
            ),
        },
    ];

    for (const one of cases) {
        it(`agrees with the generated encodeInput byte for byte: ${one.name}`, () => {
            const js = one.encode(one.value);
            expect(js.ok).toBe(true);
            const [direct, viaSave] = executeRecursive(`${recursiveHelpers}
[written(${one.input}), saved(${one.schema}.schema(), ${one.input})]`) as number[][];
            expect(direct).toEqual([...js.bytes!]);
            expect(viaSave).toEqual([...js.bytes!]);
        });
    }

    // The reader refuses nesting past 64 (a root is depth 0), so a writer that agreed with it
    // would too: a chain of 64 links is the deepest `Chain`, and a tree of 31 branches the deepest
    // `Tree` (its leaf's integer sits at depth 2 * 31 + 1 = 63; 32 branches would put it at 65).
    it('writes a chain of exactly 64 links like the generated encoder and refuses 65', () => {
        const [ok, over, okVerdict, overVerdict] = executeRecursive(`${recursiveHelpers}
(written(chainInput(64)), written(chainInput(65)), verdict(Chain.schema(), chainInput(64)), verdict(Chain.schema(), chainInput(65)))`) as [
            number[],
            number[],
            string,
            string,
        ];
        const jsOk = encodeChain(chainJs(64));
        expect(jsOk.ok).toBe(true);
        expect(ok).toEqual([...jsOk.bytes!]);
        expect(okVerdict).toBe('ok');
        // The writer's refusal is an `Err` (`written` shows it as -1), as the generated encoder's is.
        expect(over).toEqual([-1]);
        const jsOver = encodeChain(chainJs(65));
        expect(jsOver.ok).toBe(false);
        expect(jsOver.errors).toEqual([
            { path: [], code: 'transport-depth', expected: 'nested at most 64 deep' },
        ]);
        expect(overVerdict).toBe('transport-depth: nested at most 64 deep');
    });

    it('writes a tree nested to the limit like the generated encoder and refuses one deeper', () => {
        const [ok, over] = executeRecursive(`${recursiveHelpers}
[written(treeInput(31)), written(treeInput(32))]`) as number[][];
        const jsOk = encodeTree(treeJs(31));
        expect(jsOk.ok).toBe(true);
        expect(ok).toEqual([...jsOk.bytes!]);
        expect(over).toEqual([-1]);
        const jsOver = encodeTree(treeJs(32));
        expect(jsOver.ok).toBe(false);
        expect(jsOver.errors?.[0]?.code).toBe('transport-depth');
    });

    it('puts the limit where the reader does: bytes packed without the depth check', () => {
        // `Snapshot.pack` skips the writer's depth check, so this is what the reader alone says.
        const got = executeRecursive(`${recursiveHelpers}
fn raw(schema: Schema(t), input: Schema.Input): String {
    match Schema.decode(schema, input) {
        Schema.Result.Err(_) -> "invalid"
        Schema.Result.Ok(value) -> try {
            match Schema.encode(schema, value) {
                Schema.Result.Err(_) -> "unencodable"
                Schema.Result.Ok(again) -> match Snapshot.pack(again, Snapshot.sizeOf(again, 0)) {
                    Schema.Result.Err(message) -> message
                    Schema.Result.Ok(bytes) -> {
                        let mut out = dup(bytes)
                        match Snapshot.restore(schema, ~out) {
                            Schema.Result.Ok(_) -> "ok"
                            Schema.Result.Err(errors) -> Schema.errorsText(errors)
                        }
                    }
                }
            }
        } catch { _ -> "caught" }
    }
}
[raw(Chain.schema(), chainInput(64)), raw(Chain.schema(), chainInput(65)), raw(Tree.schema(), treeInput(31)), raw(Tree.schema(), treeInput(32))]`) as string[];
        expect(got).toEqual(['ok', 'transport-depth:', 'ok', 'transport-depth:']);
    });

    it('reads back what it writes at the limit (the reader and the writers agree)', () => {
        const got = executeRecursive(`${recursiveHelpers}
[verdict(Tree.schema(), treeInput(31)), verdict(Tree.schema(), treeInput(32))]`) as string[];
        expect(got).toEqual(['ok', 'transport-depth: nested at most 64 deep']);
    });
});

describe('Snapshot.lm writer: recursive types on the compiled TypeScript backend', () => {
    // The generated codec calls `T.schema()` at each recursive hop; the compiled program must
    // run it, and agree with the generated JavaScript encoder, at the deepest value the format holds.
    it('saves and restores a recursive value like the generated encoder', () => {
        const program = checkProgram(
            root(`${recursiveHelpers}
fn bytesLength(schema: Schema(t), input: Schema.Input): Int {
    match Schema.decode(schema, input) {
        Schema.Result.Err(_) -> 0 - 1
        Schema.Result.Ok(value) -> try {
            match Snapshot.save(schema, value) {
                Schema.Result.Err(_) -> 0 - 2
                Schema.Result.Ok(bytes) -> {
                    let mut out = dup(bytes)
                    Vector.size(~out)
                }
            }
        } catch { _ -> 0 - 4 }
    }
}
(
    verdict(Tree.schema(), treeInput(31)),
    verdict(Tree.schema(), treeInput(32)),
    verdict(Chain.schema(), chainInput(64)),
    verdict(Chain.schema(), chainInput(65)),
    bytesLength(Chain.schema(), chainInput(64)),
    bytesLength(Tree.schema(), treeInput(31)),
)`),
            { host: recursiveHost(), mode: 'dual' },
        );
        const compiled = compileTs(program);
        const build = buildTs([{ name: 'snapshot_recursive', source: compiled.code, stdin: '' }]);
        try {
            expect(build.runs.length).toBeGreaterThan(0);
            for (const run of build.runs) {
                const outcome = run.result as {
                    result?: unknown;
                    trap?: string;
                    runtimeFailure?: string;
                };
                expect([run.runtime, outcome.runtimeFailure, outcome.trap]).toEqual([
                    run.runtime,
                    undefined,
                    undefined,
                ]);
                expect([run.runtime, outcome.result]).toEqual([
                    run.runtime,
                    [
                        'ok',
                        'transport-depth: nested at most 64 deep',
                        'ok',
                        'transport-depth: nested at most 64 deep',
                        encodeChain(chainJs(64)).bytes!.length,
                        encodeTree(treeJs(31)).bytes!.length,
                    ],
                ]);
            }
        } finally {
            build.cleanup();
        }
    });
});
