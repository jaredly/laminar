import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarTrap, LaminarThrow, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

type T_2 = unknown;
const rt = createRuntime({ debug: false });
function nextGuess<T>(
    direction:
        | { readonly tag: 'Higher'; readonly items: readonly [] }
        | { readonly tag: 'Lower'; readonly items: readonly [] },
    min: Lens<readonly [number, number, number], readonly [number, number, number]>,
): number {
    let direction_2: unknown;
    let min_2: unknown;
    direction_2 = direction;
    min_2 = min;
    const tmp: Lens<
        | { readonly tag: 'Higher'; readonly items: readonly [] }
        | { readonly tag: 'Lower'; readonly items: readonly [] },
        | { readonly tag: 'Higher'; readonly items: readonly [] }
        | { readonly tag: 'Lower'; readonly items: readonly [] }
    > = rt.project<
        | { readonly tag: 'Higher'; readonly items: readonly [] }
        | { readonly tag: 'Lower'; readonly items: readonly [] },
        | { readonly tag: 'Higher'; readonly items: readonly [] }
        | { readonly tag: 'Lower'; readonly items: readonly [] }
    >(
        rt.ref<unknown, unknown>(
            () => direction_2,
            (v) => {
                direction_2 = v;
            },
        ),
        [],
    );
    const tmp_2: (
        a0: Lens<
            | { readonly tag: 'Higher'; readonly items: readonly [] }
            | { readonly tag: 'Lower'; readonly items: readonly [] },
            | { readonly tag: 'Higher'; readonly items: readonly [] }
            | { readonly tag: 'Lower'; readonly items: readonly [] }
        >,
    ) =>
        | { readonly tag: 'Higher'; readonly items: readonly [] }
        | { readonly tag: 'Lower'; readonly items: readonly [] } = (
        a0: Lens<
            | { readonly tag: 'Higher'; readonly items: readonly [] }
            | { readonly tag: 'Lower'; readonly items: readonly [] },
            | { readonly tag: 'Higher'; readonly items: readonly [] }
            | { readonly tag: 'Lower'; readonly items: readonly [] }
        >,
    ):
        | { readonly tag: 'Higher'; readonly items: readonly [] }
        | { readonly tag: 'Lower'; readonly items: readonly [] } => rt.copy(rt.read(a0));
    const tmp_3:
        | { readonly tag: 'Higher'; readonly items: readonly [] }
        | { readonly tag: 'Lower'; readonly items: readonly [] } = (() => {
        tmp.replace(
            tmp.peek() as
                | { readonly tag: 'Higher'; readonly items: readonly [] }
                | { readonly tag: 'Lower'; readonly items: readonly [] } as unknown as
                | { readonly tag: 'Higher'; readonly items: readonly [] }
                | { readonly tag: 'Lower'; readonly items: readonly [] },
        );
        let result:
            | { readonly tag: 'Higher'; readonly items: readonly [] }
            | { readonly tag: 'Lower'; readonly items: readonly [] };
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
        const matched:
            | { readonly tag: 'Higher'; readonly items: readonly [] }
            | { readonly tag: 'Lower'; readonly items: readonly [] } = tmp_3 as
            | { readonly tag: 'Higher'; readonly items: readonly [] }
            | { readonly tag: 'Lower'; readonly items: readonly [] };
        switch (matched['tag']) {
            case 'Higher': {
                const tmp_4: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number =>
                    a1 === 0 ? scalarError('DivisionByZero') : checkedInt(Math.trunc(a0 / a1));
                const tmp_5: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => checkedInt(a0 + a1);
                const tmp_6: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => checkedInt(a0 + a1);
                const tmp_7: Lens<number, number> = rt.borrow<number, number>(
                    min_2 as Lens<unknown, unknown>,
                    [1],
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
                const tmp_10: Lens<number, number> = rt.borrow<number, number>(
                    min_2 as Lens<unknown, unknown>,
                    [2],
                );
                const tmp_11: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
                const tmp_12: number = (() => {
                    tmp_10.replace(tmp_10.peek() as number as unknown as number);
                    let result: number;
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
                const tmp_13: number = tmp_6(tmp_9, tmp_12);
                const tmp_14: number = tmp_5(tmp_13, 1);
                const tmp_15: number = (() => {
                    let result: number;
                    try {
                        result = tmp_4(tmp_14, 2);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        throw error;
                    }
                    return result;
                })();
                return tmp_15;
            }
            case 'Lower': {
                const tmp_16: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number =>
                    a1 === 0 ? scalarError('DivisionByZero') : checkedInt(Math.trunc(a0 / a1));
                const tmp_17: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => checkedInt(a0 + a1);
                const tmp_18: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => checkedInt(a0 + a1);
                const tmp_19: Lens<number, number> = rt.borrow<number, number>(
                    min_2 as Lens<unknown, unknown>,
                    [2],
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
                const tmp_22: Lens<number, number> = rt.borrow<number, number>(
                    min_2 as Lens<unknown, unknown>,
                    [0],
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
                const tmp_26: number = tmp_17(tmp_25, 1);
                const tmp_27: number = (() => {
                    let result: number;
                    try {
                        result = tmp_16(tmp_26, 2);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        throw error;
                    }
                    return result;
                })();
                return tmp_27;
            }
        }
    }
}
function handleResponse<T>(
    response: string,
    state: Lens<readonly [number, number, number], readonly [number, number, number]>,
): boolean {
    let response_2: unknown;
    let state_2: unknown;
    response_2 = response;
    state_2 = state;
    const tmp: Lens<string, string> = rt.project<string, string>(
        rt.ref<unknown, unknown>(
            () => response_2,
            (v) => {
                response_2 = v;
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
    {
        const matched: string = tmp_3 as string;
        switch (matched) {
            case 'higher': {
                const tmp_4: Lens<
                    readonly [number, number, number],
                    readonly [number, number, number]
                > = rt.borrow<readonly [number, number, number], readonly [number, number, number]>(
                    state_2 as Lens<unknown, unknown>,
                    [],
                );
                const tmp_5:
                    | { readonly tag: 'Higher'; readonly items: readonly [] }
                    | { readonly tag: 'Lower'; readonly items: readonly [] } = {
                    tag: 'Higher',
                    items: [],
                };
                const tmp_6: number = (() => {
                    tmp_4.replace([
                        (tmp_4.peek() as readonly [number, number, number])[0],
                        (tmp_4.peek() as readonly [number, number, number])[1],
                        (tmp_4.peek() as readonly [number, number, number])[2],
                    ] as unknown as readonly [number, number, number]);
                    let result: number;
                    try {
                        result = nextGuess<T>(tmp_5, tmp_4);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_4.finish();
                        throw error;
                    }
                    tmp_4.finish();
                    return result;
                })();
                const tmp_7: Lens<
                    readonly [number, number, number],
                    readonly [number, number, number]
                > = rt.borrow<readonly [number, number, number], readonly [number, number, number]>(
                    state_2 as Lens<unknown, unknown>,
                    [],
                );
                const tmp_8 = tmp_7;

                const tmp_9: Lens<number, number> = rt.borrow<number, number>(
                    state_2 as Lens<unknown, unknown>,
                    [0],
                );
                const tmp_10: number = rt.move(
                    rt.borrow<number, number>(state_2 as Lens<unknown, unknown>, [2]),
                );
                rt.swap(tmp_9, tmp_10) as number;
                const tmp_11: Lens<null, number> = rt.borrow<null, number>(
                    state_2 as Lens<unknown, unknown>,
                    [2],
                );
                rt.swap(tmp_11, tmp_6) as null;
                tmp_8.finish();
                return false;
            }
            case 'lower': {
                const tmp_12: Lens<
                    readonly [number, number, number],
                    readonly [number, number, number]
                > = rt.borrow<readonly [number, number, number], readonly [number, number, number]>(
                    state_2 as Lens<unknown, unknown>,
                    [],
                );
                const tmp_13:
                    | { readonly tag: 'Higher'; readonly items: readonly [] }
                    | { readonly tag: 'Lower'; readonly items: readonly [] } = {
                    tag: 'Lower',
                    items: [],
                };
                const tmp_14: number = (() => {
                    tmp_12.replace([
                        (tmp_12.peek() as readonly [number, number, number])[0],
                        (tmp_12.peek() as readonly [number, number, number])[1],
                        (tmp_12.peek() as readonly [number, number, number])[2],
                    ] as unknown as readonly [number, number, number]);
                    let result: number;
                    try {
                        result = nextGuess<T>(tmp_13, tmp_12);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        tmp_12.finish();
                        throw error;
                    }
                    tmp_12.finish();
                    return result;
                })();
                const tmp_15: Lens<
                    readonly [number, number, number],
                    readonly [number, number, number]
                > = rt.borrow<readonly [number, number, number], readonly [number, number, number]>(
                    state_2 as Lens<unknown, unknown>,
                    [],
                );
                const tmp_16 = tmp_15;

                const tmp_17: Lens<number, number> = rt.borrow<number, number>(
                    state_2 as Lens<unknown, unknown>,
                    [1],
                );
                const tmp_18: number = rt.move(
                    rt.borrow<number, number>(state_2 as Lens<unknown, unknown>, [2]),
                );
                rt.swap(tmp_17, tmp_18) as number;
                const tmp_19: Lens<null, number> = rt.borrow<null, number>(
                    state_2 as Lens<unknown, unknown>,
                    [2],
                );
                rt.swap(tmp_19, tmp_14) as null;
                tmp_16.finish();
                return false;
            }
            case 'match': {
                return true;
            }
            default: {
                rt.dispose(matched);
                const tmp_20: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
                const tmp_21: string =
                    "I'm sorry, I didn't understand that. Please say 'higher', 'lower', or 'match'";
                (() => {
                    let result: null;
                    try {
                        result = tmp_20(tmp_21);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        throw error;
                    }
                    return result;
                })();
                return false;
            }
        }
    }
}
function step_2(
    steps: number,
    min: Lens<readonly [number, number, number], readonly [number, number, number]>,
): number {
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
    const settle = (result: number): number => {
        drain(false);
        return result;
    };
    try {
        tail: while (true) {
            let steps_2: unknown;
            let min_2: unknown;
            let input: unknown;
            let next: unknown;
            steps_2 = steps;
            min_2 = min;
            const tmp: (a0: string) => string = (a0: string): string => rt.getInput(a0);
            const tmp_2: Lens<number, number> = rt.borrow<number, number>(
                min_2 as Lens<unknown, unknown>,
                [2],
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
            const tmp_5: string = 'My guess is ' + scalarDisplay(tmp_4) + ' (higher/lower/match): ';
            const tmp_6: string = (() => {
                let result: string;
                try {
                    result = tmp(tmp_5);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    throw error;
                }
                return result;
            })();
            input = tmp_6;

            const tmp_7: Lens<number, number> = rt.borrow<number, number>(
                min_2 as Lens<unknown, unknown>,
                [0],
            );
            const tmp_8: Lens<number, number> = rt.borrow<number, number>(
                min_2 as Lens<unknown, unknown>,
                [1],
            );
            const tmp_9: Lens<number, number> = rt.borrow<number, number>(
                min_2 as Lens<unknown, unknown>,
                [2],
            );
            const tmp_10: Lens<
                readonly [number, number, number],
                readonly [number, number, number]
            > = rt.tupleLens([tmp_7, tmp_8, tmp_9] as const);
            const tmp_11: Lens<string, string> = rt.project<string, string>(
                rt.ref<unknown, unknown>(
                    () => input,
                    (v) => {
                        input = v;
                    },
                ),
                [],
            );
            const tmp_12: (a0: Lens<string, string>) => string = (
                a0: Lens<string, string>,
            ): string => rt.copy(rt.read(a0));
            const tmp_13: string = (() => {
                tmp_11.replace(tmp_11.peek() as string as unknown as string);
                let result: string;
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
            const tmp_14: boolean = (() => {
                tmp_10.replace([
                    (tmp_10.peek() as readonly [number, number, number])[0],
                    (tmp_10.peek() as readonly [number, number, number])[1],
                    (tmp_10.peek() as readonly [number, number, number])[2],
                ] as unknown as readonly [number, number, number]);
                let result: boolean;
                try {
                    result = handleResponse<unknown>(tmp_13, tmp_10);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_10.finish();
                    throw error;
                }
                tmp_10.finish();
                return result;
            })();
            next = tmp_14;

            const tmp_15: Lens<boolean, boolean> = rt.project<boolean, boolean>(
                rt.ref<unknown, unknown>(
                    () => next,
                    (v) => {
                        next = v;
                    },
                ),
                [],
            );
            const tmp_16: (a0: Lens<boolean, boolean>) => boolean = (
                a0: Lens<boolean, boolean>,
            ): boolean => rt.copy(rt.read(a0));
            const tmp_17: boolean = (() => {
                tmp_15.replace(tmp_15.peek() as boolean as unknown as boolean);
                let result: boolean;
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
            {
                const matched: boolean = tmp_17 as boolean;
                if (matched) {
                    const tmp_18: Lens<number, number> = rt.project<number, number>(
                        rt.ref<unknown, unknown>(
                            () => steps_2,
                            (v) => {
                                steps_2 = v;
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
                    return settle(tmp_20);
                } else {
                    const tmp_21: Lens<number, number> = rt.borrow<number, number>(
                        min_2 as Lens<unknown, unknown>,
                        [0],
                    );
                    const tmp_22: Lens<number, number> = rt.borrow<number, number>(
                        min_2 as Lens<unknown, unknown>,
                        [1],
                    );
                    const tmp_23: Lens<number, number> = rt.borrow<number, number>(
                        min_2 as Lens<unknown, unknown>,
                        [2],
                    );
                    const tmp_24: Lens<
                        readonly [number, number, number],
                        readonly [number, number, number]
                    > = rt.tupleLens([tmp_21, tmp_22, tmp_23] as const);
                    const tmp_25: (a0: number, a1: number) => number = (
                        a0: number,
                        a1: number,
                    ): number => checkedInt(a0 + a1);
                    const tmp_26: Lens<number, number> = rt.project<number, number>(
                        rt.ref<unknown, unknown>(
                            () => steps_2,
                            (v) => {
                                steps_2 = v;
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
                    pending.push({
                        ok: () => {
                            tmp_24.finish();
                        },
                        lens: () => {
                            tmp_24.finish();
                        },
                        prepare: () => {},
                        raised: () => {
                            tmp_24.finish();
                        },
                    });
                    tmp_24.replace([
                        (tmp_24.peek() as readonly [number, number, number])[0],
                        (tmp_24.peek() as readonly [number, number, number])[1],
                        (tmp_24.peek() as readonly [number, number, number])[2],
                    ] as unknown as readonly [number, number, number]);
                    steps = tmp_29 as unknown as number;
                    min = tmp_24 as unknown as Lens<
                        readonly [number, number, number],
                        readonly [number, number, number]
                    >;
                    continue tail;
                }
            }
        }
    } catch (error) {
        if (error instanceof LaminarThrow) drain(true);
        throw error;
    }
}
function game(): readonly [readonly [number, number, number], number] {
    let state: unknown;
    let steps: unknown;
    const tmp: readonly [number, number, number] = [0, 100, 50];
    state = tmp;

    const tmp_2: Lens<readonly [number, number, number], readonly [number, number, number]> =
        rt.project<readonly [number, number, number], readonly [number, number, number]>(
            rt.ref<unknown, unknown>(
                () => state,
                (v) => {
                    state = v;
                },
            ),
            [],
        );
    const tmp_3: number = (() => {
        tmp_2.replace([
            (tmp_2.peek() as readonly [number, number, number])[0],
            (tmp_2.peek() as readonly [number, number, number])[1],
            (tmp_2.peek() as readonly [number, number, number])[2],
        ] as unknown as readonly [number, number, number]);
        let result: number;
        try {
            result = step_2(0, tmp_2);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_2.finish();
            throw error;
        }
        tmp_2.finish();
        return result;
    })();
    steps = tmp_3;

    const tmp_4: readonly [number, number, number] = (() => {
        const value = state as readonly [number, number, number];
        state = EMPTY;
        return value;
    })();
    const tmp_5: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => steps,
            (v) => {
                steps = v;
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
    return [tmp_4, tmp_7];
}

function program():
    | {
          readonly tag: 'Completed';
          readonly items: readonly [readonly [readonly [number, number, number], number]];
      }
    | {
          readonly tag: 'Failed';
          readonly items: readonly [
              | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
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
        const tmp: readonly [readonly [number, number, number], number] = game();
        const tmp_2:
            | {
                  readonly tag: 'Completed';
                  readonly items: readonly [readonly [readonly [number, number, number], number]];
              }
            | {
                  readonly tag: 'Failed';
                  readonly items: readonly [
                      | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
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
            | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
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
                      readonly tag: 'IoError';
                      readonly items: readonly [
                          {
                              readonly message: string;
                              readonly operation: string;
                              readonly resource: string;
                          },
                      ];
                  } = tmp_3 as
                | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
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
                        | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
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
                            | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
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
                        | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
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
                                | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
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
                        | {
                              readonly tag: 'Completed';
                              readonly items: readonly [
                                  readonly [readonly [number, number, number], number],
                              ];
                          }
                        | {
                              readonly tag: 'Failed';
                              readonly items: readonly [
                                  | { readonly tag: 'DivisionByZero'; readonly items: readonly [] }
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
