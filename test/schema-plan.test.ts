// Target-neutral schema rule planner (docs/plans/schema-spec-unification.md, phase 4).
//
// Pins the shared rules and representative plans: every node kind, defaults (including signed
// zero), recursion labels, cross-module nominals and a wire-conversion shape. The planner is
// pure data: it imports the canonical spec and produces no source text.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync } from 'node:fs';
import { declarationIdentity } from '../src/frontend/identity.ts';
import {
    integerBounds,
    integerInRange,
    planSchema,
    portableDefault,
    schemaConventions,
    schemaErrorCodes,
    schemaExpectedText,
    schemaFloatRules,
    schemaInputTags,
    schemaInputTagsInOrder,
    schemaIntegerRules,
    schemaKindExpected,
    schemaLimits,
    schemaScalarRules,
    schemaTransportEncodings,
    schemaTransportLayout,
    structuralExpected,
    type PlanNode,
    type PlanRecord,
    type SchemaPlan,
} from '../src/schema/plan.ts';
import { fixtures, type SchemaFixture } from './support/schema-conformance/fixtures.ts';
import { identityOf, shapesOf } from './support/schema-conformance/harness.ts';

setDefaultTimeout(120_000);

const fixtureNamed = (name: string): SchemaFixture => {
    const found = fixtures.find((one) => one.name === name);
    if (!found) throw Error(`No fixture named ${name}`);
    return found;
};

const planCache = new Map<string, SchemaPlan>();
const planOf = (name: string, options: { ints?: 'default' | 'exact' } = {}): SchemaPlan => {
    const key = `${name}:${options.ints ?? ''}`;
    const cached = planCache.get(key);
    if (cached) return cached;
    const fixture = fixtureNamed(name);
    const shapes = shapesOf(fixture);
    const ints = options.ints ?? fixture.ints;
    const plan = planSchema(identityOf(fixture), shapes, ints ? { ints } : {});
    planCache.set(key, plan);
    return plan;
};

const record = (node: PlanNode): PlanRecord => {
    if (node.kind !== 'record') throw Error(`Expected record, got ${node.kind}`);
    return node;
};

const field = (node: PlanNode, key: string) => {
    const found = record(node).fields.find((one) => one.key === key);
    if (!found) throw Error(`No field named ${key}`);
    return found;
};

const isPlainData = (value: unknown, stack = new Set<unknown>()): boolean => {
    if (value === null) return true;
    if (typeof value !== 'object') return typeof value !== 'function';
    if (stack.has(value)) return false;
    stack.add(value);
    const values = Array.isArray(value) ? value : Object.values(value as Record<string, unknown>);
    const ok = values.every((one) => isPlainData(one, stack));
    stack.delete(value);
    return ok;
};

describe('schema planner shared constants', () => {
    it('defines the ten Input tags in algebra and transport order', () => {
        expect(schemaInputTagsInOrder.map((one) => [one.kind, one.tag, one.constructor])).toEqual([
            ['bool', 1, 'IBool'],
            ['string', 2, 'IString'],
            ['integer', 3, 'IInteger'],
            ['float', 4, 'IFloat'],
            ['record', 5, 'IRecord'],
            ['enum', 6, 'IEnum'],
            ['none', 7, 'INone'],
            ['some', 8, 'ISome'],
            ['list', 9, 'IList'],
            ['case', 10, 'ICase'],
        ]);
        expect(schemaInputTags.record.tag).toBe(5);
        expect(schemaInputTags.case.tag).toBe(10);
    });

    it('defines shared limits and derives transport expected text from them', () => {
        expect(schemaLimits).toEqual({
            maxListLength: 1048576,
            maxTransportEntries: 1048576,
            maxTransportBytes: 1048576,
            maxTransportDepth: 64,
        });
        expect(schemaExpectedText.transport.depth).toBe('nested at most 64 deep');
        expect(schemaExpectedText.transport.bytes).toBe('at most 1048576 bytes');
        expect(schemaExpectedText.transport.tag).toBe('an Input tag 1 through 10');
        expect(schemaConventions.list.maxLength).toBe(schemaLimits.maxListLength);
        expect(schemaConventions.defaults.signedZeroMarker).toBe('-0');
    });

    it('defines stable error codes and expected strings', () => {
        expect(Object.values(schemaErrorCodes)).toEqual([
            'shape',
            'type',
            'missing',
            'duplicate',
            'unknown',
            'canonical-integer',
            'enum-case',
            'option-tag',
            'integer-range',
            'non-finite',
            'union-tag',
            'case-arity',
            'transport-truncated',
            'transport-trailing',
            'transport-tag',
            'transport-depth',
            'transport-malformed',
            'transport-too-large',
        ]);
        expect(schemaExpectedText.nonFinite).toBe('a finite value');
        expect(schemaExpectedText.canonicalInteger).toBe('canonical base-10 text');
        expect(schemaExpectedText.integerRange).toBe('value out of range');
        expect(schemaExpectedText.optionTag).toBe('None or Some');
        expect(schemaExpectedText.unknownField).toBe('no such field');
        expect(schemaExpectedText.dataProperty).toBe('a data property');
        expect(schemaExpectedText.nonCyclic).toBe('a non-cyclic value');
        expect(schemaExpectedText.listWithoutHoles).toBe('a list without holes');
        expect(schemaKindExpected).toEqual({
            bool: 'Bool',
            string: 'String',
            float: 'Float',
            integer: 'integer',
            record: 'record',
            enum: 'enum',
            option: 'option',
            list: 'list',
            union: 'union',
        });
    });

    it('defines scalar integer canonicalization, bounds and external representations', () => {
        expect(integerBounds('U8')).toEqual({ min: '0', max: '255' });
        expect(integerBounds('U32')).toEqual({ min: '0', max: '4294967295' });
        expect(integerBounds('U64')).toEqual({ min: '0', max: '18446744073709551615' });
        expect(integerBounds('Int', 'default')).toEqual({
            min: '-9007199254740991',
            max: '9007199254740991',
        });
        expect(integerBounds('Int', 'exact')).toEqual({
            min: '-9223372036854775808',
            max: '9223372036854775807',
        });
        expect(schemaIntegerRules.U8.external).toBe('number');
        expect(schemaIntegerRules.U32.external).toBe('number');
        expect(schemaIntegerRules.Int.external).toBe('text');
        expect(schemaIntegerRules.U64.external).toBe('text');
        expect(schemaIntegerRules.Int.canonical.pattern).toBe('^(?:0|-?[1-9][0-9]*)$');
        expect(schemaIntegerRules.U64.canonical.pattern).toBe('^(?:0|[1-9][0-9]*)$');
        for (const bad of ['01', '-0', '+1', '', ' 1', '1.0']) {
            expect(integerInRange(bad, 'Int', 'exact')).toBe(false);
            expect(integerInRange(bad, 'U64', 'exact')).toBe(false);
        }
        expect(integerInRange('-9007199254740992', 'Int', 'default')).toBe(false);
        expect(integerInRange('-9223372036854775808', 'Int', 'exact')).toBe(true);
        expect(integerInRange('18446744073709551616', 'U64', 'exact')).toBe(false);
    });

    it('defines float, scalar, option/record/list/union conventions and transport steps', () => {
        expect(schemaFloatRules).toEqual({
            scalar: 'Float',
            external: 'number',
            finite: true,
            preservesSignedZero: true,
            signedZeroMarker: '-0',
            transport: {
                tag: 4,
                encoding: 'ieee754-binary64',
                byteOrder: 'little-endian',
                bytes: 8,
            },
        });
        expect(schemaScalarRules.Bool).toMatchObject({
            external: 'boolean',
            inputTag: 'bool',
            transportTag: 1,
        });
        expect(schemaScalarRules.U8).toMatchObject({
            external: 'number',
            inputTag: 'integer',
            transportTag: 3,
        });
        expect(schemaScalarRules.Int).toMatchObject({
            external: 'text',
            inputTag: 'integer',
            transportTag: 3,
        });
        expect(schemaConventions.option).toMatchObject({
            externalTagKey: 'tag',
            externalValueKey: 'value',
            tags: { none: 'None', some: 'Some' },
            absentField: 'none',
        });
        expect(schemaConventions.record).toMatchObject({
            keyOrder: 'declaration',
            missing: 'default-or-option-none-or-error',
            unknownKeys: 'sorted-reject-after-field-errors',
        });
        expect(schemaConventions.union).toMatchObject({
            caseOrder: 'code-point-sorted',
            payload: 'positional',
            nullaryItems: 'absent-on-output-empty-accepted-on-input',
            payloadPath: 'string-index',
        });
        expect(schemaTransportEncodings).toMatchObject({
            byteOrder: 'little-endian',
            text: 'utf-8',
            float: 'ieee754-binary64',
        });
        expect(schemaTransportLayout.none).toEqual([{ step: 'tag' }]);
        expect(schemaTransportLayout.some).toEqual([
            { step: 'tag' },
            { step: 'value', meaning: 'some-inner' },
        ]);
        expect(schemaTransportLayout.list).toEqual([
            { step: 'tag' },
            { step: 'u32-count', meaning: 'element-count' },
            {
                step: 'repeat',
                count: 'element-count',
                body: [{ step: 'value', meaning: 'list-item' }],
            },
        ]);
        expect(schemaTransportLayout.record).toEqual([
            { step: 'tag' },
            { step: 'u32-count', meaning: 'entry-count' },
            {
                step: 'repeat',
                count: 'entry-count',
                body: [
                    {
                        step: 'text',
                        encoding: 'utf-8',
                        length: 'u32-little-endian',
                        meaning: 'record-key',
                    },
                    { step: 'value', meaning: 'record-value' },
                ],
            },
        ]);
        expect(schemaTransportLayout.case.map((one) => one.step)).toEqual([
            'tag',
            'text',
            'u32-count',
            'repeat',
        ]);
        expect(schemaTransportLayout.float[1]).toEqual({
            step: 'binary64',
            byteOrder: 'little-endian',
            bytes: 8,
            finiteOnly: true,
        });
    });

    it('normalizes defaults as portable JSON data, keeping signed zero', () => {
        expect(portableDefault(undefined)).toBeNull();
        expect(portableDefault({ kind: 'float', value: -0 })).toEqual({
            kind: 'float',
            value: '-0',
        });
        expect(portableDefault({ kind: 'float', value: 0 })).toEqual({ kind: 'float', value: 0 });
        expect(
            portableDefault({
                kind: 'record',
                fields: [
                    { key: 'ratio', value: { kind: 'float', value: -0 } },
                    {
                        key: 'note',
                        value: { kind: 'option', value: { kind: 'string', value: 'a' } },
                    },
                ],
            }),
        ).toEqual({
            kind: 'record',
            fields: [
                { key: 'ratio', value: { kind: 'float', value: '-0' } },
                { key: 'note', value: { kind: 'option', value: { kind: 'string', value: 'a' } } },
            ],
        });
    });
});

describe('schema planner plans', () => {
    it('plans every scalar kind with its validation and encoding operations', () => {
        const plan = planOf('scalars');
        expect(plan).toMatchObject({
            name: 'Scalars',
            ints: 'default',
            transportVersion: 3,
            recursive: false,
            nominals: [{ identity: identityOf(fixtureNamed('scalars')), name: 'Scalars' }],
        });
        const root = record(plan.root);
        expect(root.encoding).toEqual({
            op: 'record',
            inputTag: 'record',
            inputConstructor: 'IRecord',
            transportTag: 5,
            fieldOrder: 'declaration',
        });
        expect(root.validation).toMatchObject({
            op: 'record',
            missing: 'per-field',
            unknownKeys: 'sorted-reject-after-field-errors',
            duplicateKeys: 'reject-on-input',
            shapeError: { code: 'shape', expected: 'record' },
        });
        expect(root.fields.map((one) => one.key)).toEqual(['b', 's', 'u8', 'u32', 'i', 'u64', 'f']);
        expect(field(plan.root, 'b').shape).toMatchObject({
            kind: 'scalar',
            name: 'Bool',
            expected: 'Bool',
            kindExpected: 'Bool',
            validation: { op: 'bool', externalType: 'boolean' },
            encoding: {
                op: 'scalar',
                inputTag: 'bool',
                inputConstructor: 'IBool',
                transportTag: 1,
            },
        });
        expect(field(plan.root, 's').shape.validation.op).toBe('string');
        expect(field(plan.root, 'u8').shape.validation).toMatchObject({
            op: 'integer',
            scalar: 'U8',
            externalType: 'number',
            canonical: { signed: false },
            bounds: { min: '0', max: '255' },
        });
        expect(field(plan.root, 'u32').shape.validation).toMatchObject({
            op: 'integer',
            scalar: 'U32',
            bounds: { min: '0', max: '4294967295' },
        });
        expect(field(plan.root, 'i').shape.validation).toMatchObject({
            op: 'integer',
            scalar: 'Int',
            externalType: 'text',
            canonical: { signed: true },
            bounds: { min: '-9007199254740991', max: '9007199254740991' },
            errors: {
                type: { code: 'type', expected: 'Int' },
                canonical: { code: 'canonical-integer', expected: 'canonical base-10 text' },
                range: { code: 'integer-range', expected: 'value out of range' },
            },
        });
        expect(field(plan.root, 'u64').shape.validation).toMatchObject({
            op: 'integer',
            scalar: 'U64',
            bounds: { min: '0', max: '18446744073709551615' },
        });
        expect(field(plan.root, 'u8').shape.encoding).toMatchObject({
            integerText: 'number-to-decimal',
            transportTag: 3,
        });
        expect(field(plan.root, 'i').shape.encoding).toMatchObject({
            integerText: 'canonical-text',
            transportTag: 3,
        });
        expect(field(plan.root, 'f').shape.validation).toEqual({
            op: 'float',
            externalType: 'number',
            finite: true,
            preservesSignedZero: true,
            typeError: { code: 'type', expected: 'Float' },
            finiteError: { code: 'non-finite', expected: 'a finite value' },
        });
        expect(field(plan.root, 'f').shape.encoding).toMatchObject({
            inputTag: 'float',
            inputConstructor: 'IFloat',
            transportTag: 4,
        });
        expect(field(plan.root, 'b').missing).toBe('error');
        expect(field(plan.root, 'b').missingError).toEqual({ code: 'missing', expected: 'Bool' });
        expect(field(plan.root, 'b').duplicateError).toEqual({
            code: 'duplicate',
            expected: 'Bool',
        });
        expect(isPlainData(plan)).toBe(true);
    });

    it('uses the exact Int domain when requested', () => {
        const plan = planOf('exactInts');
        expect(plan.ints).toBe('exact');
        expect(field(plan.root, 'i').shape.validation).toMatchObject({
            bounds: { min: '-9223372036854775808', max: '9223372036854775807' },
        });
        const exact = planOf('scalars', { ints: 'exact' });
        expect(field(exact.root, 'i').shape.validation).toMatchObject({
            bounds: { min: '-9223372036854775808', max: '9223372036854775807' },
        });
    });

    it('plans options, absent option fields and nested options', () => {
        const plan = planOf('options');
        const note = field(plan.root, 'note');
        expect(note.missing).toBe('none');
        expect(note.missingError).toBeNull();
        expect(note.shape).toMatchObject({
            kind: 'option',
            expected: 'option',
            kindExpected: 'option',
            encoding: { noneTag: 7, someTag: 8, inputNone: 'none', inputSome: 'some' },
            validation: {
                op: 'option',
                tags: { none: 'None', some: 'Some' },
                tagError: { code: 'option-tag', expected: 'None or Some' },
                shapeError: { code: 'shape', expected: 'option' },
                missingValueError: { code: 'missing', expected: 'String' },
            },
        });
        const deep = field(plan.root, 'deep').shape;
        expect(deep.kind).toBe('option');
        if (deep.kind === 'option') {
            expect(deep.inner.kind).toBe('option');
            if (deep.inner.kind === 'option') {
                expect(deep.validation.missingValueError).toEqual({
                    code: 'missing',
                    expected: 'option',
                });
                expect(deep.inner.validation.missingValueError).toEqual({
                    code: 'missing',
                    expected: 'U64',
                });
                expect(deep.inner.inner.kind).toBe('scalar');
            }
        }
    });

    it('plans an enum with its case list and error expectations', () => {
        const plan = planOf('enums');
        expect(plan.root).toMatchObject({
            kind: 'enum',
            expected: 'enum',
            kindExpected: 'enum',
            cases: [{ name: 'Compact' }, { name: 'Full' }],
            validation: {
                op: 'enum',
                typeError: { code: 'type', expected: 'enum' },
                shapeError: { code: 'shape', expected: 'enum' },
                caseError: { code: 'enum-case', expected: 'Compact|Full' },
            },
            encoding: {
                op: 'enum',
                inputTag: 'enum',
                inputConstructor: 'IEnum',
                transportTag: 6,
            },
        });
    });

    it('plans a union with sorted cases, arity and payload operations', () => {
        const plan = planOf('unions');
        expect(plan.root.kind).toBe('union');
        if (plan.root.kind !== 'union') return;
        expect(plan.root.cases.map((one) => one.name)).toEqual([
            'Alpha',
            'Circle',
            'Labeled',
            'Rect',
            'Zed',
        ]);
        expect(plan.root.expected).toBe('union');
        expect(plan.root.validation.tagError).toEqual({
            code: 'union-tag',
            expected: 'Alpha|Circle|Labeled|Rect|Zed',
        });
        const rect = plan.root.cases.find((one) => one.name === 'Rect')!;
        expect(rect.arity).toBe(2);
        expect(rect.arityError).toEqual({ code: 'case-arity', expected: '2 values' });
        expect(rect.payload.map((one) => one.kind)).toEqual(['scalar', 'scalar']);
        expect(rect.payloadMissingErrors).toEqual([
            { code: 'missing', expected: 'Int' },
            { code: 'missing', expected: 'Int' },
        ]);
        const zed = plan.root.cases.find((one) => one.name === 'Zed')!;
        expect(zed.arity).toBe(0);
        expect(zed.arityError).toEqual({ code: 'case-arity', expected: '0 values' });
        const labeled = plan.root.cases.find((one) => one.name === 'Labeled')!;
        expect(labeled.payload.map((one) => one.kind)).toEqual(['scalar', 'list', 'option']);
        expect(labeled.payload[2]).toMatchObject({
            kind: 'option',
            inner: {
                kind: 'enum',
                nominal: {
                    identity: declarationIdentity('/app/Shape.lm', ['Tag']),
                    name: 'Tag',
                },
                expected: 'Tag',
                kindExpected: 'enum',
            },
        });
        expect(plan.root.encoding).toMatchObject({
            op: 'union',
            inputTag: 'case',
            inputConstructor: 'ICase',
            transportTag: 10,
            caseIdentity: 'name',
            payload: 'positional',
        });
        expect(plan.nominals.map((one) => one.name)).toEqual(['Shape', 'Tag']);
    });

    it('plans lists, nested lists, option lists and nominal element records', () => {
        const plan = planOf('lists');
        const counts = field(plan.root, 'counts');
        expect(counts.shape).toMatchObject({
            kind: 'list',
            expected: 'list',
            kindExpected: 'list',
            validation: {
                op: 'list',
                elementErrors: 'collect-all',
                itemPath: 'string-index',
                holeError: { code: 'missing', expected: 'Int' },
                sparseError: { code: 'shape', expected: 'a list without holes' },
                maxLength: schemaLimits.maxListLength,
                shapeError: { code: 'shape', expected: 'list' },
            },
            encoding: {
                op: 'list',
                inputTag: 'list',
                inputConstructor: 'IList',
                transportTag: 9,
            },
        });
        const items = field(plan.root, 'items').shape;
        expect(items.kind).toBe('list');
        if (items.kind === 'list') {
            expect(items.item).toMatchObject({
                kind: 'record',
                expected: 'Item',
                kindExpected: 'record',
                nominal: { identity: declarationIdentity('/app/Model.lm', ['Item']), name: 'Item' },
            });
            expect(record(items.item).fields.map((one) => one.key)).toEqual(['name', 'tag']);
        }
        const grid = field(plan.root, 'grid').shape;
        expect(grid.kind).toBe('list');
        if (grid.kind === 'list') {
            expect(grid.item.kind).toBe('list');
            if (grid.item.kind === 'list') {
                expect(grid.item.validation.holeError).toEqual({
                    code: 'missing',
                    expected: 'U8',
                });
            }
        }
        const rows = field(plan.root, 'rows').shape;
        expect(rows.kind).toBe('list');
        if (rows.kind === 'list') {
            expect(rows.item).toMatchObject({ kind: 'record', expected: 'record' });
        }
        expect(field(plan.root, 'notes').missing).toBe('none');
    });

    it('normalizes defaults and nominal expected text in record plans', () => {
        const plan = planOf('recordDefaults');
        expect(plan.nominals.map((one) => one.name)).toEqual([
            'Settings',
            'Mode',
            'UserId',
            'Inner',
        ]);
        const title = field(plan.root, 'title');
        expect(title.missing).toBe('default');
        expect(title.default).toEqual({ kind: 'string', value: 'Untitled' });
        const width = field(plan.root, 'width');
        expect(width.default).toEqual({ kind: 'int', text: '800', scalar: 'U32' });
        const ratio = field(plan.root, 'ratio');
        expect(ratio.default).toEqual({ kind: 'float', value: '-0' });
        expect(ratio.shape).toMatchObject({ kind: 'scalar', name: 'Float' });
        const mode = field(plan.root, 'mode');
        expect(mode.default).toEqual({ kind: 'enum', name: 'Compact' });
        expect(mode.shape).toMatchObject({
            kind: 'enum',
            expected: 'Mode',
            kindExpected: 'enum',
            nominal: {
                identity: declarationIdentity('/app/Settings.lm', ['Mode']),
                name: 'Mode',
            },
            validation: {
                caseError: { code: 'enum-case', expected: 'Compact|Full' },
            },
        });
        // A missing nominal field names the canonical type; the node's own structural error
        // still says "enum". This is the blocker-resolution contract for phases 5 and 6.
        expect(mode.missingError).toBeNull();
        expect(mode.duplicateError).toEqual({ code: 'duplicate', expected: 'Mode' });
        expect(structuralExpected(mode.shape)).toBe('enum');
        const note = field(plan.root, 'note');
        expect(note.default).toEqual({
            kind: 'option',
            value: { kind: 'string', value: 'auto' },
        });
        const id = field(plan.root, 'id');
        expect(id.default).toEqual({ kind: 'int', text: '7', scalar: 'Int' });
        expect(id.shape).toMatchObject({
            kind: 'scalar',
            name: 'Int',
            expected: 'UserId',
            kindExpected: 'Int',
            nominal: {
                identity: declarationIdentity('/app/Settings.lm', ['UserId']),
                name: 'UserId',
            },
            validation: { bounds: { min: '-9007199254740991', max: '9007199254740991' } },
        });
        const inner = field(plan.root, 'inner');
        expect(inner.default).toEqual({
            kind: 'record',
            fields: [
                { key: 'enabled', value: { kind: 'bool', value: true } },
                { key: 'level', value: { kind: 'int', text: '3', scalar: 'U8' } },
            ],
        });
        expect(inner.shape).toMatchObject({
            kind: 'record',
            expected: 'Inner',
            kindExpected: 'record',
            nominal: {
                identity: declarationIdentity('/app/Settings.lm', ['Inner']),
                name: 'Inner',
            },
        });
        expect(record(inner.shape).fields.map((one) => one.key)).toEqual(['level', 'enabled']);
        const coord = field(plan.root, 'coord');
        expect(coord.default).toEqual({
            kind: 'record',
            fields: [
                { key: 'enabled', value: { kind: 'bool', value: true } },
                { key: 'level', value: { kind: 'int', text: '4', scalar: 'U8' } },
            ],
        });
        expect(coord.shape).toMatchObject({
            kind: 'record',
            expected: 'Inner',
            nominal: {
                identity: declarationIdentity('/app/Settings.lm', ['Inner']),
                name: 'Inner',
            },
        });
        expect(field(plan.root, 'coord').missingError).toBeNull();
        expect(isPlainData(plan)).toBe(true);
    });

    it('plans integer extrema defaults in every integer scalar', () => {
        const plan = planOf('integerDefaults');
        expect(field(plan.root, 'u8max').default).toEqual({
            kind: 'int',
            text: '255',
            scalar: 'U8',
        });
        expect(field(plan.root, 'u32max').default).toEqual({
            kind: 'int',
            text: '4294967295',
            scalar: 'U32',
        });
        expect(field(plan.root, 'u64max').default).toEqual({
            kind: 'int',
            text: '18446744073709551615',
            scalar: 'U64',
        });
        expect(field(plan.root, 'intEdge').default).toEqual({
            kind: 'int',
            text: '-9007199254740991',
            scalar: 'Int',
        });
    });

    it('labels recursive expansions and leaves back-edges as nominal references', () => {
        const plan = planOf('recursiveTree');
        expect(plan.recursive).toBe(true);
        const treeIdentity = declarationIdentity('/app/Tree.lm', ['Tree']);
        expect(plan.root.rec).toEqual([treeIdentity]);
        expect(plan.nominals).toEqual([{ identity: treeIdentity, name: 'Tree' }]);
        expect(plan.root.kind).toBe('union');
        if (plan.root.kind !== 'union') return;
        const branch = plan.root.cases.find((one) => one.name === 'Branch')!;
        expect(branch.payload[0].kind).toBe('list');
        if (branch.payload[0].kind === 'list') {
            expect(branch.payload[0].item).toMatchObject({
                kind: 'nominal',
                identity: treeIdentity,
                name: 'Tree',
                expected: 'Tree',
                validation: { op: 'ref', identity: treeIdentity, name: 'Tree' },
                encoding: { op: 'ref', identity: treeIdentity, name: 'Tree' },
            });
        }
        const leaf = plan.root.cases.find((one) => one.name === 'Leaf')!;
        expect(leaf.payload[0]).toMatchObject({ kind: 'scalar', name: 'Int' });
    });

    it('labels nested recursive nominals without unfolding forever', () => {
        const doc = planOf('recursiveDoc');
        expect(doc.recursive).toBe(true);
        expect(doc.root.rec).toEqual([declarationIdentity('/app/Doc.lm', ['Doc'])]);
        expect(doc.nominals.map((one) => one.name)).toEqual(['Doc', 'Tree']);
        const tree = field(doc.root, 'tree');
        expect(tree.shape.rec).toEqual([declarationIdentity('/app/Tree.lm', ['Tree'])]);
        expect(tree.shape.kind).toBe('union');
        const body = field(doc.root, 'body').shape;
        expect(body.kind).toBe('option');
        if (body.kind === 'option') {
            expect(body.inner).toMatchObject({
                kind: 'nominal',
                identity: declarationIdentity('/app/Doc.lm', ['Doc']),
                name: 'Doc',
                expected: 'Doc',
                validation: { op: 'ref', identity: declarationIdentity('/app/Doc.lm', ['Doc']) },
            });
        }
        const kids = field(doc.root, 'kids').shape;
        if (kids.kind === 'list') {
            expect(kids.item.kind).toBe('nominal');
            expect(kids.item.expected).toBe('Doc');
        } else throw Error('kids should be a list');
    });

    it('plans mutually recursive nominal types as one labelled closure', () => {
        const plan = planOf('mutualRecursion');
        expect(plan.recursive).toBe(true);
        const a = declarationIdentity('/app/A.lm', ['A']);
        const b = declarationIdentity('/app/A.lm', ['B']);
        expect(plan.root.rec).toEqual([a]);
        expect(plan.nominals.map((one) => one.name)).toEqual(['A', 'B']);
        expect(plan.root.kind).toBe('union');
        if (plan.root.kind !== 'union') return;
        const more = plan.root.cases.find((one) => one.name === 'AMore')!;
        expect(more.payload[0]).toMatchObject({
            kind: 'record',
            expected: 'B',
            nominal: { identity: b, name: 'B' },
        });
        const recordPayload = more.payload[0];
        if (recordPayload.kind !== 'record') throw Error('expected record payload');
        const items = recordPayload.fields.find((one) => one.key === 'items')!.shape;
        if (items.kind !== 'list') throw Error('expected list');
        expect(items.item).toMatchObject({
            kind: 'nominal',
            identity: a,
            name: 'A',
        });
    });

    it('resolves cross-module nominals and alias names into the closure', () => {
        const plan = planOf('crossModuleNominal');
        expect(plan.name).toBe('Settings');
        expect(plan.recursive).toBe(false);
        expect(plan.nominals.map((one) => one.name)).toEqual(['Settings', 'Inner', 'Local']);
        const inner = field(plan.root, 'inner');
        expect(inner.shape).toMatchObject({
            kind: 'record',
            expected: 'Inner',
            kindExpected: 'record',
            nominal: {
                identity: declarationIdentity('/app/Inner.lm', ['Inner']),
                name: 'Inner',
            },
        });
        expect(field(inner.shape, 'n').shape).toMatchObject({
            kind: 'scalar',
            name: 'U8',
            validation: { bounds: { min: '0', max: '255' } },
        });
        const alias = field(plan.root, 'alias');
        expect(alias.shape.nominal).toEqual({
            identity: declarationIdentity('/app/Inner.lm', ['Inner']),
            name: 'Alias',
        });
        expect(alias.shape.expected).toBe('Alias');
        expect(field(alias.shape, 'n').shape).toMatchObject({ kind: 'scalar', name: 'U8' });
        const local = field(plan.root, 'local');
        expect(local.shape).toMatchObject({
            kind: 'record',
            expected: 'Local',
            nominal: {
                identity: declarationIdentity('/app/Settings.lm', ['Local']),
                name: 'Local',
            },
        });
        expect(field(local.shape, 'inner').shape.expected).toBe('Inner');
    });

    it('keeps an unresolved nominal as an external reference when requested', () => {
        const fixture = fixtureNamed('crossModuleNominal');
        const shapes = new Map(shapesOf(fixture));
        const innerId = declarationIdentity('/app/Inner.lm', ['Inner']);
        shapes.delete(innerId);
        const plan = planSchema(identityOf(fixture), shapes, { unresolved: 'reference' });
        expect(plan.recursive).toBe(false);
        expect(field(plan.root, 'inner').shape).toMatchObject({
            kind: 'nominal',
            identity: innerId,
            expected: 'Inner',
            external: true,
            validation: { op: 'ref', identity: innerId },
            encoding: { op: 'ref', identity: innerId },
        });
        expect(field(plan.root, 'alias').shape).toMatchObject({
            kind: 'nominal',
            identity: innerId,
            expected: 'Alias',
            external: true,
        });
        const local = field(plan.root, 'local').shape;
        expect(field(local, 'inner').shape).toMatchObject({
            kind: 'nominal',
            identity: innerId,
            expected: 'Inner',
            external: true,
        });
        expect(() => planSchema(identityOf(fixture), shapes)).toThrow();
    });

    it('plans a wire-conversion owner as the expanded public wire shape', () => {
        const fixture = fixtureNamed('wireConversion');
        const shapes = shapesOf(fixture);
        const tokenId = declarationIdentity('/app/Token.lm', ['Token']);
        const wireId = declarationIdentity('/app/PublicWire.lm', ['PublicWire']);
        const token = planSchema(tokenId, shapes);
        expect(token.name).toBe('Token');
        expect(token.recursive).toBe(false);
        expect(token.nominals.map((one) => [one.identity, one.name])).toEqual([
            [tokenId, 'Token'],
            [wireId, 'PublicWire'],
        ]);
        expect(token.root).toMatchObject({
            kind: 'record',
            expected: 'PublicWire',
            kindExpected: 'record',
            nominal: { identity: wireId, name: 'PublicWire' },
            encoding: { inputTag: 'record', transportTag: 5 },
        });
        expect(field(token.root, 'n').shape).toMatchObject({
            kind: 'scalar',
            name: 'U8',
            validation: { bounds: { min: '0', max: '255' } },
        });
        const wire = planSchema(wireId, shapes);
        expect(wire.name).toBe('PublicWire');
        expect(wire.root).toMatchObject({ kind: 'record', expected: 'record' });
        expect(wire.root.nominal).toBeUndefined();
        expect(wire.nominals.map((one) => one.name)).toEqual(['PublicWire']);
    });

    it('produces plans with no emitter dependency and no code-generation strings', () => {
        const source = readFileSync(new URL('../src/schema/plan.ts', import.meta.url), 'utf8');
        const imports = [...source.matchAll(/from\s+'([^']+)'/gu)].map((match) => match[1]);
        expect(imports).toEqual(['./spec.ts']);
        expect(source).not.toContain('schema-js');
        expect(source).not.toContain('schema-derive');
        expect(source).not.toContain('schema-library');
        expect(source).not.toContain('Schema.descriptor');
        expect(source).not.toContain('Schema.error(');
        // Every plan is plain data that round-trips through JSON.
        for (const name of [
            'scalars',
            'recordDefaults',
            'unions',
            'recursiveTree',
            'crossModuleNominal',
            'wireConversion',
        ]) {
            const plan = planOf(name);
            expect(isPlainData(plan)).toBe(true);
            expect(JSON.parse(JSON.stringify(plan))).toEqual(plan);
        }
    });
});
