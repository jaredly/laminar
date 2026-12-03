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
        const tmp: Lens<List<T>, List<T>> = rt.ref<List<T>, List<T>>(
            () => body_2 as List<T> | Empty,
            (v) => {
                body_2 = v;
            },
        );
        const tmp_2: (a0: Lens<List<T>, List<T>>) => List<T> = (
            a0: Lens<List<T>, List<T>>,
        ): List<T> => rt.copy(rt.read(a0));
        const tmp_3: List<T> = (() => {
            tmp.replace(tmp.peek() as List<T> as unknown as List<T>);
            return tmp_2(tmp);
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
                    const tmp_4: Lens<T, T> = rt.ref<T, T>(
                        () => segment as T | Empty,
                        (v) => {
                            segment = v;
                        },
                    );
                    const tmp_5: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                        rt.copy(rt.read(a0));
                    const tmp_6: T = (() => {
                        tmp_4.replace(tmp_4.peek() as T as unknown as T);
                        return tmp_5(tmp_4);
                    })();
                    const tmp_7: Lens<T, T> = rt.ref<T, T>(
                        () => spot_2 as T | Empty,
                        (v) => {
                            spot_2 = v;
                        },
                    );
                    const tmp_8: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                        rt.copy(rt.read(a0));
                    const tmp_9: T = (() => {
                        tmp_7.replace(tmp_7.peek() as T as unknown as T);
                        return tmp_8(tmp_7);
                    })();
                    const tmp_10: boolean = scalarEqual(tmp_6, tmp_9);
                    if (tmp_10) {
                        return true;
                    } else {
                        const tmp_11: Lens<List<T>, List<T>> = rt.ref<List<T>, List<T>>(
                            () => rest as List<T> | Empty,
                            (v) => {
                                rest = v;
                            },
                        );
                        const tmp_12: (a0: Lens<List<T>, List<T>>) => List<T> = (
                            a0: Lens<List<T>, List<T>>,
                        ): List<T> => rt.copy(rt.read(a0));
                        const tmp_13: List<T> = (() => {
                            tmp_11.replace(tmp_11.peek() as List<T> as unknown as List<T>);
                            return tmp_12(tmp_11);
                        })();
                        const tmp_14: Lens<T, T> = rt.ref<T, T>(
                            () => spot_2 as T | Empty,
                            (v) => {
                                spot_2 = v;
                            },
                        );
                        const tmp_15: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                            rt.copy(rt.read(a0));
                        const tmp_16: T = (() => {
                            tmp_14.replace(tmp_14.peek() as T as unknown as T);
                            return tmp_15(tmp_14);
                        })();
                        body = tmp_13 as unknown as List<T>;
                        spot = tmp_16 as unknown as T;
                        continue tail;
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
    const tmp: Lens<List<T>, List<T>> = rt.ref<List<T>, List<T>>(
        () => body_2 as List<T> | Empty,
        (v) => {
            body_2 = v;
        },
    );
    const tmp_2: (a0: Lens<List<T>, List<T>>) => List<T> = (a0: Lens<List<T>, List<T>>): List<T> =>
        rt.copy(rt.read(a0));
    const tmp_3: List<T> = (() => {
        tmp.replace(tmp.peek() as List<T> as unknown as List<T>);
        return tmp_2(tmp);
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
            const tmp_6: Lens<T, T> = rt.ref<T, T>(
                () => segment as T | Empty,
                (v) => {
                    segment = v;
                },
            );
            const tmp_7: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T => rt.copy(rt.read(a0));
            const tmp_8: T = (() => {
                tmp_6.replace(tmp_6.peek() as T as unknown as T);
                return tmp_7(tmp_6);
            })();
            const tmp_9: Lens<List<T>, List<T>> = rt.ref<List<T>, List<T>>(
                () => rest as List<T> | Empty,
                (v) => {
                    rest = v;
                },
            );
            const tmp_10: (a0: Lens<List<T>, List<T>>) => List<T> = (
                a0: Lens<List<T>, List<T>>,
            ): List<T> => rt.copy(rt.read(a0));
            const tmp_11: List<T> = (() => {
                tmp_9.replace(tmp_9.peek() as List<T> as unknown as List<T>);
                return tmp_10(tmp_9);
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
        > = rt.ref<List<readonly [number, number]>, List<readonly [number, number]>>(
            () => body_2 as List<readonly [number, number]> | Empty,
            (v) => {
                body_2 = v;
            },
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
            return tmp_9(tmp_8);
        })();
        const tmp_11: Lens<readonly [number, number], readonly [number, number]> = rt.ref<
            readonly [number, number],
            readonly [number, number]
        >(
            () => spot as readonly [number, number] | Empty,
            (v) => {
                spot = v;
            },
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
            return tmp_12(tmp_11);
        })();
        const tmp_14 = contains<readonly [number, number]>(tmp_10, tmp_13);
        if (tmp_14) {
            const tmp_15: Lens<
                List<readonly [number, number]>,
                List<readonly [number, number]>
            > = rt.ref<List<readonly [number, number]>, List<readonly [number, number]>>(
                () => body_2 as List<readonly [number, number]> | Empty,
                (v) => {
                    body_2 = v;
                },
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
                return tmp_16(tmp_15);
            })();
            body = tmp_17 as unknown as List<readonly [number, number]>;
            continue tail;
        } else {
            const tmp_18: Lens<readonly [number, number], readonly [number, number]> = rt.ref<
                readonly [number, number],
                readonly [number, number]
            >(
                () => spot as readonly [number, number] | Empty,
                (v) => {
                    spot = v;
                },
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
                return tmp_19(tmp_18);
            })();
            return tmp_20;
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
    const tmp: Lens<List<T>, List<T>> = rt.ref<List<T>, List<T>>(
        () => body_2 as List<T> | Empty,
        (v) => {
            body_2 = v;
        },
    );
    const tmp_2: (a0: Lens<List<T>, List<T>>) => List<T> = (a0: Lens<List<T>, List<T>>): List<T> =>
        rt.copy(rt.read(a0));
    const tmp_3: List<T> = (() => {
        tmp.replace(tmp.peek() as List<T> as unknown as List<T>);
        return tmp_2(tmp);
    })();
    {
        const matched: List<T> = tmp_3 as List<T>;
        switch (matched['tag']) {
            case 'cons': {
                head = matched.items[0];
                rt.dispose(matched.items[1]);
                const tmp_4: Lens<T, T> = rt.ref<T, T>(
                    () => spot_2 as T | Empty,
                    (v) => {
                        spot_2 = v;
                    },
                );
                const tmp_5: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T => rt.copy(rt.read(a0));
                const tmp_6: T = (() => {
                    tmp_4.replace(tmp_4.peek() as T as unknown as T);
                    return tmp_5(tmp_4);
                })();
                const tmp_7: Lens<T, T> = rt.ref<T, T>(
                    () => head as T | Empty,
                    (v) => {
                        head = v;
                    },
                );
                const tmp_8: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T => rt.copy(rt.read(a0));
                const tmp_9: T = (() => {
                    tmp_7.replace(tmp_7.peek() as T as unknown as T);
                    return tmp_8(tmp_7);
                })();
                const tmp_10: boolean = scalarEqual(tmp_6, tmp_9);
                if (tmp_10) {
                    const tmp_11: string = 'O';
                    return tmp_11;
                } else {
                    const tmp_12: Lens<List<T>, List<T>> = rt.ref<List<T>, List<T>>(
                        () => body_2 as List<T> | Empty,
                        (v) => {
                            body_2 = v;
                        },
                    );
                    const tmp_13: (a0: Lens<List<T>, List<T>>) => List<T> = (
                        a0: Lens<List<T>, List<T>>,
                    ): List<T> => rt.copy(rt.read(a0));
                    const tmp_14: List<T> = (() => {
                        tmp_12.replace(tmp_12.peek() as List<T> as unknown as List<T>);
                        return tmp_13(tmp_12);
                    })();
                    const tmp_15: Lens<T, T> = rt.ref<T, T>(
                        () => spot_2 as T | Empty,
                        (v) => {
                            spot_2 = v;
                        },
                    );
                    const tmp_16: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                        rt.copy(rt.read(a0));
                    const tmp_17: T = (() => {
                        tmp_15.replace(tmp_15.peek() as T as unknown as T);
                        return tmp_16(tmp_15);
                    })();
                    const tmp_18 = contains<T>(tmp_14, tmp_17);
                    if (tmp_18) {
                        const tmp_19: string = 'o';
                        return tmp_19;
                    } else {
                        const tmp_20: Lens<T, T> = rt.ref<T, T>(
                            () => spot_2 as T | Empty,
                            (v) => {
                                spot_2 = v;
                            },
                        );
                        const tmp_21: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                            rt.copy(rt.read(a0));
                        const tmp_22: T = (() => {
                            tmp_20.replace(tmp_20.peek() as T as unknown as T);
                            return tmp_21(tmp_20);
                        })();
                        const tmp_23: Lens<T, T> = rt.ref<T, T>(
                            () => food_2 as T | Empty,
                            (v) => {
                                food_2 = v;
                            },
                        );
                        const tmp_24: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
                            rt.copy(rt.read(a0));
                        const tmp_25: T = (() => {
                            tmp_23.replace(tmp_23.peek() as T as unknown as T);
                            return tmp_24(tmp_23);
                        })();
                        const tmp_26: boolean = scalarEqual(tmp_22, tmp_25);
                        if (tmp_26) {
                            const tmp_27: string = '*';
                            return tmp_27;
                        } else {
                            const tmp_28: string = '.';
                            return tmp_28;
                        }
                    }
                }
            }
            case 'nil': {
                const tmp_29: string = '.';
                return tmp_29;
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
    const tmp = rt.scalarRead<number>(x_2);
    const tmp_2 = width();
    const tmp_3 = tmp >= tmp_2;
    if (tmp_3) {
        const tmp_4: string = '';
        return tmp_4;
    } else {
        const tmp_5 = rt.scalarRead<number>(x_2);
        const tmp_6: Lens<T, T> = rt.ref<T, T>(
            () => y_2 as T | Empty,
            (v) => {
                y_2 = v;
            },
        );
        const tmp_7: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T => rt.copy(rt.read(a0));
        const tmp_8: T = (() => {
            tmp_6.replace(tmp_6.peek() as T as unknown as T);
            return tmp_7(tmp_6);
        })();
        const tmp_9: readonly [number, T] = [tmp_5, tmp_8];
        const tmp_10: Lens<List<readonly [number, T]>, List<readonly [number, T]>> = rt.ref<
            List<readonly [number, T]>,
            List<readonly [number, T]>
        >(
            () => body_2 as List<readonly [number, T]> | Empty,
            (v) => {
                body_2 = v;
            },
        );
        const tmp_11: (
            a0: Lens<List<readonly [number, T]>, List<readonly [number, T]>>,
        ) => List<readonly [number, T]> = (
            a0: Lens<List<readonly [number, T]>, List<readonly [number, T]>>,
        ): List<readonly [number, T]> => rt.copy(rt.read(a0));
        const tmp_12: List<readonly [number, T]> = (() => {
            tmp_10.replace(
                tmp_10.peek() as List<readonly [number, T]> as unknown as List<
                    readonly [number, T]
                >,
            );
            return tmp_11(tmp_10);
        })();
        const tmp_13: Lens<readonly [number, T], readonly [number, T]> = rt.ref<
            readonly [number, T],
            readonly [number, T]
        >(
            () => food_2 as readonly [number, T] | Empty,
            (v) => {
                food_2 = v;
            },
        );
        const tmp_14: (
            a0: Lens<readonly [number, T], readonly [number, T]>,
        ) => readonly [number, T] = (
            a0: Lens<readonly [number, T], readonly [number, T]>,
        ): readonly [number, T] => rt.copy(rt.read(a0));
        const tmp_15: readonly [number, T] = (() => {
            tmp_13.replace([
                (tmp_13.peek() as readonly [number, T])[0],
                (tmp_13.peek() as readonly [number, T])[1],
            ] as unknown as readonly [number, T]);
            return tmp_14(tmp_13);
        })();
        const tmp_16 = cell<readonly [number, T]>(tmp_9, tmp_12, tmp_15);
        const tmp_17 = rt.scalarRead<number>(x_2);
        const tmp_18 = checkedInt(tmp_17 + 1);
        const tmp_19: Lens<T, T> = rt.ref<T, T>(
            () => y_2 as T | Empty,
            (v) => {
                y_2 = v;
            },
        );
        const tmp_20: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T => rt.copy(rt.read(a0));
        const tmp_21: T = (() => {
            tmp_19.replace(tmp_19.peek() as T as unknown as T);
            return tmp_20(tmp_19);
        })();
        const tmp_22: Lens<List<readonly [number, T]>, List<readonly [number, T]>> = rt.ref<
            List<readonly [number, T]>,
            List<readonly [number, T]>
        >(
            () => body_2 as List<readonly [number, T]> | Empty,
            (v) => {
                body_2 = v;
            },
        );
        const tmp_23: (
            a0: Lens<List<readonly [number, T]>, List<readonly [number, T]>>,
        ) => List<readonly [number, T]> = (
            a0: Lens<List<readonly [number, T]>, List<readonly [number, T]>>,
        ): List<readonly [number, T]> => rt.copy(rt.read(a0));
        const tmp_24: List<readonly [number, T]> = (() => {
            tmp_22.replace(
                tmp_22.peek() as List<readonly [number, T]> as unknown as List<
                    readonly [number, T]
                >,
            );
            return tmp_23(tmp_22);
        })();
        const tmp_25: Lens<readonly [number, T], readonly [number, T]> = rt.ref<
            readonly [number, T],
            readonly [number, T]
        >(
            () => food_2 as readonly [number, T] | Empty,
            (v) => {
                food_2 = v;
            },
        );
        const tmp_26: (
            a0: Lens<readonly [number, T], readonly [number, T]>,
        ) => readonly [number, T] = (
            a0: Lens<readonly [number, T], readonly [number, T]>,
        ): readonly [number, T] => rt.copy(rt.read(a0));
        const tmp_27: readonly [number, T] = (() => {
            tmp_25.replace([
                (tmp_25.peek() as readonly [number, T])[0],
                (tmp_25.peek() as readonly [number, T])[1],
            ] as unknown as readonly [number, T]);
            return tmp_26(tmp_25);
        })();
        const tmp_28 = rowText<T>(tmp_18, tmp_21, tmp_24, tmp_27);
        const tmp_29: string = '' + scalarDisplay(tmp_16) + '' + scalarDisplay(tmp_28) + '';
        return tmp_29;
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
        const tmp = rt.scalarRead<number>(y_2);
        const tmp_2 = height();
        const tmp_3 = tmp >= tmp_2;
        if (tmp_3) {
            return null;
        } else {
            const tmp_4: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
            const tmp_5 = rt.scalarRead<number>(y_2);
            const tmp_6: Lens<
                List<readonly [number, number]>,
                List<readonly [number, number]>
            > = rt.ref<List<readonly [number, number]>, List<readonly [number, number]>>(
                () => body_2 as List<readonly [number, number]> | Empty,
                (v) => {
                    body_2 = v;
                },
            );
            const tmp_7: (
                a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
            ) => List<readonly [number, number]> = (
                a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
            ): List<readonly [number, number]> => rt.copy(rt.read(a0));
            const tmp_8: List<readonly [number, number]> = (() => {
                tmp_6.replace(
                    tmp_6.peek() as List<readonly [number, number]> as unknown as List<
                        readonly [number, number]
                    >,
                );
                return tmp_7(tmp_6);
            })();
            const tmp_9: Lens<readonly [number, number], readonly [number, number]> = rt.ref<
                readonly [number, number],
                readonly [number, number]
            >(
                () => food_2 as readonly [number, number] | Empty,
                (v) => {
                    food_2 = v;
                },
            );
            const tmp_10: (
                a0: Lens<readonly [number, number], readonly [number, number]>,
            ) => readonly [number, number] = (
                a0: Lens<readonly [number, number], readonly [number, number]>,
            ): readonly [number, number] => rt.copy(rt.read(a0));
            const tmp_11: readonly [number, number] = (() => {
                tmp_9.replace([
                    (tmp_9.peek() as readonly [number, number])[0],
                    (tmp_9.peek() as readonly [number, number])[1],
                ] as unknown as readonly [number, number]);
                return tmp_10(tmp_9);
            })();
            const tmp_12 = rowText<number>(0, tmp_5, tmp_8, tmp_11);
            (() => {
                let result: null;
                try {
                    result = tmp_4(tmp_12);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    throw error;
                }
                return result;
            })();
            const tmp_13 = rt.scalarRead<number>(y_2);
            const tmp_14 = checkedInt(tmp_13 + 1);
            const tmp_15: Lens<
                List<readonly [number, number]>,
                List<readonly [number, number]>
            > = rt.ref<List<readonly [number, number]>, List<readonly [number, number]>>(
                () => body_2 as List<readonly [number, number]> | Empty,
                (v) => {
                    body_2 = v;
                },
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
                return tmp_16(tmp_15);
            })();
            const tmp_18: Lens<readonly [number, number], readonly [number, number]> = rt.ref<
                readonly [number, number],
                readonly [number, number]
            >(
                () => food_2 as readonly [number, number] | Empty,
                (v) => {
                    food_2 = v;
                },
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
                return tmp_19(tmp_18);
            })();
            y = tmp_14 as unknown as number;
            body = tmp_17 as unknown as List<readonly [number, number]>;
            food = tmp_20 as unknown as readonly [number, number];
            continue tail;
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
    const tmp_4: Lens<T, T> = rt.ref<T, T>(
        () => score_2 as T | Empty,
        (v) => {
            score_2 = v;
        },
    );
    const tmp_5: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T => rt.copy(rt.read(a0));
    const tmp_6: T = (() => {
        tmp_4.replace(tmp_4.peek() as T as unknown as T);
        return tmp_5(tmp_4);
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
    const tmp_8: Lens<List<readonly [number, number]>, List<readonly [number, number]>> = rt.ref<
        List<readonly [number, number]>,
        List<readonly [number, number]>
    >(
        () => body_2 as List<readonly [number, number]> | Empty,
        (v) => {
            body_2 = v;
        },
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
        return tmp_9(tmp_8);
    })();
    const tmp_11: Lens<readonly [number, number], readonly [number, number]> = rt.ref<
        readonly [number, number],
        readonly [number, number]
    >(
        () => food_2 as readonly [number, number] | Empty,
        (v) => {
            food_2 = v;
        },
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
        return tmp_12(tmp_11);
    })();
    let tmp_14: null;
    try {
        tmp_14 = drawRows(0, tmp_10, tmp_13);
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        throw error;
    }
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
    const tmp = rt.scalarRead<string>(key_2);
    const tmp_2: Lens<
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
    > = rt.ref<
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
        () =>
            dir_2 as
                | (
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
                  )
                | Empty,
        (v) => {
            dir_2 = v;
        },
    );
    const tmp_3: (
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
    const tmp_4:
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
        tmp_2.replace(
            tmp_2.peek() as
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
        return tmp_3(tmp_2);
    })();
    const tmp_5: readonly [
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
    ] = [tmp, tmp_4];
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
        ] = tmp_5 as readonly [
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
            const tmp_6: Lens<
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
            > = rt.ref<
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
                () =>
                    dir_2 as
                        | (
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
                          )
                        | Empty,
                (v) => {
                    dir_2 = v;
                },
            );
            const tmp_7: (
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
            const tmp_8:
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
                tmp_6.replace(
                    tmp_6.peek() as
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
                return tmp_7(tmp_6);
            })();
            return tmp_8;
        } else if (scalarEqual(matched[0], 's') && matched[1].tag === 'Up' && true) {
            const tmp_9: Lens<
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
            > = rt.ref<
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
                () =>
                    dir_2 as
                        | (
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
                          )
                        | Empty,
                (v) => {
                    dir_2 = v;
                },
            );
            const tmp_10: (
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
            const tmp_11:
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
                tmp_9.replace(
                    tmp_9.peek() as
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
                return tmp_10(tmp_9);
            })();
            return tmp_11;
        } else if (scalarEqual(matched[0], 'a') && matched[1].tag === 'Right' && true) {
            const tmp_12: Lens<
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
            > = rt.ref<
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
                () =>
                    dir_2 as
                        | (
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
                          )
                        | Empty,
                (v) => {
                    dir_2 = v;
                },
            );
            const tmp_13: (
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
            const tmp_14:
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
                tmp_12.replace(
                    tmp_12.peek() as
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
                return tmp_13(tmp_12);
            })();
            return tmp_14;
        } else if (scalarEqual(matched[0], 'd') && matched[1].tag === 'Left' && true) {
            const tmp_15: Lens<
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
            > = rt.ref<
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
                () =>
                    dir_2 as
                        | (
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
                          )
                        | Empty,
                (v) => {
                    dir_2 = v;
                },
            );
            const tmp_16: (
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
            const tmp_17:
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
                tmp_15.replace(
                    tmp_15.peek() as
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
                return tmp_16(tmp_15);
            })();
            return tmp_17;
        } else if (scalarEqual(matched[0], 'w') && true) {
            rt.dispose(matched[1]);
            const tmp_18:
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
            return tmp_18;
        } else if (scalarEqual(matched[0], 's') && true) {
            rt.dispose(matched[1]);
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
                  }[keyof T] = { tag: 'Down', items: [] };
            return tmp_19;
        } else if (scalarEqual(matched[0], 'a') && true) {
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
                  }[keyof T] = { tag: 'Left', items: [] };
            return tmp_20;
        } else if (scalarEqual(matched[0], 'd') && true) {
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
                  }[keyof T] = { tag: 'Right', items: [] };
            return tmp_21;
        } else {
            rt.dispose(matched);
            const tmp_22: Lens<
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
            > = rt.ref<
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
                () =>
                    dir_2 as
                        | (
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
                          )
                        | Empty,
                (v) => {
                    dir_2 = v;
                },
            );
            const tmp_23: (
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
            const tmp_24:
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
                tmp_22.replace(
                    tmp_22.peek() as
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
                return tmp_23(tmp_22);
            })();
            return tmp_24;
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
    const tmp: Lens<readonly [number, number], readonly [number, number]> = rt.ref<
        readonly [number, number],
        readonly [number, number]
    >(
        () => spot_2 as readonly [number, number] | Empty,
        (v) => {
            spot_2 = v;
        },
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
        return tmp_2(tmp);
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
    > = rt.ref<
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] },
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] }
    >(
        () =>
            dir_2 as
                | (
                      | { readonly tag: 'Down'; readonly items: readonly [] }
                      | { readonly tag: 'Left'; readonly items: readonly [] }
                      | { readonly tag: 'Right'; readonly items: readonly [] }
                      | { readonly tag: 'Up'; readonly items: readonly [] }
                  )
                | Empty,
        (v) => {
            dir_2 = v;
        },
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
        return tmp_5(tmp_4);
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
                return [rt.scalarRead<number>(x), checkedInt(rt.scalarRead<number>(y) - 1)];
            }
            case 'Down': {
                return [rt.scalarRead<number>(x), checkedInt(rt.scalarRead<number>(y) + 1)];
            }
            case 'Left': {
                return [checkedInt(rt.scalarRead<number>(x) - 1), rt.scalarRead<number>(y)];
            }
            case 'Right': {
                return [checkedInt(rt.scalarRead<number>(x) + 1), rt.scalarRead<number>(y)];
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
    const tmp: Lens<readonly [number, number], readonly [number, number]> = rt.ref<
        readonly [number, number],
        readonly [number, number]
    >(
        () => head_2 as readonly [number, number] | Empty,
        (v) => {
            head_2 = v;
        },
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
        return tmp_2(tmp);
    })();
    x = tmp_3[0];
    y = tmp_3[1];

    const tmp_4 = rt.scalarRead<number>(x);
    const tmp_5 = tmp_4 < 0;
    let tmp_6: boolean;
    {
        const matched: boolean = tmp_5 as boolean;
        if (matched) {
            tmp_6 = true;
        } else {
            const tmp_7 = rt.scalarRead<number>(x);
            const tmp_8 = width();
            const tmp_9 = tmp_7 >= tmp_8;
            tmp_6 = tmp_9;
        }
    }
    let tmp_10: boolean;
    {
        const matched: boolean = tmp_6 as boolean;
        if (matched) {
            tmp_10 = true;
        } else {
            const tmp_11 = rt.scalarRead<number>(y);
            const tmp_12 = tmp_11 < 0;
            tmp_10 = tmp_12;
        }
    }
    let tmp_13: boolean;
    {
        const matched: boolean = tmp_10 as boolean;
        if (matched) {
            tmp_13 = true;
        } else {
            const tmp_14 = rt.scalarRead<number>(y);
            const tmp_15 = height();
            const tmp_16 = tmp_14 >= tmp_15;
            tmp_13 = tmp_16;
        }
    }
    if (tmp_13) {
        return true;
    } else {
        const tmp_17: Lens<
            List<readonly [number, number]>,
            List<readonly [number, number]>
        > = rt.ref<List<readonly [number, number]>, List<readonly [number, number]>>(
            () => body_2 as List<readonly [number, number]> | Empty,
            (v) => {
                body_2 = v;
            },
        );
        const tmp_18: (
            a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
        ) => List<readonly [number, number]> = (
            a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
        ): List<readonly [number, number]> => rt.copy(rt.read(a0));
        const tmp_19: List<readonly [number, number]> = (() => {
            tmp_17.replace(
                tmp_17.peek() as List<readonly [number, number]> as unknown as List<
                    readonly [number, number]
                >,
            );
            return tmp_18(tmp_17);
        })();
        const tmp_20: Lens<readonly [number, number], readonly [number, number]> = rt.ref<
            readonly [number, number],
            readonly [number, number]
        >(
            () => head_2 as readonly [number, number] | Empty,
            (v) => {
                head_2 = v;
            },
        );
        const tmp_21: (
            a0: Lens<readonly [number, number], readonly [number, number]>,
        ) => readonly [number, number] = (
            a0: Lens<readonly [number, number], readonly [number, number]>,
        ): readonly [number, number] => rt.copy(rt.read(a0));
        const tmp_22: readonly [number, number] = (() => {
            tmp_20.replace([
                (tmp_20.peek() as readonly [number, number])[0],
                (tmp_20.peek() as readonly [number, number])[1],
            ] as unknown as readonly [number, number]);
            return tmp_21(tmp_20);
        })();
        return contains<readonly [number, number]>(tmp_19, tmp_22);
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
        const tmp: Lens<List<readonly [number, number]>, List<readonly [number, number]>> = rt.ref<
            List<readonly [number, number]>,
            List<readonly [number, number]>
        >(
            () => body_2 as List<readonly [number, number]> | Empty,
            (v) => {
                body_2 = v;
            },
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
            return tmp_2(tmp);
        })();
        const tmp_4: Lens<readonly [number, number], readonly [number, number]> = rt.ref<
            readonly [number, number],
            readonly [number, number]
        >(
            () => food_2 as readonly [number, number] | Empty,
            (v) => {
                food_2 = v;
            },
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
            return tmp_5(tmp_4);
        })();
        const tmp_7 = rt.scalarRead<number>(score_2);
        let tmp_8: null;
        try {
            tmp_8 = render<number>(tmp_3, tmp_6, tmp_7);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        const tmp_9: (a0: number) => string = (a0: number): string => rt.waitKey(a0);
        const tmp_10: string = (() => {
            let result: string;
            try {
                result = tmp_9(150);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                throw error;
            }
            return result;
        })();
        key = tmp_10;

        const tmp_11 = rt.scalarRead<string>(key);
        const tmp_12: string = 'q';
        const tmp_13: boolean = scalarEqual(tmp_11, tmp_12);
        if (tmp_13) {
            return rt.scalarRead<number>(score_2);
        } else {
            const tmp_15: Lens<
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] },
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
            > = rt.ref<
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] },
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] }
            >(
                () =>
                    dir_2 as
                        | (
                              | { readonly tag: 'Down'; readonly items: readonly [] }
                              | { readonly tag: 'Left'; readonly items: readonly [] }
                              | { readonly tag: 'Right'; readonly items: readonly [] }
                              | { readonly tag: 'Up'; readonly items: readonly [] }
                          )
                        | Empty,
                (v) => {
                    dir_2 = v;
                },
            );
            const tmp_16: (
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
            const tmp_17:
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] } = (() => {
                tmp_15.replace(
                    tmp_15.peek() as
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] } as unknown as
                        | { readonly tag: 'Down'; readonly items: readonly [] }
                        | { readonly tag: 'Left'; readonly items: readonly [] }
                        | { readonly tag: 'Right'; readonly items: readonly [] }
                        | { readonly tag: 'Up'; readonly items: readonly [] },
                );
                return tmp_16(tmp_15);
            })();
            const tmp_18 = rt.scalarRead<string>(key);
            const tmp_19:
                | { readonly tag: 'Down'; readonly items: readonly [] }
                | { readonly tag: 'Left'; readonly items: readonly [] }
                | { readonly tag: 'Right'; readonly items: readonly [] }
                | { readonly tag: 'Up'; readonly items: readonly [] } = turn<{}>(tmp_17, tmp_18);
            dir_3 = tmp_19;

            const tmp_20: Lens<
                List<readonly [number, number]>,
                List<readonly [number, number]>
            > = rt.ref<List<readonly [number, number]>, List<readonly [number, number]>>(
                () => body_2 as List<readonly [number, number]> | Empty,
                (v) => {
                    body_2 = v;
                },
            );
            const tmp_21: (
                a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
            ) => List<readonly [number, number]> = (
                a0: Lens<List<readonly [number, number]>, List<readonly [number, number]>>,
            ): List<readonly [number, number]> => rt.copy(rt.read(a0));
            const tmp_22: List<readonly [number, number]> = (() => {
                tmp_20.replace(
                    tmp_20.peek() as List<readonly [number, number]> as unknown as List<
                        readonly [number, number]
                    >,
                );
                return tmp_21(tmp_20);
            })();
            {
                const matched: List<readonly [number, number]> = tmp_22 as List<
                    readonly [number, number]
                >;
                switch (matched['tag']) {
                    case 'nil': {
                        return rt.scalarRead<number>(score_2);
                    }
                    case 'cons': {
                        head = matched.items[0];
                        rt.dispose(matched.items[1]);
                        const tmp_24: Lens<readonly [number, number], readonly [number, number]> =
                            rt.ref<readonly [number, number], readonly [number, number]>(
                                () => head as readonly [number, number] | Empty,
                                (v) => {
                                    head = v;
                                },
                            );
                        const tmp_25: (
                            a0: Lens<readonly [number, number], readonly [number, number]>,
                        ) => readonly [number, number] = (
                            a0: Lens<readonly [number, number], readonly [number, number]>,
                        ): readonly [number, number] => rt.copy(rt.read(a0));
                        const tmp_26: readonly [number, number] = (() => {
                            tmp_24.replace([
                                (tmp_24.peek() as readonly [number, number])[0],
                                (tmp_24.peek() as readonly [number, number])[1],
                            ] as unknown as readonly [number, number]);
                            return tmp_25(tmp_24);
                        })();
                        const tmp_27: Lens<
                            | { readonly tag: 'Down'; readonly items: readonly [] }
                            | { readonly tag: 'Left'; readonly items: readonly [] }
                            | { readonly tag: 'Right'; readonly items: readonly [] }
                            | { readonly tag: 'Up'; readonly items: readonly [] },
                            | { readonly tag: 'Down'; readonly items: readonly [] }
                            | { readonly tag: 'Left'; readonly items: readonly [] }
                            | { readonly tag: 'Right'; readonly items: readonly [] }
                            | { readonly tag: 'Up'; readonly items: readonly [] }
                        > = rt.ref<
                            | { readonly tag: 'Down'; readonly items: readonly [] }
                            | { readonly tag: 'Left'; readonly items: readonly [] }
                            | { readonly tag: 'Right'; readonly items: readonly [] }
                            | { readonly tag: 'Up'; readonly items: readonly [] },
                            | { readonly tag: 'Down'; readonly items: readonly [] }
                            | { readonly tag: 'Left'; readonly items: readonly [] }
                            | { readonly tag: 'Right'; readonly items: readonly [] }
                            | { readonly tag: 'Up'; readonly items: readonly [] }
                        >(
                            () =>
                                dir_3 as
                                    | (
                                          | { readonly tag: 'Down'; readonly items: readonly [] }
                                          | { readonly tag: 'Left'; readonly items: readonly [] }
                                          | { readonly tag: 'Right'; readonly items: readonly [] }
                                          | { readonly tag: 'Up'; readonly items: readonly [] }
                                      )
                                    | Empty,
                            (v) => {
                                dir_3 = v;
                            },
                        );
                        const tmp_28: (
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
                        const tmp_29:
                            | { readonly tag: 'Down'; readonly items: readonly [] }
                            | { readonly tag: 'Left'; readonly items: readonly [] }
                            | { readonly tag: 'Right'; readonly items: readonly [] }
                            | { readonly tag: 'Up'; readonly items: readonly [] } = (() => {
                            tmp_27.replace(
                                tmp_27.peek() as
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
                            return tmp_28(tmp_27);
                        })();
                        const tmp_30: readonly [number, number] = step_2(tmp_26, tmp_29);
                        next = tmp_30;

                        const tmp_31: Lens<readonly [number, number], readonly [number, number]> =
                            rt.ref<readonly [number, number], readonly [number, number]>(
                                () => next as readonly [number, number] | Empty,
                                (v) => {
                                    next = v;
                                },
                            );
                        const tmp_32: (
                            a0: Lens<readonly [number, number], readonly [number, number]>,
                        ) => readonly [number, number] = (
                            a0: Lens<readonly [number, number], readonly [number, number]>,
                        ): readonly [number, number] => rt.copy(rt.read(a0));
                        const tmp_33: readonly [number, number] = (() => {
                            tmp_31.replace([
                                (tmp_31.peek() as readonly [number, number])[0],
                                (tmp_31.peek() as readonly [number, number])[1],
                            ] as unknown as readonly [number, number]);
                            return tmp_32(tmp_31);
                        })();
                        const tmp_34: Lens<
                            List<readonly [number, number]>,
                            List<readonly [number, number]>
                        > = rt.ref<
                            List<readonly [number, number]>,
                            List<readonly [number, number]>
                        >(
                            () => body_2 as List<readonly [number, number]> | Empty,
                            (v) => {
                                body_2 = v;
                            },
                        );
                        const tmp_35: (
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
                        const tmp_36: List<readonly [number, number]> = (() => {
                            tmp_34.replace(
                                tmp_34.peek() as List<readonly [number, number]> as unknown as List<
                                    readonly [number, number]
                                >,
                            );
                            return tmp_35(tmp_34);
                        })();
                        const tmp_37 = crashed(tmp_33, tmp_36);
                        if (tmp_37) {
                            return rt.scalarRead<number>(score_2);
                        } else {
                            const tmp_39: Lens<
                                readonly [number, number],
                                readonly [number, number]
                            > = rt.ref<readonly [number, number], readonly [number, number]>(
                                () => next as readonly [number, number] | Empty,
                                (v) => {
                                    next = v;
                                },
                            );
                            const tmp_40: (
                                a0: Lens<readonly [number, number], readonly [number, number]>,
                            ) => readonly [number, number] = (
                                a0: Lens<readonly [number, number], readonly [number, number]>,
                            ): readonly [number, number] => rt.copy(rt.read(a0));
                            const tmp_41: readonly [number, number] = (() => {
                                tmp_39.replace([
                                    (tmp_39.peek() as readonly [number, number])[0],
                                    (tmp_39.peek() as readonly [number, number])[1],
                                ] as unknown as readonly [number, number]);
                                return tmp_40(tmp_39);
                            })();
                            const tmp_42: Lens<
                                readonly [number, number],
                                readonly [number, number]
                            > = rt.ref<readonly [number, number], readonly [number, number]>(
                                () => food_2 as readonly [number, number] | Empty,
                                (v) => {
                                    food_2 = v;
                                },
                            );
                            const tmp_43: (
                                a0: Lens<readonly [number, number], readonly [number, number]>,
                            ) => readonly [number, number] = (
                                a0: Lens<readonly [number, number], readonly [number, number]>,
                            ): readonly [number, number] => rt.copy(rt.read(a0));
                            const tmp_44: readonly [number, number] = (() => {
                                tmp_42.replace([
                                    (tmp_42.peek() as readonly [number, number])[0],
                                    (tmp_42.peek() as readonly [number, number])[1],
                                ] as unknown as readonly [number, number]);
                                return tmp_43(tmp_42);
                            })();
                            const tmp_45: boolean = scalarEqual(tmp_41, tmp_44);
                            if (tmp_45) {
                                const tmp_46: Lens<
                                    readonly [number, number],
                                    readonly [number, number]
                                > = rt.ref<readonly [number, number], readonly [number, number]>(
                                    () => next as readonly [number, number] | Empty,
                                    (v) => {
                                        next = v;
                                    },
                                );
                                const tmp_47: (
                                    a0: Lens<readonly [number, number], readonly [number, number]>,
                                ) => readonly [number, number] = (
                                    a0: Lens<readonly [number, number], readonly [number, number]>,
                                ): readonly [number, number] => rt.copy(rt.read(a0));
                                const tmp_48: readonly [number, number] = (() => {
                                    tmp_46.replace([
                                        (tmp_46.peek() as readonly [number, number])[0],
                                        (tmp_46.peek() as readonly [number, number])[1],
                                    ] as unknown as readonly [number, number]);
                                    return tmp_47(tmp_46);
                                })();
                                const tmp_49: Lens<
                                    List<readonly [number, number]>,
                                    List<readonly [number, number]>
                                > = rt.ref<
                                    List<readonly [number, number]>,
                                    List<readonly [number, number]>
                                >(
                                    () => body_2 as List<readonly [number, number]> | Empty,
                                    (v) => {
                                        body_2 = v;
                                    },
                                );
                                const tmp_50: (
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
                                const tmp_51: List<readonly [number, number]> = (() => {
                                    tmp_49.replace(
                                        tmp_49.peek() as List<
                                            readonly [number, number]
                                        > as unknown as List<readonly [number, number]>,
                                    );
                                    return tmp_50(tmp_49);
                                })();
                                const tmp_52: List<readonly [number, number]> = {
                                    tag: 'cons',
                                    items: [tmp_48, tmp_51],
                                };
                                grown = tmp_52;

                                const tmp_53: Lens<
                                    List<readonly [number, number]>,
                                    List<readonly [number, number]>
                                > = rt.ref<
                                    List<readonly [number, number]>,
                                    List<readonly [number, number]>
                                >(
                                    () => grown as List<readonly [number, number]> | Empty,
                                    (v) => {
                                        grown = v;
                                    },
                                );
                                const tmp_54: (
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
                                const tmp_55: List<readonly [number, number]> = (() => {
                                    tmp_53.replace(
                                        tmp_53.peek() as List<
                                            readonly [number, number]
                                        > as unknown as List<readonly [number, number]>,
                                    );
                                    return tmp_54(tmp_53);
                                })();
                                const tmp_56: Lens<
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] },
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] }
                                > = rt.ref<
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] },
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] }
                                >(
                                    () =>
                                        dir_3 as
                                            | (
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
                                              )
                                            | Empty,
                                    (v) => {
                                        dir_3 = v;
                                    },
                                );
                                const tmp_57: (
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
                                const tmp_58:
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] } = (() => {
                                    tmp_56.replace(
                                        tmp_56.peek() as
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
                                    return tmp_57(tmp_56);
                                })();
                                const tmp_59: Lens<
                                    List<readonly [number, number]>,
                                    List<readonly [number, number]>
                                > = rt.ref<
                                    List<readonly [number, number]>,
                                    List<readonly [number, number]>
                                >(
                                    () => grown as List<readonly [number, number]> | Empty,
                                    (v) => {
                                        grown = v;
                                    },
                                );
                                const tmp_60: (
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
                                const tmp_61: List<readonly [number, number]> = (() => {
                                    tmp_59.replace(
                                        tmp_59.peek() as List<
                                            readonly [number, number]
                                        > as unknown as List<readonly [number, number]>,
                                    );
                                    return tmp_60(tmp_59);
                                })();
                                let tmp_62: readonly [number, number];
                                try {
                                    tmp_62 = placeFood(tmp_61);
                                } catch (error) {
                                    if (!(error instanceof LaminarThrow)) throw error;
                                    rt.dispose(tmp_58);
                                    rt.dispose(tmp_55);
                                    rt.dispose(play);
                                    throw error;
                                }
                                const tmp_63 = rt.scalarRead<number>(score_2);
                                const tmp_64 = checkedInt(tmp_63 + 1);
                                body = tmp_55 as unknown as List<readonly [number, number]>;
                                dir = tmp_58 as unknown as
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] };
                                food = tmp_62 as unknown as readonly [number, number];
                                score = tmp_64 as unknown as number;
                                continue tail;
                            } else {
                                const tmp_65: Lens<
                                    readonly [number, number],
                                    readonly [number, number]
                                > = rt.ref<readonly [number, number], readonly [number, number]>(
                                    () => next as readonly [number, number] | Empty,
                                    (v) => {
                                        next = v;
                                    },
                                );
                                const tmp_66: (
                                    a0: Lens<readonly [number, number], readonly [number, number]>,
                                ) => readonly [number, number] = (
                                    a0: Lens<readonly [number, number], readonly [number, number]>,
                                ): readonly [number, number] => rt.copy(rt.read(a0));
                                const tmp_67: readonly [number, number] = (() => {
                                    tmp_65.replace([
                                        (tmp_65.peek() as readonly [number, number])[0],
                                        (tmp_65.peek() as readonly [number, number])[1],
                                    ] as unknown as readonly [number, number]);
                                    return tmp_66(tmp_65);
                                })();
                                const tmp_68: Lens<
                                    List<readonly [number, number]>,
                                    List<readonly [number, number]>
                                > = rt.ref<
                                    List<readonly [number, number]>,
                                    List<readonly [number, number]>
                                >(
                                    () => body_2 as List<readonly [number, number]> | Empty,
                                    (v) => {
                                        body_2 = v;
                                    },
                                );
                                const tmp_69: (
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
                                const tmp_70: List<readonly [number, number]> = (() => {
                                    tmp_68.replace(
                                        tmp_68.peek() as List<
                                            readonly [number, number]
                                        > as unknown as List<readonly [number, number]>,
                                    );
                                    return tmp_69(tmp_68);
                                })();
                                const tmp_71: List<readonly [number, number]> =
                                    dropLast<readonly [number, number]>(tmp_70);
                                const tmp_72: List<readonly [number, number]> = {
                                    tag: 'cons',
                                    items: [tmp_67, tmp_71],
                                };
                                const tmp_73: Lens<
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] },
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] }
                                > = rt.ref<
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] },
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] }
                                >(
                                    () =>
                                        dir_3 as
                                            | (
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
                                              )
                                            | Empty,
                                    (v) => {
                                        dir_3 = v;
                                    },
                                );
                                const tmp_74: (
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
                                const tmp_75:
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] } = (() => {
                                    tmp_73.replace(
                                        tmp_73.peek() as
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
                                    return tmp_74(tmp_73);
                                })();
                                const tmp_76: Lens<
                                    readonly [number, number],
                                    readonly [number, number]
                                > = rt.ref<readonly [number, number], readonly [number, number]>(
                                    () => food_2 as readonly [number, number] | Empty,
                                    (v) => {
                                        food_2 = v;
                                    },
                                );
                                const tmp_77: (
                                    a0: Lens<readonly [number, number], readonly [number, number]>,
                                ) => readonly [number, number] = (
                                    a0: Lens<readonly [number, number], readonly [number, number]>,
                                ): readonly [number, number] => rt.copy(rt.read(a0));
                                const tmp_78: readonly [number, number] = (() => {
                                    tmp_76.replace([
                                        (tmp_76.peek() as readonly [number, number])[0],
                                        (tmp_76.peek() as readonly [number, number])[1],
                                    ] as unknown as readonly [number, number]);
                                    return tmp_77(tmp_76);
                                })();
                                const tmp_79 = rt.scalarRead<number>(score_2);
                                body = tmp_72 as unknown as List<readonly [number, number]>;
                                dir = tmp_75 as unknown as
                                    | { readonly tag: 'Down'; readonly items: readonly [] }
                                    | { readonly tag: 'Left'; readonly items: readonly [] }
                                    | { readonly tag: 'Right'; readonly items: readonly [] }
                                    | { readonly tag: 'Up'; readonly items: readonly [] };
                                food = tmp_78 as unknown as readonly [number, number];
                                score = tmp_79 as unknown as number;
                                continue tail;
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
    let score: number | Empty;
    const tmp: readonly [number, number] = [5, 5];
    const tmp_2: readonly [number, number] = [4, 5];
    const tmp_3: readonly [number, number] = [3, 5];
    const tmp_4: List<readonly [number, number]> = { tag: 'nil', items: [] };
    const tmp_5: List<readonly [number, number]> = { tag: 'cons', items: [tmp_3, tmp_4] };
    const tmp_6: List<readonly [number, number]> = { tag: 'cons', items: [tmp_2, tmp_5] };
    const tmp_7: List<readonly [number, number]> = { tag: 'cons', items: [tmp, tmp_6] };
    body = tmp_7;

    const tmp_8: Lens<List<readonly [number, number]>, List<readonly [number, number]>> = rt.ref<
        List<readonly [number, number]>,
        List<readonly [number, number]>
    >(
        () => body as List<readonly [number, number]> | Empty,
        (v) => {
            body = v;
        },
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
        return tmp_9(tmp_8);
    })();
    const tmp_11:
        | { readonly tag: 'Down'; readonly items: readonly [] }
        | { readonly tag: 'Left'; readonly items: readonly [] }
        | { readonly tag: 'Right'; readonly items: readonly [] }
        | { readonly tag: 'Up'; readonly items: readonly [] } = { tag: 'Right', items: [] };
    const tmp_12: Lens<List<readonly [number, number]>, List<readonly [number, number]>> = rt.ref<
        List<readonly [number, number]>,
        List<readonly [number, number]>
    >(
        () => body as List<readonly [number, number]> | Empty,
        (v) => {
            body = v;
        },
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
        return tmp_13(tmp_12);
    })();
    let tmp_15: readonly [number, number];
    try {
        tmp_15 = placeFood(tmp_14);
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        rt.dispose(tmp_11);
        rt.dispose(tmp_10);
        rt.dispose(play);
        throw error;
    }
    let tmp_16: number;
    try {
        tmp_16 = play(tmp_10, tmp_11, tmp_15, 0);
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        throw error;
    }
    score = tmp_16;

    const tmp_17: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
    const tmp_18 = rt.scalarRead<number>(score);
    const tmp_19: string = 'game over, score ' + scalarDisplay(tmp_18) + '';
    (() => {
        let result: null;
        try {
            result = tmp_17(tmp_19);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    return rt.scalarRead<number>(score);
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
                    > = rt.ref<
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
                        () =>
                            error_2 as
                                | (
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
                                  )
                                | Empty,
                        (v) => {
                            error_2 = v;
                        },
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
                        return tmp_5(tmp_4);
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
