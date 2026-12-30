import { describe, expect, test } from 'bun:test';
import { HttpStreams } from '../../examples/platforms/declarative-ui/platform/host/ts-browser/stream.ts';

function body() {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const cancellations: unknown[] = [];
    const stream = new ReadableStream<Uint8Array>({
        start(value) {
            controller = value;
        },
        cancel(reason) {
            cancellations.push(reason);
        },
    });
    return { stream, controller, cancellations };
}

describe('declarative HTTP stream', () => {
    test('joins split UTF-8 and flushes a buffered tail before EOF', async () => {
        const { stream, controller } = body();
        const streams = new HttpStreams(async () => new Response(stream));
        const handle = streams.open('/text');
        const signal = new AbortController().signal;

        controller.enqueue(new Uint8Array([0x41, 0xe2]));
        expect(await streams.read(handle, signal)).toBe('A');

        controller.enqueue(new Uint8Array([0x82]));
        controller.enqueue(new Uint8Array([0xac, 0xf0, 0x9f]));
        expect(await streams.read(handle, signal)).toBe('€');

        controller.close();
        expect(await streams.read(handle, signal)).toBe('�');
        expect(stream.locked).toBe(false);
        expect(await streams.read(handle, signal)).toBeNull();
    });

    test('releases a failed body after yielding progress', async () => {
        const { stream, controller } = body();
        const streams = new HttpStreams(async () => new Response(stream));
        const handle = streams.open('/broken');
        const signal = new AbortController().signal;
        controller.enqueue(new TextEncoder().encode('partial'));
        expect(await streams.read(handle, signal)).toBe('partial');

        const read = streams.read(handle, signal);
        controller.error(new Error('connection lost'));
        await expect(read).rejects.toThrow('/broken: connection lost');
        expect(stream.locked).toBe(false);
        expect(await streams.read(handle, signal)).toBeNull();
    });

    test('cancels an unsuccessful response body', async () => {
        const { stream, cancellations } = body();
        const streams = new HttpStreams(async () => new Response(stream, { status: 503 }));
        const handle = streams.open('/busy');
        await expect(streams.read(handle, new AbortController().signal)).rejects.toThrow(
            '/busy: HTTP 503',
        );
        expect(cancellations).toHaveLength(1);
        expect(stream.locked).toBe(false);
    });

    test('aborts a pending reader with the scheduler cancellation reason', async () => {
        const { stream, controller, cancellations } = body();
        const signals: AbortSignal[] = [];
        const streams = new HttpStreams(async (_, { signal }) => {
            signals.push(signal);
            return new Response(stream);
        });
        const handle = streams.open('/pending');
        controller.enqueue(new TextEncoder().encode('ready'));
        expect(await streams.read(handle, new AbortController().signal)).toBe('ready');

        const scheduler = new AbortController();
        const read = streams.read(handle, scheduler.signal);
        scheduler.abort();
        expect(stream.locked).toBe(false);
        expect(cancellations).toEqual([scheduler.signal.reason]);
        expect(signals[0]?.aborted).toBe(true);
        await expect(read).rejects.toBe(scheduler.signal.reason);
        expect(streams.close(handle)).toBeNull();
    });

    test('catches a response body that arrives as cancellation happens', async () => {
        const { stream, cancellations } = body();
        const response = Promise.withResolvers<Response>();
        const streams = new HttpStreams(() => response.promise);
        const handle = streams.open('/headers');
        const scheduler = new AbortController();
        const read = streams.read(handle, scheduler.signal);
        response.resolve(new Response(stream));
        scheduler.abort();
        await expect(read).rejects.toBe(scheduler.signal.reason);
        expect(cancellations).toEqual([scheduler.signal.reason]);
        expect(stream.locked).toBe(false);
    });

    test('a pre-cancelled read releases the body left by the previous read', async () => {
        const { stream, controller, cancellations } = body();
        const streams = new HttpStreams(async () => new Response(stream));
        const handle = streams.open('/between');
        const scheduler = new AbortController();
        controller.enqueue(new TextEncoder().encode('partial'));
        expect(await streams.read(handle, scheduler.signal)).toBe('partial');

        scheduler.abort();
        await expect(streams.read(handle, scheduler.signal)).rejects.toBe(scheduler.signal.reason);
        expect(cancellations).toEqual([scheduler.signal.reason]);
        expect(stream.locked).toBe(false);
    });

    test('mount cleanup closes idle bodies and discards reservations', async () => {
        const { stream, controller, cancellations } = body();
        const requests: string[] = [];
        const streams = new HttpStreams(async (url) => {
            requests.push(url);
            return new Response(stream);
        });
        const idle = streams.open('/idle');
        const reserved = streams.open('/reserved');
        const signal = new AbortController().signal;
        controller.enqueue(new TextEncoder().encode('partial'));
        expect(await streams.read(idle, signal)).toBe('partial');

        streams.closeAll();
        expect(cancellations).toHaveLength(1);
        expect(stream.locked).toBe(false);
        expect(await streams.read(idle, signal)).toBeNull();
        expect(await streams.read(reserved, signal)).toBeNull();
        expect(requests).toEqual(['/idle']);
    });
});
