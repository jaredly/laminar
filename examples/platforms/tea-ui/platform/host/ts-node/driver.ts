// The terminal host for the ts-node adapter. It holds the current model as snapshot bytes, calls
// the program's three entries (`platformStart`, `platformRestore`, `platformStep`) and renders the
// view as text. The browser host (host/ts-browser) is the same loop over a DOM-free renderer; both
// produce one `Frame` per command, which is what the conformance test compares.
//
// Usage: node driver.js [trace|screen] [--state <file>]
//
// Commands are read from standard input, one JSON object per line (Node has no synchronous line
// reader, so standard input is read whole before the first command):
//
//   {"op":"start"}                          the model `init` returns
//   {"op":"send","msg":<Msg>}               one message, in the generated `MsgInput` form
//   {"op":"click","index":<n>}              the n-th button or checkbox of the current view (1-based)
//   {"op":"show"}                           render the current snapshot again (a restore of itself)
//   {"op":"restore","snapshot":"<hex>"}     restore saved snapshot bytes
//   {"op":"restoreModel","model":<Model>}   restore a model given as JSON (validated by the schema)
//   {"op":"sendBytes","message":"<hex>"}    a message as raw canonical bytes (for invalid input)
//   {"op":"corrupt","snapshot":"<hex>"}     a step whose current snapshot is replaced by these bytes
//
// `trace` prints each outcome as one JSON line (a `Frame`); `screen` prints the rendered view and,
// for a rejected or invalid entry, the reason. With `--state <file>` the host loads the file's
// snapshot at start-up (a `resume` frame) and rewrites it after every entry that produced one:
// the model survives the process.
import { LifecycleError, Vector, platformRestore, platformStart, platformStep } from '../../laminar_generated/program.js';
import { descriptor, encodeInput as encodeModel } from '../../laminar_generated/schema/model.js';
import { encodeInput as encodeMessage } from '../../laminar_generated/schema/msg.js';
import {
    actions,
    bytesOf,
    frameOf,
    fromHex,
    parseView,
    type Action,
    type Frame,
    type Step,
    type ViewNode,
} from './view.js';

declare const process: {
    argv: readonly string[];
    stdout: { write(text: string): void };
    stderr: { write(text: string): void };
    exitCode: number;
    getBuiltinModule(name: string): unknown;
};

type Fs = {
    readFileSync(path: string | number, encoding: string): string;
    existsSync(path: string): boolean;
    writeFileSync(path: string, text: string): void;
};
const fs = process.getBuiltinModule('node:fs') as Fs;

const vector = (bytes: Uint8Array): Vector<number> => new Vector(Array.from(bytes));

/** The view as terminal lines: a column is a block, a row is one line, `[n]` numbers the actions. */
export function renderText(view: ViewNode): string[] {
    let next = 0;
    const lines = (node: ViewNode): string[] => {
        switch (node.t) {
            case 'text':
                return node.s.split('\n');
            case 'column':
                return node.c.flatMap(lines);
            case 'row':
                return [node.c.map((child) => lines(child).join(' ')).join('  ')];
            case 'button':
                return [`[${++next}] ${node.s}`];
            case 'checkbox':
                return [`[${++next}] [${node.v ? 'x' : ' '}] ${node.s}`];
            case 'error':
                return [`! ${node.s}`];
        }
    };
    return lines(view);
}

const STATUS = ['ok', 'invalid snapshot', 'invalid message', 'rejected', 'cannot save', 'internal error'];

class Session {
    snapshot: Uint8Array | undefined;
    view: ViewNode | undefined;
    viewText = '';

    private run(op: string, step: () => Step): Frame {
        try {
            const result = step();
            const frame = frameOf(op, result, descriptor);
            // Status 0 and 3 carry a snapshot (3 is the one it was given); anything else leaves the
            // host where it was.
            if (frame.status === 0 || frame.status === 3) {
                this.snapshot = bytesOf(result.model);
                this.view = parseView(result.view);
                this.viewText = result.view;
            }
            return frame;
        } catch (error) {
            if (error instanceof LifecycleError) throw error;
            // An unexpected failure ends the entry without cleanup; the module stays usable and the
            // host keeps the snapshot it had.
            process.stderr.write(`fatal: ${error instanceof Error ? error.message : String(error)}\n`);
            return { op, status: -1, message: 'fatal', snapshot: '', model: null, view: '' };
        }
    }

    start(): Frame {
        return this.run('start', () => platformStart() as Step);
    }

    restore(bytes: Uint8Array, op = 'restore'): Frame {
        return this.run(op, () => platformRestore(vector(bytes)) as Step);
    }

    send(message: Uint8Array, op: string, from = this.snapshot): Frame {
        if (from === undefined) return { op, status: -2, message: 'no model: start first', snapshot: '', model: null, view: '' };
        return this.run(op, () => platformStep(vector(from), vector(message)) as Step);
    }

    actions(): Action[] {
        return this.view === undefined ? [] : actions(this.view);
    }
}

const out = (text: string): void => process.stdout.write(`${text}\n`);

function command(session: Session, line: string): Frame {
    const c = JSON.parse(line) as Record<string, any>;
    switch (c.op) {
        case 'start':
            return session.start();
        case 'show':
            return session.snapshot === undefined
                ? { op: 'show', status: -2, message: 'no model: start first', snapshot: '', model: null, view: '' }
                : session.restore(session.snapshot, 'show');
        case 'restore':
            return session.restore(fromHex(c.snapshot));
        case 'restoreModel': {
            const encoded = encodeModel(c.model) as { ok: boolean; bytes?: Uint8Array; errors?: { code: string; path: string[] }[] };
            if (!encoded.ok)
                return { op: 'restoreModel', status: 1, message: (encoded.errors ?? []).map((e) => `${e.code}:${e.path.join('.')}`).join('|'), snapshot: '', model: null, view: '' };
            return session.restore(encoded.bytes!, 'restoreModel');
        }
        case 'send': {
            const encoded = encodeMessage(c.msg) as { ok: boolean; bytes?: Uint8Array; errors?: { code: string; path: string[] }[] };
            if (!encoded.ok)
                return { op: 'send', status: 2, message: (encoded.errors ?? []).map((e) => `${e.code}:${e.path.join('.')}`).join('|'), snapshot: '', model: null, view: '' };
            return session.send(encoded.bytes!, 'send');
        }
        case 'click': {
            const action = session.actions()[Number(c.index) - 1];
            if (action === undefined)
                return { op: 'click', status: -3, message: `no action ${String(c.index)}`, snapshot: '', model: null, view: '' };
            return session.send(fromHex(action.message), 'click');
        }
        case 'sendBytes':
            return session.send(fromHex(c.message), 'sendBytes');
        case 'corrupt':
            return session.send(fromHex(c.message ?? ''), 'corrupt', fromHex(c.snapshot));
        default:
            return { op: String(c.op), status: -4, message: `unknown command ${String(c.op)}`, snapshot: '', model: null, view: '' };
    }
}

function main(): void {
    const args = process.argv.slice(2);
    const mode = args[0] === 'screen' ? 'screen' : 'trace';
    const stateAt = args.indexOf('--state');
    const statePath = stateAt >= 0 ? args[stateAt + 1] : undefined;
    const session = new Session();
    const show = (frame: Frame): void => {
        if (mode === 'trace') out(JSON.stringify(frame));
        else {
            if (frame.status === 0 || frame.status === 3) for (const l of renderText(parseView(frame.view))) out(l);
            if (frame.status !== 0) out(`${frame.status < 0 ? 'error' : STATUS[frame.status]}: ${frame.message}`);
            out('');
        }
        if (statePath !== undefined && frame.status === 0 && frame.snapshot !== '') fs.writeFileSync(statePath, frame.snapshot);
    };
    if (statePath !== undefined) {
        // Resume from the saved snapshot, or start fresh.
        show(
            fs.existsSync(statePath)
                ? session.restore(fromHex(fs.readFileSync(statePath, 'utf8').trim()), 'resume')
                : session.start(),
        );
    }
    const input = fs.readFileSync(0, 'utf8');
    for (const line of input.split('\n')) if (line.trim() !== '') show(command(session, line));
}

try {
    main();
} catch (error) {
    process.stderr.write(`fatal: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 70;
}
