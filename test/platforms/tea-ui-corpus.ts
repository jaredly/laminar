// The shared command corpus for the tea-ui platform (docs/plans/platforms-plan-phase6.md, stage 6).
// One script per application; every host (the terminal host over standard input, the browser host
// called in process) runs the same commands and must produce the same frames. `expect` pins the
// parts of each frame the platform contract promises: status, message and the decoded model. The
// snapshot bytes, the program's own view JSON and the cross-host equality are asserted by the test
// for every step.
//
// Messages are the plain objects the program takes (`{tag: 'Add', items: ['milk']}`, a case without a
// payload is `{tag}`): `Int` is a JS number there. The frame's `model` is the saved snapshot decoded to
// the generated `ModelInput` form, where `Int` and `U64` are decimal text and `U8` and `U32` are
// numbers.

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
    app: 'counter' | 'form' | 'fatal' | 'todo';
    /** Check every step against `formUpdate` (the form script only). */
    oracle?: boolean;
    /** Needs `--type-errors defer` (the application contains a deliberate type error). */
    defer?: boolean;
    steps: { cmd: Cmd; expect: Expect }[];
};

// ---------------------------------------------------------------------------------------------
// counter

const counter = (count: number, handled: number) => ({
    count: String(count),
    handled: String(handled),
});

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
        {
            cmd: { op: 'start' },
            expect: { status: 0, model: counter(0, 0), screen: counterScreen(0, 0) },
        },
        {
            cmd: { op: 'send', msg: { tag: 'Increment' } },
            expect: { status: 0, model: counter(1, 1), screen: counterScreen(1, 1) },
        },
        {
            cmd: { op: 'click', index: 3 },
            expect: { status: 0, model: counter(2, 2), screen: counterScreen(2, 2) },
        },
        { cmd: { op: 'click', index: 2 }, expect: { status: 0, model: counter(3, 3) } },
        { cmd: { op: 'click', index: 3 }, expect: { status: 0, model: counter(6, 4) } },
        { cmd: { op: 'click', index: 1 }, expect: { status: 0, model: counter(5, 5) } },
        { cmd: { op: 'click', index: 4 }, expect: { status: 0, model: counter(0, 6) } },
        // A rejection returns the snapshot it was given and renders it again.
        {
            cmd: { op: 'send', msg: { tag: 'Decrement' } },
            expect: {
                status: 3,
                message: 'count is already zero',
                model: counter(0, 6),
                screen: [...counterScreen(0, 6), 'rejected: count is already zero'],
            },
        },
        {
            cmd: { op: 'send', msg: { tag: 'Refuse' } },
            expect: { status: 3, message: 'refused', model: counter(0, 6) },
        },
        // The boundary refuses a message that is not a valid `Msg` (status 2; the program never runs) ...
        {
            cmd: { op: 'send', msg: { tag: 'Bogus' } },
            expect: { status: 2, message: 'platformStep parameter 1: unknown case "Bogus"' },
        },
        {
            cmd: { op: 'send', msg: { tag: 'Increment', items: [1] } },
            expect: {
                status: 2,
                message:
                    'platformStep parameter 1.Increment: a case without a payload must omit items',
            },
        },
        {
            cmd: { op: 'send', msg: 'Increment' },
            expect: { status: 2, message: 'platformStep parameter 1: expected an object' },
        },
        // ... and `platformLoad` refuses bad snapshot bytes (status 1), with the program's own errors.
        {
            cmd: { op: 'restore', snapshot: 'ff' },
            expect: { status: 1, message: 'transport-tag:' },
        },
        // A snapshot of the wrong shape: a bare `true`.
        { cmd: { op: 'restore', snapshot: '0101' }, expect: { status: 1, message: 'shape:' } },
        { cmd: { op: 'click', index: 9 }, expect: { status: -3, message: 'no action 9' } },
        { cmd: { op: 'unknown' }, expect: { status: -4, message: 'unknown command unknown' } },
        // Failed and rejected entries left the model where it was, and the module is reusable.
        {
            cmd: { op: 'show' },
            expect: { status: 0, model: counter(0, 6), screen: counterScreen(0, 6) },
        },
        {
            cmd: { op: 'send', msg: { tag: 'Increment' } },
            expect: { status: 0, model: counter(1, 7) },
        },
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

const grow = { op: 'send', msg: { tag: 'Grow' } } as const;
const shrink = { op: 'send', msg: { tag: 'Shrink' } } as const;
const halve = { op: 'send', msg: { tag: 'Halve' } } as const;
const shift = { op: 'send', msg: { tag: 'Shift' } } as const;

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

export function formUpdate(
    model: Model,
    msg: { tag: string; items?: (string | number)[] },
): Outcome {
    // A text payload is a string, an amount an `Int` (a JS number).
    const text = msg.items?.[0] as string | undefined;
    const amount = Number(text ?? 0);
    const done = (over: Partial<Model>): Outcome => {
        const next = { ...model, ...over };
        return Number.isFinite(next.ratio) ? { kind: 'ok', model: next } : { kind: 'unsaveable' };
    };
    switch (msg.tag) {
        case 'Rename':
            return text === undefined || text === ''
                ? { kind: 'rejected', why: 'name is empty' }
                : done({ name: text });
        case 'Toggle':
            return done({ agreed: !model.agreed });
        case 'Cycle':
            return done({ mode: { Draft: 'Review', Review: 'Done', Done: 'Draft' }[model.mode]! });
        case 'Louder': {
            const level = model.volume + amount;
            return level < 0 || level > 255
                ? { kind: 'rejected', why: 'volume out of range' }
                : done({ volume: level });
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
            return done({ note: { tag: 'Some', value: text ?? '' } as never });
        case 'Unnote':
            return done({ note: { tag: 'None' } });
        case 'Move':
            return done({
                spot: {
                    x: String(Number(model.spot.x) + amount),
                    y: String(Number(model.spot.y) - amount),
                },
            });
        case 'Mark':
            return done({ marker: { tag: 'Some', value: { ...model.spot } } as never });
        case 'Unmark':
            return done({ marker: { tag: 'None' } });
        case 'Oops':
            return { kind: 'rejected', why: text ?? '' };
    }
    throw Error(`unknown tag ${msg.tag}`);
}

/** The message the form view's n-th action carries (1-based, document order). */
export const pressed = (index: number) =>
    [
        undefined,
        { tag: 'Toggle' },
        { tag: 'Cycle' },
        { tag: 'Louder', items: [40] },
        { tag: 'Louder', items: [-40] },
        { tag: 'Tick' },
        { tag: 'Move', items: [3] },
        { tag: 'Mark' },
        { tag: 'Unmark' },
    ][index];

export const formScript: Script = {
    name: 'form',
    app: 'form',
    oracle: true,
    steps: [
        { cmd: { op: 'start' }, expect: { status: 0, model: formBase } },
        {
            cmd: { op: 'send', msg: { tag: 'Rename', items: [FUNNY_NAME] } },
            expect: { status: 0, model: form({ name: FUNNY_NAME }) },
        },
        {
            cmd: { op: 'send', msg: { tag: 'Rename', items: [''] } },
            expect: { status: 3, message: 'name is empty', model: form({ name: FUNNY_NAME }) },
        },
        {
            cmd: { op: 'click', index: 1 },
            expect: { status: 0, model: form({ name: FUNNY_NAME, agreed: true }) },
        },
        {
            cmd: { op: 'click', index: 2 },
            expect: { status: 0, model: form({ name: FUNNY_NAME, agreed: true, mode: 'Review' }) },
        },
        {
            cmd: { op: 'click', index: 2 },
            expect: { status: 0, model: form({ name: FUNNY_NAME, agreed: true, mode: 'Done' }) },
        },
        {
            cmd: { op: 'click', index: 2 },
            expect: { status: 0, model: form({ name: FUNNY_NAME, agreed: true, mode: 'Draft' }) },
        },
        // volume is a U8: 10 + 40 + 40 + 40 + 40 + 40 + 40 = 250, then 290 leaves the range.
        ...Array.from({ length: 6 }, (_, i) => ({
            cmd: { op: 'click', index: 3 } as Cmd,
            expect: {
                status: 0,
                model: form({ name: FUNNY_NAME, agreed: true, volume: 10 + 40 * (i + 1) }),
            },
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
            expect: {
                status: 0,
                model: form({ name: FUNNY_NAME, agreed: true, volume: 250 - 40 * (i + 1) }),
            },
        })),
        {
            cmd: { op: 'click', index: 4 },
            expect: {
                status: 3,
                message: 'volume out of range',
                model: form({ name: FUNNY_NAME, agreed: true, volume: 10 }),
            },
        },
        {
            cmd: { op: 'send', msg: { tag: 'Tick' } },
            expect: { status: 0, model: form({ name: FUNNY_NAME, agreed: true, ticks: 1 }) },
        },
        // A U64 that passes 2^53 and then wraps to zero.
        ...Array.from({ length: 62 }, () => ({ cmd: shift as Cmd, expect: { status: 0 } })),
        {
            cmd: shift,
            expect: {
                status: 0,
                model: form({
                    name: FUNNY_NAME,
                    agreed: true,
                    ticks: 1,
                    big: '9223372036854775808',
                }),
            },
        },
        {
            cmd: shift,
            expect: {
                status: 0,
                model: form({ name: FUNNY_NAME, agreed: true, ticks: 1, big: '0' }),
            },
        },
        // Options and nested records.
        { cmd: { op: 'send', msg: { tag: 'Annotate', items: ['né'] } }, expect: { status: 0 } },
        { cmd: { op: 'click', index: 6 }, expect: { status: 0 } },
        { cmd: { op: 'click', index: 7 }, expect: { status: 0 } },
        { cmd: { op: 'click', index: 6 }, expect: { status: 0 } },
        { cmd: { op: 'send', msg: { tag: 'Move', items: [-2] } }, expect: { status: 0 } },
        { cmd: { op: 'send', msg: { tag: 'Unnote' } }, expect: { status: 0 } },
        { cmd: { op: 'send', msg: { tag: 'Unmark' } }, expect: { status: 0 } },
        // Floats: exact fractions, a negative, zero, a large value and a descent through the subnormal
        // range to zero (halving: exact in the normal range, rounded to even below it).
        {
            cmd: { op: 'send', msg: { tag: 'Third', items: [1] } },
            expect: {
                status: 0,
                model: form({
                    name: FUNNY_NAME,
                    agreed: true,
                    ticks: 1,
                    big: '0',
                    ratio: 1 / 3,
                    spot: { x: '4', y: '-4' },
                }),
            },
        },
        { cmd: { op: 'send', msg: { tag: 'Third', items: [-7] } }, expect: { status: 0 } },
        { cmd: { op: 'send', msg: { tag: 'Third', items: [0] } }, expect: { status: 0 } },
        {
            cmd: { op: 'send', msg: { tag: 'Third', items: [9007199254740991] } },
            expect: { status: 0 },
        },
        { cmd: { op: 'send', msg: { tag: 'Third', items: [1] } }, expect: { status: 0 } },
        ...Array.from({ length: 3 }, () => ({ cmd: grow as Cmd, expect: { status: 0 } })),
        // The next multiplication overflows to infinity. The program holds that model happily, but the
        // snapshot format has no non-finite float: `platformSave` reports status 4 (the dev trace saves
        // every model), and the host keeps the previous model.
        { cmd: grow, expect: { status: 4, message: 'non-finite:' } },
        { cmd: grow, expect: { status: 4, message: 'non-finite:' } },
        ...Array.from({ length: 6 }, () => ({ cmd: shrink as Cmd, expect: { status: 0 } })),
        ...Array.from({ length: 110 }, () => ({ cmd: halve as Cmd, expect: { status: 0 } })),
        { cmd: { op: 'send', msg: { tag: 'Third', items: [-7] } }, expect: { status: 0 } },
        ...Array.from({ length: 4 }, () => ({ cmd: halve as Cmd, expect: { status: 0 } })),
        {
            cmd: { op: 'send', msg: { tag: 'Oops', items: ['because'] } },
            expect: { status: 3, message: 'because' },
        },
        {
            cmd: { op: 'send', msg: { tag: 'Louder', items: [12.5] } },
            expect: {
                status: 2,
                message: 'platformStep parameter 1.Louder.items[0]: expected a safe integer',
            },
        },
        {
            cmd: { op: 'send', msg: { tag: 'Rename', items: [5] } },
            expect: {
                status: 2,
                message: 'platformStep parameter 1.Rename.items[0]: expected a string',
            },
        },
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
        {
            cmd: { op: 'send', msg: { tag: 'Increment' } },
            expect: { status: 0, model: fatalModel(1) },
        },
        { cmd: { op: 'send', msg: { tag: 'Boom' } }, expect: { status: -1, message: 'fatal' } },
        {
            cmd: { op: 'send', msg: { tag: 'Increment' } },
            expect: { status: 0, model: fatalModel(2) },
        },
        { cmd: { op: 'click', index: 2 }, expect: { status: -1, message: 'fatal' } },
        { cmd: { op: 'click', index: 1 }, expect: { status: 0, model: fatalModel(3) } },
        { cmd: { op: 'show' }, expect: { status: 0, model: fatalModel(3) } },
    ],
};

// ---------------------------------------------------------------------------------------------
// todo: a list model (records inside a list) and a payload-union message. A message is
// `{tag, items}` (`items` absent for a case without values); a list is an array. `Int` is a JS number.

export type Task = { id: string; title: string; done: boolean };
const task = (id: number, title: string, done = false): Task => ({ id: String(id), title, done });
export const todo = (items: Task[], nextId: number) => ({ items, nextId: String(nextId) });

export const todoAdd = (title: unknown): Cmd => ({
    op: 'send',
    msg: { tag: 'Add', items: [title] },
});
const toggle = (id: number): Cmd => ({ op: 'send', msg: { tag: 'Toggle', items: [id] } });
const remove = (id: number): Cmd => ({ op: 'send', msg: { tag: 'Remove', items: [id] } });
const rename = (id: number, title: string): Cmd => ({
    op: 'send',
    msg: { tag: 'Rename', items: [id, title] },
});
const clearDone: Cmd = { op: 'send', msg: { tag: 'ClearDone' } };

export const TODO_TITLE = 'Zoë "the" \\ 😀\n\t';

/** The terminal screen of a task list: the summary, the two buttons, then a checkbox and remove per task. */
export const todoScreen = (items: Task[]) => [
    `${items.length} tasks, ${items.filter((t) => t.done).length} done`,
    '[1] add  [2] clear done',
    ...items.map(
        (t, i) => `[${2 * i + 3}] [${t.done ? 'x' : ' '}] ${t.title}  [${2 * i + 4}] remove`,
    ),
];

const t1 = task(1, 'task 1');
const t2 = task(2, 'task 2');
const t3 = task(3, TODO_TITLE);
const kept = [task(2, 'né'), task(4, 'five')];

export const todoScript: Script = {
    name: 'todo',
    app: 'todo',
    steps: [
        { cmd: { op: 'start' }, expect: { status: 0, model: todo([], 1), screen: todoScreen([]) } },
        // The view's first action adds a task titled with the next identity.
        {
            cmd: { op: 'click', index: 1 },
            expect: { status: 0, model: todo([t1], 2), screen: todoScreen([t1]) },
        },
        { cmd: { op: 'click', index: 1 }, expect: { status: 0, model: todo([t1, t2], 3) } },
        { cmd: todoAdd(TODO_TITLE), expect: { status: 0, model: todo([t1, t2, t3], 4) } },
        // The checkbox of the n-th task is action 2n+1, its remove button 2n+2.
        {
            cmd: { op: 'click', index: 3 },
            expect: { status: 0, model: todo([{ ...t1, done: true }, t2, t3], 4) },
        },
        {
            cmd: { op: 'click', index: 7 },
            expect: {
                status: 0,
                model: todo([{ ...t1, done: true }, t2, { ...t3, done: true }], 4),
            },
        },
        {
            cmd: { op: 'show' },
            expect: {
                status: 0,
                model: todo([{ ...t1, done: true }, t2, { ...t3, done: true }], 4),
            },
        },
        {
            cmd: { op: 'click', index: 2 },
            expect: { status: 0, model: todo([t2], 4), screen: todoScreen([t2]) },
        },
        // Rejections keep the model, and the host stays usable.
        { cmd: clearDone, expect: { status: 3, message: 'nothing is done', model: todo([t2], 4) } },
        {
            cmd: todoAdd(''),
            expect: { status: 3, message: 'title is empty', model: todo([t2], 4) },
        },
        {
            cmd: rename(2, ''),
            expect: { status: 3, message: 'title is empty', model: todo([t2], 4) },
        },
        { cmd: rename(9, 'x'), expect: { status: 3, message: 'no task 9', model: todo([t2], 4) } },
        { cmd: toggle(1), expect: { status: 3, message: 'no task 1', model: todo([t2], 4) } },
        { cmd: remove(1), expect: { status: 3, message: 'no task 1', model: todo([t2], 4) } },
        { cmd: rename(2, 'né'), expect: { status: 0, model: todo([task(2, 'né')], 4) } },
        {
            cmd: todoAdd('five'),
            expect: { status: 0, model: todo(kept, 5), screen: todoScreen(kept) },
        },
        {
            cmd: { op: 'click', index: 4 },
            expect: { status: 0, model: todo([task(4, 'five')], 5) },
        },
        { cmd: remove(4), expect: { status: 0, model: todo([], 5) } },
        // The boundary's validation of a message: tag, arity, payload type, number kind, object shape.
        {
            cmd: { op: 'send', msg: { tag: 'Bogus' } },
            expect: { status: 2, message: 'platformStep parameter 1: unknown case "Bogus"' },
        },
        {
            cmd: { op: 'send', msg: { tag: 'Add', items: [] } },
            expect: {
                status: 2,
                message: 'platformStep parameter 1.Add: expected 1 payload item(s), got 0',
            },
        },
        {
            cmd: { op: 'send', msg: { tag: 'ClearDone', items: ['x'] } },
            expect: {
                status: 2,
                message:
                    'platformStep parameter 1.ClearDone: a case without a payload must omit items',
            },
        },
        {
            cmd: { op: 'send', msg: { tag: 'Add', items: [5] } },
            expect: {
                status: 2,
                message: 'platformStep parameter 1.Add.items[0]: expected a string',
            },
        },
        {
            cmd: { op: 'send', msg: { tag: 'Toggle', items: [1.5] } },
            expect: {
                status: 2,
                message: 'platformStep parameter 1.Toggle.items[0]: expected a safe integer',
            },
        },
        {
            cmd: { op: 'send', msg: 'ClearDone' },
            expect: { status: 2, message: 'platformStep parameter 1: expected an object' },
        },
        { cmd: { op: 'click', index: 5 }, expect: { status: -3, message: 'no action 5' } },
        { cmd: { op: 'show' }, expect: { status: 0, model: todo([], 5), screen: todoScreen([]) } },
        // A longer list: twelve tasks (identities 5 to 16), every other one finished, then cleared.
        ...Array.from({ length: 12 }, (_, i) => ({
            cmd: todoAdd(`job ${i}`),
            expect: { status: 0 },
        })),
        ...[5, 7, 9, 11, 13, 15].map((id) => ({ cmd: toggle(id), expect: { status: 0 } })),
        {
            cmd: clearDone,
            expect: {
                status: 0,
                model: todo(
                    [6, 8, 10, 12, 14, 16].map((id) => task(id, `job ${id - 5}`)),
                    17,
                ),
            },
        },
        { cmd: { op: 'show' }, expect: { status: 0 } },
    ],
};

export const scripts: readonly Script[] = [counterScript, formScript, fatalScript, todoScript];
