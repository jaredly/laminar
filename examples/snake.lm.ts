import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarTrap, LaminarThrow, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

type List<T> =
    | { readonly tag: 'nil'; readonly items: readonly [] }
    | { readonly tag: 'cons'; readonly items: readonly [T, List<T>] };
type T_2 = unknown;
const rt = createRuntime({ debug: false });
function width(): number {
    return 20;
}
function height(): number {
    return 10;
}
function contains<T>(body: List<T>, spot: T): boolean {
    tail: while (true) {
        let body_2: unknown;
        let spot_2: unknown;
        let segment: unknown;
        let rest: unknown;
        body_2 = body;
        spot_2 = spot;
        const tmp: Lens<List<T>, List<T>> = rt.project<List<T>, List<T>>(
            rt.ref<unknown, unknown>(
                () => body_2,
                (v) => {
                    body_2 = v;
                },
            ),
            [],
        );
        const tmp_2: (a0: Lens<List<T>, List<T>>) => List<T> = (
            a0: Lens<List<T>, List<T>>,
        ): List<T> => rt.copy(rt.read(a0));
        const tmp_3: List<T> = (() => {
            tmp.replace(tmp.peek() as List<T> as unknown as List<T>);
            let result: List<T>;
            try {
                result = tmp_2(tmp);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                tmp.finish();
                throw error;
            }
            tmp.finish();
            return result;
        })();
        {
            const matched: List<T> = tmp_3 as List<T>;
            switch (matched['tag']) {
                case 'nil': {
                    return false;
                }
                case 'cons': {
                    segment = matched.items[0];
                    rest = matched.items[1];
                    const tmp_4: (a0: T, a1: T) => boolean = (a0: T, a1: T): boolean =>
                        scalarEqual(a0, a1);
                    const tmp_5: Lens<T, T> = rt.project<T, T>(
                        rt.ref<unknown, unknown>(
                            () => segment,
                            (v) => {
                                segment = v;
                            },
                        ),
                        [],
                    );
                    const tmp_6: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                        rt.copy(rt.read(a0));
                    const tmp_7: T = (() => {
                        tmp_5.replace(tmp_5.peek() as T as unknown as T);
                        let result: T;
                        try {
                            result = tmp_6(tmp_5);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            tmp_5.finish();
                            throw error;
                        }
                        tmp_5.finish();
                        return result;
                    })();
                    const tmp_8: Lens<T, T> = rt.project<T, T>(
                        rt.ref<unknown, unknown>(
                            () => spot_2,
                            (v) => {
                                spot_2 = v;
                            },
                        ),
                        [],
                    );
                    const tmp_9: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                        rt.copy(rt.read(a0));
                    const tmp_10: T = (() => {
                        tmp_8.replace(tmp_8.peek() as T as unknown as T);
                        let result: T;
                        try {
                            result = tmp_9(tmp_8);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            tmp_8.finish();
                            throw error;
                        }
                        tmp_8.finish();
                        return result;
                    })();
                    const tmp_11: boolean = tmp_4(tmp_7, tmp_10);
                    {
                        const matched: boolean = tmp_11 as boolean;
                        if (matched) {
                            return true;
                        } else {
                            const tmp_12: Lens<List<T>, List<T>> = rt.project<List<T>, List<T>>(
                                rt.ref<unknown, unknown>(
                                    () => rest,
                                    (v) => {
                                        rest = v;
                                    },
                                ),
                                [],
                            );
                            const tmp_13: (a0: Lens<List<T>, List<T>>) => List<T> = (
                                a0: Lens<List<T>, List<T>>,
                            ): List<T> => rt.copy(rt.read(a0));
                            const tmp_14: List<T> = (() => {
                                tmp_12.replace(tmp_12.peek() as List<T> as unknown as List<T>);
                                let result: List<T>;
                                try {
                                    result = tmp_13(tmp_12);
                                } catch (error) {
                                    if (!(error instanceof LaminarThrow)) throw error;
                                    tmp_12.finish();
                                    throw error;
                                }
                                tmp_12.finish();
                                return result;
                            })();
                            const tmp_15: Lens<T, T> = rt.project<T, T>(
                                rt.ref<unknown, unknown>(
                                    () => spot_2,
                                    (v) => {
                                        spot_2 = v;
                                    },
                                ),
                                [],
                            );
                            const tmp_16: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                                rt.copy(rt.read(a0));
                            const tmp_17: T = (() => {
                                tmp_15.replace(tmp_15.peek() as T as unknown as T);
                                let result: T;
                                try {
                                    result = tmp_16(tmp_15);
                                } catch (error) {
                                    if (!(error instanceof LaminarThrow)) throw error;
                                    tmp_15.finish();
                                    throw error;
                                }
                                tmp_15.finish();
                                return result;
                            })();
                            body = tmp_14 as unknown as List<T>;
                            spot = tmp_17 as unknown as T;
                            continue tail;
                        }
                    }
                }
            }
        }
    }
}
function dropLast<T>(body: List<T>): List<T> {
    let body_2: unknown;
    let segment: unknown;
    let rest: unknown;
    body_2 = body;
    const tmp: Lens<List<T>, List<T>> = rt.project<List<T>, List<T>>(
        rt.ref<unknown, unknown>(
            () => body_2,
            (v) => {
                body_2 = v;
            },
        ),
        [],
    );
    const tmp_2: (a0: Lens<List<T>, List<T>>) => List<T> = (a0: Lens<List<T>, List<T>>): List<T> =>
        rt.copy(rt.read(a0));
    const tmp_3: List<T> = (() => {
        tmp.replace(tmp.peek() as List<T> as unknown as List<T>);
        let result: List<T>;
        try {
            result = tmp_2(tmp);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp.finish();
            throw error;
        }
        tmp.finish();
        return result;
    })();
    {
        const matched: List<T> = tmp_3 as List<T>;
        if (matched.tag === 'nil' && true) {
            const tmp_4: List<T> = { tag: 'nil', items: [] };
            return tmp_4;
        } else if (matched.tag === 'cons' && true && matched.items[1].tag === 'nil' && true) {
            rt.dispose(matched.items[0]);
            const tmp_5: List<T> = { tag: 'nil', items: [] };
            return tmp_5;
        } else if (matched.tag === 'cons' && true && true) {
            segment = matched.items[0];
            rest = matched.items[1];
            const tmp_6: Lens<T, T> = rt.project<T, T>(
                rt.ref<unknown, unknown>(
                    () => segment,
                    (v) => {
                        segment = v;
                    },
                ),
                [],
            );
            const tmp_7: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T => rt.copy(rt.read(a0));
            const tmp_8: T = (() => {
                tmp_6.replace(tmp_6.peek() as T as unknown as T);
                let result: T;
                try {
                    result = tmp_7(tmp_6);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_6.finish();
                    throw error;
                }
                tmp_6.finish();
                return result;
            })();
            const tmp_9: Lens<List<T>, List<T>> = rt.project<List<T>, List<T>>(
                rt.ref<unknown, unknown>(
                    () => rest,
                    (v) => {
                        rest = v;
                    },
                ),
                [],
            );
            const tmp_10: (a0: Lens<List<T>, List<T>>) => List<T> = (
                a0: Lens<List<T>, List<T>>,
            ): List<T> => rt.copy(rt.read(a0));
            const tmp_11: List<T> = (() => {
                tmp_9.replace(tmp_9.peek() as List<T> as unknown as List<T>);
                let result: List<T>;
                try {
                    result = tmp_10(tmp_9);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_9.finish();
                    throw error;
                }
                tmp_9.finish();
                return result;
            })();
            const tmp_12: List<T> = dropLast<T>(tmp_11);
            const tmp_13: List<T> = { tag: 'cons', items: [tmp_8, tmp_12] };
            return tmp_13;
        } else {
            throw new LaminarTrap('unmatched-case');
        }
    }
}
function placeFood(body: List<readonly [number, number]>): readonly [number, number] {
    tail: while (true) {
        let body_2: unknown;
        let spot: unknown;
        body_2 = body;
        const tmp: (a0: number) => number = (a0: number): number => rt.random(a0, false) as number;
        const tmp_2 = width();
        const tmp_3: number = (() => {
            let result: number;
            try {
                result = tmp(tmp_2);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                throw error;
            }
            return result;
        })();
        const tmp_4: (a0: number) => number = (a0: number): number =>
            rt.random(a0, false) as number;
        const tmp_5 = height();
        const tmp_6: number = (() => {
            let result: number;
            try {
                result = tmp_4(tmp_5);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                rt.dispose(tmp_3);
                throw error;
            }
            return result;
        })();
        const tmp_7: readonly [number, number] = [tmp_3, tmp_6];
        spot = tmp_7;

        const tmp_8: Lens<
            List<readonly [number, number]>,
            List<readonly [number, number]>
        > = rt.project<List<readonly [number, number]>, List<readonly [number, number]>>(
            rt.ref<unknown, unknown>(
                () => body_2,
                (v) => {
                    body_2 = v;
                },
            ),
            [],
        );
        const tmp_9: (
            a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
        ) => List<readonly [number, number]> = (
            a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
        ): List<readonly [number, number]> => rt.copy(rt.read(a0));
        const tmp_10: List<readonly [number, number]> = (() => {
            tmp_8.replace(
                tmp_8.peek() as List<readonly [number, number]> as unknown as List<
                    readonly [number, number]
                >,
            );
            let result: List<readonly [number, number]>;
            try {
                result = tmp_9(tmp_8);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                tmp_8.finish();
                throw error;
            }
            tmp_8.finish();
            return result;
        })();
        const tmp_11: Lens<readonly [number, number], readonly [number, number]> = rt.project<
            readonly [number, number],
            readonly [number, number]
        >(
            rt.ref<unknown, unknown>(
                () => spot,
                (v) => {
                    spot = v;
                },
            ),
            [],
        );
        const tmp_12: (
            a0: Lens<readonly [number, number], readonly [number, number]>,
        ) => readonly [number, number] = (
            a0: Lens<readonly [number, number], readonly [number, number]>,
        ): readonly [number, number] => rt.copy(rt.read(a0));
        const tmp_13: readonly [number, number] = (() => {
            tmp_11.replace([
                (tmp_11.peek() as readonly [number, number])[0],
                (tmp_11.peek() as readonly [number, number])[1],
            ] as unknown as readonly [number, number]);
            let result: readonly [number, number];
            try {
                result = tmp_12(tmp_11);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                tmp_11.finish();
                throw error;
            }
            tmp_11.finish();
            return result;
        })();
        const tmp_14 = contains<readonly [number, number]>(tmp_10, tmp_13);
        {
            const matched: boolean = tmp_14 as boolean;
            if (matched) {
                const tmp_15: Lens<
                    List<readonly [number, number]>,
                    List<readonly [number, number]>
                > = rt.project<List<readonly [number, number]>, List<readonly [number, number]>>(
                    rt.ref<unknown, unknown>(
                        () => body_2,
                        (v) => {
                            body_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_16: (
                    a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
                ) => List<readonly [number, number]> = (
                    a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
                ): List<readonly [number, number]> => rt.copy(rt.read(a0));
                const tmp_17: List<readonly [number, number]> = (() => {
                    tmp_15.replace(
                        tmp_15.peek() as List<readonly [number, number]> as unknown as List<
                            readonly [number, number]
                        >,
                    );
                    let result: List<readonly [number, number]>;
                    try {
                        result = tmp_16(tmp_15);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_15.finish();
                        throw error;
                    }
                    tmp_15.finish();
                    return result;
                })();
                body = tmp_17 as unknown as List<readonly [number, number]>;
                continue tail;
            } else {
                const tmp_18: Lens<readonly [number, number], readonly [number, number]> =
                    rt.project<readonly [number, number], readonly [number, number]>(
                        rt.ref<unknown, unknown>(
                            () => spot,
                            (v) => {
                                spot = v;
                            },
                        ),
                        [],
                    );
                const tmp_19: (
                    a0: Lens<readonly [number, number], readonly [number, number]>,
                ) => readonly [number, number] = (
                    a0: Lens<readonly [number, number], readonly [number, number]>,
                ): readonly [number, number] => rt.copy(rt.read(a0));
                const tmp_20: readonly [number, number] = (() => {
                    tmp_18.replace([
                        (tmp_18.peek() as readonly [number, number])[0],
                        (tmp_18.peek() as readonly [number, number])[1],
                    ] as unknown as readonly [number, number]);
                    let result: readonly [number, number];
                    try {
                        result = tmp_19(tmp_18);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_18.finish();
                        throw error;
                    }
                    tmp_18.finish();
                    return result;
                })();
                return tmp_20;
            }
        }
    }
}
function cell<T>(spot: T, body: List<T>, food: T): string {
    let spot_2: unknown;
    let body_2: unknown;
    let food_2: unknown;
    let head: unknown;
    spot_2 = spot;
    body_2 = body;
    food_2 = food;
    const tmp: Lens<List<T>, List<T>> = rt.project<List<T>, List<T>>(
        rt.ref<unknown, unknown>(
            () => body_2,
            (v) => {
                body_2 = v;
            },
        ),
        [],
    );
    const tmp_2: (a0: Lens<List<T>, List<T>>) => List<T> = (a0: Lens<List<T>, List<T>>): List<T> =>
        rt.copy(rt.read(a0));
    const tmp_3: List<T> = (() => {
        tmp.replace(tmp.peek() as List<T> as unknown as List<T>);
        let result: List<T>;
        try {
            result = tmp_2(tmp);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp.finish();
            throw error;
        }
        tmp.finish();
        return result;
    })();
    {
        const matched: List<T> = tmp_3 as List<T>;
        switch (matched['tag']) {
            case 'cons': {
                head = matched.items[0];
                rt.dispose(matched.items[1]);
                const tmp_4: (a0: T, a1: T) => boolean = (a0: T, a1: T): boolean =>
                    scalarEqual(a0, a1);
                const tmp_5: Lens<T, T> = rt.project<T, T>(
                    rt.ref<unknown, unknown>(
                        () => spot_2,
                        (v) => {
                            spot_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_6: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T => rt.copy(rt.read(a0));
                const tmp_7: T = (() => {
                    tmp_5.replace(tmp_5.peek() as T as unknown as T);
                    let result: T;
                    try {
                        result = tmp_6(tmp_5);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_5.finish();
                        throw error;
                    }
                    tmp_5.finish();
                    return result;
                })();
                const tmp_8: Lens<T, T> = rt.project<T, T>(
                    rt.ref<unknown, unknown>(
                        () => head,
                        (v) => {
                            head = v;
                        },
                    ),
                    [],
                );
                const tmp_9: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T => rt.copy(rt.read(a0));
                const tmp_10: T = (() => {
                    tmp_8.replace(tmp_8.peek() as T as unknown as T);
                    let result: T;
                    try {
                        result = tmp_9(tmp_8);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_8.finish();
                        throw error;
                    }
                    tmp_8.finish();
                    return result;
                })();
                const tmp_11: boolean = tmp_4(tmp_7, tmp_10);
                {
                    const matched: boolean = tmp_11 as boolean;
                    if (matched) {
                        const tmp_12: string = 'O';
                        return tmp_12;
                    } else {
                        const tmp_13: Lens<List<T>, List<T>> = rt.project<List<T>, List<T>>(
                            rt.ref<unknown, unknown>(
                                () => body_2,
                                (v) => {
                                    body_2 = v;
                                },
                            ),
                            [],
                        );
                        const tmp_14: (a0: Lens<List<T>, List<T>>) => List<T> = (
                            a0: Lens<List<T>, List<T>>,
                        ): List<T> => rt.copy(rt.read(a0));
                        const tmp_15: List<T> = (() => {
                            tmp_13.replace(tmp_13.peek() as List<T> as unknown as List<T>);
                            let result: List<T>;
                            try {
                                result = tmp_14(tmp_13);
                            } catch (error) {
                                if (!(error instanceof LaminarThrow)) throw error;
                                tmp_13.finish();
                                throw error;
                            }
                            tmp_13.finish();
                            return result;
                        })();
                        const tmp_16: Lens<T, T> = rt.project<T, T>(
                            rt.ref<unknown, unknown>(
                                () => spot_2,
                                (v) => {
                                    spot_2 = v;
                                },
                            ),
                            [],
                        );
                        const tmp_17: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                            rt.copy(rt.read(a0));
                        const tmp_18: T = (() => {
                            tmp_16.replace(tmp_16.peek() as T as unknown as T);
                            let result: T;
                            try {
                                result = tmp_17(tmp_16);
                            } catch (error) {
                                if (!(error instanceof LaminarThrow)) throw error;
                                tmp_16.finish();
                                throw error;
                            }
                            tmp_16.finish();
                            return result;
                        })();
                        const tmp_19 = contains<T>(tmp_15, tmp_18);
                        {
                            const matched: boolean = tmp_19 as boolean;
                            if (matched) {
                                const tmp_20: string = 'o';
                                return tmp_20;
                            } else {
                                const tmp_21: (a0: T, a1: T) => boolean = (a0: T, a1: T): boolean =>
                                    scalarEqual(a0, a1);
                                const tmp_22: Lens<T, T> = rt.project<T, T>(
                                    rt.ref<unknown, unknown>(
                                        () => spot_2,
                                        (v) => {
                                            spot_2 = v;
                                        },
                                    ),
                                    [],
                                );
                                const tmp_23: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                                    rt.copy(rt.read(a0));
                                const tmp_24: T = (() => {
                                    tmp_22.replace(tmp_22.peek() as T as unknown as T);
                                    let result: T;
                                    try {
                                        result = tmp_23(tmp_22);
                                    } catch (error) {
                                        if (!(error instanceof LaminarThrow)) throw error;
                                        tmp_22.finish();
                                        throw error;
                                    }
                                    tmp_22.finish();
                                    return result;
                                })();
                                const tmp_25: Lens<T, T> = rt.project<T, T>(
                                    rt.ref<unknown, unknown>(
                                        () => food_2,
                                        (v) => {
                                            food_2 = v;
                                        },
                                    ),
                                    [],
                                );
                                const tmp_26: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                                    rt.copy(rt.read(a0));
                                const tmp_27: T = (() => {
                                    tmp_25.replace(tmp_25.peek() as T as unknown as T);
                                    let result: T;
                                    try {
                                        result = tmp_26(tmp_25);
                                    } catch (error) {
                                        if (!(error instanceof LaminarThrow)) throw error;
                                        tmp_25.finish();
                                        throw error;
                                    }
                                    tmp_25.finish();
                                    return result;
                                })();
                                const tmp_28: boolean = tmp_21(tmp_24, tmp_27);
                                {
                                    const matched: boolean = tmp_28 as boolean;
                                    if (matched) {
                                        const tmp_29: string = '*';
                                        return tmp_29;
                                    } else {
                                        const tmp_30: string = '.';
                                        return tmp_30;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            case 'nil': {
                const tmp_31: string = '.';
                return tmp_31;
            }
        }
    }
}
function rowText<T>(
    x: number,
    y: T,
    body: List<readonly [number, T]>,
    food: readonly [number, T],
): string {
    let x_2: unknown;
    let y_2: unknown;
    let body_2: unknown;
    let food_2: unknown;
    x_2 = x;
    y_2 = y;
    body_2 = body;
    food_2 = food;
    const tmp: (a0: number, a1: number) => boolean = (a0: number, a1: number): boolean => a0 >= a1;
    const tmp_2: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => x_2,
            (v) => {
                x_2 = v;
            },
        ),
        [],
    );
    const tmp_3: (a0: Lens<number, number>) => number = (a0: Lens<number, number>): number =>
        rt.copy(rt.read(a0));
    const tmp_4: number = (() => {
        tmp_2.replace(tmp_2.peek() as number as unknown as number);
        let result: number;
        try {
            result = tmp_3(tmp_2);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_2.finish();
            throw error;
        }
        tmp_2.finish();
        return result;
    })();
    const tmp_5 = width();
    const tmp_6: boolean = tmp(tmp_4, tmp_5);
    {
        const matched: boolean = tmp_6 as boolean;
        if (matched) {
            const tmp_7: string = '';
            return tmp_7;
        } else {
            const tmp_8: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => x_2,
                    (v) => {
                        x_2 = v;
                    },
                ),
                [],
            );
            const tmp_9: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
            const tmp_10: number = (() => {
                tmp_8.replace(tmp_8.peek() as number as unknown as number);
                let result: number;
                try {
                    result = tmp_9(tmp_8);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_8.finish();
                    throw error;
                }
                tmp_8.finish();
                return result;
            })();
            const tmp_11: Lens<T, T> = rt.project<T, T>(
                rt.ref<unknown, unknown>(
                    () => y_2,
                    (v) => {
                        y_2 = v;
                    },
                ),
                [],
            );
            const tmp_12: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T => rt.copy(rt.read(a0));
            const tmp_13: T = (() => {
                tmp_11.replace(tmp_11.peek() as T as unknown as T);
                let result: T;
                try {
                    result = tmp_12(tmp_11);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_11.finish();
                    throw error;
                }
                tmp_11.finish();
                return result;
            })();
            const tmp_14: readonly [number, T] = [tmp_10, tmp_13];
            const tmp_15: Lens<List<readonly [number, T]>, List<readonly [number, T]>> = rt.project<
                List<readonly [number, T]>,
                List<readonly [number, T]>
            >(
                rt.ref<unknown, unknown>(
                    () => body_2,
                    (v) => {
                        body_2 = v;
                    },
                ),
                [],
            );
            const tmp_16: (
                a0: Lens<List<readonly [number, T]>, List<readonly [number, T]>>,
            ) => List<readonly [number, T]> = (
                a0: Lens<List<readonly [number, T]>, List<readonly [number, T]>>,
            ): List<readonly [number, T]> => rt.copy(rt.read(a0));
            const tmp_17: List<readonly [number, T]> = (() => {
                tmp_15.replace(
                    tmp_15.peek() as List<readonly [number, T]> as unknown as List<
                        readonly [number, T]
                    >,
                );
                let result: List<readonly [number, T]>;
                try {
                    result = tmp_16(tmp_15);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_15.finish();
                    throw error;
                }
                tmp_15.finish();
                return result;
            })();
            const tmp_18: Lens<readonly [number, T], readonly [number, T]> = rt.project<
                readonly [number, T],
                readonly [number, T]
            >(
                rt.ref<unknown, unknown>(
                    () => food_2,
                    (v) => {
                        food_2 = v;
                    },
                ),
                [],
            );
            const tmp_19: (
                a0: Lens<readonly [number, T], readonly [number, T]>,
            ) => readonly [number, T] = (
                a0: Lens<readonly [number, T], readonly [number, T]>,
            ): readonly [number, T] => rt.copy(rt.read(a0));
            const tmp_20: readonly [number, T] = (() => {
                tmp_18.replace([
                    (tmp_18.peek() as readonly [number, T])[0],
                    (tmp_18.peek() as readonly [number, T])[1],
                ] as unknown as readonly [number, T]);
                let result: readonly [number, T];
                try {
                    result = tmp_19(tmp_18);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_18.finish();
                    throw error;
                }
                tmp_18.finish();
                return result;
            })();
            const tmp_21 = cell<readonly [number, T]>(tmp_14, tmp_17, tmp_20);
            const tmp_22: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                checkedInt(a0 + a1);
            const tmp_23: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => x_2,
                    (v) => {
                        x_2 = v;
                    },
                ),
                [],
            );
            const tmp_24: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
            const tmp_25: number = (() => {
                tmp_23.replace(tmp_23.peek() as number as unknown as number);
                let result: number;
                try {
                    result = tmp_24(tmp_23);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_23.finish();
                    throw error;
                }
                tmp_23.finish();
                return result;
            })();
            const tmp_26: number = tmp_22(tmp_25, 1);
            const tmp_27: Lens<T, T> = rt.project<T, T>(
                rt.ref<unknown, unknown>(
                    () => y_2,
                    (v) => {
                        y_2 = v;
                    },
                ),
                [],
            );
            const tmp_28: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T => rt.copy(rt.read(a0));
            const tmp_29: T = (() => {
                tmp_27.replace(tmp_27.peek() as T as unknown as T);
                let result: T;
                try {
                    result = tmp_28(tmp_27);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_27.finish();
                    throw error;
                }
                tmp_27.finish();
                return result;
            })();
            const tmp_30: Lens<List<readonly [number, T]>, List<readonly [number, T]>> = rt.project<
                List<readonly [number, T]>,
                List<readonly [number, T]>
            >(
                rt.ref<unknown, unknown>(
                    () => body_2,
                    (v) => {
                        body_2 = v;
                    },
                ),
                [],
            );
            const tmp_31: (
                a0: Lens<List<readonly [number, T]>, List<readonly [number, T]>>,
            ) => List<readonly [number, T]> = (
                a0: Lens<List<readonly [number, T]>, List<readonly [number, T]>>,
            ): List<readonly [number, T]> => rt.copy(rt.read(a0));
            const tmp_32: List<readonly [number, T]> = (() => {
                tmp_30.replace(
                    tmp_30.peek() as List<readonly [number, T]> as unknown as List<
                        readonly [number, T]
                    >,
                );
                let result: List<readonly [number, T]>;
                try {
                    result = tmp_31(tmp_30);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_30.finish();
                    throw error;
                }
                tmp_30.finish();
                return result;
            })();
            const tmp_33: Lens<readonly [number, T], readonly [number, T]> = rt.project<
                readonly [number, T],
                readonly [number, T]
            >(
                rt.ref<unknown, unknown>(
                    () => food_2,
                    (v) => {
                        food_2 = v;
                    },
                ),
                [],
            );
            const tmp_34: (
                a0: Lens<readonly [number, T], readonly [number, T]>,
            ) => readonly [number, T] = (
                a0: Lens<readonly [number, T], readonly [number, T]>,
            ): readonly [number, T] => rt.copy(rt.read(a0));
            const tmp_35: readonly [number, T] = (() => {
                tmp_33.replace([
                    (tmp_33.peek() as readonly [number, T])[0],
                    (tmp_33.peek() as readonly [number, T])[1],
                ] as unknown as readonly [number, T]);
                let result: readonly [number, T];
                try {
                    result = tmp_34(tmp_33);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_33.finish();
                    throw error;
                }
                tmp_33.finish();
                return result;
            })();
            const tmp_36 = rowText<T>(tmp_26, tmp_29, tmp_32, tmp_35);
            const tmp_37: string = '' + scalarDisplay(tmp_21) + '' + scalarDisplay(tmp_36) + '';
            return tmp_37;
        }
    }
}
function drawRows(
    y: number,
    body: List<readonly [number, number]>,
    food: readonly [number, number],
): null {
    tail: while (true) {
        let y_2: unknown;
        let body_2: unknown;
        let food_2: unknown;
        y_2 = y;
        body_2 = body;
        food_2 = food;
        const tmp: (a0: number, a1: number) => boolean = (a0: number, a1: number): boolean =>
            a0 >= a1;
        const tmp_2: Lens<number, number> = rt.project<number, number>(
            rt.ref<unknown, unknown>(
                () => y_2,
                (v) => {
                    y_2 = v;
                },
            ),
            [],
        );
        const tmp_3: (a0: Lens<number, number>) => number = (a0: Lens<number, number>): number =>
            rt.copy(rt.read(a0));
        const tmp_4: number = (() => {
            tmp_2.replace(tmp_2.peek() as number as unknown as number);
            let result: number;
            try {
                result = tmp_3(tmp_2);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                tmp_2.finish();
                throw error;
            }
            tmp_2.finish();
            return result;
        })();
        const tmp_5 = height();
        const tmp_6: boolean = tmp(tmp_4, tmp_5);
        {
            const matched: boolean = tmp_6 as boolean;
            if (matched) {
                return null;
            } else {
                const tmp_7: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
                const tmp_8: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => y_2,
                        (v) => {
                            y_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_9: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_10: number = (() => {
                    tmp_8.replace(tmp_8.peek() as number as unknown as number);
                    let result: number;
                    try {
                        result = tmp_9(tmp_8);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_8.finish();
                        throw error;
                    }
                    tmp_8.finish();
                    return result;
                })();
                const tmp_11: Lens<
                    List<readonly [number, number]>,
                    List<readonly [number, number]>
                > = rt.project<List<readonly [number, number]>, List<readonly [number, number]>>(
                    rt.ref<unknown, unknown>(
                        () => body_2,
                        (v) => {
                            body_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_12: (
                    a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
                ) => List<readonly [number, number]> = (
                    a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
                ): List<readonly [number, number]> => rt.copy(rt.read(a0));
                const tmp_13: List<readonly [number, number]> = (() => {
                    tmp_11.replace(
                        tmp_11.peek() as List<readonly [number, number]> as unknown as List<
                            readonly [number, number]
                        >,
                    );
                    let result: List<readonly [number, number]>;
                    try {
                        result = tmp_12(tmp_11);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_11.finish();
                        throw error;
                    }
                    tmp_11.finish();
                    return result;
                })();
                const tmp_14: Lens<readonly [number, number], readonly [number, number]> =
                    rt.project<readonly [number, number], readonly [number, number]>(
                        rt.ref<unknown, unknown>(
                            () => food_2,
                            (v) => {
                                food_2 = v;
                            },
                        ),
                        [],
                    );
                const tmp_15: (
                    a0: Lens<readonly [number, number], readonly [number, number]>,
                ) => readonly [number, number] = (
                    a0: Lens<readonly [number, number], readonly [number, number]>,
                ): readonly [number, number] => rt.copy(rt.read(a0));
                const tmp_16: readonly [number, number] = (() => {
                    tmp_14.replace([
                        (tmp_14.peek() as readonly [number, number])[0],
                        (tmp_14.peek() as readonly [number, number])[1],
                    ] as unknown as readonly [number, number]);
                    let result: readonly [number, number];
                    try {
                        result = tmp_15(tmp_14);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_14.finish();
                        throw error;
                    }
                    tmp_14.finish();
                    return result;
                })();
                const tmp_17 = rowText<number>(0, tmp_10, tmp_13, tmp_16);
                (() => {
                    let result: null;
                    try {
                        result = tmp_7(tmp_17);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        throw error;
                    }
                    return result;
                })();
                const tmp_18: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => checkedInt(a0 + a1);
                const tmp_19: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => y_2,
                        (v) => {
                            y_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_20: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_21: number = (() => {
                    tmp_19.replace(tmp_19.peek() as number as unknown as number);
                    let result: number;
                    try {
                        result = tmp_20(tmp_19);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_19.finish();
                        throw error;
                    }
                    tmp_19.finish();
                    return result;
                })();
                const tmp_22: number = tmp_18(tmp_21, 1);
                const tmp_23: Lens<
                    List<readonly [number, number]>,
                    List<readonly [number, number]>
                > = rt.project<List<readonly [number, number]>, List<readonly [number, number]>>(
                    rt.ref<unknown, unknown>(
                        () => body_2,
                        (v) => {
                            body_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_24: (
                    a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
                ) => List<readonly [number, number]> = (
                    a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
                ): List<readonly [number, number]> => rt.copy(rt.read(a0));
                const tmp_25: List<readonly [number, number]> = (() => {
                    tmp_23.replace(
                        tmp_23.peek() as List<readonly [number, number]> as unknown as List<
                            readonly [number, number]
                        >,
                    );
                    let result: List<readonly [number, number]>;
                    try {
                        result = tmp_24(tmp_23);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_23.finish();
                        throw error;
                    }
                    tmp_23.finish();
                    return result;
                })();
                const tmp_26: Lens<readonly [number, number], readonly [number, number]> =
                    rt.project<readonly [number, number], readonly [number, number]>(
                        rt.ref<unknown, unknown>(
                            () => food_2,
                            (v) => {
                                food_2 = v;
                            },
                        ),
                        [],
                    );
                const tmp_27: (
                    a0: Lens<readonly [number, number], readonly [number, number]>,
                ) => readonly [number, number] = (
                    a0: Lens<readonly [number, number], readonly [number, number]>,
                ): readonly [number, number] => rt.copy(rt.read(a0));
                const tmp_28: readonly [number, number] = (() => {
                    tmp_26.replace([
                        (tmp_26.peek() as readonly [number, number])[0],
                        (tmp_26.peek() as readonly [number, number])[1],
                    ] as unknown as readonly [number, number]);
                    let result: readonly [number, number];
                    try {
                        result = tmp_27(tmp_26);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_26.finish();
                        throw error;
                    }
                    tmp_26.finish();
                    return result;
                })();
                y = tmp_22 as unknown as number;
                body = tmp_25 as unknown as List<readonly [number, number]>;
                food = tmp_28 as unknown as readonly [number, number];
                continue tail;
            }
        }
    }
}
function render<T>(
    body: List<readonly [number, number]>,
    food: readonly [number, number],
    score: T,
): null {
    let body_2: unknown;
    let food_2: unknown;
    let score_2: unknown;
    body_2 = body;
    food_2 = food;
    score_2 = score;
    const tmp: (a0: string) => null = (a0: string): null => rt.write(a0);
    const tmp_2: string = '\u001b[H\u001b[2J';
    (() => {
        let result: null;
        try {
            result = tmp(tmp_2);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    const tmp_3: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
    const tmp_4: Lens<T, T> = rt.project<T, T>(
        rt.ref<unknown, unknown>(
            () => score_2,
            (v) => {
                score_2 = v;
            },
        ),
        [],
    );
    const tmp_5: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T => rt.copy(rt.read(a0));
    const tmp_6: T = (() => {
        tmp_4.replace(tmp_4.peek() as T as unknown as T);
        let result: T;
        try {
            result = tmp_5(tmp_4);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_4.finish();
            throw error;
        }
        tmp_4.finish();
        return result;
    })();
    const tmp_7: string = 'score: ' + scalarDisplay(tmp_6) + '   (w/a/s/d to steer, q to quit)';
    (() => {
        let result: null;
        try {
            result = tmp_3(tmp_7);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    const tmp_8: Lens<
        List<readonly [number, number]>,
        List<readonly [number, number]>
    > = rt.project<List<readonly [number, number]>, List<readonly [number, number]>>(
        rt.ref<unknown, unknown>(
            () => body_2,
            (v) => {
                body_2 = v;
            },
        ),
        [],
    );
    const tmp_9: (
        a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
    ) => List<readonly [number, number]> = (
        a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
    ): List<readonly [number, number]> => rt.copy(rt.read(a0));
    const tmp_10: List<readonly [number, number]> = (() => {
        tmp_8.replace(
            tmp_8.peek() as List<readonly [number, number]> as unknown as List<
                readonly [number, number]
            >,
        );
        let result: List<readonly [number, number]>;
        try {
            result = tmp_9(tmp_8);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_8.finish();
            throw error;
        }
        tmp_8.finish();
        return result;
    })();
    const tmp_11: Lens<readonly [number, number], readonly [number, number]> = rt.project<
        readonly [number, number],
        readonly [number, number]
    >(
        rt.ref<unknown, unknown>(
            () => food_2,
            (v) => {
                food_2 = v;
            },
        ),
        [],
    );
    const tmp_12: (
        a0: Lens<readonly [number, number], readonly [number, number]>,
    ) => readonly [number, number] = (
        a0: Lens<readonly [number, number], readonly [number, number]>,
    ): readonly [number, number] => rt.copy(rt.read(a0));
    const tmp_13: readonly [number, number] = (() => {
        tmp_11.replace([
            (tmp_11.peek() as readonly [number, number])[0],
            (tmp_11.peek() as readonly [number, number])[1],
        ] as unknown as readonly [number, number]);
        let result: readonly [number, number];
        try {
            result = tmp_12(tmp_11);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_11.finish();
            throw error;
        }
        tmp_11.finish();
        return result;
    })();
    const tmp_14: null = (() => {
        let result: null;
        try {
            result = drawRows(0, tmp_10, tmp_13);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    return tmp_14;
}
function turn<T>(
    dir:
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T],
    key: string,
):
    | { readonly tag: 'Down'; readonly items: readonly [] }
    | { readonly tag: 'Left'; readonly items: readonly [] }
    | { readonly tag: 'Right'; readonly items: readonly [] }
    | { readonly tag: 'Up'; readonly items: readonly [] }
    | {
          [K in keyof T]: {
              readonly tag: K;
              readonly items: T[K] extends null
                  ? readonly []
                  : T[K] extends readonly unknown[]
                    ? T[K]
                    : never;
          };
      }[keyof T] {
    let dir_2: unknown;
    let key_2: unknown;
    dir_2 = dir;
    key_2 = key;
    const tmp: Lens<string, string> = rt.project<string, string>(
        rt.ref<unknown, unknown>(
            () => key_2,
            (v) => {
                key_2 = v;
            },
        ),
        [],
    );
    const tmp_2: (a0: Lens<string, string>) => string = (a0: Lens<string, string>): string =>
        rt.copy(rt.read(a0));
    const tmp_3: string = (() => {
        tmp.replace(tmp.peek() as string as unknown as string);
        let result: string;
        try {
            result = tmp_2(tmp);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp.finish();
            throw error;
        }
        tmp.finish();
        return result;
    })();
    const tmp_4: Lens<
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T],
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T]
    > = rt.project<
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T],
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T]
    >(
        rt.ref<unknown, unknown>(
            () => dir_2,
            (v) => {
                dir_2 = v;
            },
        ),
        [],
    );
    const tmp_5: (
        a0: Lens<
            | { readonly tag: 'Down'; readonly items: readonly [] }
            | { readonly tag: 'Left'; readonly items: readonly [] }
            | { readonly tag: 'Right'; readonly items: readonly [] }
            | { readonly tag: 'Up'; readonly items: readonly [] }
            | {
                  [K in keyof T]: {
                      readonly tag: K;
                      readonly items: T[K] extends null
                          ? readonly []
                          : T[K] extends readonly unknown[]
                            ? T[K]
                            : never;
                  };
              }[keyof T],
            | { readonly tag: 'Down'; readonly items: readonly [] }
            | { readonly tag: 'Left'; readonly items: readonly [] }
            | { readonly tag: 'Right'; readonly items: readonly [] }
            | { readonly tag: 'Up'; readonly items: readonly [] }
            | {
                  [K in keyof T]: {
                      readonly tag: K;
                      readonly items: T[K] extends null
                          ? readonly []
                          : T[K] extends readonly unknown[]
                            ? T[K]
                            : never;
                  };
              }[keyof T]
        >,
    ) =>
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T] = (
        a0: Lens<
            | { readonly tag: 'Down'; readonly items: readonly [] }
            | { readonly tag: 'Left'; readonly items: readonly [] }
            | { readonly tag: 'Right'; readonly items: readonly [] }
            | { readonly tag: 'Up'; readonly items: readonly [] }
            | {
                  [K in keyof T]: {
                      readonly tag: K;
                      readonly items: T[K] extends null
                          ? readonly []
                          : T[K] extends readonly unknown[]
                            ? T[K]
                            : never;
                  };
              }[keyof T],
            | { readonly tag: 'Down'; readonly items: readonly [] }
            | { readonly tag: 'Left'; readonly items: readonly [] }
            | { readonly tag: 'Right'; readonly items: readonly [] }
            | { readonly tag: 'Up'; readonly items: readonly [] }
            | {
                  [K in keyof T]: {
                      readonly tag: K;
                      readonly items: T[K] extends null
                          ? readonly []
                          : T[K] extends readonly unknown[]
                            ? T[K]
                            : never;
                  };
              }[keyof T]
        >,
    ):
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T] => rt.copy(rt.read(a0));
    const tmp_6:
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T] = (() => {
        tmp_4.replace(
            tmp_4.peek() as
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] as unknown as
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T],
        );
        let result:
            | { readonly tag: 'Down'; readonly items: readonly [] }
            | { readonly tag: 'Left'; readonly items: readonly [] }
            | { readonly tag: 'Right'; readonly items: readonly [] }
            | { readonly tag: 'Up'; readonly items: readonly [] }
            | {
                  [K in keyof T]: {
                      readonly tag: K;
                      readonly items: T[K] extends null
                          ? readonly []
                          : T[K] extends readonly unknown[]
                            ? T[K]
                            : never;
                  };
              }[keyof T];
        try {
            result = tmp_5(tmp_4);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_4.finish();
            throw error;
        }
        tmp_4.finish();
        return result;
    })();
    const tmp_7: readonly [
        string,
        (
            | { readonly tag: 'Down'; readonly items: readonly [] }
            | { readonly tag: 'Left'; readonly items: readonly [] }
            | { readonly tag: 'Right'; readonly items: readonly [] }
            | { readonly tag: 'Up'; readonly items: readonly [] }
            | {
                  [K in keyof T]: {
                      readonly tag: K;
                      readonly items: T[K] extends null
                          ? readonly []
                          : T[K] extends readonly unknown[]
                            ? T[K]
                            : never;
                  };
              }[keyof T]
        ),
    ] = [tmp_3, tmp_6];
    {
        const matched: readonly [
            string,
            (
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T]
            ),
        ] = tmp_7 as readonly [
            string,
            (
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T]
            ),
        ];
        if (scalarEqual(matched[0], 'w') && matched[1].tag === 'Down' && true) {
            const tmp_8: Lens<
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T],
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T]
            > = rt.project<
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T],
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T]
            >(
                rt.ref<unknown, unknown>(
                    () => dir_2,
                    (v) => {
                        dir_2 = v;
                    },
                ),
                [],
            );
            const tmp_9: (
                a0: Lens<
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T],
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T]
                >,
            ) =>
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = (
                a0: Lens<
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T],
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T]
                >,
            ):
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] => rt.copy(rt.read(a0));
            const tmp_10:
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = (() => {
                tmp_8.replace(
                    tmp_8.peek() as
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] }
                        | {
                              [K in keyof T]: {
                                  readonly tag: K;
                                  readonly items: T[K] extends null
                                      ? readonly []
                                      : T[K] extends readonly unknown[]
                                        ? T[K]
                                        : never;
                              };
                          }[keyof T] as unknown as
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] }
                        | {
                              [K in keyof T]: {
                                  readonly tag: K;
                                  readonly items: T[K] extends null
                                      ? readonly []
                                      : T[K] extends readonly unknown[]
                                        ? T[K]
                                        : never;
                              };
                          }[keyof T],
                );
                let result:
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T];
                try {
                    result = tmp_9(tmp_8);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_8.finish();
                    throw error;
                }
                tmp_8.finish();
                return result;
            })();
            return tmp_10;
        } else if (scalarEqual(matched[0], 's') && matched[1].tag === 'Up' && true) {
            const tmp_11: Lens<
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T],
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T]
            > = rt.project<
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T],
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T]
            >(
                rt.ref<unknown, unknown>(
                    () => dir_2,
                    (v) => {
                        dir_2 = v;
                    },
                ),
                [],
            );
            const tmp_12: (
                a0: Lens<
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T],
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T]
                >,
            ) =>
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = (
                a0: Lens<
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T],
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T]
                >,
            ):
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] => rt.copy(rt.read(a0));
            const tmp_13:
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = (() => {
                tmp_11.replace(
                    tmp_11.peek() as
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] }
                        | {
                              [K in keyof T]: {
                                  readonly tag: K;
                                  readonly items: T[K] extends null
                                      ? readonly []
                                      : T[K] extends readonly unknown[]
                                        ? T[K]
                                        : never;
                              };
                          }[keyof T] as unknown as
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] }
                        | {
                              [K in keyof T]: {
                                  readonly tag: K;
                                  readonly items: T[K] extends null
                                      ? readonly []
                                      : T[K] extends readonly unknown[]
                                        ? T[K]
                                        : never;
                              };
                          }[keyof T],
                );
                let result:
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T];
                try {
                    result = tmp_12(tmp_11);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_11.finish();
                    throw error;
                }
                tmp_11.finish();
                return result;
            })();
            return tmp_13;
        } else if (scalarEqual(matched[0], 'a') && matched[1].tag === 'Right' && true) {
            const tmp_14: Lens<
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T],
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T]
            > = rt.project<
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T],
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T]
            >(
                rt.ref<unknown, unknown>(
                    () => dir_2,
                    (v) => {
                        dir_2 = v;
                    },
                ),
                [],
            );
            const tmp_15: (
                a0: Lens<
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T],
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T]
                >,
            ) =>
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = (
                a0: Lens<
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T],
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T]
                >,
            ):
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] => rt.copy(rt.read(a0));
            const tmp_16:
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = (() => {
                tmp_14.replace(
                    tmp_14.peek() as
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] }
                        | {
                              [K in keyof T]: {
                                  readonly tag: K;
                                  readonly items: T[K] extends null
                                      ? readonly []
                                      : T[K] extends readonly unknown[]
                                        ? T[K]
                                        : never;
                              };
                          }[keyof T] as unknown as
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] }
                        | {
                              [K in keyof T]: {
                                  readonly tag: K;
                                  readonly items: T[K] extends null
                                      ? readonly []
                                      : T[K] extends readonly unknown[]
                                        ? T[K]
                                        : never;
                              };
                          }[keyof T],
                );
                let result:
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T];
                try {
                    result = tmp_15(tmp_14);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_14.finish();
                    throw error;
                }
                tmp_14.finish();
                return result;
            })();
            return tmp_16;
        } else if (scalarEqual(matched[0], 'd') && matched[1].tag === 'Left' && true) {
            const tmp_17: Lens<
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T],
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T]
            > = rt.project<
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T],
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T]
            >(
                rt.ref<unknown, unknown>(
                    () => dir_2,
                    (v) => {
                        dir_2 = v;
                    },
                ),
                [],
            );
            const tmp_18: (
                a0: Lens<
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T],
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T]
                >,
            ) =>
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = (
                a0: Lens<
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T],
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T]
                >,
            ):
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] => rt.copy(rt.read(a0));
            const tmp_19:
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = (() => {
                tmp_17.replace(
                    tmp_17.peek() as
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] }
                        | {
                              [K in keyof T]: {
                                  readonly tag: K;
                                  readonly items: T[K] extends null
                                      ? readonly []
                                      : T[K] extends readonly unknown[]
                                        ? T[K]
                                        : never;
                              };
                          }[keyof T] as unknown as
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] }
                        | {
                              [K in keyof T]: {
                                  readonly tag: K;
                                  readonly items: T[K] extends null
                                      ? readonly []
                                      : T[K] extends readonly unknown[]
                                        ? T[K]
                                        : never;
                              };
                          }[keyof T],
                );
                let result:
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T];
                try {
                    result = tmp_18(tmp_17);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_17.finish();
                    throw error;
                }
                tmp_17.finish();
                return result;
            })();
            return tmp_19;
        } else if (scalarEqual(matched[0], 'w') && true) {
            rt.dispose(matched[1]);
            const tmp_20:
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = { tag: 'Up', items: [] };
            return tmp_20;
        } else if (scalarEqual(matched[0], 's') && true) {
            rt.dispose(matched[1]);
            const tmp_21:
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = { tag: 'Down', items: [] };
            return tmp_21;
        } else if (scalarEqual(matched[0], 'a') && true) {
            rt.dispose(matched[1]);
            const tmp_22:
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = { tag: 'Left', items: [] };
            return tmp_22;
        } else if (scalarEqual(matched[0], 'd') && true) {
            rt.dispose(matched[1]);
            const tmp_23:
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = { tag: 'Right', items: [] };
            return tmp_23;
        } else {
            rt.dispose(matched);
            const tmp_24: Lens<
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T],
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T]
            > = rt.project<
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T],
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T]
            >(
                rt.ref<unknown, unknown>(
                    () => dir_2,
                    (v) => {
                        dir_2 = v;
                    },
                ),
                [],
            );
            const tmp_25: (
                a0: Lens<
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T],
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T]
                >,
            ) =>
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = (
                a0: Lens<
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T],
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T]
                >,
            ):
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] => rt.copy(rt.read(a0));
            const tmp_26:
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = (() => {
                tmp_24.replace(
                    tmp_24.peek() as
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] }
                        | {
                              [K in keyof T]: {
                                  readonly tag: K;
                                  readonly items: T[K] extends null
                                      ? readonly []
                                      : T[K] extends readonly unknown[]
                                        ? T[K]
                                        : never;
                              };
                          }[keyof T] as unknown as
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] }
                        | {
                              [K in keyof T]: {
                                  readonly tag: K;
                                  readonly items: T[K] extends null
                                      ? readonly []
                                      : T[K] extends readonly unknown[]
                                        ? T[K]
                                        : never;
                              };
                          }[keyof T],
                );
                let result:
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T];
                try {
                    result = tmp_25(tmp_24);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_24.finish();
                    throw error;
                }
                tmp_24.finish();
                return result;
            })();
            return tmp_26;
        }
    }
}
function step_2(
    spot: readonly [number, number],
    dir:
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] },
): readonly [number, number] {
    let spot_2: unknown;
    let dir_2: unknown;
    let x: unknown;
    let y: unknown;
    spot_2 = spot;
    dir_2 = dir;
    const tmp: Lens<readonly [number, number], readonly [number, number]> = rt.project<
        readonly [number, number],
        readonly [number, number]
    >(
        rt.ref<unknown, unknown>(
            () => spot_2,
            (v) => {
                spot_2 = v;
            },
        ),
        [],
    );
    const tmp_2: (
        a0: Lens<readonly [number, number], readonly [number, number]>,
    ) => readonly [number, number] = (
        a0: Lens<readonly [number, number], readonly [number, number]>,
    ): readonly [number, number] => rt.copy(rt.read(a0));
    const tmp_3: readonly [number, number] = (() => {
        tmp.replace([
            (tmp.peek() as readonly [number, number])[0],
            (tmp.peek() as readonly [number, number])[1],
        ] as unknown as readonly [number, number]);
        let result: readonly [number, number];
        try {
            result = tmp_2(tmp);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp.finish();
            throw error;
        }
        tmp.finish();
        return result;
    })();
    x = tmp_3[0];
    y = tmp_3[1];

    const tmp_4: Lens<
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] },
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] }
    > = rt.project<
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] },
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] }
    >(
        rt.ref<unknown, unknown>(
            () => dir_2,
            (v) => {
                dir_2 = v;
            },
        ),
        [],
    );
    const tmp_5: (
        a0: Lens<
            | { readonly tag: 'Down'; readonly items: readonly [] }
            | { readonly tag: 'Left'; readonly items: readonly [] }
            | { readonly tag: 'Right'; readonly items: readonly [] }
            | { readonly tag: 'Up'; readonly items: readonly [] },
            | { readonly tag: 'Down'; readonly items: readonly [] }
            | { readonly tag: 'Left'; readonly items: readonly [] }
            | { readonly tag: 'Right'; readonly items: readonly [] }
            | { readonly tag: 'Up'; readonly items: readonly [] }
        >,
    ) =>
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] } = (
        a0: Lens<
            | { readonly tag: 'Down'; readonly items: readonly [] }
            | { readonly tag: 'Left'; readonly items: readonly [] }
            | { readonly tag: 'Right'; readonly items: readonly [] }
            | { readonly tag: 'Up'; readonly items: readonly [] },
            | { readonly tag: 'Down'; readonly items: readonly [] }
            | { readonly tag: 'Left'; readonly items: readonly [] }
            | { readonly tag: 'Right'; readonly items: readonly [] }
            | { readonly tag: 'Up'; readonly items: readonly [] }
        >,
    ):
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] } => rt.copy(rt.read(a0));
    const tmp_6:
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] } = (() => {
        tmp_4.replace(
            tmp_4.peek() as
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] } as unknown as
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] },
        );
        let result:
            | { readonly tag: 'Down'; readonly items: readonly [] }
            | { readonly tag: 'Left'; readonly items: readonly [] }
            | { readonly tag: 'Right'; readonly items: readonly [] }
            | { readonly tag: 'Up'; readonly items: readonly [] };
        try {
            result = tmp_5(tmp_4);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_4.finish();
            throw error;
        }
        tmp_4.finish();
        return result;
    })();
    {
        const matched:
            | { readonly tag: 'Down'; readonly items: readonly [] }
            | { readonly tag: 'Left'; readonly items: readonly [] }
            | { readonly tag: 'Right'; readonly items: readonly [] }
            | { readonly tag: 'Up'; readonly items: readonly [] } = tmp_6 as
            | { readonly tag: 'Down'; readonly items: readonly [] }
            | { readonly tag: 'Left'; readonly items: readonly [] }
            | { readonly tag: 'Right'; readonly items: readonly [] }
            | { readonly tag: 'Up'; readonly items: readonly [] };
        switch (matched['tag']) {
            case 'Up': {
                const tmp_7: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => x,
                        (v) => {
                            x = v;
                        },
                    ),
                    [],
                );
                const tmp_8: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_9: number = (() => {
                    tmp_7.replace(tmp_7.peek() as number as unknown as number);
                    let result: number;
                    try {
                        result = tmp_8(tmp_7);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_7.finish();
                        throw error;
                    }
                    tmp_7.finish();
                    return result;
                })();
                const tmp_10: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => checkedInt(a0 - a1);
                const tmp_11: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => y,
                        (v) => {
                            y = v;
                        },
                    ),
                    [],
                );
                const tmp_12: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_13: number = (() => {
                    tmp_11.replace(tmp_11.peek() as number as unknown as number);
                    let result: number;
                    try {
                        result = tmp_12(tmp_11);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_11.finish();
                        throw error;
                    }
                    tmp_11.finish();
                    return result;
                })();
                const tmp_14: number = tmp_10(tmp_13, 1);
                return [tmp_9, tmp_14];
            }
            case 'Down': {
                const tmp_16: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => x,
                        (v) => {
                            x = v;
                        },
                    ),
                    [],
                );
                const tmp_17: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_18: number = (() => {
                    tmp_16.replace(tmp_16.peek() as number as unknown as number);
                    let result: number;
                    try {
                        result = tmp_17(tmp_16);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_16.finish();
                        throw error;
                    }
                    tmp_16.finish();
                    return result;
                })();
                const tmp_19: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => checkedInt(a0 + a1);
                const tmp_20: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => y,
                        (v) => {
                            y = v;
                        },
                    ),
                    [],
                );
                const tmp_21: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_22: number = (() => {
                    tmp_20.replace(tmp_20.peek() as number as unknown as number);
                    let result: number;
                    try {
                        result = tmp_21(tmp_20);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_20.finish();
                        throw error;
                    }
                    tmp_20.finish();
                    return result;
                })();
                const tmp_23: number = tmp_19(tmp_22, 1);
                return [tmp_18, tmp_23];
            }
            case 'Left': {
                const tmp_25: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => checkedInt(a0 - a1);
                const tmp_26: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => x,
                        (v) => {
                            x = v;
                        },
                    ),
                    [],
                );
                const tmp_27: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_28: number = (() => {
                    tmp_26.replace(tmp_26.peek() as number as unknown as number);
                    let result: number;
                    try {
                        result = tmp_27(tmp_26);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_26.finish();
                        throw error;
                    }
                    tmp_26.finish();
                    return result;
                })();
                const tmp_29: number = tmp_25(tmp_28, 1);
                const tmp_30: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => y,
                        (v) => {
                            y = v;
                        },
                    ),
                    [],
                );
                const tmp_31: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_32: number = (() => {
                    tmp_30.replace(tmp_30.peek() as number as unknown as number);
                    let result: number;
                    try {
                        result = tmp_31(tmp_30);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_30.finish();
                        throw error;
                    }
                    tmp_30.finish();
                    return result;
                })();
                return [tmp_29, tmp_32];
            }
            case 'Right': {
                const tmp_34: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => checkedInt(a0 + a1);
                const tmp_35: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => x,
                        (v) => {
                            x = v;
                        },
                    ),
                    [],
                );
                const tmp_36: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_37: number = (() => {
                    tmp_35.replace(tmp_35.peek() as number as unknown as number);
                    let result: number;
                    try {
                        result = tmp_36(tmp_35);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_35.finish();
                        throw error;
                    }
                    tmp_35.finish();
                    return result;
                })();
                const tmp_38: number = tmp_34(tmp_37, 1);
                const tmp_39: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => y,
                        (v) => {
                            y = v;
                        },
                    ),
                    [],
                );
                const tmp_40: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_41: number = (() => {
                    tmp_39.replace(tmp_39.peek() as number as unknown as number);
                    let result: number;
                    try {
                        result = tmp_40(tmp_39);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_39.finish();
                        throw error;
                    }
                    tmp_39.finish();
                    return result;
                })();
                return [tmp_38, tmp_41];
            }
        }
    }
}
function crashed(head: readonly [number, number], body: List<readonly [number, number]>): boolean {
    let head_2: unknown;
    let body_2: unknown;
    let x: unknown;
    let y: unknown;
    head_2 = head;
    body_2 = body;
    const tmp: Lens<readonly [number, number], readonly [number, number]> = rt.project<
        readonly [number, number],
        readonly [number, number]
    >(
        rt.ref<unknown, unknown>(
            () => head_2,
            (v) => {
                head_2 = v;
            },
        ),
        [],
    );
    const tmp_2: (
        a0: Lens<readonly [number, number], readonly [number, number]>,
    ) => readonly [number, number] = (
        a0: Lens<readonly [number, number], readonly [number, number]>,
    ): readonly [number, number] => rt.copy(rt.read(a0));
    const tmp_3: readonly [number, number] = (() => {
        tmp.replace([
            (tmp.peek() as readonly [number, number])[0],
            (tmp.peek() as readonly [number, number])[1],
        ] as unknown as readonly [number, number]);
        let result: readonly [number, number];
        try {
            result = tmp_2(tmp);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp.finish();
            throw error;
        }
        tmp.finish();
        return result;
    })();
    x = tmp_3[0];
    y = tmp_3[1];

    const tmp_4: (a0: number, a1: number) => boolean = (a0: number, a1: number): boolean => a0 < a1;
    const tmp_5: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => x,
            (v) => {
                x = v;
            },
        ),
        [],
    );
    const tmp_6: (a0: Lens<number, number>) => number = (a0: Lens<number, number>): number =>
        rt.copy(rt.read(a0));
    const tmp_7: number = (() => {
        tmp_5.replace(tmp_5.peek() as number as unknown as number);
        let result: number;
        try {
            result = tmp_6(tmp_5);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_5.finish();
            throw error;
        }
        tmp_5.finish();
        return result;
    })();
    const tmp_8: boolean = tmp_4(tmp_7, 0);
    let tmp_9: boolean;
    {
        const matched: boolean = tmp_8 as boolean;
        if (matched) {
            tmp_9 = true;
        } else {
            const tmp_10: (a0: number, a1: number) => boolean = (a0: number, a1: number): boolean =>
                a0 >= a1;
            const tmp_11: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => x,
                    (v) => {
                        x = v;
                    },
                ),
                [],
            );
            const tmp_12: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
            const tmp_13: number = (() => {
                tmp_11.replace(tmp_11.peek() as number as unknown as number);
                let result: number;
                try {
                    result = tmp_12(tmp_11);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_11.finish();
                    throw error;
                }
                tmp_11.finish();
                return result;
            })();
            const tmp_14 = width();
            const tmp_15: boolean = tmp_10(tmp_13, tmp_14);
            tmp_9 = tmp_15;
        }
    }
    let tmp_16: boolean;
    {
        const matched: boolean = tmp_9 as boolean;
        if (matched) {
            tmp_16 = true;
        } else {
            const tmp_17: (a0: number, a1: number) => boolean = (a0: number, a1: number): boolean =>
                a0 < a1;
            const tmp_18: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => y,
                    (v) => {
                        y = v;
                    },
                ),
                [],
            );
            const tmp_19: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
            const tmp_20: number = (() => {
                tmp_18.replace(tmp_18.peek() as number as unknown as number);
                let result: number;
                try {
                    result = tmp_19(tmp_18);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_18.finish();
                    throw error;
                }
                tmp_18.finish();
                return result;
            })();
            const tmp_21: boolean = tmp_17(tmp_20, 0);
            tmp_16 = tmp_21;
        }
    }
    let tmp_22: boolean;
    {
        const matched: boolean = tmp_16 as boolean;
        if (matched) {
            tmp_22 = true;
        } else {
            const tmp_23: (a0: number, a1: number) => boolean = (a0: number, a1: number): boolean =>
                a0 >= a1;
            const tmp_24: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => y,
                    (v) => {
                        y = v;
                    },
                ),
                [],
            );
            const tmp_25: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
            const tmp_26: number = (() => {
                tmp_24.replace(tmp_24.peek() as number as unknown as number);
                let result: number;
                try {
                    result = tmp_25(tmp_24);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_24.finish();
                    throw error;
                }
                tmp_24.finish();
                return result;
            })();
            const tmp_27 = height();
            const tmp_28: boolean = tmp_23(tmp_26, tmp_27);
            tmp_22 = tmp_28;
        }
    }
    {
        const matched: boolean = tmp_22 as boolean;
        if (matched) {
            return true;
        } else {
            const tmp_29: Lens<
                List<readonly [number, number]>,
                List<readonly [number, number]>
            > = rt.project<List<readonly [number, number]>, List<readonly [number, number]>>(
                rt.ref<unknown, unknown>(
                    () => body_2,
                    (v) => {
                        body_2 = v;
                    },
                ),
                [],
            );
            const tmp_30: (
                a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
            ) => List<readonly [number, number]> = (
                a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
            ): List<readonly [number, number]> => rt.copy(rt.read(a0));
            const tmp_31: List<readonly [number, number]> = (() => {
                tmp_29.replace(
                    tmp_29.peek() as List<readonly [number, number]> as unknown as List<
                        readonly [number, number]
                    >,
                );
                let result: List<readonly [number, number]>;
                try {
                    result = tmp_30(tmp_29);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_29.finish();
                    throw error;
                }
                tmp_29.finish();
                return result;
            })();
            const tmp_32: Lens<readonly [number, number], readonly [number, number]> = rt.project<
                readonly [number, number],
                readonly [number, number]
            >(
                rt.ref<unknown, unknown>(
                    () => head_2,
                    (v) => {
                        head_2 = v;
                    },
                ),
                [],
            );
            const tmp_33: (
                a0: Lens<readonly [number, number], readonly [number, number]>,
            ) => readonly [number, number] = (
                a0: Lens<readonly [number, number], readonly [number, number]>,
            ): readonly [number, number] => rt.copy(rt.read(a0));
            const tmp_34: readonly [number, number] = (() => {
                tmp_32.replace([
                    (tmp_32.peek() as readonly [number, number])[0],
                    (tmp_32.peek() as readonly [number, number])[1],
                ] as unknown as readonly [number, number]);
                let result: readonly [number, number];
                try {
                    result = tmp_33(tmp_32);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_32.finish();
                    throw error;
                }
                tmp_32.finish();
                return result;
            })();
            return contains<readonly [number, number]>(tmp_31, tmp_34);
        }
    }
}
function play(
    body: List<readonly [number, number]>,
    dir:
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] },
    food: readonly [number, number],
    score: number,
): number {
    tail: while (true) {
        let body_2: unknown;
        let dir_2: unknown;
        let food_2: unknown;
        let score_2: unknown;
        let key: unknown;
        let dir_3: unknown;
        let head: unknown;
        let next: unknown;
        let grown: unknown;
        body_2 = body;
        dir_2 = dir;
        food_2 = food;
        score_2 = score;
        const tmp: Lens<
            List<readonly [number, number]>,
            List<readonly [number, number]>
        > = rt.project<List<readonly [number, number]>, List<readonly [number, number]>>(
            rt.ref<unknown, unknown>(
                () => body_2,
                (v) => {
                    body_2 = v;
                },
            ),
            [],
        );
        const tmp_2: (
            a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
        ) => List<readonly [number, number]> = (
            a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
        ): List<readonly [number, number]> => rt.copy(rt.read(a0));
        const tmp_3: List<readonly [number, number]> = (() => {
            tmp.replace(
                tmp.peek() as List<readonly [number, number]> as unknown as List<
                    readonly [number, number]
                >,
            );
            let result: List<readonly [number, number]>;
            try {
                result = tmp_2(tmp);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                tmp.finish();
                throw error;
            }
            tmp.finish();
            return result;
        })();
        const tmp_4: Lens<readonly [number, number], readonly [number, number]> = rt.project<
            readonly [number, number],
            readonly [number, number]
        >(
            rt.ref<unknown, unknown>(
                () => food_2,
                (v) => {
                    food_2 = v;
                },
            ),
            [],
        );
        const tmp_5: (
            a0: Lens<readonly [number, number], readonly [number, number]>,
        ) => readonly [number, number] = (
            a0: Lens<readonly [number, number], readonly [number, number]>,
        ): readonly [number, number] => rt.copy(rt.read(a0));
        const tmp_6: readonly [number, number] = (() => {
            tmp_4.replace([
                (tmp_4.peek() as readonly [number, number])[0],
                (tmp_4.peek() as readonly [number, number])[1],
            ] as unknown as readonly [number, number]);
            let result: readonly [number, number];
            try {
                result = tmp_5(tmp_4);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                tmp_4.finish();
                throw error;
            }
            tmp_4.finish();
            return result;
        })();
        const tmp_7: Lens<number, number> = rt.project<number, number>(
            rt.ref<unknown, unknown>(
                () => score_2,
                (v) => {
                    score_2 = v;
                },
            ),
            [],
        );
        const tmp_8: (a0: Lens<number, number>) => number = (a0: Lens<number, number>): number =>
            rt.copy(rt.read(a0));
        const tmp_9: number = (() => {
            tmp_7.replace(tmp_7.peek() as number as unknown as number);
            let result: number;
            try {
                result = tmp_8(tmp_7);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                tmp_7.finish();
                throw error;
            }
            tmp_7.finish();
            return result;
        })();
        (() => {
            let result: null;
            try {
                result = render<number>(tmp_3, tmp_6, tmp_9);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                throw error;
            }
            return result;
        })();
        const tmp_10: (a0: number) => string = (a0: number): string => rt.waitKey(a0);
        const tmp_11: string = (() => {
            let result: string;
            try {
                result = tmp_10(150);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                throw error;
            }
            return result;
        })();
        key = tmp_11;

        const tmp_12: (a0: string, a1: string) => boolean = (a0: string, a1: string): boolean =>
            scalarEqual(a0, a1);
        const tmp_13: Lens<string, string> = rt.project<string, string>(
            rt.ref<unknown, unknown>(
                () => key,
                (v) => {
                    key = v;
                },
            ),
            [],
        );
        const tmp_14: (a0: Lens<string, string>) => string = (a0: Lens<string, string>): string =>
            rt.copy(rt.read(a0));
        const tmp_15: string = (() => {
            tmp_13.replace(tmp_13.peek() as string as unknown as string);
            let result: string;
            try {
                result = tmp_14(tmp_13);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                tmp_13.finish();
                throw error;
            }
            tmp_13.finish();
            return result;
        })();
        const tmp_16: string = 'q';
        const tmp_17: boolean = tmp_12(tmp_15, tmp_16);
        {
            const matched: boolean = tmp_17 as boolean;
            if (matched) {
                const tmp_18: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => score_2,
                        (v) => {
                            score_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_19: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_20: number = (() => {
                    tmp_18.replace(tmp_18.peek() as number as unknown as number);
                    let result: number;
                    try {
                        result = tmp_19(tmp_18);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_18.finish();
                        throw error;
                    }
                    tmp_18.finish();
                    return result;
                })();
                return tmp_20;
            } else {
                const tmp_21: Lens<
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] },
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                > = rt.project<
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] },
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] }
                >(
                    rt.ref<unknown, unknown>(
                        () => dir_2,
                        (v) => {
                            dir_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_22: (
                    a0: Lens<
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] },
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] }
                    >,
                ) =>
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] } = (
                    a0: Lens<
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] },
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] }
                    >,
                ):
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] } => rt.copy(rt.read(a0));
                const tmp_23:
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] } = (() => {
                    tmp_21.replace(
                        tmp_21.peek() as
                            | { readonly tag: 'Down'; readonly items: readonly [] }
                            | { readonly tag: 'Left'; readonly items: readonly [] }
                            | { readonly tag: 'Right'; readonly items: readonly [] }
                            | { readonly tag: 'Up'; readonly items: readonly [] } as unknown as
                            | { readonly tag: 'Down'; readonly items: readonly [] }
                            | { readonly tag: 'Left'; readonly items: readonly [] }
                            | { readonly tag: 'Right'; readonly items: readonly [] }
                            | { readonly tag: 'Up'; readonly items: readonly [] },
                    );
                    let result:
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] };
                    try {
                        result = tmp_22(tmp_21);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_21.finish();
                        throw error;
                    }
                    tmp_21.finish();
                    return result;
                })();
                const tmp_24: Lens<string, string> = rt.project<string, string>(
                    rt.ref<unknown, unknown>(
                        () => key,
                        (v) => {
                            key = v;
                        },
                    ),
                    [],
                );
                const tmp_25: (a0: Lens<string, string>) => string = (
                    a0: Lens<string, string>,
                ): string => rt.copy(rt.read(a0));
                const tmp_26: string = (() => {
                    tmp_24.replace(tmp_24.peek() as string as unknown as string);
                    let result: string;
                    try {
                        result = tmp_25(tmp_24);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_24.finish();
                        throw error;
                    }
                    tmp_24.finish();
                    return result;
                })();
                const tmp_27:
                    | { readonly tag: 'Down'; readonly items: readonly [] }
                    | { readonly tag: 'Left'; readonly items: readonly [] }
                    | { readonly tag: 'Right'; readonly items: readonly [] }
                    | { readonly tag: 'Up'; readonly items: readonly [] } = turn<{}>(
                    tmp_23,
                    tmp_26,
                );
                dir_3 = tmp_27;

                const tmp_28: Lens<
                    List<readonly [number, number]>,
                    List<readonly [number, number]>
                > = rt.project<List<readonly [number, number]>, List<readonly [number, number]>>(
                    rt.ref<unknown, unknown>(
                        () => body_2,
                        (v) => {
                            body_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_29: (
                    a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
                ) => List<readonly [number, number]> = (
                    a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
                ): List<readonly [number, number]> => rt.copy(rt.read(a0));
                const tmp_30: List<readonly [number, number]> = (() => {
                    tmp_28.replace(
                        tmp_28.peek() as List<readonly [number, number]> as unknown as List<
                            readonly [number, number]
                        >,
                    );
                    let result: List<readonly [number, number]>;
                    try {
                        result = tmp_29(tmp_28);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_28.finish();
                        throw error;
                    }
                    tmp_28.finish();
                    return result;
                })();
                {
                    const matched: List<readonly [number, number]> = tmp_30 as List<
                        readonly [number, number]
                    >;
                    switch (matched['tag']) {
                        case 'nil': {
                            const tmp_31: Lens<number, number> = rt.project<number, number>(
                                rt.ref<unknown, unknown>(
                                    () => score_2,
                                    (v) => {
                                        score_2 = v;
                                    },
                                ),
                                [],
                            );
                            const tmp_32: (a0: Lens<number, number>) => number = (
                                a0: Lens<number, number>,
                            ): number => rt.copy(rt.read(a0));
                            const tmp_33: number = (() => {
                                tmp_31.replace(tmp_31.peek() as number as unknown as number);
                                let result: number;
                                try {
                                    result = tmp_32(tmp_31);
                                } catch (error) {
                                    if (!(error instanceof LaminarThrow)) throw error;
                                    tmp_31.finish();
                                    throw error;
                                }
                                tmp_31.finish();
                                return result;
                            })();
                            return tmp_33;
                        }
                        case 'cons': {
                            head = matched.items[0];
                            rt.dispose(matched.items[1]);
                            const tmp_34: Lens<
                                readonly [number, number],
                                readonly [number, number]
                            > = rt.project<readonly [number, number], readonly [number, number]>(
                                rt.ref<unknown, unknown>(
                                    () => head,
                                    (v) => {
                                        head = v;
                                    },
                                ),
                                [],
                            );
                            const tmp_35: (
                                a0: Lens<readonly [number, number], readonly [number, number]>,
                            ) => readonly [number, number] = (
                                a0: Lens<readonly [number, number], readonly [number, number]>,
                            ): readonly [number, number] => rt.copy(rt.read(a0));
                            const tmp_36: readonly [number, number] = (() => {
                                tmp_34.replace([
                                    (tmp_34.peek() as readonly [number, number])[0],
                                    (tmp_34.peek() as readonly [number, number])[1],
                                ] as unknown as readonly [number, number]);
                                let result: readonly [number, number];
                                try {
                                    result = tmp_35(tmp_34);
                                } catch (error) {
                                    if (!(error instanceof LaminarThrow)) throw error;
                                    tmp_34.finish();
                                    throw error;
                                }
                                tmp_34.finish();
                                return result;
                            })();
                            const tmp_37: Lens<
                                | { readonly tag: 'Down'; readonly items: readonly [] }
                                | { readonly tag: 'Left'; readonly items: readonly [] }
                                | { readonly tag: 'Right'; readonly items: readonly [] }
                                | { readonly tag: 'Up'; readonly items: readonly [] },
                                | { readonly tag: 'Down'; readonly items: readonly [] }
                                | { readonly tag: 'Left'; readonly items: readonly [] }
                                | { readonly tag: 'Right'; readonly items: readonly [] }
                                | { readonly tag: 'Up'; readonly items: readonly [] }
                            > = rt.project<
                                | { readonly tag: 'Down'; readonly items: readonly [] }
                                | { readonly tag: 'Left'; readonly items: readonly [] }
                                | { readonly tag: 'Right'; readonly items: readonly [] }
                                | { readonly tag: 'Up'; readonly items: readonly [] },
                                | { readonly tag: 'Down'; readonly items: readonly [] }
                                | { readonly tag: 'Left'; readonly items: readonly [] }
                                | { readonly tag: 'Right'; readonly items: readonly [] }
                                | { readonly tag: 'Up'; readonly items: readonly [] }
                            >(
                                rt.ref<unknown, unknown>(
                                    () => dir_3,
                                    (v) => {
                                        dir_3 = v;
                                    },
                                ),
                                [],
                            );
                            const tmp_38: (
                                a0: Lens<
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] },
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] }
                                >,
                            ) =>
                                | { readonly tag: 'Down'; readonly items: readonly [] }
                                | { readonly tag: 'Left'; readonly items: readonly [] }
                                | { readonly tag: 'Right'; readonly items: readonly [] }
                                | { readonly tag: 'Up'; readonly items: readonly [] } = (
                                a0: Lens<
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] },
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] }
                                >,
                            ):
                                | { readonly tag: 'Down'; readonly items: readonly [] }
                                | { readonly tag: 'Left'; readonly items: readonly [] }
                                | { readonly tag: 'Right'; readonly items: readonly [] }
                                | { readonly tag: 'Up'; readonly items: readonly [] } =>
                                rt.copy(rt.read(a0));
                            const tmp_39:
                                | { readonly tag: 'Down'; readonly items: readonly [] }
                                | { readonly tag: 'Left'; readonly items: readonly [] }
                                | { readonly tag: 'Right'; readonly items: readonly [] }
                                | { readonly tag: 'Up'; readonly items: readonly [] } = (() => {
                                tmp_37.replace(
                                    tmp_37.peek() as
                                        | { readonly tag: 'Down'; readonly items: readonly [] }
                                        | { readonly tag: 'Left'; readonly items: readonly [] }
                                        | { readonly tag: 'Right'; readonly items: readonly [] }
                                        | {
                                              readonly tag: 'Up';
                                              readonly items: readonly [];
                                          } as unknown as
                                        | { readonly tag: 'Down'; readonly items: readonly [] }
                                        | { readonly tag: 'Left'; readonly items: readonly [] }
                                        | { readonly tag: 'Right'; readonly items: readonly [] }
                                        | { readonly tag: 'Up'; readonly items: readonly [] },
                                );
                                let result:
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] };
                                try {
                                    result = tmp_38(tmp_37);
                                } catch (error) {
                                    if (!(error instanceof LaminarThrow)) throw error;
                                    tmp_37.finish();
                                    throw error;
                                }
                                tmp_37.finish();
                                return result;
                            })();
                            const tmp_40: readonly [number, number] = step_2(tmp_36, tmp_39);
                            next = tmp_40;

                            const tmp_41: Lens<
                                readonly [number, number],
                                readonly [number, number]
                            > = rt.project<readonly [number, number], readonly [number, number]>(
                                rt.ref<unknown, unknown>(
                                    () => next,
                                    (v) => {
                                        next = v;
                                    },
                                ),
                                [],
                            );
                            const tmp_42: (
                                a0: Lens<readonly [number, number], readonly [number, number]>,
                            ) => readonly [number, number] = (
                                a0: Lens<readonly [number, number], readonly [number, number]>,
                            ): readonly [number, number] => rt.copy(rt.read(a0));
                            const tmp_43: readonly [number, number] = (() => {
                                tmp_41.replace([
                                    (tmp_41.peek() as readonly [number, number])[0],
                                    (tmp_41.peek() as readonly [number, number])[1],
                                ] as unknown as readonly [number, number]);
                                let result: readonly [number, number];
                                try {
                                    result = tmp_42(tmp_41);
                                } catch (error) {
                                    if (!(error instanceof LaminarThrow)) throw error;
                                    tmp_41.finish();
                                    throw error;
                                }
                                tmp_41.finish();
                                return result;
                            })();
                            const tmp_44: Lens<
                                List<readonly [number, number]>,
                                List<readonly [number, number]>
                            > = rt.project<
                                List<readonly [number, number]>,
                                List<readonly [number, number]>
                            >(
                                rt.ref<unknown, unknown>(
                                    () => body_2,
                                    (v) => {
                                        body_2 = v;
                                    },
                                ),
                                [],
                            );
                            const tmp_45: (
                                a0: Lens<
                                    List<readonly [number, number]>,
                                    List<readonly [number, number]>
                                >,
                            ) => List<readonly [number, number]> = (
                                a0: Lens<
                                    List<readonly [number, number]>,
                                    List<readonly [number, number]>
                                >,
                            ): List<readonly [number, number]> => rt.copy(rt.read(a0));
                            const tmp_46: List<readonly [number, number]> = (() => {
                                tmp_44.replace(
                                    tmp_44.peek() as List<
                                        readonly [number, number]
                                    > as unknown as List<readonly [number, number]>,
                                );
                                let result: List<readonly [number, number]>;
                                try {
                                    result = tmp_45(tmp_44);
                                } catch (error) {
                                    if (!(error instanceof LaminarThrow)) throw error;
                                    tmp_44.finish();
                                    throw error;
                                }
                                tmp_44.finish();
                                return result;
                            })();
                            const tmp_47 = crashed(tmp_43, tmp_46);
                            {
                                const matched: boolean = tmp_47 as boolean;
                                if (matched) {
                                    const tmp_48: Lens<number, number> = rt.project<number, number>(
                                        rt.ref<unknown, unknown>(
                                            () => score_2,
                                            (v) => {
                                                score_2 = v;
                                            },
                                        ),
                                        [],
                                    );
                                    const tmp_49: (a0: Lens<number, number>) => number = (
                                        a0: Lens<number, number>,
                                    ): number => rt.copy(rt.read(a0));
                                    const tmp_50: number = (() => {
                                        tmp_48.replace(
                                            tmp_48.peek() as number as unknown as number,
                                        );
                                        let result: number;
                                        try {
                                            result = tmp_49(tmp_48);
                                        } catch (error) {
                                            if (!(error instanceof LaminarThrow)) throw error;
                                            tmp_48.finish();
                                            throw error;
                                        }
                                        tmp_48.finish();
                                        return result;
                                    })();
                                    return tmp_50;
                                } else {
                                    const tmp_51: (
                                        a0: readonly [number, number],
                                        a1: readonly [number, number],
                                    ) => boolean = (
                                        a0: readonly [number, number],
                                        a1: readonly [number, number],
                                    ): boolean => scalarEqual(a0, a1);
                                    const tmp_52: Lens<
                                        readonly [number, number],
                                        readonly [number, number]
                                    > = rt.project<
                                        readonly [number, number],
                                        readonly [number, number]
                                    >(
                                        rt.ref<unknown, unknown>(
                                            () => next,
                                            (v) => {
                                                next = v;
                                            },
                                        ),
                                        [],
                                    );
                                    const tmp_53: (
                                        a0: Lens<
                                            readonly [number, number],
                                            readonly [number, number]
                                        >,
                                    ) => readonly [number, number] = (
                                        a0: Lens<
                                            readonly [number, number],
                                            readonly [number, number]
                                        >,
                                    ): readonly [number, number] => rt.copy(rt.read(a0));
                                    const tmp_54: readonly [number, number] = (() => {
                                        tmp_52.replace([
                                            (tmp_52.peek() as readonly [number, number])[0],
                                            (tmp_52.peek() as readonly [number, number])[1],
                                        ] as unknown as readonly [number, number]);
                                        let result: readonly [number, number];
                                        try {
                                            result = tmp_53(tmp_52);
                                        } catch (error) {
                                            if (!(error instanceof LaminarThrow)) throw error;
                                            tmp_52.finish();
                                            throw error;
                                        }
                                        tmp_52.finish();
                                        return result;
                                    })();
                                    const tmp_55: Lens<
                                        readonly [number, number],
                                        readonly [number, number]
                                    > = rt.project<
                                        readonly [number, number],
                                        readonly [number, number]
                                    >(
                                        rt.ref<unknown, unknown>(
                                            () => food_2,
                                            (v) => {
                                                food_2 = v;
                                            },
                                        ),
                                        [],
                                    );
                                    const tmp_56: (
                                        a0: Lens<
                                            readonly [number, number],
                                            readonly [number, number]
                                        >,
                                    ) => readonly [number, number] = (
                                        a0: Lens<
                                            readonly [number, number],
                                            readonly [number, number]
                                        >,
                                    ): readonly [number, number] => rt.copy(rt.read(a0));
                                    const tmp_57: readonly [number, number] = (() => {
                                        tmp_55.replace([
                                            (tmp_55.peek() as readonly [number, number])[0],
                                            (tmp_55.peek() as readonly [number, number])[1],
                                        ] as unknown as readonly [number, number]);
                                        let result: readonly [number, number];
                                        try {
                                            result = tmp_56(tmp_55);
                                        } catch (error) {
                                            if (!(error instanceof LaminarThrow)) throw error;
                                            tmp_55.finish();
                                            throw error;
                                        }
                                        tmp_55.finish();
                                        return result;
                                    })();
                                    const tmp_58: boolean = tmp_51(tmp_54, tmp_57);
                                    {
                                        const matched: boolean = tmp_58 as boolean;
                                        if (matched) {
                                            const tmp_59: Lens<
                                                readonly [number, number],
                                                readonly [number, number]
                                            > = rt.project<
                                                readonly [number, number],
                                                readonly [number, number]
                                            >(
                                                rt.ref<unknown, unknown>(
                                                    () => next,
                                                    (v) => {
                                                        next = v;
                                                    },
                                                ),
                                                [],
                                            );
                                            const tmp_60: (
                                                a0: Lens<
                                                    readonly [number, number],
                                                    readonly [number, number]
                                                >,
                                            ) => readonly [number, number] = (
                                                a0: Lens<
                                                    readonly [number, number],
                                                    readonly [number, number]
                                                >,
                                            ): readonly [number, number] => rt.copy(rt.read(a0));
                                            const tmp_61: readonly [number, number] = (() => {
                                                tmp_59.replace([
                                                    (tmp_59.peek() as readonly [number, number])[0],
                                                    (tmp_59.peek() as readonly [number, number])[1],
                                                ] as unknown as readonly [number, number]);
                                                let result: readonly [number, number];
                                                try {
                                                    result = tmp_60(tmp_59);
                                                } catch (error) {
                                                    if (!(error instanceof LaminarThrow))
                                                        throw error;
                                                    tmp_59.finish();
                                                    throw error;
                                                }
                                                tmp_59.finish();
                                                return result;
                                            })();
                                            const tmp_62: Lens<
                                                List<readonly [number, number]>,
                                                List<readonly [number, number]>
                                            > = rt.project<
                                                List<readonly [number, number]>,
                                                List<readonly [number, number]>
                                            >(
                                                rt.ref<unknown, unknown>(
                                                    () => body_2,
                                                    (v) => {
                                                        body_2 = v;
                                                    },
                                                ),
                                                [],
                                            );
                                            const tmp_63: (
                                                a0: Lens<
                                                    List<readonly [number, number]>,
                                                    List<readonly [number, number]>
                                                >,
                                            ) => List<readonly [number, number]> = (
                                                a0: Lens<
                                                    List<readonly [number, number]>,
                                                    List<readonly [number, number]>
                                                >,
                                            ): List<readonly [number, number]> =>
                                                rt.copy(rt.read(a0));
                                            const tmp_64: List<readonly [number, number]> = (() => {
                                                tmp_62.replace(
                                                    tmp_62.peek() as List<
                                                        readonly [number, number]
                                                    > as unknown as List<readonly [number, number]>,
                                                );
                                                let result: List<readonly [number, number]>;
                                                try {
                                                    result = tmp_63(tmp_62);
                                                } catch (error) {
                                                    if (!(error instanceof LaminarThrow))
                                                        throw error;
                                                    tmp_62.finish();
                                                    throw error;
                                                }
                                                tmp_62.finish();
                                                return result;
                                            })();
                                            const tmp_65: List<readonly [number, number]> = {
                                                tag: 'cons',
                                                items: [tmp_61, tmp_64],
                                            };
                                            grown = tmp_65;

                                            const tmp_66: Lens<
                                                List<readonly [number, number]>,
                                                List<readonly [number, number]>
                                            > = rt.project<
                                                List<readonly [number, number]>,
                                                List<readonly [number, number]>
                                            >(
                                                rt.ref<unknown, unknown>(
                                                    () => grown,
                                                    (v) => {
                                                        grown = v;
                                                    },
                                                ),
                                                [],
                                            );
                                            const tmp_67: (
                                                a0: Lens<
                                                    List<readonly [number, number]>,
                                                    List<readonly [number, number]>
                                                >,
                                            ) => List<readonly [number, number]> = (
                                                a0: Lens<
                                                    List<readonly [number, number]>,
                                                    List<readonly [number, number]>
                                                >,
                                            ): List<readonly [number, number]> =>
                                                rt.copy(rt.read(a0));
                                            const tmp_68: List<readonly [number, number]> = (() => {
                                                tmp_66.replace(
                                                    tmp_66.peek() as List<
                                                        readonly [number, number]
                                                    > as unknown as List<readonly [number, number]>,
                                                );
                                                let result: List<readonly [number, number]>;
                                                try {
                                                    result = tmp_67(tmp_66);
                                                } catch (error) {
                                                    if (!(error instanceof LaminarThrow))
                                                        throw error;
                                                    tmp_66.finish();
                                                    throw error;
                                                }
                                                tmp_66.finish();
                                                return result;
                                            })();
                                            const tmp_69: Lens<
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  },
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  }
                                            > = rt.project<
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  },
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  }
                                            >(
                                                rt.ref<unknown, unknown>(
                                                    () => dir_3,
                                                    (v) => {
                                                        dir_3 = v;
                                                    },
                                                ),
                                                [],
                                            );
                                            const tmp_70: (
                                                a0: Lens<
                                                    | {
                                                          readonly tag: 'Down';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Left';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Right';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Up';
                                                          readonly items: readonly [];
                                                      },
                                                    | {
                                                          readonly tag: 'Down';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Left';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Right';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Up';
                                                          readonly items: readonly [];
                                                      }
                                                >,
                                            ) =>
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  } = (
                                                a0: Lens<
                                                    | {
                                                          readonly tag: 'Down';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Left';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Right';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Up';
                                                          readonly items: readonly [];
                                                      },
                                                    | {
                                                          readonly tag: 'Down';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Left';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Right';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Up';
                                                          readonly items: readonly [];
                                                      }
                                                >,
                                            ):
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  } => rt.copy(rt.read(a0));
                                            const tmp_71:
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  } = (() => {
                                                tmp_69.replace(
                                                    tmp_69.peek() as
                                                        | {
                                                              readonly tag: 'Down';
                                                              readonly items: readonly [];
                                                          }
                                                        | {
                                                              readonly tag: 'Left';
                                                              readonly items: readonly [];
                                                          }
                                                        | {
                                                              readonly tag: 'Right';
                                                              readonly items: readonly [];
                                                          }
                                                        | {
                                                              readonly tag: 'Up';
                                                              readonly items: readonly [];
                                                          } as unknown as
                                                        | {
                                                              readonly tag: 'Down';
                                                              readonly items: readonly [];
                                                          }
                                                        | {
                                                              readonly tag: 'Left';
                                                              readonly items: readonly [];
                                                          }
                                                        | {
                                                              readonly tag: 'Right';
                                                              readonly items: readonly [];
                                                          }
                                                        | {
                                                              readonly tag: 'Up';
                                                              readonly items: readonly [];
                                                          },
                                                );
                                                let result:
                                                    | {
                                                          readonly tag: 'Down';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Left';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Right';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Up';
                                                          readonly items: readonly [];
                                                      };
                                                try {
                                                    result = tmp_70(tmp_69);
                                                } catch (error) {
                                                    if (!(error instanceof LaminarThrow))
                                                        throw error;
                                                    tmp_69.finish();
                                                    throw error;
                                                }
                                                tmp_69.finish();
                                                return result;
                                            })();
                                            const tmp_72: Lens<
                                                List<readonly [number, number]>,
                                                List<readonly [number, number]>
                                            > = rt.project<
                                                List<readonly [number, number]>,
                                                List<readonly [number, number]>
                                            >(
                                                rt.ref<unknown, unknown>(
                                                    () => grown,
                                                    (v) => {
                                                        grown = v;
                                                    },
                                                ),
                                                [],
                                            );
                                            const tmp_73: (
                                                a0: Lens<
                                                    List<readonly [number, number]>,
                                                    List<readonly [number, number]>
                                                >,
                                            ) => List<readonly [number, number]> = (
                                                a0: Lens<
                                                    List<readonly [number, number]>,
                                                    List<readonly [number, number]>
                                                >,
                                            ): List<readonly [number, number]> =>
                                                rt.copy(rt.read(a0));
                                            const tmp_74: List<readonly [number, number]> = (() => {
                                                tmp_72.replace(
                                                    tmp_72.peek() as List<
                                                        readonly [number, number]
                                                    > as unknown as List<readonly [number, number]>,
                                                );
                                                let result: List<readonly [number, number]>;
                                                try {
                                                    result = tmp_73(tmp_72);
                                                } catch (error) {
                                                    if (!(error instanceof LaminarThrow))
                                                        throw error;
                                                    tmp_72.finish();
                                                    throw error;
                                                }
                                                tmp_72.finish();
                                                return result;
                                            })();
                                            const tmp_75: readonly [number, number] = (() => {
                                                let result: readonly [number, number];
                                                try {
                                                    result = placeFood(tmp_74);
                                                } catch (error) {
                                                    if (!(error instanceof LaminarThrow))
                                                        throw error;
                                                    rt.dispose(tmp_71);
                                                    rt.dispose(tmp_68);
                                                    rt.dispose(play);
                                                    throw error;
                                                }
                                                return result;
                                            })();
                                            const tmp_76: (a0: number, a1: number) => number = (
                                                a0: number,
                                                a1: number,
                                            ): number => checkedInt(a0 + a1);
                                            const tmp_77: Lens<number, number> = rt.project<
                                                number,
                                                number
                                            >(
                                                rt.ref<unknown, unknown>(
                                                    () => score_2,
                                                    (v) => {
                                                        score_2 = v;
                                                    },
                                                ),
                                                [],
                                            );
                                            const tmp_78: (a0: Lens<number, number>) => number = (
                                                a0: Lens<number, number>,
                                            ): number => rt.copy(rt.read(a0));
                                            const tmp_79: number = (() => {
                                                tmp_77.replace(
                                                    tmp_77.peek() as number as unknown as number,
                                                );
                                                let result: number;
                                                try {
                                                    result = tmp_78(tmp_77);
                                                } catch (error) {
                                                    if (!(error instanceof LaminarThrow))
                                                        throw error;
                                                    tmp_77.finish();
                                                    throw error;
                                                }
                                                tmp_77.finish();
                                                return result;
                                            })();
                                            const tmp_80: number = tmp_76(tmp_79, 1);
                                            body = tmp_68 as unknown as List<
                                                readonly [number, number]
                                            >;
                                            dir = tmp_71 as unknown as
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  };
                                            food = tmp_75 as unknown as readonly [number, number];
                                            score = tmp_80 as unknown as number;
                                            continue tail;
                                        } else {
                                            const tmp_81: Lens<
                                                readonly [number, number],
                                                readonly [number, number]
                                            > = rt.project<
                                                readonly [number, number],
                                                readonly [number, number]
                                            >(
                                                rt.ref<unknown, unknown>(
                                                    () => next,
                                                    (v) => {
                                                        next = v;
                                                    },
                                                ),
                                                [],
                                            );
                                            const tmp_82: (
                                                a0: Lens<
                                                    readonly [number, number],
                                                    readonly [number, number]
                                                >,
                                            ) => readonly [number, number] = (
                                                a0: Lens<
                                                    readonly [number, number],
                                                    readonly [number, number]
                                                >,
                                            ): readonly [number, number] => rt.copy(rt.read(a0));
                                            const tmp_83: readonly [number, number] = (() => {
                                                tmp_81.replace([
                                                    (tmp_81.peek() as readonly [number, number])[0],
                                                    (tmp_81.peek() as readonly [number, number])[1],
                                                ] as unknown as readonly [number, number]);
                                                let result: readonly [number, number];
                                                try {
                                                    result = tmp_82(tmp_81);
                                                } catch (error) {
                                                    if (!(error instanceof LaminarThrow))
                                                        throw error;
                                                    tmp_81.finish();
                                                    throw error;
                                                }
                                                tmp_81.finish();
                                                return result;
                                            })();
                                            const tmp_84: Lens<
                                                List<readonly [number, number]>,
                                                List<readonly [number, number]>
                                            > = rt.project<
                                                List<readonly [number, number]>,
                                                List<readonly [number, number]>
                                            >(
                                                rt.ref<unknown, unknown>(
                                                    () => body_2,
                                                    (v) => {
                                                        body_2 = v;
                                                    },
                                                ),
                                                [],
                                            );
                                            const tmp_85: (
                                                a0: Lens<
                                                    List<readonly [number, number]>,
                                                    List<readonly [number, number]>
                                                >,
                                            ) => List<readonly [number, number]> = (
                                                a0: Lens<
                                                    List<readonly [number, number]>,
                                                    List<readonly [number, number]>
                                                >,
                                            ): List<readonly [number, number]> =>
                                                rt.copy(rt.read(a0));
                                            const tmp_86: List<readonly [number, number]> = (() => {
                                                tmp_84.replace(
                                                    tmp_84.peek() as List<
                                                        readonly [number, number]
                                                    > as unknown as List<readonly [number, number]>,
                                                );
                                                let result: List<readonly [number, number]>;
                                                try {
                                                    result = tmp_85(tmp_84);
                                                } catch (error) {
                                                    if (!(error instanceof LaminarThrow))
                                                        throw error;
                                                    tmp_84.finish();
                                                    throw error;
                                                }
                                                tmp_84.finish();
                                                return result;
                                            })();
                                            const tmp_87: List<readonly [number, number]> =
                                                dropLast<readonly [number, number]>(tmp_86);
                                            const tmp_88: List<readonly [number, number]> = {
                                                tag: 'cons',
                                                items: [tmp_83, tmp_87],
                                            };
                                            const tmp_89: Lens<
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  },
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  }
                                            > = rt.project<
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  },
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  }
                                            >(
                                                rt.ref<unknown, unknown>(
                                                    () => dir_3,
                                                    (v) => {
                                                        dir_3 = v;
                                                    },
                                                ),
                                                [],
                                            );
                                            const tmp_90: (
                                                a0: Lens<
                                                    | {
                                                          readonly tag: 'Down';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Left';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Right';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Up';
                                                          readonly items: readonly [];
                                                      },
                                                    | {
                                                          readonly tag: 'Down';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Left';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Right';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Up';
                                                          readonly items: readonly [];
                                                      }
                                                >,
                                            ) =>
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  } = (
                                                a0: Lens<
                                                    | {
                                                          readonly tag: 'Down';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Left';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Right';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Up';
                                                          readonly items: readonly [];
                                                      },
                                                    | {
                                                          readonly tag: 'Down';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Left';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Right';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Up';
                                                          readonly items: readonly [];
                                                      }
                                                >,
                                            ):
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  } => rt.copy(rt.read(a0));
                                            const tmp_91:
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  } = (() => {
                                                tmp_89.replace(
                                                    tmp_89.peek() as
                                                        | {
                                                              readonly tag: 'Down';
                                                              readonly items: readonly [];
                                                          }
                                                        | {
                                                              readonly tag: 'Left';
                                                              readonly items: readonly [];
                                                          }
                                                        | {
                                                              readonly tag: 'Right';
                                                              readonly items: readonly [];
                                                          }
                                                        | {
                                                              readonly tag: 'Up';
                                                              readonly items: readonly [];
                                                          } as unknown as
                                                        | {
                                                              readonly tag: 'Down';
                                                              readonly items: readonly [];
                                                          }
                                                        | {
                                                              readonly tag: 'Left';
                                                              readonly items: readonly [];
                                                          }
                                                        | {
                                                              readonly tag: 'Right';
                                                              readonly items: readonly [];
                                                          }
                                                        | {
                                                              readonly tag: 'Up';
                                                              readonly items: readonly [];
                                                          },
                                                );
                                                let result:
                                                    | {
                                                          readonly tag: 'Down';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Left';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Right';
                                                          readonly items: readonly [];
                                                      }
                                                    | {
                                                          readonly tag: 'Up';
                                                          readonly items: readonly [];
                                                      };
                                                try {
                                                    result = tmp_90(tmp_89);
                                                } catch (error) {
                                                    if (!(error instanceof LaminarThrow))
                                                        throw error;
                                                    tmp_89.finish();
                                                    throw error;
                                                }
                                                tmp_89.finish();
                                                return result;
                                            })();
                                            const tmp_92: Lens<
                                                readonly [number, number],
                                                readonly [number, number]
                                            > = rt.project<
                                                readonly [number, number],
                                                readonly [number, number]
                                            >(
                                                rt.ref<unknown, unknown>(
                                                    () => food_2,
                                                    (v) => {
                                                        food_2 = v;
                                                    },
                                                ),
                                                [],
                                            );
                                            const tmp_93: (
                                                a0: Lens<
                                                    readonly [number, number],
                                                    readonly [number, number]
                                                >,
                                            ) => readonly [number, number] = (
                                                a0: Lens<
                                                    readonly [number, number],
                                                    readonly [number, number]
                                                >,
                                            ): readonly [number, number] => rt.copy(rt.read(a0));
                                            const tmp_94: readonly [number, number] = (() => {
                                                tmp_92.replace([
                                                    (tmp_92.peek() as readonly [number, number])[0],
                                                    (tmp_92.peek() as readonly [number, number])[1],
                                                ] as unknown as readonly [number, number]);
                                                let result: readonly [number, number];
                                                try {
                                                    result = tmp_93(tmp_92);
                                                } catch (error) {
                                                    if (!(error instanceof LaminarThrow))
                                                        throw error;
                                                    tmp_92.finish();
                                                    throw error;
                                                }
                                                tmp_92.finish();
                                                return result;
                                            })();
                                            const tmp_95: Lens<number, number> = rt.project<
                                                number,
                                                number
                                            >(
                                                rt.ref<unknown, unknown>(
                                                    () => score_2,
                                                    (v) => {
                                                        score_2 = v;
                                                    },
                                                ),
                                                [],
                                            );
                                            const tmp_96: (a0: Lens<number, number>) => number = (
                                                a0: Lens<number, number>,
                                            ): number => rt.copy(rt.read(a0));
                                            const tmp_97: number = (() => {
                                                tmp_95.replace(
                                                    tmp_95.peek() as number as unknown as number,
                                                );
                                                let result: number;
                                                try {
                                                    result = tmp_96(tmp_95);
                                                } catch (error) {
                                                    if (!(error instanceof LaminarThrow))
                                                        throw error;
                                                    tmp_95.finish();
                                                    throw error;
                                                }
                                                tmp_95.finish();
                                                return result;
                                            })();
                                            body = tmp_88 as unknown as List<
                                                readonly [number, number]
                                            >;
                                            dir = tmp_91 as unknown as
                                                | {
                                                      readonly tag: 'Down';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Left';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Right';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'Up';
                                                      readonly items: readonly [];
                                                  };
                                            food = tmp_94 as unknown as readonly [number, number];
                                            score = tmp_97 as unknown as number;
                                            continue tail;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
function game(): number {
    let body: unknown;
    let score: unknown;
    const tmp: readonly [number, number] = [5, 5];
    const tmp_2: readonly [number, number] = [4, 5];
    const tmp_3: readonly [number, number] = [3, 5];
    const tmp_4: List<readonly [number, number]> = { tag: 'nil', items: [] };
    const tmp_5: List<readonly [number, number]> = { tag: 'cons', items: [tmp_3, tmp_4] };
    const tmp_6: List<readonly [number, number]> = { tag: 'cons', items: [tmp_2, tmp_5] };
    const tmp_7: List<readonly [number, number]> = { tag: 'cons', items: [tmp, tmp_6] };
    body = tmp_7;

    const tmp_8: Lens<
        List<readonly [number, number]>,
        List<readonly [number, number]>
    > = rt.project<List<readonly [number, number]>, List<readonly [number, number]>>(
        rt.ref<unknown, unknown>(
            () => body,
            (v) => {
                body = v;
            },
        ),
        [],
    );
    const tmp_9: (
        a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
    ) => List<readonly [number, number]> = (
        a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
    ): List<readonly [number, number]> => rt.copy(rt.read(a0));
    const tmp_10: List<readonly [number, number]> = (() => {
        tmp_8.replace(
            tmp_8.peek() as List<readonly [number, number]> as unknown as List<
                readonly [number, number]
            >,
        );
        let result: List<readonly [number, number]>;
        try {
            result = tmp_9(tmp_8);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_8.finish();
            throw error;
        }
        tmp_8.finish();
        return result;
    })();
    const tmp_11:
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] } = { tag: 'Right', items: [] };
    const tmp_12: Lens<
        List<readonly [number, number]>,
        List<readonly [number, number]>
    > = rt.project<List<readonly [number, number]>, List<readonly [number, number]>>(
        rt.ref<unknown, unknown>(
            () => body,
            (v) => {
                body = v;
            },
        ),
        [],
    );
    const tmp_13: (
        a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
    ) => List<readonly [number, number]> = (
        a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
    ): List<readonly [number, number]> => rt.copy(rt.read(a0));
    const tmp_14: List<readonly [number, number]> = (() => {
        tmp_12.replace(
            tmp_12.peek() as List<readonly [number, number]> as unknown as List<
                readonly [number, number]
            >,
        );
        let result: List<readonly [number, number]>;
        try {
            result = tmp_13(tmp_12);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_12.finish();
            throw error;
        }
        tmp_12.finish();
        return result;
    })();
    const tmp_15: readonly [number, number] = (() => {
        let result: readonly [number, number];
        try {
            result = placeFood(tmp_14);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(tmp_11);
            rt.dispose(tmp_10);
            rt.dispose(play);
            throw error;
        }
        return result;
    })();
    const tmp_16: number = (() => {
        let result: number;
        try {
            result = play(tmp_10, tmp_11, tmp_15, 0);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    score = tmp_16;

    const tmp_17: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
    const tmp_18: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => score,
            (v) => {
                score = v;
            },
        ),
        [],
    );
    const tmp_19: (a0: Lens<number, number>) => number = (a0: Lens<number, number>): number =>
        rt.copy(rt.read(a0));
    const tmp_20: number = (() => {
        tmp_18.replace(tmp_18.peek() as number as unknown as number);
        let result: number;
        try {
            result = tmp_19(tmp_18);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_18.finish();
            throw error;
        }
        tmp_18.finish();
        return result;
    })();
    const tmp_21: string = 'game over, score ' + scalarDisplay(tmp_20) + '';
    (() => {
        let result: null;
        try {
            result = tmp_17(tmp_21);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    const tmp_22: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => score,
            (v) => {
                score = v;
            },
        ),
        [],
    );
    const tmp_23: (a0: Lens<number, number>) => number = (a0: Lens<number, number>): number =>
        rt.copy(rt.read(a0));
    const tmp_24: number = (() => {
        tmp_22.replace(tmp_22.peek() as number as unknown as number);
        let result: number;
        try {
            result = tmp_23(tmp_22);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_22.finish();
            throw error;
        }
        tmp_22.finish();
        return result;
    })();
    return tmp_24;
}

function program():
    | { readonly tag: 'Completed'; readonly items: readonly [number] }
    | {
          readonly tag: 'Failed';
          readonly items: readonly [
              | { readonly tag: 'InvalidRandomBound'; readonly items: readonly [number] }
              | {
                    readonly tag: 'IoError';
                    readonly items: readonly [
                        {
                            readonly message: string;
                            readonly operation: string;
                            readonly resource: string;
                        },
                    ];
                },
          ];
      }
    | {
          [K in keyof T_2]: {
              readonly tag: K;
              readonly items: T_2[K] extends null
                  ? readonly []
                  : T_2[K] extends readonly unknown[]
                    ? T_2[K]
                    : never;
          };
      }[keyof T_2] {
    let error_2: unknown;
    try {
        const tmp = game();
        const tmp_2:
            | { readonly tag: 'Completed'; readonly items: readonly [number] }
            | {
                  readonly tag: 'Failed';
                  readonly items: readonly [
                      | { readonly tag: 'InvalidRandomBound'; readonly items: readonly [number] }
                      | {
                            readonly tag: 'IoError';
                            readonly items: readonly [
                                {
                                    readonly message: string;
                                    readonly operation: string;
                                    readonly resource: string;
                                },
                            ];
                        },
                  ];
              }
            | {
                  [K in keyof T_2]: {
                      readonly tag: K;
                      readonly items: T_2[K] extends null
                          ? readonly []
                          : T_2[K] extends readonly unknown[]
                            ? T_2[K]
                            : never;
                  };
              }[keyof T_2] = { tag: 'Completed', items: [tmp] };
        return tmp_2;
    } catch (error) {
        const tmp_3:
            | { readonly tag: 'InvalidRandomBound'; readonly items: readonly [number] }
            | {
                  readonly tag: 'IoError';
                  readonly items: readonly [
                      {
                          readonly message: string;
                          readonly operation: string;
                          readonly resource: string;
                      },
                  ];
              } = caughtValue<
            | { readonly tag: 'InvalidRandomBound'; readonly items: readonly [number] }
            | {
                  readonly tag: 'IoError';
                  readonly items: readonly [
                      {
                          readonly message: string;
                          readonly operation: string;
                          readonly resource: string;
                      },
                  ];
              }
        >(error);
        {
            const matched:
                | { readonly tag: 'InvalidRandomBound'; readonly items: readonly [number] }
                | {
                      readonly tag: 'IoError';
                      readonly items: readonly [
                          {
                              readonly message: string;
                              readonly operation: string;
                              readonly resource: string;
                          },
                      ];
                  } = tmp_3 as
                | { readonly tag: 'InvalidRandomBound'; readonly items: readonly [number] }
                | {
                      readonly tag: 'IoError';
                      readonly items: readonly [
                          {
                              readonly message: string;
                              readonly operation: string;
                              readonly resource: string;
                          },
                      ];
                  };
            switch (matched['tag']) {
                default: {
                    error_2 = matched;
                    const tmp_4: Lens<
                        | { readonly tag: 'InvalidRandomBound'; readonly items: readonly [number] }
                        | {
                              readonly tag: 'IoError';
                              readonly items: readonly [
                                  {
                                      readonly message: string;
                                      readonly operation: string;
                                      readonly resource: string;
                                  },
                              ];
                          },
                        | { readonly tag: 'InvalidRandomBound'; readonly items: readonly [number] }
                        | {
                              readonly tag: 'IoError';
                              readonly items: readonly [
                                  {
                                      readonly message: string;
                                      readonly operation: string;
                                      readonly resource: string;
                                  },
                              ];
                          }
                    > = rt.project<
                        | { readonly tag: 'InvalidRandomBound'; readonly items: readonly [number] }
                        | {
                              readonly tag: 'IoError';
                              readonly items: readonly [
                                  {
                                      readonly message: string;
                                      readonly operation: string;
                                      readonly resource: string;
                                  },
                              ];
                          },
                        | { readonly tag: 'InvalidRandomBound'; readonly items: readonly [number] }
                        | {
                              readonly tag: 'IoError';
                              readonly items: readonly [
                                  {
                                      readonly message: string;
                                      readonly operation: string;
                                      readonly resource: string;
                                  },
                              ];
                          }
                    >(
                        rt.ref<unknown, unknown>(
                            () => error_2,
                            (v) => {
                                error_2 = v;
                            },
                        ),
                        [],
                    );
                    const tmp_5: (
                        a0: Lens<
                            | {
                                  readonly tag: 'InvalidRandomBound';
                                  readonly items: readonly [number];
                              }
                            | {
                                  readonly tag: 'IoError';
                                  readonly items: readonly [
                                      {
                                          readonly message: string;
                                          readonly operation: string;
                                          readonly resource: string;
                                      },
                                  ];
                              },
                            | {
                                  readonly tag: 'InvalidRandomBound';
                                  readonly items: readonly [number];
                              }
                            | {
                                  readonly tag: 'IoError';
                                  readonly items: readonly [
                                      {
                                          readonly message: string;
                                          readonly operation: string;
                                          readonly resource: string;
                                      },
                                  ];
                              }
                        >,
                    ) =>
                        | { readonly tag: 'InvalidRandomBound'; readonly items: readonly [number] }
                        | {
                              readonly tag: 'IoError';
                              readonly items: readonly [
                                  {
                                      readonly message: string;
                                      readonly operation: string;
                                      readonly resource: string;
                                  },
                              ];
                          } = (
                        a0: Lens<
                            | {
                                  readonly tag: 'InvalidRandomBound';
                                  readonly items: readonly [number];
                              }
                            | {
                                  readonly tag: 'IoError';
                                  readonly items: readonly [
                                      {
                                          readonly message: string;
                                          readonly operation: string;
                                          readonly resource: string;
                                      },
                                  ];
                              },
                            | {
                                  readonly tag: 'InvalidRandomBound';
                                  readonly items: readonly [number];
                              }
                            | {
                                  readonly tag: 'IoError';
                                  readonly items: readonly [
                                      {
                                          readonly message: string;
                                          readonly operation: string;
                                          readonly resource: string;
                                      },
                                  ];
                              }
                        >,
                    ):
                        | { readonly tag: 'InvalidRandomBound'; readonly items: readonly [number] }
                        | {
                              readonly tag: 'IoError';
                              readonly items: readonly [
                                  {
                                      readonly message: string;
                                      readonly operation: string;
                                      readonly resource: string;
                                  },
                              ];
                          } => rt.copy(rt.read(a0));
                    const tmp_6:
                        | { readonly tag: 'InvalidRandomBound'; readonly items: readonly [number] }
                        | {
                              readonly tag: 'IoError';
                              readonly items: readonly [
                                  {
                                      readonly message: string;
                                      readonly operation: string;
                                      readonly resource: string;
                                  },
                              ];
                          } = (() => {
                        tmp_4.replace(
                            tmp_4.peek() as
                                | {
                                      readonly tag: 'InvalidRandomBound';
                                      readonly items: readonly [number];
                                  }
                                | {
                                      readonly tag: 'IoError';
                                      readonly items: readonly [
                                          {
                                              readonly message: string;
                                              readonly operation: string;
                                              readonly resource: string;
                                          },
                                      ];
                                  } as unknown as
                                | {
                                      readonly tag: 'InvalidRandomBound';
                                      readonly items: readonly [number];
                                  }
                                | {
                                      readonly tag: 'IoError';
                                      readonly items: readonly [
                                          {
                                              readonly message: string;
                                              readonly operation: string;
                                              readonly resource: string;
                                          },
                                      ];
                                  },
                        );
                        let result:
                            | {
                                  readonly tag: 'InvalidRandomBound';
                                  readonly items: readonly [number];
                              }
                            | {
                                  readonly tag: 'IoError';
                                  readonly items: readonly [
                                      {
                                          readonly message: string;
                                          readonly operation: string;
                                          readonly resource: string;
                                      },
                                  ];
                              };
                        try {
                            result = tmp_5(tmp_4);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            tmp_4.finish();
                            throw error;
                        }
                        tmp_4.finish();
                        return result;
                    })();
                    const tmp_7:
                        | { readonly tag: 'Completed'; readonly items: readonly [number] }
                        | {
                              readonly tag: 'Failed';
                              readonly items: readonly [
                                  | {
                                        readonly tag: 'InvalidRandomBound';
                                        readonly items: readonly [number];
                                    }
                                  | {
                                        readonly tag: 'IoError';
                                        readonly items: readonly [
                                            {
                                                readonly message: string;
                                                readonly operation: string;
                                                readonly resource: string;
                                            },
                                        ];
                                    },
                              ];
                          }
                        | {
                              [K in keyof T_2]: {
                                  readonly tag: K;
                                  readonly items: T_2[K] extends null
                                      ? readonly []
                                      : T_2[K] extends readonly unknown[]
                                        ? T_2[K]
                                        : never;
                              };
                          }[keyof T_2] = { tag: 'Failed', items: [tmp_6] };
                    return tmp_7;
                }
            }
        }
    }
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
