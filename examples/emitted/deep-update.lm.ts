import {Char, HashMap, HashSet, StringBuilder, HashNode, HashKey, makeHashKey, Vector, EMPTY, Empty, Path, Tagged, LaminarUncaught, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, isListCell, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, stringCharCount, stringByteCount, stringSplit, stringJoin, stringStripPrefix, markReported, reportedMarker, reportingName, LaminarThrow, LaminarTrap} from '../../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, floatToBits, floatFromBits, scalarOrder, numU32, numU64} from '../../src/backends/ts/numeric.ts';

type List<T> =
    | { readonly tag: 'nil'; readonly items: readonly [] }
    | { readonly tag: 'cons'; readonly items: readonly [T, List<T>] };
type Option<T> =
    | { readonly tag: 'Some'; readonly items: readonly [T] }
    | { readonly tag: 'None'; readonly items: readonly [] };

const rt = createRuntime({ debug: false });
function replace<T>(needle: T, repl: T, lst: Lens<List<T>, List<T>>): null {
    tail: while (true) {
        let needle_2: unknown;
        let repl_2: unknown;
        let lst_2: unknown;
        needle_2 = needle;
        repl_2 = repl;
        lst_2 = lst;
        const tmp: Lens<List<T>, List<T>> = lst_2 as unknown as Lens<List<T>, List<T>>;
        const tmp_2 = tmp;

        const tmp_3: Lens<List<T>, List<T>> = lst_2 as unknown as Lens<List<T>, List<T>>;
        {
            const cell: List<T> = rt.target(tmp_3) as List<T>;
            switch (cell['tag']) {
                case 'cons': {
                    const tmp_4: T = rt.copy(rt.scalarRead<T>(cell.items[0]));
                    const tmp_5: T = rt.copy(rt.scalarRead<T>(needle_2));
                    const tmp_6: boolean = scalarEqual(tmp_4, tmp_5);
                    {
                        const matched: boolean = tmp_6 as boolean;
                        if (matched) {
                            const tmp_7: T = (() => {
                                const value = repl_2 as T;
                                repl_2 = EMPTY;
                                return value;
                            })();
                            rt.slot(cell.items, 0).replace(tmp_7);

                            return null;
                        } else {
                            const tmp_8: T = (() => {
                                const value = needle_2 as T;
                                needle_2 = EMPTY;
                                return value;
                            })();
                            const tmp_9: T = (() => {
                                const value = repl_2 as T;
                                repl_2 = EMPTY;
                                return value;
                            })();
                            const tmp_10: Lens<List<T>, List<T>> = rt.slot<List<T>, List<T>>(
                                cell.items,
                                1,
                            );
                            needle = tmp_8 as unknown as T;
                            repl = tmp_9 as unknown as T;
                            lst = tmp_10 as unknown as Lens<List<T>, List<T>>;
                            continue tail;
                        }
                    }
                }
                case 'nil': {
                    return null;
                }
            }
        }
    }
}
function find<T>(needle: T, lst: Lens<List<T>, List<T>>): Lens<Option<T>, Option<T>> {
    tail: while (true) {
        let needle_2: unknown;
        let lst_2: unknown;
        needle_2 = needle;
        lst_2 = lst;
        const tmp: Lens<List<T>, List<T>> = lst_2 as unknown as Lens<List<T>, List<T>>;
        const tmp_2 = tmp;

        const tmp_3: Lens<List<T>, List<T>> = lst_2 as unknown as Lens<List<T>, List<T>>;
        {
            const cell: List<T> = rt.target(tmp_3) as List<T>;
            switch (cell['tag']) {
                case 'cons': {
                    const tmp_4: T = rt.copy(rt.scalarRead<T>(cell.items[0]));
                    const tmp_5: T = rt.copy(rt.scalarRead<T>(needle_2));
                    const tmp_6: boolean = scalarEqual(tmp_4, tmp_5);
                    {
                        const matched: boolean = tmp_6 as boolean;
                        if (matched) {
                            const tmp_7: Lens<T, T> = rt.slot<T, T>(cell.items, 0);
                            return rt.scoped(
                                rt.constructorLens('Some', [tmp_7] as const, undefined) as Lens<
                                    Option<T>,
                                    Option<T>
                                >,
                                () => {},
                            );
                        } else {
                            const tmp_8: T = (() => {
                                const value = needle_2 as T;
                                needle_2 = EMPTY;
                                return value;
                            })();
                            const tmp_9: Lens<List<T>, List<T>> = rt.slot<List<T>, List<T>>(
                                cell.items,
                                1,
                            );
                            needle = tmp_8 as unknown as T;
                            lst = tmp_9 as unknown as Lens<List<T>, List<T>>;
                            continue tail;
                        }
                    }
                }
                case 'nil': {
                    return rt.scoped(
                        rt.constructorLens('None', [] as const, undefined) as Lens<
                            Option<T>,
                            Option<T>
                        >,
                        () => {},
                    );
                }
            }
        }
    }
}

function program(): List<number> {
    let x: unknown;
    let tmp_10: unknown;
    const tmp: List<number> = { tag: 'nil', items: [] };
    const tmp_2: List<number> = { tag: 'cons', items: [4, tmp] };
    const tmp_3: List<number> = { tag: 'cons', items: [3, tmp_2] };
    const tmp_4: List<number> = { tag: 'cons', items: [2, tmp_3] };
    const tmp_5: List<number> = { tag: 'cons', items: [1, tmp_4] };
    x = tmp_5;

    const tmp_6: Lens<List<number>, List<number>> = rt.ref<List<number>, List<number>>(
        () => x as List<number> | Empty,
        (v) => {
            x = v;
        },
    );
    replace<number>(2, 5, tmp_6);
    const tmp_7: Lens<List<number>, List<number>> = rt.ref<List<number>, List<number>>(
        () => x as List<number> | Empty,
        (v) => {
            x = v;
        },
    );
    const tmp_8: Lens<Option<number>, Option<number>> = find<number>(3, tmp_7);
    const tmp_9 = tmp_8;

    tmp_10 = tmp_9;

    const tmp_11: Lens<Option<number>, Option<number>> = tmp_10 as unknown as Lens<
        Option<number>,
        Option<number>
    >;
    let tmp_12: null;
    {
        const cell: Option<number> = rt.target(tmp_11) as Option<number>;
        switch (cell['tag']) {
            case 'Some': {
                rt.slot(cell.items, 0).replace(3);
                let tmp_13: null;
                tmp_13 = null;
                tmp_12 = tmp_13;
                break;
            }
            case 'None': {
                tmp_12 = null;
                break;
            }
        }
    }
    tmp_9.finish();

    const tmp_14: List<number> = (() => {
        const value = x as List<number>;
        x = EMPTY;
        return value;
    })();
    return tmp_14;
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
