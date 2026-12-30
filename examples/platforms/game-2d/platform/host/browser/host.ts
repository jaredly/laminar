import type { BrowserPlatformHost, BrowserPlatformWasmProgram } from '@/src/browser-platform.ts';
import type { HostRequest } from '@/src/eval-tasks.ts';
import type { DrawCommand, GameConfig, GameEvent, GameInput, Touch } from './state.ts';

export const browserHost: Omit<BrowserPlatformHost, 'id'> = {
    engines: ['reference', 'ts', 'wasm'],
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
        const configureBrowser = (value: GameConfig) => {
            config = value;
            previousFrame = startedAt = performance.now();
            publish({ kind: 'configure', config: value });
            return null;
        };
        const nextBrowserFrame = function* (): Generator<HostRequest, FrameInput, unknown> {
            if (!config) throw new Error('The game has no canvas configuration');
            present();
            const input = (yield suspend('frame')) as GameInput;
            const now = performance.now();
            const dt = (now - previousFrame) / 1000;
            previousFrame = now;
            const { width, height } = config;
            return { ...input, dt, time: (now - startedAt) / 1000, width, height };
        };

        return {
            operations: {
                'Driver.configureBrowser'(value: GameConfig) {
                    return configureBrowser(value);
                },
                *'Driver.nextBrowserFrame'(): Generator<HostRequest, unknown, GameInput> {
                    return yield* nextBrowserFrame();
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
            // Direct Wasm: the host drives the by-value entries, one frame per call. State crosses
            // as boundary data unchanged; its Int fields stay bigint wire values.
            wasm(program: BrowserPlatformWasmProgram) {
                function* play(): Generator<HostRequest, unknown, unknown> {
                    configureBrowser(program.platformConfig() as GameConfig);
                    const started = program.platformPlayStart() as {
                        state: unknown;
                        done: boolean;
                    };
                    if (started.done) return 0;
                    let state = started.state;
                    for (;;) {
                        const input = yield* nextBrowserFrame();
                        const played = program.platformPlayFrame(state, wasmInput(input)) as {
                            state: unknown;
                            done: boolean;
                        };
                        state = played.state;
                        if (played.done || input.quit) return 0;
                    }
                }
                return play();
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

type FrameInput = GameInput & { dt: number; time: number; width: number; height: number };

/** Direct Wasm wire values carry `Int` as a bigint; touch ids are the only `Int` in `Input`. */
function wasmTouch(touch: Touch) {
    return { id: BigInt(touch.id), x: touch.x, y: touch.y };
}

function wasmInput(input: FrameInput) {
    return {
        ...input,
        touchesDown: input.touchesDown.map(wasmTouch),
        touchesPressed: input.touchesPressed.map(wasmTouch),
        touchesReleased: input.touchesReleased.map(wasmTouch),
    };
}
