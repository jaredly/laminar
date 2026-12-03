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
    const tmp_2 = width();
    const tmp_3 = checkedInt(tmp_2 * 3);
    const tmp_4: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        Object.is(a1, 0) ? scalarError('DivisionByZero') : checkedInt(a0 % a1);
    const tmp_5: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 - a1);
    const tmp_6 = width();
    const tmp_7 = checkedInt(tmp_6 * 3);
    let tmp_8: number;
    try {
        tmp_8 = Object.is(4, 0) ? scalarError('DivisionByZero') : checkedInt(tmp_7 % 4);
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        rt.dispose(4);
        rt.dispose(tmp_5);
        rt.dispose(tmp_4);
        rt.dispose(tmp_3);
        rt.dispose(tmp);
        throw error;
    }
    const tmp_9: number = tmp_5(4, tmp_8);
    const tmp_10: number = (() => {
        let result: number;
        try {
            result = tmp_4(tmp_9, 4);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(tmp_3);
            rt.dispose(tmp);
            throw error;
        }
        return result;
    })();
    const tmp_11: number = tmp(tmp_3, tmp_10);
    return tmp_11;
}
function pixelBytes(): number {
    const tmp: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 * a1);
    let tmp_2: number;
    try {
        tmp_2 = rowBytes();
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        rt.dispose(tmp);
        throw error;
    }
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
    tail: while (true) {
        let at_2: unknown;
        let n_2: unknown;
        let count_2: unknown;
        let bytes_2: unknown;
        at_2 = at;
        n_2 = n;
        count_2 = count;
        bytes_2 = bytes;
        const tmp = rt.scalarRead<number>(count_2);
        const tmp_2: boolean = scalarEqual(tmp, 0);
        if (tmp_2) {
            return null;
        } else {
            const tmp_3: Lens<Vector<number>, Vector<number>> = rt.borrow<
                Vector<number>,
                Vector<number>
            >(bytes_2 as Lens<unknown, unknown>, []);
            const tmp_4: (
                a0: number,
                a1: Lens<Vector<number>, Vector<number>>,
            ) => Lens<number, number> = (
                a0: number,
                a1: Lens<Vector<number>, Vector<number>>,
            ): Lens<number, number> => rt.element(a0, a1, false);
            const tmp_5 = rt.scalarRead<number>(at_2);
            const tmp_6: Lens<number, number> = (() => {
                tmp_3.replace(tmp_3.peek() as Vector<number> as unknown as Vector<number>);
                let result: Lens<number, number>;
                try {
                    result = tmp_4(tmp_5, tmp_3);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_3.finish();
                    throw error;
                }
                return rt.scoped(result, () => {
                    tmp_3.finish();
                });
            })();
            const tmp_7 = rt.scalarRead<number>(n_2);
            let tmp_8: number;
            try {
                tmp_8 = Object.is(256, 0) ? scalarError('DivisionByZero') : checkedInt(tmp_7 % 256);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                tmp_6.finish();
                throw error;
            }
            rt.swap(tmp_6, tmp_8) as number;
            const tmp_9: Lens<Vector<number>, Vector<number>> = rt.borrow<
                Vector<number>,
                Vector<number>
            >(bytes_2 as Lens<unknown, unknown>, []);
            const tmp_10: number = (() => {
                const value = at_2 as number;
                at_2 = EMPTY;
                return value;
            })();
            const tmp_11 = checkedInt(tmp_10 + 1);
            const tmp_12: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                Object.is(a1, 0) ? scalarError('DivisionByZero') : checkedInt(Math.trunc(a0 / a1));
            const tmp_13: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                checkedInt(a0 - a1);
            const tmp_14 = rt.scalarRead<number>(n_2);
            const tmp_15: number = (() => {
                const value = n_2 as number;
                n_2 = EMPTY;
                return value;
            })();
            let tmp_16: number;
            try {
                tmp_16 = Object.is(256, 0)
                    ? scalarError('DivisionByZero')
                    : checkedInt(tmp_15 % 256);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                rt.dispose(tmp_14);
                rt.dispose(tmp_13);
                rt.dispose(tmp_12);
                rt.dispose(tmp_11);
                rt.dispose(putLE<T>);
                tmp_9.finish();
                throw error;
            }
            const tmp_17: number = tmp_13(tmp_14, tmp_16);
            const tmp_18: number = (() => {
                let result: number;
                try {
                    result = tmp_12(tmp_17, 256);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    rt.dispose(tmp_11);
                    rt.dispose(putLE<T>);
                    tmp_9.finish();
                    throw error;
                }
                return result;
            })();
            const tmp_19: number = (() => {
                const value = count_2 as number;
                count_2 = EMPTY;
                return value;
            })();
            const tmp_20 = checkedInt(tmp_19 - 1);
            tmp_9.replace(tmp_9.peek() as Vector<number> as unknown as Vector<number>);
            at = tmp_11 as unknown as number;
            n = tmp_18 as unknown as number;
            count = tmp_20 as unknown as number;
            bytes = tmp_9 as unknown as Lens<Vector<number>, Vector<number>>;
            continue tail;
        }
    }
}
function header<T>(bytes: Lens<Vector<number>, Vector<number>>): null {
    const tmp: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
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
        bytes,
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
        bytes,
        [],
    );
    const tmp_8: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 + a1);
    const tmp_9 = headerBytes();
    let tmp_10: number;
    try {
        tmp_10 = pixelBytes();
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        rt.dispose(tmp_9);
        rt.dispose(tmp_8);
        rt.dispose(2);
        rt.dispose(putLE<T>);
        tmp_7.finish();
        throw error;
    }
    const tmp_11: number = tmp_8(tmp_9, tmp_10);
    (() => {
        tmp_7.replace(tmp_7.peek() as Vector<number> as unknown as Vector<number>);
        return putLE<T>(2, tmp_11, 4, tmp_7);
    })();
    const tmp_12: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
        [],
    );
    const tmp_13 = headerBytes();
    (() => {
        tmp_12.replace(tmp_12.peek() as Vector<number> as unknown as Vector<number>);
        return putLE<T>(10, tmp_13, 4, tmp_12);
    })();
    const tmp_14: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
        [],
    );
    (() => {
        tmp_14.replace(tmp_14.peek() as Vector<number> as unknown as Vector<number>);
        return putLE<T>(14, 40, 4, tmp_14);
    })();
    const tmp_15: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
        [],
    );
    const tmp_16 = width();
    (() => {
        tmp_15.replace(tmp_15.peek() as Vector<number> as unknown as Vector<number>);
        return putLE<T>(18, tmp_16, 4, tmp_15);
    })();
    const tmp_17: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
        [],
    );
    const tmp_18 = height();
    (() => {
        tmp_17.replace(tmp_17.peek() as Vector<number> as unknown as Vector<number>);
        return putLE<T>(22, tmp_18, 4, tmp_17);
    })();
    const tmp_19: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
        [],
    );
    (() => {
        tmp_19.replace(tmp_19.peek() as Vector<number> as unknown as Vector<number>);
        return putLE<T>(26, 1, 2, tmp_19);
    })();
    const tmp_20: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
        [],
    );
    (() => {
        tmp_20.replace(tmp_20.peek() as Vector<number> as unknown as Vector<number>);
        return putLE<T>(28, 24, 2, tmp_20);
    })();
    const tmp_21: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
        [],
    );
    let tmp_22: number;
    try {
        tmp_22 = pixelBytes();
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        rt.dispose(34);
        rt.dispose(putLE<T>);
        tmp_21.finish();
        throw error;
    }
    (() => {
        tmp_21.replace(tmp_21.peek() as Vector<number> as unknown as Vector<number>);
        return putLE<T>(34, tmp_22, 4, tmp_21);
    })();
    const tmp_23: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
        [],
    );
    (() => {
        tmp_23.replace(tmp_23.peek() as Vector<number> as unknown as Vector<number>);
        return putLE<T>(38, 2835, 4, tmp_23);
    })();
    const tmp_24: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
        [],
    );
    const tmp_25: null = (() => {
        tmp_24.replace(tmp_24.peek() as Vector<number> as unknown as Vector<number>);
        return putLE<T>(42, 2835, 4, tmp_24);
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
        const tmp = rt.scalarRead<number>(n_2);
        const tmp_2 = limit();
        const tmp_3 = tmp >= tmp_2;
        let tmp_4: boolean;
        {
            const matched: boolean = tmp_3 as boolean;
            if (matched) {
                tmp_4 = true;
            } else {
                const tmp_5 = rt.scalarRead<number>(zr_2);
                const tmp_6 = rt.scalarRead<number>(zr_2);
                const tmp_7 = tmp_5 * tmp_6;
                const tmp_8 = rt.scalarRead<number>(zi_2);
                const tmp_9 = rt.scalarRead<number>(zi_2);
                const tmp_10 = tmp_8 * tmp_9;
                const tmp_11 = tmp_7 + tmp_10;
                const tmp_12 = tmp_11 > 4;
                tmp_4 = tmp_12;
            }
        }
        if (tmp_4) {
            const tmp_13: number = (() => {
                const value = n_2 as number;
                n_2 = EMPTY;
                return value;
            })();
            return tmp_13;
        } else {
            const tmp_14 = rt.scalarRead<number>(cr_2);
            const tmp_15 = rt.scalarRead<number>(ci_2);
            const tmp_16 = rt.scalarRead<number>(zr_2);
            const tmp_17 = rt.scalarRead<number>(zr_2);
            const tmp_18 = tmp_16 * tmp_17;
            const tmp_19 = rt.scalarRead<number>(zi_2);
            const tmp_20 = rt.scalarRead<number>(zi_2);
            const tmp_21 = tmp_19 * tmp_20;
            const tmp_22 = tmp_18 - tmp_21;
            const tmp_23: number = (() => {
                const value = cr_2 as number;
                cr_2 = EMPTY;
                return value;
            })();
            const tmp_24 = tmp_22 + tmp_23;
            const tmp_25: number = (() => {
                const value = zr_2 as number;
                zr_2 = EMPTY;
                return value;
            })();
            const tmp_26 = 2 * tmp_25;
            const tmp_27: number = (() => {
                const value = zi_2 as number;
                zi_2 = EMPTY;
                return value;
            })();
            const tmp_28 = tmp_26 * tmp_27;
            const tmp_29: number = (() => {
                const value = ci_2 as number;
                ci_2 = EMPTY;
                return value;
            })();
            const tmp_30 = tmp_28 + tmp_29;
            const tmp_31: number = (() => {
                const value = n_2 as number;
                n_2 = EMPTY;
                return value;
            })();
            const tmp_32 = checkedInt(tmp_31 + 1);
            cr = tmp_14 as unknown as number;
            ci = tmp_15 as unknown as number;
            zr = tmp_24 as unknown as number;
            zi = tmp_30 as unknown as number;
            n = tmp_32 as unknown as number;
            continue tail;
        }
    }
}
function shade(n: number): readonly [number, number, number] {
    const tmp = limit();
    const tmp_2 = n >= tmp;
    if (tmp_2) {
        return [0, 0, 0];
    } else {
        const tmp_4: (a0: number) => number = (a0: number): number => Number(a0);
        const tmp_5: number = tmp_4(n);
        const tmp_6: (a0: number) => number = (a0: number): number => Number(a0);
        const tmp_7 = limit();
        const tmp_8: number = tmp_6(tmp_7);
        let tmp_9: number;
        try {
            tmp_9 = tmp_5 / tmp_8;
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        const tmp_10 = 1 - tmp_9;
        const tmp_11: (a0: number) => number = (a0: number): number =>
            roundInt('round', a0, false) as number;
        const tmp_12 = 8.5 * tmp_10;
        const tmp_13 = tmp_12 * tmp_10;
        const tmp_14 = tmp_13 * tmp_10;
        const tmp_15 = tmp_14 * tmp_9;
        const tmp_16 = tmp_15 * 255;
        const tmp_17: number = (() => {
            let result: number;
            try {
                result = tmp_11(tmp_16);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                throw error;
            }
            return result;
        })();
        const tmp_18: (a0: number) => number = (a0: number): number =>
            roundInt('round', a0, false) as number;
        const tmp_19 = 15 * tmp_10;
        const tmp_20 = tmp_19 * tmp_10;
        const tmp_21 = tmp_20 * tmp_9;
        const tmp_22 = tmp_21 * tmp_9;
        const tmp_23 = tmp_22 * 255;
        const tmp_24: number = (() => {
            let result: number;
            try {
                result = tmp_18(tmp_23);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                rt.dispose(tmp_17);
                throw error;
            }
            return result;
        })();
        const tmp_25: (a0: number) => number = (a0: number): number =>
            roundInt('round', a0, false) as number;
        const tmp_26 = 9 * tmp_10;
        const tmp_27 = tmp_26 * tmp_9;
        const tmp_28 = tmp_27 * tmp_9;
        const tmp_29 = tmp_28 * tmp_9;
        const tmp_30 = tmp_29 * 255;
        const tmp_31: number = (() => {
            let result: number;
            try {
                result = tmp_25(tmp_30);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                rt.dispose(tmp_24);
                rt.dispose(tmp_17);
                throw error;
            }
            return result;
        })();
        return [tmp_17, tmp_24, tmp_31];
    }
}
function paint<T>(x: number, y: number, bytes: Lens<Vector<number>, Vector<number>>): number {
    let blue: unknown;
    let green: unknown;
    let red: unknown;
    const tmp: (a0: number, a1: number) => number = (a0: number, a1: number): number => a0 - a1;
    const tmp_2: (a0: number, a1: number) => number = (a0: number, a1: number): number => a0 * a1;
    const tmp_3: (a0: number) => number = (a0: number): number => Number(a0);
    const tmp_4: number = tmp_3(x);
    const tmp_5: (a0: number) => number = (a0: number): number => Number(a0);
    const tmp_6 = width();
    const tmp_7: number = tmp_5(tmp_6);
    let tmp_8: number;
    try {
        tmp_8 = 3 / tmp_7;
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        rt.dispose(tmp_4);
        rt.dispose(tmp_2);
        rt.dispose(tmp);
        throw error;
    }
    const tmp_9: number = tmp_2(tmp_4, tmp_8);
    const tmp_10: number = tmp(tmp_9, 2.1);
    const tmp_11: (a0: number, a1: number) => number = (a0: number, a1: number): number => a0 - a1;
    const tmp_12: (a0: number, a1: number) => number = (a0: number, a1: number): number => a0 * a1;
    const tmp_13: (a0: number) => number = (a0: number): number => Number(a0);
    const tmp_14: number = tmp_13(y);
    const tmp_15: (a0: number) => number = (a0: number): number => Number(a0);
    const tmp_16 = height();
    const tmp_17: number = tmp_15(tmp_16);
    let tmp_18: number;
    try {
        tmp_18 = 2.4 / tmp_17;
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        rt.dispose(tmp_14);
        rt.dispose(tmp_12);
        rt.dispose(1.2);
        rt.dispose(tmp_11);
        throw error;
    }
    const tmp_19: number = tmp_12(tmp_14, tmp_18);
    const tmp_20: number = tmp_11(1.2, tmp_19);
    const tmp_21 = escape(tmp_10, tmp_20, 0, 0, 0);
    let tmp_22: readonly [number, number, number];
    try {
        tmp_22 = shade(tmp_21);
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        throw error;
    }
    blue = tmp_22[0];
    green = tmp_22[1];
    red = tmp_22[2];

    const tmp_23: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 + a1);
    const tmp_24: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 + a1);
    const tmp_25 = headerBytes();
    const tmp_26: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 * a1);
    const tmp_27 = height();
    const tmp_28 = checkedInt(tmp_27 - 1);
    const tmp_29 = checkedInt(tmp_28 - y);
    let tmp_30: number;
    try {
        tmp_30 = rowBytes();
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        rt.dispose(tmp_29);
        rt.dispose(tmp_26);
        rt.dispose(tmp_25);
        rt.dispose(tmp_24);
        rt.dispose(tmp_23);
        throw error;
    }
    const tmp_31: number = tmp_26(tmp_29, tmp_30);
    const tmp_32: number = tmp_24(tmp_25, tmp_31);
    const tmp_33 = checkedInt(x * 3);
    const tmp_34: number = tmp_23(tmp_32, tmp_33);
    const tmp_35: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
        [],
    );
    const tmp_36: (a0: number, a1: Lens<Vector<number>, Vector<number>>) => Lens<number, number> = (
        a0: number,
        a1: Lens<Vector<number>, Vector<number>>,
    ): Lens<number, number> => rt.element(a0, a1, false);
    const tmp_37: Lens<number, number> = (() => {
        tmp_35.replace(tmp_35.peek() as Vector<number> as unknown as Vector<number>);
        let result: Lens<number, number>;
        try {
            result = tmp_36(tmp_34, tmp_35);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_35.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp_35.finish();
        });
    })();
    const tmp_38: number = (() => {
        const value = blue as number;
        blue = EMPTY;
        return value;
    })();
    rt.swap(tmp_37, tmp_38) as number;
    const tmp_39: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
        [],
    );
    const tmp_40: (a0: number, a1: Lens<Vector<number>, Vector<number>>) => Lens<number, number> = (
        a0: number,
        a1: Lens<Vector<number>, Vector<number>>,
    ): Lens<number, number> => rt.element(a0, a1, false);
    const tmp_41 = checkedInt(tmp_34 + 1);
    const tmp_42: Lens<number, number> = (() => {
        tmp_39.replace(tmp_39.peek() as Vector<number> as unknown as Vector<number>);
        let result: Lens<number, number>;
        try {
            result = tmp_40(tmp_41, tmp_39);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_39.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp_39.finish();
        });
    })();
    const tmp_43: number = (() => {
        const value = green as number;
        green = EMPTY;
        return value;
    })();
    rt.swap(tmp_42, tmp_43) as number;
    const tmp_44: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
        [],
    );
    const tmp_45: (a0: number, a1: Lens<Vector<number>, Vector<number>>) => Lens<number, number> = (
        a0: number,
        a1: Lens<Vector<number>, Vector<number>>,
    ): Lens<number, number> => rt.element(a0, a1, false);
    const tmp_46 = checkedInt(tmp_34 + 2);
    const tmp_47: Lens<number, number> = (() => {
        tmp_44.replace(tmp_44.peek() as Vector<number> as unknown as Vector<number>);
        let result: Lens<number, number>;
        try {
            result = tmp_45(tmp_46, tmp_44);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_44.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp_44.finish();
        });
    })();
    const tmp_48: number = (() => {
        const value = red as number;
        red = EMPTY;
        return value;
    })();
    const tmp_49: number = rt.swap(tmp_47, tmp_48) as number;
    return tmp_49;
}
function paintRow<T>(x: number, y: number, bytes: Lens<Vector<number>, Vector<number>>): null {
    tail: while (true) {
        let x_2: unknown;
        let y_2: unknown;
        let bytes_2: unknown;
        x_2 = x;
        y_2 = y;
        bytes_2 = bytes;
        const tmp = rt.scalarRead<number>(x_2);
        const tmp_2 = width();
        const tmp_3 = tmp >= tmp_2;
        if (tmp_3) {
            return null;
        } else {
            const tmp_4: Lens<Vector<number>, Vector<number>> = rt.borrow<
                Vector<number>,
                Vector<number>
            >(bytes_2 as Lens<unknown, unknown>, []);
            const tmp_5 = rt.scalarRead<number>(x_2);
            const tmp_6 = rt.scalarRead<number>(y_2);
            (() => {
                tmp_4.replace(tmp_4.peek() as Vector<number> as unknown as Vector<number>);
                let result: number;
                try {
                    result = paint<T>(tmp_5, tmp_6, tmp_4);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    throw error;
                }
                return result;
            })();
            const tmp_7: Lens<Vector<number>, Vector<number>> = rt.borrow<
                Vector<number>,
                Vector<number>
            >(bytes_2 as Lens<unknown, unknown>, []);
            const tmp_8: number = (() => {
                const value = x_2 as number;
                x_2 = EMPTY;
                return value;
            })();
            const tmp_9 = checkedInt(tmp_8 + 1);
            const tmp_10: number = (() => {
                const value = y_2 as number;
                y_2 = EMPTY;
                return value;
            })();
            tmp_7.replace(tmp_7.peek() as Vector<number> as unknown as Vector<number>);
            x = tmp_9 as unknown as number;
            y = tmp_10 as unknown as number;
            bytes = tmp_7 as unknown as Lens<Vector<number>, Vector<number>>;
            continue tail;
        }
    }
}
function paintRows<T>(y: number, bytes: Lens<Vector<number>, Vector<number>>): null {
    tail: while (true) {
        let y_2: unknown;
        let bytes_2: unknown;
        y_2 = y;
        bytes_2 = bytes;
        const tmp = rt.scalarRead<number>(y_2);
        const tmp_2 = height();
        const tmp_3 = tmp >= tmp_2;
        if (tmp_3) {
            return null;
        } else {
            const tmp_4: Lens<Vector<number>, Vector<number>> = rt.borrow<
                Vector<number>,
                Vector<number>
            >(bytes_2 as Lens<unknown, unknown>, []);
            const tmp_5 = rt.scalarRead<number>(y_2);
            (() => {
                tmp_4.replace(tmp_4.peek() as Vector<number> as unknown as Vector<number>);
                let result: null;
                try {
                    result = paintRow<T>(0, tmp_5, tmp_4);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    throw error;
                }
                return result;
            })();
            const tmp_6: Lens<Vector<number>, Vector<number>> = rt.borrow<
                Vector<number>,
                Vector<number>
            >(bytes_2 as Lens<unknown, unknown>, []);
            const tmp_7: number = (() => {
                const value = y_2 as number;
                y_2 = EMPTY;
                return value;
            })();
            const tmp_8 = checkedInt(tmp_7 + 1);
            tmp_6.replace(tmp_6.peek() as Vector<number> as unknown as Vector<number>);
            y = tmp_8 as unknown as number;
            bytes = tmp_6 as unknown as Lens<Vector<number>, Vector<number>>;
            continue tail;
        }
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
    let tmp_4: number;
    try {
        tmp_4 = pixelBytes();
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        rt.dispose(tmp_3);
        rt.dispose(tmp_2);
        rt.dispose(tmp);
        throw error;
    }
    const tmp_5: number = tmp_2(tmp_3, tmp_4);
    const tmp_6: Vector<number> = tmp(tmp_5, 0);
    bytes = tmp_6;

    const tmp_7: Lens<Vector<number>, Vector<number>> = rt.ref<Vector<number>, Vector<number>>(
        () => bytes as Vector<number> | Empty,
        (v) => {
            bytes = v;
        },
    );
    (() => {
        tmp_7.replace(tmp_7.peek() as Vector<number> as unknown as Vector<number>);
        let result: null;
        try {
            result = header<unknown>(tmp_7);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    const tmp_8: Lens<Vector<number>, Vector<number>> = rt.ref<Vector<number>, Vector<number>>(
        () => bytes as Vector<number> | Empty,
        (v) => {
            bytes = v;
        },
    );
    (() => {
        tmp_8.replace(tmp_8.peek() as Vector<number> as unknown as Vector<number>);
        let result: null;
        try {
            result = paintRows<unknown>(0, tmp_8);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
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
