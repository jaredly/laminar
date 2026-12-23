// Platform unions task 01, stage 4: the external JavaScript artifact for lists and payload unions.
//
// The generated validator and the generated Laminar decoder come from one checked shape, so for
// every case below they must agree: valid values give the same nominal value, invalid values give
// the same stable code, path and expected text. `encodeInput` bytes must round-trip through the
// Laminar `Schema.decodeBytes` (the byte-for-byte comparison with the Snapshot.lm writer is
// stage 5). Values the Laminar `Input` cannot express (holes, accessors, extra keys on a union,
// cycles) are checked on the validator alone.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { analyzeProgram, checkProgram, MemoryModuleHost } from './module-check.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { generateSchemaArtifact } from '../src/schema-js.ts';
import { declarationIdentity } from '../src/frontend/identity.ts';

setDefaultTimeout(180_000);

const shapeModule = `type Tag := [Red, Blue]
impl Tag {
    derive schema
    fn show(value: Tag): String { match value { Tag.Red -> "Red"
 Tag.Blue -> "Blue" } }
}
type opaque Shape := [
    Zed
    Circle(Int)
    Rect(Int, Int)
    Labeled(String, List(Int), Option(Tag))
    Alpha
    Nest(List(Shape2))
]
type opaque Shape2 := [Dot, Pair(Int, Int)]
impl Shape2 {
    derive schema
    fn show(value: Shape2): String { match value { Shape2.Dot -> "dot"
 Shape2.Pair(a, b) -> "pair \${a},\${b}" } }
    fn showAll(items: List(Shape2)): String { match items { [] -> ""
 [one, ...rest] -> "\${show(one)};\${showAll(rest)}" } }
}
impl Shape {
    derive schema
    fn ints(items: List(Int)): String { match items { [] -> ""
 [n, ...rest] -> "\${n},\${ints(rest)}" } }
    fn showAll(items: List(Shape)): String { match items { [] -> ""
 [s, ...rest] -> "\${show(s)};\${showAll(rest)}" } }
    fn show(value: Shape): String {
        match value {
            Shape.Zed -> "zed"
            Shape.Alpha -> "alpha"
            Shape.Circle(r) -> "circle \${r}"
            Shape.Rect(w, h) -> "rect \${w}x\${h}"
            Shape.Nest(items) -> "nest [\${Shape2.showAll(items)}]"
            Shape.Labeled(text, nums, tag) -> "labeled \${text} [\${ints(nums)}] \${match tag {
                Option.None -> "no"
                Option.Some(t) -> Tag.show(t)
            }}"
        }
    }
}
`;

const modelModule = `import Shape
type opaque Model := {
    counts: List(Int),
    notes: Option(List(String)),
    shapes: List(Shape),
    grid: List(List(U8)),
    main: Option(Shape),
}
impl Model {
    derive schema
    fn strings(items: List(String)): String { match items { [] -> ""
 [s, ...rest] -> "\${s},\${strings(rest)}" } }
    fn widths(items: List(List(U8))): String { match items { [] -> ""
 [row, ...rest] -> "\${Schema.itemCount(row)},\${widths(rest)}" } }
    fn summary(value: Model): String {
        let Model.{counts, notes, shapes, grid, main} = value
        let noteText = match notes {
            Option.None -> "none"
            Option.Some(items) -> "[\${strings(items)}]"
        }
        let mainText = match main {
            Option.None -> "none"
            Option.Some(s) -> Shape.show(s)
        }
        "\${Shape.ints(counts)}|\${noteText}|\${Shape.showAll(shapes)}|\${widths(grid)}|\${mainText}"
    }
}
`;

const root = (text: string) => ({
    id: '/app/main.lm',
    path: '/app/main.lm',
    text,
});
const host = () =>
    new MemoryModuleHost({ '/app/Model.lm': modelModule, '/app/Shape.lm': shapeModule });
const interfaces = analyzeProgram(root('import Model\nimport Shape\n1'), {
    host: host(),
    mode: 'dual',
}).interfaces;

type Shape = { kind: string; [key: string]: any };
type JsResult = {
    ok: boolean;
    value?: unknown;
    bytes?: Uint8Array;
    errors?: { path: string[]; code: string; expected: string }[];
};
type Artifact = ReturnType<typeof generateSchemaArtifact>;
const artifactOf = (name: string): Artifact =>
    generateSchemaArtifact(interfaces.values(), declarationIdentity(`/app/${name}.lm`, [name]), {
        typeName: `${name}Input`,
    });
const runtimeOf = (artifact: Artifact) =>
    (
        new Function(
            `${artifact.runtime}\nreturn { decode: ${artifact.decode}, encodeInput: ${artifact.encodeInput} };`,
        ) as () => {
            decode: (value: unknown) => JsResult;
            encodeInput: (value: unknown) => JsResult;
        }
    )();
const model = {
    artifact: artifactOf('Model'),
    ...runtimeOf(artifactOf('Model')),
};
const shape = {
    artifact: artifactOf('Shape'),
    ...runtimeOf(artifactOf('Shape')),
};
type Subject = typeof model;

const detail = (errors: JsResult['errors']): string =>
    (errors ?? []).map((one) => `${one.code}:${one.path.join('.')}=${one.expected}`).join('|');

/**
 * One line per error, comparable with the Laminar decoder's. The decoder spells a scalar's
 * expected text its own way (for example `Integer`), so the expected text is compared only for
 * the codes and kinds that this stage introduced.
 */
const comparable = (line: string): string => {
    const [head, ...rest] = line.split('=');
    const expected = rest.join('=');
    const code = head!.split(':')[0]!;
    return code === 'union-tag' ||
        code === 'case-arity' ||
        expected === 'list' ||
        expected === 'union'
        ? line
        : head!;
};
const jsLines = (errors: JsResult['errors']): string =>
    (errors ?? [])
        .map((one) => comparable(`${one.code}:${one.path.join('.')}=${one.expected}`))
        .join('~');
const laminarLines = (text: string): string =>
    text.startsWith('ok:') ? text : text.split('~').map(comparable).join('~');

// ---- Laminar `Schema.Input` literals built from an external value, guided by the descriptor.

const float = (n: number) => (Number.isInteger(n) ? `${n}.0` : `${n}`);
const looseInput = (value: any): string => {
    if (typeof value === 'boolean') return `Schema.Input.IBool(${value})`;
    if (typeof value === 'number') return `Schema.Input.IFloat(${float(value)})`;
    if (typeof value === 'string') return `Schema.Input.IString(${JSON.stringify(value)})`;
    if (Array.isArray(value)) return `Schema.Input.IList([${value.map(looseInput).join(', ')}])`;
    if (value && typeof value === 'object')
        return `Schema.Input.IRecord([${Object.entries(value)
            .map(([key, one]) => `(${JSON.stringify(key)}, ${looseInput(one)})`)
            .join(', ')}])`;
    return 'Schema.Input.INone';
};
const toInput = (value: any, at: Shape): string => {
    switch (at.kind) {
        case 'scalar':
            if (at.name === 'Int' || at.name === 'U64') {
                if (typeof value === 'string')
                    return `Schema.Input.IInteger(${JSON.stringify(value)})`;
            } else if (at.name === 'U8' || at.name === 'U32') {
                if (typeof value === 'number') return `Schema.Input.IInteger("${value}")`;
            }
            return looseInput(value);
        case 'enum':
            return typeof value === 'string'
                ? `Schema.Input.IEnum(${JSON.stringify(value)})`
                : looseInput(value);
        case 'option':
            if (value && typeof value === 'object' && value.tag === 'None')
                return 'Schema.Input.INone';
            if (value && typeof value === 'object' && value.tag === 'Some' && 'value' in value)
                return `Schema.Input.ISome(${toInput(value.value, at.inner)})`;
            return looseInput(value);
        case 'list':
            return Array.isArray(value)
                ? `Schema.Input.IList([${value.map((one) => toInput(one, at.item)).join(', ')}])`
                : looseInput(value);
        case 'union': {
            if (!value || typeof value !== 'object' || Array.isArray(value))
                return looseInput(value);
            const chosen = at.cases.find((one: any) => one.name === value.tag);
            const items: any[] = Array.isArray(value.items) ? value.items : [];
            const rendered = items.map((one, index) =>
                chosen?.payload[index] ? toInput(one, chosen.payload[index]) : looseInput(one),
            );
            return `Schema.Input.ICase(${JSON.stringify(String(value.tag))}, [${rendered.join(
                ', ',
            )}])`;
        }
        case 'record': {
            if (!value || typeof value !== 'object' || Array.isArray(value))
                return looseInput(value);
            const entries = Object.entries(value).map(([key, one]) => {
                const field = at.fields.find((f: any) => f.key === key);
                return `(${JSON.stringify(key)}, ${
                    field ? toInput(one, field.shape) : looseInput(one)
                })`;
            });
            return `Schema.Input.IRecord([${entries.join(', ')}])`;
        }
    }
    return looseInput(value);
};

const prelude = `
fn showAll(items: List(Schema.Input)): String {
    match items {
        [] -> ""
        [x, ...rest] -> "\${showInput(x)},\${showAll(rest)}"
    }
}
fn showEntries(entries: List((String, Schema.Input))): String {
    match entries {
        [] -> ""
        [(k, v), ...rest] -> "\${k}=\${showInput(v)},\${showEntries(rest)}"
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
fn detail(errors: List(Schema.ValidationError)): String {
    match errors {
        [] -> ""
        [e, ...rest] -> match rest {
            [] -> "\${e.code}:\${Schema.pathText(e.path)}=\${e.expected}"
            _ -> "\${e.code}:\${Schema.pathText(e.path)}=\${e.expected}~\${detail(rest)}"
        }
    }
}
`;

const execute = (text: string, maxSteps = 200_000_000) =>
    executeTypedProgram(checkProgram(root(text), { host: host(), mode: 'dual' }), { maxSteps });

/** The summary function of each root type. */
const summaryOf = (name: string) => (name === 'Model' ? 'Model.summary' : 'Shape.show');

/** What the Laminar decoder says about each input literal: an error detail or the nominal summary. */
const laminarDecode = (name: string, literals: string[]): string[] =>
    execute(
        `import Model
import Shape
${prelude}
{
    let schema = ${name}.schema()
    let run = fn (input) {
        match Schema.decode(schema, input) {
            Schema.Result.Ok(value) -> "ok:\${${summaryOf(name)}(value)}"
            Schema.Result.Err(errors) -> detail(errors)
        }
    }
    [${literals.map((literal) => `run(${literal})`).join(',\n     ')}]
}`,
    ) as string[];

const literal = (bytes: Iterable<number>): string =>
    `[:${[...bytes].map((byte) => `U8.fromInteger(${byte})`).join(', ')}:]`;

/**
 * For valid inputs: the nominal value decoded from the `Input`, then the one decoded from the
 * validator's own bytes, each re-encoded; and the re-encoding of the checked literal.
 */
const laminarRoundTrip = (name: string, inputs: string[], bytes: number[][]) =>
    execute(
        `import Model
import Shape
${prelude}
fn viaBytes(mut ~bytes: mut ~Vector(U8)): String {
    match Schema.decodeBytes(${name}.schema(), ~bytes) {
        Schema.Result.Ok(value) -> match Schema.encode(${name}.schema(), value) {
            Schema.Result.Ok(encoded) -> "\${${summaryOf(name)}(value)}#\${showInput(encoded)}"
            Schema.Result.Err(errors) -> detail(errors)
        }
        Schema.Result.Err(errors) -> detail(errors)
    }
}
fn viaInput(input: Schema.Input): String {
    match Schema.decode(${name}.schema(), input) {
        Schema.Result.Ok(value) -> match Schema.encode(${name}.schema(), value) {
            Schema.Result.Ok(encoded) -> "\${${summaryOf(name)}(value)}#\${showInput(encoded)}"
            Schema.Result.Err(errors) -> detail(errors)
        }
        Schema.Result.Err(errors) -> detail(errors)
    }
}
{
    ${bytes.map((one, index) => `let mut b${index} = ${literal(one)}`).join('\n    ')}
    [${inputs
        .map((input, index) => `[viaInput(${input}), viaBytes(~b${index}), showInput(${input})]`)
        .join(',\n     ')}]
}`,
    ) as string[][];

// ---- Cases

const ok = (items: unknown) => items;
const good = (overrides: Record<string, unknown> = {}) => ({
    counts: ['1', '-2', '3'],
    notes: { tag: 'Some', value: ['x', 'y'] },
    shapes: [
        { tag: 'Zed' },
        { tag: 'Circle', items: ['5'] },
        { tag: 'Rect', items: ['2', '3'] },
        {
            tag: 'Labeled',
            items: ['q', ['1', '2'], { tag: 'Some', value: 'Blue' }],
        },
        {
            tag: 'Nest',
            items: [[{ tag: 'Dot' }, { tag: 'Pair', items: ['7', '8'] }]],
        },
    ],
    grid: [[1], [], [2, 3]],
    main: { tag: 'Some', value: { tag: 'Rect', items: ['1', '1'] } },
    ...overrides,
});
const SUMMARY =
    '1,-2,3,|[x,y,]|zed;circle 5;rect 2x3;labeled q [1,2,] Blue;nest [dot;pair 7,8;];|1,0,2,|rect 1x1';

describe('list and union external artifact: declaration and descriptor', () => {
    it('declares arrays as readonly and unions as {tag, items}', () => {
        const declaration = model.artifact.declaration;
        expect(declaration).toContain('"counts": readonly string[]');
        expect(declaration).toContain(
            '"notes": { readonly tag: "None" } | { readonly tag: "Some"; readonly value: readonly string[] }',
        );
        expect(declaration).toContain('"grid": readonly (readonly number[])[]');
        expect(declaration).toContain('"shapes": readonly (');
        expect(shape.artifact.declaration).toContain(
            '{ readonly tag: "Alpha" } | { readonly tag: "Circle"; readonly items: readonly [string] }',
        );
        expect(shape.artifact.declaration).toContain(
            '{ readonly tag: "Labeled"; readonly items: readonly [string, readonly string[], { readonly tag: "None" } | { readonly tag: "Some"; readonly value: "Red" | "Blue" }] }',
        );
    });

    it('carries the new kinds in the descriptor, cases sorted by name', () => {
        const descriptor = shape.artifact.descriptor as Shape;
        expect(descriptor.kind).toBe('union');
        expect(descriptor.cases.map((one: any) => one.name)).toEqual([
            'Alpha',
            'Circle',
            'Labeled',
            'Nest',
            'Rect',
            'Zed',
        ]);
        const counts = (model.artifact.descriptor as Shape).fields[0].shape;
        expect(counts).toEqual({
            kind: 'list',
            item: { kind: 'scalar', name: 'Int' },
        });
        // The runtime exports the same JSON.
        expect(model.artifact.jsModule).toContain('export const descriptor = __shape;');
        expect(model.artifact.jsModule).toContain('"kind":"union"');
        expect(model.artifact.jsModule).toContain('"kind":"list"');
    });
});

describe('list and union external artifact: validator agrees with the Laminar decoder', () => {
    type Case = { name: string; subject: Subject; root: string; value: unknown };
    const modelCase = (name: string, value: unknown): Case => ({
        name,
        subject: model,
        root: 'Model',
        value,
    });
    const shapeCase = (name: string, value: unknown): Case => ({
        name,
        subject: shape,
        root: 'Shape',
        value,
    });

    const invalid: Case[] = [
        modelCase('list element types', good({ counts: ['1', true, { x: 1 }] })),
        modelCase('a non-canonical element', good({ counts: ['1', '01', '-0'] })),
        modelCase('list given a string', good({ counts: 'no' })),
        modelCase('list given a record', good({ counts: { 0: '1' } })),
        modelCase('list given a union-looking value', good({ counts: { tag: 'Some' } })),
        modelCase('nested list element errors', good({ grid: [[1], [true], [2, 'x']] })),
        modelCase('nested list given a scalar', good({ grid: [[1], 2] })),
        modelCase('u8 range inside a list', good({ grid: [[256, true]] })),
        modelCase(
            'missing list',
            (() => {
                const { counts: _, ...rest } = good();
                return rest;
            })(),
        ),
        modelCase(
            'missing Option(List) is None and others are reported',
            (() => {
                const { notes: _, shapes: __, ...rest } = good();
                return rest;
            })(),
        ),
        modelCase(
            'option of list element error',
            good({ notes: { tag: 'Some', value: ['x', 3] } }),
        ),
        modelCase('unknown record key beside lists', good({ extra: true, counts: [true] })),
        modelCase('union tag not a case', good({ shapes: [{ tag: 'Nope' }] })),
        modelCase('union tag is not a string', good({ shapes: [{ tag: 3 }, { items: [] }] })),
        modelCase('union given an enum string', good({ shapes: ['Zed'] })),
        modelCase('union given a list', good({ shapes: [[]] })),
        modelCase(
            'union given a scalar',
            good({ shapes: [true], main: { tag: 'Some', value: 4 } }),
        ),
        modelCase('nullary case with a payload', good({ shapes: [{ tag: 'Zed', items: ['1'] }] })),
        modelCase('payload case without items', good({ shapes: [{ tag: 'Circle' }] })),
        modelCase(
            'payload case with too few items',
            good({ shapes: [{ tag: 'Rect', items: ['1'] }] }),
        ),
        modelCase(
            'payload case with too many items',
            good({ shapes: [{ tag: 'Rect', items: ['1', '2', '3'] }] }),
        ),
        modelCase(
            'payload item errors at indexed paths',
            good({ shapes: [{ tag: 'Rect', items: [true, 'x'] }] }),
        ),
        modelCase(
            'payload item that is a nested list',
            good({
                shapes: [
                    {
                        tag: 'Labeled',
                        items: ['q', [true, '2'], { tag: 'Some', value: 'Green' }],
                    },
                ],
            }),
        ),
        modelCase(
            'union error at a deep index',
            good({
                shapes: [{ tag: 'Zed' }, { tag: 'Zed' }, { tag: 'Circle', items: [false] }],
                main: { tag: 'Some', value: { tag: 'Rect', items: ['1'] } },
            }),
        ),
        modelCase(
            'list payload inside a union inside a list',
            good({
                shapes: [
                    {
                        tag: 'Nest',
                        items: [
                            [{ tag: 'Dot' }, { tag: 'Pair', items: ['1', true] }, { tag: 'Bad' }],
                        ],
                    },
                ],
            }),
        ),
        shapeCase('root tag', { tag: 'Nope' }),
        shapeCase('root arity', { tag: 'Rect', items: ['1'] }),
        shapeCase('root shape', 'Zed'),
        shapeCase('root shape of a list', ['Zed']),
        shapeCase('root payload', { tag: 'Rect', items: [true, true] }),
    ];

    const validCases: Case[] = [
        modelCase('every kind of value', good()),
        modelCase('empty lists and an absent Option', {
            counts: [],
            shapes: [],
            grid: [],
            main: { tag: 'None' },
        }),
        modelCase('Option(List) of an empty list', good({ notes: { tag: 'Some', value: [] } })),
        shapeCase('root nullary', { tag: 'Zed' }),
        shapeCase('root payload', { tag: 'Circle', items: ['5'] }),
        shapeCase('root with a list and an option payload', {
            tag: 'Labeled',
            items: ['q', [], { tag: 'None' }],
        }),
        shapeCase('root nested union list', {
            tag: 'Nest',
            items: [[{ tag: 'Pair', items: ['-1', '9007199254740991'] }]],
        }),
    ];

    it('reports the same code, path and expected text for every invalid input', () => {
        const js = invalid.map((one) => {
            const result = one.subject.decode(one.value);
            expect(result.ok).toBe(false);
            return jsLines(result.errors);
        });
        const inputs = invalid.map((one) =>
            toInput(one.value, one.subject.artifact.descriptor as Shape),
        );
        // The two roots are separate programs.
        const modelAt = invalid.map((one, index) => (one.root === 'Model' ? index : -1));
        const modelIndexes = modelAt.filter((index) => index >= 0);
        const shapeIndexes = modelAt
            .map((_, index) => index)
            .filter((i) => !modelIndexes.includes(i));
        const fromModel = laminarDecode(
            'Model',
            modelIndexes.map((i) => inputs[i]!),
        ).map(laminarLines);
        const fromShape = laminarDecode(
            'Shape',
            shapeIndexes.map((i) => inputs[i]!),
        );
        const together = new Array<string>(invalid.length);
        modelIndexes.forEach((at, index) => (together[at] = fromModel[index]!));
        shapeIndexes.forEach((at, index) => (together[at] = fromShape[index]!));
        invalid.forEach((one, index) =>
            expect([one.name, js[index]]).toEqual([one.name, laminarLines(together[index]!)]),
        );
    });

    it('pins the exact errors of the principal cases', () => {
        const at = (one: unknown) => detail(model.decode(one).errors);
        expect(at(good({ counts: ['1', true, { x: 1 }] }))).toBe(
            'type:counts.1=Int|type:counts.2=Int',
        );
        expect(at(good({ counts: 'no' }))).toBe('shape:counts=list');
        expect(at(good({ shapes: [{ tag: 'Nope' }] }))).toBe(
            'union-tag:shapes.0=Alpha|Circle|Labeled|Nest|Rect|Zed',
        );
        expect(at(good({ shapes: [{ tag: 'Rect', items: ['1'] }] }))).toBe(
            'case-arity:shapes.0=2 values',
        );
        expect(at(good({ shapes: ['Zed'] }))).toBe('shape:shapes.0=union');
        expect(at(good({ shapes: [{ tag: 'Rect', items: [true, 'x'] }] }))).toBe(
            'type:shapes.0.0=Int|canonical-integer:shapes.0.1=canonical base-10 text',
        );
        expect(at(good({ grid: [[1], [true], [2, 'x']] }))).toBe(
            'type:grid.1.0=U8|type:grid.2.1=U8',
        );
        const { counts: _, ...rest } = good();
        expect(at(rest)).toBe('missing:counts=list');
        const { notes: __, ...withoutNotes } = good();
        expect(model.decode(withoutNotes).ok).toBe(true);
    });

    it('decodes valid values to the same nominal value, and the bytes round-trip', () => {
        const inputs: Record<string, string[]> = { Model: [], Shape: [] };
        const bytes: Record<string, number[][]> = { Model: [], Shape: [] };
        const expectedValues: Record<string, unknown[]> = { Model: [], Shape: [] };
        for (const one of validCases) {
            const checked = one.subject.decode(one.value);
            expect(checked.errors).toBeUndefined();
            expect(checked.ok).toBe(true);
            const encoded = one.subject.encodeInput(one.value);
            expect(encoded.ok).toBe(true);
            inputs[one.root]!.push(
                toInput(checked.value, one.subject.artifact.descriptor as Shape),
            );
            bytes[one.root]!.push([...encoded.bytes!]);
            expectedValues[one.root]!.push(checked.value);
        }
        for (const name of ['Model', 'Shape']) {
            const rows = laminarRoundTrip(name, inputs[name]!, bytes[name]!);
            rows.forEach(([viaInput, viaBytes, shown], index) => {
                // Both paths build the same nominal value and the same canonical Input.
                expect(viaBytes).toBe(viaInput!);
                expect(viaInput!.endsWith(`#${shown}`)).toBe(true);
            });
        }
        // Spot check that the nominal values are the intended ones.
        const first = laminarRoundTrip('Model', [inputs.Model![0]!], [bytes.Model![0]!])[0]!;
        expect(first[1]!.startsWith(`${SUMMARY}#`)).toBe(true);
        const second = laminarRoundTrip('Model', [inputs.Model![1]!], [bytes.Model![1]!])[0]!;
        expect(second[1]!.split('#')[0]).toBe('|none|||none');
    });

    it('normalizes a nullary union case to no items, and accepts an empty items array', () => {
        expect(shape.decode({ tag: 'Zed' }).value).toEqual({ tag: 'Zed' });
        expect(shape.decode({ tag: 'Zed', items: [] }).value).toEqual({
            tag: 'Zed',
        });
        expect('items' in (shape.decode({ tag: 'Zed', items: [] }).value as object)).toBe(false);
        expect(shape.decode({ tag: 'Circle', items: ['5'] }).value).toEqual({
            tag: 'Circle',
            items: ['5'],
        });
    });
});

describe('list and union external artifact: transport bytes', () => {
    const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
    const text = (value: string) => [...u32(value.length), ...Buffer.from(value)];

    it('writes tag 9 for a list and tag 10 for a case, with names rather than positions', () => {
        // Rect sorts below Zed, yet the wire carries the name.
        expect([...shape.encodeInput({ tag: 'Rect', items: ['2', '3'] }).bytes!]).toEqual([
            10,
            ...text('Rect'),
            ...u32(2),
            3,
            ...text('2'),
            3,
            ...text('3'),
        ]);
        expect([...shape.encodeInput({ tag: 'Zed' }).bytes!]).toEqual([
            10,
            ...text('Zed'),
            ...u32(0),
        ]);
        expect([
            ...shape.encodeInput({
                tag: 'Labeled',
                items: ['q', ['1'], { tag: 'None' }],
            }).bytes!,
        ]).toEqual([
            10,
            ...text('Labeled'),
            ...u32(3),
            2,
            ...text('q'),
            9,
            ...u32(1),
            3,
            ...text('1'),
            7,
        ]);
        const encoded = model.encodeInput({
            counts: ['1'],
            shapes: [],
            grid: [],
            main: { tag: 'None' },
        }).bytes!;
        const asText = Buffer.from(encoded).toString('latin1');
        expect(asText).toContain('counts');
        expect([...encoded].slice(0, 5)).toEqual([5, ...u32(5).slice(0, 4)]);
    });

    it('reports a validation error rather than bytes, with the validator codes', () => {
        const result = shape.encodeInput({ tag: 'Rect', items: ['1'] });
        expect(result.ok).toBe(false);
        expect(result.bytes).toBeUndefined();
        expect(detail(result.errors)).toBe('case-arity:=2 values');
    });

    it('decodes a large list through Laminar decodeBytes', () => {
        const count = 300;
        const counts = Array.from({ length: count }, (_, index) => String(index % 10));
        const encoded = model.encodeInput({
            counts,
            shapes: [],
            grid: [],
            main: { tag: 'None' },
        });
        expect(encoded.ok).toBe(true);
        const result = execute(
            `import Model
import Shape
{
    let mut bytes = ${literal(encoded.bytes!)}
    match Schema.decodeBytes(Model.schema(), ~bytes) {
        Schema.Result.Ok(value) -> Model.summary(value)
        Schema.Result.Err(errors) -> Schema.errorsText(errors)
    }
}`,
        ) as string;
        const sum = result
            .split('|')[0]!
            .split(',')
            .filter((one) => one !== '').length;
        expect(sum).toBe(count);
    });
});

describe('list and union external artifact: malformed JavaScript values', () => {
    const withCounts = (counts: unknown) => ({
        counts,
        shapes: [],
        grid: [],
        main: { tag: 'None' },
    });
    const codes = (result: JsResult) => detail(result.errors);

    it('rejects an array with holes', () => {
        // eslint-disable-next-line no-sparse-arrays
        const holes = ['1', , '3'];
        expect(codes(model.decode(withCounts(holes)))).toBe('missing:counts.1=Int');
        const sparse = new Array(3);
        sparse[2] = '1';
        expect(codes(model.decode(withCounts(sparse)))).toBe(
            'missing:counts.0=Int|missing:counts.1=Int',
        );
        expect(model.encodeInput(withCounts(holes)).ok).toBe(false);
    });

    it('rejects a huge sparse array without walking it', () => {
        const huge = new Array(2 ** 31);
        huge[0] = '1';
        const result = model.decode(withCounts(huge));
        expect(codes(result)).toBe('shape:counts=a list without holes');
    });

    it('rejects extra own keys on an array, sorted, without reading them', () => {
        const extra = ['1'] as unknown as Record<string, unknown>;
        extra.zzz = 1;
        extra.aaa = 2;
        expect(codes(model.decode(withCounts(extra)))).toBe(
            'unknown:counts.aaa=no such field|unknown:counts.zzz=no such field',
        );
        const symbols = ['1'] as unknown as Record<symbol, unknown>;
        symbols[Symbol('s')] = 1;
        expect(codes(model.decode(withCounts(symbols)))).toBe('shape:counts=list');
    });

    it('rejects accessor properties without invoking them', () => {
        let called = false;
        const accessor: string[] = ['1', '2'];
        Object.defineProperty(accessor, 1, {
            get: () => {
                called = true;
                return '2';
            },
            enumerable: true,
        });
        expect(codes(model.decode(withCounts(accessor)))).toBe('shape:counts.1=a data property');
        expect(called).toBe(false);
        // The same for a union's items array and its items property.
        const items = ['1', '2'];
        Object.defineProperty(items, 0, { get: () => '1', enumerable: true });
        expect(codes(shape.decode({ tag: 'Rect', items }))).toBe('shape:0=a data property');
        const named = { tag: 'Rect' };
        Object.defineProperty(named, 'items', {
            get: () => ['1', '2'],
            enumerable: true,
        });
        expect(codes(shape.decode(named))).toBe('shape:items=a data property');
        const tagged = { items: [] };
        Object.defineProperty(tagged, 'tag', {
            get: () => 'Zed',
            enumerable: true,
        });
        expect(codes(shape.decode(tagged))).toBe('union-tag:=Alpha|Circle|Labeled|Nest|Rect|Zed');
    });

    it('rejects cyclic arrays and cyclic unions', () => {
        const loop: unknown[] = [];
        loop.push(loop);
        // List(List(U8)) at grid: the inner list contains itself.
        expect(codes(model.decode({ ...withCounts([]), grid: loop }))).toBe(
            'shape:grid.0=a non-cyclic value',
        );
        // A union whose items array contains the union itself.
        const union: Record<string, unknown> = { tag: 'Nest' };
        union.items = [[union]];
        expect(shape.decode(union).ok).toBe(false);
        const items: unknown[] = [];
        items.push(items);
        expect(codes(shape.decode({ tag: 'Nest', items }))).toBe('shape:0=a non-cyclic value');
        const again: Record<string, unknown> = { tag: 'Circle' };
        again.items = again;
        expect(codes(shape.decode(again))).toBe('shape:items=list');
    });

    it('accumulates every item error, and unknown keys on a union', () => {
        expect(codes(shape.decode({ tag: 'Rect', items: [true, false], zzz: 1, aaa: 2 }))).toBe(
            'type:0=Int|type:1=Int|unknown:aaa=no such field|unknown:zzz=no such field',
        );
        expect(codes(shape.decode({ tag: 'Zed', extra: 1 }))).toBe('unknown:extra=no such field');
        expect(codes(shape.decode({ tag: 'Rect', items: '12' }))).toBe('shape:items=list');
        expect(codes(shape.decode({ tag: 'Rect', items: ['1'], extra: 1 }))).toBe(
            'case-arity:=2 values|unknown:extra=no such field',
        );
    });

    it('rejects a hostile proxy as one shape failure', () => {
        const proxy = new Proxy([], {
            getOwnPropertyDescriptor() {
                throw new Error('trap');
            },
            ownKeys() {
                throw new Error('trap');
            },
        });
        expect(codes(model.decode(withCounts(proxy)))).toBe('shape:=record');
        expect(model.encodeInput(withCounts(proxy)).ok).toBe(false);
    });

    it('handles a large array and a very long error list', () => {
        const count = 200_000;
        const big = Array.from({ length: count }, (_, index) => String(index));
        const decoded = model.decode(withCounts(big));
        expect(decoded.ok).toBe(true);
        expect((decoded.value as { counts: string[] }).counts).toHaveLength(count);
        const encoded = model.encodeInput(withCounts(big.slice(0, 10)));
        expect(encoded.ok).toBe(true);
        // Every element wrong: the errors are accumulated without a stack overflow.
        const bad = model.decode(withCounts(new Array(count).fill(true)));
        expect(bad.ok).toBe(false);
        expect(bad.errors).toHaveLength(count);
        expect(bad.errors![count - 1]).toEqual({
            path: ['counts', String(count - 1)],
            code: 'type',
            expected: 'Int',
        });
        // More than the transport allows is refused by the encoder, not the validator.
        const over = model.encodeInput(withCounts(new Array(300_000).fill('1')));
        expect(over.ok).toBe(false);
        expect(over.errors![0]!.code).toBe('transport-too-large');
    });
});

// ---- Recursive types (platform unions 04, stage 5) ----
//
// A recursive type's artifact is a finite tree with back-edges: the first expansion of each type on a
// path is inlined, a type met again below it is a `nominal` reference node, and the expansion it
// points at carries `rec`. The validator and the byte encoder follow a reference to its expansion.

const treeModule = `type Tree := [Leaf(Int), Branch(List(Tree))]
impl Tree {
    derive schema
    fn leaves(value: Tree): Int {
        match value {
            Tree.Leaf(n) -> 1
            Tree.Branch(kids) -> leavesOf(kids)
        }
    }
    fn leavesOf(kids: List(Tree)): Int {
        match kids {
            [] -> 0
            [kid, ...rest] -> leaves(kid) + leavesOf(rest)
        }
    }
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
const recursiveFiles = {
    '/app/Tree.lm': treeModule,
    '/app/Chain.lm': chainModule,
    '/app/A.lm': pairModule,
    '/app/Doc.lm': docModule,
};
const recursiveImports = 'import Tree\nimport Chain\nimport A\nimport Doc\n';
const recursiveInterfaces = analyzeProgram(root(`${recursiveImports}1`), {
    host: new MemoryModuleHost(recursiveFiles),
    mode: 'dual',
}).interfaces;
const recursiveArtifact = (file: string, name: string) => {
    const artifact = generateSchemaArtifact(
        recursiveInterfaces.values(),
        declarationIdentity(`/app/${file}.lm`, [name]),
        { typeName: `${name}Input` },
    );
    return { artifact, ...runtimeOf(artifact) };
};
const treeArtifact = recursiveArtifact('Tree', 'Tree');
const chainArtifact = recursiveArtifact('Chain', 'Chain');
const pairArtifact = recursiveArtifact('A', 'A');
const docArtifact = recursiveArtifact('Doc', 'Doc');

const executeRecursive = (text: string, maxSteps = 200_000_000) =>
    executeTypedProgram(
        checkProgram(root(text), { host: new MemoryModuleHost(recursiveFiles), mode: 'dual' }),
        { maxSteps },
    );

const leafValue = (n: number) => ({ tag: 'Leaf', items: [String(n)] });
const branchValue = (...kids: unknown[]) => ({ tag: 'Branch', items: [kids] });
const chainValue = (links: number): unknown => {
    let value: unknown = { tag: 'End' };
    for (let index = 0; index < links; index++) value = { tag: 'Link', items: ['1', value] };
    return value;
};

describe('recursive schemas: the generated JavaScript artifact', () => {
    it('describes a recursive type as a finite tree with a labelled root and a reference', () => {
        const descriptor = treeArtifact.artifact.descriptor as any;
        expect(descriptor.rec).toEqual([declarationIdentity('/app/Tree.lm', ['Tree'])]);
        const branch = descriptor.cases.find((one: any) => one.name === 'Branch');
        expect(branch.payload[0]).toEqual({
            kind: 'list',
            item: {
                kind: 'nominal',
                identity: declarationIdentity('/app/Tree.lm', ['Tree']),
                name: 'Tree',
            },
        });
        // A type that is not recursive is unchanged: no label, no reference.
        expect(JSON.stringify(model.artifact.descriptor)).not.toContain('"rec"');
        expect(JSON.stringify(shape.artifact.descriptor)).not.toContain('"nominal"');
        // The recursive type inside a record is labelled where it is expanded, not at the record.
        const doc = docArtifact.artifact.descriptor as any;
        expect(doc.rec).toEqual([declarationIdentity('/app/Doc.lm', ['Doc'])]);
        const tree = doc.fields.find((field: any) => field.key === 'tree').shape;
        expect(tree.rec).toEqual([declarationIdentity('/app/Tree.lm', ['Tree'])]);
    });

    it('names each recursive node in the declaration', () => {
        expect(treeArtifact.artifact.declaration).toBe(
            'export type TreeInput = { readonly tag: "Branch"; readonly items: readonly [readonly TreeInput[]] } | { readonly tag: "Leaf"; readonly items: readonly [string] };',
        );
        expect(chainArtifact.artifact.declaration).toBe(
            'export type ChainInput = { readonly tag: "End" } | { readonly tag: "Link"; readonly items: readonly [string, ChainInput] };',
        );
        expect(pairArtifact.artifact.declaration).toContain(
            '"items": readonly AInput[]; "n": string',
        );
        // Doc holds a Tree, which has its own recursion: one alias for each.
        expect(docArtifact.artifact.declaration).toContain('export type DocInput = {');
        expect(docArtifact.artifact.declaration).toContain('"tree": DocInput_Tree');
        expect(docArtifact.artifact.declaration).toContain('export type DocInput_Tree = ');
    });

    it('type checks the declarations under tsc --strict and narrows on the tag', () => {
        const dir = mkdtempSync(join(tmpdir(), 'laminar-recursive-schema-'));
        try {
            const source = (name: string, text: string) => writeFileSync(join(dir, name), text);
            source(
                'declarations.ts',
                [
                    treeArtifact.artifact.declaration,
                    chainArtifact.artifact.declaration,
                    pairArtifact.artifact.declaration,
                    docArtifact.artifact.declaration,
                    `export const leaves = (tree: TreeInput): number =>
    tree.tag === 'Leaf' ? 1 : tree.items[0].reduce((sum, kid) => sum + leaves(kid), 0);
export const links = (chain: ChainInput): number =>
    chain.tag === 'End' ? 0 : 1 + links(chain.items[1]);
export const depth = (a: AInput): number =>
    a.tag === 'AEnd' ? 0 : 1 + Math.max(0, ...a.items[0].items.map(depth));
export const titles = (doc: DocInput): string[] =>
    [doc.title, ...doc.kids.flatMap(titles), ...(doc.body.tag === 'Some' ? titles(doc.body.value) : [])];
export const tree: DocInput['tree'] = { tag: 'Branch', items: [[{ tag: 'Leaf', items: ['1'] }]] };
export const asTree: TreeInput = tree;
`,
                ].join('\n'),
            );
            source(
                'bad.ts',
                `import type { TreeInput, ChainInput } from './declarations.ts';
export const a: TreeInput = { tag: 'Leaf', items: [1] };
export const b: TreeInput = { tag: 'Branch', items: [[{ tag: 'Nope' }]] };
export const c: ChainInput = { tag: 'Link', items: ['1'] };
`,
            );
            const tsc = join(
                dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
                'bin',
                'tsc',
            );
            const flags = [
                '--noEmit',
                '--strict',
                '--module',
                'ES2022',
                '--moduleResolution',
                'Bundler',
                '--target',
                'ES2022',
                '--allowImportingTsExtensions',
                '--skipLibCheck',
                '--types',
                '',
            ];
            const good = spawnSync(process.execPath, [tsc, ...flags, 'declarations.ts'], {
                cwd: dir,
                encoding: 'utf8',
            });
            expect(good.stdout).toBe('');
            expect(good.status).toBe(0);
            const bad = spawnSync(process.execPath, [tsc, ...flags, 'bad.ts'], {
                cwd: dir,
                encoding: 'utf8',
            });
            expect(bad.status).not.toBe(0);
            expect(bad.stdout.match(/bad\.ts\(\d+,/g)?.length).toBe(3);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }, 120000);

    it('validates a recursive value and returns a copy', () => {
        const value = branchValue(leafValue(1), branchValue(), branchValue(leafValue(2)));
        const decoded = treeArtifact.decode(value);
        expect(decoded.ok).toBe(true);
        expect(decoded.value).toEqual(value);
        expect(decoded.value).not.toBe(value);
        expect(chainArtifact.decode(chainValue(5)).ok).toBe(true);
        expect(
            docArtifact.decode({
                title: 'a',
                body: {
                    tag: 'Some',
                    value: { title: 'b', body: { tag: 'None' }, kids: [], tree: leafValue(0) },
                },
                kids: [],
                tree: branchValue(leafValue(1)),
            }).ok,
        ).toBe(true);
    });

    it('reports a deep failure at its path, with the codes the Laminar decoder gives', () => {
        const invalid: {
            name: string;
            subject: typeof treeArtifact;
            value: unknown;
            input: string;
        }[] = [
            {
                name: 'a wrongly typed leaf below two branches',
                subject: treeArtifact,
                value: branchValue(leafValue(1), branchValue({ tag: 'Leaf', items: [1] })),
                input: `Schema.Input.ICase("Branch", [Schema.Input.IList([Schema.Input.ICase("Leaf", [Schema.Input.IInteger("1")]), Schema.Input.ICase("Branch", [Schema.Input.IList([Schema.Input.ICase("Leaf", [Schema.Input.IBool(true)])])])])])`,
            },
            {
                name: 'an unknown tag below a branch',
                subject: treeArtifact,
                value: branchValue(branchValue({ tag: 'Nope' })),
                input: `Schema.Input.ICase("Branch", [Schema.Input.IList([Schema.Input.ICase("Branch", [Schema.Input.IList([Schema.Input.ICase("Nope", [])])])])])`,
            },
            {
                name: 'the wrong arity of a link deep in a chain',
                subject: chainArtifact,
                value: { tag: 'Link', items: ['1', { tag: 'Link', items: ['2'] }] },
                input: `Schema.Input.ICase("Link", [Schema.Input.IInteger("1"), Schema.Input.ICase("Link", [Schema.Input.IInteger("2")])])`,
            },
        ];
        const lines = invalid.map((one) => jsLines(one.subject.decode(one.value).errors));
        const names = invalid.map((one) => (one.subject === treeArtifact ? 'Tree' : 'Chain'));
        const got = executeRecursive(`${recursiveImports}${prelude}
{
    [${invalid
        .map(
            (one, index) =>
                `match Schema.decode(${names[index]}.schema(), ${one.input}) {
        Schema.Result.Ok(_) -> "ok"
        Schema.Result.Err(errors) -> detail(errors)
    }`,
        )
        .join(',\n    ')}]
}`) as string[];
        const heads = (text: string) =>
            text
                .split('~')
                .map((one) => one.split('=')[0])
                .join('~');
        expect(lines.map(heads)).toEqual(got.map(heads));
        expect(lines[0]).toContain('type:0.1.0.0.0');
    });

    it('rejects a cyclic host value instead of looping, and accepts shared substructure', () => {
        const tree: any = { tag: 'Branch', items: [[]] };
        tree.items[0].push(tree);
        const cyclic = treeArtifact.decode(tree);
        expect(cyclic.ok).toBe(false);
        expect(cyclic.errors?.[0]?.code).toBe('shape');
        const link: any = { tag: 'Link', items: ['1', null] };
        link.items[1] = link;
        expect(chainArtifact.decode(link).ok).toBe(false);
        // The same leaf object under two branches is a DAG, not a cycle.
        const shared = leafValue(7);
        expect(treeArtifact.decode(branchValue(shared, branchValue(shared))).ok).toBe(true);
    });

    it('writes the canonical bytes the Laminar reader decodes, at and over the nesting limit', () => {
        const encoded = treeArtifact.encodeInput(
            branchValue(
                leafValue(1),
                branchValue(),
                branchValue(leafValue(2), branchValue(leafValue(3))),
            ),
        );
        expect(encoded.ok).toBe(true);
        const chain64 = chainArtifact.encodeInput(chainValue(64));
        expect(chain64.ok).toBe(true);
        const got = executeRecursive(`${recursiveImports}${prelude}
fn back(schema: Schema(t), mut ~bytes: mut ~Vector(U8)): String {
    match Schema.decodeBytes(schema, ~bytes) {
        Schema.Result.Ok(value) -> match Schema.encode(schema, value) {
            Schema.Result.Ok(again) -> showInput(again)
            Schema.Result.Err(errors) -> detail(errors)
        }
        Schema.Result.Err(errors) -> detail(errors)
    }
}
fn chainText(n: Int): String { if n == 0 then { "End()" } else { "Link(1,\${chainText(n - 1)},)" } }
{
    let mut tree = ${literal(encoded.bytes!)}
    let mut chain = ${literal(chain64.bytes!)}
    (back(Tree.schema(), ~tree), back(Chain.schema(), ~chain), chainText(64))
}`) as string[];
        expect(got[0]).toBe(
            'Branch([Leaf(1,),Branch([],),Branch([Leaf(2,),Branch([Leaf(3,),],),],),],)',
        );
        expect(got[1]).toBe(got[2]);
        const over = chainArtifact.encodeInput(chainValue(65));
        expect(over.ok).toBe(false);
        expect(over.errors).toEqual([
            { path: [], code: 'transport-depth', expected: 'nested at most 64 deep' },
        ]);
    });
});
