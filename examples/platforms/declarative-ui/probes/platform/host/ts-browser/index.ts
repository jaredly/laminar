import type { LmHostOperations } from './laminar_generated/bindings.js';
import { createProgram } from './laminar_generated/program.js';

type Event = Awaited<ReturnType<LmHostOperations['browserNextEvent']>>;

export function createProbe(direct: boolean) {
    const events: Event[] = [{ tag: 'Start', items: [direct] }];
    const frames: number[] = [];
    const renderedAt: number[] = [];
    const trace: (readonly [string, number])[] = [];
    let waiting: ((event: Event) => void) | undefined;
    let aborts = 0;
    const operations: LmHostOperations = {
        browserPresent(tree) {
            frames.push(tree.items[0]);
            renderedAt.push(performance.now());
            return null;
        },
        browserTrace(kind, id) {
            trace.push([kind, id]);
            return null;
        },
        async browserNextEvent(signal) {
            signal.throwIfAborted();
            const next = events.shift();
            if (next) return next;
            return new Promise<Event>((resolve, reject) => {
                const abort = () => {
                    waiting = undefined;
                    aborts++;
                    reject(signal.reason);
                };
                waiting = (event) => {
                    waiting = undefined;
                    signal.removeEventListener('abort', abort);
                    resolve(event);
                };
                signal.addEventListener('abort', abort, { once: true });
            });
        },
    };
    const program = createProgram(operations);
    function send(event: Event) {
        if (waiting) waiting(event);
        else events.push(event);
    }
    return {
        frames,
        renderedAt,
        trace,
        run: () => program.platformRun(),
        click: (row: number, ms: number, hold = false) =>
            send({ tag: 'Click', items: [row, ms, hold] }),
        remove: (row: number) => send({ tag: 'Remove', items: [row] }),
        unmount: () => send({ tag: 'Unmount', items: [] }),
        pendingRead: () => waiting !== undefined,
        aborts: () => aborts,
    };
}
