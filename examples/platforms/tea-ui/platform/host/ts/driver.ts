// The terminal host for the ts-node adapter. It builds the generated program with `createProgram({})`
// (tea-ui has no hosted operation), holds the current model as the program's own value, calls the program's entries (`platformStart`, `platformStep`, and the persistence
// entries `platformSave` and `platformLoad` for the trace) and renders the view as text. The browser
// host (host/ts-browser) is the same loop over a DOM-free renderer; both produce one `Frame` per
// command, which is what the conformance test compares.
//
// Usage: node driver.js [trace|screen] [--state <file>]
//
// Commands are read from standard input, one JSON object per line (Node has no synchronous line
// reader, so standard input is read whole before the first command):
//
//   {"op":"start"}                          the model `init` returns
//   {"op":"send","msg":<Msg>}               one message, as plain JSON (`{"tag":"Add","items":["milk"]}`;
//                                           `Int` is a JSON number); it is checked and built into the
//                                           program's own `Msg` once, by `values.host.Msg.fromHost`
//   {"op":"click","index":<n>}              the n-th button or checkbox of the current view (1-based);
//                                           the message is the one the view holds
//   {"op":"show"}                           the current model and view again
//   {"op":"restore","snapshot":"<hex>"}     load saved snapshot bytes (`platformLoad`)
//   {"op":"restoreModel","model":<Model>}   load a model given as JSON in the generated `ModelInput` form
//
// `trace` prints each outcome as one JSON line (a `Frame`, whose snapshot comes from `platformSave`);
// `screen` prints the rendered view and, for a rejected or invalid entry, the reason. With
// `--state <file>` the host loads the file's snapshot at start-up (a `resume` frame) and rewrites it
// after every entry that produced one: the model survives the process.
import { LmList } from '../../laminar_generated/bindings.js';
import { createProgram } from '../../laminar_generated/program.js';
import { descriptor, encodeInput as encodeModel } from '../../laminar_generated/schema/model.js';
import { Loop, fromHex, type Frame, type ViewNode } from './view.js';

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

/** The view as terminal lines: a column is a block, a row is one line, `[n]` numbers the actions. */
export function renderText(view: ViewNode): string[] {
    let next = 0;
    const lines = (node: ViewNode): string[] => {
        switch (node.tag) {
            case 'Text':
                return node.items[0].split('\n');
            case 'Column': {
                const block: string[] = [];
                for (const child of LmList.iterate(node.items[0])) block.push(...lines(child));
                return block;
            }
            case 'Row': {
                const cells: string[] = [];
                for (const child of LmList.iterate(node.items[0]))
                    cells.push(lines(child).join(' '));
                return [cells.join('  ')];
            }
            case 'Button':
                return [`[${++next}] ${node.items[0]}`];
            case 'Checkbox':
                return [`[${++next}] [${node.items[1] ? 'x' : ' '}] ${node.items[0]}`];
        }
    };
    return lines(view);
}

const STATUS = [
    'ok',
    'invalid snapshot',
    'invalid message',
    'rejected',
    'cannot save',
    'internal error',
];

const out = (text: string): void => process.stdout.write(`${text}\n`);

function main(): void {
    const args = process.argv.slice(2);
    const mode = args[0] === 'screen' ? 'screen' : 'trace';
    const stateAt = args.indexOf('--state');
    const statePath = stateAt >= 0 ? args[stateAt + 1] : undefined;
    const session = new Loop(createProgram({}), {
        descriptor,
        encodeModel,
        trace: true,
        // An unexpected failure ends the entry; the module stays usable and the host keeps its model.
        onFatal: (error) =>
            process.stderr.write(
                `fatal: ${error instanceof Error ? error.message : String(error)}\n`,
            ),
    });
    const show = (frame: Frame): void => {
        if (mode === 'trace') out(JSON.stringify(frame));
        else {
            const view = session.view();
            if ((frame.status === 0 || frame.status === 3) && view !== undefined)
                for (const l of renderText(view)) out(l);
            if (frame.status !== 0)
                out(`${frame.status < 0 ? 'error' : STATUS[frame.status]}: ${frame.message}`);
            out('');
        }
        if (statePath !== undefined && frame.status === 0 && frame.snapshot !== '')
            fs.writeFileSync(statePath, frame.snapshot);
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
    for (const line of input.split('\n'))
        if (line.trim() !== '') show(session.command(JSON.parse(line)));
}

try {
    main();
} catch (error) {
    process.stderr.write(`fatal: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 70;
}
