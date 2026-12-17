import { afterEach, beforeEach, expect, it, jest } from 'bun:test';
import { LatestRequestQueue } from '../web/latest-request.ts';

type Request = { kind: 'inspect' | 'check'; text: string };

/** A queue whose posts and restarts are recorded, so a test plays the worker by hand. */
function harness(timeoutMs = 10_000) {
    const posted: { id: number; request: Request }[] = [];
    let restarts = 0;
    let failPost: Error | undefined;
    const queue = new LatestRequestQueue<Request, string>(
        {
            post(id, request) {
                if (failPost) throw failPost;
                posted.push({ id, request });
            },
            restart() {
                restarts++;
            },
        },
        { timeoutMs },
    );
    return {
        queue,
        posted,
        restarts: () => restarts,
        failNextPosts(error: Error | undefined) {
            failPost = error;
        },
    };
}

const inspect = (text: string): Request => ({ kind: 'inspect', text });
const check = (text: string): Request => ({ kind: 'check', text });

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('posts one request at a time and settles it with its own reply', async () => {
    const { queue, posted } = harness();
    const first = queue.submit(inspect('a'));
    const other = queue.submit(check('b'));
    expect(posted.map((one) => one.request.text)).toEqual(['a']);
    queue.receive(posted[0]!.id, 'reply-a');
    expect(await first).toEqual({ kind: 'reply', reply: 'reply-a' });
    // The next request is posted only after the worker answered the first.
    expect(posted.map((one) => one.request.text)).toEqual(['a', 'b']);
    queue.receive(posted[1]!.id, 'reply-b');
    expect(await other).toEqual({ kind: 'reply', reply: 'reply-b' });
});

it('drops a queued request of the same kind when a newer one arrives', async () => {
    const { queue, posted } = harness();
    const running = queue.submit(inspect('running'));
    const stale = queue.submit(check('stale'));
    const newest = queue.submit(check('newest'));
    expect(await stale).toEqual({ kind: 'superseded' });
    expect(queue.queued).toBe(1);
    queue.receive(posted[0]!.id, 'one');
    await running;
    // The stale request was never posted.
    expect(posted.map((one) => one.request.text)).toEqual(['running', 'newest']);
    queue.receive(posted[1]!.id, 'two');
    expect(await newest).toEqual({ kind: 'reply', reply: 'two' });
});

it('settles an in-flight request as superseded and drops its reply', async () => {
    const { queue, posted } = harness();
    const old = queue.submit(inspect('old'));
    const newer = queue.submit(inspect('newer'));
    expect(await old).toEqual({ kind: 'superseded' });
    // The worker is still busy with the old one, so the new one waits.
    expect(posted).toHaveLength(1);
    queue.receive(posted[0]!.id, 'late reply to old');
    expect(posted).toHaveLength(2);
    queue.receive(posted[1]!.id, 'reply to newer');
    expect(await newer).toEqual({ kind: 'reply', reply: 'reply to newer' });
});

it('ignores replies with an unknown or already-answered ID', async () => {
    const { queue, posted } = harness();
    const one = queue.submit(inspect('a'));
    queue.receive(999, 'wrong');
    queue.receive(posted[0]!.id, 'right');
    queue.receive(posted[0]!.id, 'duplicate');
    expect(await one).toEqual({ kind: 'reply', reply: 'right' });
});

it('restarts the worker when a request overruns, and goes on with the next one', async () => {
    const { queue, posted, restarts } = harness(10_000);
    const slow = queue.submit(inspect('slow'));
    const next = queue.submit(check('next'));
    jest.advanceTimersByTime(9_999);
    expect(restarts()).toBe(0);
    jest.advanceTimersByTime(1);
    expect(await slow).toEqual({
        kind: 'failed',
        message: 'The checker took longer than 10 seconds and was restarted',
    });
    expect(restarts()).toBe(1);
    // The replacement worker gets the waiting request.
    expect(posted.map((one) => one.request.text)).toEqual(['slow', 'next']);
    // A reply to the abandoned request, even if delivered late, is not accepted.
    queue.receive(posted[0]!.id, 'zombie');
    queue.receive(posted[1]!.id, 'fresh');
    expect(await next).toEqual({ kind: 'reply', reply: 'fresh' });
    // Answering in time cancels the timer.
    jest.advanceTimersByTime(60_000);
    expect(restarts()).toBe(1);
});

it('fails the in-flight request and restarts when the worker errors', async () => {
    const { queue, restarts } = harness();
    const one = queue.submit(inspect('a'));
    queue.fail('boom');
    expect(await one).toEqual({ kind: 'failed', message: 'boom' });
    expect(restarts()).toBe(1);
    // With nothing in flight an error has nothing to fail.
    queue.fail('again');
    expect(restarts()).toBe(1);
});

it('reports a transport that cannot post', async () => {
    const { queue, failNextPosts } = harness();
    failNextPosts(new Error('no worker'));
    expect(await queue.submit(inspect('a'))).toEqual({ kind: 'failed', message: 'no worker' });
    failNextPosts(undefined);
});

it('settles everything on dispose and refuses new requests', async () => {
    const { queue } = harness();
    const running = queue.submit(inspect('a'));
    const waiting = queue.submit(check('b'));
    queue.dispose();
    expect(await running).toMatchObject({ kind: 'failed' });
    expect(await waiting).toMatchObject({ kind: 'failed' });
    expect(await queue.submit(inspect('c'))).toMatchObject({ kind: 'failed' });
});
