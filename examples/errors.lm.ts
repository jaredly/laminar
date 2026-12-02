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
    const tmp: Lens<Char, Char> = rt.project<Char, Char>(
        rt.ref<unknown, unknown>(
            () => c_2,
            (v) => {
                c_2 = v;
            },
        ),
        [],
    );
    const tmp_2: (a0: Lens<Char, Char>) => Char = (a0: Lens<Char, Char>): Char =>
        rt.copy(rt.read(a0));
    const tmp_3: Char = (() => {
        tmp.replace(tmp.peek() as Char as unknown as Char);
        let result: Char;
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
        const matched: Char = tmp_3 as Char;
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
            const tmp_4: Lens<Char, Char> = rt.project<Char, Char>(
                rt.ref<unknown, unknown>(
                    () => c_2,
                    (v) => {
                        c_2 = v;
                    },
                ),
                [],
            );
            const tmp_5: (a0: Lens<Char, Char>) => Char = (a0: Lens<Char, Char>): Char =>
                rt.copy(rt.read(a0));
            const tmp_6: Char = (() => {
                tmp_4.replace(tmp_4.peek() as Char as unknown as Char);
                let result: Char;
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
            const tmp_7: string = '' + scalarDisplay(tmp_6) + '';
            const tmp_8: { readonly tag: 'NotADigit'; readonly items: readonly [string] } = {
                tag: 'NotADigit',
                items: [tmp_7],
            };
            const tmp_9: number = (() => {
                throw new LaminarThrow(tmp_8);
            })();
            return tmp_9;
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
        const tmp: Lens<List<Char>, List<Char>> = rt.project<List<Char>, List<Char>>(
            rt.ref<unknown, unknown>(
                () => chars_2,
                (v) => {
                    chars_2 = v;
                },
            ),
            [],
        );
        const tmp_2: (a0: Lens<List<Char>, List<Char>>) => List<Char> = (
            a0: Lens<List<Char>, List<Char>>,
        ): List<Char> => rt.copy(rt.read(a0));
        const tmp_3: List<Char> = (() => {
            tmp.replace(tmp.peek() as List<Char> as unknown as List<Char>);
            let result: List<Char>;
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
            const matched: List<Char> = tmp_3 as List<Char>;
            switch (matched['tag']) {
                case 'nil': {
                    const tmp_4: (a0: number, a1: number) => number = (
                        a0: number,
                        a1: number,
                    ): number => checkedInt(a0 * a1);
                    const tmp_5: Lens<number, number> = rt.project<number, number>(
                        rt.ref<unknown, unknown>(
                            () => total_2,
                            (v) => {
                                total_2 = v;
                            },
                        ),
                        [],
                    );
                    const tmp_6: (a0: Lens<number, number>) => number = (
                        a0: Lens<number, number>,
                    ): number => rt.copy(rt.read(a0));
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
                    const tmp_8: number = tmp_4(tmp_7, 1);
                    return tmp_8;
                }
                case 'cons': {
                    c = matched.items[0];
                    rest = matched.items[1];
                    const tmp_9: Lens<List<Char>, List<Char>> = rt.project<List<Char>, List<Char>>(
                        rt.ref<unknown, unknown>(
                            () => rest,
                            (v) => {
                                rest = v;
                            },
                        ),
                        [],
                    );
                    const tmp_10: (a0: Lens<List<Char>, List<Char>>) => List<Char> = (
                        a0: Lens<List<Char>, List<Char>>,
                    ): List<Char> => rt.copy(rt.read(a0));
                    const tmp_11: List<Char> = (() => {
                        tmp_9.replace(tmp_9.peek() as List<Char> as unknown as List<Char>);
                        let result: List<Char>;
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
                    const tmp_12: (a0: number, a1: number) => number = (
                        a0: number,
                        a1: number,
                    ): number => checkedInt(a0 + a1);
                    const tmp_13: (a0: number, a1: number) => number = (
                        a0: number,
                        a1: number,
                    ): number => checkedInt(a0 * a1);
                    const tmp_14: Lens<number, number> = rt.project<number, number>(
                        rt.ref<unknown, unknown>(
                            () => total_2,
                            (v) => {
                                total_2 = v;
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
                    const tmp_17: number = tmp_13(tmp_16, 10);
                    const tmp_18: Lens<Char, Char> = rt.project<Char, Char>(
                        rt.ref<unknown, unknown>(
                            () => c,
                            (v) => {
                                c = v;
                            },
                        ),
                        [],
                    );
                    const tmp_19: (a0: Lens<Char, Char>) => Char = (a0: Lens<Char, Char>): Char =>
                        rt.copy(rt.read(a0));
                    const tmp_20: Char = (() => {
                        tmp_18.replace(tmp_18.peek() as Char as unknown as Char);
                        let result: Char;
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
                    const tmp_21: number = (() => {
                        let result: number;
                        try {
                            result = digit(tmp_20);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            rt.dispose(tmp_17);
                            rt.dispose(tmp_12);
                            rt.dispose(tmp_11);
                            rt.dispose(digits);
                            throw error;
                        }
                        return result;
                    })();
                    const tmp_22: number = tmp_12(tmp_17, tmp_21);
                    chars = tmp_11 as unknown as List<Char>;
                    total = tmp_22 as unknown as number;
                    continue tail;
                }
            }
        }
    }
}
function _kw_number(text: string): number {
    let text_2: unknown;
    text_2 = text;
    const tmp: (a0: string, a1: string) => boolean = (a0: string, a1: string): boolean =>
        scalarEqual(a0, a1);
    const tmp_2: Lens<string, string> = rt.project<string, string>(
        rt.ref<unknown, unknown>(
            () => text_2,
            (v) => {
                text_2 = v;
            },
        ),
        [],
    );
    const tmp_3: (a0: Lens<string, string>) => string = (a0: Lens<string, string>): string =>
        rt.copy(rt.read(a0));
    const tmp_4: string = (() => {
        tmp_2.replace(tmp_2.peek() as string as unknown as string);
        let result: string;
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
    const tmp_5: string = '';
    const tmp_6: boolean = tmp(tmp_4, tmp_5);
    {
        const matched: boolean = tmp_6 as boolean;
        if (matched) {
            const tmp_7: { readonly tag: 'Empty'; readonly items: readonly [] } = {
                tag: 'Empty',
                items: [],
            };
            const tmp_8: number = (() => {
                throw new LaminarThrow(tmp_7);
            })();
            return tmp_8;
        } else {
            const tmp_9: (a0: string) => List<Char> = (a0: string): List<Char> => stringChars(a0);
            const tmp_10: Lens<string, string> = rt.project<string, string>(
                rt.ref<unknown, unknown>(
                    () => text_2,
                    (v) => {
                        text_2 = v;
                    },
                ),
                [],
            );
            const tmp_11: (a0: Lens<string, string>) => string = (
                a0: Lens<string, string>,
            ): string => rt.copy(rt.read(a0));
            const tmp_12: string = (() => {
                tmp_10.replace(tmp_10.peek() as string as unknown as string);
                let result: string;
                try {
                    result = tmp_11(tmp_10);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_10.finish();
                    throw error;
                }
                tmp_10.finish();
                return result;
            })();
            const tmp_13: List<Char> = tmp_9(tmp_12);
            const tmp_14: number = (() => {
                let result: number;
                try {
                    result = digits(tmp_13, 0);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    throw error;
                }
                return result;
            })();
            return tmp_14;
        }
    }
}
function numberOrZero(text: string): number {
    let text_2: unknown;
    let tmp_6: unknown;
    text_2 = text;
    try {
        const tmp: Lens<string, string> = rt.project<string, string>(
            rt.ref<unknown, unknown>(
                () => text_2,
                (v) => {
                    text_2 = v;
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
        return _kw_number(tmp_3);
    } catch (error) {
        const tmp_5:
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'NotADigit'; readonly items: readonly [string] } = caughtValue<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'NotADigit'; readonly items: readonly [string] }
        >(error);
        {
            const matched:
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'NotADigit'; readonly items: readonly [string] } = tmp_5 as
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'NotADigit'; readonly items: readonly [string] };
            switch (matched['tag']) {
                case 'Empty': {
                    return 0;
                }
                default: {
                    tmp_6 = matched;
                    const tmp_7: { readonly tag: 'NotADigit'; readonly items: readonly [string] } =
                        (() => {
                            const value = tmp_6 as {
                                readonly tag: 'NotADigit';
                                readonly items: readonly [string];
                            };
                            tmp_6 = EMPTY;
                            return value;
                        })();
                    const tmp_8: number = (() => {
                        throw new LaminarThrow(tmp_7);
                    })();
                    return tmp_8;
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
        const tmp: Lens<string, string> = rt.project<string, string>(
            rt.ref<unknown, unknown>(
                () => text_2,
                (v) => {
                    text_2 = v;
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
        const tmp_4 = numberOrZero(tmp_3);
        const tmp_5: string = '' + scalarDisplay(tmp_4) + '';
        return tmp_5;
    } catch (error) {
        const tmp_6: { readonly tag: 'NotADigit'; readonly items: readonly [string] } =
            caughtValue<{ readonly tag: 'NotADigit'; readonly items: readonly [string] }>(error);
        {
            const matched: { readonly tag: 'NotADigit'; readonly items: readonly [string] } =
                tmp_6 as { readonly tag: 'NotADigit'; readonly items: readonly [string] };
            switch (matched['tag']) {
                case 'NotADigit': {
                    c = matched.items[0];
                    const tmp_7: Lens<string, string> = rt.project<string, string>(
                        rt.ref<unknown, unknown>(
                            () => c,
                            (v) => {
                                c = v;
                            },
                        ),
                        [],
                    );
                    const tmp_8: (a0: Lens<string, string>) => string = (
                        a0: Lens<string, string>,
                    ): string => rt.copy(rt.read(a0));
                    const tmp_9: string = (() => {
                        tmp_7.replace(tmp_7.peek() as string as unknown as string);
                        let result: string;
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
                    const tmp_10: string = 'not a number: ' + scalarDisplay(tmp_9) + '';
                    return tmp_10;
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
            rt.project<T, Vector<U>>(
                rt.ref<unknown, unknown>(
                    () => tmp,
                    (v) => {
                        tmp = v;
                    },
                ),
                [],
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
                            const tmp_4: Lens<Vector<U>, Vector<U>> = rt.project<
                                Vector<U>,
                                Vector<U>
                            >(
                                rt.ref<unknown, unknown>(
                                    () => open,
                                    (v) => {
                                        open = v;
                                    },
                                ),
                                [],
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
    let out_2: unknown;
    let n: unknown;
    text_2 = text;
    out_2 = out;
    const tmp: Lens<Vector<string>, Vector<string>> = rt.borrow<Vector<string>, Vector<string>>(
        out_2 as Lens<unknown, unknown>,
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
    const tmp_4: Lens<string, string> = rt.project<string, string>(
        rt.ref<unknown, unknown>(
            () => text_2,
            (v) => {
                text_2 = v;
            },
        ),
        [],
    );
    const tmp_5: (a0: Lens<string, string>) => string = (a0: Lens<string, string>): string =>
        rt.copy(rt.read(a0));
    const tmp_6: string = (() => {
        tmp_4.replace(tmp_4.peek() as string as unknown as string);
        let result: string;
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
    const tmp_7: string = "reading '" + scalarDisplay(tmp_6) + "'";
    rt.swap(tmp_3, tmp_7) as string;
    const tmp_8: Lens<string, string> = rt.project<string, string>(
        rt.ref<unknown, unknown>(
            () => text_2,
            (v) => {
                text_2 = v;
            },
        ),
        [],
    );
    const tmp_9: (a0: Lens<string, string>) => string = (a0: Lens<string, string>): string =>
        rt.copy(rt.read(a0));
    const tmp_10: string = (() => {
        tmp_8.replace(tmp_8.peek() as string as unknown as string);
        let result: string;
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
    const tmp_11: number = (() => {
        let result: number;
        try {
            result = _kw_number(tmp_10);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    n = tmp_11;

    const tmp_12: Lens<Vector<string>, Vector<string>> = rt.borrow<Vector<string>, Vector<string>>(
        out_2 as Lens<unknown, unknown>,
        [],
    );
    const tmp_13: (a0: number, a1: Lens<Vector<string>, Vector<string>>) => Lens<string, string> = (
        a0: number,
        a1: Lens<Vector<string>, Vector<string>>,
    ): Lens<string, string> => rt.element(a0, a1, false);
    const tmp_14: Lens<string, string> = (() => {
        tmp_12.replace(tmp_12.peek() as Vector<string> as unknown as Vector<string>);
        let result: Lens<string, string>;
        try {
            result = tmp_13(0, tmp_12);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_12.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp_12.finish();
        });
    })();
    const tmp_15: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => n,
            (v) => {
                n = v;
            },
        ),
        [],
    );
    const tmp_16: (a0: Lens<number, number>) => number = (a0: Lens<number, number>): number =>
        rt.copy(rt.read(a0));
    const tmp_17: number = (() => {
        tmp_15.replace(tmp_15.peek() as number as unknown as number);
        let result: number;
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
    const tmp_18: string = 'read ' + scalarDisplay(tmp_17) + '';
    rt.swap(tmp_14, tmp_18) as string;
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
    const tmp_9: Lens<string, string> = rt.project<string, string>(
        rt.ref<unknown, unknown>(
            () => text_2,
            (v) => {
                text_2 = v;
            },
        ),
        [],
    );
    const tmp_10: (a0: Lens<string, string>) => string = (a0: Lens<string, string>): string =>
        rt.copy(rt.read(a0));
    const tmp_11: string = (() => {
        tmp_9.replace(tmp_9.peek() as string as unknown as string);
        let result: string;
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
    (() => {
        tmp_8.replace(tmp_8.peek() as Vector<string> as unknown as Vector<string>);
        let result: null;
        try {
            result = record_2<unknown>(tmp_11, tmp_8);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_8.finish();
            tmp_7.finish();
            throw error;
        }
        tmp_8.finish();
        return result;
    })();
    const tmp_12: string = 'done';
    tmp_7.finish();
    return tmp_12;
}
function attempt(text: string): string {
    let text_2: unknown;
    let c: unknown;
    let tmp_11: unknown;
    text_2 = text;
    try {
        const tmp: Lens<string, string> = rt.project<string, string>(
            rt.ref<unknown, unknown>(
                () => text_2,
                (v) => {
                    text_2 = v;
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
        return session(tmp_3);
    } catch (error) {
        const tmp_5:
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
                | { readonly tag: 'NotADigit'; readonly items: readonly [string] } = tmp_5 as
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
                    const tmp_6: string = 'nothing to read';
                    return tmp_6;
                }
                case 'NotADigit': {
                    c = matched.items[0];
                    const tmp_7: Lens<string, string> = rt.project<string, string>(
                        rt.ref<unknown, unknown>(
                            () => c,
                            (v) => {
                                c = v;
                            },
                        ),
                        [],
                    );
                    const tmp_8: (a0: Lens<string, string>) => string = (
                        a0: Lens<string, string>,
                    ): string => rt.copy(rt.read(a0));
                    const tmp_9: string = (() => {
                        tmp_7.replace(tmp_7.peek() as string as unknown as string);
                        let result: string;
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
                    const tmp_10: string = "stopped at '" + scalarDisplay(tmp_9) + "'";
                    return tmp_10;
                }
                default: {
                    tmp_11 = matched;
                    const tmp_12: {
                        readonly tag: 'IndexOutOfBounds';
                        readonly items: readonly [
                            { readonly index: number; readonly length: number },
                        ];
                    } = (() => {
                        const value = tmp_11 as {
                            readonly tag: 'IndexOutOfBounds';
                            readonly items: readonly [
                                { readonly index: number; readonly length: number },
                            ];
                        };
                        tmp_11 = EMPTY;
                        return value;
                    })();
                    const tmp_13: string = (() => {
                        throw new LaminarThrow(tmp_12);
                    })();
                    return tmp_13;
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
    const tmp: Lens<(a0: T) => T, (a0: T) => T> = rt.project<(a0: T) => T, (a0: T) => T>(
        rt.ref<unknown, unknown>(
            () => f_2,
            (v) => {
                f_2 = v;
            },
        ),
        [],
    );
    const tmp_2: (a0: Lens<(a0: T) => T, (a0: T) => T>) => (a0: T) => T = (
        a0: Lens<(a0: T) => T, (a0: T) => T>,
    ): ((a0: T) => T) => rt.copy(rt.read(a0));
    const tmp_3: (a0: T) => T = (() => {
        tmp.replace(tmp.peek() as (a0: T) => T as unknown as (a0: T) => T);
        let result: (a0: T) => T;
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
    const tmp_4: Lens<T, T> = rt.project<T, T>(
        rt.ref<unknown, unknown>(
            () => x_2,
            (v) => {
                x_2 = v;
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

    const tmp_8: Lens<(a0: T) => T, (a0: T) => T> = rt.project<(a0: T) => T, (a0: T) => T>(
        rt.ref<unknown, unknown>(
            () => f_2,
            (v) => {
                f_2 = v;
            },
        ),
        [],
    );
    const tmp_9: (a0: Lens<(a0: T) => T, (a0: T) => T>) => (a0: T) => T = (
        a0: Lens<(a0: T) => T, (a0: T) => T>,
    ): ((a0: T) => T) => rt.copy(rt.read(a0));
    const tmp_10: (a0: T) => T = (() => {
        tmp_8.replace(tmp_8.peek() as (a0: T) => T as unknown as (a0: T) => T);
        let result: (a0: T) => T;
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
            () => first,
            (v) => {
                first = v;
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
    const tmp_2: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        a1 === 0 ? scalarError('DivisionByZero') : checkedInt(a0 % a1);
    const tmp_3: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => n_2,
            (v) => {
                n_2 = v;
            },
        ),
        [],
    );
    const tmp_4: (a0: Lens<number, number>) => number = (a0: Lens<number, number>): number =>
        rt.copy(rt.read(a0));
    const tmp_5: number = (() => {
        tmp_3.replace(tmp_3.peek() as number as unknown as number);
        let result: number;
        try {
            result = tmp_4(tmp_3);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_3.finish();
            throw error;
        }
        tmp_3.finish();
        return result;
    })();
    const tmp_6: number = (() => {
        let result: number;
        try {
            result = tmp_2(tmp_5, 2);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(tmp);
            throw error;
        }
        return result;
    })();
    const tmp_7: boolean = tmp(tmp_6, 0);
    {
        const matched: boolean = tmp_7 as boolean;
        if (matched) {
            const tmp_8: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                checkedInt(a0 * a1);
            const tmp_9: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => n_2,
                    (v) => {
                        n_2 = v;
                    },
                ),
                [],
            );
            const tmp_10: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
            const tmp_11: number = (() => {
                tmp_9.replace(tmp_9.peek() as number as unknown as number);
                let result: number;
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
            const tmp_12: number = tmp_8(tmp_11, 1);
            const tmp_13: { readonly tag: 'Odd'; readonly items: readonly [number] } = {
                tag: 'Odd',
                items: [tmp_12],
            };
            const tmp_14: number = (() => {
                throw new LaminarThrow(tmp_13);
            })();
            return tmp_14;
        } else {
            const tmp_15: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                a1 === 0 ? scalarError('DivisionByZero') : checkedInt(Math.trunc(a0 / a1));
            const tmp_16: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => n_2,
                    (v) => {
                        n_2 = v;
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
            const tmp_19: number = (() => {
                let result: number;
                try {
                    result = tmp_15(tmp_18, 2);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    throw error;
                }
                return result;
            })();
            return tmp_19;
        }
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
    let tmp_40: unknown;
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
                    const tmp_15: string = (() => {
                        let result: string;
                        try {
                            result = attempt(tmp_14);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            rt.dispose(tmp_13);
                            throw error;
                        }
                        return result;
                    })();
                    tmp_13(tmp_15);
                    let tmp_16: null;
                    {
                        const tmp_17: (a0: string) => null = (a0: string): null => (
                            rt.print(a0),
                            null
                        );
                        const tmp_18: string = 'seven';
                        const tmp_19: string = (() => {
                            let result: string;
                            try {
                                result = attempt(tmp_18);
                            } catch (error) {
                                if (!(error instanceof LaminarThrow)) throw error;
                                rt.dispose(tmp_17);
                                throw error;
                            }
                            return result;
                        })();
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
                                        const tmp: (a0: number, a1: number) => number = (
                                            a0: number,
                                            a1: number,
                                        ): number => checkedInt(a0 * a1);
                                        const tmp_2: Lens<number, number> = rt.project<
                                            number,
                                            number
                                        >(
                                            rt.ref<unknown, unknown>(
                                                () => n_2,
                                                (v) => {
                                                    n_2 = v;
                                                },
                                            ),
                                            [],
                                        );
                                        const tmp_3: (a0: Lens<number, number>) => number = (
                                            a0: Lens<number, number>,
                                        ): number => rt.copy(rt.read(a0));
                                        const tmp_4: number = (() => {
                                            tmp_2.replace(
                                                tmp_2.peek() as number as unknown as number,
                                            );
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
                                        const tmp_5: number = tmp(tmp_4, 3);
                                        return tmp_5;
                                    },
                                [] as const,
                                false,
                            );
                            const tmp_23 = twice<number, unknown, {}>(tmp_22, 2);
                            const tmp_24: string = '' + scalarDisplay(tmp_23) + '';
                            tmp_21(tmp_24);
                            let tmp_25: null;
                            {
                                const tmp_43: null = (() => {
                                    try {
                                        const tmp_26: (a0: string) => null = (a0: string): null => (
                                            rt.print(a0),
                                            null
                                        );
                                        const tmp_27: number = (() => {
                                            let result: number;
                                            try {
                                                result = twice<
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
                                            return result;
                                        })();
                                        const tmp_28: string = '' + scalarDisplay(tmp_27) + '';
                                        tmp_26(tmp_28);
                                        const tmp_29: (a0: string) => null = (a0: string): null => (
                                            rt.print(a0),
                                            null
                                        );
                                        const tmp_30: number = (() => {
                                            let result: number;
                                            try {
                                                result = twice<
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
                                            return result;
                                        })();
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
                                                    const tmp_35: Lens<number, number> = rt.project<
                                                        number,
                                                        number
                                                    >(
                                                        rt.ref<unknown, unknown>(
                                                            () => n_2,
                                                            (v) => {
                                                                n_2 = v;
                                                            },
                                                        ),
                                                        [],
                                                    );
                                                    const tmp_36: (
                                                        a0: Lens<number, number>,
                                                    ) => number = (
                                                        a0: Lens<number, number>,
                                                    ): number => rt.copy(rt.read(a0));
                                                    const tmp_37: number = (() => {
                                                        tmp_35.replace(
                                                            tmp_35.peek() as number as unknown as number,
                                                        );
                                                        let result: number;
                                                        try {
                                                            result = tmp_36(tmp_35);
                                                        } catch (error) {
                                                            if (!(error instanceof LaminarThrow))
                                                                throw error;
                                                            tmp_35.finish();
                                                            throw error;
                                                        }
                                                        tmp_35.finish();
                                                        return result;
                                                    })();
                                                    const tmp_38: string =
                                                        '' + scalarDisplay(tmp_37) + ' is odd';
                                                    const tmp_39: null = (() => {
                                                        let result: null;
                                                        try {
                                                            result = tmp_34(tmp_38);
                                                        } catch (error) {
                                                            if (!(error instanceof LaminarThrow))
                                                                throw error;
                                                            throw error;
                                                        }
                                                        return result;
                                                    })();
                                                    return tmp_39;
                                                }
                                                default: {
                                                    tmp_40 = matched;
                                                    const tmp_41:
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
                                                        const value = tmp_40 as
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
                                                        tmp_40 = EMPTY;
                                                        return value;
                                                    })();
                                                    const tmp_42: null = (() => {
                                                        throw new LaminarThrow(tmp_41);
                                                    })();
                                                    return tmp_42;
                                                }
                                            }
                                        }
                                    }
                                })();
                                tmp_25 = tmp_43;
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
        const tmp_44:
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
        return tmp_44;
    } catch (error) {
        const tmp_45:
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
                  } = tmp_45 as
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
                    const tmp_46: Lens<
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
                    > = rt.project<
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
                        rt.ref<unknown, unknown>(
                            () => error_2,
                            (v) => {
                                error_2 = v;
                            },
                        ),
                        [],
                    );
                    const tmp_47: (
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
                    const tmp_48:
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
                        tmp_46.replace(
                            tmp_46.peek() as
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
                        let result:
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
                    const tmp_49:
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
                          }[keyof T_2] = { tag: 'Failed', items: [tmp_48] };
                    return tmp_49;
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
