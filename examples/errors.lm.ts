import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarTrap, LaminarThrow, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

type List<T> =
    | { readonly tag: 'nil'; readonly items: readonly [] }
    | { readonly tag: 'cons'; readonly items: readonly [T, List<T>] };
type ParseError =
    | { readonly tag: 'Empty'; readonly items: readonly [] }
    | { readonly tag: 'NotADigit'; readonly items: readonly [string] };
type ErrorRow2 =
    | {
          readonly tag: 'IndexOutOfBounds';
          readonly items: readonly [{ readonly index: number; readonly length: number }];
      }
    | {
          readonly tag: 'IoError';
          readonly items: readonly [
              { readonly message: string; readonly operation: string; readonly resource: string },
          ];
      };
type ErrorRow3 =
    | { readonly tag: 'Empty'; readonly items: readonly [] }
    | {
          readonly tag: 'IndexOutOfBounds';
          readonly items: readonly [{ readonly index: number; readonly length: number }];
      }
    | { readonly tag: 'NotADigit'; readonly items: readonly [string] };
type ErrorRow4 = {
    readonly tag: 'IndexOutOfBounds';
    readonly items: readonly [{ readonly index: number; readonly length: number }];
};
type ErrorRow5 =
    | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
    | {
          readonly tag: 'IoError';
          readonly items: readonly [
              { readonly message: string; readonly operation: string; readonly resource: string },
          ];
      }
    | { readonly tag: 'Odd'; readonly items: readonly [number] };
type ErrorRow6 =
    | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
    | {
          readonly tag: 'IoError';
          readonly items: readonly [
              { readonly message: string; readonly operation: string; readonly resource: string },
          ];
      };
type ErrorRow7<T> =
    | { readonly tag: 'Completed'; readonly items: readonly [null] }
    | { readonly tag: 'Failed'; readonly items: readonly [ErrorRow8] }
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
type ErrorRow8 =
    | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
    | {
          readonly tag: 'IndexOutOfBounds';
          readonly items: readonly [{ readonly index: number; readonly length: number }];
      }
    | {
          readonly tag: 'IoError';
          readonly items: readonly [
              { readonly message: string; readonly operation: string; readonly resource: string },
          ];
      };
type T_2 = unknown;
const rt = createRuntime({ debug: false });
function digit(c: Char): number {
    let c_2: unknown;
    c_2 = c;
    const tmp = rt.scalarRead<Char>(c_2);
    {
        const matched: Char = tmp as Char;
        if (scalarEqual(matched, new Char(48))) {
            return 0;
        } else if (scalarEqual(matched, new Char(49))) {
            return 1;
        } else if (scalarEqual(matched, new Char(50))) {
            return 2;
        } else if (scalarEqual(matched, new Char(51))) {
            return 3;
        } else if (scalarEqual(matched, new Char(52))) {
            return 4;
        } else if (scalarEqual(matched, new Char(53))) {
            return 5;
        } else if (scalarEqual(matched, new Char(54))) {
            return 6;
        } else if (scalarEqual(matched, new Char(55))) {
            return 7;
        } else if (scalarEqual(matched, new Char(56))) {
            return 8;
        } else if (scalarEqual(matched, new Char(57))) {
            return 9;
        } else {
            matched;
            const tmp_2 = rt.scalarRead<Char>(c_2);
            const tmp_3: string = '' + scalarDisplay(tmp_2) + '';
            const tmp_4: { readonly tag: 'NotADigit'; readonly items: readonly [string] } = {
                tag: 'NotADigit',
                items: [tmp_3],
            };
            throw new LaminarThrow(tmp_4);
        }
    }
}
function digits(chars: List<Char>, total: number): number {
    tail: while (true) {
        let chars_2: unknown;
        let total_2: unknown;
        let c: unknown;
        let rest: unknown;
        chars_2 = chars;
        total_2 = total;
        const tmp: List<Char> = rt.copy(rt.scalarRead<List<Char>>(chars_2));
        {
            const matched: List<Char> = tmp as List<Char>;
            switch (matched['tag']) {
                case 'nil': {
                    return checkedInt(rt.scalarRead<number>(total_2) * 1);
                }
                case 'cons': {
                    c = matched.items[0];
                    rest = matched.items[1];

                    const tmp_4: List<Char> = rt.copy(rt.scalarRead<List<Char>>(rest));
                    const tmp_5 = rt.scalarRead<number>(total_2);
                    const tmp_6 = checkedInt(tmp_5 * 10);
                    const tmp_7 = rt.scalarRead<Char>(c);
                    const tmp_8 = digit(tmp_7);
                    const tmp_9 = checkedInt(tmp_6 + tmp_8);
                    chars = tmp_4 as unknown as List<Char>;
                    total = tmp_9 as unknown as number;
                    continue tail;
                }
            }
        }
    }
}
function _kw_number(text: string): number {
    let text_2: unknown;
    text_2 = text;
    const tmp = rt.scalarRead<string>(text_2);
    const tmp_2: string = '';
    const tmp_3: boolean = scalarEqual(tmp, tmp_2);
    if (tmp_3) {
        const tmp_4: { readonly tag: 'Empty'; readonly items: readonly [] } = {
            tag: 'Empty',
            items: [],
        };
        throw new LaminarThrow(tmp_4);
    } else {
        const tmp_5 = rt.scalarRead<string>(text_2);
        const tmp_6: List<Char> = stringChars(tmp_5);
        return digits(tmp_6, 0);
    }
}
function numberOrZero(text: string): number {
    let text_2: unknown;
    let tmp_4: unknown;
    text_2 = text;
    try {
        return _kw_number(rt.scalarRead<string>(text_2));
    } catch (error) {
        const tmp_3: ParseError = caughtValue<ParseError>(error);
        {
            const matched: ParseError = tmp_3 as ParseError;
            switch (matched['tag']) {
                case 'Empty': {
                    return 0;
                }
                default: {
                    tmp_4 = matched;

                    const tmp_5: { readonly tag: 'NotADigit'; readonly items: readonly [string] } =
                        (() => {
                            const value = tmp_4 as {
                                readonly tag: 'NotADigit';
                                readonly items: readonly [string];
                            };
                            tmp_4 = EMPTY;
                            return value;
                        })();
                    throw new LaminarThrow(tmp_5);
                }
            }
        }
    }
}
function describe(text: string): string {
    let text_2: unknown;
    let c: unknown;
    text_2 = text;
    try {
        const tmp = rt.scalarRead<string>(text_2);
        const tmp_2 = numberOrZero(tmp);
        const tmp_3: string = '' + scalarDisplay(tmp_2) + '';
        return tmp_3;
    } catch (error) {
        const tmp_4: { readonly tag: 'NotADigit'; readonly items: readonly [string] } =
            caughtValue<{ readonly tag: 'NotADigit'; readonly items: readonly [string] }>(error);
        {
            const matched: { readonly tag: 'NotADigit'; readonly items: readonly [string] } =
                tmp_4 as { readonly tag: 'NotADigit'; readonly items: readonly [string] };
            switch (matched['tag']) {
                case 'NotADigit': {
                    c = matched.items[0];

                    const tmp_5 = rt.scalarRead<string>(c);
                    const tmp_6: string = 'not a number: ' + scalarDisplay(tmp_5) + '';
                    return tmp_6;
                }
            }
        }
    }
}
function log<T, U>(lines: T): Lens<T, Vector<U>> {
    let tmp: unknown;
    let open: unknown;
    const tmp_10: Lens<T, Vector<U>> = (() => {
        tmp = lines;
        return rt.scoped(
            rt.ref<T, Vector<U>>(
                () => tmp as T | Empty,
                (v) => {
                    tmp = v;
                },
            ),
            () => {
                (() => {
                    const tmp_2: Vector<U> = (() => {
                        const value = tmp as Vector<U>;
                        tmp = EMPTY;
                        return value;
                    })();
                    open = tmp_2;

                    try {
                        const tmp_3: (a0: string) => null = (a0: string): null => (
                            rt.print(a0),
                            null
                        );
                        const tmp_4: Lens<Vector<U>, Vector<U>> = rt.ref<Vector<U>, Vector<U>>(
                            () => open as Vector<U> | Empty,
                            (v) => {
                                open = v;
                            },
                        );
                        const tmp_5: Lens<U, U> = (() => {
                            tmp_4.replace(tmp_4.peek() as Vector<U> as unknown as Vector<U>);
                            return rt.element(0, tmp_4, false);
                        })();
                        tmp_5.replace(tmp_5.peek() as U as unknown as U);
                        let tmp_6: U;
                        try {
                            tmp_6 = rt.copy(rt.read(tmp_5));
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            tmp_5.finish();
                            throw error;
                        }
                        tmp_5.finish();
                        const tmp_7: string = 'closing the log, ' + scalarDisplay(tmp_6) + '';
                        const tmp_8: null = tmp_3(tmp_7);
                        return tmp_8;
                    } catch (error) {
                        const tmp_9: ErrorRow2 = caughtValue<ErrorRow2>(error);
                        {
                            const matched: ErrorRow2 = tmp_9 as ErrorRow2;
                            switch (matched['tag']) {
                                case 'IoError': {
                                    matched.items[0];
                                    return null;
                                }
                                case 'IndexOutOfBounds': {
                                    matched.items[0];
                                    return null;
                                }
                            }
                        }
                    }
                })();
            },
        );
    })();
    return tmp_10;
}
function record_2<T>(text: string, out: Lens<Vector<string>, Vector<string>>): null {
    let text_2: unknown;
    let n: number | Empty;
    text_2 = text;
    const tmp: Lens<Vector<string>, Vector<string>> = rt.borrow<Vector<string>, Vector<string>>(
        out,
        [],
    );
    const tmp_2: Lens<string, string> = (() => {
        tmp.replace(tmp.peek() as Vector<string> as unknown as Vector<string>);
        return rt.element(0, tmp, false);
    })();
    const tmp_3 = rt.scalarRead<string>(text_2);
    const tmp_4: string = "reading '" + scalarDisplay(tmp_3) + "'";
    rt.swap(tmp_2, tmp_4) as string;
    const tmp_5 = rt.scalarRead<string>(text_2);
    const tmp_6 = _kw_number(tmp_5);
    n = tmp_6;

    const tmp_7: Lens<Vector<string>, Vector<string>> = rt.borrow<Vector<string>, Vector<string>>(
        out,
        [],
    );
    const tmp_8: Lens<string, string> = (() => {
        tmp_7.replace(tmp_7.peek() as Vector<string> as unknown as Vector<string>);
        return rt.element(0, tmp_7, false);
    })();
    const tmp_9 = rt.scalarRead<number>(n);
    const tmp_10: string = 'read ' + scalarDisplay(tmp_9) + '';
    rt.swap(tmp_8, tmp_10) as string;
    return null;
}
function session(text: string): string {
    let text_2: unknown;
    let out: unknown;
    text_2 = text;
    const tmp: (a0: Vector<string>, a1: string) => Vector<string> = (
        a0: Vector<string>,
        a1: string,
    ): Vector<string> => rt.push(a0, a1);
    const tmp_2: () => Vector<string> = (): Vector<string> => new Vector([]);
    const tmp_3: Vector<string> = tmp_2();
    const tmp_4: string = 'nothing yet';
    const tmp_5: Vector<string> = tmp(tmp_3, tmp_4);
    const tmp_6: Lens<Vector<string>, Vector<string>> = log<Vector<string>, string>(tmp_5);
    const tmp_7 = tmp_6;

    out = tmp_7;

    const tmp_8: Lens<Vector<string>, Vector<string>> = rt.borrow<Vector<string>, Vector<string>>(
        out as Lens<unknown, unknown>,
        [],
    );
    const tmp_9 = rt.scalarRead<string>(text_2);
    tmp_8.replace(tmp_8.peek() as Vector<string> as unknown as Vector<string>);
    let tmp_10: null;
    try {
        tmp_10 = record_2<unknown>(tmp_9, tmp_8);
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        tmp_7.finish();
        throw error;
    }
    const tmp_11: string = 'done';
    tmp_7.finish();
    return tmp_11;
}
function attempt(text: string): string {
    let text_2: unknown;
    let c: unknown;
    let tmp_7: unknown;
    text_2 = text;
    try {
        return session(rt.scalarRead<string>(text_2));
    } catch (error) {
        const tmp_3: ErrorRow3 = caughtValue<ErrorRow3>(error);
        {
            const matched: ErrorRow3 = tmp_3 as ErrorRow3;
            switch (matched['tag']) {
                case 'Empty': {
                    const tmp_4: string = 'nothing to read';
                    return tmp_4;
                }
                case 'NotADigit': {
                    c = matched.items[0];

                    const tmp_5 = rt.scalarRead<string>(c);
                    const tmp_6: string = "stopped at '" + scalarDisplay(tmp_5) + "'";
                    return tmp_6;
                }
                default: {
                    tmp_7 = matched;

                    const tmp_8: ErrorRow4 = (() => {
                        const value = tmp_7 as ErrorRow4;
                        tmp_7 = EMPTY;
                        return value;
                    })();
                    throw new LaminarThrow(tmp_8);
                }
            }
        }
    }
}
function twice<T, U, V>(f: (a0: T) => T, x: T): T {
    let f_2: unknown;
    let x_2: unknown;
    let first: unknown;
    f_2 = f;
    x_2 = x;
    const tmp: (a0: T) => T = rt.copy(rt.scalarRead<(a0: T) => T>(f_2));
    const tmp_2: T = rt.copy(rt.scalarRead<T>(x_2));
    const tmp_3: T = tmp(tmp_2);
    first = tmp_3;

    const tmp_4: (a0: T) => T = rt.copy(rt.scalarRead<(a0: T) => T>(f_2));
    const tmp_5: T = rt.copy(rt.scalarRead<T>(first));
    const tmp_6: T = tmp_4(tmp_5);
    return tmp_6;
}
function halve(n: number): number {
    let n_2: unknown;
    n_2 = n;
    const tmp = rt.scalarRead<number>(n_2);
    const tmp_2: number = Object.is(2, 0) ? scalarError('DivisionByZero') : checkedInt(tmp % 2);
    const tmp_3: boolean = !scalarEqual(tmp_2, 0);
    if (tmp_3) {
        const tmp_4 = rt.scalarRead<number>(n_2);
        const tmp_5 = checkedInt(tmp_4 * 1);
        const tmp_6: { readonly tag: 'Odd'; readonly items: readonly [number] } = {
            tag: 'Odd',
            items: [tmp_5],
        };
        throw new LaminarThrow(tmp_6);
    } else {
        const tmp_7 = rt.scalarRead<number>(n_2);
        const tmp_8: number = Object.is(2, 0)
            ? scalarError('DivisionByZero')
            : checkedInt(Math.trunc(tmp_7 / 2));
        return tmp_8;
    }
}

function program(): ErrorRow7<T_2> {
    let n_2: unknown;
    let tmp_41: unknown;
    let error_2: unknown;
    try {
        const tmp: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
        const tmp_2: string = '42';
        const tmp_3 = describe(tmp_2);
        tmp(tmp_3);
        let tmp_4: null;
        {
            const tmp_5: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
            const tmp_6: string = '';
            const tmp_7 = describe(tmp_6);
            tmp_5(tmp_7);
            let tmp_8: null;
            {
                const tmp_9: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
                const tmp_10: string = '4x2';
                const tmp_11 = describe(tmp_10);
                tmp_9(tmp_11);
                let tmp_12: null;
                {
                    const tmp_13: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
                    const tmp_14: string = '7';
                    const tmp_15 = attempt(tmp_14);
                    tmp_13(tmp_15);
                    let tmp_16: null;
                    {
                        const tmp_17: (a0: string) => null = (a0: string): null => (
                            rt.print(a0),
                            null
                        );
                        const tmp_18: string = 'seven';
                        const tmp_19 = attempt(tmp_18);
                        tmp_17(tmp_19);
                        let tmp_20: null;
                        {
                            const tmp_21: (a0: string) => null = (a0: string): null => (
                                rt.print(a0),
                                null
                            );
                            const tmp_22: (a0: number) => number = rt.closure(
                                () =>
                                    (n: number): number => {
                                        let n_2: unknown;
                                        n_2 = n;
                                        return checkedInt(rt.scalarRead<number>(n_2) * 3);
                                    },
                                [] as const,
                                false,
                            );
                            const tmp_23 = twice<number, unknown, {}>(tmp_22, 2);
                            const tmp_24: string = '' + scalarDisplay(tmp_23) + '';
                            tmp_21(tmp_24);
                            let tmp_25: null;
                            {
                                let tmp_26: null;
                                try {
                                    const tmp_27: (a0: string) => null = (a0: string): null => (
                                        rt.print(a0),
                                        null
                                    );
                                    const tmp_28 = twice<
                                        number,
                                        unknown,
                                        {
                                            readonly DivisionByZero: null;
                                            readonly Odd: readonly [number];
                                        }
                                    >(halve, 12);
                                    const tmp_29: string = '' + scalarDisplay(tmp_28) + '';
                                    tmp_27(tmp_29);
                                    let tmp_30: null;
                                    {
                                        const tmp_31: (a0: string) => null = (a0: string): null => (
                                            rt.print(a0),
                                            null
                                        );
                                        const tmp_32 = twice<
                                            number,
                                            unknown,
                                            {
                                                readonly DivisionByZero: null;
                                                readonly Odd: readonly [number];
                                            }
                                        >(halve, 6);
                                        const tmp_33: string = '' + scalarDisplay(tmp_32) + '';
                                        const tmp_34: null = tmp_31(tmp_33);
                                        tmp_30 = tmp_34;
                                    }
                                    tmp_26 = tmp_30;
                                } catch (error) {
                                    const tmp_36: ErrorRow5 = caughtValue<ErrorRow5>(error);
                                    let tmp_35: null;
                                    {
                                        const matched: ErrorRow5 = tmp_36 as ErrorRow5;
                                        switch (matched['tag']) {
                                            case 'Odd': {
                                                n_2 = matched.items[0];

                                                const tmp_37: (a0: string) => null = (
                                                    a0: string,
                                                ): null => (rt.print(a0), null);
                                                const tmp_38 = rt.scalarRead<number>(n_2);
                                                const tmp_39: string =
                                                    '' + scalarDisplay(tmp_38) + ' is odd';
                                                const tmp_40: null = tmp_37(tmp_39);
                                                tmp_35 = tmp_40;
                                                break;
                                            }
                                            default: {
                                                tmp_41 = matched;

                                                const tmp_42: ErrorRow6 = (() => {
                                                    const value = tmp_41 as ErrorRow6;
                                                    tmp_41 = EMPTY;
                                                    return value;
                                                })();
                                                throw new LaminarThrow(tmp_42);
                                                break;
                                            }
                                        }
                                    }
                                    tmp_26 = tmp_35;
                                }
                                tmp_25 = tmp_26;
                            }
                            tmp_20 = tmp_25;
                        }
                        tmp_16 = tmp_20;
                    }
                    tmp_12 = tmp_16;
                }
                tmp_8 = tmp_12;
            }
            tmp_4 = tmp_8;
        }
        const tmp_43: ErrorRow7<T_2> = { tag: 'Completed', items: [tmp_4] };
        return tmp_43;
    } catch (error) {
        const tmp_44: ErrorRow8 = caughtValue<ErrorRow8>(error);
        {
            const matched: ErrorRow8 = tmp_44 as ErrorRow8;
            switch (matched['tag']) {
                default: {
                    error_2 = matched;

                    const tmp_45: ErrorRow8 = rt.copy(rt.scalarRead<ErrorRow8>(error_2));
                    const tmp_46: ErrorRow7<T_2> = { tag: 'Failed', items: [tmp_45] };
                    return tmp_46;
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
