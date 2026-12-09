// Platform unions task 01, stage 3: published shapes for lists and payload unions.
//
// The shapes flow through `resolveSchemaShape` into `schemaShapes`, and `schemaFingerprint` walks
// them. The fingerprint must follow payload structure and descriptions, and must not depend on
// the source order of union cases (the shape already sorts them by name).
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { analyzeProgram, MemoryModuleHost } from '../src/modules.ts';
import { declarationIdentity } from '../src/frontend/identity.ts';
import {
    collectSchemaShapes,
    schemaEncodingVersion,
    schemaFingerprint,
} from '../src/schema-shapes.ts';
import { generateSchemaArtifactFromShapes } from '../src/schema-js.ts';

setDefaultTimeout(60_000);

const shapes = (text: string) =>
    collectSchemaShapes(
        analyzeProgram(
            { id: '/app/main.lm', path: '/app/main.lm', text: 'import Msg as M\n1' },
            { host: new MemoryModuleHost({ '/app/Msg.lm': text }), mode: 'dual' },
        ).interfaces.values(),
    );
const identity = declarationIdentity('/app/Msg.lm', ['Msg']);
const fingerprint = (text: string) => schemaFingerprint(identity, shapes(text));

const base = `type Msg := [
    Quit,
    Move(Int, Int),
    Say(String),
]
impl Msg { derive schema }
`;
const withRecord = `type Row := {names: List(String), count: Int}
impl Row { derive schema }
type opaque Msg := {rows: List(Row), note: Option(List(Int))}
impl Msg { derive schema }
`;

describe('list and union schema shapes (platform unions 01, stage 3)', () => {
    it('publishes list and union shapes with cases sorted by name', () => {
        const published = shapes(base).get(identity);
        expect(published?.shape.kind).toBe('union');
        if (published?.shape.kind !== 'union') return;
        expect(published.shape.cases.map((one) => one.name)).toEqual(['Move', 'Quit', 'Say']);
        expect(published.shape.cases[0]!.payload).toHaveLength(2);
        expect(published.shape.cases[1]!.payload).toHaveLength(0);

        const rows = shapes(withRecord).get(identity);
        expect(rows?.shape.kind).toBe('record');
        if (rows?.shape.kind !== 'record') return;
        expect(rows.shape.fields[0]!.shape.kind).toBe('list');
        const note = rows.shape.fields[1]!.shape;
        expect(note.kind === 'option' && note.inner.kind).toBe('list');
    });

    it('bumps the encoding version for the new kinds', () => {
        expect(schemaEncodingVersion).toBe(3);
    });

    it('is stable and does not change when union cases are reordered in source', () => {
        const reordered = base.replace(
            '    Quit,\n    Move(Int, Int),\n    Say(String),\n',
            '    Say(String),\n    Move(Int, Int),\n    Quit,\n',
        );
        expect(reordered).not.toBe(base);
        expect(fingerprint(base)).toBe(fingerprint(base));
        expect(fingerprint(reordered)).toBe(fingerprint(base));
    });

    it('changes when a payload type changes', () => {
        const original = fingerprint(base);
        expect(fingerprint(base.replace('Say(String)', 'Say(Int)'))).not.toBe(original);
        expect(fingerprint(base.replace('Move(Int, Int)', 'Move(Int, Int, Int)'))).not.toBe(
            original,
        );
        expect(fingerprint(base.replace('Move(Int, Int)', 'Move(Int, String)'))).not.toBe(
            original,
        );
    });

    it('changes when a case name changes', () => {
        expect(fingerprint(base.replace('Say(String)', 'Shout(String)'))).not.toBe(
            fingerprint(base),
        );
    });

    it('changes when a list element type, or a field wrapped in a list, changes', () => {
        const original = fingerprint(withRecord);
        expect(fingerprint(withRecord.replace('List(String)', 'List(Int)'))).not.toBe(original);
        expect(fingerprint(withRecord.replace('Option(List(Int))', 'Option(Int)'))).not.toBe(
            original,
        );
        expect(fingerprint(withRecord.replace('rows: List(Row)', 'rows: Row'))).not.toBe(original);
    });

    it('changes when a case description changes', () => {
        const described = base.replace(
            '    Say(String),',
            '    /// Say something\n    Say(String),',
        );
        const edited = described.replace('Say something', 'Say something else');
        const original = fingerprint(base);
        expect(described).not.toBe(base);
        expect(fingerprint(described)).not.toBe(original);
        expect(fingerprint(edited)).not.toBe(fingerprint(described));
    });

    it('generates an external JavaScript artifact for unions and lists', () => {
        const union = generateSchemaArtifactFromShapes(shapes(base), identity);
        expect(union.declaration).toBe(
            'export type MsgInput = { readonly tag: "Move"; readonly items: readonly [string, string] } | { readonly tag: "Quit" } | { readonly tag: "Say"; readonly items: readonly [string] };',
        );
        expect((union.descriptor as { kind: string }).kind).toBe('union');
        const record = generateSchemaArtifactFromShapes(shapes(withRecord), identity);
        expect(record.declaration).toContain('"names": readonly string[]');
        expect(record.declaration).toContain('"rows": readonly {');
    });
});
