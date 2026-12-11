import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarTrap, LaminarThrow, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

type _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree =
    | { readonly tag: 'Leaf'; readonly items: readonly [number] }
    | {
          readonly tag: 'Node';
          readonly items: readonly [
              _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree,
              _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree,
          ];
      };
type ErrorRow1 =
    | { readonly tag: 'Circle'; readonly items: readonly [number] }
    | { readonly tag: 'Square'; readonly items: readonly [number] };
type ErrorRow2<T, U> =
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
type ErrorRow3<T> = {
    [K in keyof T]: {
        readonly tag: K;
        readonly items: T[K] extends null
            ? readonly []
            : T[K] extends readonly unknown[]
              ? T[K]
              : never;
    };
}[keyof T];
type ErrorRow4<T> =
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
type ErrorRow5<T> =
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
type ErrorRow6 =
    | { readonly tag: 'Circle'; readonly items: readonly [number] }
    | { readonly tag: 'Rect'; readonly items: readonly [number, number] }
    | { readonly tag: 'Square'; readonly items: readonly [number] };
type ErrorRow7<T, U> =
    | {
          readonly tag: 'Completed';
          readonly items: readonly [readonly [number, number, ErrorRow5<T>, number]];
      }
    | { readonly tag: 'Failed'; readonly items: readonly [never] }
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
type T_2 = unknown;
type T_3 = unknown;
const rt = createRuntime({ debug: false });
function area(shape: ErrorRow1): number {
    let r: unknown;
    let w: unknown;
    {
        const matched: ErrorRow1 = shape as ErrorRow1;
        switch (matched['tag']) {
            case 'Circle': {
                r = matched.items[0];

                const tmp = rt.scalarRead<number>(r);
                const tmp_2 = checkedInt(3 * tmp);
                const tmp_3: number = (() => {
                    const value = r as number;
                    r = EMPTY;
                    return value;
                })();
                return checkedInt(tmp_2 * tmp_3);
            }
            case 'Square': {
                w = matched.items[0];

                const tmp_5 = rt.scalarRead<number>(w);
                const tmp_6: number = (() => {
                    const value = w as number;
                    w = EMPTY;
                    return value;
                })();
                return checkedInt(tmp_5 * tmp_6);
            }
        }
    }
}
function rectOr<T, U, V, W>(
    num_T: Num<T>,
    shape: ErrorRow2<T, U>,
    other: (a0: ErrorRow3<U>) => T,
): T {
    let w: unknown;
    let h: unknown;
    let rest: unknown;
    {
        const matched: ErrorRow2<T, U> = shape as ErrorRow2<T, U>;
        if (matched.tag === 'Rect' && true && true) {
            w = matched.items[0];
            h = matched.items[1];

            const tmp: T = (() => {
                const value = w as T;
                w = EMPTY;
                return value;
            })();
            const tmp_2: T = (() => {
                const value = h as T;
                h = EMPTY;
                return value;
            })();
            const tmp_3: T = num_T.binary('*', tmp, tmp_2);
            return tmp_3;
        } else {
            rest = matched;

            const tmp_4: ErrorRow3<U> = (() => {
                const value = rest as ErrorRow3<U>;
                rest = EMPTY;
                return value;
            })();
            const tmp_5: T = other(tmp_4);
            return tmp_5;
        }
    }
}
function grow<T>(shape: ErrorRow4<T>): ErrorRow4<T> {
    let r: unknown;
    let other: unknown;
    {
        const matched: ErrorRow4<T> = shape as ErrorRow4<T>;
        if (matched.tag === 'Circle' && true) {
            r = matched.items[0];

            const tmp: number = (() => {
                const value = r as number;
                r = EMPTY;
                return value;
            })();
            const tmp_2 = checkedInt(tmp + 1);
            const tmp_3: ErrorRow4<T> = { tag: 'Circle', items: [tmp_2] };
            return tmp_3;
        } else {
            other = matched;

            const tmp_4: ErrorRow4<T> = (() => {
                const value = other as ErrorRow4<T>;
                other = EMPTY;
                return value;
            })();
            return tmp_4;
        }
    }
}
function double<T, U>(shape: Lens<ErrorRow5<T>, ErrorRow5<T>>): null {
    const tmp: Lens<ErrorRow5<T>, ErrorRow5<T>> = rt.borrow<ErrorRow5<T>, ErrorRow5<T>>(shape, []);
    const tmp_2 = tmp;

    const tmp_3: Lens<ErrorRow5<T>, ErrorRow5<T>> = rt.borrow<ErrorRow5<T>, ErrorRow5<T>>(
        shape,
        [],
    );
    {
        const matched: ErrorRow5<T> = rt.read(tmp_3) as ErrorRow5<T>;
        if (matched.tag === 'Square' && true) {
            let w: number | Empty = matched.items[0] as number;
            const tmp_4 = () => {
                tmp_3.replace(
                    markReported(
                        { tag: 'Square', items: [w as number] },
                        undefined,
                    ) as unknown as never,
                );
                tmp_3.finish();
            };
            const tmp_5 = rt.scalarRead<number>(w);
            const tmp_6 = checkedInt(tmp_5 * 2);
            w = rt.setPath(w, [], tmp_6) as number | Empty;
            tmp_4();
            tmp_2.finish();
            return null;
        } else {
            let tmp_7: ErrorRow5<T> | Empty = matched as ErrorRow5<T>;
            const tmp_8 = () => {
                tmp_3.replace(tmp_7 as ErrorRow5<T> as unknown as never);
                tmp_3.finish();
            };
            tmp_8();
            tmp_2.finish();
            return null;
        }
    }
}
function total(
    tree: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree,
): number {
    let n: unknown;
    let l: unknown;
    let r: unknown;
    {
        const matched: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree =
            tree as _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree;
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

                const tmp_2: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree =
                    (() => {
                        const value =
                            l as _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree;
                        l = EMPTY;
                        return value;
                    })();
                const tmp_3 = total(tmp_2);
                const tmp_4: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree =
                    (() => {
                        const value =
                            r as _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree;
                        r = EMPTY;
                        return value;
                    })();
                return checkedInt(tmp_3 + total(tmp_4));
            }
        }
    }
}
function leaf(
    n: number,
): _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree {
    const tmp: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree =
        { tag: 'Leaf', items: [n] };
    return tmp;
}

function program(): ErrorRow7<T_2, T_3> {
    let side: unknown;
    let error_2: unknown;
    try {
        const tmp: (a0: ErrorRow6, a1: (a0: ErrorRow1) => number) => number = (
            (dict0: Num<number>) => (a0: ErrorRow6, a1: (a0: ErrorRow1) => number) =>
                rectOr<
                    number,
                    { readonly Circle: readonly [number]; readonly Square: readonly [number] },
                    unknown,
                    {}
                >(dict0, a0, a1)
        )(numInt);
        const tmp_2: ErrorRow6 = { tag: 'Rect', items: [2, 5] };
        const tmp_3: number = tmp(tmp_2, area);
        let tmp_4: readonly [number, number, ErrorRow5<T_2>, number];
        {
            const tmp_5: (a0: ErrorRow6, a1: (a0: ErrorRow1) => number) => number = (
                (dict0: Num<number>) => (a0: ErrorRow6, a1: (a0: ErrorRow1) => number) =>
                    rectOr<
                        number,
                        { readonly Circle: readonly [number]; readonly Square: readonly [number] },
                        unknown,
                        {}
                    >(dict0, a0, a1)
            )(numInt);
            const tmp_6: ErrorRow6 = { tag: 'Circle', items: [1] };
            const tmp_7: ErrorRow6 = grow<{
                readonly Rect: readonly [number, number];
                readonly Square: readonly [number];
            }>(tmp_6);
            const tmp_8: number = tmp_5(tmp_7, area);
            let tmp_9: readonly [number, number, ErrorRow5<T_2>, number];
            {
                const tmp_10: ErrorRow5<T_2> = { tag: 'Square', items: [3] };
                let tmp_11: readonly [number, number, ErrorRow5<T_2>, number];
                {
                    side = tmp_10;

                    const tmp_12: Lens<ErrorRow5<T_2>, ErrorRow5<T_2>> = rt.ref<
                        ErrorRow5<T_2>,
                        ErrorRow5<T_2>
                    >(
                        () => side as ErrorRow5<T_2> | Empty,
                        (v) => {
                            side = v;
                        },
                    );
                    (() => {
                        tmp_12.replace(
                            tmp_12.peek() as ErrorRow5<T_2> as unknown as ErrorRow5<T_2>,
                        );
                        return double<T_2, unknown>(tmp_12);
                    })();
                    let tmp_13: readonly [number, number, ErrorRow5<T_2>, number];
                    {
                        const tmp_14: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree =
                            leaf(1);
                        const tmp_15: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree =
                            leaf(2);
                        const tmp_16: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree =
                            leaf(3);
                        const tmp_17: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree =
                            { tag: 'Node', items: [tmp_15, tmp_16] };
                        const tmp_18: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fworktrees_u25_2Fno_u2d_builtin_u2d_effects_u2d_stages_u25_2Fexamples_u25_2Funions_u25_2Elm_u40_Tree =
                            { tag: 'Node', items: [tmp_14, tmp_17] };
                        let tmp_19: readonly [number, number, ErrorRow5<T_2>, number];
                        {
                            const tmp_20: ErrorRow5<T_2> = (() => {
                                const value = side as ErrorRow5<T_2>;
                                side = EMPTY;
                                return value;
                            })();
                            const tmp_21 = total(tmp_18);
                            const tmp_22: readonly [number, number, ErrorRow5<T_2>, number] = [
                                tmp_3,
                                tmp_8,
                                tmp_20,
                                tmp_21,
                            ];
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
        const tmp_23: ErrorRow7<T_2, T_3> = { tag: 'Completed', items: [tmp_4] };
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
            const tmp_26: ErrorRow7<T_2, T_3> = { tag: 'Failed', items: [tmp_25] };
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
