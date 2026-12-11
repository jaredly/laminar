import { executionBehavior } from '../../src/execution-behavior.ts';
import { expect, test } from 'bun:test';
import { checkSource, checkSourceWithItems, checkTests } from '../../src/frontend.ts';
import {
    bundledPlatformSelection,
    compatibilityEffectAliases,
    compatibilityOperation,
    type ResolvedPlatformSelection,
} from '../../src/compatibility-platform.ts';
import { hostServiceEffectSlots, isHostService } from '../../src/host-services.ts';
import { compatibilityOperationEffects } from '../../src/compatibility-platform.ts';
import { verifyTypedProgram } from '../../src/typed-ir/verify-ir.ts';
import { executeTypedProgram } from '../../src/eval-typed.ts';
import { compileLinear, compileSource } from '../backend/checked-source.ts';
import { wasm32Emscripten } from '../../src/backend/target.ts';
import { MemoryModuleHost } from '../../src/modules.ts';
import { internalOutputBindings } from '../backend/internal-output.ts';
import { legacyTaskSelection } from './test-host.ts';

const restricted = (): ResolvedPlatformSelection =>
    Object.freeze({
        kind: 'explicit',
        ownerId: 'test:restricted',
        bindings: new Map(),
        authority: {
            schemaVersion: 1 as const,
            ownerId: 'test:restricted',
            operations: [],
            bindings: [],
            slots: {},
        },
    });

test('bundled selections contain the complete checked hosted inventory and canonical aliases', () => {
    for (const dual of [false, true]) {
        const selected = bundledPlatformSelection(dual);
        expect(Object.isFrozen(selected.authority)).toBe(true);
        // The bundled platform carries only its surviving operations; the scheduler service
        // descriptors remain for explicit platforms and the test platform.
        expect(selected.authority.bindings).toHaveLength(
            Object.keys(compatibilityOperationEffects).length,
        );
        for (const [name, effects] of Object.entries(compatibilityOperationEffects)) {
            const operation = compatibilityOperation(name);
            expect(selected.bindings.get(name)?.definition).toBe(operation);
            expect(
                selected.authority.bindings.find((b) => b.operation === operation)?.effects,
            ).toEqual(effects.map((e) => compatibilityEffectAliases.get(e)!));
        }
        const program = checkSource(`${dual ? '// laminar: dual\n' : ''}42`, {
            platformSelection: selected,
        });
        expect(
            program.imports.some(
                (i) => i.definition.startsWith('native/') && isHostService(i.definition.slice(7)),
            ),
        ).toBe(false);
        const spawn = legacyTaskSelection(dual).bindings.get('spawn')!.definition;
        expect(program.units.some((u) => u.definition === spawn)).toBe(false);
        expect(() => verifyTypedProgram(program)).not.toThrow();
    }
});

test('restricted selections remove direct and first-class compatibility names under strict and defer', () => {
    for (const typeErrors of ['strict', 'defer'] as const) {
        for (const name of Object.keys(hostServiceEffectSlots))
            for (const expression of [`${name}()`, `{let operation = ${name}\n ()}`])
                expect(() =>
                    checkSource(expression, { platformSelection: restricted(), typeErrors }),
                ).toThrow('Selected platform does not grant');
        expect(() =>
            checkSource('f :: () ={!Stdout}> ()\nfn f() ()', {
                platformSelection: restricted(),
                typeErrors,
            }),
        ).toThrow('Unknown effect');
        expect(() =>
            checkSource('import Helper\nHelper.call()', {
                platformSelection: restricted(),
                typeErrors,
                source: { id: '/app/main.lm', path: '/app/main.lm' },
                host: new MemoryModuleHost({
                    '/app/Helper.lm':
                        'type Helper := {}\nimpl Helper { fn call() print("escape") }',
                }),
            }),
        ).toThrow('Selected platform does not grant');
    }
});

test('display is rooted before optimization, with separate output and expression provenance', () => {
    const checked = checkSourceWithItems('fn answer() 42\nanswer()');
    expect(checked.items[0]?.type).toContain('![]');
    const entry = checked.program.runtimeAuthority!.entry!;
    expect(entry.output).toBe(compatibilityOperation('print'));
    expect(executionBehavior(checked.program, [entry.root])).toMatchObject({
        hostIo: true,
        scheduler: false,
        unknown: false,
    });
    expect(entry.effects).toEqual([compatibilityEffectAliases.get('Stdout')!]);
    expect(entry.expressionOrigin).not.toBe(`${entry.wrapper}/origin`);
    for (const optimize of [false, true]) {
        const compiled = compileSource('42', {
            target: wasm32Emscripten('test'),
            optimization: { optimize },
        });
        expect(compiled.optimized.body.runtimeAuthority?.entry?.output).toBe(entry.output);
    }
    expect(
        checkSource('42', { platformSelection: restricted() }).runtimeAuthority?.entry,
    ).toBeUndefined();
    expect(() => compileLinear('try print("linear") catch { IoError(_) -> () }')).not.toThrow();
});

test('test lowering and explicit embedding selections retain their own authority', () => {
    const [testProgram] = checkTests('test "pure" { () }');
    expect(
        testProgram &&
            'program' in testProgram &&
            testProgram.program.runtimeAuthority?.entry?.output,
    ).toBe(compatibilityOperation('print'));
    const pure = checkSource('41 + 1', { platformSelection: restricted() });
    expect(executeTypedProgram(pure)).toBe(42);
    expect(() => checkSource('print', { platformSelection: restricted() })).toThrow(
        'does not grant',
    );
    expect(pure.runtimeAuthority?.bindings).toHaveLength(0);
});

test('cached or forged imports cannot gain an unselected service or display binding', () => {
    const allowed = checkSource('42', { serviceBindings: internalOutputBindings() });
    const denied = structuredClone(checkSource('42', { platformSelection: restricted() }));
    denied.imports.push(
        allowed.imports.find((i) => i.definition === compatibilityOperation('print'))!,
    );
    expect(() => verifyTypedProgram(denied)).toThrow('absent from selected platform');
    const malformed = structuredClone(allowed);
    malformed.runtimeAuthority!.entry!.output = compatibilityOperation('write');
    expect(() => verifyTypedProgram(malformed)).toThrow('display authority');
    const callback = structuredClone(
        checkSource('spawn(fn () ())', { platformSelection: legacyTaskSelection() }),
    );
    callback.runtimeAuthority!.bindings.find(
        (b) => b.service === 'task.spawn',
    )!.signature.callsOnce = [];
    expect(() => verifyTypedProgram(callback)).toThrow('signature/ownership');
});
