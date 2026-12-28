// Platform unions task 01, stage 2: `derive schema` for `List(t)` fields and payload unions.
//
// The generated `T.schema()` member is ordinary checked source, run here on the reference
// evaluator. These tests cover round trips through `Schema.encode`/`Schema.decode`, every error
// code and path the Laminar decoder produces for the new shapes, the published shape and
// descriptor (cases sorted by name), and the rejections that must remain.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { checkProgram, MemoryModuleHost } from './module-check.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { CompileError } from './backend/checked-source.ts';

const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const program = (text: string, files: Record<string, string> = {}) =>
    checkProgram(root(text), { host: new MemoryModuleHost(files) });
const execute = (
    text: string,
    files: Record<string, string> = {},
    options: { maxSteps?: number } = {},
) => executeTypedProgram(program(text, files), options);
const diagnostics = (text: string, files: Record<string, string> = {}) => {
    try {
        program(text, files);
        return [];
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        return error.diagnostics;
    }
};
const codes = (text: string, files: Record<string, string> = {}) =>
    diagnostics(text, files).map((diagnostic) => diagnostic.code);

const modelModule = `type Tag = [Red, Blue]
impl Tag {
    derive schema
    fn show(value: Tag): String { match value { Tag.Red -> "Red"
 Tag.Blue -> "Blue" } }
}
type Item = {name: String, tag: Tag}
impl Item {
    derive schema
    fn show(value: Item): String { let Item.{name, tag} = value
 "\${name}:\${Tag.show(tag)}" }
    fn showEach(items: List(Item)): List(String) {
        match items {
            [] -> []
            [item, ...rest] -> [show(item), ...showEach(rest)]
        }
    }
}
type opaque Model = {
    counts: List(Int),
    items: List(Item),
    notes: Option(List(String)),
    grid: List(List(U8)),
    rows: List({id: U32, label: String}),
}
impl Model {
    derive schema
    fn countsOf(value: Model): List(Int) { let Model.{counts} = value
 counts }
    fn notesOf(value: Model): Option(List(String)) { let Model.{notes} = value
 notes }
    fn gridOf(value: Model): List(List(U8)) { let Model.{grid} = value
 grid }
    fn labels(rows: List({id: U32, label: String})): List(String) {
        match rows {
            [] -> []
            [row, ...rest] -> [row.label, ...labels(rest)]
        }
    }
    fn rowLabels(value: Model): List(String) {
        let Model.{rows} = value
        labels(rows)
    }
    fn itemTexts(value: Model): List(String) {
        let Model.{items} = value
        Item.showEach(items)
    }
}
`;

const shapeModule = `type Tag = [Red, Blue]
impl Tag { derive schema }
type opaque Shape = [
    /// Nothing at all.
    Zed
    Circle(Int)
    Rect(Int, Int)
    Labeled(String, List(Int), Option(Tag))
    Alpha
]
impl Shape {
    derive schema
    fn describe(value: Shape): String {
        match value {
            Shape.Zed -> "zed"
            Shape.Alpha -> "alpha"
            Shape.Circle(r) -> "circle \${r}"
            Shape.Rect(w, h) -> "rect \${w}x\${h}"
            Shape.Labeled(text, nums, tag) -> "labeled \${text} \${Schema.itemCount(nums)} \${match tag {
                Option.None -> "no"
                Option.Some(_) -> "tag"
            }}"
        }
    }
}
`;

// Test-side helpers, written as ordinary top-level functions of the program under test.
const prelude = `
fn showAll(items: List(Schema.Input)): String {
    match items {
        [] -> ""
        [x, ...rest] -> "\${showInput(x)},\${showAll(rest)}"
    }
}
fn showEntries(entries: List(Schema.InputField)): String {
    match entries {
        [] -> ""
        [Schema.InputField.{key: k, value: v}, ...rest] -> "\${k}=\${showInput(v)},\${showEntries(rest)}"
    }
}
fn showInput(input: Schema.Input): String {
    match input {
        Schema.Input.IBool(b) -> "\${b}"
        Schema.Input.IString(text) -> "s:\${text}"
        Schema.Input.IInteger(text) -> text
        Schema.Input.IFloat(f) -> "\${f}"
        Schema.Input.IRecord(entries) -> "{\${showEntries(entries)}}"
        Schema.Input.IEnum(name) -> "e:\${name}"
        Schema.Input.INone -> "none"
        Schema.Input.ISome(inner) -> "some(\${showInput(inner)})"
        Schema.Input.IList(items) -> "[\${showAll(items)}]"
        Schema.Input.ICase(name, items) -> "\${name}(\${showAll(items)})"
    }
}
fn caseTexts(cases: List(Schema.UnionCase)): List(String) {
    match cases {
        [] -> []
        [c, ...rest] -> {
            let note = match c.description {
                Option.None -> "-"
                Option.Some(text) -> text
            }
            ["\${c.key}/\${Schema.itemCount(c.payload)}/\${note}", ...caseTexts(rest)]
        }
    }
}
fn texts(items: List(Schema.ValidationError)): List(String) {
    match items {
        [] -> []
        [e, ...rest] -> ["\${e.code}=\${e.expected}", ...texts(rest)]
    }
}
`;

const ints = (values: number[]) =>
    `Schema.Input.IList([${values.map((n) => `Schema.Input.IInteger("${n}")`).join(', ')}])`;

describe('derive schema lists: record fields', () => {
    const modelInput = `Schema.Input.IRecord([
        Schema.InputField.{key: "counts", value: ${ints([1, 2, 3])}},
        Schema.InputField.{key: "items", value: Schema.Input.IList([
            Schema.Input.IRecord([Schema.InputField.{key: "name", value: Schema.Input.IString("a")}, Schema.InputField.{key: "tag", value: Schema.Input.IEnum("Red")}]),
            Schema.Input.IRecord([Schema.InputField.{key: "name", value: Schema.Input.IString("b")}, Schema.InputField.{key: "tag", value: Schema.Input.IEnum("Blue")}]),
        ])},
        Schema.InputField.{key: "notes", value: Schema.Input.ISome(Schema.Input.IList([Schema.Input.IString("x"), Schema.Input.IString("y")]))},
        Schema.InputField.{key: "grid", value: Schema.Input.IList([${ints([1])}, ${ints([])}, ${ints([2, 3])}])},
        Schema.InputField.{key: "rows", value: Schema.Input.IList([
            Schema.Input.IRecord([Schema.InputField.{key: "id", value: Schema.Input.IInteger("7")}, Schema.InputField.{key: "label", value: Schema.Input.IString("seven")}]),
        ])},
    ])`;

    it('decodes List(Int), List(Nominal), Option(List(String)), nested lists and record lists', () => {
        const result = execute(
            `import Model
${prelude}
{
    match Schema.decode(Model.schema(), ${modelInput}) {
        Result.Ok(value) -> {
            let notes = match Model.notesOf(value) {
                Option.None -> 0
                Option.Some(items) -> Schema.itemCount(items)
            }
            let shown = Model.itemTexts(value)
            (Schema.itemCount(Model.countsOf(value)), shown, notes, Schema.itemCount(Model.gridOf(value)), Model.rowLabels(value))
        }
        Result.Err(errors) -> (-1, [Schema.errorsText(errors)], 0, 0, [])
    }
}`,
            { '/app/Model.lm': modelModule },
        );
        expect(result).toEqual([3, ['a:Red', 'b:Blue'], 2, 3, ['seven']]);
    });

    it('round trips through Schema.encode and Schema.decode', () => {
        const result = execute(
            `import Model
${prelude}
{
    let schema = Model.schema()
    match Schema.decode(schema, ${modelInput}) {
        Result.Ok(value) -> match Schema.encode(schema, value) {
            Result.Ok(encoded) -> {
                let again = match Schema.decode(schema, encoded) {
                    Result.Ok(second) -> match Schema.encode(schema, second) {
                        Result.Ok(final) -> showInput(final) == showInput(encoded)
                        Result.Err(_) -> false
                    }
                    Result.Err(_) -> false
                }
                (again, showInput(encoded) == showInput(${modelInput}))
            }
            Result.Err(errors) -> (false, false)
        }
        Result.Err(_) -> (false, false)
    }
}`,
            { '/app/Model.lm': modelModule },
        );
        expect(result).toEqual([true, true]);
    });

    it('reports every element error at an indexed path, and keeps order', () => {
        const result = execute(
            `import Model
${prelude}
{
    let show = fn (counts, items, grid) {
        match Schema.decode(Model.schema(), Schema.Input.IRecord([
            Schema.InputField.{key: "counts", value: counts},
            Schema.InputField.{key: "items", value: items},
            Schema.InputField.{key: "grid", value: grid},
            Schema.InputField.{key: "rows", value: Schema.Input.IList([])},
        ])) {
            Result.Ok(_) -> "ok"
            Result.Err(errors) -> Schema.errorsText(errors)
        }
    }
    (show(Schema.Input.IList([Schema.Input.IInteger("1"), Schema.Input.IBool(true), Schema.Input.IString("x")]),
          Schema.Input.IList([]), Schema.Input.IList([])),
     show(${ints([1])}, Schema.Input.IList([
            Schema.Input.IRecord([Schema.InputField.{key: "name", value: Schema.Input.IString("a")}, Schema.InputField.{key: "tag", value: Schema.Input.IEnum("Green")}]),
            Schema.Input.IRecord([Schema.InputField.{key: "name", value: Schema.Input.IString("a")}, Schema.InputField.{key: "tag", value: Schema.Input.IEnum("Red")}, Schema.InputField.{key: "extra", value: Schema.Input.IBool(true)}]),
         ]), Schema.Input.IList([])),
     show(${ints([1])}, Schema.Input.IList([]), Schema.Input.IList([${ints([1])}, Schema.Input.IList([Schema.Input.IBool(false)])])),
     show(Schema.Input.IString("no"), Schema.Input.IList([]), Schema.Input.IList([])))
}`,
            { '/app/Model.lm': modelModule },
        );
        expect(result).toEqual([
            'type:counts.1|type:counts.2',
            'enum-case:items.0.tag|unknown:items.1.extra',
            'type:grid.1.0',
            'shape:counts',
        ]);
    });

    it('a missing list is `missing`, a missing Option(List) is None', () => {
        const result = execute(
            `import Model
${prelude}
{
    match Schema.decode(Model.schema(), Schema.Input.IRecord([Schema.InputField.{key: "counts", value: ${ints([])}}])) {
        Result.Ok(_) -> "ok"
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
            { '/app/Model.lm': modelModule },
        );
        expect(result).toBe('missing:items|missing:grid|missing:rows');
    });

    it('describes a list as ListKind of its element descriptor', () => {
        const result = execute(
            `import Model
${prelude}
{
    match Schema.describe(Model.schema()) {
        Schema.Descriptor.NominalKind(_, _, Schema.Descriptor.RecordKind(fields)) -> match fields {
            [first, ..._] -> match first.schema {
                Schema.Descriptor.ListKind(Schema.Descriptor.IntegerKind(name)) -> name
                _ -> "other"
            }
            _ -> "empty"
        }
        _ -> "not a record"
    }
}`,
            { '/app/Model.lm': modelModule },
        );
        expect(result).toBe('Int');
    });

    it('a nominal wrapper of a list is a list at the root', () => {
        const result = execute(
            `${prelude}
type Names = List(String)
impl Names {
    derive schema
    fn size(value: Names): Int { let Names.(items) = value
 Schema.itemCount(items) }
}
{
    let schema = Names.schema()
    match Schema.decode(schema, Schema.Input.IList([Schema.Input.IString("a"), Schema.Input.IString("b")])) {
        Result.Ok(value) -> match Schema.encode(schema, value) {
            Result.Ok(encoded) -> "\${Names.size(value)}:\${showInput(encoded)}"
            Result.Err(errors) -> Schema.errorsText(errors)
        }
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
        );
        expect(result).toBe('2:[s:a,s:b,]');
    });

    it('decodes a long list linearly enough to finish', () => {
        const count = 2000;
        const result = execute(
            `import Model
${prelude}
fn build(n: Int, acc: List(Schema.Input)): List(Schema.Input) {
    if n == 0 { acc } else { build(n - 1, [Schema.Input.IInteger("1"), ...acc]) }
}
{
    match Schema.decode(Model.schema(), Schema.Input.IRecord([
        Schema.InputField.{key: "counts", value: Schema.Input.IList(build(${count}, []))},
        Schema.InputField.{key: "items", value: Schema.Input.IList([])},
        Schema.InputField.{key: "grid", value: Schema.Input.IList([])},
        Schema.InputField.{key: "rows", value: Schema.Input.IList([])},
    ])) {
        Result.Ok(value) -> Schema.itemCount(Model.countsOf(value))
        Result.Err(errors) -> -1
    }
}`,
            { '/app/Model.lm': modelModule },
            { maxSteps: 100_000_000 },
        );
        expect(result).toBe(count);
    });
});

describe('derive schema unions: payload cases', () => {
    // Each program is compiled and evaluated afresh, which is slow.
    setDefaultTimeout(60_000);
    const decodeAs = (input: string) =>
        execute(
            `import Shape
${prelude}
{
    match Schema.decode(Shape.schema(), ${input}) {
        Result.Ok(value) -> Shape.describe(value)
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
            { '/app/Shape.lm': shapeModule },
        );
    const case_ = (name: string, ...items: string[]) =>
        `Schema.Input.ICase("${name}", [${items.join(', ')}])`;
    const int = (n: number) => `Schema.Input.IInteger("${n}")`;

    it('decodes nullary, one-payload, two-payload and list/option payload cases', () => {
        expect(decodeAs(case_('Zed'))).toBe('zed');
        expect(decodeAs(case_('Alpha'))).toBe('alpha');
        expect(decodeAs(case_('Circle', int(5)))).toBe('circle 5');
        expect(decodeAs(case_('Rect', int(2), int(3)))).toBe('rect 2x3');
        expect(
            decodeAs(
                case_(
                    'Labeled',
                    'Schema.Input.IString("q")',
                    ints([1, 2]),
                    'Schema.Input.ISome(Schema.Input.IEnum("Blue"))',
                ),
            ),
        ).toBe('labeled q 2 tag');
    });

    it('round trips every case through Schema.encode', () => {
        const inputs = [
            case_('Zed'),
            case_('Circle', int(5)),
            case_('Rect', int(2), int(3)),
            case_('Labeled', 'Schema.Input.IString("q")', ints([]), 'Schema.Input.INone'),
        ];
        const result = execute(
            `import Shape
${prelude}
{
    let schema = Shape.schema()
    let trip = fn (input) {
        match Schema.decode(schema, input) {
            Result.Ok(value) -> match Schema.encode(schema, value) {
                Result.Ok(encoded) -> showInput(encoded) == showInput(input)
                Result.Err(_) -> false
            }
            Result.Err(_) -> false
        }
    }
    [${inputs.map((input) => `trip(${input})`).join(', ')}]
}`,
            { '/app/Shape.lm': shapeModule },
        );
        expect(result).toEqual([true, true, true, true]);
    });

    it('reports union-tag, case-arity, shape and payload errors with indexed paths', () => {
        expect(decodeAs(case_('Nope'))).toBe('union-tag:');
        expect(decodeAs(case_('Zed', int(1)))).toBe('case-arity:');
        expect(decodeAs(case_('Circle'))).toBe('case-arity:');
        expect(decodeAs(case_('Rect', int(1)))).toBe('case-arity:');
        expect(decodeAs(case_('Rect', int(1), int(2), int(3)))).toBe('case-arity:');
        expect(decodeAs('Schema.Input.IEnum("Zed")')).toBe('shape:');
        expect(decodeAs('Schema.Input.IString("x")')).toBe('shape:');
        // Every payload item is checked, each at its own index.
        expect(
            decodeAs(case_('Rect', 'Schema.Input.IBool(true)', 'Schema.Input.IString("s")')),
        ).toBe('type:0|type:1');
        expect(
            decodeAs(
                case_(
                    'Labeled',
                    'Schema.Input.IString("q")',
                    'Schema.Input.IList([Schema.Input.IBool(true)])',
                    'Schema.Input.ISome(Schema.Input.IEnum("Green"))',
                ),
            ),
        ).toBe('type:1.0|enum-case:2');
    }, 180_000);

    it('reports the expected text of the union codes in code-point order', () => {
        const result = execute(
            `import Shape
${prelude}
{
    let expected = fn (input) {
        match Schema.decode(Shape.schema(), input) {
            Result.Ok(_) -> []
            Result.Err(errors) -> texts(errors)
        }
    }
    (expected(${case_('Nope')}), expected(${case_('Rect')}), expected(Schema.Input.IBool(true)))
}`,
            { '/app/Shape.lm': shapeModule },
        );
        expect(result).toEqual([
            ['union-tag=Alpha|Circle|Labeled|Rect|Zed'],
            ['case-arity=2 values'],
            ['shape=union'],
        ]);
    });

    it('publishes cases sorted by name in the descriptor, with descriptions and payloads', () => {
        const result = execute(
            `import Shape
${prelude}
{
    match Schema.describe(Shape.schema()) {
        Schema.Descriptor.NominalKind(_, _, Schema.Descriptor.UnionKind(cases)) -> {
            caseTexts(cases)
        }
        _ -> ["not a union"]
    }
}`,
            { '/app/Shape.lm': shapeModule },
        );
        expect(result).toEqual([
            'Alpha/0/-',
            'Circle/1/-',
            'Labeled/3/-',
            'Rect/2/-',
            'Zed/0/Nothing at all.',
        ]);
    });

    it('a union field of a record is a nominal reference to the union', () => {
        const result = execute(
            `import Shape
type opaque Scene = {shapes: List(Shape), main: Option(Shape)}
impl Scene {
    derive schema
    fn size(value: Scene): Int { let Scene.{shapes} = value
 Schema.itemCount(shapes) }
}
{
    let schema = Scene.schema()
    let input = Schema.Input.IRecord([
        Schema.InputField.{key: "shapes", value: Schema.Input.IList([${case_('Circle', int(1))}, ${case_('Zed')}, ${case_('Circle', 'Schema.Input.IBool(true)')}])},
        Schema.InputField.{key: "main", value: Schema.Input.ISome(${case_('Rect', int(1))})},
    ])
    match Schema.decode(schema, input) {
        Result.Ok(value) -> "\${Scene.size(value)}"
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
            { '/app/Shape.lm': shapeModule },
        );
        expect(result).toBe('type:shapes.2.0|case-arity:main');
    });
});

describe('derive schema lists and unions: rejected shapes', () => {
    it('a cycle with no way out is still a schema-cycle (recursion is accepted only when productive)', () => {
        // A record that holds itself, a union whose only case holds itself, and the pair form.
        for (const source of [
            'type T = {next: T}\nimpl T { derive schema }\n1',
            'type T = [Node(T)]\nimpl T { derive schema }\n1',
            'type T = [Node(T, T)]\nimpl T { derive schema }\n1',
            'type A = [Wrap(B)]\ntype B = {a: A}\nimpl A { derive schema }\nimpl B { derive schema }\n1',
        ])
            expect(codes(source)).toContain('schema-cycle');
        const found = diagnostics('type T = {next: T}\nimpl T { derive schema }\n1');
        expect(found.map((one) => one.message).join('\n')).toContain('ends the recursion');
        // A cycle that has a union case, a list or an option on it is accepted.
        for (const source of [
            'type T = {children: List(T)}\nimpl T { derive schema }\n1',
            'type T = [Leaf, Node(T, T)]\nimpl T { derive schema }\n1',
            'type T = {next: Option(T)}\nimpl T { derive schema }\n1',
            'type A = [Leaf, Many(List(B))]\ntype B = {a: A}\nimpl A { derive schema }\nimpl B { derive schema }\n1',
        ])
            expect(codes(source)).toEqual([]);
    });

    it('a structural union in a field is schema-unsupported with its hint', () => {
        const found = diagnostics('type S = {x: [A, B(Int)]}\nimpl S { derive schema }\n1');
        expect(found.map((one) => one.code)).toContain('schema-unsupported');
        expect(found.map((one) => one.message).join('\n')).toContain('a structural union');
        expect(found.map((one) => one.message).join('\n')).toContain('declare a nominal type');
        // A structural union as a list element is a field position too.
        expect(codes('type S = {x: List([A, B])}\nimpl S { derive schema }\n1')).toContain(
            'schema-unsupported',
        );
        // A structural union inside a payload.
        expect(codes('type S = [P([A, B])]\nimpl S { derive schema }\n1')).toContain(
            'schema-unsupported',
        );
    });

    it('keeps rejecting Vector, a wrongly parameterized List and a missing nested permission', () => {
        expect(codes('type S = {x: Vector(U8)}\nimpl S { derive schema }\n1')).toContain(
            'schema-unsupported',
        );
        expect(
            codes('type S = {x: List(Int, Int)}\nimpl S { derive schema }\n1').length,
        ).toBeGreaterThan(0);
        expect(
            codes('type Inner = {n: Int}\ntype S = [P(Inner)]\nimpl S { derive schema }\n1'),
        ).toContain('schema-missing-permission');
        expect(
            codes('type Inner = {n: Int}\ntype S = {xs: List(Inner)}\nimpl S { derive schema }\n1'),
        ).toContain('schema-missing-permission');
    });

    it('names the payload path in a diagnostic', () => {
        const found = diagnostics('type S = [P(Int, () ={![]}> Int)]\nimpl S { derive schema }\n1');
        expect(found.map((one) => one.message).join('\n')).toContain('`P.1`');
    });

    it('rejects defaults for list and union fields with schema-default-unsupported', () => {
        expect(codes('type S = {xs: List(Int) = []}\nimpl S { derive schema }\n1')).toContain(
            'schema-default-unsupported',
        );
        expect(
            codes(
                'type U = [A, B(Int)]\nimpl U { derive schema }\ntype S = {u: U = U.A}\nimpl S { derive schema }\n1',
            ),
        ).toContain('schema-default-unsupported');
    });
});

// ---- Recursive types (platform unions 04, stage 5) ----

const recursiveModule = `type Tree = [Leaf(Int), Branch(List(Tree))]
impl Tree { derive schema }
type Chain = [End, Link(Int, Chain)]
impl Chain { derive schema }
/// The first of a mutually recursive pair.
type A = [AEnd, AMore(B)]
type B = {items: List(A), n: Int}
impl A { derive schema }
impl B { derive schema }
type Doc = {title: String, body: Option(Doc), kids: List(Doc), tree: Tree}
impl Doc { derive schema }
type Forest = List(Tree)
impl Forest { derive schema }
`;

const leaf = (n: number) => `Schema.Input.ICase("Leaf", [Schema.Input.IInteger("${n}")])`;
const branch = (...kids: string[]) =>
    `Schema.Input.ICase("Branch", [Schema.Input.IList([${kids.join(', ')}])])`;

// A descriptor as text, to see where the back-edges are.
const descriptorText = `
fn dtext(d: Schema.Descriptor): String {
    match d {
        Schema.Descriptor.NominalKind(name, _, inner) -> "nominal:\${name}(\${dtext(inner)})"
        Schema.Descriptor.RefKind(name) -> "ref:\${name}"
        Schema.Descriptor.UnionKind(cases) -> "union[\${ucases(cases)}]"
        Schema.Descriptor.RecordKind(fields) -> "record[\${fcases(fields)}]"
        Schema.Descriptor.ListKind(inner) -> "list(\${dtext(inner)})"
        Schema.Descriptor.OptionKind(inner) -> "option(\${dtext(inner)})"
        _ -> "leaf"
    }
}
fn ucases(cases: List(Schema.UnionCase)): String {
    match cases {
        [] -> ""
        [c, ...rest] -> "\${c.key}(\${dlist(c.payload)}),\${ucases(rest)}"
    }
}
fn dlist(items: List(Schema.Descriptor)): String {
    match items {
        [] -> ""
        [c, ...rest] -> "\${dtext(c)};\${dlist(rest)}"
    }
}
fn fcases(fields: List(Schema.Field)): String {
    match fields {
        [] -> ""
        [f, ...rest] -> "\${f.key}:\${dtext(f.schema)},\${fcases(rest)}"
    }
}
`;

describe('derive schema recursion: the Laminar codec', () => {
    const roundTrip = (rootType: string, input: string) =>
        execute(
            `${recursiveModule}
${prelude}
{
    let input = ${input}
    match Schema.decode(${rootType}.schema(), input) {
        Result.Ok(value) -> match Schema.encode(${rootType}.schema(), value) {
            Result.Ok(back) -> "\${showInput(back)}|\${showInput(input)}"
            Result.Err(errors) -> "encode:\${Schema.errorsText(errors)}"
        }
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
        ) as string;
    const same = (text: string) => {
        const [back, input] = text.split('|');
        expect(text.includes('|')).toBe(true);
        expect(back).toBe(input!);
    };

    it('round trips a Tree through a list, a Chain (direct recursion) and a mutual pair', () => {
        same(roundTrip('Tree', branch(leaf(1), branch(), branch(leaf(2), branch(leaf(3))))));
        same(roundTrip('Tree', leaf(9)));
        same(
            roundTrip(
                'Chain',
                `Schema.Input.ICase("Link", [Schema.Input.IInteger("1"), Schema.Input.ICase("Link", [Schema.Input.IInteger("2"), Schema.Input.ICase("End", [])])])`,
            ),
        );
        same(
            roundTrip(
                'A',
                `Schema.Input.ICase("AMore", [Schema.Input.IRecord([Schema.InputField.{key: "items", value: Schema.Input.IList([Schema.Input.ICase("AEnd", []), Schema.Input.ICase("AMore", [Schema.Input.IRecord([Schema.InputField.{key: "items", value: Schema.Input.IList([])}, Schema.InputField.{key: "n", value: Schema.Input.IInteger("2")}])])])}, Schema.InputField.{key: "n", value: Schema.Input.IInteger("1")}])])`,
            ),
        );
    });

    it('round trips a recursive record field, an option of itself and a list of itself', () => {
        const doc = (title: string, body: string, kids: string[], tree = leaf(0)) =>
            `Schema.Input.IRecord([Schema.InputField.{key: "title", value: Schema.Input.IString("${title}")}, Schema.InputField.{key: "body", value: ${body}}, Schema.InputField.{key: "kids", value: Schema.Input.IList([${kids.join(', ')}])}, Schema.InputField.{key: "tree", value: ${tree}}])`;
        const inner = doc('inner', 'Schema.Input.INone', []);
        same(
            roundTrip(
                'Doc',
                doc('outer', `Schema.Input.ISome(${inner})`, [
                    inner,
                    doc('b', 'Schema.Input.INone', [], branch(leaf(5))),
                ]),
            ),
        );
        // A nominal that wraps a list of a recursive type.
        same(roundTrip('Forest', `Schema.Input.IList([${leaf(1)}, ${branch(leaf(2))}])`));
    });

    it('reports an error deep in a tree at its path', () => {
        expect(
            roundTrip(
                'Tree',
                branch(leaf(1), branch(`Schema.Input.ICase("Leaf", [Schema.Input.IBool(true)])`)),
            ),
        ).toBe('type:0.1.0.0.0');
        expect(roundTrip('Tree', `Schema.Input.ICase("Nope", [])`)).toBe('union-tag:');
    });

    it('describes a recursive type finitely, with a RefKind at each back-edge', () => {
        const result = execute(
            `${recursiveModule}
${prelude}
${descriptorText}
[
    dtext(Schema.describe(Tree.schema())),
    dtext(Schema.describe(Chain.schema())),
    dtext(Schema.describe(A.schema())),
    dtext(Schema.describe(B.schema())),
    dtext(Schema.describe(Doc.schema())),
]`,
        ) as string[];
        expect(result).toEqual([
            'nominal:Tree(union[Branch(list(ref:Tree);),Leaf(leaf;),])',
            'nominal:Chain(union[End(),Link(leaf;ref:Chain;),])',
            'nominal:A(union[AEnd(),AMore(nominal:B(record[items:list(ref:A),n:leaf,]);),])',
            'nominal:B(record[items:list(nominal:A(union[AEnd(),AMore(ref:B;),])),n:leaf,])',
            'nominal:Doc(record[title:leaf,body:option(ref:Doc),kids:list(ref:Doc),tree:' +
                'nominal:Tree(union[Branch(list(ref:Tree);),Leaf(leaf;),])' +
                ',])',
        ]);
    });

    it('decodes and encodes a tree nested 150 levels deep', () => {
        const result = execute(
            `${recursiveModule}
${prelude}
fn deepTree(n: Int): Schema.Input {
    if n == 0 { ${leaf(0)} } else { Schema.Input.ICase("Branch", [Schema.Input.IList([deepTree(n - 1)])]) }
}
{
    let input = deepTree(150)
    match Schema.decode(Tree.schema(), input) {
        Result.Ok(value) -> match Schema.encode(Tree.schema(), value) {
            Result.Ok(back) -> showInput(back) == showInput(input)
            Result.Err(_) -> false
        }
        Result.Err(_) -> false
    }
}`,
            {},
            { maxSteps: 400_000_000 },
        );
        expect(result).toBe(true);
    });
});
