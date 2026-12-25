// Hosted operation implementations for the ts-node adapter of `worker-queue`, and the state they
// share. The Go host (host/go/main.go) implements the same operations, queue, timers, counters and
// shutdown rules; the Readme documents the protocol both speak.
//
// ts-node specifics (concurrency contract): a Node process runs one entry at a time, synchronously,
// so this adapter does not opt in to concurrent entries (`-workers n` for n > 1 is a usage error)
// and cannot interrupt a handler. `Worker.pause` answers at once, and `Worker.cancelled` can only
// become true through `Worker.shutdown` called by a handler (or between entries). The generated
// wrappers refuse an overlapping entry with `LifecycleError`.
import { LaminarThrow } from '../../laminar_generated/program.js';

declare const process: { stdout: { write(text: string): void } };

export type Event = {
    kind: 'message' | 'timer' | 'signal';
    id: string;
    num: number;
    name: string;
    body: string;
    attempt: number;
    due: number;
};
type TimerEntry = { name: string; due: number; seq: number };

export const esc = (text: string): string => text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
export const unesc = (text: string): string =>
    text.replace(/\\(n|\\)/g, (_, c: string) => (c === 'n' ? '\n' : '\\'));

/** Everything the entries share. One thread, so no lock: the mode is trivially "synchronized". */
export const state = {
    now: 0,
    msgSeq: 0,
    timerSeq: 0,
    fireSeq: 0,
    sigSeq: 0,
    ready: [] as Event[],
    timers: new Map<string, TimerEntry>(),
    stats: new Map<string, number>(),
    dead: [] as string[],
    unfinished: [] as Event[],
    delivered: 0,
    closing: false,
    shutdownWhy: '',
    reenter: false,
    /** Called with every line a handler logs, after it is written (the nested-entry hook). */
    onLine: undefined as undefined | ((text: string) => void),
};

export const say = (text: string): void => process.stdout.write(`${text}\n`);

export function beginShutdown(why: string): void {
    if (state.closing) return;
    state.closing = true;
    state.shutdownWhy = why;
    say(`shutdown requested (${why})`);
}

export function enqueueMessage(topic: string, body: string, announce: string): void {
    const num = ++state.msgSeq;
    state.ready.push({
        kind: 'message',
        id: `m${num}`,
        num,
        name: topic,
        body,
        attempt: 1,
        due: 0,
    });
    say(`${announce} m${num} ${esc(topic)}`);
}

export function enqueueSignal(name: string): void {
    const num = ++state.sigSeq;
    state.ready.push({ kind: 'signal', id: `s${num}`, num, name, body: '', attempt: 1, due: 0 });
    say(`queued s${num} ${esc(name)}`);
}

/** Moves the clock forward (never back) and the timers that are due, in (due, set order), to the ready queue. */
export function setNow(t: number): number {
    if (t > state.now) state.now = t;
    const due = [...state.timers.values()]
        .filter((entry) => entry.due <= state.now)
        .sort((a, b) => a.due - b.due || a.seq - b.seq);
    for (const entry of due) {
        state.timers.delete(entry.name);
        const num = ++state.fireSeq;
        state.ready.push({
            kind: 'timer',
            id: `t${num}`,
            num,
            name: entry.name,
            body: '',
            attempt: 1,
            due: entry.due,
        });
    }
    return due.length;
}

// ---- errors: Worker.Error = [Closed, Invalid(String), Reject(String), Retry(String)] ----------

const raise = (tag: string, ...items: unknown[]): never => {
    throw new LaminarThrow({ tag, items });
};

// ---- the hosted operations ----------------------------------------------------------------------

/** `Worker.cancelled :: () ={!Control}> Bool` */
export function workerCancelled(): boolean {
    return state.closing;
}

/** `Worker.shutdown :: () ={!Control}> ()` */
export function workerShutdown(): null {
    beginShutdown('handler');
    return null;
}

/** `Worker.pause :: (Int) ={!Control}> Bool`: one thread cannot wait, so this answers at once. */
export function workerPause(_ms: number): boolean {
    return state.closing;
}

/** `Log.line :: (String) ={!Write}> ()` */
export function logLine(text: string): null {
    say(`log ${esc(text)}`);
    state.onLine?.(text);
    return null;
}

/** `Queue.publish :: (String, String) ={Worker.Error, !Publish}> ()` */
export function queuePublish(topic: string, body: string): null {
    if (topic === '') return raise('Invalid', 'empty topic');
    if (state.closing) return raise('Closed');
    enqueueMessage(topic, body, 'published');
    return null;
}

/** `Timer.after :: (String, Int) ={Worker.Error, !Schedule}> ()` */
export function timerAfter(name: string, delay: number): null {
    if (name === '') return raise('Invalid', 'empty timer name');
    if (delay < 0) return raise('Invalid', 'negative delay');
    state.timers.set(name, { name, due: state.now + delay, seq: ++state.timerSeq });
    return null;
}

/** `Timer.cancel :: (String) ={!Schedule}> Bool` */
export function timerCancel(name: string): boolean {
    return state.timers.delete(name);
}

/** `Stats.incr :: (String) ={!Count}> Int` */
export function statsIncr(key: string): number {
    const value = (state.stats.get(key) ?? 0) + 1;
    state.stats.set(key, value);
    return value;
}

/** `Stats.get :: (String) ={!Count}> Int` */
export function statsGet(key: string): number {
    return state.stats.get(key) ?? 0;
}
