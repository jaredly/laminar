// Host-side code shared by the terminal host and the browser host. This file is byte for byte the
// same in `host/ts-node` and `host/ts-browser` (the assembler does not follow symlinks and a manifest
// has no shared root, so the copy is pinned by a test). It is pure: no DOM, no Node API.
//
// The adapters select the reference interface (ABI 3): the program's values cross unchanged. A host
// builds one program with `createProgram({})` (tea-ui declares no hosted operation) and calls its
// entries, which take and return the program's own runtime values, never copies:
//
//   platformStart()              -> Step           the model `init` returns, and its view
//   platformStep(model, msg)     -> Step           `update`, then the new view
//   platformSave(model)          -> Saved          the model as snapshot bytes (persistence)
//   platformLoad(bytes)          -> Step           a model from snapshot bytes, and its view
//   platformView(model)          -> Step           the view of a model the host holds (no `update`)
//
// A `Step` is `{status, model, view, message}`. `model` is the application's `Model` exactly as the
// program holds it (the host keeps it and hands it back; it never looks inside), `view` is the `Node`
// tree, read in place: a `Column` holds a list of cells (`LmList`), a button or checkbox holds the
// very `Msg` object the program built, and a click passes that object straight back to
// `platformStep`. `Loop` is the model-holding loop both hosts run. Snapshot bytes appear only in the
// persistence entries (copied out or in with `copyToUint8Array` / `copyFromUint8Array`, the file
// transport) and in `Frame`s (the dev trace). The trace and the JSON commands materialize on purpose
// (`values.host`); neither is the live path.
//
// The generated declarations name the application's types by their source names: `Model` and `Msg`
// are required by the platform contract and `Node` is the platform's own view type.
import {
    LmList,
    type LmProgram,
    type Model as ModelValue,
    type Msg as MsgValue,
    type MsgHost,
    type Node as NodeValue,
} from '../../laminar_generated/bindings.js';
import { LifecycleError } from '../../laminar_generated/program.js';

/** An application message: the program's own `Msg` value, as a constructor or a view built it. */
export type Msg = MsgValue;

/** The same message as a plain object (`{tag: 'Add', items: ['milk']}`), the form a JSON command uses. */
export type HostMsg = MsgHost;

/** The application's `Model`, as the program holds it. */
export type Model = ModelValue;

/** The view tree the program returns (`Node(Msg)`), read in place. */
export type ViewNode = NodeValue;

/** An interactive leaf, in document order; `message` is the `Msg` value the program put in the view. */
export type Action = {
    kind: 'button' | 'checkbox';
    label: string;
    message: Msg;
    checked?: boolean;
};

/** The generated program instance a host calls (`createProgram({})`). */
export type Program = LmProgram;

/** The `Step` record as the generated program returns it. */
export type Step = ReturnType<Program['platformStart']>;

/** Materialize one message as a plain object (`program.values.host.Msg.toHost`), for text and traces. */
export type MessageText = (msg: Msg) => unknown;

/**
 * One entry's outcome in the form a host keeps and a test compares. `snapshot` is hex of the saved
 * model (empty when the entry produced none), `model` is that snapshot decoded to the generated
 * `ModelInput` form (integers as decimal text, an option as `{tag: 'None'}` or `{tag: 'Some', value}`)
 * and `view` is the view as deterministic JSON text (`viewText`).
 */
export type Frame = {
    op: string;
    status: number;
    message: string;
    snapshot: string;
    model: unknown;
    view: string;
};

const DIGITS = '0123456789abcdef';

export function toHex(bytes: ArrayLike<number>): string {
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += DIGITS[bytes[i]! >> 4]! + DIGITS[bytes[i]! & 15]!;
    return out;
}

export function fromHex(text: string): Uint8Array {
    if (text.length % 2 !== 0 || /[^0-9a-f]/.test(text))
        throw new Error(`not lower-case hex: ${text}`);
    const out = new Uint8Array(text.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(2 * i, 2 * i + 2), 16);
    return out;
}

/** Buttons and checkboxes in document order: the numbering `click` uses on every host. */
export function actions(node: ViewNode, out: Action[] = []): Action[] {
    switch (node.tag) {
        case 'Column':
        case 'Row':
            for (const child of LmList.iterate(node.items[0])) actions(child, out);
            break;
        case 'Button':
            out.push({ kind: 'button', label: node.items[0], message: node.items[1] });
            break;
        case 'Checkbox':
            out.push({
                kind: 'checkbox',
                label: node.items[0],
                message: node.items[2],
                checked: node.items[1],
            });
            break;
        case 'Text':
            break;
    }
    return out;
}

/** A value as JSON text: a bigint (a `U64`) is written as its decimal digits in a string. */
export function jsonText(value: unknown): string {
    return JSON.stringify(value, (_key, item) =>
        typeof item === 'bigint' ? item.toString() : item,
    );
}

/**
 * The view as deterministic JSON text, for the trace and for comparing views as strings:
 * `{"t":"text","s":..}`, `column` and `row` with `c`, `button` with `s` and `m`, `checkbox` with `s`, `v`
 * and `m`, where `m` is the message as a plain object (`messageText` materializes one). Fixed key
 * order, no whitespace. This walks and copies the whole tree: the trace, never the live path.
 */
export function viewText(node: ViewNode, messageText: MessageText): string {
    const children = (cells: LmList<ViewNode>): unknown[] => {
        const out: unknown[] = [];
        for (const child of LmList.iterate(cells)) out.push(plain(child));
        return out;
    };
    const plain = (one: ViewNode): unknown => {
        switch (one.tag) {
            case 'Text':
                return { t: 'text', s: one.items[0] };
            case 'Column':
                return { t: 'column', c: children(one.items[0]) };
            case 'Row':
                return { t: 'row', c: children(one.items[0]) };
            case 'Button':
                return { t: 'button', s: one.items[0], m: messageText(one.items[1]) };
            case 'Checkbox':
                return {
                    t: 'checkbox',
                    s: one.items[0],
                    v: one.items[1],
                    m: messageText(one.items[2]),
                };
        }
    };
    return jsonText(plain(node));
}

/** UTF-8 (the Node profile has no text-decoder type). */
function utf8(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length;) {
        const b = bytes[i++]!;
        const extra =
            b < 0x80
                ? 0
                : b >= 0xc2 && b < 0xe0
                  ? 1
                  : b >= 0xe0 && b < 0xf0
                    ? 2
                    : b >= 0xf0 && b < 0xf5
                      ? 3
                      : -1;
        if (extra < 0 || i + extra > bytes.length) throw new Error('invalid UTF-8 in a snapshot');
        let code = extra === 0 ? b : b & (0x3f >> extra);
        for (let k = 0; k < extra; k++) {
            const next = bytes[i++]!;
            if ((next & 0xc0) !== 0x80) throw new Error('invalid UTF-8 in a snapshot');
            code = (code << 6) | (next & 0x3f);
        }
        out += String.fromCodePoint(code);
    }
    return out;
}

/** The part of the generated `descriptor` this file reads: scalar names, record fields, options, list items, union cases. */
export type Shape = {
    kind: string;
    name?: string;
    fields?: readonly { key: string; shape: Shape }[];
    inner?: Shape;
    item?: Shape;
    cases?: readonly { name: string; payload?: readonly Shape[] }[];
};

/**
 * Decode canonical snapshot bytes into the generated `ModelInput` form (tags 1 through 10). The encoding is
 * self-describing (tags give the structure), but the generated form writes `U8` and `U32` as JS
 * numbers where the bytes carry decimal text, so the generated `descriptor` is consulted for those.
 * The generated `encodeInput` takes the result back to the same bytes, which is how the tests
 * cross-check the program's writer. Used for the dev trace only.
 */
export function decodeSnapshot(bytes: Uint8Array, shape?: Shape): unknown {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 0;
    const u32 = (): number => {
        const value = view.getUint32(at, true);
        at += 4;
        return value;
    };
    const text = (): string => {
        const length = u32();
        const value = utf8(bytes.subarray(at, at + length));
        at += length;
        return value;
    };
    const value = (shape?: Shape): unknown => {
        const tag = bytes[at++];
        switch (tag) {
            case 1:
                return bytes[at++] === 1;
            case 2:
            case 6:
                return text();
            case 3: {
                const digits = text();
                return shape?.kind === 'scalar' && (shape.name === 'U8' || shape.name === 'U32')
                    ? Number(digits)
                    : digits;
            }
            case 4: {
                const number = view.getFloat64(at, true);
                at += 8;
                return number;
            }
            case 5: {
                const entries = u32();
                const record: Record<string, unknown> = {};
                for (let i = 0; i < entries; i++) {
                    const key = text();
                    record[key] = value(shape?.fields?.find((field) => field.key === key)?.shape);
                }
                return record;
            }
            case 7:
                return { tag: 'None' };
            case 8:
                return { tag: 'Some', value: value(shape?.inner) };
            case 9: {
                const count = u32();
                const items: unknown[] = [];
                for (let i = 0; i < count; i++) items.push(value(shape?.item));
                return items;
            }
            case 10: {
                // A union case: the name, then its positional payload. The generated form has no
                // `items` for a case without values.
                const name = text();
                const count = u32();
                const payload = shape?.cases?.find((one) => one.name === name)?.payload;
                const items: unknown[] = [];
                for (let i = 0; i < count; i++) items.push(value(payload?.[i]));
                return count === 0 ? { tag: name } : { tag: name, items };
            }
            default:
                throw new Error(`unknown snapshot tag ${String(tag)} at ${at - 1}`);
        }
    };
    const result = value(shape);
    if (at !== bytes.length) throw new Error('trailing snapshot bytes');
    return result;
}

const failure = (op: string, status: number, message: string): Frame => ({
    op,
    status,
    message,
    snapshot: '',
    model: null,
    view: '',
});

/** What a host supplies besides the program. */
export type LoopOptions = {
    /** The generated `descriptor` of `Model` (decodes snapshots for frames). */
    descriptor?: Shape;
    /** The generated `encodeInput` of `Model`, for the `restoreModel` command. */
    encodeModel?: (model: unknown) => unknown;
    /**
     * Fill a frame's `snapshot`, `model` and `view` (a `platformSave` and a decode per entry). On for the
     * terminal host and the tests. Off, an entry costs the program call alone and a frame has only
     * `status` and `message`. A model that cannot be saved is then not noticed.
     */
    trace: boolean;
    /** Called with an unexpected failure (a trap, a host exception) before the entry reports `fatal`. */
    onFatal?: (error: unknown) => void;
};

type Encoded = {
    ok: boolean;
    bytes?: Uint8Array;
    errors?: readonly { code: string; path: readonly string[] }[];
};

/**
 * The model-holding loop. Entries are sequential; the program instance is reusable after a completed
 * entry, a rejected message, a refused message and a failed load, and the host keeps the model it had
 * after anything unexpected. The model and the view are held as the program's own values; a message
 * (the one a click selected, or one built with a generated constructor) goes back as the same
 * object. Nothing is copied, encoded or validated on that path.
 */
export class Loop {
    readonly #program: Program;
    readonly #options: LoopOptions;
    #model: Model | undefined;
    #held = false;
    #view: ViewNode | undefined;
    #snapshot: Uint8Array | undefined;

    constructor(program: Program, options: LoopOptions) {
        this.#program = program;
        this.#options = options;
    }

    /** The current model (the program's value), or undefined before the first successful entry. */
    model(): Model | undefined {
        return this.#held ? this.#model : undefined;
    }

    view(): ViewNode | undefined {
        return this.#view;
    }

    /** The saved bytes of the current model (trace only). */
    snapshot(): Uint8Array | undefined {
        return this.#snapshot;
    }

    actions(): Action[] {
        return this.#view === undefined ? [] : actions(this.#view);
    }

    /** One message as a plain object (explicit materialization, for text and traces). */
    messageText(): MessageText {
        return this.#program.values.host.Msg.toHost;
    }

    #frame(op: string, result: Step): Frame {
        if (!this.#options.trace) {
            this.#adopt(result, undefined);
            return {
                op,
                status: result.status,
                message: result.message,
                snapshot: '',
                model: null,
                view: '',
            };
        }
        // The dev trace shows the saved model. A model the persistence entry cannot save (a `Float` that
        // is infinite or not a number) ends the entry with the save status and the host keeps what it had.
        // The bytes are the program's byte vector, copied out once for the file or the trace.
        const saved = this.#program.platformSave(result.model);
        if (saved.status !== 0) return failure(op, saved.status, saved.message);
        const bytes = this.#program.values.copyToUint8Array(saved.bytes);
        this.#adopt(result, bytes);
        return {
            op,
            status: result.status,
            message: result.message,
            snapshot: toHex(bytes),
            model: decodeSnapshot(bytes, this.#options.descriptor),
            view: viewText(result.view, this.messageText()),
        };
    }

    #adopt(result: Step, bytes: Uint8Array | undefined): void {
        this.#model = result.model;
        this.#held = true;
        this.#view = result.view;
        this.#snapshot = bytes;
    }

    #run(op: string, step: () => Step): Frame {
        try {
            const result = step();
            // 0 is ok and 3 a rejection (the model it was given); anything else (a bad snapshot) leaves
            // the host where it was.
            if (result.status !== 0 && result.status !== 3)
                return failure(op, result.status, result.message);
            return this.#frame(op, result);
        } catch (error) {
            return this.#unexpected(op, error);
        }
    }

    /** An unexpected failure ends the entry without cleanup; the program stays usable and the host keeps the model it had. */
    #unexpected(op: string, error: unknown): Frame {
        if (error instanceof LifecycleError) throw error;
        this.#options.onFatal?.(error);
        return failure(op, -1, 'fatal');
    }

    start(): Frame {
        return this.#run('start', () => this.#program.platformStart());
    }

    /** Restore saved snapshot bytes (`platformLoad`): the bytes are copied into a byte vector, once. */
    restore(bytes: Uint8Array, op = 'restore'): Frame {
        return this.#run(op, () =>
            this.#program.platformLoad(this.#program.values.copyFromUint8Array(bytes)),
        );
    }

    /** Send a message value to the program with the model the host holds. The message goes in as is. */
    send(msg: Msg, op = 'send'): Frame {
        if (!this.#held) return failure(op, -2, 'no model: start first');
        const model = this.#model!;
        return this.#run(op, () => this.#program.platformStep(model, msg));
    }

    /**
     * Send a message given as plain data (a JSON command): `fromHost` checks it and builds the
     * program's own `Msg`. A message that is not a valid `Msg` is refused here (status 2) and the program
     * never runs. This is new host input, so it is converted once; a message from the view is not.
     */
    sendHost(msg: unknown, op = 'send'): Frame {
        if (!this.#held) return failure(op, -2, 'no model: start first');
        let built: Msg;
        try {
            built = this.#program.values.host.Msg.fromHost(msg as HostMsg);
        } catch (error) {
            if (isInvalidValue(error)) return failure(op, 2, error.message);
            return this.#unexpected(op, error);
        }
        return this.send(built, op);
    }

    click(index: number): Frame {
        const action = this.actions()[index - 1];
        return action === undefined
            ? failure('click', -3, `no action ${index}`)
            : this.send(action.message, 'click');
    }

    /**
     * Renders the current model again with `platformView`, for a new `view` (a code swap). It is neither a
     * message nor a command: the model, the snapshot and the trace are kept. Nothing happens before the
     * first entry. An exception from the program propagates to the caller.
     */
    refresh(): void {
        if (!this.#held) return;
        this.#view = this.#program.platformView(this.#model!).view;
    }

    /** The current model and view again, without calling the program. */
    show(): Frame {
        if (!this.#held) return failure('show', -2, 'no model: start first');
        return this.#frame('show', {
            status: 0,
            model: this.#model!,
            view: this.#view!,
            message: '',
        });
    }

    /** One command in the JSON form the terminal host reads from standard input. */
    command(command: Record<string, any>): Frame {
        switch (command.op) {
            case 'start':
                return this.start();
            case 'show':
                return this.show();
            case 'restore':
                return this.restore(fromHex(command.snapshot));
            case 'restoreModel': {
                const encoded = this.#options.encodeModel?.(command.model) as Encoded | undefined;
                if (encoded === undefined)
                    return failure('restoreModel', -4, 'restoreModel needs a generated encoder');
                if (!encoded.ok)
                    return failure(
                        'restoreModel',
                        1,
                        (encoded.errors ?? [])
                            .map((e) => `${e.code}:${e.path.join('.')}`)
                            .join('|'),
                    );
                return this.restore(encoded.bytes!, 'restoreModel');
            }
            case 'send':
                return this.sendHost(command.msg);
            case 'click':
                return this.click(Number(command.index));
            default:
                return failure(String(command.op), -4, `unknown command ${String(command.op)}`);
        }
    }
}

/** A refusal by `fromHost` of a message that is not a valid `Msg`: the program never ran. */
function isInvalidValue(error: unknown): error is Error {
    return error instanceof Error && (error as { code?: unknown }).code === 'invalid-value';
}
