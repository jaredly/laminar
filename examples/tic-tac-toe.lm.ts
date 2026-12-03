import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarTrap, LaminarThrow, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

type List<T> =
    | { readonly tag: 'nil'; readonly items: readonly [] }
    | { readonly tag: 'cons'; readonly items: readonly [T, List<T>] };
type Option<T> =
    | { readonly tag: 'Some'; readonly items: readonly [T] }
    | { readonly tag: 'None'; readonly items: readonly [] };
type T_2 = unknown;
const rt = createRuntime({ debug: false });
function _kw_symbol(
    c:
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] },
): string {
    let c_2: unknown;
    c_2 = c;
    const tmp: Lens<
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] },
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] }
    > = rt.ref<
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] },
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] }
    >(
        () =>
            c_2 as
                | (
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                      | { readonly tag: 'O'; readonly items: readonly [] }
                      | { readonly tag: 'X'; readonly items: readonly [] }
                  )
                | Empty,
        (v) => {
            c_2 = v;
        },
    );
    const tmp_2: (
        a0: Lens<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] },
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
    ) =>
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] } = (
        a0: Lens<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] },
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
    ):
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] } => rt.copy(rt.read(a0));
    const tmp_3:
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
        tmp.replace(
            tmp.peek() as
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] } as unknown as
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] },
        );
        return tmp_2(tmp);
    })();
    {
        const matched:
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] } = tmp_3 as
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] };
        switch (matched['tag']) {
            case 'Empty': {
                const tmp_4: string = '.';
                return tmp_4;
            }
            case 'X': {
                const tmp_5: string = 'X';
                return tmp_5;
            }
            case 'O': {
                const tmp_6: string = 'O';
                return tmp_6;
            }
        }
    }
}
function slot(
    sq:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
): number {
    let sq_2: unknown;
    sq_2 = sq;
    const tmp: Lens<
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] }
    > = rt.ref<
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] }
    >(
        () =>
            sq_2 as
                | (
                      | { readonly tag: 'C0'; readonly items: readonly [] }
                      | { readonly tag: 'C1'; readonly items: readonly [] }
                      | { readonly tag: 'C2'; readonly items: readonly [] }
                      | { readonly tag: 'C3'; readonly items: readonly [] }
                      | { readonly tag: 'C4'; readonly items: readonly [] }
                      | { readonly tag: 'C5'; readonly items: readonly [] }
                      | { readonly tag: 'C6'; readonly items: readonly [] }
                      | { readonly tag: 'C7'; readonly items: readonly [] }
                      | { readonly tag: 'C8'; readonly items: readonly [] }
                  )
                | Empty,
        (v) => {
            sq_2 = v;
        },
    );
    const tmp_2: (
        a0: Lens<
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] },
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        >,
    ) =>
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = (
        a0: Lens<
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] },
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        >,
    ):
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } => rt.copy(rt.read(a0));
    const tmp_3:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
        tmp.replace(
            tmp.peek() as
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] } as unknown as
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] },
        );
        return tmp_2(tmp);
    })();
    {
        const matched:
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] } = tmp_3 as
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] };
        switch (matched['tag']) {
            case 'C0': {
                return 0;
            }
            case 'C1': {
                return 1;
            }
            case 'C2': {
                return 2;
            }
            case 'C3': {
                return 3;
            }
            case 'C4': {
                return 4;
            }
            case 'C5': {
                return 5;
            }
            case 'C6': {
                return 6;
            }
            case 'C7': {
                return 7;
            }
            case 'C8': {
                return 8;
            }
        }
    }
}
function cellAt<T, U>(
    sq:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
    board: Lens<Vector<T>, Vector<T>>,
): T {
    let sq_2: unknown;
    sq_2 = sq;
    const tmp: Lens<Vector<T>, Vector<T>> = rt.borrow<Vector<T>, Vector<T>>(board, []);
    const tmp_2: (a0: number, a1: Lens<Vector<T>, Vector<T>>) => Lens<T, T> = (
        a0: number,
        a1: Lens<Vector<T>, Vector<T>>,
    ): Lens<T, T> => rt.element(a0, a1, false);
    const tmp_3: Lens<
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] }
    > = rt.ref<
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] }
    >(
        () =>
            sq_2 as
                | (
                      | { readonly tag: 'C0'; readonly items: readonly [] }
                      | { readonly tag: 'C1'; readonly items: readonly [] }
                      | { readonly tag: 'C2'; readonly items: readonly [] }
                      | { readonly tag: 'C3'; readonly items: readonly [] }
                      | { readonly tag: 'C4'; readonly items: readonly [] }
                      | { readonly tag: 'C5'; readonly items: readonly [] }
                      | { readonly tag: 'C6'; readonly items: readonly [] }
                      | { readonly tag: 'C7'; readonly items: readonly [] }
                      | { readonly tag: 'C8'; readonly items: readonly [] }
                  )
                | Empty,
        (v) => {
            sq_2 = v;
        },
    );
    const tmp_4: (
        a0: Lens<
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] },
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        >,
    ) =>
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = (
        a0: Lens<
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] },
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        >,
    ):
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } => rt.copy(rt.read(a0));
    const tmp_5:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
        tmp_3.replace(
            tmp_3.peek() as
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] } as unknown as
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] },
        );
        return tmp_4(tmp_3);
    })();
    const tmp_6 = slot(tmp_5);
    const tmp_7: Lens<T, T> = (() => {
        tmp.replace(tmp.peek() as Vector<T> as unknown as Vector<T>);
        let result: Lens<T, T>;
        try {
            result = tmp_2(tmp_6, tmp);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp.finish();
        });
    })();
    const tmp_8: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T => rt.copy(rt.read(a0));
    const tmp_9: T = (() => {
        tmp_7.replace(tmp_7.peek() as T as unknown as T);
        let result: T;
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
    return tmp_9;
}
function row<T>(
    a:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
    b:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
    c:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
    board: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    >,
): string {
    let a_2: unknown;
    let b_2: unknown;
    let c_2: unknown;
    a_2 = a;
    b_2 = b;
    c_2 = c;
    const tmp: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    > = rt.borrow<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    >(board, []);
    const tmp_2: Lens<
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] }
    > = rt.ref<
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] }
    >(
        () =>
            a_2 as
                | (
                      | { readonly tag: 'C0'; readonly items: readonly [] }
                      | { readonly tag: 'C1'; readonly items: readonly [] }
                      | { readonly tag: 'C2'; readonly items: readonly [] }
                      | { readonly tag: 'C3'; readonly items: readonly [] }
                      | { readonly tag: 'C4'; readonly items: readonly [] }
                      | { readonly tag: 'C5'; readonly items: readonly [] }
                      | { readonly tag: 'C6'; readonly items: readonly [] }
                      | { readonly tag: 'C7'; readonly items: readonly [] }
                      | { readonly tag: 'C8'; readonly items: readonly [] }
                  )
                | Empty,
        (v) => {
            a_2 = v;
        },
    );
    const tmp_3: (
        a0: Lens<
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] },
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        >,
    ) =>
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = (
        a0: Lens<
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] },
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        >,
    ):
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } => rt.copy(rt.read(a0));
    const tmp_4:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
        tmp_2.replace(
            tmp_2.peek() as
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] } as unknown as
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] },
        );
        return tmp_3(tmp_2);
    })();
    const tmp_5:
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
        tmp.replace(
            tmp.peek() as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            > as unknown as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >,
        );
        let result:
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] };
        try {
            result = cellAt<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] },
                T
            >(tmp_4, tmp);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(_kw_symbol);
            throw error;
        }
        return result;
    })();
    const tmp_6 = _kw_symbol(tmp_5);
    const tmp_7: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    > = rt.borrow<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    >(board, []);
    const tmp_8: Lens<
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] }
    > = rt.ref<
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] }
    >(
        () =>
            b_2 as
                | (
                      | { readonly tag: 'C0'; readonly items: readonly [] }
                      | { readonly tag: 'C1'; readonly items: readonly [] }
                      | { readonly tag: 'C2'; readonly items: readonly [] }
                      | { readonly tag: 'C3'; readonly items: readonly [] }
                      | { readonly tag: 'C4'; readonly items: readonly [] }
                      | { readonly tag: 'C5'; readonly items: readonly [] }
                      | { readonly tag: 'C6'; readonly items: readonly [] }
                      | { readonly tag: 'C7'; readonly items: readonly [] }
                      | { readonly tag: 'C8'; readonly items: readonly [] }
                  )
                | Empty,
        (v) => {
            b_2 = v;
        },
    );
    const tmp_9: (
        a0: Lens<
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] },
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        >,
    ) =>
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = (
        a0: Lens<
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] },
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        >,
    ):
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } => rt.copy(rt.read(a0));
    const tmp_10:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
        tmp_8.replace(
            tmp_8.peek() as
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] } as unknown as
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] },
        );
        return tmp_9(tmp_8);
    })();
    const tmp_11:
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
        tmp_7.replace(
            tmp_7.peek() as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            > as unknown as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >,
        );
        let result:
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] };
        try {
            result = cellAt<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] },
                T
            >(tmp_10, tmp_7);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(_kw_symbol);
            rt.dispose(tmp_6);
            throw error;
        }
        return result;
    })();
    const tmp_12 = _kw_symbol(tmp_11);
    const tmp_13: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    > = rt.borrow<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    >(board, []);
    const tmp_14: Lens<
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] }
    > = rt.ref<
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] }
    >(
        () =>
            c_2 as
                | (
                      | { readonly tag: 'C0'; readonly items: readonly [] }
                      | { readonly tag: 'C1'; readonly items: readonly [] }
                      | { readonly tag: 'C2'; readonly items: readonly [] }
                      | { readonly tag: 'C3'; readonly items: readonly [] }
                      | { readonly tag: 'C4'; readonly items: readonly [] }
                      | { readonly tag: 'C5'; readonly items: readonly [] }
                      | { readonly tag: 'C6'; readonly items: readonly [] }
                      | { readonly tag: 'C7'; readonly items: readonly [] }
                      | { readonly tag: 'C8'; readonly items: readonly [] }
                  )
                | Empty,
        (v) => {
            c_2 = v;
        },
    );
    const tmp_15: (
        a0: Lens<
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] },
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        >,
    ) =>
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = (
        a0: Lens<
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] },
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        >,
    ):
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } => rt.copy(rt.read(a0));
    const tmp_16:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
        tmp_14.replace(
            tmp_14.peek() as
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] } as unknown as
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] },
        );
        return tmp_15(tmp_14);
    })();
    const tmp_17:
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
        tmp_13.replace(
            tmp_13.peek() as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            > as unknown as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >,
        );
        let result:
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] };
        try {
            result = cellAt<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] },
                T
            >(tmp_16, tmp_13);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(_kw_symbol);
            rt.dispose(tmp_12);
            rt.dispose(tmp_6);
            throw error;
        }
        return result;
    })();
    const tmp_18 = _kw_symbol(tmp_17);
    const tmp_19: string =
        '' + scalarDisplay(tmp_6) + ' ' + scalarDisplay(tmp_12) + ' ' + scalarDisplay(tmp_18) + '';
    return tmp_19;
}
function render<T>(
    board: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    >,
): null {
    const tmp: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
    const tmp_2: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    > = rt.borrow<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    >(board, []);
    const tmp_3:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C0', items: [] };
    const tmp_4:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C1', items: [] };
    const tmp_5:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C2', items: [] };
    const tmp_6: string = (() => {
        tmp_2.replace(
            tmp_2.peek() as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            > as unknown as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >,
        );
        let result: string;
        try {
            result = row<T>(tmp_3, tmp_4, tmp_5, tmp_2);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(tmp);
            throw error;
        }
        return result;
    })();
    tmp(tmp_6);
    const tmp_7: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
    const tmp_8: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    > = rt.borrow<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    >(board, []);
    const tmp_9:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C3', items: [] };
    const tmp_10:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C4', items: [] };
    const tmp_11:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C5', items: [] };
    const tmp_12: string = (() => {
        tmp_8.replace(
            tmp_8.peek() as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            > as unknown as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >,
        );
        let result: string;
        try {
            result = row<T>(tmp_9, tmp_10, tmp_11, tmp_8);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(tmp_7);
            throw error;
        }
        return result;
    })();
    tmp_7(tmp_12);
    const tmp_13: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
    const tmp_14: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    > = rt.borrow<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    >(board, []);
    const tmp_15:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C6', items: [] };
    const tmp_16:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C7', items: [] };
    const tmp_17:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C8', items: [] };
    const tmp_18: string = (() => {
        tmp_14.replace(
            tmp_14.peek() as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            > as unknown as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >,
        );
        let result: string;
        try {
            result = row<T>(tmp_15, tmp_16, tmp_17, tmp_14);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            rt.dispose(tmp_13);
            throw error;
        }
        return result;
    })();
    const tmp_19: null = tmp_13(tmp_18);
    return tmp_19;
}
function lineOwner<T, U>(
    a:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
    b:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
    c:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
    board: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        >
    >,
):
    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
    let a_2: unknown;
    let b_2: unknown;
    let c_2: unknown;
    let first: unknown;
    a_2 = a;
    b_2 = b;
    c_2 = c;
    const tmp: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        >
    > = rt.borrow<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        >
    >(board, []);
    const tmp_2: Lens<
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] }
    > = rt.ref<
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] },
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] }
    >(
        () =>
            a_2 as
                | (
                      | { readonly tag: 'C0'; readonly items: readonly [] }
                      | { readonly tag: 'C1'; readonly items: readonly [] }
                      | { readonly tag: 'C2'; readonly items: readonly [] }
                      | { readonly tag: 'C3'; readonly items: readonly [] }
                      | { readonly tag: 'C4'; readonly items: readonly [] }
                      | { readonly tag: 'C5'; readonly items: readonly [] }
                      | { readonly tag: 'C6'; readonly items: readonly [] }
                      | { readonly tag: 'C7'; readonly items: readonly [] }
                      | { readonly tag: 'C8'; readonly items: readonly [] }
                  )
                | Empty,
        (v) => {
            a_2 = v;
        },
    );
    const tmp_3: (
        a0: Lens<
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] },
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        >,
    ) =>
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = (
        a0: Lens<
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] },
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        >,
    ):
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } => rt.copy(rt.read(a0));
    const tmp_4:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
        tmp_2.replace(
            tmp_2.peek() as
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] } as unknown as
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] },
        );
        return tmp_3(tmp_2);
    })();
    const tmp_5:
        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        tmp.replace(
            tmp.peek() as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            > as unknown as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        );
        let result:
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        try {
            result = cellAt<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                U
            >(tmp_4, tmp);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    first = tmp_5;

    const tmp_6: Lens<
        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
    > = rt.ref<
        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
    >(
        () =>
            first as
                | (
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                  )
                | Empty,
        (v) => {
            first = v;
        },
    );
    const tmp_7: (
        a0: Lens<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
    ) =>
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T] = (
        a0: Lens<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
    ):
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T] => rt.copy(rt.read(a0));
    const tmp_8:
        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        tmp_6.replace(
            tmp_6.peek() as
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] as unknown as
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        return tmp_7(tmp_6);
    })();
    const tmp_9:
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T] = { tag: 'Empty', items: [] };
    const tmp_10: boolean = !scalarEqual(tmp_8, tmp_9);
    let tmp_11: boolean;
    {
        const matched: boolean = tmp_10 as boolean;
        if (matched) {
            const tmp_12: (
                a0:
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                a1:
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            ) => boolean = (
                a0:
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                a1:
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            ): boolean => scalarEqual(a0, a1);
            const tmp_13: Lens<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            > = rt.ref<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            >(
                () =>
                    first as
                        | (
                              | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                          )
                        | Empty,
                (v) => {
                    first = v;
                },
            );
            const tmp_14: (
                a0: Lens<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            ) =>
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = (
                a0: Lens<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            ):
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] => rt.copy(rt.read(a0));
            const tmp_15:
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                tmp_13.replace(
                    tmp_13.peek() as
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | {
                              [K in keyof T]: {
                                  readonly tag: K;
                                  readonly items: T[K] extends null
                                      ? readonly []
                                      : T[K] extends readonly unknown[]
                                        ? T[K]
                                        : never;
                              };
                          }[keyof T] as unknown as
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                return tmp_14(tmp_13);
            })();
            const tmp_16: Lens<
                Vector<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                Vector<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                >
            > = rt.borrow<
                Vector<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                Vector<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                >
            >(board, []);
            const tmp_17: Lens<
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] },
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            > = rt.ref<
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] },
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            >(
                () =>
                    b_2 as
                        | (
                              | { readonly tag: 'C0'; readonly items: readonly [] }
                              | { readonly tag: 'C1'; readonly items: readonly [] }
                              | { readonly tag: 'C2'; readonly items: readonly [] }
                              | { readonly tag: 'C3'; readonly items: readonly [] }
                              | { readonly tag: 'C4'; readonly items: readonly [] }
                              | { readonly tag: 'C5'; readonly items: readonly [] }
                              | { readonly tag: 'C6'; readonly items: readonly [] }
                              | { readonly tag: 'C7'; readonly items: readonly [] }
                              | { readonly tag: 'C8'; readonly items: readonly [] }
                          )
                        | Empty,
                (v) => {
                    b_2 = v;
                },
            );
            const tmp_18: (
                a0: Lens<
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] },
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                >,
            ) =>
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] } = (
                a0: Lens<
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] },
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                >,
            ):
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] } => rt.copy(rt.read(a0));
            const tmp_19:
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
                tmp_17.replace(
                    tmp_17.peek() as
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] } as unknown as
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] },
                );
                return tmp_18(tmp_17);
            })();
            const tmp_20:
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                tmp_16.replace(
                    tmp_16.peek() as Vector<
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                    > as unknown as Vector<
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                );
                let result:
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                try {
                    result = cellAt<
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                        U
                    >(tmp_19, tmp_16);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    rt.dispose(tmp_15);
                    rt.dispose(tmp_12);
                    throw error;
                }
                return result;
            })();
            const tmp_21: boolean = tmp_12(tmp_15, tmp_20);
            tmp_11 = tmp_21;
        } else {
            tmp_11 = false;
        }
    }
    let tmp_22: boolean;
    {
        const matched: boolean = tmp_11 as boolean;
        if (matched) {
            const tmp_23: (
                a0:
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                a1:
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            ) => boolean = (
                a0:
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                a1:
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            ): boolean => scalarEqual(a0, a1);
            const tmp_24: Lens<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            > = rt.ref<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            >(
                () =>
                    first as
                        | (
                              | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                          )
                        | Empty,
                (v) => {
                    first = v;
                },
            );
            const tmp_25: (
                a0: Lens<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            ) =>
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] = (
                a0: Lens<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            ):
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] => rt.copy(rt.read(a0));
            const tmp_26:
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                tmp_24.replace(
                    tmp_24.peek() as
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | {
                              [K in keyof T]: {
                                  readonly tag: K;
                                  readonly items: T[K] extends null
                                      ? readonly []
                                      : T[K] extends readonly unknown[]
                                        ? T[K]
                                        : never;
                              };
                          }[keyof T] as unknown as
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                return tmp_25(tmp_24);
            })();
            const tmp_27: Lens<
                Vector<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                Vector<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                >
            > = rt.borrow<
                Vector<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                Vector<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                >
            >(board, []);
            const tmp_28: Lens<
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] },
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            > = rt.ref<
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] },
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            >(
                () =>
                    c_2 as
                        | (
                              | { readonly tag: 'C0'; readonly items: readonly [] }
                              | { readonly tag: 'C1'; readonly items: readonly [] }
                              | { readonly tag: 'C2'; readonly items: readonly [] }
                              | { readonly tag: 'C3'; readonly items: readonly [] }
                              | { readonly tag: 'C4'; readonly items: readonly [] }
                              | { readonly tag: 'C5'; readonly items: readonly [] }
                              | { readonly tag: 'C6'; readonly items: readonly [] }
                              | { readonly tag: 'C7'; readonly items: readonly [] }
                              | { readonly tag: 'C8'; readonly items: readonly [] }
                          )
                        | Empty,
                (v) => {
                    c_2 = v;
                },
            );
            const tmp_29: (
                a0: Lens<
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] },
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                >,
            ) =>
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] } = (
                a0: Lens<
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] },
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                >,
            ):
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] } => rt.copy(rt.read(a0));
            const tmp_30:
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
                tmp_28.replace(
                    tmp_28.peek() as
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] } as unknown as
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] },
                );
                return tmp_29(tmp_28);
            })();
            const tmp_31:
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                tmp_27.replace(
                    tmp_27.peek() as Vector<
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                    > as unknown as Vector<
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                );
                let result:
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                try {
                    result = cellAt<
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                        U
                    >(tmp_30, tmp_27);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    rt.dispose(tmp_26);
                    rt.dispose(tmp_23);
                    throw error;
                }
                return result;
            })();
            const tmp_32: boolean = tmp_23(tmp_26, tmp_31);
            tmp_22 = tmp_32;
        } else {
            tmp_22 = false;
        }
    }
    if (tmp_22) {
        const tmp_33: Lens<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        > = rt.ref<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        >(
            () =>
                first as
                    | (
                          | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                      )
                    | Empty,
            (v) => {
                first = v;
            },
        );
        const tmp_34: (
            a0: Lens<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        ) =>
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | {
                  [K in keyof T]: {
                      readonly tag: K;
                      readonly items: T[K] extends null
                          ? readonly []
                          : T[K] extends readonly unknown[]
                            ? T[K]
                            : never;
                  };
              }[keyof T] = (
            a0: Lens<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        ):
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | {
                  [K in keyof T]: {
                      readonly tag: K;
                      readonly items: T[K] extends null
                          ? readonly []
                          : T[K] extends readonly unknown[]
                            ? T[K]
                            : never;
                  };
              }[keyof T] => rt.copy(rt.read(a0));
        const tmp_35:
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            tmp_33.replace(
                tmp_33.peek() as
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T] as unknown as
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            return tmp_34(tmp_33);
        })();
        return tmp_35;
    } else {
        const tmp_36:
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | {
                  [K in keyof T]: {
                      readonly tag: K;
                      readonly items: T[K] extends null
                          ? readonly []
                          : T[K] extends readonly unknown[]
                            ? T[K]
                            : never;
                  };
              }[keyof T] = { tag: 'Empty', items: [] };
        return tmp_36;
    }
}
function winnerIn<T, U>(
    lines: List<
        readonly [
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
        ]
    >,
    board: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        >
    >,
):
    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
    tail: while (true) {
        let lines_2: unknown;
        let board_2: unknown;
        let a: unknown;
        let b: unknown;
        let c: unknown;
        let rest: unknown;
        let owner: unknown;
        lines_2 = lines;
        board_2 = board;
        const tmp: Lens<
            List<
                readonly [
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                ]
            >,
            List<
                readonly [
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                ]
            >
        > = rt.ref<
            List<
                readonly [
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                ]
            >,
            List<
                readonly [
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                ]
            >
        >(
            () =>
                lines_2 as
                    | List<
                          readonly [
                              (
                                  | { readonly tag: 'C0'; readonly items: readonly [] }
                                  | { readonly tag: 'C1'; readonly items: readonly [] }
                                  | { readonly tag: 'C2'; readonly items: readonly [] }
                                  | { readonly tag: 'C3'; readonly items: readonly [] }
                                  | { readonly tag: 'C4'; readonly items: readonly [] }
                                  | { readonly tag: 'C5'; readonly items: readonly [] }
                                  | { readonly tag: 'C6'; readonly items: readonly [] }
                                  | { readonly tag: 'C7'; readonly items: readonly [] }
                                  | { readonly tag: 'C8'; readonly items: readonly [] }
                              ),
                              (
                                  | { readonly tag: 'C0'; readonly items: readonly [] }
                                  | { readonly tag: 'C1'; readonly items: readonly [] }
                                  | { readonly tag: 'C2'; readonly items: readonly [] }
                                  | { readonly tag: 'C3'; readonly items: readonly [] }
                                  | { readonly tag: 'C4'; readonly items: readonly [] }
                                  | { readonly tag: 'C5'; readonly items: readonly [] }
                                  | { readonly tag: 'C6'; readonly items: readonly [] }
                                  | { readonly tag: 'C7'; readonly items: readonly [] }
                                  | { readonly tag: 'C8'; readonly items: readonly [] }
                              ),
                              (
                                  | { readonly tag: 'C0'; readonly items: readonly [] }
                                  | { readonly tag: 'C1'; readonly items: readonly [] }
                                  | { readonly tag: 'C2'; readonly items: readonly [] }
                                  | { readonly tag: 'C3'; readonly items: readonly [] }
                                  | { readonly tag: 'C4'; readonly items: readonly [] }
                                  | { readonly tag: 'C5'; readonly items: readonly [] }
                                  | { readonly tag: 'C6'; readonly items: readonly [] }
                                  | { readonly tag: 'C7'; readonly items: readonly [] }
                                  | { readonly tag: 'C8'; readonly items: readonly [] }
                              ),
                          ]
                      >
                    | Empty,
            (v) => {
                lines_2 = v;
            },
        );
        const tmp_2: (
            a0: Lens<
                List<
                    readonly [
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                    ]
                >,
                List<
                    readonly [
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                    ]
                >
            >,
        ) => List<
            readonly [
                (
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                ),
                (
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                ),
                (
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                ),
            ]
        > = (
            a0: Lens<
                List<
                    readonly [
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                    ]
                >,
                List<
                    readonly [
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                    ]
                >
            >,
        ): List<
            readonly [
                (
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                ),
                (
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                ),
                (
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                ),
            ]
        > => rt.copy(rt.read(a0));
        const tmp_3: List<
            readonly [
                (
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                ),
                (
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                ),
                (
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                ),
            ]
        > = (() => {
            tmp.replace(
                tmp.peek() as List<
                    readonly [
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                    ]
                > as unknown as List<
                    readonly [
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                        (
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        ),
                    ]
                >,
            );
            return tmp_2(tmp);
        })();
        {
            const matched: List<
                readonly [
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                ]
            > = tmp_3 as List<
                readonly [
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                    (
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    ),
                ]
            >;
            switch (matched['tag']) {
                case 'nil': {
                    const tmp_4:
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | {
                              [K in keyof T]: {
                                  readonly tag: K;
                                  readonly items: T[K] extends null
                                      ? readonly []
                                      : T[K] extends readonly unknown[]
                                        ? T[K]
                                        : never;
                              };
                          }[keyof T] = { tag: 'Empty', items: [] };
                    return tmp_4;
                }
                case 'cons': {
                    a = matched.items[0][0];
                    b = matched.items[0][1];
                    c = matched.items[0][2];
                    rest = matched.items[1];
                    const tmp_5: Lens<
                        Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                        Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                        >
                    > = rt.borrow<
                        Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                        Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                        >
                    >(board_2 as Lens<unknown, unknown>, []);
                    const tmp_6: Lens<
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] },
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    > = rt.ref<
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] },
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    >(
                        () =>
                            a as
                                | (
                                      | { readonly tag: 'C0'; readonly items: readonly [] }
                                      | { readonly tag: 'C1'; readonly items: readonly [] }
                                      | { readonly tag: 'C2'; readonly items: readonly [] }
                                      | { readonly tag: 'C3'; readonly items: readonly [] }
                                      | { readonly tag: 'C4'; readonly items: readonly [] }
                                      | { readonly tag: 'C5'; readonly items: readonly [] }
                                      | { readonly tag: 'C6'; readonly items: readonly [] }
                                      | { readonly tag: 'C7'; readonly items: readonly [] }
                                      | { readonly tag: 'C8'; readonly items: readonly [] }
                                  )
                                | Empty,
                        (v) => {
                            a = v;
                        },
                    );
                    const tmp_7: (
                        a0: Lens<
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] },
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        >,
                    ) =>
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] } = (
                        a0: Lens<
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] },
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        >,
                    ):
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] } =>
                        rt.copy(rt.read(a0));
                    const tmp_8:
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
                        tmp_6.replace(
                            tmp_6.peek() as
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] } as unknown as
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] },
                        );
                        return tmp_7(tmp_6);
                    })();
                    const tmp_9: Lens<
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] },
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    > = rt.ref<
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] },
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    >(
                        () =>
                            b as
                                | (
                                      | { readonly tag: 'C0'; readonly items: readonly [] }
                                      | { readonly tag: 'C1'; readonly items: readonly [] }
                                      | { readonly tag: 'C2'; readonly items: readonly [] }
                                      | { readonly tag: 'C3'; readonly items: readonly [] }
                                      | { readonly tag: 'C4'; readonly items: readonly [] }
                                      | { readonly tag: 'C5'; readonly items: readonly [] }
                                      | { readonly tag: 'C6'; readonly items: readonly [] }
                                      | { readonly tag: 'C7'; readonly items: readonly [] }
                                      | { readonly tag: 'C8'; readonly items: readonly [] }
                                  )
                                | Empty,
                        (v) => {
                            b = v;
                        },
                    );
                    const tmp_10: (
                        a0: Lens<
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] },
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        >,
                    ) =>
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] } = (
                        a0: Lens<
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] },
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        >,
                    ):
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] } =>
                        rt.copy(rt.read(a0));
                    const tmp_11:
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
                        tmp_9.replace(
                            tmp_9.peek() as
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] } as unknown as
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] },
                        );
                        return tmp_10(tmp_9);
                    })();
                    const tmp_12: Lens<
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] },
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    > = rt.ref<
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] },
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    >(
                        () =>
                            c as
                                | (
                                      | { readonly tag: 'C0'; readonly items: readonly [] }
                                      | { readonly tag: 'C1'; readonly items: readonly [] }
                                      | { readonly tag: 'C2'; readonly items: readonly [] }
                                      | { readonly tag: 'C3'; readonly items: readonly [] }
                                      | { readonly tag: 'C4'; readonly items: readonly [] }
                                      | { readonly tag: 'C5'; readonly items: readonly [] }
                                      | { readonly tag: 'C6'; readonly items: readonly [] }
                                      | { readonly tag: 'C7'; readonly items: readonly [] }
                                      | { readonly tag: 'C8'; readonly items: readonly [] }
                                  )
                                | Empty,
                        (v) => {
                            c = v;
                        },
                    );
                    const tmp_13: (
                        a0: Lens<
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] },
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        >,
                    ) =>
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] } = (
                        a0: Lens<
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] },
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        >,
                    ):
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] } =>
                        rt.copy(rt.read(a0));
                    const tmp_14:
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
                        tmp_12.replace(
                            tmp_12.peek() as
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] } as unknown as
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] },
                        );
                        return tmp_13(tmp_12);
                    })();
                    const tmp_15:
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                        tmp_5.replace(
                            tmp_5.peek() as Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                            > as unknown as Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                        );
                        let result:
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                        try {
                            result = lineOwner<T, U>(tmp_8, tmp_11, tmp_14, tmp_5);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            throw error;
                        }
                        return result;
                    })();
                    {
                        const matched:
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | {
                                  [K in keyof T]: {
                                      readonly tag: K;
                                      readonly items: T[K] extends null
                                          ? readonly []
                                          : T[K] extends readonly unknown[]
                                            ? T[K]
                                            : never;
                                  };
                              }[keyof T] = tmp_15 as
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                        if (matched.tag === 'Empty' && true) {
                            const tmp_16: Lens<
                                Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                                Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                                >
                            > = rt.borrow<
                                Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                                Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                                >
                            >(board_2 as Lens<unknown, unknown>, []);
                            const tmp_17: Lens<
                                List<
                                    readonly [
                                        (
                                            | { readonly tag: 'C0'; readonly items: readonly [] }
                                            | { readonly tag: 'C1'; readonly items: readonly [] }
                                            | { readonly tag: 'C2'; readonly items: readonly [] }
                                            | { readonly tag: 'C3'; readonly items: readonly [] }
                                            | { readonly tag: 'C4'; readonly items: readonly [] }
                                            | { readonly tag: 'C5'; readonly items: readonly [] }
                                            | { readonly tag: 'C6'; readonly items: readonly [] }
                                            | { readonly tag: 'C7'; readonly items: readonly [] }
                                            | { readonly tag: 'C8'; readonly items: readonly [] }
                                        ),
                                        (
                                            | { readonly tag: 'C0'; readonly items: readonly [] }
                                            | { readonly tag: 'C1'; readonly items: readonly [] }
                                            | { readonly tag: 'C2'; readonly items: readonly [] }
                                            | { readonly tag: 'C3'; readonly items: readonly [] }
                                            | { readonly tag: 'C4'; readonly items: readonly [] }
                                            | { readonly tag: 'C5'; readonly items: readonly [] }
                                            | { readonly tag: 'C6'; readonly items: readonly [] }
                                            | { readonly tag: 'C7'; readonly items: readonly [] }
                                            | { readonly tag: 'C8'; readonly items: readonly [] }
                                        ),
                                        (
                                            | { readonly tag: 'C0'; readonly items: readonly [] }
                                            | { readonly tag: 'C1'; readonly items: readonly [] }
                                            | { readonly tag: 'C2'; readonly items: readonly [] }
                                            | { readonly tag: 'C3'; readonly items: readonly [] }
                                            | { readonly tag: 'C4'; readonly items: readonly [] }
                                            | { readonly tag: 'C5'; readonly items: readonly [] }
                                            | { readonly tag: 'C6'; readonly items: readonly [] }
                                            | { readonly tag: 'C7'; readonly items: readonly [] }
                                            | { readonly tag: 'C8'; readonly items: readonly [] }
                                        ),
                                    ]
                                >,
                                List<
                                    readonly [
                                        (
                                            | { readonly tag: 'C0'; readonly items: readonly [] }
                                            | { readonly tag: 'C1'; readonly items: readonly [] }
                                            | { readonly tag: 'C2'; readonly items: readonly [] }
                                            | { readonly tag: 'C3'; readonly items: readonly [] }
                                            | { readonly tag: 'C4'; readonly items: readonly [] }
                                            | { readonly tag: 'C5'; readonly items: readonly [] }
                                            | { readonly tag: 'C6'; readonly items: readonly [] }
                                            | { readonly tag: 'C7'; readonly items: readonly [] }
                                            | { readonly tag: 'C8'; readonly items: readonly [] }
                                        ),
                                        (
                                            | { readonly tag: 'C0'; readonly items: readonly [] }
                                            | { readonly tag: 'C1'; readonly items: readonly [] }
                                            | { readonly tag: 'C2'; readonly items: readonly [] }
                                            | { readonly tag: 'C3'; readonly items: readonly [] }
                                            | { readonly tag: 'C4'; readonly items: readonly [] }
                                            | { readonly tag: 'C5'; readonly items: readonly [] }
                                            | { readonly tag: 'C6'; readonly items: readonly [] }
                                            | { readonly tag: 'C7'; readonly items: readonly [] }
                                            | { readonly tag: 'C8'; readonly items: readonly [] }
                                        ),
                                        (
                                            | { readonly tag: 'C0'; readonly items: readonly [] }
                                            | { readonly tag: 'C1'; readonly items: readonly [] }
                                            | { readonly tag: 'C2'; readonly items: readonly [] }
                                            | { readonly tag: 'C3'; readonly items: readonly [] }
                                            | { readonly tag: 'C4'; readonly items: readonly [] }
                                            | { readonly tag: 'C5'; readonly items: readonly [] }
                                            | { readonly tag: 'C6'; readonly items: readonly [] }
                                            | { readonly tag: 'C7'; readonly items: readonly [] }
                                            | { readonly tag: 'C8'; readonly items: readonly [] }
                                        ),
                                    ]
                                >
                            > = rt.ref<
                                List<
                                    readonly [
                                        (
                                            | { readonly tag: 'C0'; readonly items: readonly [] }
                                            | { readonly tag: 'C1'; readonly items: readonly [] }
                                            | { readonly tag: 'C2'; readonly items: readonly [] }
                                            | { readonly tag: 'C3'; readonly items: readonly [] }
                                            | { readonly tag: 'C4'; readonly items: readonly [] }
                                            | { readonly tag: 'C5'; readonly items: readonly [] }
                                            | { readonly tag: 'C6'; readonly items: readonly [] }
                                            | { readonly tag: 'C7'; readonly items: readonly [] }
                                            | { readonly tag: 'C8'; readonly items: readonly [] }
                                        ),
                                        (
                                            | { readonly tag: 'C0'; readonly items: readonly [] }
                                            | { readonly tag: 'C1'; readonly items: readonly [] }
                                            | { readonly tag: 'C2'; readonly items: readonly [] }
                                            | { readonly tag: 'C3'; readonly items: readonly [] }
                                            | { readonly tag: 'C4'; readonly items: readonly [] }
                                            | { readonly tag: 'C5'; readonly items: readonly [] }
                                            | { readonly tag: 'C6'; readonly items: readonly [] }
                                            | { readonly tag: 'C7'; readonly items: readonly [] }
                                            | { readonly tag: 'C8'; readonly items: readonly [] }
                                        ),
                                        (
                                            | { readonly tag: 'C0'; readonly items: readonly [] }
                                            | { readonly tag: 'C1'; readonly items: readonly [] }
                                            | { readonly tag: 'C2'; readonly items: readonly [] }
                                            | { readonly tag: 'C3'; readonly items: readonly [] }
                                            | { readonly tag: 'C4'; readonly items: readonly [] }
                                            | { readonly tag: 'C5'; readonly items: readonly [] }
                                            | { readonly tag: 'C6'; readonly items: readonly [] }
                                            | { readonly tag: 'C7'; readonly items: readonly [] }
                                            | { readonly tag: 'C8'; readonly items: readonly [] }
                                        ),
                                    ]
                                >,
                                List<
                                    readonly [
                                        (
                                            | { readonly tag: 'C0'; readonly items: readonly [] }
                                            | { readonly tag: 'C1'; readonly items: readonly [] }
                                            | { readonly tag: 'C2'; readonly items: readonly [] }
                                            | { readonly tag: 'C3'; readonly items: readonly [] }
                                            | { readonly tag: 'C4'; readonly items: readonly [] }
                                            | { readonly tag: 'C5'; readonly items: readonly [] }
                                            | { readonly tag: 'C6'; readonly items: readonly [] }
                                            | { readonly tag: 'C7'; readonly items: readonly [] }
                                            | { readonly tag: 'C8'; readonly items: readonly [] }
                                        ),
                                        (
                                            | { readonly tag: 'C0'; readonly items: readonly [] }
                                            | { readonly tag: 'C1'; readonly items: readonly [] }
                                            | { readonly tag: 'C2'; readonly items: readonly [] }
                                            | { readonly tag: 'C3'; readonly items: readonly [] }
                                            | { readonly tag: 'C4'; readonly items: readonly [] }
                                            | { readonly tag: 'C5'; readonly items: readonly [] }
                                            | { readonly tag: 'C6'; readonly items: readonly [] }
                                            | { readonly tag: 'C7'; readonly items: readonly [] }
                                            | { readonly tag: 'C8'; readonly items: readonly [] }
                                        ),
                                        (
                                            | { readonly tag: 'C0'; readonly items: readonly [] }
                                            | { readonly tag: 'C1'; readonly items: readonly [] }
                                            | { readonly tag: 'C2'; readonly items: readonly [] }
                                            | { readonly tag: 'C3'; readonly items: readonly [] }
                                            | { readonly tag: 'C4'; readonly items: readonly [] }
                                            | { readonly tag: 'C5'; readonly items: readonly [] }
                                            | { readonly tag: 'C6'; readonly items: readonly [] }
                                            | { readonly tag: 'C7'; readonly items: readonly [] }
                                            | { readonly tag: 'C8'; readonly items: readonly [] }
                                        ),
                                    ]
                                >
                            >(
                                () =>
                                    rest as
                                        | List<
                                              readonly [
                                                  (
                                                      | {
                                                            readonly tag: 'C0';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C1';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C2';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C3';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C4';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C5';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C6';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C7';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C8';
                                                            readonly items: readonly [];
                                                        }
                                                  ),
                                                  (
                                                      | {
                                                            readonly tag: 'C0';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C1';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C2';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C3';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C4';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C5';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C6';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C7';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C8';
                                                            readonly items: readonly [];
                                                        }
                                                  ),
                                                  (
                                                      | {
                                                            readonly tag: 'C0';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C1';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C2';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C3';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C4';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C5';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C6';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C7';
                                                            readonly items: readonly [];
                                                        }
                                                      | {
                                                            readonly tag: 'C8';
                                                            readonly items: readonly [];
                                                        }
                                                  ),
                                              ]
                                          >
                                        | Empty,
                                (v) => {
                                    rest = v;
                                },
                            );
                            const tmp_18: (
                                a0: Lens<
                                    List<
                                        readonly [
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                        ]
                                    >,
                                    List<
                                        readonly [
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                        ]
                                    >
                                >,
                            ) => List<
                                readonly [
                                    (
                                        | { readonly tag: 'C0'; readonly items: readonly [] }
                                        | { readonly tag: 'C1'; readonly items: readonly [] }
                                        | { readonly tag: 'C2'; readonly items: readonly [] }
                                        | { readonly tag: 'C3'; readonly items: readonly [] }
                                        | { readonly tag: 'C4'; readonly items: readonly [] }
                                        | { readonly tag: 'C5'; readonly items: readonly [] }
                                        | { readonly tag: 'C6'; readonly items: readonly [] }
                                        | { readonly tag: 'C7'; readonly items: readonly [] }
                                        | { readonly tag: 'C8'; readonly items: readonly [] }
                                    ),
                                    (
                                        | { readonly tag: 'C0'; readonly items: readonly [] }
                                        | { readonly tag: 'C1'; readonly items: readonly [] }
                                        | { readonly tag: 'C2'; readonly items: readonly [] }
                                        | { readonly tag: 'C3'; readonly items: readonly [] }
                                        | { readonly tag: 'C4'; readonly items: readonly [] }
                                        | { readonly tag: 'C5'; readonly items: readonly [] }
                                        | { readonly tag: 'C6'; readonly items: readonly [] }
                                        | { readonly tag: 'C7'; readonly items: readonly [] }
                                        | { readonly tag: 'C8'; readonly items: readonly [] }
                                    ),
                                    (
                                        | { readonly tag: 'C0'; readonly items: readonly [] }
                                        | { readonly tag: 'C1'; readonly items: readonly [] }
                                        | { readonly tag: 'C2'; readonly items: readonly [] }
                                        | { readonly tag: 'C3'; readonly items: readonly [] }
                                        | { readonly tag: 'C4'; readonly items: readonly [] }
                                        | { readonly tag: 'C5'; readonly items: readonly [] }
                                        | { readonly tag: 'C6'; readonly items: readonly [] }
                                        | { readonly tag: 'C7'; readonly items: readonly [] }
                                        | { readonly tag: 'C8'; readonly items: readonly [] }
                                    ),
                                ]
                            > = (
                                a0: Lens<
                                    List<
                                        readonly [
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                        ]
                                    >,
                                    List<
                                        readonly [
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                        ]
                                    >
                                >,
                            ): List<
                                readonly [
                                    (
                                        | { readonly tag: 'C0'; readonly items: readonly [] }
                                        | { readonly tag: 'C1'; readonly items: readonly [] }
                                        | { readonly tag: 'C2'; readonly items: readonly [] }
                                        | { readonly tag: 'C3'; readonly items: readonly [] }
                                        | { readonly tag: 'C4'; readonly items: readonly [] }
                                        | { readonly tag: 'C5'; readonly items: readonly [] }
                                        | { readonly tag: 'C6'; readonly items: readonly [] }
                                        | { readonly tag: 'C7'; readonly items: readonly [] }
                                        | { readonly tag: 'C8'; readonly items: readonly [] }
                                    ),
                                    (
                                        | { readonly tag: 'C0'; readonly items: readonly [] }
                                        | { readonly tag: 'C1'; readonly items: readonly [] }
                                        | { readonly tag: 'C2'; readonly items: readonly [] }
                                        | { readonly tag: 'C3'; readonly items: readonly [] }
                                        | { readonly tag: 'C4'; readonly items: readonly [] }
                                        | { readonly tag: 'C5'; readonly items: readonly [] }
                                        | { readonly tag: 'C6'; readonly items: readonly [] }
                                        | { readonly tag: 'C7'; readonly items: readonly [] }
                                        | { readonly tag: 'C8'; readonly items: readonly [] }
                                    ),
                                    (
                                        | { readonly tag: 'C0'; readonly items: readonly [] }
                                        | { readonly tag: 'C1'; readonly items: readonly [] }
                                        | { readonly tag: 'C2'; readonly items: readonly [] }
                                        | { readonly tag: 'C3'; readonly items: readonly [] }
                                        | { readonly tag: 'C4'; readonly items: readonly [] }
                                        | { readonly tag: 'C5'; readonly items: readonly [] }
                                        | { readonly tag: 'C6'; readonly items: readonly [] }
                                        | { readonly tag: 'C7'; readonly items: readonly [] }
                                        | { readonly tag: 'C8'; readonly items: readonly [] }
                                    ),
                                ]
                            > => rt.copy(rt.read(a0));
                            const tmp_19: List<
                                readonly [
                                    (
                                        | { readonly tag: 'C0'; readonly items: readonly [] }
                                        | { readonly tag: 'C1'; readonly items: readonly [] }
                                        | { readonly tag: 'C2'; readonly items: readonly [] }
                                        | { readonly tag: 'C3'; readonly items: readonly [] }
                                        | { readonly tag: 'C4'; readonly items: readonly [] }
                                        | { readonly tag: 'C5'; readonly items: readonly [] }
                                        | { readonly tag: 'C6'; readonly items: readonly [] }
                                        | { readonly tag: 'C7'; readonly items: readonly [] }
                                        | { readonly tag: 'C8'; readonly items: readonly [] }
                                    ),
                                    (
                                        | { readonly tag: 'C0'; readonly items: readonly [] }
                                        | { readonly tag: 'C1'; readonly items: readonly [] }
                                        | { readonly tag: 'C2'; readonly items: readonly [] }
                                        | { readonly tag: 'C3'; readonly items: readonly [] }
                                        | { readonly tag: 'C4'; readonly items: readonly [] }
                                        | { readonly tag: 'C5'; readonly items: readonly [] }
                                        | { readonly tag: 'C6'; readonly items: readonly [] }
                                        | { readonly tag: 'C7'; readonly items: readonly [] }
                                        | { readonly tag: 'C8'; readonly items: readonly [] }
                                    ),
                                    (
                                        | { readonly tag: 'C0'; readonly items: readonly [] }
                                        | { readonly tag: 'C1'; readonly items: readonly [] }
                                        | { readonly tag: 'C2'; readonly items: readonly [] }
                                        | { readonly tag: 'C3'; readonly items: readonly [] }
                                        | { readonly tag: 'C4'; readonly items: readonly [] }
                                        | { readonly tag: 'C5'; readonly items: readonly [] }
                                        | { readonly tag: 'C6'; readonly items: readonly [] }
                                        | { readonly tag: 'C7'; readonly items: readonly [] }
                                        | { readonly tag: 'C8'; readonly items: readonly [] }
                                    ),
                                ]
                            > = (() => {
                                tmp_17.replace(
                                    tmp_17.peek() as List<
                                        readonly [
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                        ]
                                    > as unknown as List<
                                        readonly [
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                            (
                                                | {
                                                      readonly tag: 'C0';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C1';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C2';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C3';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C4';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C5';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C6';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C7';
                                                      readonly items: readonly [];
                                                  }
                                                | {
                                                      readonly tag: 'C8';
                                                      readonly items: readonly [];
                                                  }
                                            ),
                                        ]
                                    >,
                                );
                                return tmp_18(tmp_17);
                            })();
                            tmp_16.replace(
                                tmp_16.peek() as Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                                > as unknown as Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                            );
                            lines = tmp_19 as unknown as List<
                                readonly [
                                    (
                                        | { readonly tag: 'C0'; readonly items: readonly [] }
                                        | { readonly tag: 'C1'; readonly items: readonly [] }
                                        | { readonly tag: 'C2'; readonly items: readonly [] }
                                        | { readonly tag: 'C3'; readonly items: readonly [] }
                                        | { readonly tag: 'C4'; readonly items: readonly [] }
                                        | { readonly tag: 'C5'; readonly items: readonly [] }
                                        | { readonly tag: 'C6'; readonly items: readonly [] }
                                        | { readonly tag: 'C7'; readonly items: readonly [] }
                                        | { readonly tag: 'C8'; readonly items: readonly [] }
                                    ),
                                    (
                                        | { readonly tag: 'C0'; readonly items: readonly [] }
                                        | { readonly tag: 'C1'; readonly items: readonly [] }
                                        | { readonly tag: 'C2'; readonly items: readonly [] }
                                        | { readonly tag: 'C3'; readonly items: readonly [] }
                                        | { readonly tag: 'C4'; readonly items: readonly [] }
                                        | { readonly tag: 'C5'; readonly items: readonly [] }
                                        | { readonly tag: 'C6'; readonly items: readonly [] }
                                        | { readonly tag: 'C7'; readonly items: readonly [] }
                                        | { readonly tag: 'C8'; readonly items: readonly [] }
                                    ),
                                    (
                                        | { readonly tag: 'C0'; readonly items: readonly [] }
                                        | { readonly tag: 'C1'; readonly items: readonly [] }
                                        | { readonly tag: 'C2'; readonly items: readonly [] }
                                        | { readonly tag: 'C3'; readonly items: readonly [] }
                                        | { readonly tag: 'C4'; readonly items: readonly [] }
                                        | { readonly tag: 'C5'; readonly items: readonly [] }
                                        | { readonly tag: 'C6'; readonly items: readonly [] }
                                        | { readonly tag: 'C7'; readonly items: readonly [] }
                                        | { readonly tag: 'C8'; readonly items: readonly [] }
                                    ),
                                ]
                            >;
                            board = tmp_16 as unknown as Lens<
                                Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                                Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                                >
                            >;
                            continue tail;
                        } else {
                            owner = matched;
                            const tmp_20: Lens<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                            > = rt.ref<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                            >(
                                () =>
                                    owner as
                                        | (
                                              | {
                                                    readonly tag: 'Empty';
                                                    readonly items: readonly [];
                                                }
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
                                          )
                                        | Empty,
                                (v) => {
                                    owner = v;
                                },
                            );
                            const tmp_21: (
                                a0: Lens<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                            ) =>
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | {
                                      [K in keyof T]: {
                                          readonly tag: K;
                                          readonly items: T[K] extends null
                                              ? readonly []
                                              : T[K] extends readonly unknown[]
                                                ? T[K]
                                                : never;
                                      };
                                  }[keyof T] = (
                                a0: Lens<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                            ):
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | {
                                      [K in keyof T]: {
                                          readonly tag: K;
                                          readonly items: T[K] extends null
                                              ? readonly []
                                              : T[K] extends readonly unknown[]
                                                ? T[K]
                                                : never;
                                      };
                                  }[keyof T] => rt.copy(rt.read(a0));
                            const tmp_22:
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                                tmp_20.replace(
                                    tmp_20.peek() as
                                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                                        | {
                                              [K in keyof T]: {
                                                  readonly tag: K;
                                                  readonly items: T[K] extends null
                                                      ? readonly []
                                                      : T[K] extends readonly unknown[]
                                                        ? T[K]
                                                        : never;
                                              };
                                          }[keyof T] as unknown as
                                        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
                                return tmp_21(tmp_20);
                            })();
                            return tmp_22;
                        }
                    }
                }
            }
        }
    }
}
function winner<T, U>(
    board: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        >
    >,
):
    | { readonly tag: 'Empty'; readonly items: readonly [] }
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
    const tmp: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        >
    > = rt.borrow<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        >
    >(board, []);
    const tmp_2:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C0', items: [] };
    const tmp_3:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C1', items: [] };
    const tmp_4:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C2', items: [] };
    const tmp_5: readonly [
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
    ] = [tmp_2, tmp_3, tmp_4];
    const tmp_6:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C3', items: [] };
    const tmp_7:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C4', items: [] };
    const tmp_8:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C5', items: [] };
    const tmp_9: readonly [
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
    ] = [tmp_6, tmp_7, tmp_8];
    const tmp_10:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C6', items: [] };
    const tmp_11:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C7', items: [] };
    const tmp_12:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C8', items: [] };
    const tmp_13: readonly [
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
    ] = [tmp_10, tmp_11, tmp_12];
    const tmp_14:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C0', items: [] };
    const tmp_15:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C3', items: [] };
    const tmp_16:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C6', items: [] };
    const tmp_17: readonly [
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
    ] = [tmp_14, tmp_15, tmp_16];
    const tmp_18:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C1', items: [] };
    const tmp_19:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C4', items: [] };
    const tmp_20:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C7', items: [] };
    const tmp_21: readonly [
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
    ] = [tmp_18, tmp_19, tmp_20];
    const tmp_22:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C2', items: [] };
    const tmp_23:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C5', items: [] };
    const tmp_24:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C8', items: [] };
    const tmp_25: readonly [
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
    ] = [tmp_22, tmp_23, tmp_24];
    const tmp_26:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C0', items: [] };
    const tmp_27:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C4', items: [] };
    const tmp_28:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C8', items: [] };
    const tmp_29: readonly [
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
    ] = [tmp_26, tmp_27, tmp_28];
    const tmp_30:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C2', items: [] };
    const tmp_31:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C4', items: [] };
    const tmp_32:
        | { readonly tag: 'C0'; readonly items: readonly [] }
        | { readonly tag: 'C1'; readonly items: readonly [] }
        | { readonly tag: 'C2'; readonly items: readonly [] }
        | { readonly tag: 'C3'; readonly items: readonly [] }
        | { readonly tag: 'C4'; readonly items: readonly [] }
        | { readonly tag: 'C5'; readonly items: readonly [] }
        | { readonly tag: 'C6'; readonly items: readonly [] }
        | { readonly tag: 'C7'; readonly items: readonly [] }
        | { readonly tag: 'C8'; readonly items: readonly [] } = { tag: 'C6', items: [] };
    const tmp_33: readonly [
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
        (
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        ),
    ] = [tmp_30, tmp_31, tmp_32];
    const tmp_34: List<
        readonly [
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
        ]
    > = { tag: 'nil', items: [] };
    const tmp_35: List<
        readonly [
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
        ]
    > = { tag: 'cons', items: [tmp_33, tmp_34] };
    const tmp_36: List<
        readonly [
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
        ]
    > = { tag: 'cons', items: [tmp_29, tmp_35] };
    const tmp_37: List<
        readonly [
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
        ]
    > = { tag: 'cons', items: [tmp_25, tmp_36] };
    const tmp_38: List<
        readonly [
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
        ]
    > = { tag: 'cons', items: [tmp_21, tmp_37] };
    const tmp_39: List<
        readonly [
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
        ]
    > = { tag: 'cons', items: [tmp_17, tmp_38] };
    const tmp_40: List<
        readonly [
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
        ]
    > = { tag: 'cons', items: [tmp_13, tmp_39] };
    const tmp_41: List<
        readonly [
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
        ]
    > = { tag: 'cons', items: [tmp_9, tmp_40] };
    const tmp_42: List<
        readonly [
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
            (
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            ),
        ]
    > = { tag: 'cons', items: [tmp_5, tmp_41] };
    const tmp_43:
        | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        tmp.replace(
            tmp.peek() as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
            > as unknown as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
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
        );
        return winnerIn<T, U>(tmp_42, tmp);
    })();
    return tmp_43;
}
function parseSquare<T>(
    input: string,
): Option<
    | { readonly tag: 'C0'; readonly items: readonly [] }
    | { readonly tag: 'C1'; readonly items: readonly [] }
    | { readonly tag: 'C2'; readonly items: readonly [] }
    | { readonly tag: 'C3'; readonly items: readonly [] }
    | { readonly tag: 'C4'; readonly items: readonly [] }
    | { readonly tag: 'C5'; readonly items: readonly [] }
    | { readonly tag: 'C6'; readonly items: readonly [] }
    | { readonly tag: 'C7'; readonly items: readonly [] }
    | { readonly tag: 'C8'; readonly items: readonly [] }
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
> {
    let input_2: unknown;
    input_2 = input;
    const tmp = rt.scalarRead<string>(input_2);
    {
        const matched: string = tmp as string;
        switch (matched) {
            case '1': {
                const tmp_2:
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T] = { tag: 'C0', items: [] };
                const tmp_3: Option<
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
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
                > = { tag: 'Some', items: [tmp_2] };
                return tmp_3;
            }
            case '2': {
                const tmp_4:
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T] = { tag: 'C1', items: [] };
                const tmp_5: Option<
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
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
                > = { tag: 'Some', items: [tmp_4] };
                return tmp_5;
            }
            case '3': {
                const tmp_6:
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T] = { tag: 'C2', items: [] };
                const tmp_7: Option<
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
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
                > = { tag: 'Some', items: [tmp_6] };
                return tmp_7;
            }
            case '4': {
                const tmp_8:
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T] = { tag: 'C3', items: [] };
                const tmp_9: Option<
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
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
                > = { tag: 'Some', items: [tmp_8] };
                return tmp_9;
            }
            case '5': {
                const tmp_10:
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T] = { tag: 'C4', items: [] };
                const tmp_11: Option<
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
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
                > = { tag: 'Some', items: [tmp_10] };
                return tmp_11;
            }
            case '6': {
                const tmp_12:
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T] = { tag: 'C5', items: [] };
                const tmp_13: Option<
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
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
                > = { tag: 'Some', items: [tmp_12] };
                return tmp_13;
            }
            case '7': {
                const tmp_14:
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T] = { tag: 'C6', items: [] };
                const tmp_15: Option<
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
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
                > = { tag: 'Some', items: [tmp_14] };
                return tmp_15;
            }
            case '8': {
                const tmp_16:
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T] = { tag: 'C7', items: [] };
                const tmp_17: Option<
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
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
                > = { tag: 'Some', items: [tmp_16] };
                return tmp_17;
            }
            case '9': {
                const tmp_18:
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
                    | {
                          [K in keyof T]: {
                              readonly tag: K;
                              readonly items: T[K] extends null
                                  ? readonly []
                                  : T[K] extends readonly unknown[]
                                    ? T[K]
                                    : never;
                          };
                      }[keyof T] = { tag: 'C8', items: [] };
                const tmp_19: Option<
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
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
                > = { tag: 'Some', items: [tmp_18] };
                return tmp_19;
            }
            default: {
                rt.dispose(matched);
                const tmp_20: Option<
                    | { readonly tag: 'C0'; readonly items: readonly [] }
                    | { readonly tag: 'C1'; readonly items: readonly [] }
                    | { readonly tag: 'C2'; readonly items: readonly [] }
                    | { readonly tag: 'C3'; readonly items: readonly [] }
                    | { readonly tag: 'C4'; readonly items: readonly [] }
                    | { readonly tag: 'C5'; readonly items: readonly [] }
                    | { readonly tag: 'C6'; readonly items: readonly [] }
                    | { readonly tag: 'C7'; readonly items: readonly [] }
                    | { readonly tag: 'C8'; readonly items: readonly [] }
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
                > = { tag: 'None', items: [] };
                return tmp_20;
            }
        }
    }
}
function other<T, U>(
    player:
        | { readonly tag: 'X'; readonly items: readonly [] }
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
    | { readonly tag: 'O'; readonly items: readonly [] }
    | { readonly tag: 'X'; readonly items: readonly [] }
    | {
          [K in keyof U]: {
              readonly tag: K;
              readonly items: U[K] extends null
                  ? readonly []
                  : U[K] extends readonly unknown[]
                    ? U[K]
                    : never;
          };
      }[keyof U] {
    let player_2: unknown;
    player_2 = player;
    const tmp: Lens<
        | { readonly tag: 'X'; readonly items: readonly [] }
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
        | { readonly tag: 'X'; readonly items: readonly [] }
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
    > = rt.ref<
        | { readonly tag: 'X'; readonly items: readonly [] }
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
        | { readonly tag: 'X'; readonly items: readonly [] }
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
    >(
        () =>
            player_2 as
                | (
                      | { readonly tag: 'X'; readonly items: readonly [] }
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
                  )
                | Empty,
        (v) => {
            player_2 = v;
        },
    );
    const tmp_2: (
        a0: Lens<
            | { readonly tag: 'X'; readonly items: readonly [] }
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
            | { readonly tag: 'X'; readonly items: readonly [] }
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
    ) =>
        | { readonly tag: 'X'; readonly items: readonly [] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T] = (
        a0: Lens<
            | { readonly tag: 'X'; readonly items: readonly [] }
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
            | { readonly tag: 'X'; readonly items: readonly [] }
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
    ):
        | { readonly tag: 'X'; readonly items: readonly [] }
        | {
              [K in keyof T]: {
                  readonly tag: K;
                  readonly items: T[K] extends null
                      ? readonly []
                      : T[K] extends readonly unknown[]
                        ? T[K]
                        : never;
              };
          }[keyof T] => rt.copy(rt.read(a0));
    const tmp_3:
        | { readonly tag: 'X'; readonly items: readonly [] }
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
        tmp.replace(
            tmp.peek() as
                | { readonly tag: 'X'; readonly items: readonly [] }
                | {
                      [K in keyof T]: {
                          readonly tag: K;
                          readonly items: T[K] extends null
                              ? readonly []
                              : T[K] extends readonly unknown[]
                                ? T[K]
                                : never;
                      };
                  }[keyof T] as unknown as
                | { readonly tag: 'X'; readonly items: readonly [] }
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
        return tmp_2(tmp);
    })();
    {
        const matched:
            | { readonly tag: 'X'; readonly items: readonly [] }
            | {
                  [K in keyof T]: {
                      readonly tag: K;
                      readonly items: T[K] extends null
                          ? readonly []
                          : T[K] extends readonly unknown[]
                            ? T[K]
                            : never;
                  };
              }[keyof T] = tmp_3 as
            | { readonly tag: 'X'; readonly items: readonly [] }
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
        if (matched.tag === 'X' && true) {
            const tmp_4:
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
                | {
                      [K in keyof U]: {
                          readonly tag: K;
                          readonly items: U[K] extends null
                              ? readonly []
                              : U[K] extends readonly unknown[]
                                ? U[K]
                                : never;
                      };
                  }[keyof U] = { tag: 'O', items: [] };
            return tmp_4;
        } else {
            rt.dispose(matched);
            const tmp_5:
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
                | {
                      [K in keyof U]: {
                          readonly tag: K;
                          readonly items: U[K] extends null
                              ? readonly []
                              : U[K] extends readonly unknown[]
                                ? U[K]
                                : never;
                      };
                  }[keyof U] = { tag: 'X', items: [] };
            return tmp_5;
        }
    }
}
function takeTurn<T>(
    player:
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] },
    board: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    >,
): null {
    tail: while (true) {
        let player_2: unknown;
        let board_2: unknown;
        let input: unknown;
        let square: unknown;
        player_2 = player;
        board_2 = board;
        const tmp: (a0: string) => string = (a0: string): string => rt.getInput(a0);
        const tmp_2: Lens<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] },
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        > = rt.ref<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] },
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >(
            () =>
                player_2 as
                    | (
                          | { readonly tag: 'Empty'; readonly items: readonly [] }
                          | { readonly tag: 'O'; readonly items: readonly [] }
                          | { readonly tag: 'X'; readonly items: readonly [] }
                      )
                    | Empty,
            (v) => {
                player_2 = v;
            },
        );
        const tmp_3: (
            a0: Lens<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] },
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >,
        ) =>
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] } = (
            a0: Lens<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] },
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >,
        ):
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] } => rt.copy(rt.read(a0));
        const tmp_4:
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
            tmp_2.replace(
                tmp_2.peek() as
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | { readonly tag: 'O'; readonly items: readonly [] }
                    | { readonly tag: 'X'; readonly items: readonly [] } as unknown as
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | { readonly tag: 'O'; readonly items: readonly [] }
                    | { readonly tag: 'X'; readonly items: readonly [] },
            );
            return tmp_3(tmp_2);
        })();
        const tmp_5 = _kw_symbol(tmp_4);
        const tmp_6: string = '' + scalarDisplay(tmp_5) + ', pick a square (1-9): ';
        const tmp_7: string = (() => {
            let result: string;
            try {
                result = tmp(tmp_6);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                throw error;
            }
            return result;
        })();
        input = tmp_7;

        const tmp_8 = rt.scalarRead<string>(input);
        const tmp_9: Option<
            | { readonly tag: 'C0'; readonly items: readonly [] }
            | { readonly tag: 'C1'; readonly items: readonly [] }
            | { readonly tag: 'C2'; readonly items: readonly [] }
            | { readonly tag: 'C3'; readonly items: readonly [] }
            | { readonly tag: 'C4'; readonly items: readonly [] }
            | { readonly tag: 'C5'; readonly items: readonly [] }
            | { readonly tag: 'C6'; readonly items: readonly [] }
            | { readonly tag: 'C7'; readonly items: readonly [] }
            | { readonly tag: 'C8'; readonly items: readonly [] }
        > = parseSquare<{}>(tmp_8);
        {
            const matched: Option<
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            > = tmp_9 as Option<
                | { readonly tag: 'C0'; readonly items: readonly [] }
                | { readonly tag: 'C1'; readonly items: readonly [] }
                | { readonly tag: 'C2'; readonly items: readonly [] }
                | { readonly tag: 'C3'; readonly items: readonly [] }
                | { readonly tag: 'C4'; readonly items: readonly [] }
                | { readonly tag: 'C5'; readonly items: readonly [] }
                | { readonly tag: 'C6'; readonly items: readonly [] }
                | { readonly tag: 'C7'; readonly items: readonly [] }
                | { readonly tag: 'C8'; readonly items: readonly [] }
            >;
            switch (matched['tag']) {
                case 'None': {
                    const tmp_10: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
                    const tmp_11: string = 'Please pick a number from 1 to 9.';
                    (() => {
                        let result: null;
                        try {
                            result = tmp_10(tmp_11);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            throw error;
                        }
                        return result;
                    })();
                    const tmp_12: Lens<
                        Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >,
                        Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >
                    > = rt.borrow<
                        Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >,
                        Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >
                    >(board_2 as Lens<unknown, unknown>, []);
                    const tmp_13: Lens<
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] },
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] }
                    > = rt.ref<
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] },
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] }
                    >(
                        () =>
                            player_2 as
                                | (
                                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                                      | { readonly tag: 'O'; readonly items: readonly [] }
                                      | { readonly tag: 'X'; readonly items: readonly [] }
                                  )
                                | Empty,
                        (v) => {
                            player_2 = v;
                        },
                    );
                    const tmp_14: (
                        a0: Lens<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >,
                    ) =>
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] } = (
                        a0: Lens<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >,
                    ):
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] } =>
                        rt.copy(rt.read(a0));
                    const tmp_15:
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
                        tmp_13.replace(
                            tmp_13.peek() as
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] } as unknown as
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                        );
                        return tmp_14(tmp_13);
                    })();
                    tmp_12.replace(
                        tmp_12.peek() as Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        > as unknown as Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >,
                    );
                    player = tmp_15 as unknown as
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] };
                    board = tmp_12 as unknown as Lens<
                        Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >,
                        Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >
                    >;
                    continue tail;
                }
                case 'Some': {
                    square = matched.items[0];
                    const tmp_16: (
                        a0:
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                        a1:
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                    ) => boolean = (
                        a0:
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                        a1:
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                    ): boolean => !scalarEqual(a0, a1);
                    const tmp_17: Lens<
                        Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >,
                        Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >
                    > = rt.borrow<
                        Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >,
                        Vector<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >
                    >(board_2 as Lens<unknown, unknown>, []);
                    const tmp_18: Lens<
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] },
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    > = rt.ref<
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] },
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] }
                    >(
                        () =>
                            square as
                                | (
                                      | { readonly tag: 'C0'; readonly items: readonly [] }
                                      | { readonly tag: 'C1'; readonly items: readonly [] }
                                      | { readonly tag: 'C2'; readonly items: readonly [] }
                                      | { readonly tag: 'C3'; readonly items: readonly [] }
                                      | { readonly tag: 'C4'; readonly items: readonly [] }
                                      | { readonly tag: 'C5'; readonly items: readonly [] }
                                      | { readonly tag: 'C6'; readonly items: readonly [] }
                                      | { readonly tag: 'C7'; readonly items: readonly [] }
                                      | { readonly tag: 'C8'; readonly items: readonly [] }
                                  )
                                | Empty,
                        (v) => {
                            square = v;
                        },
                    );
                    const tmp_19: (
                        a0: Lens<
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] },
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        >,
                    ) =>
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] } = (
                        a0: Lens<
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] },
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        >,
                    ):
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] } =>
                        rt.copy(rt.read(a0));
                    const tmp_20:
                        | { readonly tag: 'C0'; readonly items: readonly [] }
                        | { readonly tag: 'C1'; readonly items: readonly [] }
                        | { readonly tag: 'C2'; readonly items: readonly [] }
                        | { readonly tag: 'C3'; readonly items: readonly [] }
                        | { readonly tag: 'C4'; readonly items: readonly [] }
                        | { readonly tag: 'C5'; readonly items: readonly [] }
                        | { readonly tag: 'C6'; readonly items: readonly [] }
                        | { readonly tag: 'C7'; readonly items: readonly [] }
                        | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
                        tmp_18.replace(
                            tmp_18.peek() as
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] } as unknown as
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] },
                        );
                        return tmp_19(tmp_18);
                    })();
                    const tmp_21:
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
                        tmp_17.replace(
                            tmp_17.peek() as Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            > as unknown as Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                        );
                        let result:
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] };
                        try {
                            result = cellAt<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                                T
                            >(tmp_20, tmp_17);
                        } catch (error) {
                            if (!(error instanceof LaminarThrow)) throw error;
                            rt.dispose(tmp_16);
                            throw error;
                        }
                        return result;
                    })();
                    const tmp_22:
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] } = {
                        tag: 'Empty',
                        items: [],
                    };
                    const tmp_23: boolean = tmp_16(tmp_21, tmp_22);
                    if (tmp_23) {
                        const tmp_24: (a0: string) => null = (a0: string): null => (
                            rt.print(a0),
                            null
                        );
                        const tmp_25: string = 'That square is taken.';
                        (() => {
                            let result: null;
                            try {
                                result = tmp_24(tmp_25);
                            } catch (error) {
                                if (!(error instanceof LaminarThrow)) throw error;
                                throw error;
                            }
                            return result;
                        })();
                        const tmp_26: Lens<
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >
                        > = rt.borrow<
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >
                        >(board_2 as Lens<unknown, unknown>, []);
                        const tmp_27: Lens<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        > = rt.ref<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >(
                            () =>
                                player_2 as
                                    | (
                                          | { readonly tag: 'Empty'; readonly items: readonly [] }
                                          | { readonly tag: 'O'; readonly items: readonly [] }
                                          | { readonly tag: 'X'; readonly items: readonly [] }
                                      )
                                    | Empty,
                            (v) => {
                                player_2 = v;
                            },
                        );
                        const tmp_28: (
                            a0: Lens<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                        ) =>
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } = (
                            a0: Lens<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                        ):
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } =>
                            rt.copy(rt.read(a0));
                        const tmp_29:
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
                            tmp_27.replace(
                                tmp_27.peek() as
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | {
                                          readonly tag: 'X';
                                          readonly items: readonly [];
                                      } as unknown as
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] },
                            );
                            return tmp_28(tmp_27);
                        })();
                        tmp_26.replace(
                            tmp_26.peek() as Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            > as unknown as Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                        );
                        player = tmp_29 as unknown as
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] };
                        board = tmp_26 as unknown as Lens<
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >
                        >;
                        continue tail;
                    } else {
                        const tmp_30: Lens<
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >
                        > = rt.borrow<
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >
                        >(board_2 as Lens<unknown, unknown>, []);
                        const tmp_31: (
                            a0: number,
                            a1: Lens<
                                Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                >,
                                Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                >
                            >,
                        ) => Lens<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        > = (
                            a0: number,
                            a1: Lens<
                                Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                >,
                                Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                >
                            >,
                        ): Lens<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        > => rt.element(a0, a1, false);
                        const tmp_32: Lens<
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] },
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        > = rt.ref<
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] },
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] }
                        >(
                            () =>
                                square as
                                    | (
                                          | { readonly tag: 'C0'; readonly items: readonly [] }
                                          | { readonly tag: 'C1'; readonly items: readonly [] }
                                          | { readonly tag: 'C2'; readonly items: readonly [] }
                                          | { readonly tag: 'C3'; readonly items: readonly [] }
                                          | { readonly tag: 'C4'; readonly items: readonly [] }
                                          | { readonly tag: 'C5'; readonly items: readonly [] }
                                          | { readonly tag: 'C6'; readonly items: readonly [] }
                                          | { readonly tag: 'C7'; readonly items: readonly [] }
                                          | { readonly tag: 'C8'; readonly items: readonly [] }
                                      )
                                    | Empty,
                            (v) => {
                                square = v;
                            },
                        );
                        const tmp_33: (
                            a0: Lens<
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] },
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] }
                            >,
                        ) =>
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] } = (
                            a0: Lens<
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] },
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] }
                            >,
                        ):
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] } =>
                            rt.copy(rt.read(a0));
                        const tmp_34:
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
                            tmp_32.replace(
                                tmp_32.peek() as
                                    | { readonly tag: 'C0'; readonly items: readonly [] }
                                    | { readonly tag: 'C1'; readonly items: readonly [] }
                                    | { readonly tag: 'C2'; readonly items: readonly [] }
                                    | { readonly tag: 'C3'; readonly items: readonly [] }
                                    | { readonly tag: 'C4'; readonly items: readonly [] }
                                    | { readonly tag: 'C5'; readonly items: readonly [] }
                                    | { readonly tag: 'C6'; readonly items: readonly [] }
                                    | { readonly tag: 'C7'; readonly items: readonly [] }
                                    | {
                                          readonly tag: 'C8';
                                          readonly items: readonly [];
                                      } as unknown as
                                    | { readonly tag: 'C0'; readonly items: readonly [] }
                                    | { readonly tag: 'C1'; readonly items: readonly [] }
                                    | { readonly tag: 'C2'; readonly items: readonly [] }
                                    | { readonly tag: 'C3'; readonly items: readonly [] }
                                    | { readonly tag: 'C4'; readonly items: readonly [] }
                                    | { readonly tag: 'C5'; readonly items: readonly [] }
                                    | { readonly tag: 'C6'; readonly items: readonly [] }
                                    | { readonly tag: 'C7'; readonly items: readonly [] }
                                    | { readonly tag: 'C8'; readonly items: readonly [] },
                            );
                            return tmp_33(tmp_32);
                        })();
                        const tmp_35 = slot(tmp_34);
                        const tmp_36: Lens<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        > = (() => {
                            tmp_30.replace(
                                tmp_30.peek() as Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                > as unknown as Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                >,
                            );
                            let result: Lens<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >;
                            try {
                                result = tmp_31(tmp_35, tmp_30);
                            } catch (error) {
                                if (!(error instanceof LaminarThrow)) throw error;
                                tmp_30.finish();
                                throw error;
                            }
                            return rt.scoped(result, () => {
                                tmp_30.finish();
                            });
                        })();
                        const tmp_37: Lens<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        > = rt.ref<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >(
                            () =>
                                player_2 as
                                    | (
                                          | { readonly tag: 'Empty'; readonly items: readonly [] }
                                          | { readonly tag: 'O'; readonly items: readonly [] }
                                          | { readonly tag: 'X'; readonly items: readonly [] }
                                      )
                                    | Empty,
                            (v) => {
                                player_2 = v;
                            },
                        );
                        const tmp_38: (
                            a0: Lens<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                        ) =>
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } = (
                            a0: Lens<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                        ):
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } =>
                            rt.copy(rt.read(a0));
                        const tmp_39:
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
                            tmp_37.replace(
                                tmp_37.peek() as
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | {
                                          readonly tag: 'X';
                                          readonly items: readonly [];
                                      } as unknown as
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] },
                            );
                            return tmp_38(tmp_37);
                        })();
                        rt.swap(tmp_36, tmp_39) as
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] };
                        return null;
                    }
                }
            }
        }
    }
}
function play<T, U>(
    player:
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] },
    turns: number,
    board: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    >,
):
    | { readonly tag: 'Draw'; readonly items: readonly [] }
    | {
          readonly tag: 'Won';
          readonly items: readonly [
              | { readonly tag: 'Empty'; readonly items: readonly [] }
              | { readonly tag: 'O'; readonly items: readonly [] }
              | { readonly tag: 'X'; readonly items: readonly [] },
          ];
      }
    | {
          [K in keyof U]: {
              readonly tag: K;
              readonly items: U[K] extends null
                  ? readonly []
                  : U[K] extends readonly unknown[]
                    ? U[K]
                    : never;
          };
      }[keyof U] {
    tail: while (true) {
        let player_2: unknown;
        let turns_2: unknown;
        let board_2: unknown;
        let owner: unknown;
        player_2 = player;
        turns_2 = turns;
        board_2 = board;
        const tmp: Lens<
            Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >,
            Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >
        > = rt.borrow<
            Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >,
            Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >
        >(board_2 as Lens<unknown, unknown>, []);
        (() => {
            tmp.replace(
                tmp.peek() as Vector<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | { readonly tag: 'O'; readonly items: readonly [] }
                    | { readonly tag: 'X'; readonly items: readonly [] }
                > as unknown as Vector<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | { readonly tag: 'O'; readonly items: readonly [] }
                    | { readonly tag: 'X'; readonly items: readonly [] }
                >,
            );
            let result: null;
            try {
                result = render<T>(tmp);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                throw error;
            }
            return result;
        })();
        const tmp_2: Lens<
            Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >,
            Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >
        > = rt.borrow<
            Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >,
            Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >
        >(board_2 as Lens<unknown, unknown>, []);
        const tmp_3:
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
            tmp_2.replace(
                tmp_2.peek() as Vector<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | { readonly tag: 'O'; readonly items: readonly [] }
                    | { readonly tag: 'X'; readonly items: readonly [] }
                > as unknown as Vector<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | { readonly tag: 'O'; readonly items: readonly [] }
                    | { readonly tag: 'X'; readonly items: readonly [] }
                >,
            );
            let result:
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] };
            try {
                result = winner<{ readonly O: null; readonly X: null }, T>(tmp_2);
            } catch (error) {
                if (!(error instanceof LaminarThrow)) throw error;
                throw error;
            }
            return result;
        })();
        {
            const matched:
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] } = tmp_3 as
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] };
            switch (matched['tag']) {
                case 'Empty': {
                    const tmp_4 = rt.scalarRead<number>(turns_2);
                    const tmp_5: boolean = scalarEqual(tmp_4, 9);
                    if (tmp_5) {
                        const tmp_6:
                            | { readonly tag: 'Draw'; readonly items: readonly [] }
                            | {
                                  readonly tag: 'Won';
                                  readonly items: readonly [
                                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                                      | { readonly tag: 'O'; readonly items: readonly [] }
                                      | { readonly tag: 'X'; readonly items: readonly [] },
                                  ];
                              }
                            | {
                                  [K in keyof U]: {
                                      readonly tag: K;
                                      readonly items: U[K] extends null
                                          ? readonly []
                                          : U[K] extends readonly unknown[]
                                            ? U[K]
                                            : never;
                                  };
                              }[keyof U] = { tag: 'Draw', items: [] };
                        return tmp_6;
                    } else {
                        const tmp_7: Lens<
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >
                        > = rt.borrow<
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >
                        >(board_2 as Lens<unknown, unknown>, []);
                        const tmp_8: Lens<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        > = rt.ref<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >(
                            () =>
                                player_2 as
                                    | (
                                          | { readonly tag: 'Empty'; readonly items: readonly [] }
                                          | { readonly tag: 'O'; readonly items: readonly [] }
                                          | { readonly tag: 'X'; readonly items: readonly [] }
                                      )
                                    | Empty,
                            (v) => {
                                player_2 = v;
                            },
                        );
                        const tmp_9: (
                            a0: Lens<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                        ) =>
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } = (
                            a0: Lens<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                        ):
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } =>
                            rt.copy(rt.read(a0));
                        const tmp_10:
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
                            tmp_8.replace(
                                tmp_8.peek() as
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | {
                                          readonly tag: 'X';
                                          readonly items: readonly [];
                                      } as unknown as
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] },
                            );
                            return tmp_9(tmp_8);
                        })();
                        (() => {
                            tmp_7.replace(
                                tmp_7.peek() as Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                > as unknown as Vector<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                >,
                            );
                            let result: null;
                            try {
                                result = takeTurn<T>(tmp_10, tmp_7);
                            } catch (error) {
                                if (!(error instanceof LaminarThrow)) throw error;
                                throw error;
                            }
                            return result;
                        })();
                        const tmp_11: Lens<
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >
                        > = rt.borrow<
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >
                        >(board_2 as Lens<unknown, unknown>, []);
                        const tmp_12: Lens<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        > = rt.ref<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >(
                            () =>
                                player_2 as
                                    | (
                                          | { readonly tag: 'Empty'; readonly items: readonly [] }
                                          | { readonly tag: 'O'; readonly items: readonly [] }
                                          | { readonly tag: 'X'; readonly items: readonly [] }
                                      )
                                    | Empty,
                            (v) => {
                                player_2 = v;
                            },
                        );
                        const tmp_13: (
                            a0: Lens<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                        ) =>
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } = (
                            a0: Lens<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                        ):
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } =>
                            rt.copy(rt.read(a0));
                        const tmp_14:
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
                            tmp_12.replace(
                                tmp_12.peek() as
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | {
                                          readonly tag: 'X';
                                          readonly items: readonly [];
                                      } as unknown as
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] },
                            );
                            return tmp_13(tmp_12);
                        })();
                        const tmp_15:
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } = other<
                            { readonly Empty: null; readonly O: null },
                            { readonly Empty: null }
                        >(tmp_14);
                        const tmp_16 = rt.scalarRead<number>(turns_2);
                        const tmp_17 = checkedInt(tmp_16 + 1);
                        tmp_11.replace(
                            tmp_11.peek() as Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            > as unknown as Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                        );
                        player = tmp_15 as unknown as
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] };
                        turns = tmp_17 as unknown as number;
                        board = tmp_11 as unknown as Lens<
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >,
                            Vector<
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] }
                            >
                        >;
                        continue tail;
                    }
                }
                default: {
                    owner = matched;
                    const tmp_18: Lens<
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] },
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] }
                    > = rt.ref<
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] },
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] }
                    >(
                        () =>
                            owner as
                                | (
                                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                                      | { readonly tag: 'O'; readonly items: readonly [] }
                                      | { readonly tag: 'X'; readonly items: readonly [] }
                                  )
                                | Empty,
                        (v) => {
                            owner = v;
                        },
                    );
                    const tmp_19: (
                        a0: Lens<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >,
                    ) =>
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] } = (
                        a0: Lens<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >,
                    ):
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] } =>
                        rt.copy(rt.read(a0));
                    const tmp_20:
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
                        tmp_18.replace(
                            tmp_18.peek() as
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] } as unknown as
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                        );
                        return tmp_19(tmp_18);
                    })();
                    const tmp_21:
                        | { readonly tag: 'Draw'; readonly items: readonly [] }
                        | {
                              readonly tag: 'Won';
                              readonly items: readonly [
                                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                                  | { readonly tag: 'O'; readonly items: readonly [] }
                                  | { readonly tag: 'X'; readonly items: readonly [] },
                              ];
                          }
                        | {
                              [K in keyof U]: {
                                  readonly tag: K;
                                  readonly items: U[K] extends null
                                      ? readonly []
                                      : U[K] extends readonly unknown[]
                                        ? U[K]
                                        : never;
                              };
                          }[keyof U] = { tag: 'Won', items: [tmp_20] };
                    return tmp_21;
                }
            }
        }
    }
}
function game():
    | { readonly tag: 'Draw'; readonly items: readonly [] }
    | {
          readonly tag: 'Won';
          readonly items: readonly [
              | { readonly tag: 'Empty'; readonly items: readonly [] }
              | { readonly tag: 'O'; readonly items: readonly [] }
              | { readonly tag: 'X'; readonly items: readonly [] },
          ];
      } {
    let board: unknown;
    let result_2: unknown;
    let who: unknown;
    const tmp: (
        a0: number,
        a1:
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] },
    ) => Vector<
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] }
    > = (
        a0: number,
        a1:
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] },
    ): Vector<
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] }
    > => rt.array(a0, a1);
    const tmp_2:
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] } = { tag: 'Empty', items: [] };
    const tmp_3: Vector<
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] }
    > = tmp(9, tmp_2);
    board = tmp_3;

    const tmp_4: Lens<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    > = rt.ref<
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >,
        Vector<
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] }
        >
    >(
        () =>
            board as
                | Vector<
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                      | { readonly tag: 'O'; readonly items: readonly [] }
                      | { readonly tag: 'X'; readonly items: readonly [] }
                  >
                | Empty,
        (v) => {
            board = v;
        },
    );
    const tmp_5:
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] } = { tag: 'X', items: [] };
    const tmp_6:
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          } = (() => {
        tmp_4.replace(
            tmp_4.peek() as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            > as unknown as Vector<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >,
        );
        let result:
            | { readonly tag: 'Draw'; readonly items: readonly [] }
            | {
                  readonly tag: 'Won';
                  readonly items: readonly [
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                      | { readonly tag: 'O'; readonly items: readonly [] }
                      | { readonly tag: 'X'; readonly items: readonly [] },
                  ];
              };
        try {
            result = play<unknown, {}>(tmp_5, 0, tmp_4);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            throw error;
        }
        return result;
    })();
    result_2 = tmp_6;

    const tmp_7: Lens<
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          },
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          }
    > = rt.ref<
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          },
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          }
    >(
        () =>
            result_2 as
                | (
                      | { readonly tag: 'Draw'; readonly items: readonly [] }
                      | {
                            readonly tag: 'Won';
                            readonly items: readonly [
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                            ];
                        }
                  )
                | Empty,
        (v) => {
            result_2 = v;
        },
    );
    const tmp_8: (
        a0: Lens<
            | { readonly tag: 'Draw'; readonly items: readonly [] }
            | {
                  readonly tag: 'Won';
                  readonly items: readonly [
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                      | { readonly tag: 'O'; readonly items: readonly [] }
                      | { readonly tag: 'X'; readonly items: readonly [] },
                  ];
              },
            | { readonly tag: 'Draw'; readonly items: readonly [] }
            | {
                  readonly tag: 'Won';
                  readonly items: readonly [
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                      | { readonly tag: 'O'; readonly items: readonly [] }
                      | { readonly tag: 'X'; readonly items: readonly [] },
                  ];
              }
        >,
    ) =>
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          } = (
        a0: Lens<
            | { readonly tag: 'Draw'; readonly items: readonly [] }
            | {
                  readonly tag: 'Won';
                  readonly items: readonly [
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                      | { readonly tag: 'O'; readonly items: readonly [] }
                      | { readonly tag: 'X'; readonly items: readonly [] },
                  ];
              },
            | { readonly tag: 'Draw'; readonly items: readonly [] }
            | {
                  readonly tag: 'Won';
                  readonly items: readonly [
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                      | { readonly tag: 'O'; readonly items: readonly [] }
                      | { readonly tag: 'X'; readonly items: readonly [] },
                  ];
              }
        >,
    ):
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          } => rt.copy(rt.read(a0));
    const tmp_9:
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          } = (() => {
        tmp_7.replace(
            tmp_7.peek() as
                | { readonly tag: 'Draw'; readonly items: readonly [] }
                | {
                      readonly tag: 'Won';
                      readonly items: readonly [
                          | { readonly tag: 'Empty'; readonly items: readonly [] }
                          | { readonly tag: 'O'; readonly items: readonly [] }
                          | { readonly tag: 'X'; readonly items: readonly [] },
                      ];
                  } as unknown as
                | { readonly tag: 'Draw'; readonly items: readonly [] }
                | {
                      readonly tag: 'Won';
                      readonly items: readonly [
                          | { readonly tag: 'Empty'; readonly items: readonly [] }
                          | { readonly tag: 'O'; readonly items: readonly [] }
                          | { readonly tag: 'X'; readonly items: readonly [] },
                      ];
                  },
        );
        return tmp_8(tmp_7);
    })();
    let tmp_10: null;
    {
        const matched:
            | { readonly tag: 'Draw'; readonly items: readonly [] }
            | {
                  readonly tag: 'Won';
                  readonly items: readonly [
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                      | { readonly tag: 'O'; readonly items: readonly [] }
                      | { readonly tag: 'X'; readonly items: readonly [] },
                  ];
              } = tmp_9 as
            | { readonly tag: 'Draw'; readonly items: readonly [] }
            | {
                  readonly tag: 'Won';
                  readonly items: readonly [
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                      | { readonly tag: 'O'; readonly items: readonly [] }
                      | { readonly tag: 'X'; readonly items: readonly [] },
                  ];
              };
        switch (matched['tag']) {
            case 'Won': {
                who = matched.items[0];
                const tmp_11: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
                const tmp_12: Lens<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | { readonly tag: 'O'; readonly items: readonly [] }
                    | { readonly tag: 'X'; readonly items: readonly [] },
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | { readonly tag: 'O'; readonly items: readonly [] }
                    | { readonly tag: 'X'; readonly items: readonly [] }
                > = rt.ref<
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | { readonly tag: 'O'; readonly items: readonly [] }
                    | { readonly tag: 'X'; readonly items: readonly [] },
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | { readonly tag: 'O'; readonly items: readonly [] }
                    | { readonly tag: 'X'; readonly items: readonly [] }
                >(
                    () =>
                        who as
                            | (
                                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                                  | { readonly tag: 'O'; readonly items: readonly [] }
                                  | { readonly tag: 'X'; readonly items: readonly [] }
                              )
                            | Empty,
                    (v) => {
                        who = v;
                    },
                );
                const tmp_13: (
                    a0: Lens<
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] },
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] }
                    >,
                ) =>
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | { readonly tag: 'O'; readonly items: readonly [] }
                    | { readonly tag: 'X'; readonly items: readonly [] } = (
                    a0: Lens<
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] },
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] }
                    >,
                ):
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | { readonly tag: 'O'; readonly items: readonly [] }
                    | { readonly tag: 'X'; readonly items: readonly [] } => rt.copy(rt.read(a0));
                const tmp_14:
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | { readonly tag: 'O'; readonly items: readonly [] }
                    | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
                    tmp_12.replace(
                        tmp_12.peek() as
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } as unknown as
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                    );
                    return tmp_13(tmp_12);
                })();
                const tmp_15 = _kw_symbol(tmp_14);
                const tmp_16: string = '' + scalarDisplay(tmp_15) + ' wins!';
                const tmp_17: null = (() => {
                    let result: null;
                    try {
                        result = tmp_11(tmp_16);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        throw error;
                    }
                    return result;
                })();
                tmp_10 = tmp_17;

                break;
            }
            case 'Draw': {
                const tmp_18: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
                const tmp_19: string = "It's a draw.";
                const tmp_20: null = (() => {
                    let result: null;
                    try {
                        result = tmp_18(tmp_19);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        throw error;
                    }
                    return result;
                })();
                tmp_10 = tmp_20;

                break;
            }
        }
    }
    const tmp_21: Lens<
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          },
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          }
    > = rt.ref<
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          },
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          }
    >(
        () =>
            result_2 as
                | (
                      | { readonly tag: 'Draw'; readonly items: readonly [] }
                      | {
                            readonly tag: 'Won';
                            readonly items: readonly [
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                            ];
                        }
                  )
                | Empty,
        (v) => {
            result_2 = v;
        },
    );
    const tmp_22: (
        a0: Lens<
            | { readonly tag: 'Draw'; readonly items: readonly [] }
            | {
                  readonly tag: 'Won';
                  readonly items: readonly [
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                      | { readonly tag: 'O'; readonly items: readonly [] }
                      | { readonly tag: 'X'; readonly items: readonly [] },
                  ];
              },
            | { readonly tag: 'Draw'; readonly items: readonly [] }
            | {
                  readonly tag: 'Won';
                  readonly items: readonly [
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                      | { readonly tag: 'O'; readonly items: readonly [] }
                      | { readonly tag: 'X'; readonly items: readonly [] },
                  ];
              }
        >,
    ) =>
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          } = (
        a0: Lens<
            | { readonly tag: 'Draw'; readonly items: readonly [] }
            | {
                  readonly tag: 'Won';
                  readonly items: readonly [
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                      | { readonly tag: 'O'; readonly items: readonly [] }
                      | { readonly tag: 'X'; readonly items: readonly [] },
                  ];
              },
            | { readonly tag: 'Draw'; readonly items: readonly [] }
            | {
                  readonly tag: 'Won';
                  readonly items: readonly [
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                      | { readonly tag: 'O'; readonly items: readonly [] }
                      | { readonly tag: 'X'; readonly items: readonly [] },
                  ];
              }
        >,
    ):
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          } => rt.copy(rt.read(a0));
    const tmp_23:
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          } = (() => {
        tmp_21.replace(
            tmp_21.peek() as
                | { readonly tag: 'Draw'; readonly items: readonly [] }
                | {
                      readonly tag: 'Won';
                      readonly items: readonly [
                          | { readonly tag: 'Empty'; readonly items: readonly [] }
                          | { readonly tag: 'O'; readonly items: readonly [] }
                          | { readonly tag: 'X'; readonly items: readonly [] },
                      ];
                  } as unknown as
                | { readonly tag: 'Draw'; readonly items: readonly [] }
                | {
                      readonly tag: 'Won';
                      readonly items: readonly [
                          | { readonly tag: 'Empty'; readonly items: readonly [] }
                          | { readonly tag: 'O'; readonly items: readonly [] }
                          | { readonly tag: 'X'; readonly items: readonly [] },
                      ];
                  },
        );
        return tmp_22(tmp_21);
    })();
    return tmp_23;
}

function program():
    | {
          readonly tag: 'Completed';
          readonly items: readonly [
              | { readonly tag: 'Draw'; readonly items: readonly [] }
              | {
                    readonly tag: 'Won';
                    readonly items: readonly [
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] },
                    ];
                },
          ];
      }
    | {
          readonly tag: 'Failed';
          readonly items: readonly [
              | {
                    readonly tag: 'IndexOutOfBounds';
                    readonly items: readonly [{ readonly index: number; readonly length: number }];
                }
              | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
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
        const tmp:
            | { readonly tag: 'Draw'; readonly items: readonly [] }
            | {
                  readonly tag: 'Won';
                  readonly items: readonly [
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                      | { readonly tag: 'O'; readonly items: readonly [] }
                      | { readonly tag: 'X'; readonly items: readonly [] },
                  ];
              } = game();
        const tmp_2:
            | {
                  readonly tag: 'Completed';
                  readonly items: readonly [
                      | { readonly tag: 'Draw'; readonly items: readonly [] }
                      | {
                            readonly tag: 'Won';
                            readonly items: readonly [
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                            ];
                        },
                  ];
              }
            | {
                  readonly tag: 'Failed';
                  readonly items: readonly [
                      | {
                            readonly tag: 'IndexOutOfBounds';
                            readonly items: readonly [
                                { readonly index: number; readonly length: number },
                            ];
                        }
                      | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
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
            | {
                  readonly tag: 'IndexOutOfBounds';
                  readonly items: readonly [{ readonly index: number; readonly length: number }];
              }
            | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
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
            | {
                  readonly tag: 'IndexOutOfBounds';
                  readonly items: readonly [{ readonly index: number; readonly length: number }];
              }
            | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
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
                | {
                      readonly tag: 'IndexOutOfBounds';
                      readonly items: readonly [
                          { readonly index: number; readonly length: number },
                      ];
                  }
                | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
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
                | {
                      readonly tag: 'IndexOutOfBounds';
                      readonly items: readonly [
                          { readonly index: number; readonly length: number },
                      ];
                  }
                | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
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
                        | {
                              readonly tag: 'IndexOutOfBounds';
                              readonly items: readonly [
                                  { readonly index: number; readonly length: number },
                              ];
                          }
                        | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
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
                        | {
                              readonly tag: 'IndexOutOfBounds';
                              readonly items: readonly [
                                  { readonly index: number; readonly length: number },
                              ];
                          }
                        | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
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
                        | {
                              readonly tag: 'IndexOutOfBounds';
                              readonly items: readonly [
                                  { readonly index: number; readonly length: number },
                              ];
                          }
                        | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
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
                        | {
                              readonly tag: 'IndexOutOfBounds';
                              readonly items: readonly [
                                  { readonly index: number; readonly length: number },
                              ];
                          }
                        | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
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
                                            readonly tag: 'IndexOutOfBounds';
                                            readonly items: readonly [
                                                { readonly index: number; readonly length: number },
                                            ];
                                        }
                                      | {
                                            readonly tag: 'InvalidArrayLength';
                                            readonly items: readonly [number];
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
                            | {
                                  readonly tag: 'IndexOutOfBounds';
                                  readonly items: readonly [
                                      { readonly index: number; readonly length: number },
                                  ];
                              }
                            | {
                                  readonly tag: 'InvalidArrayLength';
                                  readonly items: readonly [number];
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
                            | {
                                  readonly tag: 'IndexOutOfBounds';
                                  readonly items: readonly [
                                      { readonly index: number; readonly length: number },
                                  ];
                              }
                            | {
                                  readonly tag: 'InvalidArrayLength';
                                  readonly items: readonly [number];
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
                        | {
                              readonly tag: 'IndexOutOfBounds';
                              readonly items: readonly [
                                  { readonly index: number; readonly length: number },
                              ];
                          }
                        | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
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
                            | {
                                  readonly tag: 'IndexOutOfBounds';
                                  readonly items: readonly [
                                      { readonly index: number; readonly length: number },
                                  ];
                              }
                            | {
                                  readonly tag: 'InvalidArrayLength';
                                  readonly items: readonly [number];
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
                            | {
                                  readonly tag: 'IndexOutOfBounds';
                                  readonly items: readonly [
                                      { readonly index: number; readonly length: number },
                                  ];
                              }
                            | {
                                  readonly tag: 'InvalidArrayLength';
                                  readonly items: readonly [number];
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
                        | {
                              readonly tag: 'IndexOutOfBounds';
                              readonly items: readonly [
                                  { readonly index: number; readonly length: number },
                              ];
                          }
                        | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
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
                        | {
                              readonly tag: 'IndexOutOfBounds';
                              readonly items: readonly [
                                  { readonly index: number; readonly length: number },
                              ];
                          }
                        | { readonly tag: 'InvalidArrayLength'; readonly items: readonly [number] }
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
                                          readonly tag: 'IndexOutOfBounds';
                                          readonly items: readonly [
                                              { readonly index: number; readonly length: number },
                                          ];
                                      }
                                    | {
                                          readonly tag: 'InvalidArrayLength';
                                          readonly items: readonly [number];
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
                                          readonly tag: 'IndexOutOfBounds';
                                          readonly items: readonly [
                                              { readonly index: number; readonly length: number },
                                          ];
                                      }
                                    | {
                                          readonly tag: 'InvalidArrayLength';
                                          readonly items: readonly [number];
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
                        | {
                              readonly tag: 'Completed';
                              readonly items: readonly [
                                  | { readonly tag: 'Draw'; readonly items: readonly [] }
                                  | {
                                        readonly tag: 'Won';
                                        readonly items: readonly [
                                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                                            | { readonly tag: 'O'; readonly items: readonly [] }
                                            | { readonly tag: 'X'; readonly items: readonly [] },
                                        ];
                                    },
                              ];
                          }
                        | {
                              readonly tag: 'Failed';
                              readonly items: readonly [
                                  | {
                                        readonly tag: 'IndexOutOfBounds';
                                        readonly items: readonly [
                                            { readonly index: number; readonly length: number },
                                        ];
                                    }
                                  | {
                                        readonly tag: 'InvalidArrayLength';
                                        readonly items: readonly [number];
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
