// Direct Wasm host for the rich boundary fixture: the same exact-value, declared-error and
// guard transcript the C and Go hosts run, written against the generated Node loader.
// Differences from the native hosts are deliberate: there is no re-entry or destroy/lifecycle
// probing here (lifecycle conformance lives in test/wasm/platform.test.ts).
import { expect } from 'bun:test';

const unicodeText = 'héllo\u0000world';

const payload = () => ({
    u8: 255,
    u32: 4294967295,
    i: -(2n ** 63n),
    u64: 2n ** 64n - 1n,
    f: -0,
    b: true,
    s: unicodeText,
    bytes: new Uint8Array([0, 1, 2, 255]),
    inner: { x: 4294967295 },
    empty: {},
});

type Loader = (
    source: Uint8Array,
    operations: Record<string, (...args: any[]) => unknown>,
) => Record<string, (...args: any[]) => any>;

export async function runWasmRich(createProgram: Loader, wasm: Uint8Array): Promise<void> {
    let calls = 0;
    const host = {
        host_0: (value: ReturnType<typeof payload>) => {
            calls++;
            switch (value.s) {
                case 'error':
                    return {
                        status: 'declared-error',
                        error: { tag: 'BadRecord', items: [{ code: 7, message: 'host-error' }] },
                    };
                case 'empty':
                    return { status: 'declared-error', error: { tag: 'Empty' } };
                case 'bad-error':
                    return { status: 'declared-error', error: { tag: 'Nope' } };
                case 'nan':
                    return { status: 'ok', value: { ...value, f: NaN } };
                case 'inf':
                    return { status: 'ok', value: { ...value, f: Infinity } };
            }
            if (value.u8 === 255 && value.u32 === 4294967295) {
                expect(value).toEqual(payload());
                expect(Object.is(value.f, -0)).toBe(true);
                return { status: 'ok', value: { ...value, u32: 42 } };
            }
            return { status: 'ok', value };
        },
        host_1: (n: number) => {
            calls++;
            switch (n) {
                case 1:
                    return { status: 'declared-error', error: { tag: 'Empty' } };
                case 2:
                    return {
                        status: 'declared-error',
                        error: { tag: 'BadRecord', items: [{ code: 2, message: 'host-error' }] },
                    };
                case 3:
                    throw new Error('host failed');
            }
            return { status: 'ok', value: null };
        },
        host_2: () => {
            calls++;
            return { status: 'ok', value: null };
        },
    };
    // A direct Wasm instance runs one entry to completion; each probe gets a fresh instance.
    const fresh = () => createProgram(wasm, host);
    const rejects = (action: () => unknown, status: string) => {
        let failure: any;
        try {
            action();
        } catch (error) {
            failure = error;
        }
        expect(failure?.status).toBe(status);
    };

    // Exact values: every scalar, Vector(U8) as Uint8Array, nested and empty records.
    const echoed = fresh().run(payload());
    expect(echoed).toEqual({ status: 'ok', value: { ...payload(), u32: 42 } });
    expect(Object.is(echoed.value.f, -0)).toBe(true);
    expect(echoed.value.bytes).toBeInstanceOf(Uint8Array);
    expect(typeof echoed.value.i).toBe('bigint');
    expect(typeof echoed.value.u64).toBe('bigint');

    // Declared errors from the host propagate out of the entry as outcomes.
    expect(fresh().run({ ...payload(), s: 'error', u8: 1 })).toEqual({
        status: 'declared-error',
        error: { tag: 'BadRecord', items: [{ code: 7, message: 'host-error' }] },
    });
    expect(fresh().run({ ...payload(), s: 'empty', u8: 1 })).toEqual({
        status: 'declared-error',
        error: { tag: 'Empty' },
    });
    // The instance keeps serving after a declared error.
    expect(fresh().run({ ...payload(), s: 'plain', u8: 1 }).status).toBe('ok');

    // The program catches host errors itself.
    expect(fresh().recover(0)).toEqual({ ok: true, code: 0n, message: '' });
    expect(fresh().recover(1)).toEqual({ ok: false, code: 999n, message: 'empty' });
    expect(fresh().recover(2)).toEqual({ ok: false, code: 2n, message: 'host-error' });
    // The program throws its own checked error.
    expect(fresh().throwOwn(5)).toEqual({
        status: 'declared-error',
        error: { tag: 'BadRecord', items: [{ code: 5, message: 'own' }] },
    });
    expect(fresh().throwOwn(0)).toEqual({ status: 'ok', value: 0 });
    expect(fresh().revealSecret(9n)).toEqual({ x: 9n });

    // Guards: malformed host results and host failures are not values.
    rejects(() => fresh().run({ ...payload(), s: 'bad-error', u8: 1 }), 'invalid-value');
    rejects(() => fresh().recover(3), 'host-fault');
    expect(calls).toBeGreaterThan(0);
}
