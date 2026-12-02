import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarTrap, LaminarThrow, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

type T_2 = unknown;
const rt = createRuntime({ debug: false });
function width(): number {
    return 450;
}
function height(): number {
    return 420;
}
function limit(): number {
    return 60;
}
function headerBytes(): number {
    return 54;
}
function rowBytes(): number {
    const tmp: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 + a1);
    const tmp_2: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 * a1);
    const tmp_3 = width();
    const tmp_4: number = tmp_2(tmp_3, 3);
    const tmp_5: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        a1 === 0 ? scalarError('DivisionByZero') : checkedInt(a0 % a1);
    const tmp_6: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 - a1);
    const tmp_7: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        a1 === 0 ? scalarError('DivisionByZero') : checkedInt(a0 % a1);
    const tmp_8: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 * a1);
    const tmp_9 = width();
    const tmp_10: number = tmp_8(tmp_9, 3);
    const tmp_11: number = (() => {
        let result: number;
        try {
            result = tmp_7(tmp_10, 4);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(4);
            rt.dispose(tmp_6);
            rt.dispose(tmp_5);
            rt.dispose(tmp_4);
            rt.dispose(tmp);
            throw error;
        }
        return result;
    })();
    const tmp_12: number = tmp_6(4, tmp_11);
    const tmp_13: number = (() => {
        let result: number;
        try {
            result = tmp_5(tmp_12, 4);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(tmp_4);
            rt.dispose(tmp);
            throw error;
        }
        return result;
    })();
    const tmp_14: number = tmp(tmp_4, tmp_13);
    return tmp_14;
}
function pixelBytes(): number {
    const tmp: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 * a1);
    const tmp_2: number = (() => {
        let result: number;
        try {
            result = rowBytes();
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(tmp);
            throw error;
        }
        return result;
    })();
    const tmp_3 = height();
    const tmp_4: number = tmp(tmp_2, tmp_3);
    return tmp_4;
}
function putLE<T>(
    at: number,
    n: number,
    count: number,
    bytes: Lens<Vector<number>, Vector<number>>,
): null {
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
            let at_2: unknown;
            let n_2: unknown;
            let count_2: unknown;
            let bytes_2: unknown;
            at_2 = at;
            n_2 = n;
            count_2 = count;
            bytes_2 = bytes;
            const tmp: (a0: number, a1: number) => boolean = (a0: number, a1: number): boolean =>
                scalarEqual(a0, a1);
            const tmp_2: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => count_2,
                    (v) => {
                        count_2 = v;
                    },
                ),
                [],
            );
            const tmp_3: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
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
            const tmp_5: boolean = tmp(tmp_4, 0);
            {
                const matched: boolean = tmp_5 as boolean;
                if (matched) {
                    return settle(null);
                } else {
                    const tmp_6: Lens<Vector<number>, Vector<number>> = rt.borrow<
                        Vector<number>,
                        Vector<number>
                    >(bytes_2 as Lens<unknown, unknown>, []);
                    const tmp_7: (
                        a0: number,
                        a1: Lens<Vector<number>, Vector<number>>,
                    ) => Lens<number, number> = (
                        a0: number,
                        a1: Lens<Vector<number>, Vector<number>>,
                    ): Lens<number, number> => rt.element(a0, a1, false);
                    const tmp_8: Lens<number, number> = rt.project<number, number>(
                        rt.ref<unknown, unknown>(
                            () => at_2,
                            (v) => {
                                at_2 = v;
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
                    const tmp_11: Lens<number, number> = (() => {
                        tmp_6.replace(tmp_6.peek() as Vector<number> as unknown as Vector<number>);
                        let result: Lens<number, number>;
                        try {
                            result = tmp_7(tmp_10, tmp_6);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            tmp_6.finish();
                            throw error;
                        }
                        return rt.scoped(result, () => {
                            tmp_6.finish();
                        });
                    })();
                    const tmp_12: (a0: number, a1: number) => number = (
                        a0: number,
                        a1: number,
                    ): number => (a1 === 0 ? scalarError('DivisionByZero') : checkedInt(a0 % a1));
                    const tmp_13: Lens<number, number> = rt.project<number, number>(
                        rt.ref<unknown, unknown>(
                            () => n_2,
                            (v) => {
                                n_2 = v;
                            },
                        ),
                        [],
                    );
                    const tmp_14: (a0: Lens<number, number>) => number = (
                        a0: Lens<number, number>,
                    ): number => rt.copy(rt.read(a0));
                    const tmp_15: number = (() => {
                        tmp_13.replace(tmp_13.peek() as number as unknown as number);
                        let result: number;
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
                    const tmp_16: number = (() => {
                        let result: number;
                        try {
                            result = tmp_12(tmp_15, 256);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            tmp_11.finish();
                            throw error;
                        }
                        return result;
                    })();
                    rt.swap(tmp_11, tmp_16) as number;
                    const tmp_17: Lens<Vector<number>, Vector<number>> = rt.borrow<
                        Vector<number>,
                        Vector<number>
                    >(bytes_2 as Lens<unknown, unknown>, []);
                    const tmp_18: (a0: number, a1: number) => number = (
                        a0: number,
                        a1: number,
                    ): number => checkedInt(a0 + a1);
                    const tmp_19: number = (() => {
                        const value = at_2 as number;
                        at_2 = EMPTY;
                        return value;
                    })();
                    const tmp_20: number = tmp_18(tmp_19, 1);
                    const tmp_21: (a0: number, a1: number) => number = (
                        a0: number,
                        a1: number,
                    ): number =>
                        a1 === 0 ? scalarError('DivisionByZero') : checkedInt(Math.trunc(a0 / a1));
                    const tmp_22: (a0: number, a1: number) => number = (
                        a0: number,
                        a1: number,
                    ): number => checkedInt(a0 - a1);
                    const tmp_23: Lens<number, number> = rt.project<number, number>(
                        rt.ref<unknown, unknown>(
                            () => n_2,
                            (v) => {
                                n_2 = v;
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
                    const tmp_26: (a0: number, a1: number) => number = (
                        a0: number,
                        a1: number,
                    ): number => (a1 === 0 ? scalarError('DivisionByZero') : checkedInt(a0 % a1));
                    const tmp_27: number = (() => {
                        const value = n_2 as number;
                        n_2 = EMPTY;
                        return value;
                    })();
                    const tmp_28: number = (() => {
                        let result: number;
                        try {
                            result = tmp_26(tmp_27, 256);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            rt.dispose(tmp_25);
                            rt.dispose(tmp_22);
                            rt.dispose(tmp_21);
                            rt.dispose(tmp_20);
                            rt.dispose(putLE<T>);
                            tmp_17.finish();
                            throw error;
                        }
                        return result;
                    })();
                    const tmp_29: number = tmp_22(tmp_25, tmp_28);
                    const tmp_30: number = (() => {
                        let result: number;
                        try {
                            result = tmp_21(tmp_29, 256);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            rt.dispose(tmp_20);
                            rt.dispose(putLE<T>);
                            tmp_17.finish();
                            throw error;
                        }
                        return result;
                    })();
                    const tmp_31: (a0: number, a1: number) => number = (
                        a0: number,
                        a1: number,
                    ): number => checkedInt(a0 - a1);
                    const tmp_32: number = (() => {
                        const value = count_2 as number;
                        count_2 = EMPTY;
                        return value;
                    })();
                    const tmp_33: number = tmp_31(tmp_32, 1);
                    pending.push({
                        ok: () => {
                            tmp_17.finish();
                        },
                        lens: () => {
                            tmp_17.finish();
                        },
                        prepare: () => {},
                        raised: () => {
                            tmp_17.finish();
                        },
                    });
                    tmp_17.replace(tmp_17.peek() as Vector<number> as unknown as Vector<number>);
                    at = tmp_20 as unknown as number;
                    n = tmp_30 as unknown as number;
                    count = tmp_33 as unknown as number;
                    bytes = tmp_17 as unknown as Lens<Vector<number>, Vector<number>>;
                    continue tail;
                }
            }
        }
    } catch (error) {
        if (error instanceof LaminarThrow) drain(true);
        throw error;
    }
}
function header<T>(bytes: Lens<Vector<number>, Vector<number>>): null {
    let bytes_2: unknown;
    bytes_2 = bytes;
    const tmp: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes_2 as Lens<unknown, unknown>,
        [],
    );
    const tmp_2: (a0: number, a1: Lens<Vector<number>, Vector<number>>) => Lens<number, number> = (
        a0: number,
        a1: Lens<Vector<number>, Vector<number>>,
    ): Lens<number, number> => rt.element(a0, a1, false);
    const tmp_3: Lens<number, number> = (() => {
        tmp.replace(tmp.peek() as Vector<number> as unknown as Vector<number>);
        let result: Lens<number, number>;
        try {
            result = tmp_2(0, tmp);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp.finish();
        });
    })();
    rt.swap(tmp_3, 66) as number;
    const tmp_4: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes_2 as Lens<unknown, unknown>,
        [],
    );
    const tmp_5: (a0: number, a1: Lens<Vector<number>, Vector<number>>) => Lens<number, number> = (
        a0: number,
        a1: Lens<Vector<number>, Vector<number>>,
    ): Lens<number, number> => rt.element(a0, a1, false);
    const tmp_6: Lens<number, number> = (() => {
        tmp_4.replace(tmp_4.peek() as Vector<number> as unknown as Vector<number>);
        let result: Lens<number, number>;
        try {
            result = tmp_5(1, tmp_4);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_4.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp_4.finish();
        });
    })();
    rt.swap(tmp_6, 77) as number;
    const tmp_7: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes_2 as Lens<unknown, unknown>,
        [],
    );
    const tmp_8: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 + a1);
    const tmp_9 = headerBytes();
    const tmp_10: number = (() => {
        let result: number;
        try {
            result = pixelBytes();
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(tmp_9);
            rt.dispose(tmp_8);
            rt.dispose(2);
            rt.dispose(putLE<T>);
            tmp_7.finish();
            throw error;
        }
        return result;
    })();
    const tmp_11: number = tmp_8(tmp_9, tmp_10);
    (() => {
        tmp_7.replace(tmp_7.peek() as Vector<number> as unknown as Vector<number>);
        let result: null;
        try {
            result = putLE<T>(2, tmp_11, 4, tmp_7);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_7.finish();
            throw error;
        }
        tmp_7.finish();
        return result;
    })();
    const tmp_12: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes_2 as Lens<unknown, unknown>,
        [],
    );
    const tmp_13 = headerBytes();
    (() => {
        tmp_12.replace(tmp_12.peek() as Vector<number> as unknown as Vector<number>);
        let result: null;
        try {
            result = putLE<T>(10, tmp_13, 4, tmp_12);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_12.finish();
            throw error;
        }
        tmp_12.finish();
        return result;
    })();
    const tmp_14: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes_2 as Lens<unknown, unknown>,
        [],
    );
    (() => {
        tmp_14.replace(tmp_14.peek() as Vector<number> as unknown as Vector<number>);
        let result: null;
        try {
            result = putLE<T>(14, 40, 4, tmp_14);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_14.finish();
            throw error;
        }
        tmp_14.finish();
        return result;
    })();
    const tmp_15: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes_2 as Lens<unknown, unknown>,
        [],
    );
    const tmp_16 = width();
    (() => {
        tmp_15.replace(tmp_15.peek() as Vector<number> as unknown as Vector<number>);
        let result: null;
        try {
            result = putLE<T>(18, tmp_16, 4, tmp_15);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_15.finish();
            throw error;
        }
        tmp_15.finish();
        return result;
    })();
    const tmp_17: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes_2 as Lens<unknown, unknown>,
        [],
    );
    const tmp_18 = height();
    (() => {
        tmp_17.replace(tmp_17.peek() as Vector<number> as unknown as Vector<number>);
        let result: null;
        try {
            result = putLE<T>(22, tmp_18, 4, tmp_17);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_17.finish();
            throw error;
        }
        tmp_17.finish();
        return result;
    })();
    const tmp_19: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes_2 as Lens<unknown, unknown>,
        [],
    );
    (() => {
        tmp_19.replace(tmp_19.peek() as Vector<number> as unknown as Vector<number>);
        let result: null;
        try {
            result = putLE<T>(26, 1, 2, tmp_19);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_19.finish();
            throw error;
        }
        tmp_19.finish();
        return result;
    })();
    const tmp_20: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes_2 as Lens<unknown, unknown>,
        [],
    );
    (() => {
        tmp_20.replace(tmp_20.peek() as Vector<number> as unknown as Vector<number>);
        let result: null;
        try {
            result = putLE<T>(28, 24, 2, tmp_20);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_20.finish();
            throw error;
        }
        tmp_20.finish();
        return result;
    })();
    const tmp_21: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes_2 as Lens<unknown, unknown>,
        [],
    );
    const tmp_22: number = (() => {
        let result: number;
        try {
            result = pixelBytes();
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(34);
            rt.dispose(putLE<T>);
            tmp_21.finish();
            throw error;
        }
        return result;
    })();
    (() => {
        tmp_21.replace(tmp_21.peek() as Vector<number> as unknown as Vector<number>);
        let result: null;
        try {
            result = putLE<T>(34, tmp_22, 4, tmp_21);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_21.finish();
            throw error;
        }
        tmp_21.finish();
        return result;
    })();
    const tmp_23: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes_2 as Lens<unknown, unknown>,
        [],
    );
    (() => {
        tmp_23.replace(tmp_23.peek() as Vector<number> as unknown as Vector<number>);
        let result: null;
        try {
            result = putLE<T>(38, 2835, 4, tmp_23);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_23.finish();
            throw error;
        }
        tmp_23.finish();
        return result;
    })();
    const tmp_24: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes_2 as Lens<unknown, unknown>,
        [],
    );
    const tmp_25: null = (() => {
        tmp_24.replace(tmp_24.peek() as Vector<number> as unknown as Vector<number>);
        let result: null;
        try {
            result = putLE<T>(42, 2835, 4, tmp_24);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_24.finish();
            throw error;
        }
        tmp_24.finish();
        return result;
    })();
    return tmp_25;
}
function escape(cr: number, ci: number, zr: number, zi: number, n: number): number {
    tail: while (true) {
        let cr_2: unknown;
        let ci_2: unknown;
        let zr_2: unknown;
        let zi_2: unknown;
        let n_2: unknown;
        cr_2 = cr;
        ci_2 = ci;
        zr_2 = zr;
        zi_2 = zi;
        n_2 = n;
        const tmp: (a0: number, a1: number) => boolean = (a0: number, a1: number): boolean =>
            a0 >= a1;
        const tmp_2: Lens<number, number> = rt.project<number, number>(
            rt.ref<unknown, unknown>(
                () => n_2,
                (v) => {
                    n_2 = v;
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
        const tmp_5 = limit();
        const tmp_6: boolean = tmp(tmp_4, tmp_5);
        let tmp_7: boolean;
        {
            const matched: boolean = tmp_6 as boolean;
            if (matched) {
                tmp_7 = true;
            } else {
                const tmp_8: (a0: number, a1: number) => boolean = (
                    a0: number,
                    a1: number,
                ): boolean => a0 > a1;
                const tmp_9: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => a0 + a1;
                const tmp_10: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => a0 * a1;
                const tmp_11: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => zr_2,
                        (v) => {
                            zr_2 = v;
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
                const tmp_14: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => zr_2,
                        (v) => {
                            zr_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_15: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_16: number = (() => {
                    tmp_14.replace(tmp_14.peek() as number as unknown as number);
                    let result: number;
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
                const tmp_17: number = tmp_10(tmp_13, tmp_16);
                const tmp_18: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => a0 * a1;
                const tmp_19: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => zi_2,
                        (v) => {
                            zi_2 = v;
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
                const tmp_22: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => zi_2,
                        (v) => {
                            zi_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_23: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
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
                const tmp_25: number = tmp_18(tmp_21, tmp_24);
                const tmp_26: number = tmp_9(tmp_17, tmp_25);
                const tmp_27: boolean = tmp_8(tmp_26, 4);
                tmp_7 = tmp_27;
            }
        }
        {
            const matched: boolean = tmp_7 as boolean;
            if (matched) {
                const tmp_28: number = (() => {
                    const value = n_2 as number;
                    n_2 = EMPTY;
                    return value;
                })();
                return tmp_28;
            } else {
                const tmp_29: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => cr_2,
                        (v) => {
                            cr_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_30: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_31: number = (() => {
                    tmp_29.replace(tmp_29.peek() as number as unknown as number);
                    let result: number;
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
                const tmp_32: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => ci_2,
                        (v) => {
                            ci_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_33: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_34: number = (() => {
                    tmp_32.replace(tmp_32.peek() as number as unknown as number);
                    let result: number;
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
                const tmp_35: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => a0 + a1;
                const tmp_36: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => a0 - a1;
                const tmp_37: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => a0 * a1;
                const tmp_38: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => zr_2,
                        (v) => {
                            zr_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_39: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_40: number = (() => {
                    tmp_38.replace(tmp_38.peek() as number as unknown as number);
                    let result: number;
                    try {
                        result = tmp_39(tmp_38);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_38.finish();
                        throw error;
                    }
                    tmp_38.finish();
                    return result;
                })();
                const tmp_41: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => zr_2,
                        (v) => {
                            zr_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_42: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_43: number = (() => {
                    tmp_41.replace(tmp_41.peek() as number as unknown as number);
                    let result: number;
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
                const tmp_44: number = tmp_37(tmp_40, tmp_43);
                const tmp_45: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => a0 * a1;
                const tmp_46: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => zi_2,
                        (v) => {
                            zi_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_47: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_48: number = (() => {
                    tmp_46.replace(tmp_46.peek() as number as unknown as number);
                    let result: number;
                    try {
                        result = tmp_47(tmp_46);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_46.finish();
                        throw error;
                    }
                    tmp_46.finish();
                    return result;
                })();
                const tmp_49: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => zi_2,
                        (v) => {
                            zi_2 = v;
                        },
                    ),
                    [],
                );
                const tmp_50: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_51: number = (() => {
                    tmp_49.replace(tmp_49.peek() as number as unknown as number);
                    let result: number;
                    try {
                        result = tmp_50(tmp_49);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_49.finish();
                        throw error;
                    }
                    tmp_49.finish();
                    return result;
                })();
                const tmp_52: number = tmp_45(tmp_48, tmp_51);
                const tmp_53: number = tmp_36(tmp_44, tmp_52);
                const tmp_54: number = (() => {
                    const value = cr_2 as number;
                    cr_2 = EMPTY;
                    return value;
                })();
                const tmp_55: number = tmp_35(tmp_53, tmp_54);
                const tmp_56: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => a0 + a1;
                const tmp_57: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => a0 * a1;
                const tmp_58: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => a0 * a1;
                const tmp_59: number = (() => {
                    const value = zr_2 as number;
                    zr_2 = EMPTY;
                    return value;
                })();
                const tmp_60: number = tmp_58(2, tmp_59);
                const tmp_61: number = (() => {
                    const value = zi_2 as number;
                    zi_2 = EMPTY;
                    return value;
                })();
                const tmp_62: number = tmp_57(tmp_60, tmp_61);
                const tmp_63: number = (() => {
                    const value = ci_2 as number;
                    ci_2 = EMPTY;
                    return value;
                })();
                const tmp_64: number = tmp_56(tmp_62, tmp_63);
                const tmp_65: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => checkedInt(a0 + a1);
                const tmp_66: number = (() => {
                    const value = n_2 as number;
                    n_2 = EMPTY;
                    return value;
                })();
                const tmp_67: number = tmp_65(tmp_66, 1);
                cr = tmp_31 as unknown as number;
                ci = tmp_34 as unknown as number;
                zr = tmp_55 as unknown as number;
                zi = tmp_64 as unknown as number;
                n = tmp_67 as unknown as number;
                continue tail;
            }
        }
    }
}
function shade(n: number): readonly [number, number, number] {
    let n_2: unknown;
    let t: unknown;
    let u: unknown;
    n_2 = n;
    const tmp: (a0: number, a1: number) => boolean = (a0: number, a1: number): boolean => a0 >= a1;
    const tmp_2: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => n_2,
            (v) => {
                n_2 = v;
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
    const tmp_5 = limit();
    const tmp_6: boolean = tmp(tmp_4, tmp_5);
    {
        const matched: boolean = tmp_6 as boolean;
        if (matched) {
            return [0, 0, 0];
        } else {
            const tmp_8: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 / a1;
            const tmp_9: (a0: number) => number = (a0: number): number => Number(a0);
            const tmp_10: number = (() => {
                const value = n_2 as number;
                n_2 = EMPTY;
                return value;
            })();
            const tmp_11: number = tmp_9(tmp_10);
            const tmp_12: (a0: number) => number = (a0: number): number => Number(a0);
            const tmp_13 = limit();
            const tmp_14: number = tmp_12(tmp_13);
            const tmp_15: number = (() => {
                let result: number;
                try {
                    result = tmp_8(tmp_11, tmp_14);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    throw error;
                }
                return result;
            })();
            t = tmp_15;

            const tmp_16: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 - a1;
            const tmp_17: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => t,
                    (v) => {
                        t = v;
                    },
                ),
                [],
            );
            const tmp_18: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
            const tmp_19: number = (() => {
                tmp_17.replace(tmp_17.peek() as number as unknown as number);
                let result: number;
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
            const tmp_20: number = tmp_16(1, tmp_19);
            u = tmp_20;

            const tmp_21: (a0: number) => number = (a0: number): number =>
                roundInt('round', a0, false) as number;
            const tmp_22: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 * a1;
            const tmp_23: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 * a1;
            const tmp_24: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 * a1;
            const tmp_25: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 * a1;
            const tmp_26: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 * a1;
            const tmp_27: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => u,
                    (v) => {
                        u = v;
                    },
                ),
                [],
            );
            const tmp_28: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
            const tmp_29: number = (() => {
                tmp_27.replace(tmp_27.peek() as number as unknown as number);
                let result: number;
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
            const tmp_30: number = tmp_26(8.5, tmp_29);
            const tmp_31: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => u,
                    (v) => {
                        u = v;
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
            const tmp_34: number = tmp_25(tmp_30, tmp_33);
            const tmp_35: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => u,
                    (v) => {
                        u = v;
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
            const tmp_38: number = tmp_24(tmp_34, tmp_37);
            const tmp_39: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => t,
                    (v) => {
                        t = v;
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
            const tmp_42: number = tmp_23(tmp_38, tmp_41);
            const tmp_43: number = tmp_22(tmp_42, 255);
            const tmp_44: number = (() => {
                let result: number;
                try {
                    result = tmp_21(tmp_43);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    throw error;
                }
                return result;
            })();
            const tmp_45: (a0: number) => number = (a0: number): number =>
                roundInt('round', a0, false) as number;
            const tmp_46: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 * a1;
            const tmp_47: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 * a1;
            const tmp_48: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 * a1;
            const tmp_49: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 * a1;
            const tmp_50: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 * a1;
            const tmp_51: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => u,
                    (v) => {
                        u = v;
                    },
                ),
                [],
            );
            const tmp_52: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
            const tmp_53: number = (() => {
                tmp_51.replace(tmp_51.peek() as number as unknown as number);
                let result: number;
                try {
                    result = tmp_52(tmp_51);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_51.finish();
                    throw error;
                }
                tmp_51.finish();
                return result;
            })();
            const tmp_54: number = tmp_50(15, tmp_53);
            const tmp_55: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => u,
                    (v) => {
                        u = v;
                    },
                ),
                [],
            );
            const tmp_56: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
            const tmp_57: number = (() => {
                tmp_55.replace(tmp_55.peek() as number as unknown as number);
                let result: number;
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
            const tmp_58: number = tmp_49(tmp_54, tmp_57);
            const tmp_59: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => t,
                    (v) => {
                        t = v;
                    },
                ),
                [],
            );
            const tmp_60: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
            const tmp_61: number = (() => {
                tmp_59.replace(tmp_59.peek() as number as unknown as number);
                let result: number;
                try {
                    result = tmp_60(tmp_59);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_59.finish();
                    throw error;
                }
                tmp_59.finish();
                return result;
            })();
            const tmp_62: number = tmp_48(tmp_58, tmp_61);
            const tmp_63: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => t,
                    (v) => {
                        t = v;
                    },
                ),
                [],
            );
            const tmp_64: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
            const tmp_65: number = (() => {
                tmp_63.replace(tmp_63.peek() as number as unknown as number);
                let result: number;
                try {
                    result = tmp_64(tmp_63);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_63.finish();
                    throw error;
                }
                tmp_63.finish();
                return result;
            })();
            const tmp_66: number = tmp_47(tmp_62, tmp_65);
            const tmp_67: number = tmp_46(tmp_66, 255);
            const tmp_68: number = (() => {
                let result: number;
                try {
                    result = tmp_45(tmp_67);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    rt.dispose(tmp_44);
                    throw error;
                }
                return result;
            })();
            const tmp_69: (a0: number) => number = (a0: number): number =>
                roundInt('round', a0, false) as number;
            const tmp_70: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 * a1;
            const tmp_71: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 * a1;
            const tmp_72: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 * a1;
            const tmp_73: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 * a1;
            const tmp_74: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a0 * a1;
            const tmp_75: number = (() => {
                const value = u as number;
                u = EMPTY;
                return value;
            })();
            const tmp_76: number = tmp_74(9, tmp_75);
            const tmp_77: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => t,
                    (v) => {
                        t = v;
                    },
                ),
                [],
            );
            const tmp_78: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
            const tmp_79: number = (() => {
                tmp_77.replace(tmp_77.peek() as number as unknown as number);
                let result: number;
                try {
                    result = tmp_78(tmp_77);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_77.finish();
                    throw error;
                }
                tmp_77.finish();
                return result;
            })();
            const tmp_80: number = tmp_73(tmp_76, tmp_79);
            const tmp_81: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => t,
                    (v) => {
                        t = v;
                    },
                ),
                [],
            );
            const tmp_82: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
            const tmp_83: number = (() => {
                tmp_81.replace(tmp_81.peek() as number as unknown as number);
                let result: number;
                try {
                    result = tmp_82(tmp_81);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_81.finish();
                    throw error;
                }
                tmp_81.finish();
                return result;
            })();
            const tmp_84: number = tmp_72(tmp_80, tmp_83);
            const tmp_85: number = (() => {
                const value = t as number;
                t = EMPTY;
                return value;
            })();
            const tmp_86: number = tmp_71(tmp_84, tmp_85);
            const tmp_87: number = tmp_70(tmp_86, 255);
            const tmp_88: number = (() => {
                let result: number;
                try {
                    result = tmp_69(tmp_87);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    rt.dispose(tmp_68);
                    rt.dispose(tmp_44);
                    throw error;
                }
                return result;
            })();
            return [tmp_44, tmp_68, tmp_88];
        }
    }
}
function paint<T>(x: number, y: number, bytes: Lens<Vector<number>, Vector<number>>): number {
    let x_2: unknown;
    let y_2: unknown;
    let bytes_2: unknown;
    let blue: unknown;
    let green: unknown;
    let red: unknown;
    let at: unknown;
    x_2 = x;
    y_2 = y;
    bytes_2 = bytes;
    const tmp: (a0: number, a1: number) => number = (a0: number, a1: number): number => a0 - a1;
    const tmp_2: (a0: number, a1: number) => number = (a0: number, a1: number): number => a0 * a1;
    const tmp_3: (a0: number) => number = (a0: number): number => Number(a0);
    const tmp_4: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => x_2,
            (v) => {
                x_2 = v;
            },
        ),
        [],
    );
    const tmp_5: (a0: Lens<number, number>) => number = (a0: Lens<number, number>): number =>
        rt.copy(rt.read(a0));
    const tmp_6: number = (() => {
        tmp_4.replace(tmp_4.peek() as number as unknown as number);
        let result: number;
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
    const tmp_7: number = tmp_3(tmp_6);
    const tmp_8: (a0: number, a1: number) => number = (a0: number, a1: number): number => a0 / a1;
    const tmp_9: (a0: number) => number = (a0: number): number => Number(a0);
    const tmp_10 = width();
    const tmp_11: number = tmp_9(tmp_10);
    const tmp_12: number = (() => {
        let result: number;
        try {
            result = tmp_8(3, tmp_11);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(tmp_7);
            rt.dispose(tmp_2);
            rt.dispose(tmp);
            throw error;
        }
        return result;
    })();
    const tmp_13: number = tmp_2(tmp_7, tmp_12);
    const tmp_14: number = tmp(tmp_13, 2.1);
    const tmp_15: (a0: number, a1: number) => number = (a0: number, a1: number): number => a0 - a1;
    const tmp_16: (a0: number, a1: number) => number = (a0: number, a1: number): number => a0 * a1;
    const tmp_17: (a0: number) => number = (a0: number): number => Number(a0);
    const tmp_18: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => y_2,
            (v) => {
                y_2 = v;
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
    const tmp_21: number = tmp_17(tmp_20);
    const tmp_22: (a0: number, a1: number) => number = (a0: number, a1: number): number => a0 / a1;
    const tmp_23: (a0: number) => number = (a0: number): number => Number(a0);
    const tmp_24 = height();
    const tmp_25: number = tmp_23(tmp_24);
    const tmp_26: number = (() => {
        let result: number;
        try {
            result = tmp_22(2.4, tmp_25);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(tmp_21);
            rt.dispose(tmp_16);
            rt.dispose(1.2);
            rt.dispose(tmp_15);
            throw error;
        }
        return result;
    })();
    const tmp_27: number = tmp_16(tmp_21, tmp_26);
    const tmp_28: number = tmp_15(1.2, tmp_27);
    const tmp_29 = escape(tmp_14, tmp_28, 0, 0, 0);
    const tmp_30: readonly [number, number, number] = (() => {
        let result: readonly [number, number, number];
        try {
            result = shade(tmp_29);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    blue = tmp_30[0];
    green = tmp_30[1];
    red = tmp_30[2];

    const tmp_31: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 + a1);
    const tmp_32: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 + a1);
    const tmp_33 = headerBytes();
    const tmp_34: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 * a1);
    const tmp_35: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 - a1);
    const tmp_36: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 - a1);
    const tmp_37 = height();
    const tmp_38: number = tmp_36(tmp_37, 1);
    const tmp_39: number = (() => {
        const value = y_2 as number;
        y_2 = EMPTY;
        return value;
    })();
    const tmp_40: number = tmp_35(tmp_38, tmp_39);
    const tmp_41: number = (() => {
        let result: number;
        try {
            result = rowBytes();
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(tmp_40);
            rt.dispose(tmp_34);
            rt.dispose(tmp_33);
            rt.dispose(tmp_32);
            rt.dispose(tmp_31);
            throw error;
        }
        return result;
    })();
    const tmp_42: number = tmp_34(tmp_40, tmp_41);
    const tmp_43: number = tmp_32(tmp_33, tmp_42);
    const tmp_44: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 * a1);
    const tmp_45: number = (() => {
        const value = x_2 as number;
        x_2 = EMPTY;
        return value;
    })();
    const tmp_46: number = tmp_44(tmp_45, 3);
    const tmp_47: number = tmp_31(tmp_43, tmp_46);
    at = tmp_47;

    const tmp_48: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes_2 as Lens<unknown, unknown>,
        [],
    );
    const tmp_49: (a0: number, a1: Lens<Vector<number>, Vector<number>>) => Lens<number, number> = (
        a0: number,
        a1: Lens<Vector<number>, Vector<number>>,
    ): Lens<number, number> => rt.element(a0, a1, false);
    const tmp_50: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => at,
            (v) => {
                at = v;
            },
        ),
        [],
    );
    const tmp_51: (a0: Lens<number, number>) => number = (a0: Lens<number, number>): number =>
        rt.copy(rt.read(a0));
    const tmp_52: number = (() => {
        tmp_50.replace(tmp_50.peek() as number as unknown as number);
        let result: number;
        try {
            result = tmp_51(tmp_50);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_50.finish();
            throw error;
        }
        tmp_50.finish();
        return result;
    })();
    const tmp_53: Lens<number, number> = (() => {
        tmp_48.replace(tmp_48.peek() as Vector<number> as unknown as Vector<number>);
        let result: Lens<number, number>;
        try {
            result = tmp_49(tmp_52, tmp_48);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_48.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp_48.finish();
        });
    })();
    const tmp_54: number = (() => {
        const value = blue as number;
        blue = EMPTY;
        return value;
    })();
    rt.swap(tmp_53, tmp_54) as number;
    const tmp_55: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes_2 as Lens<unknown, unknown>,
        [],
    );
    const tmp_56: (a0: number, a1: Lens<Vector<number>, Vector<number>>) => Lens<number, number> = (
        a0: number,
        a1: Lens<Vector<number>, Vector<number>>,
    ): Lens<number, number> => rt.element(a0, a1, false);
    const tmp_57: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 + a1);
    const tmp_58: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => at,
            (v) => {
                at = v;
            },
        ),
        [],
    );
    const tmp_59: (a0: Lens<number, number>) => number = (a0: Lens<number, number>): number =>
        rt.copy(rt.read(a0));
    const tmp_60: number = (() => {
        tmp_58.replace(tmp_58.peek() as number as unknown as number);
        let result: number;
        try {
            result = tmp_59(tmp_58);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_58.finish();
            throw error;
        }
        tmp_58.finish();
        return result;
    })();
    const tmp_61: number = tmp_57(tmp_60, 1);
    const tmp_62: Lens<number, number> = (() => {
        tmp_55.replace(tmp_55.peek() as Vector<number> as unknown as Vector<number>);
        let result: Lens<number, number>;
        try {
            result = tmp_56(tmp_61, tmp_55);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_55.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp_55.finish();
        });
    })();
    const tmp_63: number = (() => {
        const value = green as number;
        green = EMPTY;
        return value;
    })();
    rt.swap(tmp_62, tmp_63) as number;
    const tmp_64: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes_2 as Lens<unknown, unknown>,
        [],
    );
    const tmp_65: (a0: number, a1: Lens<Vector<number>, Vector<number>>) => Lens<number, number> = (
        a0: number,
        a1: Lens<Vector<number>, Vector<number>>,
    ): Lens<number, number> => rt.element(a0, a1, false);
    const tmp_66: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 + a1);
    const tmp_67: number = (() => {
        const value = at as number;
        at = EMPTY;
        return value;
    })();
    const tmp_68: number = tmp_66(tmp_67, 2);
    const tmp_69: Lens<number, number> = (() => {
        tmp_64.replace(tmp_64.peek() as Vector<number> as unknown as Vector<number>);
        let result: Lens<number, number>;
        try {
            result = tmp_65(tmp_68, tmp_64);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_64.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp_64.finish();
        });
    })();
    const tmp_70: number = (() => {
        const value = red as number;
        red = EMPTY;
        return value;
    })();
    const tmp_71: number = rt.swap(tmp_69, tmp_70) as number;
    return tmp_71;
}
function paintRow<T>(x: number, y: number, bytes: Lens<Vector<number>, Vector<number>>): null {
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
            let x_2: unknown;
            let y_2: unknown;
            let bytes_2: unknown;
            x_2 = x;
            y_2 = y;
            bytes_2 = bytes;
            const tmp: (a0: number, a1: number) => boolean = (a0: number, a1: number): boolean =>
                a0 >= a1;
            const tmp_2: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => x_2,
                    (v) => {
                        x_2 = v;
                    },
                ),
                [],
            );
            const tmp_3: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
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
                    return settle(null);
                } else {
                    const tmp_7: Lens<Vector<number>, Vector<number>> = rt.borrow<
                        Vector<number>,
                        Vector<number>
                    >(bytes_2 as Lens<unknown, unknown>, []);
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
                    const tmp_11: Lens<number, number> = rt.project<number, number>(
                        rt.ref<unknown, unknown>(
                            () => y_2,
                            (v) => {
                                y_2 = v;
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
                    (() => {
                        tmp_7.replace(tmp_7.peek() as Vector<number> as unknown as Vector<number>);
                        let result: number;
                        try {
                            result = paint<T>(tmp_10, tmp_13, tmp_7);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            tmp_7.finish();
                            throw error;
                        }
                        tmp_7.finish();
                        return result;
                    })();
                    const tmp_14: Lens<Vector<number>, Vector<number>> = rt.borrow<
                        Vector<number>,
                        Vector<number>
                    >(bytes_2 as Lens<unknown, unknown>, []);
                    const tmp_15: (a0: number, a1: number) => number = (
                        a0: number,
                        a1: number,
                    ): number => checkedInt(a0 + a1);
                    const tmp_16: number = (() => {
                        const value = x_2 as number;
                        x_2 = EMPTY;
                        return value;
                    })();
                    const tmp_17: number = tmp_15(tmp_16, 1);
                    const tmp_18: number = (() => {
                        const value = y_2 as number;
                        y_2 = EMPTY;
                        return value;
                    })();
                    pending.push({
                        ok: () => {
                            tmp_14.finish();
                        },
                        lens: () => {
                            tmp_14.finish();
                        },
                        prepare: () => {},
                        raised: () => {
                            tmp_14.finish();
                        },
                    });
                    tmp_14.replace(tmp_14.peek() as Vector<number> as unknown as Vector<number>);
                    x = tmp_17 as unknown as number;
                    y = tmp_18 as unknown as number;
                    bytes = tmp_14 as unknown as Lens<Vector<number>, Vector<number>>;
                    continue tail;
                }
            }
        }
    } catch (error) {
        if (error instanceof LaminarThrow) drain(true);
        throw error;
    }
}
function paintRows<T>(y: number, bytes: Lens<Vector<number>, Vector<number>>): null {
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
            let y_2: unknown;
            let bytes_2: unknown;
            y_2 = y;
            bytes_2 = bytes;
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
            const tmp_3: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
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
                    return settle(null);
                } else {
                    const tmp_7: Lens<Vector<number>, Vector<number>> = rt.borrow<
                        Vector<number>,
                        Vector<number>
                    >(bytes_2 as Lens<unknown, unknown>, []);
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
                    (() => {
                        tmp_7.replace(tmp_7.peek() as Vector<number> as unknown as Vector<number>);
                        let result: null;
                        try {
                            result = paintRow<T>(0, tmp_10, tmp_7);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            tmp_7.finish();
                            throw error;
                        }
                        tmp_7.finish();
                        return result;
                    })();
                    const tmp_11: Lens<Vector<number>, Vector<number>> = rt.borrow<
                        Vector<number>,
                        Vector<number>
                    >(bytes_2 as Lens<unknown, unknown>, []);
                    const tmp_12: (a0: number, a1: number) => number = (
                        a0: number,
                        a1: number,
                    ): number => checkedInt(a0 + a1);
                    const tmp_13: number = (() => {
                        const value = y_2 as number;
                        y_2 = EMPTY;
                        return value;
                    })();
                    const tmp_14: number = tmp_12(tmp_13, 1);
                    pending.push({
                        ok: () => {
                            tmp_11.finish();
                        },
                        lens: () => {
                            tmp_11.finish();
                        },
                        prepare: () => {},
                        raised: () => {
                            tmp_11.finish();
                        },
                    });
                    tmp_11.replace(tmp_11.peek() as Vector<number> as unknown as Vector<number>);
                    y = tmp_14 as unknown as number;
                    bytes = tmp_11 as unknown as Lens<Vector<number>, Vector<number>>;
                    continue tail;
                }
            }
        }
    } catch (error) {
        if (error instanceof LaminarThrow) drain(true);
        throw error;
    }
}
function render(): null {
    let bytes: unknown;
    const tmp: (a0: number, a1: number) => Vector<number> = (
        a0: number,
        a1: number,
    ): Vector<number> => rt.array(a0, a1);
    const tmp_2: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 + a1);
    const tmp_3 = headerBytes();
    const tmp_4: number = (() => {
        let result: number;
        try {
            result = pixelBytes();
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(tmp_3);
            rt.dispose(tmp_2);
            rt.dispose(tmp);
            throw error;
        }
        return result;
    })();
    const tmp_5: number = tmp_2(tmp_3, tmp_4);
    const tmp_6: Vector<number> = tmp(tmp_5, 0);
    bytes = tmp_6;

    const tmp_7: Lens<Vector<number>, Vector<number>> = rt.project<Vector<number>, Vector<number>>(
        rt.ref<unknown, unknown>(
            () => bytes,
            (v) => {
                bytes = v;
            },
        ),
        [],
    );
    (() => {
        tmp_7.replace(tmp_7.peek() as Vector<number> as unknown as Vector<number>);
        let result: null;
        try {
            result = header<unknown>(tmp_7);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_7.finish();
            throw error;
        }
        tmp_7.finish();
        return result;
    })();
    const tmp_8: Lens<Vector<number>, Vector<number>> = rt.project<Vector<number>, Vector<number>>(
        rt.ref<unknown, unknown>(
            () => bytes,
            (v) => {
                bytes = v;
            },
        ),
        [],
    );
    (() => {
        tmp_8.replace(tmp_8.peek() as Vector<number> as unknown as Vector<number>);
        let result: null;
        try {
            result = paintRows<unknown>(0, tmp_8);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_8.finish();
            throw error;
        }
        tmp_8.finish();
        return result;
    })();
    const tmp_9: (a0: string, a1: Vector<number>) => null = (
        a0: string,
        a1: Vector<number>,
    ): null => rt.writeBytes(a0, a1, true, false);
    const tmp_10: string = 'mandelbrot.bmp';
    const tmp_11: Vector<number> = (() => {
        const value = bytes as Vector<number>;
        bytes = EMPTY;
        return value;
    })();
    (() => {
        let result: null;
        try {
            result = tmp_9(tmp_10, tmp_11);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    const tmp_12: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
    const tmp_13 = width();
    const tmp_14 = height();
    const tmp_15: string =
        'wrote mandelbrot.bmp, ' + scalarDisplay(tmp_13) + ' x ' + scalarDisplay(tmp_14) + '';
    const tmp_16: null = (() => {
        let result: null;
        try {
            result = tmp_12(tmp_15);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    return tmp_16;
}

function program():
    | { readonly tag: 'Completed'; readonly items: readonly [null] }
    | {
          readonly tag: 'Failed';
          readonly items: readonly [
              | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
              | {
                    readonly tag: 'IndexOutOfBounds';
                    readonly items: readonly [{ readonly index: number; readonly length: number }];
                }
              | { readonly tag: 'IntConversion'; readonly items: readonly [number] }
              | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
              | {
                    readonly tag: 'InvalidByte';
                    readonly items: readonly [{ readonly index: number; readonly value: number }];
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
              | { readonly tag: 'ResourceLimit'; readonly items: readonly [string] },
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
        const tmp: null = render();
        const tmp_2:
            | { readonly tag: 'Completed'; readonly items: readonly [null] }
            | {
                  readonly tag: 'Failed';
                  readonly items: readonly [
                      | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                      | {
                            readonly tag: 'IndexOutOfBounds';
                            readonly items: readonly [
                                { readonly index: number; readonly length: number },
                            ];
                        }
                      | { readonly tag: 'IntConversion'; readonly items: readonly [number] }
                      | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
                      | {
                            readonly tag: 'InvalidByte';
                            readonly items: readonly [
                                { readonly index: number; readonly value: number },
                            ];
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
                      | { readonly tag: 'ResourceLimit'; readonly items: readonly [string] },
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
            | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
            | {
                  readonly tag: 'IndexOutOfBounds';
                  readonly items: readonly [{ readonly index: number; readonly length: number }];
              }
            | { readonly tag: 'IntConversion'; readonly items: readonly [number] }
            | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
            | {
                  readonly tag: 'InvalidByte';
                  readonly items: readonly [{ readonly index: number; readonly value: number }];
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
            | { readonly tag: 'ResourceLimit'; readonly items: readonly [string] } = caughtValue<
            | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
            | {
                  readonly tag: 'IndexOutOfBounds';
                  readonly items: readonly [{ readonly index: number; readonly length: number }];
              }
            | { readonly tag: 'IntConversion'; readonly items: readonly [number] }
            | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
            | {
                  readonly tag: 'InvalidByte';
                  readonly items: readonly [{ readonly index: number; readonly value: number }];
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
            | { readonly tag: 'ResourceLimit'; readonly items: readonly [string] }
        >(error);
        {
            const matched:
                | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                | {
                      readonly tag: 'IndexOutOfBounds';
                      readonly items: readonly [
                          { readonly index: number; readonly length: number },
                      ];
                  }
                | { readonly tag: 'IntConversion'; readonly items: readonly [number] }
                | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
                | {
                      readonly tag: 'InvalidByte';
                      readonly items: readonly [{ readonly index: number; readonly value: number }];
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
                | { readonly tag: 'ResourceLimit'; readonly items: readonly [string] } = tmp_3 as
                | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                | {
                      readonly tag: 'IndexOutOfBounds';
                      readonly items: readonly [
                          { readonly index: number; readonly length: number },
                      ];
                  }
                | { readonly tag: 'IntConversion'; readonly items: readonly [number] }
                | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
                | {
                      readonly tag: 'InvalidByte';
                      readonly items: readonly [{ readonly index: number; readonly value: number }];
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
                | { readonly tag: 'ResourceLimit'; readonly items: readonly [string] };
            switch (matched['tag']) {
                default: {
                    error_2 = matched;
                    const tmp_4:
                        | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                        | {
                              readonly tag: 'IndexOutOfBounds';
                              readonly items: readonly [
                                  { readonly index: number; readonly length: number },
                              ];
                          }
                        | { readonly tag: 'IntConversion'; readonly items: readonly [number] }
                        | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
                        | {
                              readonly tag: 'InvalidByte';
                              readonly items: readonly [
                                  { readonly index: number; readonly value: number },
                              ];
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
                        | { readonly tag: 'ResourceLimit'; readonly items: readonly [string] } =
                        (() => {
                            const value = error_2 as
                                | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                                | {
                                      readonly tag: 'IndexOutOfBounds';
                                      readonly items: readonly [
                                          { readonly index: number; readonly length: number },
                                      ];
                                  }
                                | {
                                      readonly tag: 'IntConversion';
                                      readonly items: readonly [number];
                                  }
                                | {
                                      readonly tag: 'InvalidArrayLength';
                                      readonly items: readonly [number];
                                  }
                                | {
                                      readonly tag: 'InvalidByte';
                                      readonly items: readonly [
                                          { readonly index: number; readonly value: number },
                                      ];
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
                                | {
                                      readonly tag: 'ResourceLimit';
                                      readonly items: readonly [string];
                                  };
                            error_2 = EMPTY;
                            return value;
                        })();
                    const tmp_5:
                        | { readonly tag: 'Completed'; readonly items: readonly [null] }
                        | {
                              readonly tag: 'Failed';
                              readonly items: readonly [
                                  | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                                  | {
                                        readonly tag: 'IndexOutOfBounds';
                                        readonly items: readonly [
                                            { readonly index: number; readonly length: number },
                                        ];
                                    }
                                  | {
                                        readonly tag: 'IntConversion';
                                        readonly items: readonly [number];
                                    }
                                  | {
                                        readonly tag: 'InvalidArrayLength';
                                        readonly items: readonly [number];
                                    }
                                  | {
                                        readonly tag: 'InvalidByte';
                                        readonly items: readonly [
                                            { readonly index: number; readonly value: number },
                                        ];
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
                                  | {
                                        readonly tag: 'ResourceLimit';
                                        readonly items: readonly [string];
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
                          }[keyof T_2] = { tag: 'Failed', items: [tmp_4] };
                    return tmp_5;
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
