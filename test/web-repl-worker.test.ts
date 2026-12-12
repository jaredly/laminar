import { expect, it } from 'bun:test';
import { runReplCell } from '../src/repl.ts';
import type { ReplRequest, ReplResponse } from '../web/repl-protocol.ts';
import { ReplSession, type ReplWorkerLike } from '../web/repl-session.ts';

/** A worker that answers with the real cell runner, or holds its request for the test to answer. */
class FakeWorker implements ReplWorkerLike {
    onmessage: ReplWorkerLike['onmessage'] = null;
    onerror: ReplWorkerLike['onerror'] = null;
    onmessageerror: ReplWorkerLike['onmessageerror'] = null;
    terminated = false;
    requests: ReplRequest[] = [];
    constructor(readonly answers: boolean) {}
    postMessage(request: ReplRequest) {
        this.requests.push(request);
        if (this.answers) this.reply(request);
    }
    reply(request: ReplRequest, patch: Partial<ReplResponse> = {}) {
        const { generation, id } = request;
        const outcome = runReplCell(request.accepted, request.cell);
        this.onmessage?.({ data: { generation, id, outcome, ...patch } });
    }
    terminate() {
        this.terminated = true;
    }
}

const sessionWith = (answers: boolean, timeoutMs?: number) => {
    const workers: FakeWorker[] = [];
    const session = new ReplSession({
        createWorker: () => {
            const worker = new FakeWorker(answers);
            workers.push(worker);
            return worker;
        },
        timeoutMs,
    });
    return { session, workers };
};

it('starts the REPL worker bundle and runs a cell without native dependencies', async () => {
    const build = await Bun.build({
        entrypoints: [new URL('../web/repl.worker.ts', import.meta.url).pathname],
        target: 'browser',
        format: 'iife',
    });
    expect(build.success).toBe(true);
    const responses: ReplResponse[] = [];
    const worker = {
        onmessage: undefined as undefined | ((event: { data: ReplRequest }) => void),
        postMessage: (response: ReplResponse) => responses.push(response),
    };
    new Function('self', await build.outputs[0].text())(worker);
    worker.onmessage!({
        data: { generation: 3, id: 7, accepted: [], cell: { id: '1', text: '1 + 2' } },
    });
    expect(responses).toHaveLength(1);
    expect(responses[0].generation).toBe(3);
    expect(responses[0].id).toBe(7);
    expect(responses[0].outcome).toMatchObject({ kind: 'value', value: '3' });
});

it('commits declarations from a matching success and reuses them in later cells', async () => {
    const { session } = sessionWith(true);
    expect(await session.submit('fn inc(n) { n + 1 }')).toBe('accepted');
    expect(await session.submit('inc(41)')).toBe('accepted');
    const last = session.getState().entries.at(-1)!.result;
    expect(last).toMatchObject({ kind: 'outcome', outcome: { kind: 'value', value: '42' } });
    expect(session.ledger).toHaveLength(1);
    // An error commits nothing.
    expect(await session.submit('fn bad(')).toBe('rejected');
    expect(session.ledger).toHaveLength(1);
});

it('terminates the worker on Stop, and the next cell sees the old declarations only', async () => {
    const { session, workers } = sessionWith(true);
    await session.submit('const base = 40');
    const { session: held, workers: heldWorkers } = sessionWith(false);
    const pending = held.submit('fn loop(n) { loop(n) }\nloop(1)');
    expect(held.getState().running).toBe(true);
    // One in flight at a time.
    expect(await held.submit('1')).toBe('rejected');
    held.stop();
    expect(await pending).toBe('rejected');
    expect(heldWorkers[0].terminated).toBe(true);
    expect(held.getState().running).toBe(false);
    expect(held.ledger).toHaveLength(0);
    expect(held.getState().entries[0].result).toEqual({ kind: 'stopped', reason: 'stop' });
    // A late reply from the terminated worker is ignored.
    heldWorkers[0].reply(heldWorkers[0].requests[0]);
    expect(held.ledger).toHaveLength(0);
    // A fresh worker serves the next submission with the same ledger.
    expect(workers).toHaveLength(1);
    expect(await session.submit('base + 2')).toBe('accepted');
    expect(workers).toHaveLength(2);
    expect(workers[1].requests[0].accepted).toHaveLength(1);
});

it('drops stale replies after Reset and mismatched submission IDs', async () => {
    const { session, workers } = sessionWith(false);
    const first = session.submit('const a = 1');
    const request = workers[0].requests[0];
    // A reply with the wrong submission ID or generation does not settle or commit anything.
    workers[0].reply(request, { id: request.id + 1 });
    workers[0].reply(request, { generation: request.generation + 1 });
    expect(session.getState().running).toBe(true);
    expect(session.ledger).toHaveLength(0);
    session.reset();
    expect(await first).toBe('rejected');
    workers[0].reply(request);
    expect(session.ledger).toHaveLength(0);
    expect(session.getState().entries).toHaveLength(0);
    expect(session.generation).toBe(1);
    // The new session accepts a cell under the new generation.
    const second = session.submit('const a = 1');
    workers[1].reply(workers[1].requests[0]);
    expect(await second).toBe('accepted');
    expect(session.ledger).toHaveLength(1);
});

it('does not commit when the worker crashes or the wall-clock limit passes', async () => {
    const crash = sessionWith(false);
    const crashed = crash.session.submit('const a = 1');
    crash.workers[0].onerror?.({ message: 'boom' });
    expect(await crashed).toBe('rejected');
    expect(crash.workers[0].terminated).toBe(true);
    expect(crash.session.ledger).toHaveLength(0);
    expect(crash.session.getState().entries[0].result).toMatchObject({ kind: 'failed' });

    const slow = sessionWith(false, 10);
    expect(await slow.session.submit('const a = 1')).toBe('rejected');
    expect(slow.workers[0].terminated).toBe(true);
    expect(slow.session.getState().entries[0].result).toEqual({
        kind: 'stopped',
        reason: 'timeout',
    });
    expect(slow.session.getState().running).toBe(false);
});

it('disposes the worker on unmount and bounds the transcript', async () => {
    const { session, workers } = sessionWith(false);
    const pending = session.submit('1');
    session.dispose();
    expect(await pending).toBe('rejected');
    expect(workers[0].terminated).toBe(true);

    const small = new ReplSession({
        createWorker: () => new FakeWorker(true),
        maxEntries: 2,
    });
    for (const text of ['1', '2', '3']) await small.submit(text);
    expect(small.getState().entries.map((e) => e.text)).toEqual(['2', '3']);
    expect(small.getState().omitted).toBe(1);
});
