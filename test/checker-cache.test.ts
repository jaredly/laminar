import { expect, it } from 'bun:test';
import { CompileError } from './backend/checked-source.ts';
import { BoundedCache, cachedChecker, type CachedCheckOptions } from '../web/checker-cache.ts';
import { CheckerClient, type CheckerWorkerLike } from '../web/checker-client.ts';
import type { CheckerMessage } from '../web/checker-protocol.ts';
import { createChecker } from '../web/checker-core.ts';
import { checkPlaygroundSource } from '../web/platform.ts';
import { starterExamples } from '../web/starter-examples.ts';
import { inProcessChecker } from './web-checker-support.ts';

/** A check that records its calls and can report deferred errors or throw. */
function fakeCheck() {
    const calls: { source: string; options: CachedCheckOptions }[] = [];
    const check = (source: string, options: CachedCheckOptions = {}) => {
        calls.push({ source, options });
        if (source.startsWith('throw')) throw new Error(source);
        const dirty = source.startsWith('dirty');
        if (dirty && options.typeErrors === 'defer')
            options.onTypeErrors?.({ render: () => 'deferred error' } as CompileError);
        return { diagnostics: dirty ? ['bad'] : [], source, n: calls.length };
    };
    return { calls, check };
}

it('keeps a bounded number of entries and forgets the least recently used', () => {
    const cache = new BoundedCache<number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    expect(cache.get('a')).toBe(1);
    cache.set('c', 3);
    expect(cache.size).toBe(2);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
});

it('checks the same path, source, mode and args once', () => {
    const { calls, check } = fakeCheck();
    const cached = cachedChecker(check);
    const first = cached('a', { typeErrors: 'defer', path: '/p.lm', args: { n: 1 } });
    expect(cached('a', { typeErrors: 'defer', path: '/p.lm', args: { n: 1 } })).toBe(first);
    expect(calls).toHaveLength(1);
    // Each part of the key matters.
    cached('a', { typeErrors: 'defer', path: '/q.lm', args: { n: 1 } });
    cached('a', { typeErrors: 'defer', path: '/p.lm', args: { n: 2 } });
    cached('b', { typeErrors: 'defer', path: '/p.lm', args: { n: 1 } });
    cached('a', { typeErrors: 'defer', path: '/p.lm', args: { n: 1 } }, false);
    expect(calls).toHaveLength(5);
});

it('does not cache args that are not JSON', () => {
    const { calls, check } = fakeCheck();
    const cached = cachedChecker(check);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    cached('a', { args: cyclic });
    cached('a', { args: cyclic });
    expect(calls).toHaveLength(2);
    expect(cached.size).toBe(0);
});

it('lets a clean result answer the other type-error mode, but not a dirty one', () => {
    const { calls, check } = fakeCheck();
    const cached = cachedChecker(check);
    // The inspection's deferred check serves the strict check Run prepares.
    const deferred = cached('clean', { typeErrors: 'defer' });
    expect(cached('clean', { typeErrors: 'strict' })).toBe(deferred);
    expect(cached('clean')).toBe(deferred);
    expect(calls).toHaveLength(1);
    // A document with diagnostics must be checked again under the other mode.
    cached('dirty', { typeErrors: 'defer' });
    cached('dirty', { typeErrors: 'strict' });
    expect(calls).toHaveLength(3);
});

it('replays deferred type errors to onTypeErrors on a hit', () => {
    const { calls, check } = fakeCheck();
    const cached = cachedChecker(check);
    const seen: unknown[] = [];
    cached('dirty', { typeErrors: 'defer', onTypeErrors: (errors) => seen.push(errors) });
    cached('dirty', { typeErrors: 'defer', onTypeErrors: (errors) => seen.push(errors) });
    expect(calls).toHaveLength(1);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(seen[0]);
});

it('caches a check that threw', () => {
    const { calls, check } = fakeCheck();
    const cached = cachedChecker(check);
    expect(() => cached('throw it')).toThrow('throw it');
    expect(() => cached('throw it')).toThrow('throw it');
    expect(calls).toHaveLength(1);
});

it('is bounded', () => {
    const { calls, check } = fakeCheck();
    const cached = cachedChecker(check, 2);
    cached('a');
    cached('b');
    cached('c');
    expect(cached.size).toBe(2);
    cached('a');
    expect(calls).toHaveLength(4);
});

/** The real playground check, counted. */
function countedChecker() {
    let checks = 0;
    const checker = createChecker((...args: Parameters<typeof checkPlaygroundSource>) => {
        checks++;
        return checkPlaygroundSource(...args);
    });
    return { checker, checks: () => checks };
}

it('checks a document once for an inspection followed by a check', () => {
    const { checker, checks } = countedChecker();
    const source = starterExamples.hello.source;
    const inspected = checker.handle({ kind: 'inspect', source, backend: 'reference' });
    expect(inspected.kind).toBe('inspected');
    if (inspected.kind === 'inspected') expect(inspected.inspection.error).toBeUndefined();
    expect(checks()).toBe(1);
    // Run: the strict check, then the ledger replay, hits the inspection's result.
    const prepared = checker.handle({ kind: 'check', source, accepted: [] });
    expect(prepared.kind).toBe('prepared');
    expect(checks()).toBe(1);
    // And a second Run, or the other order, still adds nothing.
    checker.handle({ kind: 'check', source, accepted: [] });
    checker.handle({ kind: 'inspect', source, backend: 'reference' });
    expect(checks()).toBe(1);
    // An edited document is a new check.
    checker.handle({ kind: 'check', source: `${source}\n`, accepted: [] });
    expect(checks()).toBe(2);
});

it('answers a cached inspection identically, including deferred type errors', () => {
    const { checker, checks } = countedChecker();
    const source = 'fn main() { 1 + "a" }';
    const first = checker.handle({ kind: 'inspect', source, backend: 'reference' });
    const second = checker.handle({ kind: 'inspect', source, backend: 'reference' });
    expect(checks()).toBe(1);
    expect(second).toEqual(first);
    if (first.kind === 'inspected') expect(first.inspection.error).toBeString();
    // The strict check rejects the document, and the rejection is cached too.
    const rejected = checker.handle({ kind: 'check', source, accepted: [] });
    expect(rejected.kind).toBe('prepare-rejected');
    checker.handle({ kind: 'check', source, accepted: [] });
    expect(checks()).toBe(2);
});

it('shares one worker across requests and respawns only after a timeout', async () => {
    const live = inProcessChecker();
    const source = starterExamples.hello.source;
    await live.client.inspect({ source, backend: 'reference' });
    await live.client.check({ source, accepted: [] });
    await live.client.inspect({ source: `${source}\n`, backend: 'reference' });
    expect(live.spawned()).toBe(1);
    expect(live.requests.map((request) => request.kind)).toEqual(['inspect', 'check', 'inspect']);

    let spawned = 0;
    const hung = new CheckerClient(
        () => {
            spawned++;
            const worker: CheckerWorkerLike = {
                onmessage: null,
                onerror: null,
                onmessageerror: null,
                postMessage: () => {},
                terminate: () => {},
            };
            return worker;
        },
        { timeoutMs: 5 },
    );
    const inspection = await hung.inspect({ source, backend: 'reference' });
    expect(inspection?.error).toContain('restarted');
    // The next request gets a fresh worker.
    await hung.inspect({ source, backend: 'reference' });
    expect(spawned).toBe(2);
    hung.dispose();
});

it('surfaces a worker error as an inspection error and replaces the worker', async () => {
    let spawned = 0;
    const client = new CheckerClient(() => {
        spawned++;
        const worker: CheckerWorkerLike = {
            onmessage: null,
            onerror: null,
            onmessageerror: null,
            postMessage: () => queueMicrotask(() => worker.onerror?.({ message: 'it broke' })),
            terminate: () => {},
        };
        return worker;
    });
    const inspection = await client.inspect({ source: 'x', backend: 'reference' });
    expect(inspection?.error).toContain('it broke');
    await client.inspect({ source: 'y', backend: 'reference' });
    expect(spawned).toBe(2);
    client.dispose();
});

it('hands the language client a port to each worker it starts, and closes it with the worker', async () => {
    const posted: CheckerMessage[] = [];
    let spawned = 0;
    const client = new CheckerClient(
        () => {
            spawned++;
            const worker: CheckerWorkerLike = {
                onmessage: null,
                onerror: null,
                onmessageerror: null,
                postMessage: (message, transfer) => {
                    if (message.kind !== 'lsp-connect') return;
                    expect(transfer).toEqual([message.port]);
                    posted.push(message);
                },
                terminate: () => {},
            };
            return worker;
        },
        { timeoutMs: 5 },
    );
    const ports: MessagePort[] = [];
    const closed: MessagePort[] = [];
    const listen = (port: MessagePort) => {
        const close = port.close.bind(port);
        port.close = () => {
            closed.push(port);
            close();
        };
        ports.push(port);
    };
    // Subscribing starts the worker.
    client.onWorker(listen);
    expect([spawned, posted.length, ports.length]).toEqual([1, 1, 1]);
    // A request that hangs ends the worker; the next request starts one and reconnects.
    await client.inspect({ source: 'x', backend: 'reference' });
    expect(closed).toEqual([ports[0]!]);
    expect(spawned).toBe(1);
    await client.inspect({ source: 'y', backend: 'reference' });
    expect([spawned, posted.length, ports.length]).toEqual([2, 2, 2]);
    await client.inspect({ source: 'z', backend: 'reference' });
    const unsubscribe = client.onWorker(listen);
    const latest = ports.at(-1)!;
    unsubscribe();
    expect(closed).toContain(latest);
    const connections = posted.length;
    await client.inspect({ source: 'w', backend: 'reference' });
    expect(posted.length).toBe(connections);
    client.onWorker(listen);
    const last = ports.at(-1)!;
    client.dispose();
    expect(closed).toContain(last);
    const workers = spawned;
    client.onWorker(listen);
    expect(spawned).toBe(workers);
});
