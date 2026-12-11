// The browser module a page (or a headless test) imports. It holds the current model as the program's
// own value, calls the program's entries (`platformStart`, `platformStep`, and `platformSave` and
// `platformLoad` for persistence and the trace) and exposes the view through a DOM-free renderer
// (vdom.ts). `mount` (dom.ts) puts that tree into a real element; it is type-checked here and not
// executed by any test.
//
// `App.command` takes the same JSON commands as the terminal host's standard input (see
// host/ts-node/driver.ts) and returns the same `Frame`, so one command script drives both hosts
// and their traces can be compared. `createApp()` is the trace form (every entry also saves the model
// and fills the frame); `createApp({trace: false})` is the form a page uses, where an entry costs the
// program call alone.
import * as program from '../../laminar_generated/program.js';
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
    type Msg,
    type Program,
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
export type { Action, Frame, Msg, ViewNode, VNode };

export type Command =
    | { op: 'start' }
    | { op: 'show' }
    | { op: 'restore'; snapshot: string }
    | { op: 'restoreModel'; model: unknown }
    | { op: 'send'; msg: Msg }
    | { op: 'click'; index: number };

/** The same for a `ModelInput` object (the generated JSON form), for restoring a model that was saved as JSON. */
export const encodeModelInput = (
    model: unknown,
): { ok: boolean; bytes?: Uint8Array; errors?: unknown[] } =>
    encodeModel(model) as { ok: boolean; bytes?: Uint8Array; errors?: unknown[] };

/** The model-holding loop of `view.ts`, with the browser's renderers on top. */
export class App {
    readonly #loop: Loop;

    constructor(options: { trace?: boolean } = {}) {
        this.#loop = new Loop(program as unknown as Program, {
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
    model(): unknown {
        return this.#loop.model();
    }

    view(): ViewNode | undefined {
        return this.#loop.view();
    }

    actions(): Action[] {
        return this.#loop.actions();
    }

    /** The current view as the DOM-free tree and as HTML. */
    virtual(): VNode | undefined {
        const view = this.#loop.view();
        return view === undefined ? undefined : toVirtual(view);
    }

    html(): string {
        const tree = this.virtual();
        return tree === undefined ? '' : toHtml(tree);
    }

    start(): Frame {
        return this.#loop.start();
    }

    /** Load saved snapshot bytes (`platformLoad`). */
    restore(bytes: Uint8Array, op = 'restore'): Frame {
        return this.#loop.restore(bytes, op);
    }

    /** Send a message value, as the one a button in the view holds. */
    send(msg: Msg): Frame {
        return this.#loop.send(msg);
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
