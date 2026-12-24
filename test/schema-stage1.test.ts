// Stage 1 of docs/done/derive-schema-plan.md: prove the public schema interface with
// userland code. The modules under schema-stage1/ are ordinary Laminar files; the compiler
// has no schema-specific behaviour in this stage.

import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkProgram, MemoryModuleHost } from './module-check.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { CompileError } from './backend/checked-source.ts';

const directory = new URL('./schema-stage1/', import.meta.url);
const moduleNames = [
    'Schema.lm',
    'Settings.lm',
    'Text.lm',
    'Cli.lm',
    'Form.lm',
    'Json.lm',
] as const;
const read = (name: (typeof moduleNames)[number]) => readFileSync(new URL(name, directory), 'utf8');
const modules = new MemoryModuleHost(
    Object.fromEntries(moduleNames.map((name) => [`/app/${name}`, read(name)])),
);
const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const execute = (text: string) => executeTypedProgram(checkProgram(root(text), { host: modules }));
const codes = (text: string) => {
    try {
        checkProgram(root(text), { host: modules });
        return [];
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        return error.diagnostics.map((diagnostic) => diagnostic.code);
    }
};

describe('derive schema stage 1: userland interface proof', () => {
    it('decodes, encodes and traverses the same descriptor through the capability', () => {
        const source = `
import Schema
import Settings
import Cli
import Form
{
    let schema = Settings.schema()
    let parsed = Cli.parse(schema, ["--title", "Hello", "--preview", "true"])
    let decoded = match parsed {
        Schema.Result.Ok(value) -> "\${Settings.titleOf(value)}:\${Settings.previewOf(value)}"
        Schema.Result.Err(errors) -> Schema.errorsText(errors)
    }
    let roundTripped = match parsed {
        Schema.Result.Ok(value) -> match Schema.encode(schema, value) {
            Schema.Result.Ok(input) -> match Schema.decode(schema, input) {
                Schema.Result.Ok(again) -> "\${Settings.titleOf(again)}:\${Settings.previewOf(again)}"
                Schema.Result.Err(errors) -> Schema.errorsText(errors)
            }
            Schema.Result.Err(errors) -> Schema.errorsText(errors)
        }
        Schema.Result.Err(errors) -> Schema.errorsText(errors)
    }
    let firstKey = match Schema.describe(schema) {
        Schema.Descriptor.RecordKind(fields) -> match fields {
            [field, ..._] -> field.key
            [] -> ""
        }
        Schema.Descriptor.NominalKind(_, _, inner) -> match inner {
            Schema.Descriptor.RecordKind(fields) -> match fields {
                [field, ..._] -> field.key
                [] -> ""
            }
            _ -> ""
        }
        _ -> ""
    }
    (decoded, roundTripped, firstKey, Form.render(Form.controls(schema)))
}`;
        expect(execute(source)).toEqual([
            'Hello:true',
            'Hello:true',
            'title',
            'title:text:The window title.,preview:bool:Whether to draw a preview pane.',
        ]);
    });

    it('uses an imported descriptor prefix to infer the same match as an annotated parameter', () => {
        const source = `
import Schema
fn prefixed(descriptor) {
    match descriptor Schema.Descriptor.{
        BoolKind(name) -> name
        _ -> "other"
    }
}
fn annotated(descriptor: Schema.Descriptor) {
    match descriptor {
        BoolKind(name) -> name
        _ -> "other"
    }
}
(prefixed(Schema.boolKind("enabled")), annotated(Schema.boolKind("enabled")),
 prefixed(Schema.stringKind("title")), annotated(Schema.stringKind("title")))`;
        expect(execute(source)).toEqual(['enabled', 'enabled', 'other', 'other']);
    });

    it('rejects missing, unknown, duplicate and mistyped flags without naming fields', () => {
        const source = `
import Schema
import Settings
import Cli
{
    let schema = Settings.schema()
    let show = fn (result) {
        match result {
            Schema.Result.Ok(_) -> "ok"
            Schema.Result.Err(errors) -> Schema.errorsText(errors)
        }
    }
    (show(Cli.parse(schema, ["--preview", "true"])),
     show(Cli.parse(schema, ["--title", "Hi", "--preview", "true", "--extra", "x"])),
     show(Cli.parse(schema, ["--title", "A", "--title", "B", "--preview", "true"])),
     show(Cli.parse(schema, ["--title", "Hi", "--preview", "maybe"])),
     show(Cli.parse(schema, ["--title"])))
}`;
        expect(execute(source)).toEqual([
            'missing:title',
            'unknown:extra',
            'duplicate:title',
            'bool-token:preview',
            'missing-value:title|missing:preview',
        ]);
    });

    it('only exposes Settings through the owner capability', () => {
        expect(codes('import Settings\nSettings.{title: "x", preview: true}')).toContain(
            'opaque-representation',
        );
        expect(
            codes(`import Schema
import Settings
{ let schema = Settings.schema()
  Schema.decode(Schema.describe(schema), Schema.Input.IRecord([])) }`),
        ).toContain('type-mismatch');
        expect(
            codes(`import Schema
import Settings
type Other := Int
fn wantsOther(schema: Schema(Other)): Int { 1 }
wantsOther(Settings.schema())`),
        ).toContain('type-mismatch');
        expect(
            codes(`import Schema
import Settings
fn forge(descriptor: Schema.Descriptor, input: Schema.Input) {
    Schema.decode(descriptor, input)
}
1`),
        ).toContain('type-mismatch');
    });

    it('keeps application field names out of every consumer', () => {
        for (const name of ['Cli.lm', 'Form.lm', 'Json.lm'] as const) {
            const source = read(name);
            expect(source).not.toContain('"title"');
            expect(source).not.toContain('"preview"');
        }
        // The owner is where fields belong; that is what makes the capability meaningful.
        expect(read('Settings.lm')).toContain('"title"');
    });
});

describe('derive schema stage 1: userland JSON codec', () => {
    it('round trips exact integer tokens, duplicate keys and nested options', () => {
        const source = `
import Schema
import Json
{
    let duplicate = Json.parse("{\\"a\\":1,\\"a\\":2}")
    let duplicateText = match duplicate {
        Schema.Result.Ok(value) -> Json.show(value)
        Schema.Result.Err(message) -> message
    }
    let exact = Json.parse("9007199254740993")
    let exactText = match exact {
        Schema.Result.Ok(value) -> Json.show(value)
        Schema.Result.Err(message) -> message
    }
    let descriptor = Schema.optionKind(Schema.optionKind(
        Schema.integerKind("N")))
    let parsed = Json.parse(
        "{\\"tag\\":\\"Some\\",\\"value\\":{\\"tag\\":\\"Some\\",\\"value\\":42}}")
    let mapped = match parsed {
        Schema.Result.Ok(json) -> Json.toInput(descriptor, [], json)
        Schema.Result.Err(message) -> Schema.Result.Err([Schema.error([], "parse", message)])
    }
    let roundTrip = match mapped {
        Schema.Result.Ok(input) -> match Json.toJson(descriptor, [], input) {
            Schema.Result.Ok(value) -> Json.show(value)
            Schema.Result.Err(errors) -> Schema.errorsText(errors)
        }
        Schema.Result.Err(errors) -> Schema.errorsText(errors)
    }
    (duplicateText, exactText, roundTrip)
}`;
        expect(execute(source)).toEqual([
            '{"a":1,"a":2}',
            '9007199254740993',
            '{"tag":"Some","value":{"tag":"Some","value":42}}',
        ]);
    });

    it('maps through Settings without bypassing the decoder or inventing defaults', () => {
        const source = `
import Schema
import Settings
import Cli
import Json
{
    let schema = Settings.schema()
    let descriptor = Schema.describe(schema)
    let parsed = Cli.parse(schema, ["--title", "Hi", "--preview", "true"])
    let serialized = match parsed {
        Schema.Result.Ok(value) -> match Schema.encode(schema, value) {
            Schema.Result.Ok(input) -> match Json.toJson(descriptor, [], input) {
                Schema.Result.Ok(json) -> Json.show(json)
                Schema.Result.Err(errors) -> Schema.errorsText(errors)
            }
            Schema.Result.Err(errors) -> Schema.errorsText(errors)
        }
        Schema.Result.Err(errors) -> Schema.errorsText(errors)
    }
    let fromJson = fn (text) {
        match Json.parse(text) {
            Schema.Result.Err(_) -> "parse-failed"
            Schema.Result.Ok(json) -> match Json.toInput(descriptor, [], json) {
                Schema.Result.Ok(input) -> match Schema.decode(schema, input) {
                    Schema.Result.Ok(value) -> "\${Settings.titleOf(value)}/\${Settings.previewOf(value)}"
                    Schema.Result.Err(errors) -> Schema.errorsText(errors)
                }
                Schema.Result.Err(errors) -> Schema.errorsText(errors)
            }
        }
    }
    (serialized,
     fromJson("{\\"title\\":\\"Hi\\",\\"preview\\":true}"),
     fromJson("{\\"title\\":\\"Hi\\",\\"title\\":\\"Ho\\",\\"preview\\":true}"),
     fromJson("{\\"title\\":\\"Hi\\",\\"preview\\":true,\\"extra\\":1}"),
     fromJson("{\\"preview\\":true}"))
}`;
        expect(execute(source)).toEqual([
            '{"title":"Hi","preview":true}',
            'Hi/true',
            'duplicate:title',
            'unknown:extra',
            'missing:title',
        ]);
    });
});
