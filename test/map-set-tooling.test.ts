import { expect, test } from 'bun:test';
import { checkSignature } from '../src/boundary/transfer.ts';
import type { SemanticType } from '../src/core/semantic.ts';
import { builtinInfoByName } from '../src/frontend/builtin-docs.ts';
import { checkSource, CompileError, compileLinear, firstCode } from './backend/checked-source.ts';

test('reserves collection type names and describes their builtin members', () => {
    expect(firstCode('type Map = Int\n()')).not.toBe('accepted');
    expect(firstCode('impl Set { fn extra() { () } }\n()')).not.toBe('accepted');
    expect(builtinInfoByName('Map')?.signature).toBe('type Map(k, v)');
    expect(builtinInfoByName('Set')?.signature).toBe('type Set(k)');
    expect(builtinInfoByName('Map.get')?.signature).toContain('Copyable');
    expect(builtinInfoByName('Set.insert')?.signature).toContain('Hashable');
});

test('rejects collection fields in schema derivation', () => {
    for (const collection of ['Map(String, Int)', 'Set(String)']) {
        try {
            checkSource(`type Store = {items: ${collection}}\nimpl Store { derive schema }\n()`);
            throw Error('Expected a schema diagnostic');
        } catch (error) {
            if (!(error instanceof CompileError)) throw error;
            expect(error.diagnostics).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        code: 'schema-unsupported',
                        message: expect.stringContaining(collection.split('(')[0]!),
                    }),
                ]),
            );
        }
    }
}, 30000);

test('rejects Map and Set transfer in each ABI', () => {
    const program = { ...checkSource('()'), hostedDeclarations: [] };
    const string: SemanticType = { tag: 'con', name: 'String', args: [] };
    const int: SemanticType = { tag: 'con', name: 'Int', args: [] };
    const collections = [
        { tag: 'con', name: 'Map', args: [string, int] },
        { tag: 'con', name: 'Set', args: [string] },
    ] satisfies SemanticType[];
    for (const abiVersion of [1, 2, 3]) {
        for (const collection of collections) {
            const wrapper: SemanticType = {
                tag: 'fn',
                args: [],
                result: {
                    tag: 'plain',
                    value: { tag: 'record', fields: [{ name: 'items', type: collection }] },
                },
            };
            const { diagnostics } = checkSignature(
                program,
                wrapper,
                { id: 'read', role: 'wrapper' },
                {
                    abiVersion,
                    reference: abiVersion === 3,
                    authorizedOpaqueTypes: new Set(),
                    authorizedResources: new Set(),
                    allowNominalSums: true,
                },
            );
            expect(diagnostics).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        code: 'boundary/unsupported-type',
                        message: expect.stringContaining(
                            `${collection.name} cannot cross the foreign boundary`,
                        ),
                    }),
                ]),
            );
        }
    }
});

test('the linear backend rejects collections as unsupported imports', () => {
    expect(() =>
        compileLinear('{ let mut s = Set.empty()\n let _ = Set.insert(~s, 1)\n Set.size(~s) }'),
    ).toThrow(expect.objectContaining({ code: 'unsupported-import' }));
});
