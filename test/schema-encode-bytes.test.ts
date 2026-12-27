// Standard library Phase 4: Schema.encodeBytes writes the canonical Input transport bytes from a
// typed value, matching the generated JavaScript encodeInput byte for byte and round-tripping
// through Schema.decodeBytes. Record Input values are ordered lists of Schema.InputField records,
// so entry order and duplicate keys survive the binary codec.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { analyzeProgram, checkProgram, MemoryModuleHost } from './module-check.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { generateSchemaArtifact } from '../src/schema-js.ts';
import { declarationIdentity } from '../src/frontend/identity.ts';
import { compareModuleBackends, moduleBackends } from './backend/module-backends.ts';

setDefaultTimeout(300_000);

const files = {
    '/app/Mode.lm': `type Mode = [Compact, Full]
impl Mode { derive schema }
`,
    '/app/Shape.lm': `type Shape = [
    Dot,
    Pair(Int, String),
    Nest(List(Shape)),
]
impl Shape { derive schema }
`,
    '/app/Model.lm': `import Shape
import Mode

type Model = {
    flag: Bool,
    text: String,
    i: Int,
    u8: U8,
    u32: U32,
    u64: U64,
    ratio: Float,
    mode: Mode,
    note: Option(Option(String)),
    xs: List(U64),
    shape: Shape,
    retries: U8 = 3,
    zero: Float = -0.0,
}
impl Model { derive schema }
`,
    '/app/Chain.lm': `type Chain = [End, Link(Int, Chain)]
impl Chain { derive schema }
`,
    '/app/Big.lm': `type Big = {text: String}
impl Big { derive schema }
`,
};

const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const host = () => new MemoryModuleHost(files);
const check = (text: string, ints?: 'default' | 'exact') =>
    checkProgram(root(text), { host: host(), ...(ints ? { ints } : {}) });
const execute = (text: string, ints?: 'default' | 'exact') =>
    executeTypedProgram(check(text, ints), { maxSteps: 2_000_000_000 });

type JsResult = {
    ok: boolean;
    bytes?: Uint8Array;
    errors?: { path: string[]; code: string; expected: string }[];
};
const encoderOf = (ints?: 'default' | 'exact') => {
    const analysis = analyzeProgram(root('import Model\nimport Mode\nimport Shape\n1'), {
        host: host(),
        ...(ints ? { ints } : {}),
    });
    const artifact = generateSchemaArtifact(
        analysis.interfaces.values(),
        declarationIdentity('/app/Model.lm', ['Model']),
        { typeName: 'ModelInput', ...(ints ? { ints } : {}) },
    );
    return new Function(`${artifact.runtime}\nreturn ${artifact.encodeInput};`)() as (
        value: unknown,
    ) => JsResult;
};

const helpers = `import Model
import Mode
import Shape
import Chain
import Big
fn listOf(i: Int, mut ~bytes: mut ~Vector(U8), acc: List(Int)): List(Int) {
    if i < 0 { acc } else {
        let byte = try { Int.fromInteger(dup(~bytes[i])) } catch { _ -> 0 - 3 }
        listOf(i - 1, ~bytes, [byte, ...acc])
    }
}
fn bytesList(bytes: Vector(U8)): List(Int) {
    let mut out = dup(bytes)
    listOf(Vector.size(~out) - 1, ~out, [])
}
fn bytesOf(result: Result(Vector(U8), List(Schema.ValidationError))): List(Int) {
    match result {
        Result.Ok(bytes) -> bytesList(bytes)
        Result.Err(_) -> [0 - 1]
    }
}
fn negativeFloat(f: Float): Bool {
    try { 1.0 / f < 0.0 } catch { _ -> false }
}
fn showShapes(items: List(Shape), acc: String): String {
    match items {
        [] -> acc
        [item, ...rest] -> showShapes(rest, if acc == "" { showShape(item) } else { "\${acc},\${showShape(item)}" })
    }
}
fn showShape(shape: Shape): String {
    match shape {
        Shape.Dot -> "dot"
        Shape.Pair(n, text) -> "pair:\${n}:\${text}"
        Shape.Nest(items) -> "nest:[\${showShapes(items, "")}]"
    }
}
fn summary(value: Model): String {
    let Model.{flag, text, i, u8, u32, u64, ratio, mode, note, xs, shape, retries, zero} = value
    let modes = match mode {
        Mode.Compact -> "C"
        Mode.Full -> "F"
    }
    let notes = match note {
        Option.None -> "none"
        Option.Some(Option.None) -> "some-none"
        Option.Some(Option.Some(inner)) -> "some-\${inner}"
    }
    "\${flag}|\${text}|\${i}|\${u8}|\${u32}|\${u64}|\${negativeFloat(ratio)}|\${negativeFloat(zero)}|\${modes}|\${notes}|\${Schema.itemCount(xs)}|\${showShape(shape)}|\${retries}"
}
`;

const encodeProgram = (valueExpr: string) => `${helpers}
{
    let schema = Model.schema()
    let value = ${valueExpr}
    match Schema.encodeBytes(schema, value) {
        Result.Ok(bytes) -> {
            let mut out = dup(bytes)
            (bytesList(bytes), match Schema.decodeBytes(schema, ~out) {
                Result.Ok(again) -> summary(again)
                Result.Err(errors) -> Schema.errorsText(errors)
            })
        }
        Result.Err(errors) -> ([0 - 1], Schema.errorsText(errors))
    }
}`;

const allTagsExternal = (overrides: Record<string, unknown> = {}) => ({
    flag: true,
    text: 'héllo 🐈',
    i: '9007199254740991',
    u8: 255,
    u32: 4294967295,
    u64: '18446744073709551615',
    ratio: -0,
    mode: 'Full',
    note: { tag: 'Some', value: { tag: 'None' } },
    xs: ['0', '18446744073709551615'],
    shape: { tag: 'Pair', items: ['7', 'x'] },
    retries: 9,
    zero: 0,
    ...overrides,
});

const allTagsValue = `Model.{
    flag: true,
    text: "héllo 🐈",
    i: 9007199254740991,
    u8: 255,
    u32: 4294967295,
    u64: 18446744073709551615,
    ratio: 0.0 * (0.0 - 1.0),
    mode: Mode.Full,
    note: Option.Some(Option.None),
    xs: [0, 18446744073709551615],
    shape: Shape.Pair(7, "x"),
    retries: 9,
    zero: 0.0,
}`;
const allTagsSummary =
    'true|héllo 🐈|9007199254740991|255|4294967295|18446744073709551615|true|false|F|some-none|2|pair:7:x|9';

describe('Schema.encodeBytes: canonical writer parity', () => {
    it('writes every Input tag like the generated encoder and round-trips', () => {
        const js = encoderOf()(allTagsExternal());
        expect(js.ok).toBe(true);
        const [bytes, summary] = execute(encodeProgram(allTagsValue)) as [number[], string];
        expect(bytes).toEqual([...js.bytes!]);
        expect(summary).toBe(allTagsSummary);
    });

    it('writes nested options, recursive union payloads and list payloads like the generated encoder', () => {
        const external = allTagsExternal({
            text: '',
            i: '-9007199254740991',
            ratio: 1.5,
            note: { tag: 'Some', value: { tag: 'Some', value: 'inner' } },
            xs: ['1', '2', '3'],
            shape: {
                tag: 'Nest',
                items: [
                    [
                        { tag: 'Dot' },
                        { tag: 'Pair', items: ['1', 'a'] },
                        { tag: 'Nest', items: [[]] },
                    ],
                ],
            },
        });
        const js = encoderOf()(external);
        expect(js.ok).toBe(true);
        const value = `Model.{
            flag: true,
            text: "",
            i: 0 - 9007199254740991,
            u8: 255,
            u32: 4294967295,
            u64: 18446744073709551615,
            ratio: 1.5,
            mode: Mode.Full,
            note: Option.Some(Option.Some("inner")),
            xs: [1, 2, 3],
            shape: Shape.Nest([Shape.Dot, Shape.Pair(1, "a"), Shape.Nest([])]),
            retries: 9,
            zero: 0.0,
        }`;
        const [bytes, summary] = execute(encodeProgram(value)) as [number[], string];
        expect(bytes).toEqual([...js.bytes!]);
        expect(summary).toBe(
            'true||-9007199254740991|255|4294967295|18446744073709551615|false|false|F|some-inner|3|nest:[dot,pair:1:a,nest:[]]|9',
        );
    });

    it('encodes defaulted fields, including a signed-zero default, like the generated encoder', () => {
        const external = Object.fromEntries(
            Object.entries(allTagsExternal()).filter(
                ([key]) => key !== 'retries' && key !== 'zero',
            ),
        );
        const js = encoderOf()(external);
        expect(js.ok).toBe(true);
        const input = `Schema.Input.IRecord([
            Schema.InputField.{key: "flag", value: Schema.Input.IBool(true)},
            Schema.InputField.{key: "text", value: Schema.Input.IString("héllo 🐈")},
            Schema.InputField.{key: "i", value: Schema.Input.IInteger("9007199254740991")},
            Schema.InputField.{key: "u8", value: Schema.Input.IInteger("255")},
            Schema.InputField.{key: "u32", value: Schema.Input.IInteger("4294967295")},
            Schema.InputField.{key: "u64", value: Schema.Input.IInteger("18446744073709551615")},
            Schema.InputField.{key: "ratio", value: Schema.Input.IFloat(0.0 * (0.0 - 1.0))},
            Schema.InputField.{key: "mode", value: Schema.Input.IEnum("Full")},
            Schema.InputField.{key: "note", value: Schema.Input.ISome(Schema.Input.INone)},
            Schema.InputField.{key: "xs", value: Schema.Input.IList([Schema.Input.IInteger("0"), Schema.Input.IInteger("18446744073709551615")])},
            Schema.InputField.{key: "shape", value: Schema.Input.ICase("Pair", [Schema.Input.IInteger("7"), Schema.Input.IString("x")])},
        ])`;
        const [bytes, summary] = execute(`${helpers}
{
    let schema = Model.schema()
    match Schema.decode(schema, ${input}) {
        Result.Ok(value) -> match Schema.encodeBytes(schema, value) {
            Result.Ok(bytes) -> {
                let mut out = dup(bytes)
                (bytesList(bytes), match Schema.decodeBytes(schema, ~out) {
                    Result.Ok(again) -> summary(again)
                    Result.Err(errors) -> Schema.errorsText(errors)
                })
            }
            Result.Err(errors) -> ([0 - 1], Schema.errorsText(errors))
        }
        Result.Err(errors) -> ([0 - 1], Schema.errorsText(errors))
    }
}`) as [number[], string];
        expect(bytes).toEqual([...js.bytes!]);
        expect(summary).toBe(
            'true|héllo 🐈|9007199254740991|255|4294967295|18446744073709551615|true|true|F|some-none|2|pair:7:x|3',
        );
    });

    it('keeps exact 64-bit Int extremes byte-for-byte with the exact encoder', () => {
        const external = allTagsExternal({
            i: '9223372036854775807',
        });
        const js = encoderOf('exact')(external);
        expect(js.ok).toBe(true);
        const value = `Model.{
            flag: true, text: "héllo 🐈", i: 9223372036854775807,
            u8: 255, u32: 4294967295, u64: 18446744073709551615,
            ratio: 0.0 * (0.0 - 1.0), mode: Mode.Full,
            note: Option.Some(Option.None), xs: [0, 18446744073709551615],
            shape: Shape.Pair(7, "x"), retries: 9, zero: 0.0,
        }`;
        const [bytes, summary] = execute(encodeProgram(value), 'exact') as [number[], string];
        expect(bytes).toEqual([...js.bytes!]);
        expect(summary).toBe(allTagsSummary.replace('9007199254740991', '9223372036854775807'));

        const externalMin = allTagsExternal({
            i: '-9223372036854775808',
        });
        const jsMin = encoderOf('exact')(externalMin);
        expect(jsMin.ok).toBe(true);
        const lower = `Model.{
            flag: true, text: "héllo 🐈", i: 0 - 9223372036854775807 - 1,
            u8: 255, u32: 4294967295, u64: 18446744073709551615,
            ratio: 0.0 * (0.0 - 1.0), mode: Mode.Full,
            note: Option.Some(Option.None), xs: [0, 18446744073709551615],
            shape: Shape.Pair(7, "x"), retries: 9, zero: 0.0,
        }`;
        const [lowerBytes, lowerSummary] = execute(encodeProgram(lower), 'exact') as [
            number[],
            string,
        ];
        expect(lowerBytes).toEqual([...jsMin.bytes!]);
        expect(lowerSummary).toBe(
            allTagsSummary.replace('9007199254740991', '-9223372036854775808'),
        );
    });

    it('agrees on signed zero at the byte level across backends', async () => {
        const program = check(`${helpers}
fn model(ratio: Float): Model {
    Model.{
        flag: true, text: "s", i: 0, u8: 0, u32: 0, u64: 0, ratio: ratio,
        mode: Mode.Compact, note: Option.Some(Option.None), xs: [],
        shape: Shape.Dot, retries: 3, zero: 0.0 * (0.0 - 1.0),
    }
}
{
    let schema = Model.schema()
    let zero = match Schema.encodeBytes(schema, model(0.0)) {
        Result.Ok(bytes) -> bytesList(bytes)
        Result.Err(_) -> [0 - 1]
    }
    let negative = match Schema.encodeBytes(schema, model(0.0 * (0.0 - 1.0))) {
        Result.Ok(bytes) -> bytesList(bytes)
        Result.Err(_) -> [0 - 1]
    }
    (zero, negative)
}`);
        const encoder = encoderOf();
        const expected = (ratio: number) => {
            const value = allTagsExternal({
                flag: true,
                text: 's',
                i: '0',
                u8: 0,
                u32: 0,
                u64: '0',
                ratio,
                mode: 'Compact',
                note: { tag: 'Some', value: { tag: 'None' } },
                xs: [],
                shape: { tag: 'Dot' },
                retries: 3,
                zero: -0,
            });
            const encoded = encoder(value);
            expect(encoded.ok).toBe(true);
            return [...encoded.bytes!];
        };
        await compareModuleBackends(moduleBackends, program, [expected(0), expected(-0)]);
    });
});

describe('Schema.encodeBytes: limits', () => {
    it('enforces the depth limit before writing', () => {
        const source = `${helpers}
fn chain(n: Int, inner: Chain): Chain {
    if n == 0 { inner } else { Chain.Link(1, chain(n - 1, inner)) }
}
fn show(result: Result(Vector(U8), List(Schema.ValidationError))): String {
    match result {
        Result.Ok(bytes) -> {
            let mut out = dup(bytes)
            "\${Vector.size(~out)}"
        }
        Result.Err(errors) -> match errors {
            [] -> "empty"
            [e, ..._] -> "\${e.code}:\${e.expected}"
        }
    }
}
{
    (show(Schema.encodeBytes(Chain.schema(), chain(64, Chain.End))),
     show(Schema.encodeBytes(Chain.schema(), chain(65, Chain.End))))
}`;
        expect(execute(source)).toEqual(['1228', 'transport-depth:nested at most 64 deep']);
    });

    it('enforces the byte limit before allocating', () => {
        const source = `${helpers}
fn grow(s: String, n: Int): String {
    if n == 0 { s } else { grow("\${s}\${s}", n - 1) }
}
fn show(result: Result(Vector(U8), List(Schema.ValidationError))): String {
    match result {
        Result.Ok(bytes) -> {
            let mut out = dup(bytes)
            "ok:\${Vector.size(~out)}"
        }
        Result.Err(errors) -> match errors {
            [] -> "empty"
            [e, ..._] -> "\${e.code}:\${e.expected}"
        }
    }
}
{
    show(Schema.encodeBytes(Big.schema(), Big.{text: grow("a", 20)}))
}`;
        expect(execute(source)).toBe('transport-too-large:at most 1048576 bytes');
    });

    it('enforces the list and record entry limits before sizing or allocating', async () => {
        const listSource = `${helpers}
fn many(n: Int, acc: List(Schema.Input)): List(Schema.Input) {
    if n == 0 { acc } else { many(n - 1, [Schema.Input.INone, ...acc]) }
}
fn show(result: Result(Vector(U8), List(Schema.ValidationError))): String {
    match result {
        Result.Ok(_) -> "ok"
        Result.Err(errors) -> match errors {
            [] -> "empty"
            [e, ..._] -> "\${e.code}:\${e.expected}"
        }
    }
}
{
    show(Schema.encodeInputBytes(Schema.Input.IList(many(1048577, []))))
}`;
        await compareModuleBackends(
            ['ts'],
            check(listSource),
            'transport-too-large:a bounded list',
        );

        const recordSource = `${helpers}
fn many(n: Int, acc: List(Schema.InputField)): List(Schema.InputField) {
    if n == 0 { acc } else {
        many(n - 1, [Schema.InputField.{key: "k", value: Schema.Input.INone}, ...acc])
    }
}
fn show(result: Result(Vector(U8), List(Schema.ValidationError))): String {
    match result {
        Result.Ok(_) -> "ok"
        Result.Err(errors) -> match errors {
            [] -> "empty"
            [e, ..._] -> "\${e.code}:\${e.expected}"
        }
    }
}
{
    show(Schema.encodeInputBytes(Schema.Input.IRecord(many(1048577, []))))
}`;
        await compareModuleBackends(
            ['ts'],
            check(recordSource),
            'transport-too-large:a bounded record',
        );

        const payloadSource = `${helpers}
fn many(n: Int, acc: List(Schema.Input)): List(Schema.Input) {
    if n == 0 { acc } else { many(n - 1, [Schema.Input.INone, ...acc]) }
}
fn show(result: Result(Vector(U8), List(Schema.ValidationError))): String {
    match result {
        Result.Ok(_) -> "ok"
        Result.Err(errors) -> match errors {
            [] -> "empty"
            [e, ..._] -> "\${e.code}:\${e.expected}"
        }
    }
}
{
    show(Schema.encodeInputBytes(Schema.Input.ICase("Tag", many(1048577, []))))
}`;
        await compareModuleBackends(
            ['ts'],
            check(payloadSource),
            'transport-too-large:a bounded payload',
        );
    });

    it('rejects a non-finite float', () => {
        const source = `${helpers}
fn blow(x: Float, times: Int): Float { if times == 0 { x } else { blow(x * x, times - 1) } }
fn show(result: Result(Vector(U8), List(Schema.ValidationError))): String {
    match result {
        Result.Ok(_) -> "ok"
        Result.Err(errors) -> match errors {
            [] -> "empty"
            [e, ..._] -> "\${e.code}:\${e.expected}"
        }
    }
}
{
    show(Schema.encodeInputBytes(Schema.Input.IList([Schema.Input.IFloat(blow(10.0, 10))])))
}`;
        expect(execute(source)).toBe('non-finite:a finite value');
    });
});

describe('Schema.encodeInputBytes: record order and duplicate keys', () => {
    it('writes ordered InputField entries and reads them back in order', () => {
        const source = `${helpers}
fn keys(entries: List(Schema.InputField), acc: String): String {
    match entries {
        [] -> acc
        [field, ...rest] -> keys(rest, if acc == "" { field.key } else { "\${acc},\${field.key}" })
    }
}
fn entriesSchema(): Schema(String) {
    let descriptor = Schema.recordKind([])
    let decode = fn (input: Schema.Input): Result(String, List(Schema.ValidationError)) {
        match input {
            Schema.Input.IRecord(entries) -> Result.Ok(keys(entries, ""))
            _ -> Result.Err([Schema.error([], "shape", "record")])
        }
    }
    let encode = fn (value: String): Result(Schema.Input, List(Schema.ValidationError)) {
        Result.Ok(Schema.Input.IString(value))
    }
    Schema.make(descriptor, decode, encode)
}
{
    let input = Schema.Input.IRecord([
        Schema.InputField.{key: "b", value: Schema.Input.IString("1")},
        Schema.InputField.{key: "a", value: Schema.Input.IBool(true)},
        Schema.InputField.{key: "b", value: Schema.Input.IString("2")},
    ])
    match Schema.encodeInputBytes(input) {
        Result.Ok(bytes) -> {
            let mut out = dup(bytes)
            (bytesList(bytes), match Schema.decodeBytes(entriesSchema(), ~out) {
                Result.Ok(keys) -> keys
                Result.Err(errors) -> Schema.errorsText(errors)
            })
        }
        Result.Err(errors) -> ([0 - 1], Schema.errorsText(errors))
    }
}`;
        const [bytes, keys] = execute(source) as [number[], string];
        const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
        const text = (value: string) => [...u32(value.length), ...Buffer.from(value)];
        expect(bytes).toEqual([
            5,
            ...u32(3),
            ...text('b'),
            2,
            ...text('1'),
            ...text('a'),
            1,
            1,
            ...text('b'),
            2,
            ...text('2'),
        ]);
        expect(keys).toBe('b,a,b');
    });
});
