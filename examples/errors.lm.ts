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
                    let tmp_8: number;
                    try {
                        tmp_8 = digit(tmp_7);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        rt.dispose(tmp_6);
                        rt.dispose(tmp_4);
                        rt.dispose(digits);
                        throw error;
                    }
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
        const tmp_5: number = (() => {
            throw new LaminarThrow(tmp_4);
        })();
        return tmp_5;
    } else {
        const tmp_6 = rt.scalarRead<string>(text_2);
        const tmp_7: List<Char> = stringChars(tmp_6);
        let tmp_8: number;
        try {
            tmp_8 = digits(tmp_7, 0);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return tmp_8;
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
                rt.dispose(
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
                                let result: Lens<U, U>;
                                try {
                                    result = rt.element(0, tmp_3, false);
                                } catch (error) {
                                    if (!(error instanceof LaminarThrow)) throw error;
                                    tmp_3.finish();
                                    throw error;
                                }
                                return rt.scoped(result, () => {
                                    tmp_3.finish();
                                });
                            })();
                            const tmp_5: U = (() => {
                                tmp_4.replace(tmp_4.peek() as U as unknown as U);
                                let result: U;
                                try {
                                    result = rt.copy(rt.read(tmp_4));
                                } catch (error) {
                                    if (!(error instanceof LaminarThrow)) throw error;
                                    tmp_4.finish();
                                    throw error;
                                }
                                tmp_4.finish();
                                return result;
                            })();
                            const tmp_6: string = 'closing the log, ' + scalarDisplay(tmp_5) + '';
                            const tmp_7: null = (rt.print(tmp_6), null);
                            return tmp_7;
                        } catch (error) {
                            const tmp_8:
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
                                      } = tmp_8 as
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
        let result: Lens<string, string>;
        try {
            result = rt.element(0, tmp, false);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp.finish();
        });
    })();
    const tmp_3 = rt.scalarRead<string>(text_2);
    const tmp_4: string = "reading '" + scalarDisplay(tmp_3) + "'";
    rt.swap(tmp_2, tmp_4) as string;
    const tmp_5 = rt.scalarRead<string>(text_2);
    let tmp_6: number;
    try {
        tmp_6 = _kw_number(tmp_5);
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        throw error;
    }
    n = tmp_6;

    const tmp_7: Lens<Vector<string>, Vector<string>> = rt.borrow<Vector<string>, Vector<string>>(
        out,
        [],
    );
    const tmp_8: Lens<string, string> = (() => {
        tmp_7.replace(tmp_7.peek() as Vector<string> as unknown as Vector<string>);
        let result: Lens<string, string>;
        try {
            result = rt.element(0, tmp_7, false);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_7.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp_7.finish();
        });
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
    const tmp: (a0: T) => T = rt.copy(rt.scalarRead<(a0: T) => T>(f_2));
    const tmp_2: T = rt.copy(rt.scalarRead<T>(x_2));
    const tmp_3: T = (() => {
        let result: T;
        try {
            result = tmp(tmp_2);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    first = tmp_3;

    const tmp_4: (a0: T) => T = rt.copy(rt.scalarRead<(a0: T) => T>(f_2));
    const tmp_5: T = rt.copy(rt.scalarRead<T>(first));
    const tmp_6: T = (() => {
        let result: T;
        try {
            result = tmp_4(tmp_5);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    return tmp_6;
}
function halve(n: number): number {
    let n_2: unknown;
    n_2 = n;
    const tmp = rt.scalarRead<number>(n_2);
    let tmp_2: number;
    try {
        tmp_2 = Object.is(2, 0) ? scalarError('DivisionByZero') : checkedInt(tmp % 2);
    } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        throw error;
    }
    const tmp_3: boolean = !scalarEqual(tmp_2, 0);
    if (tmp_3) {
        const tmp_4 = rt.scalarRead<number>(n_2);
        const tmp_5 = checkedInt(tmp_4 * 1);
        const tmp_6: { readonly tag: 'Odd'; readonly items: readonly [number] } = {
            tag: 'Odd',
            items: [tmp_5],
        };
        const tmp_7: number = (() => {
            throw new LaminarThrow(tmp_6);
        })();
        return tmp_7;
    } else {
        const tmp_8 = rt.scalarRead<number>(n_2);
        let tmp_9: number;
        try {
            tmp_9 = Object.is(2, 0)
                ? scalarError('DivisionByZero')
                : checkedInt(Math.trunc(tmp_8 / 2));
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return tmp_9;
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
    let tmp_29: unknown;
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
                                const tmp_32: null = (() => {
                                    try {
                                        const tmp_20 = twice<
                                            number,
                                            unknown,
                                            {
                                                readonly DivisionByZero: null;
                                                readonly Odd: readonly [number];
                                            }
                                        >(halve, 12);
                                        const tmp_21: string = '' + scalarDisplay(tmp_20) + '';
                                        (rt.print(tmp_21), null);
                                        const tmp_22 = twice<
                                            number,
                                            unknown,
                                            {
                                                readonly DivisionByZero: null;
                                                readonly Odd: readonly [number];
                                            }
                                        >(halve, 6);
                                        const tmp_23: string = '' + scalarDisplay(tmp_22) + '';
                                        const tmp_24: null = (rt.print(tmp_23), null);
                                        return tmp_24;
                                    } catch (error) {
                                        const tmp_25 = caughtValue<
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
                                                  } = tmp_25 as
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
                                                    const tmp_26 = rt.scalarRead<number>(n_2);
                                                    const tmp_27: string =
                                                        '' + scalarDisplay(tmp_26) + ' is odd';
                                                    let tmp_28: null;
                                                    try {
                                                        tmp_28 = (rt.print(tmp_27), null);
                                                    } catch (error) {
                                                        if (!(error instanceof LaminarThrow))
                                                            throw error;
                                                        throw error;
                                                    }
                                                    return tmp_28;
                                                }
                                                default: {
                                                    tmp_29 = matched;
                                                    const tmp_30:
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
                                                        const value = tmp_29 as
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
                                                        tmp_29 = EMPTY;
                                                        return value;
                                                    })();
                                                    const tmp_31: null = (() => {
                                                        throw new LaminarThrow(tmp_30);
                                                    })();
                                                    return tmp_31;
                                                }
                                            }
                                        }
                                    }
                                })();
                                tmp_19 = tmp_32;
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
        const tmp_33:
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
              }[keyof T_2] = { tag: 'Completed', items: [tmp_3] };
        return tmp_33;
    } catch (error) {
        const tmp_34:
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
                  } = tmp_34 as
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
                    const tmp_35:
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
                          } = rt.copy(
                        rt.scalarRead<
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
                        >(error_2),
                    );
                    const tmp_36:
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
                          }[keyof T_2] = { tag: 'Failed', items: [tmp_35] };
                    return tmp_36;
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
