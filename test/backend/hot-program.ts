/** A program built for hot reload, driven over its input, its output and its control channel. */
import { spawn } from 'node:child_process';
import type { Duplex } from 'node:stream';

/** The lines of a stream, one at a time. */
function lines(stream: NodeJS.ReadableStream): () => Promise<string> {
    const ready: string[] = [];
    const waiting: ((line: string) => void)[] = [];
    let rest = '';
    stream.on('data', (chunk) => {
        const parts = (rest + chunk).split('\n');
        rest = parts.pop()!;
        for (const line of parts) (waiting.shift() ?? ((l) => ready.push(l)))(line);
    });
    return () =>
        ready.length ? Promise.resolve(ready.shift()!) : new Promise((r) => waiting.push(r));
}

/**
 * Starts a program that writes a line `?` whenever it begins to wait for input. Until then an
 * answer says little about where the program is: it may still be about to call a function again,
 * and a load at that moment would decide which version it calls.
 */
export function startHotProgram(host: string) {
    const child = spawn(host, {
        stdio: ['pipe', 'pipe', 'inherit', 'pipe'],
        env: { ...process.env, LAMINAR_HOT_FD: '3' },
    });
    const channel = child.stdio[3] as Duplex;
    const output = lines(child.stdout!);
    const replies = lines(channel);
    const exited = new Promise<number | null>((r) => child.on('exit', r));
    const waits = async () => {
        const answer: string[] = [];
        for (let line; (line = await output()) !== '?';) answer.push(line);
        return answer.join('\n');
    };
    return {
        reply: replies,
        load(version: number, path: string) {
            channel.write(`load ${version} ${path}\n`);
            return replies();
        },
        /** Waits until the program waits, and gives what it wrote before. */
        waits,
        /** Gives the program a line, and gives its answer once it waits again. */
        say(line: string) {
            child.stdin!.write(`${line}\n`);
            return waits();
        },
        /** Gives the program a line after which it does not wait, and gives its answer. */
        last(line: string) {
            child.stdin!.write(`${line}\n`);
            return output();
        },
        end: () => child.stdin!.end('\n'),
        disconnect: () => channel.destroy(),
        exited,
    };
}
