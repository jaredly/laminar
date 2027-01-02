// A platform that binds runtime services checks the modules that declare them first, for their
// types, and then the program once.
import { expect, spyOn, test } from 'bun:test';
import { CompileError } from '@/src/core/errors.ts';
import { Checker } from '@/src/frontend/check.ts';
import { MemoryModuleHost } from '@/src/modules.ts';
import { analyzePlatformProject } from '@/src/platform/prepare.ts';

const source = (path: string, text: string) => ({ id: path, path, text });
const clock = `type Clock = {}
impl Clock {
    effect Pause
    hosted pause :: (Int) ={!Pause, !Async}> mut ()
}
`;
const app = (body: string) =>
    `app { pf: platform "../pf" }\nfn appHelper(): Int { ${body} }\nfn main(): Int { appHelper() }\n`;

function check(
    body: string,
    { clockModule = clock, otherModule = 'type Other = {}\n' } = {},
    options: { typeErrors?: 'defer'; onTypeErrors?: (error: CompileError) => void } = {},
) {
    return analyzePlatformProject({
        ...options,
        profile: 'go-native',
        root: source('/app/main.lm', app(body)),
        contract: source(
            '/pf/platform.lm',
            'platform "test:services"\nrequires {}\nexposes [Clock]',
        ),
        config: source(
            '/pf/platform.json',
            JSON.stringify({
                schemaVersion: 2,
                id: 'test:services',
                modules: ['Clock', 'Other'],
                entries: ['main'],
                adapters: {
                    'go-native': {
                        runtimeServices: {
                            schemaVersion: 1,
                            operations: {
                                'Clock.pause': {
                                    service: 'clock.sleep',
                                    version: 1,
                                    effects: ['Clock.Pause'],
                                },
                            },
                            slots: { sleep: 'Clock.pause' },
                        },
                    },
                },
            }),
        ),
        host: new MemoryModuleHost({ '/pf/Clock.lm': clockModule, '/pf/Other.lm': otherModule }),
    });
}

function errorOf(run: () => unknown): CompileError {
    try {
        run();
    } catch (error) {
        if (error instanceof CompileError) return error;
        throw error;
    }
    throw Error('expected a CompileError');
}

test('the application is checked once', () => {
    const groups = spyOn(Checker.prototype, 'checkGroup');
    try {
        const { split } = check('1');
        const checks = groups.mock.calls.filter(([bodies]) =>
            bodies.some(({ ast }) => ast.type === 'fn' && ast.name?.includes('appHelper')),
        );
        expect(checks).toHaveLength(1);
        const bound = [...split.authority.serviceBindings!.values()];
        expect(bound.length).toBeGreaterThan(0);
        expect(bound.every(({ validated }) => validated)).toBe(true);
    } finally {
        groups.mockRestore();
    }
});

test('an error in a declaring module does not hide those of other modules', () => {
    const broken = 'fn broken(): Int { "text" }\n';
    const error = errorOf(() =>
        check('1', { clockModule: clock + broken, otherModule: 'type Other = {}\n' + broken }),
    );
    expect(error.diagnostics.map((d) => d.primary?.sourceId).sort()).toEqual([
        'package/test%3Aservices/Clock.lm',
        'package/test%3Aservices/Other.lm',
    ]);
});

test('a deferred error of the application is given once', () => {
    const told: CompileError[] = [];
    check('"text"', {}, { typeErrors: 'defer', onTypeErrors: (error) => told.push(error) });
    expect(told).toHaveLength(1);
});
