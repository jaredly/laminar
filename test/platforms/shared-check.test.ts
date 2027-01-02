// Adapters of one application share its check where they give it the same input, and only there.
import { expect, test } from 'bun:test';
import { CompileError } from '@/src/core/errors.ts';
import type { BoundaryProfile } from '@/src/boundary/types.ts';
import { MemoryModuleHost } from '@/src/modules.ts';
import { preparePlatformAdapters, preparePlatformProject } from '@/src/platform/prepare.ts';
import { cNativeTarget, goNativeTarget } from '../boundary/helpers.ts';

const source = (path: string, text: string) => ({ id: path, path, text });
const clock = `type Clock = {}
impl Clock {
    effect Pause
    hosted pause :: (Int) ={!Pause, !Async}> mut ()
}`;
const runtimeServices = {
    schemaVersion: 1,
    operations: {
        'Clock.pause': { service: 'clock.sleep', version: 1, effects: ['Clock.Pause'] },
    },
    slots: { sleep: 'Clock.pause' },
};

function inputs(adapters: Partial<Record<'c-native' | 'go-native', object>>, body = '1') {
    return Object.keys(adapters).map((profile) => ({
        profile: profile as BoundaryProfile,
        target: profile === 'c-native' ? cNativeTarget : goNativeTarget,
        root: source('/app/main.lm', `app { pf: platform "../pf" }\nfn start(): Int { ${body} }\n`),
        contract: source(
            '/pf/platform.lm',
            'platform "test:shared"\nrequires {}\nexposes [Clock]\n',
        ),
        config: source(
            '/pf/platform.json',
            JSON.stringify({
                schemaVersion: 2,
                id: 'test:shared',
                modules: ['Clock'],
                entries: ['start'],
                adapters,
            }),
        ),
        host: new MemoryModuleHost({ '/pf/Clock.lm': clock }),
    }));
}

const values = (given: ReturnType<typeof inputs>) =>
    preparePlatformAdapters(given).map((outcome) => {
        if ('error' in outcome) throw outcome.error;
        return outcome.value;
    });

test('adapters that check the same program share the check, each with its own boundary', () => {
    const given = inputs({ 'c-native': {}, 'go-native': {} });
    const [c, go] = values(given);
    expect(go!.checked).toBe(c!.checked);
    expect([c!.adapter.profile, go!.adapter.profile]).toEqual(['c-native', 'go-native']);
    for (const [i, project] of [c!, go!].entries()) {
        const alone = preparePlatformProject(given[i]!);
        expect(project.program).toEqual(alone.program);
        expect(project.spec).toEqual(alone.spec);
    }
    // Preparing one adapter rewrites its own program only.
    expect(go!.program).not.toBe(c!.program);
    expect(go!.program.units).not.toBe(c!.program.units);
});

test('adapters that bind different runtime services are checked apart', () => {
    const given = inputs({ 'c-native': {}, 'go-native': { runtimeServices } });
    const [c, go] = values(given);
    expect(go!.checked).not.toBe(c!.checked);
    expect(c!.runtimeAuthority.bindings).toHaveLength(0);
    expect(go!.runtimeAuthority.bindings).toHaveLength(1);
});

test('adapters whose linked entries differ are checked apart', () => {
    const given = inputs({ 'c-native': {}, 'go-native': {} });
    const [c, go] = given;
    const linked = { ...go!.root, text: `${go!.root.text}fn other(): Int { 2 }\n` };
    const [first, second] = values([c!, { ...go!, root: linked }]);
    expect(second!.checked).not.toBe(first!.checked);
    expect(second!.program.units.length).toBe(first!.program.units.length + 1);
});

test('an error in the program is the error of every adapter', () => {
    const outcomes = preparePlatformAdapters(
        inputs({ 'c-native': {}, 'go-native': {} }, '"not an Int"'),
    );
    expect(outcomes).toHaveLength(2);
    for (const outcome of outcomes) {
        if (!('error' in outcome)) throw Error('expected a type error');
        expect(outcome.error).toBeInstanceOf(CompileError);
        expect((outcome.error as CompileError).stage).toBe('type');
    }
});
