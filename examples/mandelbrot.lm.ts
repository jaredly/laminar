import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarTrap, LaminarThrow, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

type T_2 = unknown;
const rt = createRuntime({ debug: false });
function width(): number {
    return 2050;
}
function height(): number {
    return 2020;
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
            const tmp_10 = rt.scalarRead<number>(at_2);
            const tmp_11 = checkedInt(tmp_10 + 1);
            const tmp_12: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                Object.is(a1, 0) ? scalarError('DivisionByZero') : checkedInt(Math.trunc(a0 / a1));
            const tmp_13: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                checkedInt(a0 - a1);
            const tmp_14 = rt.scalarRead<number>(n_2);
            const tmp_15 = rt.scalarRead<number>(n_2);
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
            const tmp_19 = rt.scalarRead<number>(count_2);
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
            return rt.scalarRead<number>(n_2);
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
            const tmp_23 = rt.scalarRead<number>(cr_2);
            const tmp_24 = tmp_22 + tmp_23;
            const tmp_25 = rt.scalarRead<number>(zr_2);
            const tmp_26 = 2 * tmp_25;
            const tmp_27 = rt.scalarRead<number>(zi_2);
            const tmp_28 = tmp_26 * tmp_27;
            const tmp_29 = rt.scalarRead<number>(ci_2);
            const tmp_30 = tmp_28 + tmp_29;
            const tmp_31 = rt.scalarRead<number>(n_2);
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
    let n_2: unknown;
    let t: number | Empty;
    let u: number | Empty;
    n_2 = n;
    const tmp = rt.scalarRead<number>(n_2);
    const tmp_2 = limit();
    const tmp_3 = tmp >= tmp_2;
    if (tmp_3) {
        return [0, 0, 0];
    } else {
        const tmp_5: (a0: number) => number = (a0: number): number => Number(a0);
        const tmp_6 = rt.scalarRead<number>(n_2);
        const tmp_7: number = tmp_5(tmp_6);
        const tmp_8: (a0: number) => number = (a0: number): number => Number(a0);
        const tmp_9 = limit();
        const tmp_10: number = tmp_8(tmp_9);
        let tmp_11: number;
        try {
            tmp_11 = tmp_7 / tmp_10;
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        t = tmp_11;

        const tmp_12 = rt.scalarRead<number>(t);
        const tmp_13 = 1 - tmp_12;
        u = tmp_13;

        const tmp_14: (a0: number) => number = (a0: number): number =>
            roundInt('round', a0, false) as number;
        const tmp_15 = rt.scalarRead<number>(u);
        const tmp_16 = 8.5 * tmp_15;
        const tmp_17 = rt.scalarRead<number>(u);
        const tmp_18 = tmp_16 * tmp_17;
        const tmp_19 = rt.scalarRead<number>(u);
        const tmp_20 = tmp_18 * tmp_19;
        const tmp_21 = rt.scalarRead<number>(t);
        const tmp_22 = tmp_20 * tmp_21;
        const tmp_23 = tmp_22 * 255;
        const tmp_24: number = (() => {
            let result: number;
            try {
                result = tmp_14(tmp_23);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                throw error;
            }
            return result;
        })();
        const tmp_25: (a0: number) => number = (a0: number): number =>
            roundInt('round', a0, false) as number;
        const tmp_26 = rt.scalarRead<number>(u);
        const tmp_27 = 15 * tmp_26;
        const tmp_28 = rt.scalarRead<number>(u);
        const tmp_29 = tmp_27 * tmp_28;
        const tmp_30 = rt.scalarRead<number>(t);
        const tmp_31 = tmp_29 * tmp_30;
        const tmp_32 = rt.scalarRead<number>(t);
        const tmp_33 = tmp_31 * tmp_32;
        const tmp_34 = tmp_33 * 255;
        const tmp_35: number = (() => {
            let result: number;
            try {
                result = tmp_25(tmp_34);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                rt.dispose(tmp_24);
                throw error;
            }
            return result;
        })();
        const tmp_36: (a0: number) => number = (a0: number): number =>
            roundInt('round', a0, false) as number;
        const tmp_37 = rt.scalarRead<number>(u);
        const tmp_38 = 9 * tmp_37;
        const tmp_39 = rt.scalarRead<number>(t);
        const tmp_40 = tmp_38 * tmp_39;
        const tmp_41 = rt.scalarRead<number>(t);
        const tmp_42 = tmp_40 * tmp_41;
        const tmp_43 = rt.scalarRead<number>(t);
        const tmp_44 = tmp_42 * tmp_43;
        const tmp_45 = tmp_44 * 255;
        const tmp_46: number = (() => {
            let result: number;
            try {
                result = tmp_36(tmp_45);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                rt.dispose(tmp_35);
                rt.dispose(tmp_24);
                throw error;
            }
            return result;
        })();
        return [tmp_24, tmp_35, tmp_46];
    }
}
function paint<T>(x: number, y: number, bytes: Lens<Vector<number>, Vector<number>>): number {
    let x_2: unknown;
    let y_2: unknown;
    let cr: number | Empty;
    let ci: number | Empty;
    let blue: unknown;
    let green: unknown;
    let red: unknown;
    let at: number | Empty;
    x_2 = x;
    y_2 = y;
    const tmp: (a0: number, a1: number) => number = (a0: number, a1: number): number => a0 - a1;
    const tmp_2: (a0: number, a1: number) => number = (a0: number, a1: number): number => a0 * a1;
    const tmp_3: (a0: number) => number = (a0: number): number => Number(a0);
    const tmp_4 = rt.scalarRead<number>(x_2);
    const tmp_5: number = tmp_3(tmp_4);
    const tmp_6: (a0: number) => number = (a0: number): number => Number(a0);
    const tmp_7 = width();
    const tmp_8: number = tmp_6(tmp_7);
    let tmp_9: number;
    try {
        tmp_9 = 3 / tmp_8;
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        rt.dispose(tmp_5);
        rt.dispose(tmp_2);
        rt.dispose(tmp);
        throw error;
    }
    const tmp_10: number = tmp_2(tmp_5, tmp_9);
    const tmp_11: number = tmp(tmp_10, 2.1);
    cr = tmp_11;

    const tmp_12: (a0: number, a1: number) => number = (a0: number, a1: number): number => a0 - a1;
    const tmp_13: (a0: number, a1: number) => number = (a0: number, a1: number): number => a0 * a1;
    const tmp_14: (a0: number) => number = (a0: number): number => Number(a0);
    const tmp_15 = rt.scalarRead<number>(y_2);
    const tmp_16: number = tmp_14(tmp_15);
    const tmp_17: (a0: number) => number = (a0: number): number => Number(a0);
    const tmp_18 = height();
    const tmp_19: number = tmp_17(tmp_18);
    let tmp_20: number;
    try {
        tmp_20 = 2.4 / tmp_19;
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        rt.dispose(tmp_16);
        rt.dispose(tmp_13);
        rt.dispose(1.2);
        rt.dispose(tmp_12);
        throw error;
    }
    const tmp_21: number = tmp_13(tmp_16, tmp_20);
    const tmp_22: number = tmp_12(1.2, tmp_21);
    ci = tmp_22;

    const tmp_23 = rt.scalarRead<number>(cr);
    const tmp_24 = rt.scalarRead<number>(ci);
    const tmp_25 = escape(tmp_23, tmp_24, 0, 0, 0);
    let tmp_26: readonly [number, number, number];
    try {
        tmp_26 = shade(tmp_25);
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        throw error;
    }
    blue = tmp_26[0];
    green = tmp_26[1];
    red = tmp_26[2];

    const tmp_27: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 + a1);
    const tmp_28: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 + a1);
    const tmp_29 = headerBytes();
    const tmp_30: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 * a1);
    const tmp_31 = height();
    const tmp_32 = checkedInt(tmp_31 - 1);
    const tmp_33 = rt.scalarRead<number>(y_2);
    const tmp_34 = checkedInt(tmp_32 - tmp_33);
    let tmp_35: number;
    try {
        tmp_35 = rowBytes();
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        rt.dispose(tmp_34);
        rt.dispose(tmp_30);
        rt.dispose(tmp_29);
        rt.dispose(tmp_28);
        rt.dispose(tmp_27);
        throw error;
    }
    const tmp_36: number = tmp_30(tmp_34, tmp_35);
    const tmp_37: number = tmp_28(tmp_29, tmp_36);
    const tmp_38 = rt.scalarRead<number>(x_2);
    const tmp_39 = checkedInt(tmp_38 * 3);
    const tmp_40: number = tmp_27(tmp_37, tmp_39);
    at = tmp_40;

    const tmp_41: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
        [],
    );
    const tmp_42: (a0: number, a1: Lens<Vector<number>, Vector<number>>) => Lens<number, number> = (
        a0: number,
        a1: Lens<Vector<number>, Vector<number>>,
    ): Lens<number, number> => rt.element(a0, a1, false);
    const tmp_43 = rt.scalarRead<number>(at);
    const tmp_44: Lens<number, number> = (() => {
        tmp_41.replace(tmp_41.peek() as Vector<number> as unknown as Vector<number>);
        let result: Lens<number, number>;
        try {
            result = tmp_42(tmp_43, tmp_41);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_41.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp_41.finish();
        });
    })();
    const tmp_45 = rt.scalarRead<number>(blue);
    rt.swap(tmp_44, tmp_45) as number;
    const tmp_46: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
        [],
    );
    const tmp_47: (a0: number, a1: Lens<Vector<number>, Vector<number>>) => Lens<number, number> = (
        a0: number,
        a1: Lens<Vector<number>, Vector<number>>,
    ): Lens<number, number> => rt.element(a0, a1, false);
    const tmp_48 = rt.scalarRead<number>(at);
    const tmp_49 = checkedInt(tmp_48 + 1);
    const tmp_50: Lens<number, number> = (() => {
        tmp_46.replace(tmp_46.peek() as Vector<number> as unknown as Vector<number>);
        let result: Lens<number, number>;
        try {
            result = tmp_47(tmp_49, tmp_46);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_46.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp_46.finish();
        });
    })();
    const tmp_51 = rt.scalarRead<number>(green);
    rt.swap(tmp_50, tmp_51) as number;
    const tmp_52: Lens<Vector<number>, Vector<number>> = rt.borrow<Vector<number>, Vector<number>>(
        bytes,
        [],
    );
    const tmp_53: (a0: number, a1: Lens<Vector<number>, Vector<number>>) => Lens<number, number> = (
        a0: number,
        a1: Lens<Vector<number>, Vector<number>>,
    ): Lens<number, number> => rt.element(a0, a1, false);
    const tmp_54 = rt.scalarRead<number>(at);
    const tmp_55 = checkedInt(tmp_54 + 2);
    const tmp_56: Lens<number, number> = (() => {
        tmp_52.replace(tmp_52.peek() as Vector<number> as unknown as Vector<number>);
        let result: Lens<number, number>;
        try {
            result = tmp_53(tmp_55, tmp_52);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_52.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp_52.finish();
        });
    })();
    const tmp_57 = rt.scalarRead<number>(red);
    const tmp_58: number = rt.swap(tmp_56, tmp_57) as number;
    return tmp_58;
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
            const tmp_8 = rt.scalarRead<number>(x_2);
            const tmp_9 = checkedInt(tmp_8 + 1);
            const tmp_10 = rt.scalarRead<number>(y_2);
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
            const tmp_7 = rt.scalarRead<number>(y_2);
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
                    const tmp_4: Lens<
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
                        | { readonly tag: 'ResourceLimit'; readonly items: readonly [string] }
                    > = rt.ref<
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
                        | { readonly tag: 'ResourceLimit'; readonly items: readonly [string] }
                    >(
                        () =>
                            error_2 as
                                | (
                                      | {
                                            readonly tag: 'DivisionByZero';
                                            readonly items: readonly [];
                                        }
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
                                        }
                                  )
                                | Empty,
                        (v) => {
                            error_2 = v;
                        },
                    );
                    const tmp_5: (
                        a0: Lens<
                            | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                            | {
                                  readonly tag: 'IndexOutOfBounds';
                                  readonly items: readonly [
                                      { readonly index: number; readonly length: number },
                                  ];
                              }
                            | { readonly tag: 'IntConversion'; readonly items: readonly [number] }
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
                            | { readonly tag: 'ResourceLimit'; readonly items: readonly [string] },
                            | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                            | {
                                  readonly tag: 'IndexOutOfBounds';
                                  readonly items: readonly [
                                      { readonly index: number; readonly length: number },
                                  ];
                              }
                            | { readonly tag: 'IntConversion'; readonly items: readonly [number] }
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
                            | { readonly tag: 'ResourceLimit'; readonly items: readonly [string] }
                        >,
                    ) =>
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
                        | { readonly tag: 'ResourceLimit'; readonly items: readonly [string] } = (
                        a0: Lens<
                            | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                            | {
                                  readonly tag: 'IndexOutOfBounds';
                                  readonly items: readonly [
                                      { readonly index: number; readonly length: number },
                                  ];
                              }
                            | { readonly tag: 'IntConversion'; readonly items: readonly [number] }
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
                            | { readonly tag: 'ResourceLimit'; readonly items: readonly [string] },
                            | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                            | {
                                  readonly tag: 'IndexOutOfBounds';
                                  readonly items: readonly [
                                      { readonly index: number; readonly length: number },
                                  ];
                              }
                            | { readonly tag: 'IntConversion'; readonly items: readonly [number] }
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
                            | { readonly tag: 'ResourceLimit'; readonly items: readonly [string] }
                        >,
                    ):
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
                        | { readonly tag: 'ResourceLimit'; readonly items: readonly [string] } =>
                        rt.copy(rt.read(a0));
                    const tmp_6:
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
                            tmp_4.replace(
                                tmp_4.peek() as
                                    | {
                                          readonly tag: 'DivisionByZero';
                                          readonly items: readonly [];
                                      }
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
                                      } as unknown as
                                    | {
                                          readonly tag: 'DivisionByZero';
                                          readonly items: readonly [];
                                      }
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
                            );
                            return tmp_5(tmp_4);
                        })();
                    const tmp_7:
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
