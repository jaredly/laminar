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
    direction_2 = direction;
    const tmp: Lens<
        | { readonly tag: 'Higher'; readonly items: readonly [] }
        | { readonly tag: 'Lower'; readonly items: readonly [] },
        | { readonly tag: 'Higher'; readonly items: readonly [] }
        | { readonly tag: 'Lower'; readonly items: readonly [] }
    > = rt.ref<
        | { readonly tag: 'Higher'; readonly items: readonly [] }
        | { readonly tag: 'Lower'; readonly items: readonly [] },
        | { readonly tag: 'Higher'; readonly items: readonly [] }
        | { readonly tag: 'Lower'; readonly items: readonly [] }
    >(
        () =>
            direction_2 as
                | (
                      | { readonly tag: 'Higher'; readonly items: readonly [] }
                      | { readonly tag: 'Lower'; readonly items: readonly [] }
                  )
                | Empty,
        (v) => {
            direction_2 = v;
        },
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
        return tmp_2(tmp);
    })();
    {
        const matched:
            | { readonly tag: 'Higher'; readonly items: readonly [] }
            | { readonly tag: 'Lower'; readonly items: readonly [] } = tmp_3 as
            | { readonly tag: 'Higher'; readonly items: readonly [] }
            | { readonly tag: 'Lower'; readonly items: readonly [] };
        switch (matched['tag']) {
            case 'Higher': {
                const tmp_4 = rt.scalarRead<number>((min as Lens<unknown, unknown>).peek(), [1]);
                const tmp_5 = rt.scalarRead<number>((min as Lens<unknown, unknown>).peek(), [2]);
                const tmp_6 = checkedInt(tmp_4 + tmp_5);
                const tmp_7 = checkedInt(tmp_6 + 1);
                let tmp_8: number;
                try {
                    tmp_8 = Object.is(2, 0)
                        ? scalarError('DivisionByZero')
                        : checkedInt(Math.trunc(tmp_7 / 2));
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    throw error;
                }
                return tmp_8;
            }
            case 'Lower': {
                const tmp_9 = rt.scalarRead<number>((min as Lens<unknown, unknown>).peek(), [2]);
                const tmp_10 = rt.scalarRead<number>((min as Lens<unknown, unknown>).peek(), [0]);
                const tmp_11 = checkedInt(tmp_9 + tmp_10);
                const tmp_12 = checkedInt(tmp_11 + 1);
                let tmp_13: number;
                try {
                    tmp_13 = Object.is(2, 0)
                        ? scalarError('DivisionByZero')
                        : checkedInt(Math.trunc(tmp_12 / 2));
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    throw error;
                }
                return tmp_13;
            }
        }
    }
}
function handleResponse<T>(
    response: string,
    state: Lens<readonly [number, number, number], readonly [number, number, number]>,
): boolean {
    let response_2: unknown;
    let next: number | Empty;
    let next_2: number | Empty;
    response_2 = response;
    const tmp = rt.scalarRead<string>(response_2);
    {
        const matched: string = tmp as string;
        switch (matched) {
            case 'higher': {
                const tmp_2: Lens<
                    readonly [number, number, number],
                    readonly [number, number, number]
                > = rt.borrow<readonly [number, number, number], readonly [number, number, number]>(
                    state,
                    [],
                );
                const tmp_3:
                    | { readonly tag: 'Higher'; readonly items: readonly [] }
                    | { readonly tag: 'Lower'; readonly items: readonly [] } = {
                    tag: 'Higher',
                    items: [],
                };
                const tmp_4: number = (() => {
                    tmp_2.replace([
                        (tmp_2.peek() as readonly [number, number, number])[0],
                        (tmp_2.peek() as readonly [number, number, number])[1],
                        (tmp_2.peek() as readonly [number, number, number])[2],
                    ] as unknown as readonly [number, number, number]);
                    let result: number;
                    try {
                        result = nextGuess<T>(tmp_3, tmp_2);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        throw error;
                    }
                    return result;
                })();
                next = tmp_4;

                const tmp_5: Lens<
                    readonly [number, number, number],
                    readonly [number, number, number]
                > = rt.borrow<readonly [number, number, number], readonly [number, number, number]>(
                    state,
                    [],
                );
                const tmp_6 = tmp_5;

                const tmp_7: Lens<number, number> = rt.borrow<number, number>(state, [0]);
                const tmp_8: number = rt.move(rt.borrow<number, number>(state, [2]));
                rt.swap(tmp_7, tmp_8) as number;
                const tmp_9: Lens<null, number> = rt.borrow<null, number>(state, [2]);
                const tmp_10: number = (() => {
                    const value = next as number;
                    next = EMPTY;
                    return value;
                })();
                rt.swap(tmp_9, tmp_10) as null;
                tmp_6.finish();
                return false;
            }
            case 'lower': {
                const tmp_11: Lens<
                    readonly [number, number, number],
                    readonly [number, number, number]
                > = rt.borrow<readonly [number, number, number], readonly [number, number, number]>(
                    state,
                    [],
                );
                const tmp_12:
                    | { readonly tag: 'Higher'; readonly items: readonly [] }
                    | { readonly tag: 'Lower'; readonly items: readonly [] } = {
                    tag: 'Lower',
                    items: [],
                };
                const tmp_13: number = (() => {
                    tmp_11.replace([
                        (tmp_11.peek() as readonly [number, number, number])[0],
                        (tmp_11.peek() as readonly [number, number, number])[1],
                        (tmp_11.peek() as readonly [number, number, number])[2],
                    ] as unknown as readonly [number, number, number]);
                    let result: number;
                    try {
                        result = nextGuess<T>(tmp_12, tmp_11);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        throw error;
                    }
                    return result;
                })();
                next_2 = tmp_13;

                const tmp_14: Lens<
                    readonly [number, number, number],
                    readonly [number, number, number]
                > = rt.borrow<readonly [number, number, number], readonly [number, number, number]>(
                    state,
                    [],
                );
                const tmp_15 = tmp_14;

                const tmp_16: Lens<number, number> = rt.borrow<number, number>(state, [1]);
                const tmp_17: number = rt.move(rt.borrow<number, number>(state, [2]));
                rt.swap(tmp_16, tmp_17) as number;
                const tmp_18: Lens<null, number> = rt.borrow<null, number>(state, [2]);
                const tmp_19: number = (() => {
                    const value = next_2 as number;
                    next_2 = EMPTY;
                    return value;
                })();
                rt.swap(tmp_18, tmp_19) as null;
                tmp_15.finish();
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
    tail: while (true) {
        let steps_2: unknown;
        let min_2: unknown;
        let input: unknown;
        let next: unknown;
        steps_2 = steps;
        min_2 = min;
        const tmp: (a0: string) => string = (a0: string): string => rt.getInput(a0);
        const tmp_2 = rt.scalarRead<number>((min_2 as Lens<unknown, unknown>).peek(), [2]);
        const tmp_3: string = 'My guess is ' + scalarDisplay(tmp_2) + ' (higher/lower/match): ';
        const tmp_4: string = (() => {
            let result: string;
            try {
                result = tmp(tmp_3);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                throw error;
            }
            return result;
        })();
        input = tmp_4;

        const tmp_5: Lens<number, number> = rt.borrow<number, number>(
            min_2 as Lens<unknown, unknown>,
            [0],
        );
        const tmp_6: Lens<number, number> = rt.borrow<number, number>(
            min_2 as Lens<unknown, unknown>,
            [1],
        );
        const tmp_7: Lens<number, number> = rt.borrow<number, number>(
            min_2 as Lens<unknown, unknown>,
            [2],
        );
        const tmp_8: Lens<readonly [number, number, number], readonly [number, number, number]> =
            rt.tupleLens([tmp_5, tmp_6, tmp_7] as const);
        const tmp_9 = rt.scalarRead<string>(input);
        const tmp_10: boolean = (() => {
            tmp_8.replace([
                (tmp_8.peek() as readonly [number, number, number])[0],
                (tmp_8.peek() as readonly [number, number, number])[1],
                (tmp_8.peek() as readonly [number, number, number])[2],
            ] as unknown as readonly [number, number, number]);
            let result: boolean;
            try {
                result = handleResponse<unknown>(tmp_9, tmp_8);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                throw error;
            }
            return result;
        })();
        next = tmp_10;

        const tmp_11 = rt.scalarRead<boolean>(next);
        if (tmp_11) {
            return rt.scalarRead<number>(steps_2);
        } else {
            const tmp_13: Lens<number, number> = rt.borrow<number, number>(
                min_2 as Lens<unknown, unknown>,
                [0],
            );
            const tmp_14: Lens<number, number> = rt.borrow<number, number>(
                min_2 as Lens<unknown, unknown>,
                [1],
            );
            const tmp_15: Lens<number, number> = rt.borrow<number, number>(
                min_2 as Lens<unknown, unknown>,
                [2],
            );
            const tmp_16: Lens<
                readonly [number, number, number],
                readonly [number, number, number]
            > = rt.tupleLens([tmp_13, tmp_14, tmp_15] as const);
            const tmp_17 = rt.scalarRead<number>(steps_2);
            const tmp_18 = checkedInt(tmp_17 + 1);
            tmp_16.replace([
                (tmp_16.peek() as readonly [number, number, number])[0],
                (tmp_16.peek() as readonly [number, number, number])[1],
                (tmp_16.peek() as readonly [number, number, number])[2],
            ] as unknown as readonly [number, number, number]);
            steps = tmp_18 as unknown as number;
            min = tmp_16 as unknown as Lens<
                readonly [number, number, number],
                readonly [number, number, number]
            >;
            continue tail;
        }
    }
}
function game(): readonly [readonly [number, number, number], number] {
    let state: unknown;
    let steps: number | Empty;
    const tmp: readonly [number, number, number] = [0, 100, 50];
    state = tmp;

    const tmp_2: Lens<readonly [number, number, number], readonly [number, number, number]> =
        rt.ref<readonly [number, number, number], readonly [number, number, number]>(
            () => state as readonly [number, number, number] | Empty,
            (v) => {
                state = v;
            },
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
            throw error;
        }
        return result;
    })();
    steps = tmp_3;

    const tmp_4: readonly [number, number, number] = (() => {
        const value = state as readonly [number, number, number];
        state = EMPTY;
        return value;
    })();
    return [tmp_4, rt.scalarRead<number>(steps)];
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
                    > = rt.ref<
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
                        () =>
                            error_2 as
                                | (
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
                        return tmp_5(tmp_4);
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
