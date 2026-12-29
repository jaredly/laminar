import type { BrowserPlatformHost } from '@/src/browser-platform.ts';
import type { HostRequest } from '@/src/eval-tasks.ts';
import type { DrawCommand, GameConfig, GameEvent, GameInput } from './state.ts';

export const browserHost: Omit<BrowserPlatformHost, 'id'> = {
    engines: ['reference', 'ts'],
    entryCall: () => 'platformPlayBrowser()',
    createHost({ emit, suspend }) {
        let config: GameConfig | undefined;
        let startedAt = 0;
        let previousFrame = 0;
        let commands: DrawCommand[] = [];
        const publish = (event: GameEvent) => emit(event);
        const present = () => {
            publish({ kind: 'frame', commands });
            commands = [];
        };

        return {
            operations: {
                'Driver.configureBrowser'(value: GameConfig) {
                    config = value;
                    previousFrame = startedAt = performance.now();
                    publish({ kind: 'configure', config: value });
                    return null;
                },
                *'Driver.nextBrowserFrame'(): Generator<HostRequest, unknown, GameInput> {
                    if (!config) throw new Error('The game has no canvas configuration');
                    present();
                    const input = yield suspend('frame');
                    const now = performance.now();
                    const dt = (now - previousFrame) / 1000;
                    previousFrame = now;
                    const { width, height } = config;
                    return { ...input, dt, time: (now - startedAt) / 1000, width, height };
                },
                'Draw.clear': (...args: DrawCommandArgs<'clear'>) => {
                    commands.push(['clear', ...args]);
                    return null;
                },
                'Draw.rect': (...args: DrawCommandArgs<'rect'>) => {
                    commands.push(['rect', ...args]);
                    return null;
                },
                'Draw.circle': (...args: DrawCommandArgs<'circle'>) => {
                    commands.push(['circle', ...args]);
                    return null;
                },
                'Draw.line': (...args: DrawCommandArgs<'line'>) => {
                    commands.push(['line', ...args]);
                    return null;
                },
                'Draw.triangle': (...args: DrawCommandArgs<'triangle'>) => {
                    commands.push(['triangle', ...args]);
                    return null;
                },
                'Draw.text': (...args: DrawCommandArgs<'text'>) => {
                    commands.push(['text', ...args]);
                    return null;
                },
            },
            finishDocument(value, hasPlatform) {
                if (config) present();
                publish({ kind: 'exit', status: hasPlatform ? Number(value) : 0 });
            },
        };
    },
};

type DrawCommandArgs<Kind extends DrawCommand[0]> =
    Extract<DrawCommand, [Kind, ...unknown[]]> extends [Kind, ...infer Args] ? Args : never;
