/**
 * A running host and the channel to its control thread. The program has the terminal, or
 * whatever the harness was given as its input and output.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { constants } from 'node:os';
import type { Duplex } from 'node:stream';
import { sleep } from './watch.ts';

/** How long a program that is told to end may take. */
const graceMs = 2000;

export type HotLoad = { kind: 'loaded' } | { kind: 'failed'; message: string } | { kind: 'exited' };

/** The status that a shell gives to a process that a signal ended. */
export const signalStatus = (signal: NodeJS.Signals): number => 128 + constants.signals[signal];

export class HotChild {
    /** The status of the program once it has ended. */
    status: number | undefined;
    /** Resolves when the program has ended, and rejects if it could not be started. */
    readonly ended: Promise<void>;
    private readonly process: ChildProcess;
    private readonly channel: Duplex;
    /** The load that has no answer yet. There is one at a time. */
    private waiting: { version: number; answer: (reply: HotLoad) => void } | undefined;

    constructor(
        command: string,
        args: readonly string[],
        directory: string,
        /** False if the program has no handlers for signals, whatever its process shows. */
        private readonly handlesSignals = true,
    ) {
        this.process = spawn(command, [...args], {
            cwd: directory,
            stdio: ['inherit', 'inherit', 'inherit', 'pipe'],
            env: { ...process.env, LAMINAR_HOT_FD: '3' },
        });
        this.ended = new Promise((resolve, reject) => {
            this.process.on('error', (error) => {
                this.status = 127;
                reject(error);
            });
            this.process.on('exit', (code, signal) => {
                this.status = code ?? (signal ? signalStatus(signal) : 1);
                this.waiting?.answer({ kind: 'exited' });
                resolve();
            });
        });
        this.channel = this.process.stdio[3] as Duplex;
        // It breaks when the program ends, which `ended` reports.
        this.channel.on('error', () => {});
        this.readReplies();
    }

    /** Has the program load the module and use it from its next call on. */
    load(version: number, path: string): Promise<HotLoad> {
        if (this.status !== undefined) return Promise.resolve({ kind: 'exited' });
        return new Promise((answer) => {
            this.waiting = { version, answer };
            this.channel.write(`load ${version} ${path}\n`);
        });
    }

    signal(signal: NodeJS.Signals): void {
        if (this.status === undefined) this.process.kill(signal);
    }

    /** Ends the program, also if it is stopped. */
    async terminate(): Promise<void> {
        // While it is stopped the signal waits, so the program does nothing in between.
        this.signal('SIGTERM');
        this.signal('SIGCONT');
        await Promise.race([this.ended, sleep(graceMs)]);
        this.signal('SIGKILL');
        await this.ended;
    }

    /** Whether the program does something of its own on SIGINT. Assumed where it is unknown. */
    handlesInterrupt(): boolean {
        if (!this.handlesSignals) return false;
        try {
            const status = readFileSync(`/proc/${this.process.pid}/status`, 'utf8');
            const masks = [...status.matchAll(/^Sig(?:Ign|Cgt):\s*([0-9a-f]+)$/gm)];
            const bit = 1n << BigInt(constants.signals.SIGINT - 1);
            return masks.some(([, mask]) => (BigInt(`0x${mask}`) & bit) !== 0n);
        } catch {
            return true;
        }
    }

    private readReplies(): void {
        let rest = '';
        this.channel.setEncoding('utf8');
        this.channel.on('data', (chunk: string) => {
            const lines = (rest + chunk).split('\n');
            rest = lines.pop()!;
            lines.forEach((line) => this.reply(line));
        });
    }

    private reply(line: string): void {
        const [, status, version, message] = /^(loaded|failed) (\d+) ?(.*)$/.exec(line) ?? [];
        if (!this.waiting || Number(version) !== this.waiting.version) return;
        const { answer } = this.waiting;
        this.waiting = undefined;
        answer(status === 'loaded' ? { kind: 'loaded' } : { kind: 'failed', message: message! });
    }
}
