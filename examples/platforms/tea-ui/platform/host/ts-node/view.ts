// Host-side helpers shared by the terminal host and the browser host. This file is byte for byte the
// same in `host/ts-node` and `host/ts-browser` (the assembler does not follow symlinks and a manifest
// has no shared root, so the copy is pinned by a test). It is pure: no DOM, no Node API.
//
// A host sees three things per entry, all plain data (the `Driver.Step` record):
//   * a snapshot, the canonical `Schema.Input` bytes of the model;
//   * a view, the JSON string `Render.view` wrote (see platform/Render.lm);
//   * a status and message.
// `Frame` is those three in the form a host keeps and a test compares.

export type ViewNode =
    | { t: 'text'; s: string }
    | { t: 'column' | 'row'; c: ViewNode[] }
    | { t: 'button'; s: string; m: string }
    | { t: 'checkbox'; s: string; v: boolean; m: string }
    | { t: 'error'; s: string };

/** An interactive leaf, in document order; `message` is the hex of the canonical `Msg` bytes. */
export type Action = {
    kind: 'button' | 'checkbox';
    label: string;
    message: string;
    checked?: boolean;
};

/** The `Driver.Step` record as the generated program returns it. */
export type Step = {
    readonly status: number;
    readonly model: { readonly items: readonly unknown[] };
    readonly view: string;
    readonly message: string;
};

/**
 * One entry's outcome. `snapshot` is hex (empty when the entry produced none), `model` is that
 * snapshot decoded to the generated `ModelInput` form (integers as decimal text, an option as
 * `{tag: 'None'}` or `{tag: 'Some', value}`), `view` is the program's own JSON text.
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
    if (text.length % 2 !== 0 || /[^0-9a-f]/.test(text)) throw new Error(`not lower-case hex: ${text}`);
    const out = new Uint8Array(text.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(2 * i, 2 * i + 2), 16);
    return out;
}

/** The bytes of a `Vector(U8)` the program returned. */
export function bytesOf(vector: { readonly items: readonly unknown[] }): Uint8Array {
    return Uint8Array.from(vector.items as readonly number[]);
}

export function parseView(text: string): ViewNode {
    return JSON.parse(text) as ViewNode;
}

/** Buttons and checkboxes in document order: the numbering `click` uses on every host. */
export function actions(node: ViewNode, out: Action[] = []): Action[] {
    switch (node.t) {
        case 'column':
        case 'row':
            for (const child of node.c) actions(child, out);
            break;
        case 'button':
            out.push({ kind: 'button', label: node.s, message: node.m });
            break;
        case 'checkbox':
            out.push({ kind: 'checkbox', label: node.s, message: node.m, checked: node.v });
            break;
        default:
            break;
    }
    return out;
}

/** UTF-8 (the Node profile has no text-decoder type). */
function utf8(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; ) {
        const b = bytes[i++]!;
        const extra = b < 0x80 ? 0 : b >= 0xc2 && b < 0xe0 ? 1 : b >= 0xe0 && b < 0xf0 ? 2 : b >= 0xf0 && b < 0xf5 ? 3 : -1;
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
 * cross-check the program's writer.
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

/** Turn the program's step into a frame. A snapshot that cannot be decoded is a host failure. */
export function frameOf(op: string, step: Step, shape?: Shape): Frame {
    const snapshot = bytesOf(step.model);
    return {
        op,
        status: step.status,
        message: step.message,
        snapshot: toHex(snapshot),
        model: snapshot.length === 0 ? null : decodeSnapshot(snapshot, shape),
        view: step.view,
    };
}
