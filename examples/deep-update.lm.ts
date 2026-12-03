import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarTrap, LaminarThrow, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

type List<T> =
    | { readonly tag: 'nil'; readonly items: readonly [] }
    | { readonly tag: 'cons'; readonly items: readonly [T, List<T>] };
type Option<T> =
    | { readonly tag: 'Some'; readonly items: readonly [T] }
    | { readonly tag: 'None'; readonly items: readonly [] };

const rt = createRuntime({ debug: false });
function replace<T>(needle: T, repl: T, lst: Lens<List<T>, List<T>>): null {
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
            let needle_2: unknown;
            let repl_2: unknown;
            let lst_2: unknown;
            needle_2 = needle;
            repl_2 = repl;
            lst_2 = lst;
            const tmp: Lens<List<T>, List<T>> = rt.borrow<List<T>, List<T>>(
                lst_2 as Lens<unknown, unknown>,
                [],
            );
            const tmp_2 = tmp;

            const tmp_3: Lens<List<T>, List<T>> = rt.borrow<List<T>, List<T>>(
                lst_2 as Lens<unknown, unknown>,
                [],
            );
            {
                const matched: List<T> = rt.read(tmp_3) as List<T>;
                switch (matched['tag']) {
                    case 'cons': {
                        let one: readonly [T, List<T>] | Empty = [
                            matched.items[0],
                            matched.items[1],
                        ] as readonly [T, List<T>];
                        const tmp_4 = () => {
                            tmp_3.replace(
                                markReported(
                                    {
                                        tag: 'cons',
                                        items: [
                                            (one as readonly [T, List<T>])[0],
                                            (one as readonly [T, List<T>])[1],
                                        ],
                                    },
                                    undefined,
                                ) as unknown as never,
                            );
                            tmp_3.finish();
                        };
                        const tmp_5 = rt.ref<readonly [T, List<T>]>(
                            () => one,
                            (v) => {
                                one = v;
                            },
                        );
                        const tmp_6: Lens<T, T> = rt.project<T, T>(tmp_5, [0]);
                        const tmp_7: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                            rt.copy(rt.read(a0));
                        const tmp_8: T = (() => {
                            tmp_6.replace(tmp_6.peek() as T as unknown as T);
                            return tmp_7(tmp_6);
                        })();
                        const tmp_9: Lens<T, T> = rt.ref<T, T>(
                            () => needle_2 as T | Empty,
                            (v) => {
                                needle_2 = v;
                            },
                        );
                        const tmp_10: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                            rt.copy(rt.read(a0));
                        const tmp_11: T = (() => {
                            tmp_9.replace(tmp_9.peek() as T as unknown as T);
                            return tmp_10(tmp_9);
                        })();
                        const tmp_12: boolean = scalarEqual(tmp_8, tmp_11);
                        {
                            const matched: boolean = tmp_12 as boolean;
                            if (matched) {
                                const tmp_13: T = (() => {
                                    const value = repl_2 as T;
                                    repl_2 = EMPTY;
                                    return value;
                                })();
                                one = rt.setPath(one, [0], tmp_13) as readonly [T, List<T>] | Empty;
                                tmp_4();
                                tmp_2.finish();
                                return settle(null);
                            } else {
                                const tmp_14: Lens<List<T>, List<T>> = rt.project<List<T>, List<T>>(
                                    tmp_5,
                                    [1],
                                );
                                const tmp_15: T = (() => {
                                    const value = needle_2 as T;
                                    needle_2 = EMPTY;
                                    return value;
                                })();
                                const tmp_16: T = (() => {
                                    const value = repl_2 as T;
                                    repl_2 = EMPTY;
                                    return value;
                                })();
                                {
                                    const complete = () => {
                                        tmp_4();
                                        tmp_2.finish();
                                    };
                                    pending.push({
                                        ok: complete,
                                        lens: complete,
                                        prepare: () => {},
                                        raised: () => {},
                                    });
                                }
                                tmp_14.replace(tmp_14.peek() as List<T> as unknown as List<T>);
                                needle = tmp_15 as unknown as T;
                                repl = tmp_16 as unknown as T;
                                lst = tmp_14 as unknown as Lens<List<T>, List<T>>;
                                continue tail;
                            }
                        }
                    }
                    case 'nil': {
                        tmp_3.replace(
                            markReported({ tag: 'nil', items: [] }, undefined) as unknown as never,
                        );
                        tmp_3.finish();
                        tmp_2.finish();
                        return settle(null);
                    }
                }
            }
        }
    } catch (error) {
        if (error instanceof LaminarThrow) drain(true);
        throw error;
    }
}
function find<T>(needle: T, lst: Lens<List<T>, List<T>>): Lens<Option<T>, Option<T>> {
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
    const settle = (result: Lens<Option<T>, Option<T>>): Lens<Option<T>, Option<T>> => {
        for (let k = pending.length - 1; k >= 0; k--) pending[k]!.prepare();
        return rt.scoped(result, () => drain(false, true));
    };
    try {
        tail: while (true) {
            let needle_2: unknown;
            let lst_2: unknown;
            needle_2 = needle;
            lst_2 = lst;
            const tmp: Lens<List<T>, List<T>> = rt.borrow<List<T>, List<T>>(
                lst_2 as Lens<unknown, unknown>,
                [],
            );
            const tmp_2 = tmp;

            const tmp_3: Lens<List<T>, List<T>> = rt.borrow<List<T>, List<T>>(
                lst_2 as Lens<unknown, unknown>,
                [],
            );
            {
                const matched: List<T> = rt.read(tmp_3) as List<T>;
                switch (matched['tag']) {
                    case 'cons': {
                        let one: readonly [T, List<T>] | Empty = [
                            matched.items[0],
                            matched.items[1],
                        ] as readonly [T, List<T>];
                        const tmp_4 = () => {
                            tmp_3.replace(
                                markReported(
                                    {
                                        tag: 'cons',
                                        items: [
                                            (one as readonly [T, List<T>])[0],
                                            (one as readonly [T, List<T>])[1],
                                        ],
                                    },
                                    undefined,
                                ) as unknown as never,
                            );
                            tmp_3.finish();
                        };
                        const tmp_5 = rt.ref<readonly [T, List<T>]>(
                            () => one,
                            (v) => {
                                one = v;
                            },
                        );
                        const tmp_6: Lens<T, T> = rt.project<T, T>(tmp_5, [0]);
                        const tmp_7: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                            rt.copy(rt.read(a0));
                        const tmp_8: T = (() => {
                            tmp_6.replace(tmp_6.peek() as T as unknown as T);
                            return tmp_7(tmp_6);
                        })();
                        const tmp_9: Lens<T, T> = rt.ref<T, T>(
                            () => needle_2 as T | Empty,
                            (v) => {
                                needle_2 = v;
                            },
                        );
                        const tmp_10: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                            rt.copy(rt.read(a0));
                        const tmp_11: T = (() => {
                            tmp_9.replace(tmp_9.peek() as T as unknown as T);
                            return tmp_10(tmp_9);
                        })();
                        const tmp_12: boolean = scalarEqual(tmp_8, tmp_11);
                        {
                            const matched: boolean = tmp_12 as boolean;
                            if (matched) {
                                const tmp_13: Lens<T, T> = rt.project<T, T>(tmp_5, [0]);
                                return settle(
                                    rt.scoped(
                                        rt.constructorLens(
                                            'Some',
                                            [tmp_13] as const,
                                            undefined,
                                        ) as Lens<Option<T>, Option<T>>,
                                        () => {
                                            tmp_4();
                                            tmp_2.finish();
                                        },
                                    ),
                                );
                            } else {
                                const tmp_14: Lens<List<T>, List<T>> = rt.project<List<T>, List<T>>(
                                    tmp_5,
                                    [1],
                                );
                                const tmp_15: T = (() => {
                                    const value = needle_2 as T;
                                    needle_2 = EMPTY;
                                    return value;
                                })();
                                {
                                    const complete = () => {
                                        tmp_14.finish();
                                        tmp_4();
                                        tmp_2.finish();
                                    };
                                    pending.push({
                                        ok: complete,
                                        lens: complete,
                                        prepare: () => {},
                                        raised: () => {
                                            tmp_14.finish();
                                        },
                                    });
                                }
                                tmp_14.replace(tmp_14.peek() as List<T> as unknown as List<T>);
                                needle = tmp_15 as unknown as T;
                                lst = tmp_14 as unknown as Lens<List<T>, List<T>>;
                                continue tail;
                            }
                        }
                    }
                    case 'nil': {
                        return settle(
                            rt.scoped(
                                rt.constructorLens('None', [] as const, undefined) as Lens<
                                    Option<T>,
                                    Option<T>
                                >,
                                () => {
                                    tmp_3.replace(
                                        markReported(
                                            { tag: 'nil', items: [] },
                                            undefined,
                                        ) as unknown as never,
                                    );
                                    tmp_3.finish();
                                    tmp_2.finish();
                                },
                            ),
                        );
                    }
                }
            }
        }
    } catch (error) {
        if (error instanceof LaminarThrow) drain(true);
        throw error;
    }
}

function program(): List<number> {
    let x: unknown;
    let tmp_11: unknown;
    const tmp: List<number> = { tag: 'nil', items: [] };
    const tmp_2: List<number> = { tag: 'cons', items: [4, tmp] };
    const tmp_3: List<number> = { tag: 'cons', items: [3, tmp_2] };
    const tmp_4: List<number> = { tag: 'cons', items: [2, tmp_3] };
    const tmp_5: List<number> = { tag: 'cons', items: [1, tmp_4] };
    x = tmp_5;

    const tmp_6: Lens<List<number>, List<number>> = rt.ref<List<number>, List<number>>(
        () => x as List<number> | Empty,
        (v) => {
            x = v;
        },
    );
    (() => {
        tmp_6.replace(tmp_6.peek() as List<number> as unknown as List<number>);
        return replace<number>(2, 5, tmp_6);
    })();
    const tmp_7: Lens<List<number>, List<number>> = rt.ref<List<number>, List<number>>(
        () => x as List<number> | Empty,
        (v) => {
            x = v;
        },
    );
    const tmp_8: Lens<Option<number>, Option<number>> = (() => {
        tmp_7.replace(tmp_7.peek() as List<number> as unknown as List<number>);
        let result: Lens<Option<number>, Option<number>>;
        try {
            result = find<number>(3, tmp_7);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_7.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp_7.finish();
        });
    })();
    let tmp_9: null;
    {
        const tmp_10 = tmp_8;

        tmp_11 = tmp_10;

        const tmp_12: Lens<Option<number>, Option<number>> = rt.borrow<
            Option<number>,
            Option<number>
        >(tmp_11 as Lens<unknown, unknown>, []);
        let tmp_13: null;
        {
            const matched: Option<number> = rt.read(tmp_12) as Option<number>;
            switch (matched['tag']) {
                case 'Some': {
                    let one: number | Empty = matched.items[0] as number;
                    const tmp_14 = () => {
                        tmp_12.replace(
                            markReported(
                                { tag: 'Some', items: [one as number] },
                                undefined,
                            ) as unknown as never,
                        );
                        tmp_12.finish();
                    };
                    one = rt.setPath(one, [], 3) as number | Empty;
                    let tmp_15: null;
                    {
                        tmp_15 = null;
                    }
                    tmp_14();
                    tmp_13 = tmp_15;

                    break;
                }
                case 'None': {
                    tmp_12.replace(
                        markReported({ tag: 'None', items: [] }, undefined) as unknown as never,
                    );
                    tmp_12.finish();
                    tmp_13 = null;

                    break;
                }
            }
        }
        tmp_10.finish();
        tmp_9 = tmp_13;
    }
    const tmp_17: List<number> = (() => {
        const value = x as List<number>;
        x = EMPTY;
        return value;
    })();
    return tmp_17;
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
