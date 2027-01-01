import type {
    Color,
    DrawCommand,
    GameConfig,
    GameEvent,
} from '../examples/platforms/game-2d/platform/host/browser/state.ts';

const number = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);
const text = (value: unknown, limit: number): value is string =>
    typeof value === 'string' && value.length <= limit;

function object(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object';
}

function color(value: unknown): value is Color {
    return object(value) && [value.r, value.g, value.b, value.a].every(number);
}

const commandTypes = {
    clear: ['color'],
    rect: ['number', 'number', 'number', 'number', 'boolean', 'color'],
    circle: ['number', 'number', 'number', 'boolean', 'color'],
    line: ['number', 'number', 'number', 'number', 'number', 'color'],
    triangle: ['number', 'number', 'number', 'number', 'number', 'number', 'boolean', 'color'],
    text: ['number', 'number', 'number', 'text', 'color'],
} as const;

const commandArguments = {
    number,
    boolean: (value: unknown) => typeof value === 'boolean',
    text: (value: unknown) => text(value, 4096),
    color,
};

function command(value: unknown): value is DrawCommand {
    if (!Array.isArray(value) || !Object.hasOwn(commandTypes, value[0])) return false;
    const signature = commandTypes[value[0] as keyof typeof commandTypes];
    return (
        value.length === signature.length + 1 &&
        signature.every((type, index) => commandArguments[type](value[index + 1]))
    );
}

function config(value: unknown): value is GameConfig {
    if (!object(value)) return false;
    const { width, height, fps, touch, title } = value;
    return (
        number(width) &&
        width > 0 &&
        width <= 4096 &&
        number(height) &&
        height > 0 &&
        height <= 4096 &&
        number(fps) &&
        fps > 0 &&
        fps <= 240 &&
        text(title, 512) &&
        object(touch) &&
        (touch.tag === 'Off' ||
            touch.tag === 'Native' ||
            (touch.tag === 'Keys' &&
                Array.isArray(touch.items) &&
                touch.items.length === 1 &&
                Array.isArray(touch.items[0]) &&
                touch.items[0].length <= 32 &&
                touch.items[0].every((key: unknown) => text(key, 64))))
    );
}

/** Draft frame data enters the shipped reducer only after crossing this schema check. */
export function isGameHostEvent(event: unknown): event is GameEvent {
    if (!object(event)) return false;
    switch (event.kind) {
        case 'configure':
            return config(event.config);
        case 'exit':
            return number(event.status);
        case 'frame':
            return (
                Array.isArray(event.commands) &&
                event.commands.length <= 65536 &&
                event.commands.every(command)
            );
        default:
            return false;
    }
}
