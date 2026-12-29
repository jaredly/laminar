import { expect, it } from 'bun:test';
import type { CheckerReply, CheckerRequest } from '../web/checker-protocol.ts';

it('starts the browser checker worker and inspects a program without native dependencies', async () => {
    const build = await Bun.build({
        entrypoints: [new URL('../web/checker.worker.ts', import.meta.url).pathname],
        target: 'browser',
        format: 'iife',
    });
    expect(build.success).toBe(true);
    const responses: CheckerReply[] = [];
    const worker = {
        onmessage: undefined as undefined | ((event: { data: CheckerRequest }) => void),
        postMessage: (response: CheckerReply) => responses.push(response),
    };
    new Function('self', await build.outputs[0].text())(worker);
    expect(worker.onmessage).toBeFunction();
    // The default platform's contract is unit-returning, so the document prints and returns ().
    worker.onmessage!({
        data: { id: 1, kind: 'inspect', pure: true, source: 'Console.print("a")', backend: 'c' },
    });
    expect(responses).toHaveLength(1);
    const reply = responses[0]!;
    expect(reply.id).toBe(1);
    if (reply.kind !== 'inspected') throw new Error(`unexpected reply ${reply.kind}`);
    const inspection = reply.inspection;
    expect(inspection.error).toBeUndefined();
    expect(inspection.linearError).toBeUndefined();
    expect(inspection.typed).toContain('typed-ir 1');
    expect(inspection.items.map((item) => item.name)).toEqual(['main']);
    expect(inspection.linear).not.toBe('');
    expect(inspection.code).toContain('#include');

    // A check of the same document is answered by the same worker, with its own request ID.
    worker.onmessage!({
        data: { id: 2, kind: 'check', pure: true, source: 'Console.print("a")', accepted: [] },
    });
    expect(responses).toHaveLength(2);
    expect(responses[1]).toMatchObject({ id: 2, kind: 'prepared' });

    const source = 'fn twice(x) { (x, x) }';
    const path = '/playground/pure/demo.lm';
    for (const pure of [false, true, false]) {
        worker.onmessage!({
            data: {
                id: responses.length + 1,
                kind: 'inspect',
                source,
                path,
                backend: 'reference',
                pure,
            },
        });
        const result = responses.at(-1)!;
        if (result.kind !== 'inspected') throw new Error(result.kind);
        if (pure) expect(result.inspection.error).toContain('use-after-move');
        else expect(result.inspection.error).toBeUndefined();
        worker.onmessage!({
            data: { id: responses.length + 1, kind: 'check', accepted: [], source, path, pure },
        });
        expect(responses.at(-1)?.kind).toBe(pure ? 'prepare-rejected' : 'prepared');
    }
});

it('fetches the precompiled items of an example before it inspects it', async () => {
    const { precompileExamples } = await import('../scripts/precompile-examples.ts');
    const { pickerCatalog } = await import('../scripts/checked-examples.ts');
    // The worker is built outside a vite build, so its compiler version is the empty one.
    const catalog = pickerCatalog();
    const made = precompileExamples({
        version: '',
        catalog,
        include: (id) => id === 'hello',
    });
    const build = await Bun.build({
        entrypoints: [new URL('../web/checker.worker.ts', import.meta.url).pathname],
        target: 'browser',
        format: 'iife',
    });
    const fetched: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
        fetched.push(url);
        const name = url.slice(url.lastIndexOf('/') + 1);
        const text = made.files.get(name);
        return text === undefined ? new Response('', { status: 404 }) : new Response(text);
    }) as unknown as typeof fetch;
    try {
        const replies: CheckerReply[] = [];
        const worker = {
            location: { href: 'https://play.test/assets/checker.worker-abc.js' },
            onmessage: undefined as undefined | ((event: { data: CheckerRequest }) => void),
            postMessage: (reply: CheckerReply) => replies.push(reply),
        };
        new Function('self', await build.outputs[0].text())(worker);
        const source = catalog.hello!.source;
        worker.onmessage!({
            data: { id: 1, kind: 'inspect', source, backend: 'ts', example: 'hello' },
        });
        // Not answered until the example's chunks have arrived.
        expect(replies).toHaveLength(0);
        await Bun.sleep(100);
        expect(replies).toHaveLength(1);
        expect(replies[0]).toMatchObject({ id: 1, kind: 'inspected' });
        expect(fetched[0]).toBe('https://play.test/cache/index.json');
        const chunks = made.index.examples.hello!.chunks;
        expect(fetched.slice(1).sort()).toEqual(
            chunks.map((name) => `https://play.test/cache/${name}`).sort(),
        );
        // A request that names no example is answered at once, with nothing more fetched.
        worker.onmessage!({ data: { id: 2, kind: 'inspect', source, backend: 'ts' } });
        expect(replies).toHaveLength(2);
        expect(fetched).toHaveLength(1 + chunks.length);
    } finally {
        globalThis.fetch = original;
    }
}, 60_000);
