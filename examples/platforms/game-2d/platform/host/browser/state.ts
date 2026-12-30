import type { BrowserPlatformReducer, ConsolePlatformEvent } from '@/src/browser-platform.ts';

export type TouchMode = { tag: 'Off' } | { tag: 'Keys'; items: [string[]] } | { tag: 'Native' };
export type Touch = { id: number; x: number; y: number };
export type GameConfig = {
    width: number;
    height: number;
    title: string;
    fps: number;
    touch: TouchMode;
};
export type GameInput = {
    mouseX: number;
    mouseY: number;
    mouseDown: string[];
    mousePressed: string[];
    mouseReleased: string[];
    keysDown: string[];
    keysPressed: string[];
    keysReleased: string[];
    touchesDown: Touch[];
    touchesPressed: Touch[];
    touchesReleased: Touch[];
    wheel: number;
    quit: boolean;
};

export type Color = { r: number; g: number; b: number; a: number };
export type DrawCommand =
    | ['clear', Color]
    | ['rect', number, number, number, number, boolean, Color]
    | ['circle', number, number, number, boolean, Color]
    | ['line', number, number, number, number, number, Color]
    | ['triangle', number, number, number, number, number, number, boolean, Color]
    | ['text', number, number, number, string, Color];

export type GameEvent =
    | ConsolePlatformEvent
    | { kind: 'configure'; config: GameConfig }
    | { kind: 'frame'; commands: DrawCommand[] };

export type GameState = {
    config?: GameConfig;
    commands?: DrawCommand[];
    exitStatus?: number;
};

export const gamePlatformReducer: BrowserPlatformReducer<GameState, GameEvent> = {
    initial: () => ({}),
    begin: () => ({}),
    reduce(state, event) {
        switch (event.kind) {
            case 'configure':
                return { config: event.config };
            case 'frame':
                return { ...state, commands: event.commands };
            case 'exit':
                return { ...state, exitStatus: event.status };
        }
    },
};
