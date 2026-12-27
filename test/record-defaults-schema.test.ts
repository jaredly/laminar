// Stage 3 of docs/done/record-field-defaults-plan.md: schema descriptors and decoding.
//
// Derivation reads a nominal record declaration's field defaults from the AST, because it
// runs before the type checker. The generated descriptor publishes each canonical default as
// `Schema.Input`, and the generated decoder fills an omitted field by decoding that input
// through the same decoder an explicit value uses.
import { describe, expect, it } from 'bun:test';
import { analyzeProgram, checkProgram, MemoryModuleHost } from './module-check.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { CompileError } from './backend/checked-source.ts';
import { declarationIdentity } from '../src/frontend/identity.ts';
import { resolveApplicationSchema } from '../src/schema-js.ts';
import { collectSchemaShapes, schemaFingerprint } from '../src/schema-shapes.ts';

const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const program = (text: string, files: Record<string, string> = {}) =>
    checkProgram(root(text), { host: new MemoryModuleHost(files) });
const execute = (text: string, files: Record<string, string> = {}) =>
    executeTypedProgram(program(text, files));
const analyze = (text: string, files: Record<string, string> = {}) =>
    analyzeProgram(root(text), { host: new MemoryModuleHost(files) });
const codes = (text: string, files: Record<string, string> = {}) => {
    try {
        program(text, files);
        return [];
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        return error.diagnostics.map((diagnostic) => diagnostic.code);
    }
};

const defaultsModule = `type Mode = [Compact, Full]
impl Mode { derive schema }

type UserId = Int
impl UserId { derive schema }

type Inner = {level: U8, enabled: Bool = true}
impl Inner { derive schema }

alias Coord = Inner

type opaque Settings = {
    title: String = "Untitled",
    width: U32 = 800,
    ratio: Float = -0.0,
    mode: Mode = Mode.Compact,
    note: Option(String) = Some("auto"),
    id: UserId = UserId.(7),
    inner: Inner = Inner.{level: 3},
    coord: Coord = Inner.{level: 4},
}

impl Settings {
    derive schema
    fn show(value: Settings): String {
        let Settings.{title, width, ratio, mode, note, id, inner, coord} = value
        let Inner.{level, enabled} = inner
        let Inner.{level: coordLevel, enabled: coordEnabled} = coord
        let UserId.(number) = id
        let modes = match mode {
            Mode.Compact -> "c"
            Mode.Full -> "f"
        }
        let notes = match note {
            Option.None -> "none"
            Option.Some(text) -> text
        }
        "\${title}/\${width}/\${ratio}/\${modes}/\${notes}/\${number}/\${level}/\${enabled}/\${coordLevel}/\${coordEnabled}"
    }
}
`;

const show = (entries: string) => `import Settings
{
    let schema = Settings.schema()
    let show = fn (input: Schema.Input) {
        match Schema.decode(schema, input) {
            Result.Ok(value) -> Settings.show(value)
            Result.Err(errors) -> Schema.errorsText(errors)
        }
    }
    (${entries})
}`;

describe('record defaults: schema decoding', () => {
    it('fills every omitted field from its canonical default', () => {
        const result = execute(
            show(
                `show(Schema.Input.IRecord([Schema.InputField.{key: "title", value: Schema.Input.IString("Hi")}]))`,
            ),
            { '/app/Settings.lm': defaultsModule },
        );
        expect(result).toBe('Hi/800/0/c/auto/7/3/true/4/true');
    });

    it('lets an explicit value win, including an explicit None', () => {
        const entries = `[
            Schema.InputField.{key: "title", value: Schema.Input.IString("Hi")},
            Schema.InputField.{key: "width", value: Schema.Input.IInteger("1")},
            Schema.InputField.{key: "ratio", value: Schema.Input.IFloat(2.5)},
            Schema.InputField.{key: "mode", value: Schema.Input.IEnum("Full")},
            Schema.InputField.{key: "note", value: Schema.Input.INone},
            Schema.InputField.{key: "id", value: Schema.Input.IInteger("9")},
            Schema.InputField.{key: "inner", value: Schema.Input.IRecord([
                Schema.InputField.{key: "level", value: Schema.Input.IInteger("5")},
                Schema.InputField.{key: "enabled", value: Schema.Input.IBool(false)},
            ])},
            Schema.InputField.{key: "coord", value: Schema.Input.IRecord([
                Schema.InputField.{key: "level", value: Schema.Input.IInteger("6")},
                Schema.InputField.{key: "enabled", value: Schema.Input.IBool(false)},
            ])},
        ]`;
        const result = execute(show(`show(Schema.Input.IRecord(${entries}))`), {
            '/app/Settings.lm': defaultsModule,
        });
        expect(result).toBe('Hi/1/2.5/f/none/9/5/false/6/false');
    });

    it('fails an explicit bad value without falling back to the default', () => {
        const result = execute(
            show(
                `show(Schema.Input.IRecord([Schema.InputField.{key: "title", value: Schema.Input.IBool(true)}]))`,
            ),
            { '/app/Settings.lm': defaultsModule },
        );
        expect(result).toBe('type:title');
    });

    it('decodes an omitted Option as its explicit Some default, distinct from an explicit None', () => {
        const files = { '/app/Settings.lm': defaultsModule };
        expect(
            execute(
                show(`match Schema.decode(Settings.schema(), Schema.Input.IRecord([])) {
                    Result.Ok(value) -> Settings.show(value)
                    Result.Err(errors) -> Schema.errorsText(errors)
                }`),
                files,
            ),
        ).toContain('auto');
        expect(
            execute(
                show(`match Schema.decode(Settings.schema(), Schema.Input.IRecord([
                    Schema.InputField.{key: "note", value: Schema.Input.INone},
                ])) {
                    Result.Ok(value) -> Settings.show(value)
                    Result.Err(errors) -> Schema.errorsText(errors)
                }`),
                files,
            ),
        ).toContain('/none/');
    });
});

describe('record defaults: descriptor and publication', () => {
    it('publishes the canonical default construction uses, including signed zero', () => {
        const shapes = collectSchemaShapes(
            analyze('import Settings\n1', {
                '/app/Settings.lm': defaultsModule,
            }).interfaces.values(),
        );
        const shape = [...shapes.values()].find((one) => one.name === 'Settings')!.shape;
        expect(shape.kind).toBe('record');
        if (shape.kind !== 'record') return;
        const field = (key: string) => shape.fields.find((one) => one.key === key)!;
        expect(field('title').default).toEqual({ kind: 'string', value: 'Untitled' });
        expect(field('mode').default).toEqual({ kind: 'enum', name: 'Compact' });
        expect(field('id').default).toEqual({ kind: 'int', text: '7', scalar: 'Int' });
        expect(field('inner').default).toEqual({
            kind: 'record',
            fields: [
                { key: 'enabled', value: { kind: 'bool', value: true } },
                { key: 'level', value: { kind: 'int', text: '3', scalar: 'U8' } },
            ],
        });
        const ratio = field('ratio').default;
        expect(ratio?.kind === 'float' && Object.is(ratio.value, -0)).toBe(true);
    });

    it('exposes the default through the generated descriptor', () => {
        const result = execute(
            `import Settings
{
    let descriptor = Schema.describe(Settings.schema())
    match descriptor {
        Schema.Descriptor.NominalKind(_, _, inner) -> match inner {
            Schema.Descriptor.RecordKind(fields) -> match fields {
                [first, ..._] -> match first.default {
                    Option.Some(Schema.Input.IString(text)) -> text
                    Option.Some(_) -> "wrong-shape"
                    Option.None -> "none"
                }
                [] -> "empty"
            }
            _ -> "not-record"
        }
        _ -> "not-nominal"
    }
}`,
            { '/app/Settings.lm': defaultsModule },
        );
        expect(result).toBe('Untitled');
    });

    it('changes the schema fingerprint when only a default changes', () => {
        const identity = declarationIdentity('/app/Settings.lm', ['Settings']);
        const fingerprint = (text: string) =>
            schemaFingerprint(
                identity,
                collectSchemaShapes(
                    analyze('import Settings as Config\n1', {
                        '/app/Settings.lm': text,
                    }).interfaces.values(),
                ),
            );
        const base = fingerprint(defaultsModule);
        expect(fingerprint(defaultsModule)).toBe(base);
        expect(
            fingerprint(defaultsModule.replace('width: U32 = 800', 'width: U32 = 801')),
        ).not.toBe(base);
    });

    it('applies the same default in the generated external JavaScript decoder', () => {
        const analysis = analyze('import Settings as Config\n1', {
            '/app/Settings.lm': defaultsModule,
        });
        const resolved = resolveApplicationSchema(analysis, 'Config', { typeName: 'ConfigInput' });
        expect(resolved.ok).toBe(true);
        if (!resolved.ok) return;
        const factory = new Function(
            `${resolved.artifact.runtime}\nreturn { ${resolved.artifact.decode} };`,
        ) as () => Record<string, (value: unknown) => { ok: boolean; value?: unknown }>;
        const decode = factory()[resolved.artifact.decode]!;
        const decoded = decode({ title: 'Hi' });
        expect(decoded.ok).toBe(true);
        expect(decoded.value).toEqual({
            title: 'Hi',
            width: 800,
            ratio: -0,
            mode: 'Compact',
            note: { tag: 'Some', value: 'auto' },
            id: '7',
            inner: { level: 3, enabled: true },
            coord: { level: 4, enabled: true },
        });
    });

    it('covers integer extrema and wrapper defaults', () => {
        const module = `type opaque Nums = {
    u8max: U8 = 255,
    u32max: U32 = 4294967295,
    u64max: U64 = 18446744073709551615,
    intEdge: Int = -9007199254740991,
}
impl Nums {
    derive schema
    fn show(value: Nums): String {
        let Nums.{u8max, u32max, u64max, intEdge} = value
        "\${u8max}/\${u32max}/\${u64max}/\${intEdge}"
    }
}`;
        const result = execute(
            `import Nums
{
    match Schema.decode(Nums.schema(), Schema.Input.IRecord([])) {
        Result.Ok(value) -> Nums.show(value)
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
            { '/app/Nums.lm': module },
        );
        expect(result).toBe('255/4294967295/18446744073709551615/-9007199254740991');
    });
});

describe('record defaults: unsupported schema defaults', () => {
    const enumModule = `type E = [A, B]
impl E { derive schema }
`;

    it('rejects a default that constructs an imported nominal type', () => {
        const found = codes('import X\n1', {
            '/app/E.lm': enumModule,
            '/app/X.lm': `import E
type opaque X = {e: E = E.A}
impl X { derive schema }
`,
        });
        expect(found).toContain('schema-default-unsupported');
    });

    it('allows an omitted Option of an imported nominal when the default is None', () => {
        const result = execute(
            `import X
{
    match Schema.decode(X.schema(), Schema.Input.IRecord([])) {
        Result.Ok(value) -> if X.isNone(value) { "none" } else { "some" }
        Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
            {
                '/app/E.lm': enumModule,
                '/app/X.lm': `import E
type opaque X = {e: Option(E) = None}
impl X {
    derive schema
    fn isNone(value: X): Bool {
        let X.{e} = value
        match e {
            Option.None -> true
            Option.Some(_) -> false
        }
    }
}
`,
            },
        );
        expect(result).toBe('none');
    });
});
