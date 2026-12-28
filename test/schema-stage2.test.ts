// Stage 2 of docs/done/derive-schema-plan.md: compiler derivation and module boundaries.
//
// The generated `T.schema()` member is ordinary checked source. These tests run it on the
// reference evaluator in dual mode, and inspect the published capability summaries directly.
import { describe, expect, it } from 'bun:test';
import { analyzeProgram, checkProgram, MemoryModuleHost } from './module-check.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { CompileError } from './backend/checked-source.ts';
import { declarationIdentity } from '../src/frontend/identity.ts';

const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const program = (text: string, files: Record<string, string> = {}, pure = false) =>
    checkProgram(root(text), { host: new MemoryModuleHost(files), pure });
const execute = (text: string, files: Record<string, string> = {}) =>
    executeTypedProgram(program(text, files));
const codes = (text: string, files: Record<string, string> = {}, pure = false) => {
    try {
        program(text, files, pure);
        return [];
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        return error.diagnostics.map((diagnostic) => diagnostic.code);
    }
};

const settingsModule = `type Mode = [Compact, Full]
impl Mode {
    derive schema
    fn compact(value: Mode): Bool { match value { Mode.Compact -> true
 Mode.Full -> false } }
}
type opaque Settings = {title: String, width: U32, mode: Mode, note: Option(String)}

impl Settings {
    derive schema
    fn titleOf(value: Settings): String { let Settings.{title} = value
 title }
    fn widthOf(value: Settings): U32 { let Settings.{width} = value
 width }
    fn compactOf(value: Settings): Bool {
        let Settings.{mode} = value
        Mode.compact(mode)
    }
    fn noteOf(value: Settings): Option(String) { let Settings.{note} = value
 note }
}
`;

describe('derive schema stage 2: derivation and reference evaluation', () => {
    it('decodes a record, an enum, an option and a nested nominal through the capability', () => {
        const result = execute(
            `import Settings
{
    let schema = Settings.schema()
    let decoded = Schema.decode(schema, Schema.Input.IRecord([
        Schema.InputField.{key: "title", value: Schema.Input.IString("Hi")},
        Schema.InputField.{key: "width", value: Schema.Input.IInteger("3840")},
        Schema.InputField.{key: "mode", value: Schema.Input.IEnum("Compact")},
    ]))
    match decoded {
        Result.Ok(value) -> {
            let note = match Settings.noteOf(value) {
                Option.None -> "none"
                Option.Some(_) -> "some"
            }
            "\${Settings.titleOf(value)}/\${Settings.widthOf(value)}/\${Settings.compactOf(value)}/\${note}"
        }
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
            { '/app/Settings.lm': settingsModule },
        );
        expect(result).toBe('Hi/3840/true/none');
    });

    it('rejects missing, unknown, duplicate, mistyped and non-canonical input', () => {
        const result = execute(
            `import Settings
{
    let schema = Settings.schema()
    let show = fn (entries) {
        match Schema.decode(schema, Schema.Input.IRecord(entries)) {
            Result.Ok(_) -> "ok"
            Result.Err(errors) -> Schema.errorsText(errors)
        }
    }
    (show([Schema.InputField.{key: "title", value: Schema.Input.IString("a")}]),
     show([Schema.InputField.{key: "title", value: Schema.Input.IString("a")}, Schema.InputField.{key: "width", value: Schema.Input.IInteger("1")},
           Schema.InputField.{key: "mode", value: Schema.Input.IEnum("Compact")}, Schema.InputField.{key: "extra", value: Schema.Input.IBool(true)}]),
     show([Schema.InputField.{key: "title", value: Schema.Input.IString("a")}, Schema.InputField.{key: "title", value: Schema.Input.IString("b")},
           Schema.InputField.{key: "width", value: Schema.Input.IInteger("1")}, Schema.InputField.{key: "mode", value: Schema.Input.IEnum("Compact")}]),
     show([Schema.InputField.{key: "title", value: Schema.Input.IBool(true)}, Schema.InputField.{key: "width", value: Schema.Input.IInteger("1")},
           Schema.InputField.{key: "mode", value: Schema.Input.IEnum("Compact")}]),
     show([Schema.InputField.{key: "title", value: Schema.Input.IString("a")}, Schema.InputField.{key: "width", value: Schema.Input.IInteger("01")},
           Schema.InputField.{key: "mode", value: Schema.Input.IEnum("Compact")}]),
     show([Schema.InputField.{key: "title", value: Schema.Input.IString("a")}, Schema.InputField.{key: "width", value: Schema.Input.IInteger("1")},
           Schema.InputField.{key: "mode", value: Schema.Input.IEnum("Wide")}]))
}`,
            { '/app/Settings.lm': settingsModule },
        );
        expect(result).toEqual([
            'missing:width|missing:mode',
            'unknown:extra',
            'duplicate:title',
            'type:title',
            'canonical-integer:width',
            'enum-case:mode',
        ]);
    });

    it('round trips encode and decode, including exact U64 text and nested options', () => {
        const files = {
            '/app/Settings.lm': `type opaque Settings = {title: String, count: U64, maybe: Option(Option(U64))}
impl Settings {
    derive schema
    fn titleOf(value: Settings): String { let Settings.{title} = value
 title }
    fn countOf(value: Settings): U64 { let Settings.{count} = value
 count }
    fn maybeOf(value: Settings): Option(Option(U64)) { let Settings.{maybe} = value
 maybe }
}
`,
        };
        const result = execute(
            `import Settings
{
    let schema = Settings.schema()
    let input = Schema.Input.IRecord([
        Schema.InputField.{key: "title", value: Schema.Input.IString("Hi")},
        Schema.InputField.{key: "count", value: Schema.Input.IInteger("18446744073709551615")},
        Schema.InputField.{key: "maybe", value: Schema.Input.ISome(Schema.Input.ISome(Schema.Input.IInteger("42")))},
    ])
    match Schema.decode(schema, input) {
        Result.Ok(value) -> match Schema.encode(schema, value) {
            Result.Ok(round) -> match Schema.decode(schema, round) {
                Result.Ok(again) -> {
                    let nested = match Settings.maybeOf(again) {
                        Option.None -> "none"
                        Option.Some(Option.None) -> "some-none"
                        Option.Some(Option.Some(value)) -> "some-\${value}"
                    }
                    "\${Settings.titleOf(again)}/\${Settings.countOf(again)}/\${nested}"
                }
                Result.Err(errors) -> Schema.errorsText(errors)
            }
            Result.Err(errors) -> Schema.errorsText(errors)
        }
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
            files,
        );
        expect(result).toBe('Hi/18446744073709551615/some-42');
    });

    it('describes a transparent nominal wrapper without losing its identity', () => {
        const result = execute(
            `type UserId = U32
impl UserId {
    derive schema
    fn valueOf(id: UserId): U32 { let UserId.(value) = id
 value }
}
{
    let schema = UserId.schema()
    let described = match Schema.describe(schema) {
        Schema.Descriptor.NominalKind(name, _, inner) -> match inner {
            Schema.Descriptor.IntegerKind(unitName) -> "\${name}:\${unitName}"
            _ -> "inner"
        }
        _ -> "node"
    }
    let decoded = match Schema.decode(schema, Schema.Input.IInteger("7")) {
        Result.Ok(value) -> "\${UserId.valueOf(value)}"
        Result.Err(errors) -> Schema.errorsText(errors)
    }
    (described, decoded)
}`,
        );
        expect(result).toEqual(['UserId:U32', '7']);
    });

    it('supports an empty record', () => {
        const result = execute(
            `type Empty = {}
impl Empty {
    derive schema
}
{
    match Schema.decode(Empty.schema(), Schema.Input.IRecord([])) {
        Result.Ok(_) -> "ok"
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
        );
        expect(result).toBe('ok');
    });

    it('derives a nested type through the impl that declares it', () => {
        const settings = `type opaque Settings = {mode: Settings.Mode}
impl Settings {
    type Mode = [Compact, Full]
    impl Mode { derive schema }
    derive schema
    fn compact(value: Settings): Bool {
        let Settings.{mode} = value
        match mode { Settings.Mode.Compact -> true
 Settings.Mode.Full -> false }
    }
}
`;
        expect(
            execute(
                `import Settings
{
    match Schema.decode(Settings.schema(), Schema.Input.IRecord([
        Schema.InputField.{key: "mode", value: Schema.Input.IEnum("Full")},
    ])) {
        Result.Ok(value) -> if Settings.compact(value) { "compact" } else { "full" }
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
                { '/app/Settings.lm': settings },
            ),
        ).toBe('full');
    });

    it('supports structural records nested directly in a field', () => {
        const result = execute(
            `type Settings = {inner: {n: {deep: U8}}}
impl Settings {
    derive schema
    fn nOf(value: Settings): U8 {
        let Settings.{inner} = value
        let {n} = inner
        let {deep} = n
        deep
    }
}
{
    let schema = Settings.schema()
    match Schema.decode(schema, Schema.Input.IRecord([
        Schema.InputField.{key: "inner", value: Schema.Input.IRecord([
            Schema.InputField.{key: "n", value: Schema.Input.IRecord([Schema.InputField.{key: "deep", value: Schema.Input.IInteger("3")}])},
        ])},
    ])) {
        Result.Ok(value) -> "\${Settings.nOf(value)}"
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
        );
        expect(result).toBe('3');
    });
});

describe('derive schema stage 2: module boundaries', () => {
    it('composes an imported schema without exposing its representation', () => {
        const inner = `type Inner = {n: U8}
impl Inner {
    derive schema
    fn nOf(value: Inner): U8 { let Inner.{n} = value
 n }
}
`;
        const settings = `import Inner
type opaque Settings = {inner: Inner}
impl Settings {
    derive schema
    fn nOf(value: Settings): U8 { let Settings.{inner} = value
 Inner.nOf(inner) }
}
`;
        const files = { '/app/Inner.lm': inner, '/app/Settings.lm': settings };
        expect(
            execute(
                `import Settings
{
    match Schema.decode(Settings.schema(), Schema.Input.IRecord([
        Schema.InputField.{key: "inner", value: Schema.Input.IRecord([Schema.InputField.{key: "n", value: Schema.Input.IInteger("9")}])},
    ])) {
        Result.Ok(value) -> "\${Settings.nOf(value)}"
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
                files,
            ),
        ).toBe('9');
        expect(codes('import Settings\nSettings.{inner: Settings.schema()}', files)).toContain(
            'opaque-representation',
        );
    });

    it('preserves capability identity through a module alias', () => {
        const settings = `type opaque Settings = {title: String}
impl Settings {
    derive schema
    fn titleOf(value: Settings): String { let Settings.{title} = value
 title }
}
`;
        expect(
            execute(
                `import Settings as Config
{
    match Schema.decode(Config.schema(), Schema.Input.IRecord([
        Schema.InputField.{key: "title", value: Schema.Input.IString("Aliased")},
    ])) {
        Result.Ok(value) -> Config.titleOf(value)
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
                { '/app/Settings.lm': settings },
            ),
        ).toBe('Aliased');
    });

    it('follows a same-file type alias to its target capability', () => {
        const settings = `type Inner = {n: U8}
impl Inner {
    derive schema
    fn nOf(value: Inner): U8 { let Inner.{n} = value
 n }
}
alias Alias = Inner
type opaque Settings = {inner: Alias}
impl Settings {
    derive schema
    fn nOf(value: Settings): U8 { let Settings.{inner} = value
 Inner.nOf(inner) }
}
`;
        expect(
            execute(
                `import Settings
{
    match Schema.decode(Settings.schema(), Schema.Input.IRecord([
        Schema.InputField.{key: "inner", value: Schema.Input.IRecord([Schema.InputField.{key: "n", value: Schema.Input.IInteger("4")}])},
    ])) {
        Result.Ok(value) -> "\${Settings.nOf(value)}"
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
                { '/app/Settings.lm': settings },
            ),
        ).toBe('4');
    });

    it('publishes schema capability summaries keyed by canonical identity', () => {
        const settings = `type opaque Settings = {title: String}
impl Settings {
    derive schema
}
`;
        const analysis = analyzeProgram(root('import Settings\n1'), {
            host: new MemoryModuleHost({ '/app/Settings.lm': settings }),
        });
        const iface = [...analysis.interfaces].find(
            ([unit]) => unit.source.path === '/app/Settings.lm',
        )![1];
        const type = declarationIdentity('/app/Settings.lm', ['Settings']);
        const member = declarationIdentity('/app/Settings.lm', ['Settings', 'schema']);
        expect(iface.schemaMembers.get(type)).toBe(member);
        const definition = iface.checked.types.get(type)!;
        expect(definition.kind === 'abstract' && definition.capabilities.schema).toBe(true);
    });

    it('keeps a missing nested permission a source-linked failure', () => {
        const other = `type opaque Other = Int
impl Other { fn valueOf(value: Other): Int { let Other.(x) = value
 x } }
`;
        const settings = `import Other
type opaque Settings = {other: Other}
impl Settings { derive schema }
`;
        expect(
            codes('import Settings\n1', { '/app/Other.lm': other, '/app/Settings.lm': settings }),
        ).toContain('schema-missing-permission');
    });

    it('lets eq and schema coexist on one opaque type', () => {
        const result = execute(
            `type opaque Token = Int
impl Token {
    derive eq
    derive schema
    fn same(a: Token, b: Token): Bool { a == b }
    fn make(value: Int): Token { Token.(value) }
    fn valueOf(token: Token): Int { let Token.(value) = token
 value }
}
{
    let decoded = match Schema.decode(Token.schema(), Schema.Input.IInteger("5")) {
        Result.Ok(value) -> value
        Result.Err(_) -> Token.make(0)
    }
    (Token.same(decoded, Token.make(5)), Token.valueOf(decoded))
}`,
        );
        expect(result).toEqual([true, 5]);
    });

    it('implements an opaque wire conversion instead of exposing the backing', () => {
        const result = execute(
            `type PublicWire = {n: U8}
impl PublicWire {
    derive schema
    fn make(n: U8): PublicWire { PublicWire.{n: n} }
    fn nOf(wire: PublicWire): U8 { let PublicWire.{n} = wire
 n }
}
type opaque Token = Int
impl Token {
    derive schema { wire PublicWire }
    fn decodeWire(wire: PublicWire): Result(Token, List(Schema.ValidationError)) {
        let PublicWire.{n} = wire
        if n > 0 { Result.Ok(Token.(Int.fromInteger(n))) } else {
            Result.Err([Schema.error([], "zero-token", "a positive token")])
        }
    }
    fn encodeWire(token: Token): Result(PublicWire, List(Schema.ValidationError)) {
        let Token.(value) = token
        Result.Ok(PublicWire.make(U8.fromInteger(Int.fromInteger(value))))
    }
    fn valueOf(token: Token): Int { let Token.(value) = token
 value }
}
{
    let schema = Token.schema()
    let show = fn (result) {
        match result {
            Result.Ok(value) -> "\${Token.valueOf(value)}"
            Result.Err(errors) -> Schema.errorsText(errors)
        }
    }
    let input = fn (text) { Schema.Input.IRecord([Schema.InputField.{key: "n", value: Schema.Input.IInteger(text)}]) }
    let encoded = match Schema.decode(schema, input("6")) {
        Result.Ok(value) -> match Schema.encode(schema, value) {
            Result.Ok(wire) -> match wire {
                Schema.Input.IRecord([Schema.InputField.{key: _, value: Schema.Input.IInteger(text)}]) -> text
                _ -> "?"
            }
            Result.Err(_) -> "encode"
        }
        Result.Err(_) -> "decode"
    }
    (show(Schema.decode(schema, input("6"))),
     show(Schema.decode(schema, input("0"))),
     encoded)
}`,
        );
        expect(result).toEqual(['6', 'zero-token:', '6']);
    });
});

describe('derive schema stage 2: rejected shapes and modes', () => {
    it('rejects recursive, functional and linear shapes with source diagnostics', () => {
        expect(
            codes(
                'type A = {b: B}\ntype B = {a: A}\nimpl A { derive schema }\nimpl B { derive schema }\n1',
            ),
        ).toContain('schema-cycle');
        expect(codes('type S = {callback: () ={![]}> Int}\nimpl S { derive schema }\n1')).toContain(
            'schema-unsupported',
        );
        expect(codes('type linear S = Int\nimpl S { derive schema }\n1')).toContain(
            'invalid-derive',
        );
    });

    it('rejects derive in pure syntax', () => {
        expect(codes('type S = Int\nimpl S { derive schema }\n1', {}, true)).toContain(
            'pure-syntax',
        );
    });

    it('reports duplicate schema and eq requests separately', () => {
        let error: CompileError | undefined;
        try {
            program(
                'type opaque T = Int\nimpl T {\n derive eq\n derive eq\n derive schema\n derive schema\n}\n1',
            );
        } catch (thrown) {
            error = thrown as CompileError;
        }
        expect(error!.diagnostics.map((one) => one.message)).toEqual([
            'Equality is already requested for this type',
            'A schema is already requested for this type',
        ]);
    });
});

describe('derive schema stage 4: enum case descriptions', () => {
    const enumModule = `type Mode = [
    /// The compact mode.
    Compact
    /// The full mode.
    Full
]
impl Mode {
    derive schema
}
`;
    it('carries case descriptions in the generated descriptor', () => {
        const result = execute(
            `import Mode
{
    let schema = Mode.schema()
    let described = match Schema.describe(schema) {
        Schema.Descriptor.NominalKind(_, _, inner) -> match inner {
            Schema.Descriptor.EnumKind(cases) -> match cases {
                [c, ..._] -> match c.description {
                    Option.None -> "\${c.key}:none"
                    Option.Some(text) -> "\${c.key}:\${text}"
                }
                _ -> "no cases"
            }
            _ -> "not-enum"
        }
        _ -> "not-nominal"
    }
    described
}`,
            { '/app/Mode.lm': enumModule },
        );
        expect(result).toBe('Compact:The compact mode.');
    });
    it('a case without a doc comment falls back to its key', () => {
        const result = execute(
            `import Mode
{
    let schema = Mode.schema()
    let described = match Schema.describe(schema) {
        Schema.Descriptor.NominalKind(_, _, inner) -> match inner {
            Schema.Descriptor.EnumKind(cases) -> match cases {
                [c, ..._] -> match c.description {
                    Option.None -> "\${c.key}:none"
                    Option.Some(text) -> "\${c.key}:\${text}"
                }
                _ -> "no cases"
            }
            _ -> "not-enum"
        }
        _ -> "not-nominal"
    }
    described
}`,
            {
                '/app/Mode.lm': enumModule
                    .replace('/// The compact mode.\n', '')
                    .replace('/// The full mode.\n', ''),
            },
        );
        expect(result).toBe('Compact:none');
    });
});
