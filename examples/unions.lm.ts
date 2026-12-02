import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarTrap, LaminarThrow, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

type Tree =
    | { readonly tag: 'Leaf'; readonly items: readonly [number] }
    | { readonly tag: 'Node'; readonly items: readonly [Tree, Tree] };
type T_2 = unknown;
type T_3 = unknown;
const rt = createRuntime({ debug: false });
function area(
    shape:
        | { readonly tag: 'Circle'; readonly items: readonly [number] }
        | { readonly tag: 'Square'; readonly items: readonly [number] },
): number {
    let r: unknown;
    let w: unknown;
    {
        const matched:
            | { readonly tag: 'Circle'; readonly items: readonly [number] }
            | { readonly tag: 'Square'; readonly items: readonly [number] } = shape as
            | { readonly tag: 'Circle'; readonly items: readonly [number] }
            | { readonly tag: 'Square'; readonly items: readonly [number] };
        switch (matched['tag']) {
            case 'Circle': {
                r = matched.items[0];
                const tmp: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                    checkedInt(a0 * a1);
                const tmp_2: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => checkedInt(a0 * a1);
                const tmp_3: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => r,
                        (v) => {
                            r = v;
                        },
                    ),
                    [],
                );
                const tmp_4: (a0: Lens<number, number>) => number = (
                    a0: Lens<number, number>,
                ): number => rt.copy(rt.read(a0));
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
                const tmp_6: number = tmp_2(3, tmp_5);
                const tmp_7: number = (() => {
                    const value = r as number;
                    r = EMPTY;
                    return value;
                })();
                const tmp_8: number = tmp(tmp_6, tmp_7);
                return tmp_8;
            }
            case 'Square': {
                w = matched.items[0];
                const tmp_9: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => checkedInt(a0 * a1);
                const tmp_10: Lens<number, number> = rt.project<number, number>(
                    rt.ref<unknown, unknown>(
                        () => w,
                        (v) => {
                            w = v;
                        },
                    ),
                    [],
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
                const tmp_13: number = (() => {
                    const value = w as number;
                    w = EMPTY;
                    return value;
                })();
                const tmp_14: number = tmp_9(tmp_12, tmp_13);
                return tmp_14;
            }
        }
    }
}
function rectOr<T, U, V, W>(
    num_T: Num<T>,
    shape:
        | { readonly tag: 'Rect'; readonly items: readonly [T, T] }
        | {
              [K in keyof U]: {
                  readonly tag: K;
                  readonly items: U[K] extends null
                      ? readonly []
                      : U[K] extends readonly unknown[]
                        ? U[K]
                        : never;
              };
          }[keyof U],
    other: (
        a0: {
            [K in keyof U]: {
                readonly tag: K;
                readonly items: U[K] extends null
                    ? readonly []
                    : U[K] extends readonly unknown[]
                      ? U[K]
                      : never;
            };
        }[keyof U],
    ) => T,
): T {
    let w: unknown;
    let h: unknown;
    let rest: unknown;
    {
        const matched:
            | { readonly tag: 'Rect'; readonly items: readonly [T, T] }
            | {
                  [K in keyof U]: {
                      readonly tag: K;
                      readonly items: U[K] extends null
                          ? readonly []
                          : U[K] extends readonly unknown[]
                            ? U[K]
                            : never;
                  };
              }[keyof U] = shape as
            | { readonly tag: 'Rect'; readonly items: readonly [T, T] }
            | {
                  [K in keyof U]: {
                      readonly tag: K;
                      readonly items: U[K] extends null
                          ? readonly []
                          : U[K] extends readonly unknown[]
                            ? U[K]
                            : never;
                  };
              }[keyof U];
        if (matched.tag === 'Rect' && true && true) {
            w = matched.items[0];
            h = matched.items[1];
            const tmp: (a0: T, a1: T) => T = (
                (num_T: Num<T>) =>
                (a0: T, a1: T): T =>
                    num_T.binary('*', a0, a1)
            )(num_T);
            const tmp_2: T = (() => {
                const value = w as T;
                w = EMPTY;
                return value;
            })();
            const tmp_3: T = (() => {
                const value = h as T;
                h = EMPTY;
                return value;
            })();
            const tmp_4: T = tmp(tmp_2, tmp_3);
            return tmp_4;
        } else {
            rest = matched;
            const tmp_5: {
                [K in keyof U]: {
                    readonly tag: K;
                    readonly items: U[K] extends null
                        ? readonly []
                        : U[K] extends readonly unknown[]
                          ? U[K]
                          : never;
                };
            }[keyof U] = (() => {
                const value = rest as {
                    [K in keyof U]: {
                        readonly tag: K;
                        readonly items: U[K] extends null
                            ? readonly []
                            : U[K] extends readonly unknown[]
                              ? U[K]
                              : never;
                    };
                }[keyof U];
                rest = EMPTY;
                return value;
            })();
            const tmp_6: T = (() => {
                let result: T;
                try {
                    result = other(tmp_5);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    throw error;
                }
                return result;
            })();
            return tmp_6;
        }
    }
}
function grow<T>(
    shape:
        | { readonly tag: 'Circle'; readonly items: readonly [number] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T],
):
    | { readonly tag: 'Circle'; readonly items: readonly [number] }
    | {
          [K in keyof T]: {
              readonly tag: K;
              readonly items: T[K] extends null
                  ? readonly []
                  : T[K] extends readonly unknown[]
                    ? T[K]
                    : never;
          };
      }[keyof T] {
    let r: unknown;
    let other: unknown;
    {
        const matched:
            | { readonly tag: 'Circle'; readonly items: readonly [number] }
            | {
                  [K in keyof T]: {
                      readonly tag: K;
                      readonly items: T[K] extends null
                          ? readonly []
                          : T[K] extends readonly unknown[]
                            ? T[K]
                            : never;
                  };
              }[keyof T] = shape as
            | { readonly tag: 'Circle'; readonly items: readonly [number] }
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
        if (matched.tag === 'Circle' && true) {
            r = matched.items[0];
            const tmp: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                checkedInt(a0 + a1);
            const tmp_2: number = (() => {
                const value = r as number;
                r = EMPTY;
                return value;
            })();
            const tmp_3: number = tmp(tmp_2, 1);
            const tmp_4:
                | { readonly tag: 'Circle'; readonly items: readonly [number] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = { tag: 'Circle', items: [tmp_3] };
            return tmp_4;
        } else {
            other = matched;
            const tmp_5:
                | { readonly tag: 'Circle'; readonly items: readonly [number] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = (() => {
                const value = other as
                    | { readonly tag: 'Circle'; readonly items: readonly [number] }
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
                other = EMPTY;
                return value;
            })();
            return tmp_5;
        }
    }
}
function double<T, U>(
    shape: Lens<
        | { readonly tag: 'Square'; readonly items: readonly [number] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T],
        | { readonly tag: 'Square'; readonly items: readonly [number] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T]
    >,
): null {
    let shape_2: unknown;
    let w: unknown;
    let tmp_12: unknown;
    shape_2 = shape;
    const tmp: Lens<
        | { readonly tag: 'Square'; readonly items: readonly [number] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T],
        | { readonly tag: 'Square'; readonly items: readonly [number] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T]
    > = rt.borrow<
        | { readonly tag: 'Square'; readonly items: readonly [number] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T],
        | { readonly tag: 'Square'; readonly items: readonly [number] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T]
    >(shape_2 as Lens<unknown, unknown>, []);
    const tmp_2 = tmp;

    const tmp_3: Lens<
        | { readonly tag: 'Square'; readonly items: readonly [number] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T],
        | { readonly tag: 'Square'; readonly items: readonly [number] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T]
    > = rt.borrow<
        | { readonly tag: 'Square'; readonly items: readonly [number] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T],
        | { readonly tag: 'Square'; readonly items: readonly [number] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T]
    >(shape_2 as Lens<unknown, unknown>, []);
    {
        const matched:
            | { readonly tag: 'Square'; readonly items: readonly [number] }
            | {
                  [K in keyof T]: {
                      readonly tag: K;
                      readonly items: T[K] extends null
                          ? readonly []
                          : T[K] extends readonly unknown[]
                            ? T[K]
                            : never;
                  };
              }[keyof T] = rt.read(tmp_3) as
            | { readonly tag: 'Square'; readonly items: readonly [number] }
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
        if (matched.tag === 'Square' && true) {
            const held = rt.cell<number, unknown>(matched.items[0] as unknown as number);
            const tmp_4 = rt.scoped(held, () => {
                tmp_3.replace(
                    markReported(
                        { tag: 'Square', items: [rt.read(held) as unknown as number] },
                        undefined,
                    ) as unknown as never,
                );
                tmp_3.finish();
            });
            w = tmp_4;
            const tmp_5: Lens<number, number> = rt.borrow<number, number>(
                w as Lens<unknown, unknown>,
                [],
            );
            const tmp_6: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                checkedInt(a0 * a1);
            const tmp_7: Lens<number, number> = rt.borrow<number, number>(
                w as Lens<unknown, unknown>,
                [],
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
            const tmp_10: number = tmp_6(tmp_9, 2);
            rt.swap(tmp_5, tmp_10) as number;
            tmp_4.finish();
            tmp_2.finish();
            return null;
        } else {
            const held = rt.cell<
                | { readonly tag: 'Square'; readonly items: readonly [number] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T],
                unknown
            >(
                matched as unknown as
                    | { readonly tag: 'Square'; readonly items: readonly [number] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T],
            );
            const tmp_11 = rt.scoped(held, () => {
                tmp_3.replace(
                    rt.read(held) as unknown as
                        | { readonly tag: 'Square'; readonly items: readonly [number] }
                        | {
                              [K in keyof T]: {
                                  readonly tag: K;
                                  readonly items: T[K] extends null
                                      ? readonly []
                                      : T[K] extends readonly unknown[]
                                        ? T[K]
                                        : never;
                              };
                          }[keyof T] as unknown as never,
                );
                tmp_3.finish();
            });
            tmp_12 = tmp_11;
            tmp_11.finish();
            tmp_2.finish();
            return null;
        }
    }
}
function total(tree: Tree): number {
    let n: unknown;
    let l: unknown;
    let r: unknown;
    {
        const matched: Tree = tree as Tree;
        switch (matched['tag']) {
            case 'Leaf': {
                n = matched.items[0];
                const tmp: number = (() => {
                    const value = n as number;
                    n = EMPTY;
                    return value;
                })();
                return tmp;
            }
            case 'Node': {
                l = matched.items[0];
                r = matched.items[1];
                const tmp_2: (a0: number, a1: number) => number = (
                    a0: number,
                    a1: number,
                ): number => checkedInt(a0 + a1);
                const tmp_3: Tree = (() => {
                    const value = l as Tree;
                    l = EMPTY;
                    return value;
                })();
                const tmp_4 = total(tmp_3);
                const tmp_5: Tree = (() => {
                    const value = r as Tree;
                    r = EMPTY;
                    return value;
                })();
                const tmp_6 = total(tmp_5);
                const tmp_7: number = tmp_2(tmp_4, tmp_6);
                return tmp_7;
            }
        }
    }
}
function leaf(n: number): Tree {
    const tmp: Tree = { tag: 'Leaf', items: [n] };
    return tmp;
}

function program():
    | {
          readonly tag: 'Completed';
          readonly items: readonly [
              readonly [
                  number,
                  number,
                  (
                      | { readonly tag: 'Square'; readonly items: readonly [number] }
                      | {
                            [K in keyof T_2]: {
                                readonly tag: K;
                                readonly items: T_2[K] extends null
                                    ? readonly []
                                    : T_2[K] extends readonly unknown[]
                                      ? T_2[K]
                                      : never;
                            };
                        }[keyof T_2]
                  ),
                  number,
              ],
          ];
      }
    | { readonly tag: 'Failed'; readonly items: readonly [never] }
    | {
          [K in keyof T_3]: {
              readonly tag: K;
              readonly items: T_3[K] extends null
                  ? readonly []
                  : T_3[K] extends readonly unknown[]
                    ? T_3[K]
                    : never;
          };
      }[keyof T_3] {
    let side: unknown;
    let error_2: unknown;
    try {
        const tmp: (
            a0:
                | { readonly tag: 'Circle'; readonly items: readonly [number] }
                | { readonly tag: 'Rect'; readonly items: readonly [number, number] }
                | { readonly tag: 'Square'; readonly items: readonly [number] },
            a1: (
                a0:
                    | { readonly tag: 'Circle'; readonly items: readonly [number] }
                    | { readonly tag: 'Square'; readonly items: readonly [number] },
            ) => number,
        ) => number = (
            (dict0: Num<number>) =>
            (
                a0:
                    | { readonly tag: 'Circle'; readonly items: readonly [number] }
                    | { readonly tag: 'Rect'; readonly items: readonly [number, number] }
                    | { readonly tag: 'Square'; readonly items: readonly [number] },
                a1: (
                    a0:
                        | { readonly tag: 'Circle'; readonly items: readonly [number] }
                        | { readonly tag: 'Square'; readonly items: readonly [number] },
                ) => number,
            ) =>
                rectOr<
                    number,
                    { readonly Circle: readonly [number]; readonly Square: readonly [number] },
                    unknown,
                    {}
                >(dict0, a0, a1)
        )(numInt);
        const tmp_2:
            | { readonly tag: 'Circle'; readonly items: readonly [number] }
            | { readonly tag: 'Rect'; readonly items: readonly [number, number] }
            | { readonly tag: 'Square'; readonly items: readonly [number] } = {
            tag: 'Rect',
            items: [2, 5],
        };
        const tmp_3: number = tmp(tmp_2, area);
        let tmp_4: readonly [
            number,
            number,
            (
                | { readonly tag: 'Square'; readonly items: readonly [number] }
                | {
                      [K in keyof T_2]: {
                          readonly tag: K;
                          readonly items: T_2[K] extends null
                              ? readonly []
                              : T_2[K] extends readonly unknown[]
                                ? T_2[K]
                                : never;
                      };
                  }[keyof T_2]
            ),
            number,
        ];
        {
            const tmp_5: (
                a0:
                    | { readonly tag: 'Circle'; readonly items: readonly [number] }
                    | { readonly tag: 'Rect'; readonly items: readonly [number, number] }
                    | { readonly tag: 'Square'; readonly items: readonly [number] },
                a1: (
                    a0:
                        | { readonly tag: 'Circle'; readonly items: readonly [number] }
                        | { readonly tag: 'Square'; readonly items: readonly [number] },
                ) => number,
            ) => number = (
                (dict0: Num<number>) =>
                (
                    a0:
                        | { readonly tag: 'Circle'; readonly items: readonly [number] }
                        | { readonly tag: 'Rect'; readonly items: readonly [number, number] }
                        | { readonly tag: 'Square'; readonly items: readonly [number] },
                    a1: (
                        a0:
                            | { readonly tag: 'Circle'; readonly items: readonly [number] }
                            | { readonly tag: 'Square'; readonly items: readonly [number] },
                    ) => number,
                ) =>
                    rectOr<
                        number,
                        { readonly Circle: readonly [number]; readonly Square: readonly [number] },
                        unknown,
                        {}
                    >(dict0, a0, a1)
            )(numInt);
            const tmp_6:
                | { readonly tag: 'Circle'; readonly items: readonly [number] }
                | { readonly tag: 'Rect'; readonly items: readonly [number, number] }
                | { readonly tag: 'Square'; readonly items: readonly [number] } = {
                tag: 'Circle',
                items: [1],
            };
            const tmp_7:
                | { readonly tag: 'Circle'; readonly items: readonly [number] }
                | { readonly tag: 'Rect'; readonly items: readonly [number, number] }
                | { readonly tag: 'Square'; readonly items: readonly [number] } = grow<{
                readonly Rect: readonly [number, number];
                readonly Square: readonly [number];
            }>(tmp_6);
            const tmp_8: number = tmp_5(tmp_7, area);
            let tmp_9: readonly [
                number,
                number,
                (
                    | { readonly tag: 'Square'; readonly items: readonly [number] }
                    | {
                          [K in keyof T_2]: {
                              readonly tag: K;
                              readonly items: T_2[K] extends null
                                  ? readonly []
                                  : T_2[K] extends readonly unknown[]
                                    ? T_2[K]
                                    : never;
                          };
                      }[keyof T_2]
                ),
                number,
            ];
            {
                const tmp_10:
                    | { readonly tag: 'Square'; readonly items: readonly [number] }
                    | {
                          [K in keyof T_2]: {
                              readonly tag: K;
                              readonly items: T_2[K] extends null
                                  ? readonly []
                                  : T_2[K] extends readonly unknown[]
                                    ? T_2[K]
                                    : never;
                          };
                      }[keyof T_2] = { tag: 'Square', items: [3] };
                let tmp_11: readonly [
                    number,
                    number,
                    (
                        | { readonly tag: 'Square'; readonly items: readonly [number] }
                        | {
                              [K in keyof T_2]: {
                                  readonly tag: K;
                                  readonly items: T_2[K] extends null
                                      ? readonly []
                                      : T_2[K] extends readonly unknown[]
                                        ? T_2[K]
                                        : never;
                              };
                          }[keyof T_2]
                    ),
                    number,
                ];
                {
                    side = tmp_10;

                    const tmp_12: Lens<
                        | { readonly tag: 'Square'; readonly items: readonly [number] }
                        | {
                              [K in keyof T_2]: {
                                  readonly tag: K;
                                  readonly items: T_2[K] extends null
                                      ? readonly []
                                      : T_2[K] extends readonly unknown[]
                                        ? T_2[K]
                                        : never;
                              };
                          }[keyof T_2],
                        | { readonly tag: 'Square'; readonly items: readonly [number] }
                        | {
                              [K in keyof T_2]: {
                                  readonly tag: K;
                                  readonly items: T_2[K] extends null
                                      ? readonly []
                                      : T_2[K] extends readonly unknown[]
                                        ? T_2[K]
                                        : never;
                              };
                          }[keyof T_2]
                    > = rt.project<
                        | { readonly tag: 'Square'; readonly items: readonly [number] }
                        | {
                              [K in keyof T_2]: {
                                  readonly tag: K;
                                  readonly items: T_2[K] extends null
                                      ? readonly []
                                      : T_2[K] extends readonly unknown[]
                                        ? T_2[K]
                                        : never;
                              };
                          }[keyof T_2],
                        | { readonly tag: 'Square'; readonly items: readonly [number] }
                        | {
                              [K in keyof T_2]: {
                                  readonly tag: K;
                                  readonly items: T_2[K] extends null
                                      ? readonly []
                                      : T_2[K] extends readonly unknown[]
                                        ? T_2[K]
                                        : never;
                              };
                          }[keyof T_2]
                    >(
                        rt.ref<unknown, unknown>(
                            () => side,
                            (v) => {
                                side = v;
                            },
                        ),
                        [],
                    );
                    (() => {
                        tmp_12.replace(
                            tmp_12.peek() as
                                | { readonly tag: 'Square'; readonly items: readonly [number] }
                                | {
                                      [K in keyof T_2]: {
                                          readonly tag: K;
                                          readonly items: T_2[K] extends null
                                              ? readonly []
                                              : T_2[K] extends readonly unknown[]
                                                ? T_2[K]
                                                : never;
                                      };
                                  }[keyof T_2] as unknown as
                                | { readonly tag: 'Square'; readonly items: readonly [number] }
                                | {
                                      [K in keyof T_2]: {
                                          readonly tag: K;
                                          readonly items: T_2[K] extends null
                                              ? readonly []
                                              : T_2[K] extends readonly unknown[]
                                                ? T_2[K]
                                                : never;
                                      };
                                  }[keyof T_2],
                        );
                        let result: null;
                        try {
                            result = double<T_2, unknown>(tmp_12);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            tmp_12.finish();
                            throw error;
                        }
                        tmp_12.finish();
                        return result;
                    })();
                    let tmp_13: readonly [
                        number,
                        number,
                        (
                            | { readonly tag: 'Square'; readonly items: readonly [number] }
                            | {
                                  [K in keyof T_2]: {
                                      readonly tag: K;
                                      readonly items: T_2[K] extends null
                                          ? readonly []
                                          : T_2[K] extends readonly unknown[]
                                            ? T_2[K]
                                            : never;
                                  };
                              }[keyof T_2]
                        ),
                        number,
                    ];
                    {
                        const tmp_14: Tree = leaf(1);
                        const tmp_15: Tree = leaf(2);
                        const tmp_16: Tree = leaf(3);
                        const tmp_17: Tree = { tag: 'Node', items: [tmp_15, tmp_16] };
                        const tmp_18: Tree = { tag: 'Node', items: [tmp_14, tmp_17] };
                        let tmp_19: readonly [
                            number,
                            number,
                            (
                                | { readonly tag: 'Square'; readonly items: readonly [number] }
                                | {
                                      [K in keyof T_2]: {
                                          readonly tag: K;
                                          readonly items: T_2[K] extends null
                                              ? readonly []
                                              : T_2[K] extends readonly unknown[]
                                                ? T_2[K]
                                                : never;
                                      };
                                  }[keyof T_2]
                            ),
                            number,
                        ];
                        {
                            const tmp_20:
                                | { readonly tag: 'Square'; readonly items: readonly [number] }
                                | {
                                      [K in keyof T_2]: {
                                          readonly tag: K;
                                          readonly items: T_2[K] extends null
                                              ? readonly []
                                              : T_2[K] extends readonly unknown[]
                                                ? T_2[K]
                                                : never;
                                      };
                                  }[keyof T_2] = (() => {
                                const value = side as
                                    | { readonly tag: 'Square'; readonly items: readonly [number] }
                                    | {
                                          [K in keyof T_2]: {
                                              readonly tag: K;
                                              readonly items: T_2[K] extends null
                                                  ? readonly []
                                                  : T_2[K] extends readonly unknown[]
                                                    ? T_2[K]
                                                    : never;
                                          };
                                      }[keyof T_2];
                                side = EMPTY;
                                return value;
                            })();
                            const tmp_21 = total(tmp_18);
                            const tmp_22: readonly [
                                number,
                                number,
                                (
                                    | { readonly tag: 'Square'; readonly items: readonly [number] }
                                    | {
                                          [K in keyof T_2]: {
                                              readonly tag: K;
                                              readonly items: T_2[K] extends null
                                                  ? readonly []
                                                  : T_2[K] extends readonly unknown[]
                                                    ? T_2[K]
                                                    : never;
                                          };
                                      }[keyof T_2]
                                ),
                                number,
                            ] = [tmp_3, tmp_8, tmp_20, tmp_21];
                            tmp_19 = tmp_22;
                        }
                        tmp_13 = tmp_19;
                    }
                    tmp_11 = tmp_13;
                }
                tmp_9 = tmp_11;
            }
            tmp_4 = tmp_9;
        }
        const tmp_23:
            | {
                  readonly tag: 'Completed';
                  readonly items: readonly [
                      readonly [
                          number,
                          number,
                          (
                              | { readonly tag: 'Square'; readonly items: readonly [number] }
                              | {
                                    [K in keyof T_2]: {
                                        readonly tag: K;
                                        readonly items: T_2[K] extends null
                                            ? readonly []
                                            : T_2[K] extends readonly unknown[]
                                              ? T_2[K]
                                              : never;
                                    };
                                }[keyof T_2]
                          ),
                          number,
                      ],
                  ];
              }
            | { readonly tag: 'Failed'; readonly items: readonly [never] }
            | {
                  [K in keyof T_3]: {
                      readonly tag: K;
                      readonly items: T_3[K] extends null
                          ? readonly []
                          : T_3[K] extends readonly unknown[]
                            ? T_3[K]
                            : never;
                  };
              }[keyof T_3] = { tag: 'Completed', items: [tmp_4] };
        return tmp_23;
    } catch (error) {
        const tmp_24: never = caughtValue<never>(error);
        {
            const matched: never = tmp_24 as never;
            error_2 = matched;
            const tmp_25: never = (() => {
                const value = error_2 as never;
                error_2 = EMPTY;
                return value;
            })();
            const tmp_26:
                | {
                      readonly tag: 'Completed';
                      readonly items: readonly [
                          readonly [
                              number,
                              number,
                              (
                                  | { readonly tag: 'Square'; readonly items: readonly [number] }
                                  | {
                                        [K in keyof T_2]: {
                                            readonly tag: K;
                                            readonly items: T_2[K] extends null
                                                ? readonly []
                                                : T_2[K] extends readonly unknown[]
                                                  ? T_2[K]
                                                  : never;
                                        };
                                    }[keyof T_2]
                              ),
                              number,
                          ],
                      ];
                  }
                | { readonly tag: 'Failed'; readonly items: readonly [never] }
                | {
                      [K in keyof T_3]: {
                          readonly tag: K;
                          readonly items: T_3[K] extends null
                              ? readonly []
                              : T_3[K] extends readonly unknown[]
                                ? T_3[K]
                                : never;
                      };
                  }[keyof T_3] = { tag: 'Failed', items: [tmp_25] };
            return tmp_26;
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
