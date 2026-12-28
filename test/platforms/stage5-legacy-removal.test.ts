/**
 * Stage 5 invariants: the compatibility platform and every ambient effectful source name are
 * gone. A platformless program resolves none of them, and no compatibility package identity
 * survives anywhere in the compiler sources.
 */
import { expect, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as effects from '@/src/effects.ts';
import * as runtimeImportsModule from '@/src/runtime-imports.ts';
import * as boundaryTypes from '@/src/boundary/types.ts';
import { builtinTypes } from '@/src/frontend/builtins.ts';
import { runtimeImports } from '@/src/runtime-imports.ts';
import { hostServiceEffectSlots, isHostService } from '@/src/host-services.ts';
import {
    serviceScheme,
    serviceForSlot,
    taskServiceSlots,
    type TaskServiceSlot,
} from '@/src/runtime-services.ts';
import { builtinSourceInventory, builtinSourceBindings } from '@/src/frontend/builtin-modules.ts';
import { checkSource, CompileError } from '@/src/frontend.ts';
import { importScheme } from '@/src/typed-ir/lower-typed.ts';
import { verifyTypedProgram } from '@/src/typed-ir/verify-ir.ts';
import { legacySelection } from './legacy-host.ts';
import { testPlatformSelection } from './test-platform.ts';

const srcRoot = new URL('../../src/', import.meta.url).pathname;

function sourceFiles(directory: string): string[] {
    return readdirSync(directory).flatMap((name) => {
        const path = join(directory, name);
        return statSync(path).isDirectory() ? sourceFiles(path) : [path];
    });
}

test('no compatibility platform identity or module survives in src', () => {
    const files = sourceFiles(srcRoot);
    expect(files.some((file) => /compatibility-(platform|sources|entry)\.ts$/.test(file))).toBe(
        false,
    );
    for (const file of files) {
        const text = readFileSync(file, 'utf8');
        expect([file, /laminar:compatibility:v1/.test(text)]).toEqual([file, false]);
    }
});

test('no fixed global effect-name authority or builtin effect table remains', () => {
    expect('effectNames' in effects).toBe(false);
    expect('isEffectName' in effects).toBe(false);
    expect('builtinEffects' in runtimeImportsModule).toBe(false);
    expect('DEFAULT_SUSPENDING_EFFECTS' in boundaryTypes).toBe(false);
});

/** `Async` is the one builtin effect: it says how a call behaves, not what the host allows. */
const builtinEffects = (name: string) =>
    runtimeImports.find((entry) => entry.name === name)!.waits ? ['Async'] : [];

test('every retained and ambient native signature introduces no effect but `Async`', () => {
    for (const [name, scheme] of builtinTypes()) {
        const own = (scheme.effects ?? []).flatMap((entry) => entry.names);
        expect([name, own]).toEqual([name, builtinEffects(name)]);
    }
    expect(runtimeImports.filter((entry) => entry.waits).map((entry) => entry.name)).toEqual([
        'sleep',
        'chanSend',
        'chanSendLinear',
        'chanRecv',
        'taskWait',
        'taskWaitAll',
        'taskEnd',
    ]);
});

test('no effectful host service is an ambient source binding', () => {
    for (const entry of builtinSourceInventory)
        if (isHostService(entry.native)) expect(entry.visibility).toBe('service');
    const bindings = builtinSourceBindings();
    for (const name of Object.keys(hostServiceEffectSlots))
        expect([name, bindings.has(name)]).toEqual([name, false]);
});

test('service descriptors and runtime imports agree exactly', () => {
    const names = new Set(runtimeImports.map((entry) => entry.name));
    for (const name of Object.keys(hostServiceEffectSlots)) expect(names.has(name)).toBe(true);
});

test('service templates take their other effects only from the declared slots', () => {
    for (const [name, slots] of Object.entries(hostServiceEffectSlots)) {
        const ids = Array.from({ length: slots }, (_, i) => `declared-${name}-${i}`);
        const service = taskServiceSlots.includes(name as TaskServiceSlot)
            ? serviceForSlot(name as TaskServiceSlot)
            : `runtime.${name}`;
        const scheme = serviceScheme(service, ids);
        expect((scheme.effects ?? []).flatMap((entry) => entry.names)).toEqual([
            ...builtinEffects(name),
            ...ids,
        ]);
        expect(() => serviceScheme(service, [])).toThrow('declared effect slots');
        expect(() => serviceScheme(service, [ids[0]!, ids[0]!])).toThrow('declared effect slots');
    }
});

test('IR verification rejects forged native imports of every effectful service', () => {
    const program = checkSource('42', { platformSelection: legacySelection() });
    expect(() => verifyTypedProgram(program)).not.toThrow();
    for (const name of Object.keys(hostServiceEffectSlots)) {
        const forged = structuredClone(program);
        forged.imports.push(importScheme(`native/${name}`, builtinTypes().get(name)!));
        expect(() => verifyTypedProgram(forged)).toThrow();
    }
});

const removedNames = [
    'getInput',
    'waitKey',
    'readBytes',
    'writeFile',
    'writeBytes',
    'random',
    'print',
    'write',
    'heapsize',
    'spawn',
    'sleep',
    'chanNew',
    'chanSend',
    'chanRecv',
    'listen',
    'accept',
    'recv',
    'send',
    'closeHandle',
] as const;

test('production source cannot resolve any removed ambient name', () => {
    for (const name of removedNames) {
        try {
            checkSource(name, { platform: testPlatformSelection() });
            throw Error(`${name} was accepted`);
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            const task = ['chanNew', 'chanSend', 'chanRecv', 'sleep'].includes(name);
            const expected = Object.hasOwn(hostServiceEffectSlots, name)
                ? task
                    ? 'platform/unauthorized-task'
                    : 'platform/unauthorized-operation'
                : 'unbound-name';
            expect([name, (error as CompileError).code]).toEqual([name, expected]);
        }
    }
});

test('production source cannot name any legacy effect spelling', () => {
    for (const name of ['Stdout', 'Stdin', 'Heap', 'Spawn', 'Sleep', 'Channel', 'Network']) {
        try {
            checkSource(`f :: () ={!${name}}> ()\nfn f() ()`, {
                platform: testPlatformSelection(),
            });
            throw Error(`${name} was accepted`);
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            expect([name, (error as CompileError).code]).toEqual([name, 'unknown-effect']);
        }
    }
});
