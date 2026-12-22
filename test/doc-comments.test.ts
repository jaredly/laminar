import { expect, test } from 'bun:test';
import { parseSource } from '../src/parse.ts';
import { checkSource, checkSourceWithItems, compileSource } from './backend/checked-source.ts';
import { tsTarget } from '../src/backend/target.ts';
import { descriptionAt, indexDocComments, type DocIndex } from '../src/frontend/doc-comments.ts';

const index = (source: string): DocIndex => indexDocComments(source, parseSource(source));

test('the plan example describes the type and its fields', () => {
    const source = [
        "/// A window's saved settings.",
        'type Settings := {',
        '    /// The window title.',
        '    title: String,',
        '    /// Whether to draw a preview pane.',
        '    preview: Bool,',
        '}',
    ].join('\n');
    const doc = index(source);
    expect(descriptionAt(doc, source.indexOf('type Settings'))).toBe("A window's saved settings.");
    expect(descriptionAt(doc, source.indexOf('title:'))).toBe('The window title.');
    expect(descriptionAt(doc, source.indexOf('preview:'))).toBe('Whether to draw a preview pane.');
});

test('every top-level form can carry a description', () => {
    const source = [
        '/// The dependency.',
        'import Foo',
        '',
        '/// The test.',
        'test "t" { 1 }',
        '',
        '/// The rejection.',
        'rejects "bad" { fn f() { 1 } }',
        '',
        '/// The alias.',
        'type Alias = Foo',
        '',
        '/// The nominal.',
        'type Nominal := { a: Int }',
        '',
        '/// The impl.',
        'impl Nominal {',
        '    fn m() { 1 }',
        '}',
        '',
        '/// The constant.',
        'const answer = 42',
        '',
        '/// The derive.',
        'derive schema',
        '',
        '/// The function.',
        'fn openSettings(path) { path }',
    ].join('\n');
    const report = parseSource(source);
    expect(report.diagnostics).toEqual([]);
    const doc = indexDocComments(source, report);
    const descriptions = [
        'import Foo',
        'test "t"',
        'rejects "bad"',
        'type Alias',
        'type Nominal',
        'impl Nominal',
        'const answer',
        'derive schema',
        'fn openSettings',
    ];
    expect(descriptions.map((needle) => descriptionAt(doc, source.indexOf(needle)))).toEqual([
        'The dependency.',
        'The test.',
        'The rejection.',
        'The alias.',
        'The nominal.',
        'The impl.',
        'The constant.',
        'The derive.',
        'The function.',
    ]);
});

test('a derive description belongs to the derive request, not the type', () => {
    const source = '/// The type.\ntype T := { a: Int }\n/// The request.\nderive schema\n';
    const doc = index(source);
    expect(descriptionAt(doc, source.indexOf('type T'))).toBe('The type.');
    expect(descriptionAt(doc, source.indexOf('derive schema'))).toBe('The request.');
});

test('record fields attach, including record types nested in another type', () => {
    const source = [
        'type Outer := {',
        '    /// The inner record.',
        '    inner: {',
        '        /// The deep field.',
        '        a: Int,',
        '    },',
        '    /// The outer field.',
        '    b: String,',
        '}',
    ].join('\n');
    const doc = index(source);
    expect(descriptionAt(doc, source.indexOf('inner:'))).toBe('The inner record.');
    expect(descriptionAt(doc, source.indexOf('a:'))).toBe('The deep field.');
    expect(descriptionAt(doc, source.indexOf('b:'))).toBe('The outer field.');
});

test('impl members attach under the same rules, including nested impls', () => {
    const source = [
        '/// The type.',
        'type T := { a: Int }',
        '/// The impl.',
        'impl T {',
        '    /// The outer member.',
        '    fn m() { 1 }',
        '    fn n() { 2 }',
        '    /// The inner impl.',
        '    impl U {',
        '        /// The inner member.',
        '        fn p() { 3 }',
        '    }',
        '}',
    ].join('\n');
    const doc = index(source);
    expect(descriptionAt(doc, source.indexOf('impl T'))).toBe('The impl.');
    expect(descriptionAt(doc, source.indexOf('fn m'))).toBe('The outer member.');
    // A member without a block gets nothing, and the block after `{` took the first member.
    expect(descriptionAt(doc, source.indexOf('fn n'))).toBeUndefined();
    expect(descriptionAt(doc, source.indexOf('impl U'))).toBe('The inner impl.');
    expect(descriptionAt(doc, source.indexOf('fn p'))).toBe('The inner member.');
});

test('normalization strips one space or tab, trims empty lines and joins with newlines', () => {
    const source = [
        '///   two spaces kept after the first',
        '///\ttab stripped',
        '///',
        '/// after the empty line',
        'fn f() { 1 }',
    ].join('\n');
    const doc = index(source);
    expect(doc.blocks).toHaveLength(1);
    expect(doc.blocks[0].text).toBe(
        '  two spaces kept after the first\ntab stripped\n\nafter the empty line',
    );
    expect(descriptionAt(doc, source.indexOf('fn f'))).toBe(doc.blocks[0].text);
    const leading = '///\n/// real first\nfn g() { 2 }';
    expect(index(leading).blocks[0].text).toBe('real first');
    const trailing = '/// real last\n///\nfn h() { 3 }';
    expect(index(trailing).blocks[0].text).toBe('real last');
});

test('CRLF input normalizes without carriage returns', () => {
    const source = 'type T := {\r\n    /// The title.\r\n    title: String,\r\n}';
    const doc = index(source);
    expect(doc.blocks).toHaveLength(1);
    expect(doc.blocks[0].text).toBe('The title.');
    expect(source.slice(doc.blocks[0].span.start, doc.blocks[0].span.end)).toBe('/// The title.');
    expect(descriptionAt(doc, source.indexOf('title:'))).toBe('The title.');
});

test('a blank line keeps a decorative block from attaching', () => {
    const source = '/// Section\n\nfn f() { 1 }';
    const doc = index(source);
    expect(doc.blocks.map((b) => b.text)).toEqual(['Section']);
    expect(doc.byStart.size).toBe(0);
    expect(descriptionAt(doc, source.indexOf('fn f'))).toBeUndefined();
});

test('an ordinary comment between blocks and declarations prevents attachment', () => {
    const between = '/// D.\n// ordinary\nfn f() { 1 }';
    const betweenDoc = index(between);
    expect(betweenDoc.blocks.map((b) => b.text)).toEqual(['D.']);
    expect(betweenDoc.byStart.size).toBe(0);
    const split = '/// A.\n// x\n/// B.\nfn g() { 2 }';
    const splitDoc = index(split);
    expect(splitDoc.blocks.map((b) => b.text)).toEqual(['A.', 'B.']);
    expect(descriptionAt(splitDoc, split.indexOf('fn g'))).toBe('B.');
});

test('a doc-like line inside a string is not a documentation comment', () => {
    const source = 'fn f() { "/// not a doc\nstill not" }\n/// Real.\nfn g() { 2 }';
    const doc = index(source);
    expect(doc.blocks.map((b) => b.text)).toEqual(['Real.']);
    expect(descriptionAt(doc, source.indexOf('fn g'))).toBe('Real.');
});

test('a doc-like line inside a block comment is not a documentation comment', () => {
    const source = '/* /// inside\n   /// more */\n/// Real.\nfn f() { 1 }';
    const doc = index(source);
    expect(doc.blocks.map((b) => b.text)).toEqual(['Real.']);
    const between = '/// D.\n/* c */\nfn g() { 2 }';
    expect(index(between).byStart.size).toBe(0);
});

test('four slashes and trailing slashes are ordinary comments', () => {
    const source = '//// four slashes\nfn f() { 1 } /// after code\n';
    expect(index(source).blocks).toEqual([]);
});

test('a block at end of file, before a closing brace or before a non-declaration stays ordinary', () => {
    const atEnd = 'fn f() { 1 }\n/// trailing';
    const beforeExpr = '/// D.\n1 + 2\nfn g() { 2 }';
    const beforeClose = 'impl T {\n/// D.\n}';
    for (const source of [atEnd, beforeExpr, beforeClose]) {
        const doc = index(source);
        expect(doc.blocks).toHaveLength(1);
        expect(doc.byStart.size).toBe(0);
    }
});

test('the nearest of duplicate blocks attaches and earlier ones stay ordinary', () => {
    const source = '/// A.\n\n/// B.\nfn f() { 1 }';
    const doc = index(source);
    expect(doc.blocks.map((b) => b.text)).toEqual(['A.', 'B.']);
    expect(descriptionAt(doc, source.indexOf('fn f'))).toBe('B.');
});

test('an empty block is treated as absent, not as an empty description', () => {
    const source = '///\n///\nfn f() { 1 }';
    const doc = index(source);
    expect(doc.blocks).toHaveLength(1);
    expect(doc.blocks[0].text).toBe('');
    expect(doc.blocks[0].lines).toEqual([]);
    expect(doc.byStart.size).toBe(0);
    expect(descriptionAt(doc, source.indexOf('fn f'))).toBeUndefined();
});

test('needs fields are not documentable', () => {
    const source = 'g :: () ={\n    /// Nope.\n    a: Int,\n}> Int\n\nfn f() { 1 }';
    const doc = index(source);
    expect(doc.blocks.map((b) => b.text)).toEqual(['Nope.']);
    expect(doc.byStart.size).toBe(0);
});

test('every block and line span slices the expected source', () => {
    const source = [
        '/// The title.',
        '/// Shown in the title bar.',
        'type T := {',
        '    /// The name.',
        '    name: String,',
        '}',
    ].join('\n');
    const doc = index(source);
    expect(doc.blocks).toHaveLength(2);
    expect(source.slice(doc.blocks[0].span.start, doc.blocks[0].span.end)).toBe(
        '/// The title.\n/// Shown in the title bar.',
    );
    expect(source.slice(doc.blocks[1].span.start, doc.blocks[1].span.end)).toBe('/// The name.');
    for (const block of doc.blocks) {
        expect(block.lines.map((line) => source.slice(line.span.start, line.span.end))).toEqual(
            block.text.split('\n').map((text) => '/// ' + text),
        );
    }
    expect(doc.blocks[0].text).toBe('The title.\nShown in the title bar.');
});

test('adding or removing descriptions does not change parsing or checking', () => {
    // No import here: checking needs a module host, and this test is about parsing and checking.
    const without = [
        'type Settings := {',
        '    title: String,',
        '}',
        '',
        'const answer = 42',
        '',
        'fn openSettings(path) { path }',
        '',
        'impl Settings {',
        '    fn describe() { 1 }',
        '}',
        '',
        '{ openSettings("x") }',
    ].join('\n');
    const withDocs = [
        '/// The settings.',
        'type Settings := {',
        '    /// The title.',
        '    title: String,',
        '}',
        '',
        '/// The answer.',
        'const answer = 42',
        '',
        '/// Open the file.',
        'fn openSettings(path) { path }',
        '',
        '/// The methods.',
        'impl Settings {',
        '    fn describe() { 1 }',
        '}',
        '',
        '{ openSettings("x") }',
    ].join('\n');
    const plain = parseSource(without);
    const documented = parseSource(withDocs);
    expect(documented.diagnostics).toEqual([]);
    expect(documented.items.map((i) => i.kind)).toEqual(plain.items.map((i) => i.kind));
    const withoutLocations = (value: unknown): unknown =>
        JSON.parse(
            JSON.stringify(value, (key, inner) =>
                key === 'loc' || key === 'end' ? undefined : inner,
            ),
        );
    expect(
        documented.items.map((i) =>
            i.kind === 'valid' ? withoutLocations(i.value) : i.diagnosticIds,
        ),
    ).toEqual(
        plain.items.map((i) => (i.kind === 'valid' ? withoutLocations(i.value) : i.diagnosticIds)),
    );
    // The constant is for dual mode.
    expect(() => checkSource(without, { mode: 'dual' })).not.toThrow();
    expect(() => checkSource(withDocs, { mode: 'dual' })).not.toThrow();
});

test('a program that never reads descriptions compiles to the same output', () => {
    const target = tsTarget('test');
    const plain = 'fn inc(x) { x + 1 }\n\n{ inc(1) }\n';
    const documented = '/// Increment by one.\nfn inc(x) { x + 1 }\n\n{ inc(1) }\n';
    expect(compileSource(documented, { target }).code).toBe(compileSource(plain, { target }).code);
});

test('the checked items carry attached descriptions, and invent none', () => {
    const source = [
        '/// Increment by one.',
        'fn inc(x) { x + 1 }',
        '',
        '/// Decorative, attached to nothing.',
        '',
        'const answer = 42',
        '',
        '{ inc(1) }',
    ].join('\n');
    const { items } = checkSourceWithItems(source, { mode: 'dual' });
    expect(items.map((item) => [item.name, item.description])).toEqual([
        ['inc', 'Increment by one.'],
        ['answer', undefined],
        ['entry', undefined],
    ]);
    // The unattached block stays in the index as an ordinary comment.
    const doc = indexDocComments(source, parseSource(source));
    expect(doc.blocks.map((b) => b.text)).toEqual([
        'Increment by one.',
        'Decorative, attached to nothing.',
    ]);
});

test('union cases in a nominal backing attach', () => {
    const source = [
        'type Mode := [',
        '    /// The compact mode.',
        '    Compact',
        '    /// The full mode.',
        '    Full',
        ']',
    ].join('\n');
    const doc = index(source);
    expect(descriptionAt(doc, source.indexOf('Compact'))).toBe('The compact mode.');
    expect(descriptionAt(doc, source.indexOf('Full'))).toBe('The full mode.');
});

test('union cases outside a nominal backing do not attach', () => {
    const source = ['type Alias := [', '    /// The compact mode.', '    A', ']', ''].join('\n');
    const doc = index(source);
    expect(descriptionAt(doc, source.indexOf('A'))).toBeUndefined();
});

test('a blank line between a case block and the case keeps it unattached', () => {
    const source = ['type Mode := [', '    /// The compact mode.', '', '    Compact', ']', ''].join(
        '\n',
    );
    const doc = index(source);
    expect(descriptionAt(doc, source.indexOf('Compact'))).toBeUndefined();
});
