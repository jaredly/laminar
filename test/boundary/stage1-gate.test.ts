import { ASYNC } from '@/src/core/semantic.ts';
import { describe, expect, it } from 'bun:test';
import { analyzeProgram, MemoryModuleHost } from '@/test/module-check.ts';
import { validateBoundary, type HostedOperationInput } from '@/src/boundary/index.ts';
import type { SemanticType } from '@/src/frontend/elaborated.ts';
import { bindingFile, boundaryEffectAliases, buildFixture } from './helpers.ts';

const fixture = () =>
    buildFixture({
        modules: {
            '/app/Console.lm': `type Console = {}
impl Console {
    line :: (mut String) ={!Stdout}> mut ()
    fn line(mut text) { () }
    unused :: () => mut ()
    fn unused() { () }
}`,
            '/app/main.lm': `import Console
fn main() { Console.line("hi") }
()`,
        },
        operations: [
            { module: '/app/Console.lm', name: 'Console.line', ownerId: 'cli' },
            { module: '/app/Console.lm', name: 'Console.unused', ownerId: 'cli' },
        ],
    });

describe('stage 1 portable boundary gate', () => {
    it('checks callers against synthetic interfaces without checking or publishing host bodies', () => {
        const modules = {
            '/app/main.lm': 'import Console\nfn main() { Console.line("hi") }\n()',
            '/app/Console.lm':
                'type Console = {}\nimpl Console {\nline :: (mut String) ={!Stdout}> mut ()\nfn line(mut text) { () }\n}',
        };
        const root = { id: '/app/main.lm', path: '/app/main.lm', text: modules['/app/main.lm'] };
        const checked = analyzeProgram(root, {
            host: new MemoryModuleHost(modules),
            effectAliases: boundaryEffectAliases,
        });
        const iface = [...checked.interfaces.values()].find(
            (entry) => entry.source.id === '/app/Console.lm',
        )!;
        // The compiler-owned checked interface is the authority for the second pass. No
        // unchecked host implementation, even one with an unknown call, enters its checker.
        const callers = analyzeProgram(root, {
            host: new MemoryModuleHost({
                ...modules,
                '/app/Console.lm': modules['/app/Console.lm'].replace(
                    'fn line(mut text) { () }',
                    'fn line(mut text) { unknown() }',
                ),
            }),
            moduleInterfaces: new Map([['/app/Console.lm', iface]]),
            effectAliases: boundaryEffectAliases,
        });
        expect(callers.diagnostics).toEqual([]);
        expect(callers.elaborations.some((entry) => entry.sourceId === '/app/Console.lm')).toBe(
            false,
        );
        expect([...callers.interfaces.values()]).toContain(iface);
    });
    it('rejects an unused checked operation omitted from both the table and bindings', () => {
        const input = fixture();
        input.spec.operations = input.spec.operations.slice(0, 1);
        const bindings = bindingFile(input);
        if (bindings.kind === 'parsed') bindings.file.hosted = bindings.file.hosted.slice(0, 1);
        const result = validateBoundary(input.program, { ...input.spec, bindings });
        expect(result.ok).toBe(false);
        if (!result.ok)
            expect(result.diagnostics.some((d) => d.code === 'boundary/missing-operation')).toBe(
                true,
            );
    });

    it('rejects rewritten types, effects, ownership and error metadata at the public validator', () => {
        const input = fixture();
        const original = input.operations[0]!;
        if (original.signature.tag !== 'fn') throw Error('function expected');
        const changes: SemanticType[] = [
            {
                ...original.signature,
                result: { tag: 'plain', value: { tag: 'con', name: 'Int', args: [] } },
            },
            { ...original.signature, effects: undefined },
            {
                ...original.signature,
                args: [
                    {
                        tag: 'plain',
                        value: { tag: 'con', name: 'String', args: [] },
                        mode: 'shared',
                    },
                ],
            },
            {
                ...original.signature,
                throws: {
                    tag: 'record',
                    fields: [{ name: 'Bad', type: { tag: 'tuple', items: [] } }],
                },
            },
        ];
        for (const signature of changes) {
            const result = validateBoundary(input.program, {
                ...input.spec,
                operations: [{ ...original, signature }, input.operations[1]!],
                bindings: bindingFile(input),
            });
            expect(result.ok).toBe(false);
            if (!result.ok)
                expect(
                    result.diagnostics.some((d) => d.code === 'boundary/operation-signature'),
                ).toBe(true);
        }
    });

    it('rejects executable hosted bodies and effect-erased programs', () => {
        const input = fixture();
        const wrapper = input.program.units.find(
            (unit) => unit.definition === input.exports[0]!.definition,
        )!;
        const result = validateBoundary(
            {
                ...input.program,
                effectsErased: true,
                units: [
                    ...input.program.units,
                    { ...wrapper, definition: input.operations[0]!.id },
                ],
            },
            { ...input.spec, bindings: bindingFile(input) },
        );
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.diagnostics.some((d) => d.code === 'boundary/host-operation-body')).toBe(
                true,
            );
            expect(result.diagnostics.some((d) => d.code === 'boundary/erased-effects')).toBe(true);
        }
    });

    it('preserves checked record sequence in the wire graph and fingerprint', () => {
        const input = buildFixture({ operations: [] });
        const check = (names: string[]) => {
            const operation: HostedOperationInput = {
                id: 'fixture:ordered',
                ownerId: 'owner',
                signature: {
                    tag: 'fn',
                    args: [],
                    result: {
                        tag: 'plain',
                        value: {
                            tag: 'record',
                            fields: names.map((name) => ({
                                name,
                                type: { tag: 'con', name: 'Int', args: [] },
                            })),
                        },
                    },
                },
            };
            return validateBoundary(
                {
                    ...input.program,
                    hostedDeclarations: [
                        { definition: operation.id, quantified: [], type: operation.signature },
                    ],
                },
                {
                    ...input.spec,
                    operations: [operation],
                    exports: [],
                    bindings: {
                        kind: 'parsed',
                        file: {
                            schemaVersion: 1,
                            abiVersion: 1,
                            hosted: [{ operation: operation.id, symbol: 'host_ordered' }],
                            exports: [],
                        },
                    },
                },
            );
        };
        const a = check(['z', 'a']);
        const b = check(['a', 'z']);
        expect(a.ok).toBe(true);
        expect(b.ok).toBe(true);
        if (a.ok && b.ok) {
            const record = a.value.wireTypes.nodes.get(a.value.operations[0]!.wire.result)!.shape;
            expect(record.tag === 'record' && record.fields.map((field) => field.name)).toEqual([
                'z',
                'a',
            ]);
            expect(a.value.abiFingerprint).not.toBe(b.value.abiFingerprint);
        }
    });

    it('knows an operation that waits by its effect', () => {
        const input = fixture();
        const original = input.operations[0]!;
        if (original.signature.tag !== 'fn') throw Error('function expected');
        const signature = {
            ...original.signature,
            effects: { id: 'e', names: [ASYNC], includes: [] },
        };
        const operations = [{ ...original, signature }, input.operations[1]!];
        const result = validateBoundary(
            {
                ...input.program,
                hostedDeclarations: operations.map((op) => ({
                    definition: op.id,
                    quantified: [],
                    type: op.signature,
                })),
            },
            {
                ...input.spec,
                operations,
                bindings: bindingFile(input),
            },
        );
        // Its profile has no scheduler, but the program does not perform it.
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
        expect(result.value.operations.map((o) => o.waits)).toEqual(['interruptible', undefined]);
    });
});
