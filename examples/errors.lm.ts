import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarTrap, LaminarThrow, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

type List<T> =
    | { readonly tag: 'nil'; readonly items: readonly [] }
    | { readonly tag: 'cons'; readonly items: readonly [T, List<T>] };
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
            rt.dispose(matched);
            const tmp_2 = rt.scalarRead<Char>(c_2);
            const tmp_3: string = '' + scalarDisplay(tmp_2) + '';
            const tmp_4: { readonly tag: 'NotADigit'; readonly items: readonly [string] } = {
                tag: 'NotADigit',
                items: [tmp_3],
            };
            const tmp_5: number = (() => {
                throw new LaminarThrow(tmp_4);
            })();
            return tmp_5;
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
        const tmp: Lens<List<Char>, List<Char>> = rt.ref<List<Char>, List<Char>>(
            () => chars_2 as List<Char> | Empty,
            (v) => {
                chars_2 = v;
            },
        );
        const tmp_2: (a0: Lens<List<Char>, List<Char>>) => List<Char> = (
            a0: Lens<List<Char>, List<Char>>,
        ): List<Char> => rt.copy(rt.read(a0));
        const tmp_3: List<Char> = (() => {
            tmp.replace(tmp.peek() as List<Char> as unknown as List<Char>);
            return tmp_2(tmp);
        })();
        {
            const matched: List<Char> = tmp_3 as List<Char>;
            switch (matched['tag']) {
                case 'nil': {
                    return checkedInt(rt.scalarRead<number>(total_2) * 1);
                }
                case 'cons': {
                    c = matched.items[0];
                    rest = matched.items[1];
                    const tmp_6: Lens<List<Char>, List<Char>> = rt.ref<List<Char>, List<Char>>(
                        () => rest as List<Char> | Empty,
                        (v) => {
                            rest = v;
                        },
                    );
                    const tmp_7: (a0: Lens<List<Char>, List<Char>>) => List<Char> = (
                        a0: Lens<List<Char>, List<Char>>,
                    ): List<Char> => rt.copy(rt.read(a0));
                    const tmp_8: List<Char> = (() => {
                        tmp_6.replace(tmp_6.peek() as List<Char> as unknown as List<Char>);
                        return tmp_7(tmp_6);
                    })();
                    const tmp_9: (a0: number, a1: number) => number = (
                        a0: number,
                        a1: number,
                    ): number => checkedInt(a0 + a1);
                    const tmp_10 = rt.scalarRead<number>(total_2);
                    const tmp_11 = checkedInt(tmp_10 * 10);
                    const tmp_12 = rt.scalarRead<Char>(c);
                    let tmp_13: number;
                    try {
                        tmp_13 = digit(tmp_12);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        rt.dispose(tmp_11);
                        rt.dispose(tmp_9);
                        rt.dispose(tmp_8);
                        rt.dispose(digits);
                        throw error;
                    }
                    const tmp_14: number = tmp_9(tmp_11, tmp_13);
                    chars = tmp_8 as unknown as List<Char>;
                    total = tmp_14 as unknown as number;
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
        const tmp_5: number = (() => {
            throw new LaminarThrow(tmp_4);
        })();
        return tmp_5;
    } else {
        const tmp_6: (a0: string) => List<Char> = (a0: string): List<Char> => stringChars(a0);
        const tmp_7 = rt.scalarRead<string>(text_2);
        const tmp_8: List<Char> = tmp_6(tmp_7);
        let tmp_9: number;
        try {
            tmp_9 = digits(tmp_8, 0);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return tmp_9;
    }
}
function numberOrZero(text: string): number {
    let text_2: unknown;
    let tmp_4: unknown;
    text_2 = text;
    try {
        return _kw_number(rt.scalarRead<string>(text_2));
    } catch (error) {
        const tmp_3:
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'NotADigit'; readonly items: readonly [string] } = caughtValue<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'NotADigit'; readonly items: readonly [string] }
        >(error);
        {
            const matched:
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'NotADigit'; readonly items: readonly [string] } = tmp_3 as
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'NotADigit'; readonly items: readonly [string] };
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
                    const tmp_6: number = (() => {
                        throw new LaminarThrow(tmp_5);
                    })();
                    return tmp_6;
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
    const tmp_12: Lens<T, Vector<U>> = (() => {
        tmp = lines;
        return rt.scoped(
            rt.ref<T, Vector<U>>(
                () => tmp as T | Empty,
                (v) => {
                    tmp = v;
                },
            ),
            () => {
                rt.dispose(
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
                            const tmp_5: (
                                a0: number,
                                a1: Lens<Vector<U>, Vector<U>>,
                            ) => Lens<U, U> = (
                                a0: number,
                                a1: Lens<Vector<U>, Vector<U>>,
                            ): Lens<U, U> => rt.element(a0, a1, false);
                            const tmp_6: Lens<U, U> = (() => {
                                tmp_4.replace(tmp_4.peek() as Vector<U> as unknown as Vector<U>);
                                let result: Lens<U, U>;
                                try {
                                    result = tmp_5(0, tmp_4);
                                } catch (error) {
                                    if (!(error instanceof LaminarThrow)) throw error;
                                    tmp_4.finish();
                                    rt.dispose(tmp_3);
                                    throw error;
                                }
                                return rt.scoped(result, () => {
                                    tmp_4.finish();
                                });
                            })();
                            const tmp_7: (a0: Lens<U, U>) => U = (a0: Lens<U, U>): U =>
                                rt.copy(rt.read(a0));
                            const tmp_8: U = (() => {
                                tmp_6.replace(tmp_6.peek() as U as unknown as U);
                                let result: U;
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
                            const tmp_9: string = 'closing the log, ' + scalarDisplay(tmp_8) + '';
                            const tmp_10: null = tmp_3(tmp_9);
                            return tmp_10;
                        } catch (error) {
                            const tmp_11:
                                | {
                                      readonly tag: 'IndexOutOfBounds';
                                      readonly items: readonly [
                                          { readonly index: number; readonly length: number },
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
                                  } = caughtValue<
                                | {
                                      readonly tag: 'IndexOutOfBounds';
                                      readonly items: readonly [
                                          { readonly index: number; readonly length: number },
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
                            >(error);
                            {
                                const matched:
                                    | {
                                          readonly tag: 'IndexOutOfBounds';
                                          readonly items: readonly [
                                              { readonly index: number; readonly length: number },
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
                                      } = tmp_11 as
                                    | {
                                          readonly tag: 'IndexOutOfBounds';
                                          readonly items: readonly [
                                              { readonly index: number; readonly length: number },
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
                                      };
                                switch (matched['tag']) {
                                    case 'IoError': {
                                        rt.dispose(matched.items[0]);
                                        return null;
                                    }
                                    case 'IndexOutOfBounds': {
                                        rt.dispose(matched.items[0]);
                                        return null;
                                    }
                                }
                            }
                        }
                    })(),
                );
            },
        );
    })();
    return tmp_12;
}
function record_2<T>(text: string, out: Lens<Vector<string>, Vector<string>>): null {
    let text_2: unknown;
    let n: number | Empty;
    text_2 = text;
    const tmp: Lens<Vector<string>, Vector<string>> = rt.borrow<Vector<string>, Vector<string>>(
        out,
        [],
    );
    const tmp_2: (a0: number, a1: Lens<Vector<string>, Vector<string>>) => Lens<string, string> = (
        a0: number,
        a1: Lens<Vector<string>, Vector<string>>,
    ): Lens<string, string> => rt.element(a0, a1, false);
    const tmp_3: Lens<string, string> = (() => {
        tmp.replace(tmp.peek() as Vector<string> as unknown as Vector<string>);
        let result: Lens<string, string>;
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
    const tmp_4 = rt.scalarRead<string>(text_2);
    const tmp_5: string = "reading '" + scalarDisplay(tmp_4) + "'";
    rt.swap(tmp_3, tmp_5) as string;
    const tmp_6 = rt.scalarRead<string>(text_2);
    let tmp_7: number;
    try {
        tmp_7 = _kw_number(tmp_6);
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        throw error;
    }
    n = tmp_7;

    const tmp_8: Lens<Vector<string>, Vector<string>> = rt.borrow<Vector<string>, Vector<string>>(
        out,
        [],
    );
    const tmp_9: (a0: number, a1: Lens<Vector<string>, Vector<string>>) => Lens<string, string> = (
        a0: number,
        a1: Lens<Vector<string>, Vector<string>>,
    ): Lens<string, string> => rt.element(a0, a1, false);
    const tmp_10: Lens<string, string> = (() => {
        tmp_8.replace(tmp_8.peek() as Vector<string> as unknown as Vector<string>);
        let result: Lens<string, string>;
        try {
            result = tmp_9(0, tmp_8);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_8.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp_8.finish();
        });
    })();
    const tmp_11 = rt.scalarRead<number>(n);
    const tmp_12: string = 'read ' + scalarDisplay(tmp_11) + '';
    rt.swap(tmp_10, tmp_12) as string;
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
    (() => {
        tmp_8.replace(tmp_8.peek() as Vector<string> as unknown as Vector<string>);
        let result: null;
        try {
            result = record_2<unknown>(tmp_9, tmp_8);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_7.finish();
            throw error;
        }
        return result;
    })();
    const tmp_10: string = 'done';
    tmp_7.finish();
    return tmp_10;
}
function attempt(text: string): string {
    let text_2: unknown;
    let c: unknown;
    let tmp_7: unknown;
    text_2 = text;
    try {
        return session(rt.scalarRead<string>(text_2));
    } catch (error) {
        const tmp_3:
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | {
                  readonly tag: 'IndexOutOfBounds';
                  readonly items: readonly [{ readonly index: number; readonly length: number }];
              }
            | { readonly tag: 'NotADigit'; readonly items: readonly [string] } = caughtValue<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | {
                  readonly tag: 'IndexOutOfBounds';
                  readonly items: readonly [{ readonly index: number; readonly length: number }];
              }
            | { readonly tag: 'NotADigit'; readonly items: readonly [string] }
        >(error);
        {
            const matched:
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | {
                      readonly tag: 'IndexOutOfBounds';
                      readonly items: readonly [
                          { readonly index: number; readonly length: number },
                      ];
                  }
                | { readonly tag: 'NotADigit'; readonly items: readonly [string] } = tmp_3 as
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | {
                      readonly tag: 'IndexOutOfBounds';
                      readonly items: readonly [
                          { readonly index: number; readonly length: number },
                      ];
                  }
                | { readonly tag: 'NotADigit'; readonly items: readonly [string] };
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
                    const tmp_8: {
                        readonly tag: 'IndexOutOfBounds';
                        readonly items: readonly [
                            { readonly index: number; readonly length: number },
                        ];
                    } = (() => {
                        const value = tmp_7 as {
                            readonly tag: 'IndexOutOfBounds';
                            readonly items: readonly [
                                { readonly index: number; readonly length: number },
                            ];
                        };
                        tmp_7 = EMPTY;
                        return value;
                    })();
                    const tmp_9: string = (() => {
                        throw new LaminarThrow(tmp_8);
                    })();
                    return tmp_9;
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
    const tmp: Lens<(a0: T) => T, (a0: T) => T> = rt.ref<(a0: T) => T, (a0: T) => T>(
        () => f_2 as ((a0: T) => T) | Empty,
        (v) => {
            f_2 = v;
        },
    );
    const tmp_2: (a0: Lens<(a0: T) => T, (a0: T) => T>) => (a0: T) => T = (
        a0: Lens<(a0: T) => T, (a0: T) => T>,
    ): ((a0: T) => T) => rt.copy(rt.read(a0));
    const tmp_3: (a0: T) => T = (() => {
        tmp.replace(tmp.peek() as (a0: T) => T as unknown as (a0: T) => T);
        return tmp_2(tmp);
    })();
    const tmp_4: Lens<T, T> = rt.ref<T, T>(
        () => x_2 as T | Empty,
        (v) => {
            x_2 = v;
        },
    );
    const tmp_5: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T => rt.copy(rt.read(a0));
    const tmp_6: T = (() => {
        tmp_4.replace(tmp_4.peek() as T as unknown as T);
        return tmp_5(tmp_4);
    })();
    const tmp_7: T = (() => {
        let result: T;
        try {
            result = tmp_3(tmp_6);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    first = tmp_7;

    const tmp_8: Lens<(a0: T) => T, (a0: T) => T> = rt.ref<(a0: T) => T, (a0: T) => T>(
        () => f_2 as ((a0: T) => T) | Empty,
        (v) => {
            f_2 = v;
        },
    );
    const tmp_9: (a0: Lens<(a0: T) => T, (a0: T) => T>) => (a0: T) => T = (
        a0: Lens<(a0: T) => T, (a0: T) => T>,
    ): ((a0: T) => T) => rt.copy(rt.read(a0));
    const tmp_10: (a0: T) => T = (() => {
        tmp_8.replace(tmp_8.peek() as (a0: T) => T as unknown as (a0: T) => T);
        return tmp_9(tmp_8);
    })();
    const tmp_11: Lens<T, T> = rt.ref<T, T>(
        () => first as T | Empty,
        (v) => {
            first = v;
        },
    );
    const tmp_12: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T => rt.copy(rt.read(a0));
    const tmp_13: T = (() => {
        tmp_11.replace(tmp_11.peek() as T as unknown as T);
        return tmp_12(tmp_11);
    })();
    const tmp_14: T = (() => {
        let result: T;
        try {
            result = tmp_10(tmp_13);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    return tmp_14;
}
function halve(n: number): number {
    let n_2: unknown;
    n_2 = n;
    const tmp: (a0: number, a1: number) => boolean = (a0: number, a1: number): boolean =>
        !scalarEqual(a0, a1);
    const tmp_2 = rt.scalarRead<number>(n_2);
    let tmp_3: number;
    try {
        tmp_3 = Object.is(2, 0) ? scalarError('DivisionByZero') : checkedInt(tmp_2 % 2);
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        rt.dispose(tmp);
        throw error;
    }
    const tmp_4: boolean = tmp(tmp_3, 0);
    if (tmp_4) {
        const tmp_5 = rt.scalarRead<number>(n_2);
        const tmp_6 = checkedInt(tmp_5 * 1);
        const tmp_7: { readonly tag: 'Odd'; readonly items: readonly [number] } = {
            tag: 'Odd',
            items: [tmp_6],
        };
        const tmp_8: number = (() => {
            throw new LaminarThrow(tmp_7);
        })();
        return tmp_8;
    } else {
        const tmp_9 = rt.scalarRead<number>(n_2);
        let tmp_10: number;
        try {
            tmp_10 = Object.is(2, 0)
                ? scalarError('DivisionByZero')
                : checkedInt(Math.trunc(tmp_9 / 2));
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return tmp_10;
    }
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
    let n_2: unknown;
    let tmp_38: unknown;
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
                    let tmp_15: string;
                    try {
                        tmp_15 = attempt(tmp_14);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        rt.dispose(tmp_13);
                        throw error;
                    }
                    tmp_13(tmp_15);
                    let tmp_16: null;
                    {
                        const tmp_17: (a0: string) => null = (a0: string): null => (
                            rt.print(a0),
                            null
                        );
                        const tmp_18: string = 'seven';
                        let tmp_19: string;
                        try {
                            tmp_19 = attempt(tmp_18);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            rt.dispose(tmp_17);
                            throw error;
                        }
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
                                const tmp_41: null = (() => {
                                    try {
                                        const tmp_26: (a0: string) => null = (a0: string): null => (
                                            rt.print(a0),
                                            null
                                        );
                                        let tmp_27: number;
                                        try {
                                            tmp_27 = twice<
                                                number,
                                                unknown,
                                                {
                                                    readonly DivisionByZero: null;
                                                    readonly Odd: readonly [number];
                                                }
                                            >(halve, 12);
                                        } catch (error) {
                                            if (!(error instanceof LaminarThrow)) throw error;
                                            rt.dispose(tmp_26);
                                            throw error;
                                        }
                                        const tmp_28: string = '' + scalarDisplay(tmp_27) + '';
                                        tmp_26(tmp_28);
                                        const tmp_29: (a0: string) => null = (a0: string): null => (
                                            rt.print(a0),
                                            null
                                        );
                                        let tmp_30: number;
                                        try {
                                            tmp_30 = twice<
                                                number,
                                                unknown,
                                                {
                                                    readonly DivisionByZero: null;
                                                    readonly Odd: readonly [number];
                                                }
                                            >(halve, 6);
                                        } catch (error) {
                                            if (!(error instanceof LaminarThrow)) throw error;
                                            rt.dispose(tmp_29);
                                            throw error;
                                        }
                                        const tmp_31: string = '' + scalarDisplay(tmp_30) + '';
                                        const tmp_32: null = tmp_29(tmp_31);
                                        return tmp_32;
                                    } catch (error) {
                                        const tmp_33 = caughtValue<
                                            | {
                                                  readonly tag: 'DivisionByZero';
                                                  readonly items: readonly [];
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
                                                  readonly tag: 'Odd';
                                                  readonly items: readonly [number];
                                              }
                                        >(error);
                                        {
                                            const matched:
                                                | {
                                                      readonly tag: 'DivisionByZero';
                                                      readonly items: readonly [];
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
                                                      readonly tag: 'Odd';
                                                      readonly items: readonly [number];
                                                  } = tmp_33 as
                                                | {
                                                      readonly tag: 'DivisionByZero';
                                                      readonly items: readonly [];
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
                                                      readonly tag: 'Odd';
                                                      readonly items: readonly [number];
                                                  };
                                            switch (matched['tag']) {
                                                case 'Odd': {
                                                    n_2 = matched.items[0];
                                                    const tmp_34: (a0: string) => null = (
                                                        a0: string,
                                                    ): null => (rt.print(a0), null);
                                                    const tmp_35 = rt.scalarRead<number>(n_2);
                                                    const tmp_36: string =
                                                        '' + scalarDisplay(tmp_35) + ' is odd';
                                                    const tmp_37: null = (() => {
                                                        let result: null;
                                                        try {
                                                            result = tmp_34(tmp_36);
                                                        } catch (error) {
                                                            if (!(error instanceof LaminarThrow))
                                                                throw error;
                                                            throw error;
                                                        }
                                                        return result;
                                                    })();
                                                    return tmp_37;
                                                }
                                                default: {
                                                    tmp_38 = matched;
                                                    const tmp_39:
                                                        | {
                                                              readonly tag: 'DivisionByZero';
                                                              readonly items: readonly [];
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
                                                          } = (() => {
                                                        const value = tmp_38 as
                                                            | {
                                                                  readonly tag: 'DivisionByZero';
                                                                  readonly items: readonly [];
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
                                                        tmp_38 = EMPTY;
                                                        return value;
                                                    })();
                                                    const tmp_40: null = (() => {
                                                        throw new LaminarThrow(tmp_39);
                                                    })();
                                                    return tmp_40;
                                                }
                                            }
                                        }
                                    }
                                })();
                                tmp_25 = tmp_41;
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
        const tmp_42:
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
              }[keyof T_2] = { tag: 'Completed', items: [tmp_4] };
        return tmp_42;
    } catch (error) {
        const tmp_43:
            | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
            | {
                  readonly tag: 'IndexOutOfBounds';
                  readonly items: readonly [{ readonly index: number; readonly length: number }];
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
              } = caughtValue<
            | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
            | {
                  readonly tag: 'IndexOutOfBounds';
                  readonly items: readonly [{ readonly index: number; readonly length: number }];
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
                | {
                      readonly tag: 'IoError';
                      readonly items: readonly [
                          {
                              readonly message: string;
                              readonly operation: string;
                              readonly resource: string;
                          },
                      ];
                  } = tmp_43 as
                | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                | {
                      readonly tag: 'IndexOutOfBounds';
                      readonly items: readonly [
                          { readonly index: number; readonly length: number },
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
                  };
            switch (matched['tag']) {
                default: {
                    error_2 = matched;
                    const tmp_44: Lens<
                        | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                        | {
                              readonly tag: 'IndexOutOfBounds';
                              readonly items: readonly [
                                  { readonly index: number; readonly length: number },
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
                          },
                        | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                        | {
                              readonly tag: 'IndexOutOfBounds';
                              readonly items: readonly [
                                  { readonly index: number; readonly length: number },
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
                    > = rt.ref<
                        | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                        | {
                              readonly tag: 'IndexOutOfBounds';
                              readonly items: readonly [
                                  { readonly index: number; readonly length: number },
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
                          },
                        | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                        | {
                              readonly tag: 'IndexOutOfBounds';
                              readonly items: readonly [
                                  { readonly index: number; readonly length: number },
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
                    const tmp_45: (
                        a0: Lens<
                            | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                            | {
                                  readonly tag: 'IndexOutOfBounds';
                                  readonly items: readonly [
                                      { readonly index: number; readonly length: number },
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
                              },
                            | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                            | {
                                  readonly tag: 'IndexOutOfBounds';
                                  readonly items: readonly [
                                      { readonly index: number; readonly length: number },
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
                        >,
                    ) =>
                        | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                        | {
                              readonly tag: 'IndexOutOfBounds';
                              readonly items: readonly [
                                  { readonly index: number; readonly length: number },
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
                          } = (
                        a0: Lens<
                            | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                            | {
                                  readonly tag: 'IndexOutOfBounds';
                                  readonly items: readonly [
                                      { readonly index: number; readonly length: number },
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
                              },
                            | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                            | {
                                  readonly tag: 'IndexOutOfBounds';
                                  readonly items: readonly [
                                      { readonly index: number; readonly length: number },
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
                        >,
                    ):
                        | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                        | {
                              readonly tag: 'IndexOutOfBounds';
                              readonly items: readonly [
                                  { readonly index: number; readonly length: number },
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
                          } => rt.copy(rt.read(a0));
                    const tmp_46:
                        | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                        | {
                              readonly tag: 'IndexOutOfBounds';
                              readonly items: readonly [
                                  { readonly index: number; readonly length: number },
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
                          } = (() => {
                        tmp_44.replace(
                            tmp_44.peek() as
                                | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                                | {
                                      readonly tag: 'IndexOutOfBounds';
                                      readonly items: readonly [
                                          { readonly index: number; readonly length: number },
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
                                  } as unknown as
                                | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
                                | {
                                      readonly tag: 'IndexOutOfBounds';
                                      readonly items: readonly [
                                          { readonly index: number; readonly length: number },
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
                                  },
                        );
                        return tmp_45(tmp_44);
                    })();
                    const tmp_47:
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
                          }[keyof T_2] = { tag: 'Failed', items: [tmp_46] };
                    return tmp_47;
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
