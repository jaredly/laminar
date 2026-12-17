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
        data: { id: 1, kind: 'inspect', source: 'Console.print("a")', backend: 'c' },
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
        data: { id: 2, kind: 'check', source: 'Console.print("a")', accepted: [] },
    });
    expect(responses).toHaveLength(2);
    expect(responses[1]).toMatchObject({ id: 2, kind: 'prepared' });
});
