import { expect, it } from 'bun:test';
import type { InspectRequest, InspectResponse } from '../web/inspect.ts';

it('starts the browser compiler worker and inspects a program without native dependencies', async () => {
    const build = await Bun.build({
        entrypoints: [new URL('../web/compiler.worker.ts', import.meta.url).pathname],
        target: 'browser',
        format: 'iife',
    });
    expect(build.success).toBe(true);
    const responses: InspectResponse[] = [];
    const worker = {
        onmessage: undefined as undefined | ((event: { data: InspectRequest }) => void),
        postMessage: (response: InspectResponse) => responses.push(response),
    };
    new Function('self', await build.outputs[0].text())(worker);
    expect(worker.onmessage).toBeFunction();
    // The default platform's contract is unit-returning, so the document prints and returns ().
    worker.onmessage!({ data: { id: 1, source: 'Console.print("a")', backend: 'c' } });
    expect(responses).toHaveLength(1);
    expect(responses[0].error).toBeUndefined();
    expect(responses[0].linearError).toBeUndefined();
    expect(responses[0].typed).toContain('typed-ir 1');
    expect(responses[0].items.map((item) => item.name)).toEqual(['main']);
    expect(responses[0].linear).not.toBe('');
    expect(responses[0].code).toContain('#include');
});
