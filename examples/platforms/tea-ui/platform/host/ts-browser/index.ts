// The browser module a page (or a headless test) imports. It builds the generated program with
// `createProgram({})` (tea-ui has no hosted operation), holds the current model as the program's own
// value, calls the program's entries (`platformStart`, `platformStep`, and `platformSave` and
// `platformLoad` for persistence and the trace) and exposes the view through a DOM-free renderer
// (vdom.ts). `mount` (dom.ts) puts that tree into a real element, and repaints it when `laminar dev`
// swaps in new code; the Chromium tests in test/dev/browser.test.ts drive it.
//
// `App.command` takes the same JSON commands as the terminal host's standard input (see
// host/ts-node/driver.ts) and returns the same `Frame`, so one command script drives both hosts
// and their traces can be compared. `createApp()` is the trace form (every entry also saves the model
// and fills the frame); `createApp({trace: false})` is the form a page uses, where an entry costs the
// program call alone.
import { Msg as msgs, Node as nodes } from '../../laminar_generated/bindings.js';
import { createProgram } from '../../laminar_generated/program.js';
import { descriptor, encodeInput as encodeModel } from '../../laminar_generated/schema/model.js';
import { toHtml, toVirtual, findAction, type VNode } from './vdom.js';
import {
    Loop,
    actions,
    decodeSnapshot,
    fromHex,
    toHex,
    viewText,
    type Action,
    type Frame,
    type HostMsg,
    type Model,
    type Msg,
    type ViewNode,
} from './view.js';

export { mount } from './dom.js';
export {
    descriptor,
    actions,
    decodeSnapshot,
    findAction,
    fromHex,
    toHex,
    toHtml,
    toVirtual,
    viewText,
};
/** The generated constructors for `Msg` and `Node` values: a host builds a message with `msgs.Add('milk')`. */
export { msgs, nodes };
export type { Action, Frame, HostMsg, Model, Msg, ViewNode, VNode };

export type Command =
    | { op: 'start' }
    | { op: 'show' }
    | { op: 'restore'; snapshot: string }
    | { op: 'restoreModel'; model: unknown }
    | { op: 'send'; msg: HostMsg }
    | { op: 'click'; index: number };

/** The same for a `ModelInput` object (the generated JSON form), for restoring a model that was saved as JSON. */
export const encodeModelInput = (
    model: unknown,
): { ok: boolean; bytes?: Uint8Array; errors?: unknown[] } =>
    encodeModel(model) as { ok: boolean; bytes?: Uint8Array; errors?: unknown[] };

/** The model-holding loop of `view.ts`, with the browser's renderers on top. */
export class App {
    readonly #loop: Loop;
    readonly #program = createProgram({});

    constructor(options: { trace?: boolean } = {}) {
        this.#loop = new Loop(this.#program, {
            descriptor,
            encodeModel,
            trace: options.trace ?? true,
        });
    }

    /** The saved bytes of the current model (trace form only). */
    snapshot(): Uint8Array | undefined {
        return this.#loop.snapshot();
    }

    /** The current model, the program's own value. */
    model(): Model | undefined {
        return this.#loop.model();
    }

    view(): ViewNode | undefined {
        return this.#loop.view();
    }

    actions(): Action[] {
        return this.#loop.actions();
    }

    /**
     * The current view as the DOM-free tree. By default each action also carries `data-message`, its
     * message as JSON text (materialized, for inspection); `{messageText: false}` is the live form
     * `mount` uses, where a message is only the object the view holds.
     */
    virtual(options: { messageText?: boolean } = {}): VNode | undefined {
        const view = this.#loop.view();
        return view === undefined
            ? undefined
            : toVirtual(view, options.messageText === false ? undefined : this.#loop.messageText());
    }

    html(): string {
        const tree = this.virtual();
        return tree === undefined ? '' : toHtml(tree);
    }

    start(): Frame {
        return this.#loop.start();
    }

    /**
     * Starts from `saved`, the text `savedText` gave before a reload, when it loads as a model; otherwise
     * from `init`. Text that is not hex, or that is not a valid snapshot, is not an error here.
     */
    startFrom(saved: string | undefined): Frame {
        const bytes = saved === undefined ? undefined : hexOrUndefined(saved);
        if (bytes !== undefined) {
            const frame = this.#loop.restore(bytes);
            if (frame.status === 0) return frame;
        }
        return this.#loop.start();
    }

    /**
     * The current model as hex text, for `startFrom` after a reload. Undefined before the first entry, and
     * when the model cannot be saved (`platformSave` status 4).
     */
    savedText(): string | undefined {
        const model = this.model();
        if (model === undefined) return undefined;
        const saved = this.#program.platformSave(model);
        if (saved.status !== 0) return undefined;
        return toHex(this.#program.values.copyToUint8Array(saved.bytes));
    }

    /** Load saved snapshot bytes (`platformLoad`). */
    restore(bytes: Uint8Array, op = 'restore'): Frame {
        return this.#loop.restore(bytes, op);
    }

    /**
     * Renders the current model again with the program's `platformView`: a repaint after a code swap. It
     * sends no message and leaves the model as it is. Does nothing before the first entry.
     */
    refresh(): void {
        this.#loop.refresh();
    }

    /** Send a message value, as the one a button in the view holds or a generated constructor builds. */
    send(msg: Msg): Frame {
        return this.#loop.send(msg);
    }

    /** Send a message given as plain data (`{tag: 'Add', items: ['milk']}`): checked, then built once. */
    sendHost(msg: unknown): Frame {
        return this.#loop.sendHost(msg);
    }

    /** Click the n-th action (1-based): it sends the message the view holds for it. */
    click(index: number): Frame {
        return this.#loop.click(index);
    }

    command(command: Command): Frame {
        return this.#loop.command(command);
    }
}

export function createApp(options: { trace?: boolean } = {}): App {
    return new App(options);
}

/** The bytes of hex text, or undefined if it is not hex. */
function hexOrUndefined(text: string): Uint8Array | undefined {
    try {
        return fromHex(text);
    } catch {
        return undefined;
    }
}
