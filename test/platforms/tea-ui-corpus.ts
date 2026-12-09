// The shared command corpus for the tea-ui platform (docs/plans/platforms-plan-phase6.md, stage 6).
// One script per application; every host (the terminal host over standard input, the browser host
// called in process) runs the same commands and must produce the same frames. `expect` pins the
// parts of each frame the platform contract promises: status, message and the decoded model. The
// snapshot bytes, the program's own view JSON and the cross-host equality are asserted by the test
// for every step.
//
// Integers (`Int`, `U64`) are decimal text in the generated model and message forms; `U8` and `U32`
// are numbers.

export type Cmd = Record<string, unknown> & { op: string };

export type Expect = {
    status: number;
    message?: string;
    model?: unknown;
    /** The terminal screen this step prints (lines, without the trailing blank line). */
    screen?: string[];
};

export type Script = {
    name: string;
    app: 'counter' | 'form' | 'fatal';
    /** Check every step against `formUpdate` (the form script only). */
    oracle?: boolean;
    /** Needs `--type-errors defer` (the application contains a deliberate type error). */
    defer?: boolean;
    steps: { cmd: Cmd; expect: Expect }[];
};

// ---------------------------------------------------------------------------------------------
// counter

const counter = (count: number, handled: number) => ({ count: String(count), handled: String(handled) });

const COUNTER_CONTROLS = '[1] -  [2] +  [3] x2  [4] reset';
const counterScreen = (count: number, handled: number) => [
    `count: ${count} (${handled} handled)`,
    COUNTER_CONTROLS,
];

export const counterScript: Script = {
    name: 'counter',
    app: 'counter',
    steps: [
        { cmd: { op: 'show' }, expect: { status: -2, message: 'no model: start first' } },
        { cmd: { op: 'start' }, expect: { status: 0, model: counter(0, 0), screen: counterScreen(0, 0) } },
        { cmd: { op: 'send', msg: 'Increment' }, expect: { status: 0, model: counter(1, 1), screen: counterScreen(1, 1) } },
        { cmd: { op: 'click', index: 3 }, expect: { status: 0, model: counter(2, 2), screen: counterScreen(2, 2) } },
        { cmd: { op: 'click', index: 2 }, expect: { status: 0, model: counter(3, 3) } },
        { cmd: { op: 'click', index: 3 }, expect: { status: 0, model: counter(6, 4) } },
        { cmd: { op: 'click', index: 1 }, expect: { status: 0, model: counter(5, 5) } },
        { cmd: { op: 'click', index: 4 }, expect: { status: 0, model: counter(0, 6) } },
        // A rejection returns the snapshot it was given and renders it again.
        {
            cmd: { op: 'send', msg: 'Decrement' },
            expect: {
                status: 3,
                message: 'count is already zero',
                model: counter(0, 6),
                screen: [...counterScreen(0, 6), 'rejected: count is already zero'],
            },
        },
        { cmd: { op: 'send', msg: 'Refuse' }, expect: { status: 3, message: 'refused', model: counter(0, 6) } },
        // Host-side validation with the generated codec, and the program's own checks of raw bytes.
        { cmd: { op: 'send', msg: 'Bogus' }, expect: { status: 2, message: 'enum-case:' } },
        { cmd: { op: 'sendBytes', message: '06' }, expect: { status: 2, message: 'transport-truncated:' } },
        {
            // The enum case `Increment` as bytes, with a trailing byte.
            cmd: { op: 'sendBytes', message: '0609000000496e6372656d656e7400' },
            expect: { status: 2, message: 'transport-trailing:' },
        },
        {
            cmd: { op: 'corrupt', snapshot: 'ff', message: '0609000000496e6372656d656e74' },
            expect: { status: 1, message: 'transport-tag:' },
        },
        {
            // A snapshot of the wrong shape: a bare `true`.
            cmd: { op: 'corrupt', snapshot: '0101', message: '0609000000496e6372656d656e74' },
            expect: { status: 1, message: 'shape:' },
        },
        { cmd: { op: 'click', index: 9 }, expect: { status: -3, message: 'no action 9' } },
        { cmd: { op: 'unknown' }, expect: { status: -4, message: 'unknown command unknown' } },
        // Failed and rejected entries left the model where it was, and the module is reusable.
        { cmd: { op: 'show' }, expect: { status: 0, model: counter(0, 6), screen: counterScreen(0, 6) } },
        { cmd: { op: 'send', msg: 'Increment' }, expect: { status: 0, model: counter(1, 7) } },
    ],
};

// ---------------------------------------------------------------------------------------------
// form

export const formBase = {
    name: 'unnamed',
    agreed: false,
    mode: 'Draft',
    volume: 10,
    ticks: 0,
    big: '1',
    ratio: 1.5,
    note: { tag: 'None' },
    spot: { x: '0', y: '0' },
    marker: { tag: 'None' },
};
const form = (over: Record<string, unknown>) => ({ ...formBase, ...over });

export const FUNNY_NAME = 'Zoë "the" \\ 😀\n\t\u0001   ';

const grow = { op: 'send', msg: { kind: 'Grow' } } as const;
const shrink = { op: 'send', msg: { kind: 'Shrink' } } as const;
const halve = { op: 'send', msg: { kind: 'Halve' } } as const;
const shift = { op: 'send', msg: { kind: 'Shift' } } as const;

// A reference implementation of the form application's update, written independently in
// TypeScript. The test runs it in lockstep with every host: the program's models must equal the
// oracle's, step by step, including float bits (the same IEEE operations in the same order),
// 64-bit wrap-around and the volume range. `pressed` maps a click on the view's n-th action to the
// message that action carries.
export type Model = typeof formBase;
export type Outcome =
    | { kind: 'ok'; model: Model }
    | { kind: 'rejected'; why: string }
    | { kind: 'unsaveable' };

const power = (n: number): number => (n === 0 ? 1 : 10 * power(n - 1));

export function formUpdate(model: Model, msg: { kind: string; text?: string; amount?: string }): Outcome {
    const amount = Number(msg.amount ?? '0');
    const done = (over: Partial<Model>): Outcome => {
        const next = { ...model, ...over };
        return Number.isFinite(next.ratio) ? { kind: 'ok', model: next } : { kind: 'unsaveable' };
    };
    switch (msg.kind) {
        case 'Rename':
            return msg.text === undefined || msg.text === '' ? { kind: 'rejected', why: 'name is empty' } : done({ name: msg.text });
        case 'Toggle':
            return done({ agreed: !model.agreed });
        case 'Cycle':
            return done({ mode: { Draft: 'Review', Review: 'Done', Done: 'Draft' }[model.mode]! });
        case 'Louder': {
            const level = model.volume + amount;
            return level < 0 || level > 255 ? { kind: 'rejected', why: 'volume out of range' } : done({ volume: level });
        }
        case 'Tick':
            return done({ ticks: model.ticks + 1 });
        case 'Shift':
            return done({ big: String((BigInt(model.big) << 1n) & ((1n << 64n) - 1n)) });
        case 'Grow':
            return done({ ratio: model.ratio * power(100) });
        case 'Shrink':
            return done({ ratio: model.ratio / power(100) });
        case 'Halve':
            return done({ ratio: model.ratio / 2 });
        case 'Third':
            return done({ ratio: amount / 3 });
        case 'Annotate':
            return done({ note: { tag: 'Some', value: msg.text ?? '' } as never });
        case 'Unnote':
            return done({ note: { tag: 'None' } });
        case 'Move':
            return done({ spot: { x: String(Number(model.spot.x) + amount), y: String(Number(model.spot.y) - amount) } });
        case 'Mark':
            return done({ marker: { tag: 'Some', value: { ...model.spot } } as never });
        case 'Unmark':
            return done({ marker: { tag: 'None' } });
        case 'Oops':
            return { kind: 'rejected', why: msg.text ?? '' };
    }
    throw Error(`unknown kind ${msg.kind}`);
}

/** The message the form view's n-th action carries (1-based, document order). */
export const pressed = (index: number) =>
    [
        undefined,
        { kind: 'Toggle' },
        { kind: 'Cycle' },
        { kind: 'Louder', amount: '40' },
        { kind: 'Louder', amount: '-40' },
        { kind: 'Tick' },
        { kind: 'Move', amount: '3' },
        { kind: 'Mark' },
        { kind: 'Unmark' },
    ][index];

export const formScript: Script = {
    name: 'form',
    app: 'form',
    oracle: true,
    steps: [
        { cmd: { op: 'start' }, expect: { status: 0, model: formBase } },
        {
            cmd: { op: 'send', msg: { kind: 'Rename', text: FUNNY_NAME } },
            expect: { status: 0, model: form({ name: FUNNY_NAME }) },
        },
        {
            cmd: { op: 'send', msg: { kind: 'Rename', text: '' } },
            expect: { status: 3, message: 'name is empty', model: form({ name: FUNNY_NAME }) },
        },
        { cmd: { op: 'click', index: 1 }, expect: { status: 0, model: form({ name: FUNNY_NAME, agreed: true }) } },
        { cmd: { op: 'click', index: 2 }, expect: { status: 0, model: form({ name: FUNNY_NAME, agreed: true, mode: 'Review' }) } },
        { cmd: { op: 'click', index: 2 }, expect: { status: 0, model: form({ name: FUNNY_NAME, agreed: true, mode: 'Done' }) } },
        { cmd: { op: 'click', index: 2 }, expect: { status: 0, model: form({ name: FUNNY_NAME, agreed: true, mode: 'Draft' }) } },
        // volume is a U8: 10 + 40 + 40 + 40 + 40 + 40 + 40 = 250, then 290 leaves the range.
        ...Array.from({ length: 6 }, (_, i) => ({
            cmd: { op: 'click', index: 3 } as Cmd,
            expect: { status: 0, model: form({ name: FUNNY_NAME, agreed: true, volume: 10 + 40 * (i + 1) }) },
        })),
        {
            cmd: { op: 'click', index: 3 },
            expect: {
                status: 3,
                message: 'volume out of range',
                model: form({ name: FUNNY_NAME, agreed: true, volume: 250 }),
            },
        },
        // The lower bound, then the way back.
        ...Array.from({ length: 6 }, (_, i) => ({
            cmd: { op: 'click', index: 4 } as Cmd,
            expect: { status: 0, model: form({ name: FUNNY_NAME, agreed: true, volume: 250 - 40 * (i + 1) }) },
        })),
        {
            cmd: { op: 'click', index: 4 },
            expect: { status: 3, message: 'volume out of range', model: form({ name: FUNNY_NAME, agreed: true, volume: 10 }) },
        },
        { cmd: { op: 'send', msg: { kind: 'Tick' } }, expect: { status: 0, model: form({ name: FUNNY_NAME, agreed: true, ticks: 1 }) } },
        // A U64 that passes 2^53 and then wraps to zero.
        ...Array.from({ length: 62 }, () => ({ cmd: shift as Cmd, expect: { status: 0 } })),
        { cmd: shift, expect: { status: 0, model: form({ name: FUNNY_NAME, agreed: true, ticks: 1, big: '9223372036854775808' }) } },
        { cmd: shift, expect: { status: 0, model: form({ name: FUNNY_NAME, agreed: true, ticks: 1, big: '0' }) } },
        // Options and nested records.
        { cmd: { op: 'send', msg: { kind: 'Annotate', text: 'né' } }, expect: { status: 0 } },
        { cmd: { op: 'click', index: 6 }, expect: { status: 0 } },
        { cmd: { op: 'click', index: 7 }, expect: { status: 0 } },
        { cmd: { op: 'click', index: 6 }, expect: { status: 0 } },
        { cmd: { op: 'send', msg: { kind: 'Move', amount: '-2' } }, expect: { status: 0 } },
        { cmd: { op: 'send', msg: { kind: 'Unnote' } }, expect: { status: 0 } },
        { cmd: { op: 'send', msg: { kind: 'Unmark' } }, expect: { status: 0 } },
        // Floats: exact fractions, a negative, zero, a large value and a descent through the subnormal
        // range to zero (halving: exact in the normal range, rounded to even below it).
        { cmd: { op: 'send', msg: { kind: 'Third', amount: '1' } }, expect: { status: 0, model: form({ name: FUNNY_NAME, agreed: true, ticks: 1, big: '0', ratio: 1 / 3, spot: { x: '4', y: '-4' } }) } },
        { cmd: { op: 'send', msg: { kind: 'Third', amount: '-7' } }, expect: { status: 0 } },
        { cmd: { op: 'send', msg: { kind: 'Third', amount: '0' } }, expect: { status: 0 } },
        { cmd: { op: 'send', msg: { kind: 'Third', amount: '9007199254740991' } }, expect: { status: 0 } },
        { cmd: { op: 'send', msg: { kind: 'Third', amount: '1' } }, expect: { status: 0 } },
        ...Array.from({ length: 3 }, () => ({ cmd: grow as Cmd, expect: { status: 0 } })),
        // The next multiplication overflows to infinity. The snapshot format has no non-finite
        // float, so the model cannot be saved (status 4) and the host keeps the previous snapshot.
        { cmd: grow, expect: { status: 4, message: 'non-finite:' } },
        { cmd: grow, expect: { status: 4, message: 'non-finite:' } },
        ...Array.from({ length: 6 }, () => ({ cmd: shrink as Cmd, expect: { status: 0 } })),
        ...Array.from({ length: 110 }, () => ({ cmd: halve as Cmd, expect: { status: 0 } })),
        { cmd: { op: 'send', msg: { kind: 'Third', amount: '-7' } }, expect: { status: 0 } },
        ...Array.from({ length: 4 }, () => ({ cmd: halve as Cmd, expect: { status: 0 } })),
        { cmd: { op: 'send', msg: { kind: 'Oops', text: 'because' } }, expect: { status: 3, message: 'because' } },
        { cmd: { op: 'send', msg: { kind: 'Louder', amount: '12.5' } }, expect: { status: 2, message: 'canonical-integer:amount' } },
        { cmd: { op: 'send', msg: { kind: 'Rename', text: 5 } }, expect: { status: 2, message: 'type:text' } },
        { cmd: { op: 'show' }, expect: { status: 0 } },
    ],
};

// ---------------------------------------------------------------------------------------------
// fatal: an unexpected failure ends one entry; the host keeps its snapshot and continues.

const fatalModel = (count: number) => ({ count: String(count) });

export const fatalScript: Script = {
    name: 'fatal',
    app: 'fatal',
    defer: true,
    steps: [
        { cmd: { op: 'start' }, expect: { status: 0, model: fatalModel(0) } },
        { cmd: { op: 'send', msg: 'Increment' }, expect: { status: 0, model: fatalModel(1) } },
        { cmd: { op: 'send', msg: 'Boom' }, expect: { status: -1, message: 'fatal' } },
        { cmd: { op: 'send', msg: 'Increment' }, expect: { status: 0, model: fatalModel(2) } },
        { cmd: { op: 'click', index: 2 }, expect: { status: -1, message: 'fatal' } },
        { cmd: { op: 'click', index: 1 }, expect: { status: 0, model: fatalModel(3) } },
        { cmd: { op: 'show' }, expect: { status: 0, model: fatalModel(3) } },
    ],
};

export const scripts: readonly Script[] = [counterScript, formScript, fatalScript];
