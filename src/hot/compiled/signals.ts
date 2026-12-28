/** What the harness does with signals: the program decides what they mean, and it ends first. */
import type { HotChild } from './child.ts';
import { terminalInterrupts } from './terminal.ts';

const endings = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/**
 * Keeps the harness alive when it is told to end, and tells the program instead. Ctrl-C at a
 * terminal reaches both processes, so then SIGINT is passed on only if it does no harm: a
 * program that does not handle it has ended already, unless only the harness got the signal.
 */
export class HotSignals {
    /** The last signal that told the harness to end. */
    received: NodeJS.Signals | undefined;
    /** The running program, once there is one. */
    child: HotChild | undefined;
    /** Aborts when a signal arrives, for what waits for an answer. */
    private controller = new AbortController();
    private readonly listeners = endings.map((signal) => [signal, () => this.on(signal)] as const);

    constructor() {
        for (const [signal, listener] of this.listeners) process.on(signal, listener);
    }

    get aborted(): AbortSignal {
        return this.controller.signal;
    }

    /** Forgets a signal that the program has not ended for. */
    clear(): void {
        if (!this.received) return;
        this.received = undefined;
        this.controller = new AbortController();
    }

    close(): void {
        for (const [signal, listener] of this.listeners) process.off(signal, listener);
    }

    private on(signal: NodeJS.Signals): void {
        this.received = signal;
        const delivered =
            signal === 'SIGINT' && this.child?.handlesInterrupt() && terminalInterrupts();
        if (!delivered) this.child?.signal(signal);
        this.controller.abort();
    }
}
