/**
 * The reference evaluator's tasks. Code that runs the program is a generator. It never calls
 * another such generator itself: it asks the scheduler to, which keeps each task's stack in an
 * array. So a task can wait in the middle of any call, resuming one costs the same at any depth,
 * and how deep a program recurses does not depend on JavaScript's stack.
 *
 * Scheduling is cooperative and deterministic: a task runs until it blocks, and tasks that
 * become ready run in that order. So the reference tries one interleaving of a program. It says
 * what that run does, not that every interleaving does the same, and it cannot find data races.
 * As in Go, the program ends when its main task returns, wherever the others are.
 *
 * The order, which other schedulers of this kind (`src/backends/ts/runtime.ts`) have to repeat:
 *
 * - A task that is started goes to the end of the ready queue, and its starter runs on.
 * - So does one whose wait is over: the other side of a channel arrived, its sleep is due, the
 *   task it waited for finished, or it was cancelled. Being woken for one reason settles the
 *   wait, so a value that has been handed over is not lost to a cancel that comes after.
 * - Waiting for a task that has finished does not wait, and neither does ending one. Of several
 *   that have, the one that finished first is taken, wherever it is in the list.
 *
 * Cancelling only marks a task. It is told, by `INTERRUPTED`, in the wait it is in or else at its
 * next one, even if that would not have had to wait, and at every one after. So one that is
 * cancelled before it starts still runs up to there, and what it was given is dealt with. A cleanup
 * is told nothing (`mask`): a task cancelled meanwhile is told at its first wait after it. Nor is
 * a send of a value that is not `Droppable` (`keeps`), which waits until the value is received.
 *
 * The scheduler is a generator too. When a task asks for host input, the whole program pauses:
 * the scheduler yields the request, and resumes that same task with the answer, so waiting does
 * not change the interleaving.
 */

/** Input only the host has, including work defined by an embedding platform. */
export type HostRequest =
    | { op: 'input' }
    | { op: 'key'; milliseconds: number }
    | { op: 'platform'; kind: string; payload?: unknown }
    /**
     * A safe point a hot session asked for: the host may apply a pending swap or run a queued
     * cell before answering. It carries no data; any answer resumes the program.
     */
    | { op: 'poll' };
/** Reply to a built-in line or key request, which can fail with a declared I/O error. */
export type HostReply = string | { kind: 'host-error'; message: string };

/** What a task asks of the scheduler. */
export type Request =
    | { op: 'enter'; run: Run<unknown> }
    /** Make a task of `run`. Resumed at once with its `Task`. */
    | { op: 'start'; run: Run<unknown> }
    /**
     * Wait for one of `tasks` to finish, and take what it gave: resumed with a `Taken`. Only their
     * one holder asks, and not again for a task that it took the result of.
     */
    | { op: 'wait'; tasks: readonly Task[] }
    /**
     * Wait until all of `tasks` have finished, or one has thrown. Resumed with the position of the
     * one that threw first, or -1. Takes nothing.
     */
    | { op: 'waitAll'; tasks: readonly Task[] }
    /**
     * Cancel `task` and wait for it to finish, unless it is detached. The one asking cannot be
     * interrupted here. Resumed with what the task gave, if nothing took it, to be dropped.
     */
    | { op: 'end'; task: Task }
    /** Enter a cleanup, or leave one. */
    | { op: 'mask'; by: 1 | -1 }
    /** An operation that may wait is about to run on the host, which knows of no tasks. */
    | { op: 'interruption' }
    /** One that `keeps` its value is never interrupted, as that would lose something linear. */
    | { op: 'send'; channel: Channel; value: unknown; keeps?: true }
    | { op: 'receive'; channel: Channel }
    | { op: 'sleep'; milliseconds: number }
    | HostRequest;

/** What a wait gives a task that is cancelled there: it is to unwind. */
export const INTERRUPTED = Symbol('interrupted');

/** Which of the tasks that were waited for had finished, by its position, and what it gave. */
export type Taken = { at: number; result: unknown };

/**
 * Code that may block. It is resumed with what its request produced: an entered call's result,
 * the value a `receive` got, or `INTERRUPTED` from any wait.
 */
export type Run<T> = Generator<Request, T, unknown>;

/** Call `run` from another `Run`, giving its result.
 * Each loop pass returns before the next enters.
 */
export function* enter<T>(run: Run<T>): Run<T> {
    return (yield { op: 'enter', run }) as T;
}

export type Task = {
    stack: Run<unknown>[];
    cancelled: boolean;
    /** How many cleanups it is in the middle of. */
    masks: number;
    /** Set while it is in a wait that can be interrupted: take it out of there. */
    leave?: () => void;
    /** Once it has finished, how many had by then, which says which of two was first. */
    finished?: number;
    /** What it gave, once it has finished and until something takes it. */
    result?: unknown;
    /** Wakes the task that waits for this one to finish. */
    tell?: () => void;
    /** Ending its lens leaves it alone. */
    detached: boolean;
};
const newTask = (run: Run<unknown>): Task => ({
    stack: [run],
    cancelled: false,
    masks: 0,
    detached: false,
});
/** Unbuffered: whichever side arrives first waits here for the other. */
export type Channel = {
    senders: { task: Task; value: unknown }[];
    receivers: Task[];
};
export const channel = (): Channel => ({ senders: [], receivers: [] });

const remove = <T>(from: T[], item: T): void => {
    from.splice(from.indexOf(item), 1);
};

/** Whether a task has finished by throwing, and nothing has taken what it threw. */
const threw = ({ result }: Task): boolean =>
    (result as { name?: string } | undefined)?.name === 'Err';

/** Stands for a task that `firstFinished` is to pass over. */
const unfinished = { finished: undefined } as Task;

/** The position of the task that finished first, or -1 if none has. */
const firstFinished = (tasks: readonly Task[]): number =>
    tasks.reduce(
        (first, { finished }, at) =>
            finished !== undefined && (first < 0 || finished < tasks[first]!.finished!)
                ? at
                : first,
        -1,
    );

/**
 * Run `main`, and the tasks it starts, until `main` returns. Each host request is yielded, and
 * the value passed to `next` answers it. Time is simulated: `sleep` costs
 * nothing, and the clock only advances when no task is ready. A task that waits for another is
 * not ready either, so a cancelled task whose cleanup never finishes counts as a deadlock.
 */
export function* schedule<T>(
    main: Run<T>,
    deadlock: () => never,
): Generator<HostRequest, T, unknown> {
    const first = newTask(main);
    const ready: { task: Task; received: unknown }[] = [{ task: first, received: undefined }];
    let sleeping: { task: Task; until: number }[] = [];
    let now = 0;
    let finished = 0;
    const wake = (task: Task, received?: unknown) => {
        task.leave = undefined;
        ready.push({ task, received });
    };
    const cancel = (task: Task) => {
        task.cancelled = true;
        if (!task.leave || task.masks) return;
        task.leave();
        wake(task, INTERRUPTED);
    };
    /** Take what `task` gave, which is then no one else's. */
    const take = (task: Task): unknown => {
        const { result } = task;
        task.result = undefined;
        return result;
    };
    for (;;) {
        const next = ready.shift();
        if (!next) {
            if (!sleeping.length) return deadlock();
            now = sleeping.reduce((soonest, s) => Math.min(soonest, s.until), Infinity);
            // Tasks due at the same moment wake in the order they went to sleep.
            for (const s of sleeping) if (s.until === now) wake(s.task);
            sleeping = sleeping.filter((s) => s.until !== now);
            continue;
        }
        const { task } = next;
        let resume = next.received;
        // Keep running this task until it has to wait or finishes.
        running: while (task.stack.length) {
            const step = task.stack[task.stack.length - 1]!.next(resume);
            resume = undefined;
            if (step.done) {
                task.stack.pop();
                resume = step.value;
                if (task.stack.length) continue;
                if (task === first) return step.value as T;
                task.finished = ++finished;
                task.result = step.value;
                task.tell?.();
                break;
            }
            const request = step.value;
            const interrupted = task.cancelled && !task.masks;
            switch (request.op) {
                case 'enter':
                    task.stack.push(request.run);
                    break;
                case 'start': {
                    const started = newTask(request.run);
                    wake(started);
                    resume = started;
                    break;
                }
                case 'mask':
                    task.masks += request.by;
                    break;
                case 'interruption':
                    if (interrupted) resume = INTERRUPTED;
                    break;
                case 'wait': {
                    const { tasks } = request;
                    const at = interrupted ? -1 : firstFinished(tasks);
                    if (interrupted) resume = INTERRUPTED;
                    else if (at >= 0) resume = { at, result: take(tasks[at]!) } satisfies Taken;
                    else {
                        const leave = () => tasks.forEach((t) => (t.tell = undefined));
                        tasks.forEach((awaited, at) => {
                            awaited.tell = () => {
                                leave();
                                wake(task, { at, result: take(awaited) } satisfies Taken);
                            };
                        });
                        task.leave = leave;
                        break running;
                    }
                    break;
                }
                case 'waitAll': {
                    const { tasks } = request;
                    if (interrupted) {
                        resume = INTERRUPTED;
                        break;
                    }
                    const failed = firstFinished(tasks.map((t) => (threw(t) ? t : unfinished)));
                    let remaining = tasks.filter((t) => t.finished === undefined).length;
                    if (failed >= 0 || !remaining) {
                        resume = failed;
                        break;
                    }
                    const leave = () => tasks.forEach((t) => (t.tell = undefined));
                    tasks.forEach((awaited, at) => {
                        if (awaited.finished !== undefined) return;
                        awaited.tell = () => {
                            const failed = threw(awaited);
                            if (!failed && --remaining > 0) return;
                            leave();
                            wake(task, failed ? at : -1);
                        };
                    });
                    task.leave = leave;
                    break running;
                }
                case 'end': {
                    const ended = request.task;
                    if (ended.detached) break;
                    if (ended.finished) {
                        resume = take(ended);
                        break;
                    }
                    ended.tell = () => wake(task, take(ended));
                    cancel(ended);
                    break running;
                }
                case 'send': {
                    const { senders, receivers } = request.channel;
                    const told = interrupted && !request.keeps;
                    const receiver = told ? undefined : receivers.shift();
                    if (told) resume = INTERRUPTED;
                    else if (receiver) wake(receiver, request.value);
                    else {
                        const sender = { task, value: request.value };
                        senders.push(sender);
                        if (!request.keeps) task.leave = () => remove(senders, sender);
                        break running;
                    }
                    break;
                }
                case 'receive': {
                    const { senders, receivers } = request.channel;
                    const sender = interrupted ? undefined : senders.shift();
                    if (interrupted) resume = INTERRUPTED;
                    else if (sender) {
                        wake(sender.task);
                        resume = sender.value;
                    } else {
                        receivers.push(task);
                        task.leave = () => remove(receivers, task);
                        break running;
                    }
                    break;
                }
                case 'sleep': {
                    if (interrupted) {
                        resume = INTERRUPTED;
                        break;
                    }
                    const until = now + Math.max(0, request.milliseconds || 0);
                    sleeping.push({ task, until });
                    task.leave = () => (sleeping = sleeping.filter((s) => s.task !== task));
                    break running;
                }
                case 'input':
                case 'key':
                case 'platform':
                case 'poll':
                    resume = yield request;
                    break;
            }
        }
    }
}
