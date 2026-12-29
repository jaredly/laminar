/**
 * `laminar attach <socket>`: the terminal of a REPL whose program uses its own terminal
 * (`./socket.ts`). Ctrl-D leaves the program running, and a later attach returns to it.
 */
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { continuationPrompt, replCellBuffer } from '../../src/repl-input.ts';
import {
    encodeMessage,
    messageReader,
    type ReplClientMessage,
    type ReplServerMessage,
} from './protocol.ts';

const quote = (text: string): string =>
    /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;

/** A shell command that attaches to `path` from any directory, with this same CLI. */
export const attachCommand = (path: string): string =>
    [process.execPath, fileURLToPath(new URL('../laminar.ts', import.meta.url)), 'attach', path]
        .map(quote)
        .join(' ');

/** Attach this terminal, or piped lines, to a running program. Returns the process status. */
export function runReplClient(path: string): Promise<number> {
    return new Promise((resolve) => {
        const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
        const socket = connect(path);
        const send = (message: ReplClientMessage): void => {
            if (socket.writable) socket.write(encodeMessage(message));
        };
        let status = 0;
        let farewell = 'disconnected';
        let asking = false;
        let done = false;

        socket.on('error', (error) => {
            status = 1;
            farewell = `cannot attach to ${path}: ${error.message}`;
        });

        socket.on('connect', () => {
            const terminal = createInterface({
                input: process.stdin,
                output: process.stdout,
                terminal: interactive,
                prompt: 'hot> ',
            });
            const prompt = (): void => {
                if (interactive) terminal.prompt(true);
            };
            /** Print above the prompt, keeping whatever is half typed. */
            const print = (stream: NodeJS.WriteStream, text: string): void => {
                if (interactive) process.stdout.write('\r\x1b[J');
                stream.write(text);
                prompt();
            };

            /** A cell is sent once it is complete, as one message. */
            const cell = replCellBuffer();
            terminal.on('line', (text) => {
                if (asking) {
                    send({ kind: 'answer', text });
                    asking = false;
                } else {
                    const complete = cell.push(text);
                    if (complete !== undefined) send({ kind: 'line', text: complete });
                }
                terminal.setPrompt(cell.pending ? continuationPrompt : 'hot> ');
                prompt();
            });
            terminal.on('SIGINT', () => terminal.close());
            terminal.on('close', () => {
                if (done) return;
                const rest = cell.flush();
                if (rest !== undefined) send({ kind: 'line', text: rest });
                farewell = 'detached; the program is still running';
                // Piped input ends at once: stay for the output of the lines it held.
                if (interactive) socket.end();
                else send({ kind: 'detach' });
            });

            socket.on(
                'data',
                messageReader((line) => {
                    const message = JSON.parse(line) as ReplServerMessage;
                    if (message.kind === 'output') print(process.stdout, message.text);
                    else if (message.kind === 'error') print(process.stderr, message.text);
                    else if (message.kind === 'ask') {
                        asking = true;
                        terminal.setPrompt(message.text);
                        if (interactive) print(process.stdout, '');
                        else process.stdout.write(`${message.text}\n`);
                    } else if (message.kind === 'refused') {
                        status = 1;
                        farewell = message.message;
                    } else farewell = 'the program ended';
                }),
            );
            socket.on('close', () => {
                done = true;
                terminal.close();
            });
            if (interactive)
                process.stdout.write('attached; :help lists commands, Ctrl-D detaches\n');
            prompt();
        });

        socket.on('close', () => {
            if (interactive) process.stdout.write('\r\x1b[J');
            process.stderr.write(`${farewell}\n`);
            resolve(status);
        });
    });
}
