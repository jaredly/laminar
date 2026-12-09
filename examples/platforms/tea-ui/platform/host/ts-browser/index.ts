// The browser module a page (or a headless test) imports. It holds the current model as snapshot
// bytes, calls the program's three entries (`platformStart`, `platformRestore`, `platformStep`) and
// exposes the view through a DOM-free renderer (vdom.ts). `mount` (dom.ts) puts that tree into a
// real element; it is type-checked here and not executed by any test.
//
// `App.command` takes the same JSON commands as the terminal host's standard input (see
// host/ts-node/driver.ts) and returns the same `Frame`, so one command script drives both hosts
// and their traces can be compared.
import {
    LifecycleError,
    Vector,
    platformRestore,
    platformStart,
    platformStep,
} from '../../laminar_generated/program.js';
import { descriptor, encodeInput as encodeModel } from '../../laminar_generated/schema/model.js';
import { encodeInput as encodeMessage } from '../../laminar_generated/schema/msg.js';
import { toHtml, toVirtual, findAction, type VNode } from './vdom.js';
import {
    actions,
    bytesOf,
    decodeSnapshot,
    frameOf,
    fromHex,
    parseView,
    toHex,
    type Action,
    type Frame,
    type Step,
    type ViewNode,
} from './view.js';

export { mount } from './dom.js';
export { descriptor, actions, decodeSnapshot, findAction, fromHex, parseView, toHex, toHtml, toVirtual };
export type { Action, Frame, ViewNode, VNode };

export type Command =
    | { op: 'start' }
    | { op: 'show' }
    | { op: 'restore'; snapshot: string }
    | { op: 'restoreModel'; model: unknown }
    | { op: 'send'; msg: unknown }
    | { op: 'sendBytes'; message: string }
    | { op: 'click'; index: number }
    | { op: 'corrupt'; snapshot: string; message?: string };

type Encoded =
    | { ok: true; bytes: Uint8Array }
    | { ok: false; errors: readonly { code: string; path: readonly string[] }[] };

const vector = (bytes: Uint8Array): Vector<number> => new Vector(Array.from(bytes));
const errorText = (e: Extract<Encoded, { ok: false }>): string =>
    e.errors.map((x) => `${x.code}:${x.path.join('.')}`).join('|');
const failure = (op: string, status: number, message: string): Frame => ({
    op,
    status,
    message,
    snapshot: '',
    model: null,
    view: '',
});

/** Validate a plain `MsgInput` object with the generated codec and encode its canonical bytes. */
export const encodeMsg = (msg: unknown): Encoded => encodeMessage(msg) as Encoded;
/** The same for a `ModelInput` object, for restoring a model that was saved as JSON. */
export const encodeModelInput = (model: unknown): Encoded => encodeModel(model) as Encoded;

/**
 * The model-holding loop. Entries are sequential; the generated module is reusable after a
 * completed entry, a rejected message and a failed decode, and the host keeps the snapshot it had
 * after anything unexpected.
 */
export class App {
    #snapshot: Uint8Array | undefined;
    #view: ViewNode | undefined;

    /** The current snapshot, or undefined before the first successful entry. */
    snapshot(): Uint8Array | undefined {
        return this.#snapshot;
    }

    view(): ViewNode | undefined {
        return this.#view;
    }

    actions(): Action[] {
        return this.#view === undefined ? [] : actions(this.#view);
    }

    /** The current view as the DOM-free tree and as HTML. */
    virtual(): VNode | undefined {
        return this.#view === undefined ? undefined : toVirtual(this.#view);
    }

    html(): string {
        const tree = this.virtual();
        return tree === undefined ? '' : toHtml(tree);
    }

    #run(op: string, step: () => Step): Frame {
        try {
            const result = step();
            const frame = frameOf(op, result, descriptor);
            if (frame.status === 0 || frame.status === 3) {
                this.#snapshot = bytesOf(result.model);
                this.#view = parseView(result.view);
            }
            return frame;
        } catch (error) {
            if (error instanceof LifecycleError) throw error;
            return failure(op, -1, 'fatal');
        }
    }

    start(): Frame {
        return this.#run('start', () => platformStart() as Step);
    }

    restore(bytes: Uint8Array, op = 'restore'): Frame {
        return this.#run(op, () => platformRestore(vector(bytes)) as Step);
    }

    /** Send raw canonical message bytes; `from` overrides the snapshot (a test hook). */
    sendBytes(message: Uint8Array, op = 'sendBytes', from = this.#snapshot): Frame {
        if (from === undefined) return failure(op, -2, 'no model: start first');
        return this.#run(op, () => platformStep(vector(from), vector(message)) as Step);
    }

    send(msg: unknown): Frame {
        const encoded = encodeMsg(msg);
        return encoded.ok ? this.sendBytes(encoded.bytes, 'send') : failure('send', 2, errorText(encoded));
    }

    click(index: number): Frame {
        const action = this.actions()[index - 1];
        return action === undefined
            ? failure('click', -3, `no action ${index}`)
            : this.sendBytes(fromHex(action.message), 'click');
    }

    command(command: Command): Frame {
        switch (command.op) {
            case 'start':
                return this.start();
            case 'show':
                return this.#snapshot === undefined
                    ? failure('show', -2, 'no model: start first')
                    : this.restore(this.#snapshot, 'show');
            case 'restore':
                return this.restore(fromHex(command.snapshot));
            case 'restoreModel': {
                const encoded = encodeModelInput(command.model);
                return encoded.ok ? this.restore(encoded.bytes, 'restoreModel') : failure('restoreModel', 1, errorText(encoded));
            }
            case 'send':
                return this.send(command.msg);
            case 'sendBytes':
                return this.sendBytes(fromHex(command.message));
            case 'click':
                return this.click(command.index);
            case 'corrupt':
                return this.sendBytes(fromHex(command.message ?? ''), 'corrupt', fromHex(command.snapshot));
            default:
                return failure(String((command as { op: string }).op), -4, `unknown command ${String((command as { op: string }).op)}`);
        }
    }
}

export function createApp(): App {
    return new App();
}
