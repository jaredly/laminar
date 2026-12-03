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
    const tmp_9: Lens<T, Vector<U>> = (() => {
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
                        const tmp_3: Lens<Vector<U>, Vector<U>> = rt.ref<Vector<U>, Vector<U>>(
                            () => open as Vector<U> | Empty,
                            (v) => {
                                open = v;
                            },
                        );
                        const tmp_4: Lens<U, U> = (() => {
                            tmp_3.replace(tmp_3.peek() as Vector<U> as unknown as Vector<U>);
                            return rt.element(0, tmp_3, false);
                        })();
                        tmp_4.replace(tmp_4.peek() as U as unknown as U);
                        let tmp_5: U;
                        try {
                            tmp_5 = rt.copy(rt.read(tmp_4));
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            tmp_4.finish();
                            throw error;
                        }
                        tmp_4.finish();
                        const tmp_6: string = 'closing the log, ' + scalarDisplay(tmp_5) + '';
                        const tmp_7: null = (rt.print(tmp_6), null);
                        return tmp_7;
                    } catch (error) {
                        const tmp_8: ErrorRow2 = caughtValue<ErrorRow2>(error);
                        {
                            const matched: ErrorRow2 = tmp_8 as ErrorRow2;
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
    return tmp_9;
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
    let tmp_32: unknown;
    let error_2: unknown;
    try {
        const tmp: string = '42';
        const tmp_2 = describe(tmp);
        (rt.print(tmp_2), null);
        let tmp_3: null;
        {
            const tmp_4: string = '';
            const tmp_5 = describe(tmp_4);
            (rt.print(tmp_5), null);
            let tmp_6: null;
            {
                const tmp_7: string = '4x2';
                const tmp_8 = describe(tmp_7);
                (rt.print(tmp_8), null);
                let tmp_9: null;
                {
                    const tmp_10: string = '7';
                    const tmp_11 = attempt(tmp_10);
                    (rt.print(tmp_11), null);
                    let tmp_12: null;
                    {
                        const tmp_13: string = 'seven';
                        const tmp_14 = attempt(tmp_13);
                        (rt.print(tmp_14), null);
                        let tmp_15: null;
                        {
                            const tmp_16: (a0: number) => number = rt.closure(
                                () =>
                                    (n: number): number => {
                                        let n_2: unknown;
                                        n_2 = n;
                                        return checkedInt(rt.scalarRead<number>(n_2) * 3);
                                    },
                                [] as const,
                                false,
                            );
                            const tmp_17 = twice<number, unknown, {}>(tmp_16, 2);
                            const tmp_18: string = '' + scalarDisplay(tmp_17) + '';
                            (rt.print(tmp_18), null);
                            let tmp_19: null;
                            {
                                let tmp_20: null;
                                try {
                                    const tmp_21 = twice<
                                        number,
                                        unknown,
                                        {
                                            readonly DivisionByZero: null;
                                            readonly Odd: readonly [number];
                                        }
                                    >(halve, 12);
                                    const tmp_22: string = '' + scalarDisplay(tmp_21) + '';
                                    (rt.print(tmp_22), null);
                                    let tmp_23: null;
                                    {
                                        const tmp_24 = twice<
                                            number,
                                            unknown,
                                            {
                                                readonly DivisionByZero: null;
                                                readonly Odd: readonly [number];
                                            }
                                        >(halve, 6);
                                        const tmp_25: string = '' + scalarDisplay(tmp_24) + '';
                                        const tmp_26: null = (rt.print(tmp_25), null);
                                        tmp_23 = tmp_26;
                                    }
                                    tmp_20 = tmp_23;
                                } catch (error) {
                                    const tmp_28: ErrorRow5 = caughtValue<ErrorRow5>(error);
                                    let tmp_27: null;
                                    {
                                        const matched: ErrorRow5 = tmp_28 as ErrorRow5;
                                        switch (matched['tag']) {
                                            case 'Odd': {
                                                n_2 = matched.items[0];

                                                const tmp_29 = rt.scalarRead<number>(n_2);
                                                const tmp_30: string =
                                                    '' + scalarDisplay(tmp_29) + ' is odd';
                                                const tmp_31: null = (rt.print(tmp_30), null);
                                                tmp_27 = tmp_31;
                                                break;
                                            }
                                            default: {
                                                tmp_32 = matched;

                                                const tmp_33: ErrorRow6 = (() => {
                                                    const value = tmp_32 as ErrorRow6;
                                                    tmp_32 = EMPTY;
                                                    return value;
                                                })();
                                                throw new LaminarThrow(tmp_33);
                                                break;
                                            }
                                        }
                                    }
                                    tmp_20 = tmp_27;
                                }
                                tmp_19 = tmp_20;
                            }
                            tmp_15 = tmp_19;
                        }
                        tmp_12 = tmp_15;
                    }
                    tmp_9 = tmp_12;
                }
                tmp_6 = tmp_9;
            }
            tmp_3 = tmp_6;
        }
        const tmp_34: ErrorRow7<T_2> = { tag: 'Completed', items: [tmp_3] };
        return tmp_34;
    } catch (error) {
        const tmp_35: ErrorRow8 = caughtValue<ErrorRow8>(error);
        {
            const matched: ErrorRow8 = tmp_35 as ErrorRow8;
            switch (matched['tag']) {
                default: {
                    error_2 = matched;

                    const tmp_36: ErrorRow8 = rt.copy(rt.scalarRead<ErrorRow8>(error_2));
                    const tmp_37: ErrorRow7<T_2> = { tag: 'Failed', items: [tmp_36] };
                    return tmp_37;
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
