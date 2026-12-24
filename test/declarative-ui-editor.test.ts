import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
    compileEditor,
    EditorHost,
    EditorSession,
    type Frame,
    type VNode,
    type SearchService,
} from '../web/declarative-ui/runtime.ts';

const source = readFileSync(
    new URL('../examples/declarative-ui/editor.lm', import.meta.url),
    'utf8',
);
const program = compileEditor(source);
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
function elements(tree: VNode): Exclude<VNode, string>[] {
    return typeof tree === 'string' ? [] : [tree, ...tree.children.flatMap(elements)];
}
const rows = (frame: Frame) =>
    elements(frame.tree).flatMap((node) =>
        node.attrs['data-note-id'] ? [node.attrs['data-note-id']] : [],
    );
const field = (frame: Frame, id: string) =>
    elements(frame.tree).find((node) => node.attrs.id === id)?.attrs.value;

describe('Laminar editor bridge', () => {
    test('a persistent owner batches two typed edits into one view', () => {
        const frames: Frame[] = [];
        const session = new EditorSession(program, (frame) => frames.push(frame));
        expect(frames.length).toBe(1);
        session.batch([
            ['title', 'welcome', 'Changed title'],
            ['body', 'welcome', 'Changed body'],
        ]);
        expect(frames.length).toBe(2);
        expect(frames[1].renders).toBe(2);
        expect(frames[1].events).toBe(2);
        expect(field(frames[1], 'note-title')).toBe('Changed title');
        expect(field(frames[1], 'note-body')).toBe('Changed body');
        session.close();
        expect(session.batch([['new']])).toBe(false);
    });

    test('framed input and JSON preserve multiline text, control characters and Unicode', () => {
        let latest!: Frame;
        const session = new EditorSession(program, (frame) => {
            latest = frame;
        });
        const body = 'First line\n\t"quoted" \\ <script>alert(1)</script>\u0001 café 🌱';
        session.batch([['body', 'welcome', body]]);
        expect(field(latest, 'note-body')).toBe(body);
        expect(elements(latest.tree).some((node) => node.tag === 'script')).toBe(false);
        session.batch([
            ['select', 'garden'],
            ['select', 'welcome'],
        ]);
        expect(field(latest, 'note-body')).toBe(body);
        session.close();
    });

    test('the advertised maximum-size draft survives the full view transport', () => {
        let latest!: Frame;
        const session = new EditorSession(program, (frame) => {
            latest = frame;
        });
        const body = 'word '.repeat(800);
        session.batch([['body', 'welcome', body]]);
        expect(field(latest, 'note-body')).toBe(body);
        session.close();
    });

    test('generations, empty result lists and stale failures cross the actual transport', () => {
        let latest!: Frame;
        const session = new EditorSession(program, (frame) => {
            latest = frame;
        });
        session.batch([
            ['query', 'r'],
            ['query', 'reading'],
        ]);
        expect(latest.commands.filter((command) => command.type === 'search')).toEqual([
            { type: 'search', generation: 1, query: 'r' },
            { type: 'search', generation: 2, query: 'reading' },
        ]);
        session.batch([
            ['loaded', 1, []],
            ['failed', 1, 'old failure'],
        ]);
        expect(rows(latest)).toHaveLength(4);
        session.batch([['loaded', 2, []]]);
        expect(rows(latest)).toEqual([]);
        session.close();
    });

    test('host aborts replaced requests and ignores a service that resolves after abort', async () => {
        const scheduled: (() => void)[] = [];
        const frames: Frame[] = [];
        const pending: { resolve: (ids: string[]) => void; signal: AbortSignal }[] = [];
        const search: SearchService = (_query, _catalog, signal) =>
            new Promise((resolve) => {
                pending.push({ resolve, signal });
            });
        const host = new EditorHost(program, {
            frame: (frame) => frames.push(frame),
            error: (error) => {
                throw error;
            },
            search,
            schedule: (callback) => scheduled.push(callback),
        });
        host.send(['query', 'r']);
        scheduled.shift()!();
        await tick();
        host.send(['query', 'reading']);
        scheduled.shift()!();
        await tick();
        expect(pending[0].signal.aborted).toBe(true);
        pending[1].resolve(['reading']);
        await tick();
        scheduled.shift()!();
        expect(rows(frames.at(-1)!)).toEqual(['reading']);
        const count = frames.length;
        pending[0].resolve(['garden']);
        await tick();
        expect(scheduled).toHaveLength(0);
        expect(frames).toHaveLength(count);
        host.dispose();
        expect(frames).toHaveLength(count);
    });

    test('failure and retry use Laminar resource state while retaining drafts', async () => {
        let latest!: Frame;
        let calls = 0;
        const scheduled: (() => void)[] = [];
        const host = new EditorHost(program, {
            frame: (frame) => {
                latest = frame;
            },
            error: (error) => {
                throw error;
            },
            schedule: (callback) => scheduled.push(callback),
            search: async () => {
                if (++calls === 1) throw new Error('Service is unavailable');
                return ['welcome'];
            },
        });
        host.send(['body', 'welcome', 'A draft to retain']);
        host.send(['query', 'welcome']);
        expect(scheduled).toHaveLength(1);
        scheduled.shift()!();
        await tick();
        scheduled.shift()!();
        expect(rows(latest)).toHaveLength(4);
        expect(elements(latest.tree).some((node) => node.attrs.role === 'alert')).toBe(true);
        host.send(['retry']);
        scheduled.shift()!();
        await tick();
        scheduled.shift()!();
        expect(rows(latest)).toEqual(['welcome']);
        expect(field(latest, 'note-body')).toBe('A draft to retain');
        host.dispose();
    });

    test('disposal cancels a request and revokes queued actions and old mount completions', async () => {
        const scheduled: (() => void)[] = [];
        const frames: Frame[] = [];
        let resolve!: (ids: string[]) => void;
        let signal!: AbortSignal;
        const host = new EditorHost(program, {
            frame: (frame) => frames.push(frame),
            error: (error) => {
                throw error;
            },
            schedule: (callback) => scheduled.push(callback),
            search: (_query, _catalog, requestSignal) => {
                signal = requestSignal;
                return new Promise((done) => {
                    resolve = done;
                });
            },
        });
        host.send(['query', 'garden']);
        scheduled.shift()!();
        await tick();
        host.send(['new']);
        const count = frames.length;
        host.dispose();
        expect(signal.aborted).toBe(true);
        scheduled.shift()!();
        resolve(['garden']);
        await tick();
        expect(frames).toHaveLength(count);
        expect(host.metrics.pending).toBe(false);
        let next!: Frame;
        const remounted = new EditorHost(program, {
            frame: (frame) => {
                next = frame;
            },
            error: () => {},
        });
        expect(next.events).toBe(0);
        expect(rows(next)).toHaveLength(4);
        remounted.dispose();
    });
});
