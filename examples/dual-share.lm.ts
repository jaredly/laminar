import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarTrap, LaminarThrow, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

type List<T> =
    | { readonly tag: 'nil'; readonly items: readonly [] }
    | { readonly tag: 'cons'; readonly items: readonly [T, List<T>] };

const rt = createRuntime({ debug: false });
function sum(xs: List<number>): number {
    let xs_2: unknown;
    let head: unknown;
    let tail: unknown;
    xs_2 = xs;
    const tmp: Lens<List<number>, List<number>> = rt.ref<List<number>, List<number>>(
        () => xs_2 as List<number> | Empty,
        (v) => {
            xs_2 = v;
        },
    );
    const tmp_2: (a0: Lens<List<number>, List<number>>) => List<number> = (
        a0: Lens<List<number>, List<number>>,
    ): List<number> => rt.copy(rt.read(a0));
    const tmp_3: List<number> = (() => {
        tmp.replace(tmp.peek() as List<number> as unknown as List<number>);
        return tmp_2(tmp);
    })();
    {
        const matched: List<number> = tmp_3 as List<number>;
        switch (matched['tag']) {
            case 'nil': {
                return 0;
            }
            case 'cons': {
                head = matched.items[0];
                tail = matched.items[1];
                const tmp_4 = rt.scalarRead<number>(head);
                const tmp_5: Lens<List<number>, List<number>> = rt.ref<List<number>, List<number>>(
                    () => tail as List<number> | Empty,
                    (v) => {
                        tail = v;
                    },
                );
                const tmp_6: (a0: Lens<List<number>, List<number>>) => List<number> = (
                    a0: Lens<List<number>, List<number>>,
                ): List<number> => rt.copy(rt.read(a0));
                const tmp_7: List<number> = (() => {
                    tmp_5.replace(tmp_5.peek() as List<number> as unknown as List<number>);
                    return tmp_6(tmp_5);
                })();
                return checkedInt(tmp_4 + sum(tmp_7));
            }
        }
    }
}
function bump(xs: Lens<List<number>, List<number>>): null {
    const pending: { ok: () => void; lens: () => void; prepare: () => void; raised: () => void }[] =
        [];
    const drain = (raised: boolean, lens = false) => {
        while (pending.length) {
            const step = pending.pop()!;
            if (raised) step.raised();
            else if (lens) step.lens();
            else step.ok();
        }
    };
    const settle = (result: null): null => {
        drain(false);
        return result;
    };
    try {
        tail: while (true) {
            let xs_2: unknown;
            let tmp_5: unknown;
            let head: unknown;
            xs_2 = xs;
            const tmp: Lens<List<number>, List<number>> = rt.borrow<List<number>, List<number>>(
                xs_2 as Lens<unknown, unknown>,
                [],
            );
            const tmp_2 = tmp;

            const tmp_3: Lens<List<number>, List<number>> = rt.borrow<List<number>, List<number>>(
                xs_2 as Lens<unknown, unknown>,
                [],
            );
            {
                const matched: List<number> = rt.read(tmp_3) as List<number>;
                switch (matched['tag']) {
                    case 'nil': {
                        const held = rt.cell<null, unknown>(null as unknown as null);
                        const tmp_4 = rt.scoped(held, () => {
                            tmp_3.replace(
                                markReported(
                                    { tag: 'nil', items: [] },
                                    undefined,
                                ) as unknown as never,
                            );
                            tmp_3.finish();
                        });
                        tmp_5 = tmp_4;
                        tmp_4.finish();
                        tmp_2.finish();
                        return settle(null);
                    }
                    case 'cons': {
                        const held = rt.cell<readonly [number, List<number>], unknown>([
                            matched.items[0],
                            matched.items[1],
                        ] as unknown as readonly [number, List<number>]);
                        const tmp_6 = rt.scoped(held, () => {
                            tmp_3.replace(
                                markReported(
                                    {
                                        tag: 'cons',
                                        items: [
                                            (
                                                rt.read(held) as unknown as readonly [
                                                    number,
                                                    List<number>,
                                                ]
                                            )[0],
                                            (
                                                rt.read(held) as unknown as readonly [
                                                    number,
                                                    List<number>,
                                                ]
                                            )[1],
                                        ],
                                    },
                                    undefined,
                                ) as unknown as never,
                            );
                            tmp_3.finish();
                        });
                        head = tmp_6;
                        const tmp_7: Lens<null, number> = rt.borrow<null, number>(
                            head as Lens<unknown, unknown>,
                            [0],
                        );
                        const tmp_8: number = rt.move(
                            rt.borrow<number, number>(head as Lens<unknown, unknown>, [0]),
                        );
                        const tmp_9 = checkedInt(tmp_8 + 1);
                        rt.swap(tmp_7, tmp_9) as null;
                        const tmp_10: Lens<List<number>, List<number>> = rt.borrow<
                            List<number>,
                            List<number>
                        >(head as Lens<unknown, unknown>, [1]);
                        pending.push({
                            ok: () => {
                                tmp_6.finish();
                                tmp_2.finish();
                            },
                            lens: () => {
                                tmp_6.finish();
                                tmp_2.finish();
                            },
                            prepare: () => {},
                            raised: () => {},
                        });
                        tmp_10.replace(tmp_10.peek() as List<number> as unknown as List<number>);
                        xs = tmp_10 as unknown as Lens<List<number>, List<number>>;
                        continue tail;
                    }
                }
            }
        }
    } catch (error) {
        if (error instanceof LaminarThrow) drain(true);
        throw error;
    }
}

function program(): readonly [number, number, number] {
    let xs: unknown;
    let copy: unknown;
    const tmp: List<number> = { tag: 'nil', items: [] };
    const tmp_2: List<number> = { tag: 'cons', items: [3, tmp] };
    const tmp_3: List<number> = { tag: 'cons', items: [2, tmp_2] };
    const tmp_4: List<number> = { tag: 'cons', items: [1, tmp_3] };
    xs = tmp_4;

    const tmp_5: Lens<List<number>, List<number>> = rt.ref<List<number>, List<number>>(
        () => xs as List<number> | Empty,
        (v) => {
            xs = v;
        },
    );
    const tmp_6: (a0: Lens<List<number>, List<number>>) => List<number> = (
        a0: Lens<List<number>, List<number>>,
    ): List<number> => rt.copy(rt.read(a0));
    const tmp_7: List<number> = (() => {
        tmp_5.replace(tmp_5.peek() as List<number> as unknown as List<number>);
        return tmp_6(tmp_5);
    })();
    copy = tmp_7;

    const tmp_8: Lens<List<number>, List<number>> = rt.ref<List<number>, List<number>>(
        () => copy as List<number> | Empty,
        (v) => {
            copy = v;
        },
    );
    (() => {
        tmp_8.replace(tmp_8.peek() as List<number> as unknown as List<number>);
        return bump(tmp_8);
    })();
    const tmp_9: Lens<List<number>, List<number>> = rt.ref<List<number>, List<number>>(
        () => xs as List<number> | Empty,
        (v) => {
            xs = v;
        },
    );
    const tmp_10: (a0: Lens<List<number>, List<number>>) => List<number> = (
        a0: Lens<List<number>, List<number>>,
    ): List<number> => rt.copy(rt.read(a0));
    const tmp_11: List<number> = (() => {
        tmp_9.replace(tmp_9.peek() as List<number> as unknown as List<number>);
        return tmp_10(tmp_9);
    })();
    const tmp_12 = sum(tmp_11);
    const tmp_13: List<number> = (() => {
        const value = copy as List<number>;
        copy = EMPTY;
        return value;
    })();
    const tmp_14 = sum(tmp_13);
    const tmp_15: Lens<List<number>, List<number>> = rt.ref<List<number>, List<number>>(
        () => xs as List<number> | Empty,
        (v) => {
            xs = v;
        },
    );
    const tmp_16: (a0: Lens<List<number>, List<number>>) => List<number> = (
        a0: Lens<List<number>, List<number>>,
    ): List<number> => rt.copy(rt.read(a0));
    const tmp_17: List<number> = (() => {
        tmp_15.replace(tmp_15.peek() as List<number> as unknown as List<number>);
        return tmp_16(tmp_15);
    })();
    const tmp_19: readonly [number, number, number] = [tmp_12, tmp_14, sum(tmp_17)];
    return tmp_19;
}

export function disposalCount() {
    return rt.disposalCount();
}
export function main(host: TsHost = {}) {
    rt.setHost(host);
    return program();
}
export function* startProgram(host: TsHost = {}) {
    rt.setHost(host);
    return program();
}
