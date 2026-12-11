// The embedding host for the ts-node adapter: an event loop that turns timers, queue messages and
// signals into entries of the program's exported wrappers. The Go host (host/go/main.go) speaks
// exactly the same protocol; the Readme documents it.
//
// One thread, one module: entries run one at a time and to completion (the generated wrappers
// answer an overlapping entry with `LifecycleError`), so this adapter does not opt in to concurrent
// entries and `-workers n` for n > 1 is a usage error. A handler cannot be interrupted, so shutdown
// is observed between entries; inside one, only a handler that calls `Worker.shutdown` itself can
// see `Worker.cancelled` become true. Nothing here is a sandbox: hosts are trusted foreign code.
import {
    LifecycleError,
    platformMessage,
    platformSignal,
    platformTimer,
} from '../../laminar_generated/program.js';
import {
    beginShutdown,
    enqueueMessage,
    enqueueSignal,
    esc,
    say,
    setNow,
    state,
    unesc,
    type Event,
} from './host.js';

declare const process: {
    argv: readonly string[];
    stdout: { write(text: string): void };
    stderr: { write(text: string): void };
    exitCode: number;
    on(signal: string, handler: () => void): void;
    off(signal: string, handler: () => void): void;
    stdin: {
        setEncoding(encoding: string): void;
        on(event: 'data', handler: (chunk: string) => void): void;
        on(event: 'end', handler: () => void): void;
        pause(): void;
        destroy(): void;
    };
};
declare function setInterval(handler: () => void, ms: number): unknown;
declare function clearInterval(timer: unknown): void;

const MAX_ATTEMPTS = 3;
type Reply = { status: number; note: string };

let entries = 0;

/** One entry. A reply is data; anything thrown is an unexpected failure of this entry only. */
function deliver(ev: Event): void {
    entries++;
    let outcome = 'ack';
    let note = '';
    try {
        let reply: Reply;
        if (ev.kind === 'message')
            reply = platformMessage({
                topic: ev.name,
                body: ev.body,
                id: ev.num,
                attempt: ev.attempt,
            }) as Reply;
        else if (ev.kind === 'timer')
            reply = platformTimer({ name: ev.name, due: ev.due, now: state.now }) as Reply;
        else reply = platformSignal({ name: ev.name, id: ev.num }) as Reply;
        outcome = ['ack', 'retry', 'reject', 'closed'][reply.status] ?? 'closed';
        note = reply.note;
    } catch (error) {
        // A trap, a host exception or a lifecycle error: the entry ends without cleanup. This
        // adapter's module stays usable (one flag, released in a `finally`); the event is dead.
        outcome = 'fatal';
        const text =
            error instanceof LifecycleError
                ? `lifecycle: ${error.message}`
                : error instanceof Error
                  ? error.message
                  : String(error);
        process.stderr.write(`fatal: ${ev.id} ${ev.name}: ${text}\n`);
    }
    say(`done ${ev.id} ${ev.kind} ${esc(ev.name)} ${outcome}${note ? ` ${esc(note)}` : ''}`);
    let dead = '';
    if (outcome === 'retry') {
        if (ev.kind === 'message' && ev.attempt < MAX_ATTEMPTS) {
            ev.attempt++;
            state.ready.push(ev);
        } else dead = ev.kind === 'message' ? 'retries-exhausted' : 'not-retryable';
    } else if (outcome === 'reject') dead = 'rejected';
    else if (outcome === 'fatal') dead = 'fatal';
    else if (outcome === 'closed') state.unfinished.push(ev);
    if (dead) {
        state.dead.push(ev.id);
        say(`dead ${ev.id} ${esc(ev.name)} ${dead}`);
    }
    state.delivered++;
}

/** Delivers ready events, in order, until none is left or shutdown has begun. */
function drain(): void {
    while (!state.closing && state.ready.length > 0) deliver(state.ready.shift()!);
}

function report(): void {
    const pendingMessages = state.ready.filter((ev) => ev.kind === 'message');
    const pendingTicks = state.ready.filter((ev) => ev.kind === 'timer');
    const pendingSignals = state.ready.filter((ev) => ev.kind === 'signal');
    const pendingTimers = [...state.timers.values()].sort((a, b) => a.due - b.due || a.seq - b.seq);
    say(
        `shutdown: delivered=${state.delivered} abandoned=0 dead=${state.dead.length} pending-messages=${pendingMessages.length} pending-ticks=${pendingTicks.length} pending-timers=${pendingTimers.length} pending-signals=${pendingSignals.length} unfinished=${state.unfinished.length}`,
    );
    say(`instances: n/a (one module, ${entries} entries)`);
    for (const ev of pendingMessages) say(`pending message ${ev.id} ${esc(ev.name)}`);
    for (const ev of pendingTicks) say(`pending tick ${ev.id} ${esc(ev.name)}`);
    for (const entry of pendingTimers) say(`pending timer ${esc(entry.name)} due=${entry.due}`);
    for (const ev of pendingSignals) say(`pending signal ${ev.id} ${esc(ev.name)}`);
    for (const ev of state.unfinished) say(`unfinished ${ev.id} ${esc(ev.name)}`);
}

function usage(message: string): void {
    process.stderr.write(
        `${message}\nusage: worker-queue [-workers 1] [-clock virtual|real] [-auto] [-grace duration]\n`,
    );
    process.exitCode = 64;
}

function main(): void {
    const args = process.argv.slice(2);
    let clock = 'virtual';
    let auto = false;
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (arg === '-auto') auto = true;
        else if (arg === '-clock') clock = args[++i] ?? '';
        else if (arg === '-grace') i++; // accepted for parity: nothing here can be abandoned
        else if (arg === '-workers') {
            const n = Number(args[++i]);
            if (!Number.isInteger(n) || n < 1) return usage('-workers needs a positive integer');
            if (n > 1)
                return usage(
                    'the ts-node adapter does not run entries concurrently: one thread, one module, and an overlapping entry is a LifecycleError (use -workers 1)',
                );
        } else return usage(`unknown argument ${arg}`);
    }
    if (clock !== 'virtual' && clock !== 'real') return usage(`unknown clock ${clock}`);

    let finished = false;
    let ticker: unknown;
    const onHup = () => step(() => enqueueSignal('HUP'));
    const onUsr2 = () => step(() => enqueueSignal('USR2'));
    const onStop = () => step(() => beginShutdown('signal'));
    const finish = () => {
        if (finished) return;
        finished = true;
        beginShutdown('input');
        if (ticker !== undefined) clearInterval(ticker);
        process.off('SIGHUP', onHup);
        process.off('SIGUSR2', onUsr2);
        process.off('SIGINT', onStop);
        process.off('SIGTERM', onStop);
        // Stop reading and let the process end even if the writer keeps its end open: a shutdown
        // by signal or command must not wait for end of input.
        process.stdin.pause();
        process.stdin.destroy();
        report();
    };
    /** Runs one thing that may add events, then delivers if `-auto`, then stops if shutdown began. */
    function step(action: () => void): void {
        if (finished) return;
        action();
        if (auto) drain();
        if (state.closing) finish();
    }

    // The nested-entry hook (`!reenter on`): a handler that logs `reenter` makes the host try to
    // enter the program again from inside the hosted operation. The generated guard refuses.
    state.onLine = (text) => {
        if (text !== 'reenter' || !state.reenter) return;
        try {
            platformMessage({ topic: 'nested', body: '', id: 0, attempt: 1 });
            say('nested entry=ok destroy=none');
        } catch (error) {
            say(
                `nested entry=${error instanceof LifecycleError ? 'lifecycle' : 'error'} destroy=none`,
            );
        }
    };

    const command = (raw: string): void => {
        const line = unesc(raw);
        const space = line.indexOf(' ');
        const verb = space < 0 ? line : line.slice(0, space);
        const rest = space < 0 ? '' : line.slice(space + 1);
        step(() => {
            switch (verb) {
                case 'push': {
                    const cut = rest.indexOf(' ');
                    const topic = cut < 0 ? rest : rest.slice(0, cut);
                    if (topic === '') say('error empty topic');
                    else enqueueMessage(topic, cut < 0 ? '' : rest.slice(cut + 1), 'queued');
                    break;
                }
                case 'advance': {
                    const ms = Number(rest.trim());
                    if (rest.trim() === '' || !Number.isInteger(ms) || ms < 0)
                        say('error advance needs a number of milliseconds');
                    else {
                        const fired = setNow(state.now + ms);
                        say(`now ${state.now} fired ${fired}`);
                    }
                    break;
                }
                case 'signal':
                    if (rest === '') say('error signal needs a name');
                    else enqueueSignal(rest);
                    break;
                case 'drain':
                    drain();
                    if (!state.closing) say(`drained delivered=${state.delivered}`);
                    break;
                case 'status':
                case '!status':
                    say(
                        `status ready=${state.ready.length} timers=${state.timers.size} inflight=0 now=${state.now} dead=${state.dead.length}`,
                    );
                    break;
                case 'shutdown':
                case '!stop':
                    beginShutdown(verb === '!stop' ? 'stop' : 'command');
                    break;
                case '!reenter':
                    state.reenter = rest === 'on';
                    say(`reenter ${rest}`);
                    break;
                case '!latch':
                case '!hold':
                case '!release':
                case '!poke':
                    say(`error ${verb} needs concurrent entries (this adapter has one thread)`);
                    break;
                default:
                    say(`error unknown command ${esc(verb)}`);
            }
        });
    };

    process.on('SIGHUP', onHup);
    process.on('SIGUSR2', onUsr2);
    process.on('SIGINT', onStop);
    process.on('SIGTERM', onStop);
    if (clock === 'real') {
        const started = Date.now();
        ticker = setInterval(() => step(() => void setNow(Date.now() - started)), 2);
    }
    say(`ready workers=1 clock=${clock} auto=${auto}`);

    let pending = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => {
        pending += chunk;
        let newline = pending.indexOf('\n');
        while (newline >= 0 && !finished) {
            const line = pending.slice(0, newline);
            pending = pending.slice(newline + 1);
            command(line);
            newline = pending.indexOf('\n');
        }
    });
    process.stdin.on('end', () => {
        if (!finished && pending !== '' && !state.closing) command(pending);
        finish();
    });
}

try {
    main();
} catch (error) {
    process.stderr.write(`fatal: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 70;
}
