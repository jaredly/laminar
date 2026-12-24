import { checkSource } from '../../src/frontend.ts';
import { startTypedProgram, type Execution } from '../../src/eval-typed.ts';
import type { TypedProgram } from '../../src/typed-ir/typed-ir.ts';

export type VNode =
    | string
    | {
          tag: string;
          key: string;
          attrs: Record<string, string>;
          events: Record<string, string[]>;
          children: VNode[];
      };
export type CatalogEntry = { id: string; title: string; body: string };
export type Command = { type: 'cancel' } | { type: 'search'; generation: number; query: string };
export type Frame = {
    tree: VNode;
    commands: Command[];
    catalog: CatalogEntry[] | null;
    events: number;
    renders: number;
    active: boolean;
};
export type EditorEvent =
    | ['query' | 'select' | 'save' | 'delete', string]
    | ['title' | 'body', string, string]
    | ['loaded', number, string[]]
    | ['failed', number, string]
    | ['new' | 'reverse' | 'retry' | 'close'];

export const compileEditor = (source: string) => checkSource(source);

function tokens(event: EditorEvent): string[] {
    if (event[0] === 'loaded') return ['loaded', String(event[1]), ...event[2], ''];
    return event.map(String);
}

/** A persistent, checked Laminar program. Its model stays inside the evaluator.
 * An input request is a framing boundary, so strings retain newlines and Unicode.
 */
export class EditorSession {
    private execution: Execution;
    private output = '';
    private ended = false;
    private steps = 0;
    private frames: Frame[] = [];

    constructor(
        program: TypedProgram,
        private onFrame: (frame: Frame) => void,
    ) {
        this.execution = startTypedProgram(program, {
            maxSteps: Infinity,
            onStep: () => {
                if (++this.steps > 5_000_000) throw new Error('Editor exceeded its step budget.');
            },
            stdout: (text) => {
                this.output += text;
            },
        });
        this.advance();
        this.publish();
    }

    private advance(answer?: string) {
        this.steps = 0;
        const next = answer === undefined ? this.execution.next() : this.execution.next(answer);
        this.ended = !!next.done;
        if (!next.done && next.value.op !== 'input')
            throw new Error('Unexpected editor host request.');
        for (let end; (end = this.output.indexOf('\n')) >= 0;) {
            const line = this.output.slice(0, end);
            this.output = this.output.slice(end + 1);
            if (!line) continue;
            const frame: Frame = JSON.parse(line);
            if (
                !frame.tree ||
                !Array.isArray(frame.commands) ||
                (frame.catalog !== null && !Array.isArray(frame.catalog))
            ) {
                throw new Error('Invalid editor frame.');
            }
            this.frames.push(frame);
        }
    }

    private publish() {
        const frames = this.frames;
        this.frames = [];
        for (const frame of frames) this.onFrame(frame);
    }

    batch(events: EditorEvent[]): boolean {
        if (this.ended) return false;
        for (const event of events) {
            for (const token of tokens(event)) {
                if (this.ended) break;
                this.advance(token);
            }
        }
        if (!this.ended) this.advance('flush');
        this.publish();
        return true;
    }

    close() {
        if (!this.ended) this.batch([['close']]);
        this.execution.return(null);
        this.ended = true;
        this.output = '';
        this.frames = [];
    }
}

export type SearchService = (
    query: string,
    catalog: readonly CatalogEntry[],
    signal: AbortSignal,
) => Promise<string[]>;

/** A local asynchronous service, replaceable with fetch without changing Laminar. */
export const localSearch: SearchService = (query, catalog, signal) =>
    new Promise((resolve, reject) => {
        const abort = () => {
            clearTimeout(timer);
            reject(new DOMException('Search canceled', 'AbortError'));
        };
        const timer = setTimeout(
            () => {
                signal.removeEventListener('abort', abort);
                const needle = query.toLocaleLowerCase().trim();
                resolve(
                    catalog
                        .filter((note) =>
                            `${note.title}\n${note.body}`.toLocaleLowerCase().includes(needle),
                        )
                        .map((note) => note.id),
                );
            },
            query.length < 2 ? 650 : 240,
        );
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
    });

export type HostMetrics = {
    requests: number;
    cancellations: number;
    pending: boolean;
    batchMs: number;
};

/** Browser scheduling and external work, with no application-state implementation. */
export class EditorHost {
    private session: EditorSession;
    private queue: EditorEvent[] = [];
    private queued = false;
    private live = true;
    private catalog: CatalogEntry[] = [];
    private request?: AbortController;
    readonly metrics: HostMetrics = { requests: 0, cancellations: 0, pending: false, batchMs: 0 };

    constructor(
        program: TypedProgram,
        private options: {
            frame: (frame: Frame) => void;
            error: (error: unknown) => void;
            search?: SearchService;
            schedule?: (callback: () => void) => void;
            metrics?: (metrics: HostMetrics) => void;
        },
    ) {
        const start = performance.now();
        this.session = new EditorSession(program, (frame) => {
            if (!this.live) return;
            if (frame.catalog !== null) this.catalog = frame.catalog;
            options.frame(frame); // Commit DOM before starting external effects.
            if (this.live) for (const command of frame.commands) this.command(command);
        });
        this.metrics.batchMs = performance.now() - start;
    }

    send(event: EditorEvent) {
        if (!this.live) return;
        this.queue.push(event);
        if (this.queued) return;
        this.queued = true;
        (this.options.schedule ?? queueMicrotask)(() => {
            this.queued = false;
            if (!this.live) return;
            const events = this.queue;
            this.queue = [];
            const start = performance.now();
            try {
                this.session.batch(events);
            } catch (error) {
                this.dispose();
                this.options.error(error);
            } finally {
                this.metrics.batchMs = performance.now() - start;
                this.report();
            }
        });
    }

    private report() {
        this.options.metrics?.({ ...this.metrics });
    }
    private cancel() {
        if (this.request) {
            this.request.abort();
            this.request = undefined;
            this.metrics.cancellations++;
            this.metrics.pending = false;
            this.report();
        }
    }
    private command(command: Command) {
        if (command.type === 'cancel') {
            this.cancel();
            return;
        }
        this.cancel();
        const request = new AbortController();
        this.request = request;
        this.metrics.requests++;
        this.metrics.pending = true;
        this.report();
        // Promise.resolve also catches a synchronously throwing service implementation.
        Promise.resolve()
            .then(() => {
                if (request.signal.aborted || !this.live) return [];
                return (this.options.search ?? localSearch)(
                    command.query,
                    this.catalog,
                    request.signal,
                );
            })
            .then(
                (ids) => {
                    if (this.live && !request.signal.aborted)
                        this.send(['loaded', command.generation, ids]);
                },
                (error: unknown) => {
                    if (this.live && !request.signal.aborted) {
                        this.send([
                            'failed',
                            command.generation,
                            error instanceof Error
                                ? error.message
                                : 'Search is unavailable. Please try again.',
                        ]);
                    }
                },
            )
            .finally(() => {
                if (this.request === request) {
                    this.request = undefined;
                    this.metrics.pending = false;
                    this.report();
                }
            });
    }

    dispose() {
        if (!this.live) return;
        this.live = false; // Revoke before abort handlers or a late promise can dispatch.
        this.queue = [];
        this.cancel();
        this.session.close();
    }
}

export function actionEvent(action: string[], value: string): EditorEvent {
    const [kind, id] = action;
    switch (kind) {
        case 'query':
            return ['query', value];
        case 'title':
        case 'body':
            if (id === undefined) throw new Error('Missing note identity.');
            return [kind, id, value];
        case 'select':
        case 'save':
        case 'delete':
            if (id === undefined) throw new Error('Missing note identity.');
            return [kind, id];
        case 'new':
        case 'reverse':
        case 'retry':
            return [kind];
        default:
            throw new Error(`Unknown editor action: ${kind}`);
    }
}
