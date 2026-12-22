import { expect, test } from 'bun:test';
import { compileTsJavaScript } from '../src/backends/ts/javascript.ts';
import { tsValueToReplValue } from '../src/backends/ts/repl-value.ts';
import { Char, EMPTY, Vector } from '../src/backends/ts/runtime.ts';
import { checkReplCell, evaluateReplCell, formatReplValue, prepareReplCell } from '../src/repl.ts';
import { UnsupportedReplValue } from '../src/runtime-values.ts';
import { irCon } from '../src/typed-ir/typed-ir.ts';

const expressions = [
    '0',
    '42 + 1',
    '-7',
    '9007199254740991',
    '1.0',
    '3.25',
    '-0.0',
    'U8.fromInteger(0)',
    'U8.fromInteger(-1)',
    'U32.fromInteger(-1)',
    'U64.fromInteger(3)',
    'U64.fromInteger(-1)',
    'true',
    'false',
    '()',
    '""',
    '"hello\\nworld"',
    '"λ😀"',
    "'x'",
    "'😀'",
    "'\\n'",
    '(1, (), "hi", false)',
    "(-0.0, 1.0, '😀', U64.fromInteger(-1))",
    '[]',
    '[1, 2]',
    '[0, ...[1, 2]]',
    '[Some(1.0), None]',
    '[[1], [], [2, 3]]',
    '[::]',
    '[:1, 2:]',
    "[:{z: '😀', a: []}:]",
    '{}',
    '{z: "last", a: 1.0, m: ()}',
    '{tag: "LooksLikeTag", items: (1, 2)}',
    'Some({b: true, a: 2.0})',
    'None',
    'Ready',
    "Value({b: 'x', a: 3.0}, [:None:])",
    'type Color := [RGB(Int, Int, Int), Black]\nColor.Black',
    'type Color := [RGB(Int, Int, Int), Black]\nColor.RGB(1, 2, 3)',
    'type Message(a) := [Data(a), Quit]\nMessage.Data({z: [Some("x")], a: [:true:]})',
    'type Wrapped := {tag: String, items: (Int, Int)}\nWrapped.{tag: "LooksLikeTag", items: (1, 2)}',
    'fn (n: Int) { n + 1 }',
    'fn make(n: Int) { fn (delta: Int) { n + delta } }\n(Some(make(4)), ())',
];

function compare(text: string, ints?: 'exact') {
    const checked = checkReplCell([], { id: 'cell', text });
    const reference = evaluateReplCell(checked);
    if (checked.kind !== 'checked' || reference.kind !== 'value')
        throw new Error(`expected a reference value, got ${JSON.stringify(reference)}`);
    const { program } = checked;
    const root = program.units.find((unit) => !unit.definition)!;
    const compiled = compileTsJavaScript(program, { ints, suspending: true }).program;
    const result = compiled.startProgram().next();
    expect(result.done).toBe(true);
    const decoded = tsValueToReplValue(result.value, root.signature.type, program.imports);
    expect(formatReplValue(decoded, root.signature.type)).toEqual({
        text: reference.value,
        truncated: reference.truncated,
    });
    return reference.value;
}

test.each(expressions)('TS and reference display %s alike', (text) => {
    compare(text);
});

test.each(['9223372036854775807', '-9223372036854775808', '42'])(
    'TS and reference display exact Int %s alike',
    (text) => expect(compare(text, 'exact')).toBe(text),
);

const huge = `fn huge() { ${'9'.repeat(200)}.0 }`;
test.each([
    ['huge() * huge()', 'Infinity'],
    ['-(huge() * huge())', '-Infinity'],
    ['(huge() * huge()) - (huge() * huge())', 'NaN'],
    ['-0.0', '-0.0'],
])('TS and reference display %s as %s', (expression, expected) => {
    expect(compare(`${huge}\n${expression}`)).toBe(expected);
});

test('reports an unsupported value as a cell refusal, not a runtime fault or placeholder', () => {
    const prepared = prepareReplCell([], { id: 'cell', text: 'fn keep() { 1 }\nkeep()' });
    if (prepared.kind !== 'expression') throw new Error('expected a prepared expression');
    const root = prepared.program.units.find((unit) => !unit.definition)!;
    try {
        tsValueToReplValue({ data: 'unrecognized' }, root.signature.type);
        throw new Error('expected decoding to refuse the result');
    } catch (error) {
        expect(error).toBeInstanceOf(UnsupportedReplValue);
        expect(prepared.fault(error)).toMatchObject({
            kind: 'error',
            phase: 'unsupported',
            diagnostics: [
                { code: 'repl-value-unsupported', message: expect.stringContaining('Int') },
            ],
        });
        expect(prepared.fault(error)).not.toHaveProperty('fragment');
    }
});

test('refuses malformed and unrecognized values, including nested ones', () => {
    const int = irCon('Int');
    const list = irCon('List', int);
    const cyclic = { tag: 'cons', items: [1, undefined] as unknown[] };
    cyclic.items[1] = cyclic;
    expect(() => tsValueToReplValue(cyclic, list)).toThrow('cyclic list');
    expect(() => tsValueToReplValue({ tag: 'cons', items: [1, 2] }, list)).toThrow(
        UnsupportedReplValue,
    );
    expect(() => tsValueToReplValue(new Vector([1, EMPTY]), irCon('Vector', int))).toThrow(
        UnsupportedReplValue,
    );
    expect(() => tsValueToReplValue({ tag: 'None', items: [1] }, irCon('Option', int))).toThrow(
        UnsupportedReplValue,
    );
    expect(() => tsValueToReplValue(new Char(0xd800), irCon('Char'))).toThrow(UnsupportedReplValue);
    expect(() => tsValueToReplValue({ native: 1 }, irCon('HostHandle'))).toThrow(
        UnsupportedReplValue,
    );
});

test('accepts positional records in checked field order', () => {
    const type = {
        tag: 'record' as const,
        fields: [
            { name: 'a', type: irCon('Float') },
            { name: 'z', type: irCon('Char') },
        ],
    };
    const decoded = tsValueToReplValue([2, new Char(120)], type);
    expect(formatReplValue(decoded, type).text).toBe("{a: 2.0, z: 'x'}");
});

test('decodes a long cons spine without recursing per list item', () => {
    let value: unknown = { tag: 'nil', items: [] };
    for (let i = 19_999; i >= 0; i--) value = { tag: 'cons', items: [i, value] };
    const decoded = tsValueToReplValue(value, irCon('List', irCon('Int')));
    expect(decoded).toHaveLength(20_000);
});
