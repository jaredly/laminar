/**
 * Asks a question at the terminal of a program that is stopped. The program may have the
 * terminal in a mode of its own, which it gets back, and what was typed for it must not be
 * taken for the answer. Shell commands do this, as Node cannot set or restore a mode exactly.
 */
import { spawn, spawnSync } from 'node:child_process';
import { isatty } from 'node:tty';

/** Resolves to whether the answer is yes. An abort means no. */
export type HotConfirm = (question: string, aborted: AbortSignal) => Promise<boolean>;

export type HotTerminal = {
    confirm: HotConfirm;
    /** Puts the terminal in the mode it was in when this was opened. */
    reset(): void;
};

/** What `stty` says of the terminal, or nothing without one. */
function readMode(option: '-g' | '-a'): string | undefined {
    const run = spawnSync('sh', ['-c', `stty ${option} </dev/tty`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
    });
    return run.status === 0 ? run.stdout.trim() : undefined;
}

/** The current mode in the form that `stty` takes. */
const currentMode = () => readMode('-g');

/** Whether Ctrl-C at the terminal sends SIGINT now. Then it goes to all processes there. */
export const terminalInterrupts = (): boolean => /(^|\s)isig\b/.test(readMode('-a') ?? '');

/** Setting the mode stops a process in the background, so it is not set to what it is. */
function setMode(mode: string): void {
    if (currentMode() === mode) return;
    spawnSync('sh', ['-c', 'stty "$1" </dev/tty', 'sh', mode], { stdio: 'ignore' });
}

/** Discards what is typed already, then reads one line. */
const askScript = `exec </dev/tty
stty -icanon min 0 time 0 && cat >/dev/null
stty sane
printf '%s' "$1" >/dev/tty
IFS= read -r answer && printf '%s' "$answer"`;

/** The line that is typed. A signal ends the shell, and the answer is then empty. */
function ask(question: string, aborted: AbortSignal): Promise<string> {
    return new Promise((resolve) => {
        const shell = spawn('sh', ['-c', askScript, 'sh', question], {
            stdio: ['ignore', 'pipe', 'ignore'],
        });
        const stop = () => void shell.kill();
        if (aborted.aborted) stop();
        aborted.addEventListener('abort', stop);
        let answer = '';
        shell.stdout.setEncoding('utf8').on('data', (text: string) => (answer += text));
        shell.on('error', () => resolve(''));
        shell.on('close', (code) => {
            aborted.removeEventListener('abort', stop);
            resolve(code === 0 ? answer : '');
        });
    });
}

/** The terminal, if the harness has one for both its input and its messages. */
export function openHotTerminal(): HotTerminal | undefined {
    if (!isatty(0) || !isatty(2)) return undefined;
    const initial = currentMode();
    if (initial === undefined) return undefined;
    return {
        async confirm(question, aborted) {
            const mode = currentMode();
            try {
                return /^\s*y(es)?\s*$/i.test(await ask(question, aborted));
            } finally {
                if (mode !== undefined) setMode(mode);
            }
        },
        reset: () => setMode(initial),
    };
}
