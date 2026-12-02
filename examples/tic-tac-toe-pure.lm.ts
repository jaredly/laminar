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
    {
        const matched:
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] } = c as
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] };
        switch (matched['tag']) {
            case 'Empty': {
                const tmp: string = '.';
                return tmp;
            }
            case 'X': {
                const tmp_2: string = 'X';
                return tmp_2;
            }
            case 'O': {
                const tmp_3: string = 'O';
                return tmp_3;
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
            | { readonly tag: 'C8'; readonly items: readonly [] } = sq as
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
    let board_2: unknown;
    board_2 = board;
    const tmp: Lens<Vector<T>, Vector<T>> = rt.borrow<Vector<T>, Vector<T>>(
        board_2 as Lens<unknown, unknown>,
        [],
    );
    const tmp_2: (a0: number, a1: Lens<Vector<T>, Vector<T>>) => Lens<T, T> = (
        a0: number,
        a1: Lens<Vector<T>, Vector<T>>,
    ): Lens<T, T> => rt.element(a0, a1, false);
    const tmp_3 = slot(sq);
    const tmp_4: Lens<T, T> = (() => {
        tmp.replace(tmp.peek() as Vector<T> as unknown as Vector<T>);
        let result: Lens<T, T>;
        try {
            result = tmp_2(tmp_3, tmp);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp.finish();
            throw error;
        }
        return rt.scoped(result, () => {
            tmp.finish();
        });
    })();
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
    return tmp_6;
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
    let board_2: unknown;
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
    const tmp_2:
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
            >(a, tmp);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp.finish();
            rt.dispose(_kw_symbol);
            throw error;
        }
        tmp.finish();
        return result;
    })();
    const tmp_3 = _kw_symbol(tmp_2);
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
    const tmp_5:
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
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
            | { readonly tag: 'Empty'; readonly items: readonly [] }
            | { readonly tag: 'O'; readonly items: readonly [] }
            | { readonly tag: 'X'; readonly items: readonly [] };
        try {
            result = cellAt<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] },
                T
            >(b, tmp_4);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_4.finish();
            rt.dispose(_kw_symbol);
            rt.dispose(tmp_3);
            throw error;
        }
        tmp_4.finish();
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
    >(board_2 as Lens<unknown, unknown>, []);
    const tmp_8:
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
            >(c, tmp_7);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_7.finish();
            rt.dispose(_kw_symbol);
            rt.dispose(tmp_6);
            rt.dispose(tmp_3);
            throw error;
        }
        tmp_7.finish();
        return result;
    })();
    const tmp_9 = _kw_symbol(tmp_8);
    const tmp_10: string =
        '' + scalarDisplay(tmp_3) + ' ' + scalarDisplay(tmp_6) + ' ' + scalarDisplay(tmp_9) + '';
    return tmp_10;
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
    let board_2: unknown;
    board_2 = board;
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
    >(board_2 as Lens<unknown, unknown>, []);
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
            tmp_2.finish();
            rt.dispose(tmp);
            throw error;
        }
        tmp_2.finish();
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
    >(board_2 as Lens<unknown, unknown>, []);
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
            tmp_8.finish();
            rt.dispose(tmp_7);
            throw error;
        }
        tmp_8.finish();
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
    >(board_2 as Lens<unknown, unknown>, []);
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
            tmp_14.finish();
            rt.dispose(tmp_13);
            throw error;
        }
        tmp_14.finish();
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
    let board_2: unknown;
    let first: unknown;
    board_2 = board;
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
    >(board_2 as Lens<unknown, unknown>, []);
    const tmp_2:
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
            >(a, tmp);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp.finish();
            throw error;
        }
        tmp.finish();
        return result;
    })();
    first = tmp_2;

    const tmp_3: (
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
    ): boolean => !scalarEqual(a0, a1);
    const tmp_4: Lens<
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
    > = rt.project<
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
        rt.ref<unknown, unknown>(
            () => first,
            (v) => {
                first = v;
            },
        ),
        [],
    );
    const tmp_5: (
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
    const tmp_6:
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
        tmp_4.replace(
            tmp_4.peek() as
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
    const tmp_8: boolean = tmp_3(tmp_6, tmp_7);
    let tmp_9: boolean;
    {
        const matched: boolean = tmp_8 as boolean;
        if (matched) {
            const tmp_10: (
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
            const tmp_11: Lens<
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
            > = rt.project<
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
                rt.ref<unknown, unknown>(
                    () => first,
                    (v) => {
                        first = v;
                    },
                ),
                [],
            );
            const tmp_12: (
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
            const tmp_13:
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
                tmp_11.replace(
                    tmp_11.peek() as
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
                    result = tmp_12(tmp_11);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_11.finish();
                    throw error;
                }
                tmp_11.finish();
                return result;
            })();
            const tmp_14: Lens<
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
                tmp_14.replace(
                    tmp_14.peek() as Vector<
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
                    >(b, tmp_14);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_14.finish();
                    rt.dispose(tmp_13);
                    rt.dispose(tmp_10);
                    throw error;
                }
                tmp_14.finish();
                return result;
            })();
            const tmp_16: boolean = tmp_10(tmp_13, tmp_15);
            tmp_9 = tmp_16;
        } else {
            tmp_9 = false;
        }
    }
    let tmp_17: boolean;
    {
        const matched: boolean = tmp_9 as boolean;
        if (matched) {
            const tmp_18: (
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
            const tmp_19: Lens<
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
            > = rt.project<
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
                rt.ref<unknown, unknown>(
                    () => first,
                    (v) => {
                        first = v;
                    },
                ),
                [],
            );
            const tmp_20: (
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
            const tmp_21:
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
                tmp_19.replace(
                    tmp_19.peek() as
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
                    result = tmp_20(tmp_19);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_19.finish();
                    throw error;
                }
                tmp_19.finish();
                return result;
            })();
            const tmp_22: Lens<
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
            const tmp_23:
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
                tmp_22.replace(
                    tmp_22.peek() as Vector<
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
                    >(c, tmp_22);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_22.finish();
                    rt.dispose(tmp_21);
                    rt.dispose(tmp_18);
                    throw error;
                }
                tmp_22.finish();
                return result;
            })();
            const tmp_24: boolean = tmp_18(tmp_21, tmp_23);
            tmp_17 = tmp_24;
        } else {
            tmp_17 = false;
        }
    }
    {
        const matched: boolean = tmp_17 as boolean;
        if (matched) {
            const tmp_25:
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
                const value = first as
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
                first = EMPTY;
                return value;
            })();
            return tmp_25;
        } else {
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
                  }[keyof T] = { tag: 'Empty', items: [] };
            return tmp_26;
        }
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
    const settle = (
        result:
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
          }[keyof T] => {
        drain(false);
        return result;
    };
    try {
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
            const tmp: List<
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
                const value = lines_2 as List<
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
                lines_2 = EMPTY;
                return value;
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
                > = tmp as List<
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
                        const tmp_2:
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
                        return settle(tmp_2);
                    }
                    case 'cons': {
                        a = matched.items[0][0];
                        b = matched.items[0][1];
                        c = matched.items[0][2];
                        rest = matched.items[1];
                        const tmp_3: Lens<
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
                            const value = a as
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] };
                            a = EMPTY;
                            return value;
                        })();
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
                            const value = b as
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] };
                            b = EMPTY;
                            return value;
                        })();
                        const tmp_6:
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
                            const value = c as
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] };
                            c = EMPTY;
                            return value;
                        })();
                        const tmp_7:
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
                            tmp_3.replace(
                                tmp_3.peek() as Vector<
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
                                result = lineOwner<T, U>(tmp_4, tmp_5, tmp_6, tmp_3);
                            } catch (error) {
                                if (!(error instanceof LaminarThrow)) throw error;
                                tmp_3.finish();
                                throw error;
                            }
                            tmp_3.finish();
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
                                  }[keyof T] = tmp_7 as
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
                                const tmp_8: Lens<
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
                                const tmp_9: List<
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
                                    const value = rest as List<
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
                                    >;
                                    rest = EMPTY;
                                    return value;
                                })();
                                pending.push({
                                    ok: () => {
                                        tmp_8.finish();
                                    },
                                    lens: () => {
                                        tmp_8.finish();
                                    },
                                    prepare: () => {},
                                    raised: () => {
                                        tmp_8.finish();
                                    },
                                });
                                tmp_8.replace(
                                    tmp_8.peek() as Vector<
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
                                lines = tmp_9 as unknown as List<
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
                                board = tmp_8 as unknown as Lens<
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
                                const tmp_10:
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
                                    const value = owner as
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
                                    owner = EMPTY;
                                    return value;
                                })();
                                return settle(tmp_10);
                            }
                        }
                    }
                }
            }
        }
    } catch (error) {
        if (error instanceof LaminarThrow) drain(true);
        throw error;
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
    let board_2: unknown;
    board_2 = board;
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
    >(board_2 as Lens<unknown, unknown>, []);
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
            result = winnerIn<T, U>(tmp_42, tmp);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp.finish();
            throw error;
        }
        tmp.finish();
        return result;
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
    {
        const matched: string = input as string;
        switch (matched) {
            case '1': {
                const tmp:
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
                const tmp_2: Option<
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
                > = { tag: 'Some', items: [tmp] };
                return tmp_2;
            }
            case '2': {
                const tmp_3:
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
                const tmp_4: Option<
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
                > = { tag: 'Some', items: [tmp_3] };
                return tmp_4;
            }
            case '3': {
                const tmp_5:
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
                const tmp_6: Option<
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
                > = { tag: 'Some', items: [tmp_5] };
                return tmp_6;
            }
            case '4': {
                const tmp_7:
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
                const tmp_8: Option<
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
                > = { tag: 'Some', items: [tmp_7] };
                return tmp_8;
            }
            case '5': {
                const tmp_9:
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
                const tmp_10: Option<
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
                > = { tag: 'Some', items: [tmp_9] };
                return tmp_10;
            }
            case '6': {
                const tmp_11:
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
                const tmp_12: Option<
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
                > = { tag: 'Some', items: [tmp_11] };
                return tmp_12;
            }
            case '7': {
                const tmp_13:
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
                const tmp_14: Option<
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
                > = { tag: 'Some', items: [tmp_13] };
                return tmp_14;
            }
            case '8': {
                const tmp_15:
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
                const tmp_16: Option<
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
                > = { tag: 'Some', items: [tmp_15] };
                return tmp_16;
            }
            case '9': {
                const tmp_17:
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
                const tmp_18: Option<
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
                > = { tag: 'Some', items: [tmp_17] };
                return tmp_18;
            }
            default: {
                rt.dispose(matched);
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
                > = { tag: 'None', items: [] };
                return tmp_19;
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
              }[keyof T] = player as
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
            const tmp:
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
            return tmp;
        } else {
            rt.dispose(matched);
            const tmp_2:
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
            return tmp_2;
        }
    }
}
function takeTurn<T, U>(
    player: Lens<
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] },
        | { readonly tag: 'Empty'; readonly items: readonly [] }
        | { readonly tag: 'O'; readonly items: readonly [] }
        | { readonly tag: 'X'; readonly items: readonly [] }
    >,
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
    const settle = (result: null): null => {
        drain(false);
        return result;
    };
    try {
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
            > = rt.borrow<
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] },
                | { readonly tag: 'Empty'; readonly items: readonly [] }
                | { readonly tag: 'O'; readonly items: readonly [] }
                | { readonly tag: 'X'; readonly items: readonly [] }
            >(player_2 as Lens<unknown, unknown>, []);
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
                let result:
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | { readonly tag: 'O'; readonly items: readonly [] }
                    | { readonly tag: 'X'; readonly items: readonly [] };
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
            const tmp_5 = _kw_symbol(tmp_4);
            const tmp_6: string = '' + scalarDisplay(tmp_5) + ', pick a square (1-9): ';
            const tmp_7: string = tmp(tmp_6);
            input = tmp_7;

            const tmp_8: string = (() => {
                const value = input as string;
                input = EMPTY;
                return value;
            })();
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
                        const tmp_10: (a0: string) => null = (a0: string): null => (
                            rt.print(a0),
                            null
                        );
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
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        > = rt.borrow<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >(player_2 as Lens<unknown, unknown>, []);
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
                        >(board_2 as Lens<unknown, unknown>, []);
                        pending.push({
                            ok: () => {
                                tmp_13.finish();
                                tmp_12.finish();
                            },
                            lens: () => {
                                tmp_13.finish();
                                tmp_12.finish();
                            },
                            prepare: () => {},
                            raised: () => {
                                tmp_13.finish();
                                tmp_12.finish();
                            },
                        });
                        tmp_12.replace(
                            tmp_12.peek() as
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] } as unknown as
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] },
                        );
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
                        player = tmp_12 as unknown as Lens<
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] },
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] }
                        >;
                        board = tmp_13 as unknown as Lens<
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
                        const tmp_14: (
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
                        const tmp_15: Lens<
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
                        const tmp_16: Lens<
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
                        > = rt.project<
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
                            rt.ref<unknown, unknown>(
                                () => square,
                                (v) => {
                                    square = v;
                                },
                            ),
                            [],
                        );
                        const tmp_17: (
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
                        const tmp_18:
                            | { readonly tag: 'C0'; readonly items: readonly [] }
                            | { readonly tag: 'C1'; readonly items: readonly [] }
                            | { readonly tag: 'C2'; readonly items: readonly [] }
                            | { readonly tag: 'C3'; readonly items: readonly [] }
                            | { readonly tag: 'C4'; readonly items: readonly [] }
                            | { readonly tag: 'C5'; readonly items: readonly [] }
                            | { readonly tag: 'C6'; readonly items: readonly [] }
                            | { readonly tag: 'C7'; readonly items: readonly [] }
                            | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
                            tmp_16.replace(
                                tmp_16.peek() as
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
                            let result:
                                | { readonly tag: 'C0'; readonly items: readonly [] }
                                | { readonly tag: 'C1'; readonly items: readonly [] }
                                | { readonly tag: 'C2'; readonly items: readonly [] }
                                | { readonly tag: 'C3'; readonly items: readonly [] }
                                | { readonly tag: 'C4'; readonly items: readonly [] }
                                | { readonly tag: 'C5'; readonly items: readonly [] }
                                | { readonly tag: 'C6'; readonly items: readonly [] }
                                | { readonly tag: 'C7'; readonly items: readonly [] }
                                | { readonly tag: 'C8'; readonly items: readonly [] };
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
                        const tmp_19:
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
                            tmp_15.replace(
                                tmp_15.peek() as Vector<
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
                                    U
                                >(tmp_18, tmp_15);
                            } catch (error) {
                                if (!(error instanceof LaminarThrow)) throw error;
                                tmp_15.finish();
                                rt.dispose(tmp_14);
                                throw error;
                            }
                            tmp_15.finish();
                            return result;
                        })();
                        const tmp_20:
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } = {
                            tag: 'Empty',
                            items: [],
                        };
                        const tmp_21: boolean = tmp_14(tmp_19, tmp_20);
                        {
                            const matched: boolean = tmp_21 as boolean;
                            if (matched) {
                                const tmp_22: (a0: string) => null = (a0: string): null => (
                                    rt.print(a0),
                                    null
                                );
                                const tmp_23: string = 'That square is taken.';
                                (() => {
                                    let result: null;
                                    try {
                                        result = tmp_22(tmp_23);
                                    } catch (error) {
                                        if (!(error instanceof LaminarThrow)) throw error;
                                        throw error;
                                    }
                                    return result;
                                })();
                                const tmp_24: Lens<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] },
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                > = rt.borrow<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] },
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                >(player_2 as Lens<unknown, unknown>, []);
                                const tmp_25: Lens<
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
                                pending.push({
                                    ok: () => {
                                        tmp_25.finish();
                                        tmp_24.finish();
                                    },
                                    lens: () => {
                                        tmp_25.finish();
                                        tmp_24.finish();
                                    },
                                    prepare: () => {},
                                    raised: () => {
                                        tmp_25.finish();
                                        tmp_24.finish();
                                    },
                                });
                                tmp_24.replace(
                                    tmp_24.peek() as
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
                                tmp_25.replace(
                                    tmp_25.peek() as Vector<
                                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                                        | { readonly tag: 'O'; readonly items: readonly [] }
                                        | { readonly tag: 'X'; readonly items: readonly [] }
                                    > as unknown as Vector<
                                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                                        | { readonly tag: 'O'; readonly items: readonly [] }
                                        | { readonly tag: 'X'; readonly items: readonly [] }
                                    >,
                                );
                                player = tmp_24 as unknown as Lens<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] },
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                >;
                                board = tmp_25 as unknown as Lens<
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
                                const tmp_27: (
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
                                const tmp_28:
                                    | { readonly tag: 'C0'; readonly items: readonly [] }
                                    | { readonly tag: 'C1'; readonly items: readonly [] }
                                    | { readonly tag: 'C2'; readonly items: readonly [] }
                                    | { readonly tag: 'C3'; readonly items: readonly [] }
                                    | { readonly tag: 'C4'; readonly items: readonly [] }
                                    | { readonly tag: 'C5'; readonly items: readonly [] }
                                    | { readonly tag: 'C6'; readonly items: readonly [] }
                                    | { readonly tag: 'C7'; readonly items: readonly [] }
                                    | { readonly tag: 'C8'; readonly items: readonly [] } = (() => {
                                    const value = square as
                                        | { readonly tag: 'C0'; readonly items: readonly [] }
                                        | { readonly tag: 'C1'; readonly items: readonly [] }
                                        | { readonly tag: 'C2'; readonly items: readonly [] }
                                        | { readonly tag: 'C3'; readonly items: readonly [] }
                                        | { readonly tag: 'C4'; readonly items: readonly [] }
                                        | { readonly tag: 'C5'; readonly items: readonly [] }
                                        | { readonly tag: 'C6'; readonly items: readonly [] }
                                        | { readonly tag: 'C7'; readonly items: readonly [] }
                                        | { readonly tag: 'C8'; readonly items: readonly [] };
                                    square = EMPTY;
                                    return value;
                                })();
                                const tmp_29 = slot(tmp_28);
                                const tmp_30: Lens<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] },
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                > = (() => {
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
                                    let result: Lens<
                                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                                        | { readonly tag: 'O'; readonly items: readonly [] }
                                        | { readonly tag: 'X'; readonly items: readonly [] },
                                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                                        | { readonly tag: 'O'; readonly items: readonly [] }
                                        | { readonly tag: 'X'; readonly items: readonly [] }
                                    >;
                                    try {
                                        result = tmp_27(tmp_29, tmp_26);
                                    } catch (error) {
                                        if (!(error instanceof LaminarThrow)) throw error;
                                        tmp_26.finish();
                                        throw error;
                                    }
                                    return rt.scoped(result, () => {
                                        tmp_26.finish();
                                    });
                                })();
                                const tmp_31: Lens<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] },
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                > = rt.borrow<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] },
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                >(player_2 as Lens<unknown, unknown>, []);
                                const tmp_32: (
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
                                const tmp_33:
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
                                    tmp_31.replace(
                                        tmp_31.peek() as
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
                                    let result:
                                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                                        | { readonly tag: 'O'; readonly items: readonly [] }
                                        | { readonly tag: 'X'; readonly items: readonly [] };
                                    try {
                                        result = tmp_32(tmp_31);
                                    } catch (error) {
                                        if (!(error instanceof LaminarThrow)) throw error;
                                        tmp_31.finish();
                                        throw error;
                                    }
                                    tmp_31.finish();
                                    return result;
                                })();
                                rt.swap(tmp_30, tmp_33) as
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] };
                                return settle(null);
                            }
                        }
                    }
                }
            }
        }
    } catch (error) {
        if (error instanceof LaminarThrow) drain(true);
        throw error;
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
    const settle = (
        result:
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
              }[keyof U],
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
          }[keyof U] => {
        drain(false);
        return result;
    };
    try {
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
                    tmp.finish();
                    throw error;
                }
                tmp.finish();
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
                    tmp_2.finish();
                    throw error;
                }
                tmp_2.finish();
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
                        const tmp_4: (a0: number, a1: number) => boolean = (
                            a0: number,
                            a1: number,
                        ): boolean => scalarEqual(a0, a1);
                        const tmp_5: Lens<number, number> = rt.project<number, number>(
                            rt.ref<unknown, unknown>(
                                () => turns_2,
                                (v) => {
                                    turns_2 = v;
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
                        const tmp_8: boolean = tmp_4(tmp_7, 9);
                        {
                            const matched: boolean = tmp_8 as boolean;
                            if (matched) {
                                const tmp_9:
                                    | { readonly tag: 'Draw'; readonly items: readonly [] }
                                    | {
                                          readonly tag: 'Won';
                                          readonly items: readonly [
                                              | {
                                                    readonly tag: 'Empty';
                                                    readonly items: readonly [];
                                                }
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
                                return settle(tmp_9);
                            } else {
                                const tmp_10: Lens<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] },
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                > = rt.project<
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] },
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] }
                                >(
                                    rt.ref<unknown, unknown>(
                                        () => player_2,
                                        (v) => {
                                            player_2 = v;
                                        },
                                    ),
                                    [],
                                );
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
                                (() => {
                                    tmp_10.replace(
                                        tmp_10.peek() as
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
                                    let result: null;
                                    try {
                                        result = takeTurn<unknown, T>(tmp_10, tmp_11);
                                    } catch (error) {
                                        if (!(error instanceof LaminarThrow)) throw error;
                                        tmp_11.finish();
                                        tmp_10.finish();
                                        throw error;
                                    }
                                    tmp_11.finish();
                                    tmp_10.finish();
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
                                const tmp_13:
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
                                    const value = player_2 as
                                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                                        | { readonly tag: 'O'; readonly items: readonly [] }
                                        | { readonly tag: 'X'; readonly items: readonly [] };
                                    player_2 = EMPTY;
                                    return value;
                                })();
                                const tmp_14:
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] } = other<
                                    { readonly Empty: null; readonly O: null },
                                    { readonly Empty: null }
                                >(tmp_13);
                                const tmp_15: (a0: number, a1: number) => number = (
                                    a0: number,
                                    a1: number,
                                ): number => checkedInt(a0 + a1);
                                const tmp_16: number = (() => {
                                    const value = turns_2 as number;
                                    turns_2 = EMPTY;
                                    return value;
                                })();
                                const tmp_17: number = tmp_15(tmp_16, 1);
                                pending.push({
                                    ok: () => {
                                        tmp_12.finish();
                                    },
                                    lens: () => {
                                        tmp_12.finish();
                                    },
                                    prepare: () => {},
                                    raised: () => {
                                        tmp_12.finish();
                                    },
                                });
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
                                player = tmp_14 as unknown as
                                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                                    | { readonly tag: 'O'; readonly items: readonly [] }
                                    | { readonly tag: 'X'; readonly items: readonly [] };
                                turns = tmp_17 as unknown as number;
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
                        }
                    }
                    default: {
                        owner = matched;
                        const tmp_18:
                            | { readonly tag: 'Empty'; readonly items: readonly [] }
                            | { readonly tag: 'O'; readonly items: readonly [] }
                            | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
                            const value = owner as
                                | { readonly tag: 'Empty'; readonly items: readonly [] }
                                | { readonly tag: 'O'; readonly items: readonly [] }
                                | { readonly tag: 'X'; readonly items: readonly [] };
                            owner = EMPTY;
                            return value;
                        })();
                        const tmp_19:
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
                              }[keyof U] = { tag: 'Won', items: [tmp_18] };
                        return settle(tmp_19);
                    }
                }
            }
        }
    } catch (error) {
        if (error instanceof LaminarThrow) drain(true);
        throw error;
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
    > = rt.project<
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
        rt.ref<unknown, unknown>(
            () => board,
            (v) => {
                board = v;
            },
        ),
        [],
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
            tmp_4.finish();
            throw error;
        }
        tmp_4.finish();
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
    > = rt.project<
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
        rt.ref<unknown, unknown>(
            () => result_2,
            (v) => {
                result_2 = v;
            },
        ),
        [],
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
            result = tmp_8(tmp_7);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_7.finish();
            throw error;
        }
        tmp_7.finish();
        return result;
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
                const tmp_12:
                    | { readonly tag: 'Empty'; readonly items: readonly [] }
                    | { readonly tag: 'O'; readonly items: readonly [] }
                    | { readonly tag: 'X'; readonly items: readonly [] } = (() => {
                    const value = who as
                        | { readonly tag: 'Empty'; readonly items: readonly [] }
                        | { readonly tag: 'O'; readonly items: readonly [] }
                        | { readonly tag: 'X'; readonly items: readonly [] };
                    who = EMPTY;
                    return value;
                })();
                const tmp_13 = _kw_symbol(tmp_12);
                const tmp_14: string = '' + scalarDisplay(tmp_13) + ' wins!';
                const tmp_15: null = (() => {
                    let result: null;
                    try {
                        result = tmp_11(tmp_14);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        throw error;
                    }
                    return result;
                })();
                tmp_10 = tmp_15;

                break;
            }
            case 'Draw': {
                const tmp_16: (a0: string) => null = (a0: string): null => (rt.print(a0), null);
                const tmp_17: string = "It's a draw.";
                const tmp_18: null = (() => {
                    let result: null;
                    try {
                        result = tmp_16(tmp_17);
                    } catch (error) {
                        if (!(error instanceof LaminarThrow)) throw error;
                        throw error;
                    }
                    return result;
                })();
                tmp_10 = tmp_18;

                break;
            }
        }
    }
    const tmp_19:
        | { readonly tag: 'Draw'; readonly items: readonly [] }
        | {
              readonly tag: 'Won';
              readonly items: readonly [
                  | { readonly tag: 'Empty'; readonly items: readonly [] }
                  | { readonly tag: 'O'; readonly items: readonly [] }
                  | { readonly tag: 'X'; readonly items: readonly [] },
              ];
          } = (() => {
        const value = result_2 as
            | { readonly tag: 'Draw'; readonly items: readonly [] }
            | {
                  readonly tag: 'Won';
                  readonly items: readonly [
                      | { readonly tag: 'Empty'; readonly items: readonly [] }
                      | { readonly tag: 'O'; readonly items: readonly [] }
                      | { readonly tag: 'X'; readonly items: readonly [] },
                  ];
              };
        result_2 = EMPTY;
        return value;
    })();
    return tmp_19;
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
                    const tmp_4:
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
                            const value = error_2 as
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
                                  };
                            error_2 = EMPTY;
                            return value;
                        })();
                    const tmp_5:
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
                          }[keyof T_2] = { tag: 'Failed', items: [tmp_4] };
                    return tmp_5;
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
