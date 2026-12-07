import { expect, test } from 'bun:test';
import { builtinTypes } from '../../src/frontend/builtins.ts';
import { importScheme } from '../../src/typed-ir/lower-typed.ts';
import { validateBoundary } from '../../src/boundary/validate.ts';
import { MemoryModuleHost } from '../../src/modules.ts';
import { preparePlatformProject } from '../../src/platform.ts';
import { cNativeTarget, goNativeTarget } from '../boundary/helpers.ts';
import { executeTypedProgram } from '../../src/eval-typed.ts';
import { verifyTypedProgram } from '../../src/typed-ir/verify-ir.ts';
import { executionBehavior } from '../../src/execution-behavior.ts';
const source = (path: string, text: string) => ({ id: path, path, text });
const task = `type Task := {}
impl Task {
 effect Fork
 hosted launch :: (mut () ={!e}> mut ()) ={![Fork,e]}> mut ()
}`;
const channel = `type Channel := {}
impl Channel {
 effect Transfer
 hosted make :: () ={!Transfer}> mut Chan(a)
 hosted put :: (Chan(a), mut a) ={!Transfer}> mut ()
 hosted take :: (Chan(a)) ={!Transfer}> mut a
}`;
const clock = `type Clock := {}
impl Clock {
 effect Pause
 hosted pause :: (Int) ={!Pause}> mut ()
}`;
const services = {
    'Task.launch': { service: 'task.spawn', version: 1, effects: ['Task.Fork'] },
    'Channel.make': { service: 'channel.new', version: 1, effects: ['Channel.Transfer'] },
    'Channel.put': { service: 'channel.send', version: 1, effects: ['Channel.Transfer'] },
    'Channel.take': { service: 'channel.receive', version: 1, effects: ['Channel.Transfer'] },
    'Clock.pause': { service: 'clock.sleep', version: 1, effects: ['Clock.Pause'] },
};
function project(
    body = '()',
    changes: {
        services?: any;
        slots?: any;
        files?: Record<string, string>;
        mode?: 'pure' | 'dual';
        typeErrors?: 'strict' | 'defer';
        imports?: string;
        profile?: 'c-native' | 'go-native';
    } = {},
) {
    return preparePlatformProject({
        root: source(
            '/app/main.lm',
            `app { pf: platform "../pf" }\nimport pf.Task\nimport pf.Channel\nimport pf.Clock\n${changes.imports ?? ''}\nfn main() { ${body} }\nmain()`,
        ),
        contract: source(
            '/pf/platform.lm',
            'platform "test:runtime"\nrequires {}\nexposes [Task,Channel,Clock]',
        ),
        config: source(
            '/pf/platform.json',
            JSON.stringify({
                schemaVersion: 1,
                id: 'test:runtime',
                root: '.',
                modules: ['Task', 'Channel', 'Clock'],
                entries: ['main'],
                adapters: [
                    {
                        id: 'go',
                        profile: changes.profile ?? 'go-native',
                        abiVersion: 1,
                        exports: { main: 'Main' },
                        runtimeServices: {
                            schemaVersion: 1,
                            operations: changes.services ?? services,
                            slots: changes.slots ?? {
                                spawn: 'Task.launch',
                                chanNew: 'Channel.make',
                                chanSend: 'Channel.put',
                                chanRecv: 'Channel.take',
                                sleep: 'Clock.pause',
                            },
                        },
                    },
                ],
            }),
        ),
        host: new MemoryModuleHost(
            Object.fromEntries(
                Object.entries({
                    '/pf/Task.lm': task,
                    '/pf/Channel.lm': channel,
                    '/pf/Clock.lm': clock,
                    ...changes.files,
                }).map(([path, text]) => [
                    path,
                    changes.mode === 'pure' ? text.replaceAll('mut ', '') : text,
                ]),
            ),
        ),
        target: changes.profile === 'c-native' ? cNativeTarget : goNativeTarget,
        mode: changes.mode ?? 'dual',
        typeErrors: changes.typeErrors ?? 'strict',
    });
}
test('runtime templates validate polymorphic language values independently of wire transfer', () => {
    const p = project();
    expect(p.runtimeAuthority.bindings).toHaveLength(5);
    expect(p.operations).toHaveLength(5);
    expect(p.spec.operations).toHaveLength(0);
    expect(p.validate().ok).toBe(true);
    expect(() => verifyTypedProgram(p.program)).not.toThrow();
});
test('authorized tasks propagate callback effects and transfer channel values through first class operations', () => {
    const p = project('let c = chanNew()\n spawn(fn () { chanSend(c, 42) })\n chanRecv(c)');
    expect(executeTypedProgram(p.program)).toBe(42);
    expect(p.validate().ok).toBe(false);
    expect(
        executionBehavior(
            p.program,
            p.exports.map((e) => e.definition),
        ).scheduler,
    ).toBe(true);
});
test('unsupported services and malformed signatures are structural under deferral too', () => {
    for (const typeErrors of ['strict', 'defer'] as const) {
        expect(() =>
            project('()', {
                typeErrors,
                services: {
                    ...services,
                    'Clock.pause': {
                        service: 'clock.unknown',
                        version: 1,
                        effects: ['Clock.Pause'],
                    },
                },
            }),
        ).toThrow('Unsupported runtime service');
        expect(() =>
            project('()', {
                typeErrors,
                files: { '/pf/Clock.lm': clock.replace('(Int)', '(String)') },
            }),
        ).toThrow('template');
    }
});

import { compileTs, compileProgram } from '../../src/compiler.ts';
import { buildTs } from '../../src/backends/ts/build.ts';
import { buildAndRunGo } from '../../src/backends/go/build.ts';
import { prepareProgram } from '../../src/optimized-ir/optimize.ts';
const transfer = 'let c = chanNew()\n spawn(fn () { chanSend(c, 42) })\n chanRecv(c)';
test('authorized task/channel operations survive ordinary and optimized execution on TS and Go', async () => {
    const p = project(transfer);
    for (const optimize of [false, true]) {
        const optimized = prepareProgram(p.program, { optimize });
        expect(executeTypedProgram(optimized.body)).toBe(42);
        const compiled = compileProgram(p.program, p.checked.graph.sources, {
            target: goNativeTarget,
            optimization: { optimize },
        });
        expect(await buildAndRunGo(compiled.code, { target: goNativeTarget })).toEqual([42]);
        const ts = compileTs(p.program, { optimization: { optimize } });
        const built = buildTs([{ name: 'runtime_services', source: ts.code }], ['bun', 'node']);
        try {
            expect(built.runs.map((r) => (r.result as { result: unknown }).result)).toEqual([
                42, 42,
            ]);
        } finally {
            built.cleanup();
        }
    }
}, 60_000);

test('spawn effect propagation and first class wrappers agree in pure and dual syntax modes', () => {
    for (const mode of ['pure', 'dual'] as const) {
        for (const body of [
            'spawn(fn () { sleep(1) })\n sleep(2)',
            'let start = Task.launch\n start(fn () { Clock.pause(1) })\n Clock.pause(2)',
            'let start = spawn\n start(fn () { sleep(1) })\n sleep(2)',
        ]) {
            const p = project(body, { mode });
            const main = p.program.units.find((u) => u.definition === p.exports[0]!.definition)!;
            expect(main.signature.type.tag).toBe('fn');
            if (main.signature.type.tag === 'fn') {
                expect(main.signature.type.effects?.names).toEqual(
                    expect.arrayContaining(
                        p.runtimeAuthority.bindings
                            .filter(
                                (b) => b.service === 'task.spawn' || b.service === 'clock.sleep',
                            )
                            .flatMap((b) => [...b.effects]),
                    ),
                );
            }
            expect(executeTypedProgram(p.program)).toBe(null);
            expect(p.validate().ok).toBe(false);
        }
    }
});
test('restricted selections reject direct, first class, detached and dependency escapes under strict and defer', () => {
    const noTasks = { ...services };
    delete (noTasks as any)['Task.launch'];
    const slots = {
        chanNew: 'Channel.make',
        chanSend: 'Channel.put',
        chanRecv: 'Channel.take',
        sleep: 'Clock.pause',
    };
    for (const mode of ['pure', 'dual'] as const)
        for (const typeErrors of ['strict', 'defer'] as const) {
            const restricted = {
                mode,
                typeErrors,
                services: noTasks,
                slots,
                files: { '/pf/Task.lm': 'type Task := {}' },
            };
            for (const body of ['spawn(fn () ())', 'let escaped = spawn\n escaped(fn () ())'])
                expect(() => project(body, restricted)).toThrow('does not grant spawn');
            expect(() =>
                project('Escape.launch(fn () ())', {
                    ...restricted,
                    imports: 'import ./Escape',
                    files: {
                        ...restricted.files,
                        '/app/Escape.lm':
                            'type Escape := {}\nimpl Escape { fn launch(f) { spawn(f) } }',
                    },
                }),
            ).toThrow('does not grant spawn');
        }
});
test('slots cannot substitute foreign symbols, other services or cross package operations', () => {
    for (const slots of [
        { spawn: 'Clock.pause' },
        { spawn: 'other.Task.launch' },
        { spawn: 'host_launch' },
    ])
        expect(() => project('()', { slots })).toThrow('Invalid runtime service slot');
    expect(() =>
        project('()', {
            services: { ...services, 'Clock.pause': { ...services['Clock.pause'], version: 99 } },
        }),
    ).toThrow('Unsupported runtime service');
    expect(() =>
        project('()', {
            services: {
                ...services,
                'Clock.pause': { ...services['Clock.pause'], effects: ['Other.Pause'] },
            },
        }),
    ).toThrow('Unknown platform runtime effect');
});
test('service signatures reject effect-free relabeling, extra effects and lost callback propagation', () => {
    for (const typeErrors of ['strict', 'defer'] as const) {
        expect(() =>
            project('()', {
                typeErrors,
                files: { '/pf/Clock.lm': clock.replace('!Pause', '![]') },
            }),
        ).toThrow('extra or missing');
        expect(() =>
            project('()', {
                typeErrors,
                files: { '/pf/Task.lm': task.replace('![Fork,e]', '!Fork') },
            }),
        ).toThrow('propagate');
        expect(() =>
            project('()', { typeErrors, files: { '/pf/Task.lm': task.replace('!e', '![]') } }),
        ).toThrow('propagate');
        expect(() =>
            project('()', {
                typeErrors,
                files: {
                    '/pf/Clock.lm': clock
                        .replace('effect Pause', 'effect Pause\n effect Other')
                        .replace('!Pause', '![Pause,Other]'),
                },
            }),
        ).toThrow('extra or missing');
    }
    expect(() => project('spawn(fn () { throw Oops })')).toThrow();
});
test('IR verification rejects forged operation behavior, missing bindings and detached authorization', () => {
    const p = project(transfer);
    const forged = structuredClone(p.program);
    (forged.runtimeAuthority!.bindings[0]!.behavior as any).suspends = false;
    expect(() => verifyTypedProgram(forged)).toThrow('execution metadata');
    const missing = structuredClone(p.program);
    (missing.runtimeAuthority!.bindings as any[]).splice(0, 1);
    expect(() => verifyTypedProgram(missing)).toThrow();
    const wrapper = structuredClone(p.program);
    const spawned = wrapper.units
        .flatMap((u) => u.functions.flatMap((f) => f.body.instructions))
        .find((i) => i.op === 'call' && i.detached);
    if (spawned?.op === 'call') spawned.taskOperation = 'forged';
    expect(() => verifyTypedProgram(wrapper)).toThrow('authorized spawn');
});
test('synchronous rejection follows runtime metadata through renamed effects, helpers and cleanup', () => {
    for (const body of [
        'Clock.pause(1)',
        'let wait = Clock.pause\n wait(1)',
        'let cleanup = ~{ lens value <- 1\n Clock.pause(1) }\n ()',
    ]) {
        const p = project(body);
        const result = p.validate();
        expect(result.ok).toBe(false);
        if (!result.ok)
            expect(result.diagnostics.some((d) => d.code === 'boundary/suspending')).toBe(true);
    }
    const renamed = project('Clock.pause(1)', {
        files: { '/pf/Clock.lm': clock.replaceAll('Pause', 'Harmless') },
        services: {
            ...services,
            'Clock.pause': { ...services['Clock.pause'], effects: ['Clock.Harmless'] },
        },
    });
    expect(renamed.validate().ok).toBe(false);
});

test('runtime channel services retain first class payload, ordering, cleanup and deadlock semantics', () => {
    for (const body of [
        'let c = chanNew()\n spawn(fn () { chanSend(c, fn () 42) })\n let mut job = chanRecv(c)\n job()',
        'let c = chanNew()\n let put = Channel.put\n spawn(fn () { put(c, 42) })\n let take = Channel.take\n take(c)',
        'let c = chanNew()\n spawn(fn () { let cleanup = ~{ lens value <- 1\n chanSend(c, 42) }\n () })\n chanRecv(c)',
    ])
        expect(executeTypedProgram(project(body).program)).toBe(42);
    const ordered = project(
        'let c = chanNew()\n spawn(fn () { chanSend(c, 1)\n chanSend(c, 2) })\n (chanRecv(c),chanRecv(c))',
    );
    expect(executeTypedProgram(ordered.program)).toEqual([1, 2]);
    expect(() => executeTypedProgram(project('let c = chanNew()\n chanRecv(c)').program)).toThrow(
        'Every task is blocked',
    );
});

test('service authority validates complete inventories even for unused private operations and unsupported runtimes', () => {
    const p = project();
    expect(p.program.imports.some((i) => i.serviceTemplate)).toBe(false);
    const reserialized = JSON.parse(JSON.stringify(p.program));
    expect(() => verifyTypedProgram(reserialized)).not.toThrow();
    const ambient = structuredClone(p.program);
    ambient.imports.push(importScheme('native/sleep', builtinTypes().get('sleep')!));
    expect(() => verifyTypedProgram(ambient)).toThrow('Ambient task native');
    const missing = structuredClone(p.program);
    (missing.runtimeAuthority!.bindings as any[]).splice(1, 1);
    expect(() => verifyTypedProgram(missing)).toThrow('Unbound runtime service');
    const foreign = { ...p.spec, ownerId: 'unrelated' };
    const checked = validateBoundary(p.program, foreign);
    expect(checked.ok).toBe(false);
    expect(() => project('()', { profile: 'c-native' })).toThrow('implementation');
});

test('unused private service declarations receive the same structural template validation', () => {
    const privateTask = `${task}\ntype Hidden := {}\nimpl Hidden {\n effect Secret\n hosted nap :: (String) ={!Secret}> mut ()\n}`;
    const privateServices = {
        ...services,
        'Task.Hidden.nap': { service: 'clock.sleep', version: 1, effects: ['Task.Hidden.Secret'] },
    };
    for (const typeErrors of ['strict', 'defer'] as const)
        expect(() =>
            project('()', {
                typeErrors,
                services: privateServices,
                files: { '/pf/Task.lm': privateTask },
            }),
        ).toThrow('template');
});
test('indirect dependency helpers cannot conceal suspending services at a synchronous entry', () => {
    const p = project('Helper.wait()', {
        imports: 'import ./Helper',
        files: {
            '/app/Helper.lm':
                'import pf.Clock\ntype Helper := {}\nimpl Helper { fn wait() { let wait = Clock.pause\n wait(1) } }',
        },
    });
    expect(p.validate().ok).toBe(false);
});
