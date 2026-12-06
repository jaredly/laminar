import { describe, expect, it } from 'bun:test';
import {
    backendForProfile,
    parseBindingFile,
    resolveBindings,
    symbolProblem,
    validateBindingFile,
    type BindingFileV1,
} from '../../src/boundary/index.ts';
import { buildFixture } from './helpers.ts';

const fixture = buildFixture({
    operations: [{ module: '/app/Console.lm', name: 'Console.line', ownerId: 'cli' }],
});
const operationId = fixture.operations[0]!.id;
const exportId = fixture.exports[0]!.definition;

const expected = (backend: 'c' | 'go' = 'c') => ({
    operations: [operationId],
    exports: [exportId],
    abiVersion: 1,
    backend,
});

const cFile = (symbols: { hosted: string; exported: string }): BindingFileV1 => ({
    schemaVersion: 1,
    abiVersion: 1,
    hosted: [{ operation: operationId, symbol: symbols.hosted }],
    exports: [{ definition: exportId, symbol: symbols.exported }],
});

describe('binding file parsing', () => {
    it('parses the exact version-1 shape, including empty arrays', () => {
        const parsed = parseBindingFile(
            JSON.stringify({
                schemaVersion: 1,
                abiVersion: 1,
                hosted: [],
                exports: [],
            }),
            { id: '/app/bindings.json' },
        );
        expect(parsed.ok).toBe(true);
        if (parsed.ok) expect(parsed.value.hosted).toEqual([]);
    });

    it('rejects unknown fields, including attempted signatures', () => {
        const parsed = parseBindingFile(
            `{
                "schemaVersion": 1,
                "abiVersion": 1,
                "hosted": [{"operation": "x", "symbol": "host_x", "signature": "(Int) => Int"}],
                "exports": []
            }`,
            { id: '/app/bindings.json' },
        );
        expect(parsed.ok).toBe(false);
        if (!parsed.ok) {
            const unknown = parsed.diagnostics.find(
                (entry) => entry.code === 'binding/unknown-field',
            );
            expect(unknown?.message).toContain('signature');
            expect(unknown?.primary?.sourceId).toBe('/app/bindings.json');
        }
    });

    it('requires the arrays and a supported schema version', () => {
        const missing = parseBindingFile(`{"schemaVersion": 1, "abiVersion": 1}`);
        expect(missing.ok).toBe(false);
        if (!missing.ok)
            expect(
                missing.diagnostics.filter((entry) => entry.code === 'binding/missing-field')
                    .length,
            ).toBe(2);

        const version = parseBindingFile(
            `{"schemaVersion": 2, "abiVersion": 1, "hosted": [], "exports": []}`,
        );
        expect(version.ok).toBe(false);
        if (!version.ok)
            expect(
                version.diagnostics.some((entry) => entry.code === 'binding/unsupported-schema'),
            ).toBe(true);
    });

    it('rejects duplicate identities and duplicate foreign symbols', () => {
        const duplicateIdentity = parseBindingFile(
            JSON.stringify({
                schemaVersion: 1,
                abiVersion: 1,
                hosted: [
                    { operation: 'a', symbol: 'one' },
                    { operation: 'a', symbol: 'two' },
                ],
                exports: [],
            }),
        );
        expect(duplicateIdentity.ok).toBe(false);
        if (!duplicateIdentity.ok)
            expect(
                duplicateIdentity.diagnostics.some(
                    (entry) => entry.code === 'binding/duplicate-identity',
                ),
            ).toBe(true);

        const duplicateSymbol = parseBindingFile(
            JSON.stringify({
                schemaVersion: 1,
                abiVersion: 1,
                hosted: [{ operation: 'a', symbol: 'same' }],
                exports: [{ definition: 'b', symbol: 'same' }],
            }),
        );
        expect(duplicateSymbol.ok).toBe(false);
        if (!duplicateSymbol.ok)
            expect(
                duplicateSymbol.diagnostics.some(
                    (entry) => entry.code === 'binding/duplicate-symbol',
                ),
            ).toBe(true);
    });

    it('reports JSON syntax errors with a location', () => {
        const parsed = parseBindingFile('{"schemaVersion": 1,');
        expect(parsed.ok).toBe(false);
        if (!parsed.ok) {
            expect(parsed.diagnostics[0]!.code).toBe('binding/invalid-json');
            expect(parsed.diagnostics[0]!.primary?.span.start).toBeGreaterThan(0);
        }
    });
});

describe('binding validation per backend', () => {
    it('accepts readable C and Go symbols', () => {
        expect(
            validateBindingFile(cFile({ hosted: 'host_line', exported: 'app_run' }), expected('c'))
                .ok,
        ).toBe(true);
        const go = validateBindingFile(
            {
                schemaVersion: 1,
                abiVersion: 1,
                hosted: [{ operation: operationId, symbol: 'HostLine' }],
                exports: [{ definition: exportId, symbol: 'AppRun' }],
            },
            expected('go'),
        );
        expect(go.ok).toBe(true);
    });

    it('rejects C keywords, the lm_ prefix and invalid syntax', () => {
        for (const symbol of ['int', 'lm_create', '1host', 'host-line', '']) {
            expect(symbolProblem(symbol, 'c')).toBeDefined();
        }
        for (const symbol of ['host_line', 'HostLine', 'a1', 'A_1']) {
            expect(symbolProblem(symbol, 'c')).toBeUndefined();
        }
        const result = validateBindingFile(
            cFile({ hosted: 'lm_create', exported: 'app_run' }),
            expected('c'),
        );
        expect(result.ok).toBe(false);
        if (!result.ok)
            expect(
                result.diagnostics.some((entry) => entry.code === 'binding/reserved-symbol'),
            ).toBe(true);
    });

    it('rejects Go lowercase, reserved generated names and the Lm prefix', () => {
        for (const symbol of [
            'line',
            'New',
            'Host',
            'Instance',
            'Destroy',
            'Outcome',
            'Status',
            'Fatal',
            'EntryArgs',
            'LmLineOutcome',
            '',
        ]) {
            expect(symbolProblem(symbol, 'go')).toBeDefined();
        }
        for (const symbol of ['Line', 'Run', 'HostLine', 'Lm2']) {
            // `Lm2` is still a generated-prefix name.
            if (symbol === 'Lm2') expect(symbolProblem(symbol, 'go')).toBe('reserved');
            else expect(symbolProblem(symbol, 'go')).toBeUndefined();
        }
    });

    it('rejects unknown identities and missing entries', () => {
        const unknown = validateBindingFile(
            {
                schemaVersion: 1,
                abiVersion: 1,
                hosted: [{ operation: 'not-an-operation', symbol: 'host_x' }],
                exports: [{ definition: exportId, symbol: 'app_run' }],
            },
            expected('c'),
        );
        expect(unknown.ok).toBe(false);
        if (!unknown.ok) {
            expect(
                unknown.diagnostics.some((entry) => entry.code === 'binding/unknown-identity'),
            ).toBe(true);
            expect(
                unknown.diagnostics.some((entry) => entry.code === 'binding/missing-binding'),
            ).toBe(true);
        }

        const missing = validateBindingFile(
            {
                schemaVersion: 1,
                abiVersion: 1,
                hosted: [],
                exports: [{ definition: exportId, symbol: 'app_run' }],
            },
            expected('c'),
        );
        expect(missing.ok).toBe(false);
        if (!missing.ok)
            expect(
                missing.diagnostics.some((entry) => entry.code === 'binding/missing-binding'),
            ).toBe(true);
    });

    it('refuses an ABI version that differs from the selected ABI', () => {
        const result = validateBindingFile(
            { ...cFile({ hosted: 'host_line', exported: 'app_run' }), abiVersion: 2 },
            expected('c'),
        );
        expect(result.ok).toBe(false);
        if (!result.ok)
            expect(
                result.diagnostics.some((entry) => entry.code === 'binding/unsupported-abi'),
            ).toBe(true);
    });

    it('maps profiles to their binding backend', () => {
        expect(backendForProfile('c-native')).toBe('c');
        expect(backendForProfile('go-native')).toBe('go');
    });
});

describe('binding input resolution', () => {
    it('is independent of JSON whitespace and entry order', () => {
        const forward = resolveBindings(
            {
                kind: 'text',
                source: { id: '/app/b.json', path: '/app/b.json', text: '' },
                text: `{"schemaVersion":1,"abiVersion":1,"hosted":[{"operation":${JSON.stringify(operationId)},"symbol":"host_line"}],"exports":[{"definition":${JSON.stringify(exportId)},"symbol":"app_run"}]}`,
            },
            expected('c'),
        );
        const reversed = resolveBindings(
            {
                kind: 'text',
                source: { id: '/app/b.json', path: '/app/b.json', text: '' },
                text: `{
                    "exports": [{"symbol": "app_run", "definition": ${JSON.stringify(exportId)}}],
                    "hosted": [{"symbol": "host_line", "operation": ${JSON.stringify(operationId)}}],
                    "abiVersion": 1,
                    "schemaVersion": 1
                }`,
            },
            expected('c'),
        );
        expect(forward.ok).toBe(true);
        expect(reversed.ok).toBe(true);
        const semantic = (value: {
            hosted: readonly { identity: string; symbol: string }[];
            exports: readonly { identity: string; symbol: string }[];
        }) => ({
            hosted: value.hosted.map(({ identity, symbol }) => ({ identity, symbol })),
            exports: value.exports.map(({ identity, symbol }) => ({ identity, symbol })),
        });
        if (forward.ok && reversed.ok)
            expect(semantic(forward.value)).toEqual(semantic(reversed.value));
    });
});
