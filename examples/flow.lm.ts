import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarTrap, LaminarThrow, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

type List<T> =
    | { readonly tag: 'nil'; readonly items: readonly [] }
    | { readonly tag: 'cons'; readonly items: readonly [T, List<T>] };
type T_2 = unknown;
const rt = createRuntime({ debug: false });
function split(c: Char, xs: List<Char>): readonly [List<Char>, List<Char>] {
    let x: unknown;
    let xs_3: unknown;
    let y: unknown;
    let z: unknown;
    {
        const matched: List<Char> = xs as List<Char>;
        switch (matched['tag']) {
            case 'nil': {
                const tmp: List<Char> = { tag: 'nil', items: [] };
                const tmp_2: List<Char> = { tag: 'nil', items: [] };
                return [tmp, tmp_2];
            }
            case 'cons': {
                x = matched.items[0];
                xs_3 = matched.items[1];
                const tmp_4 = rt.scalarRead<Char>(x);
                const tmp_5: boolean = scalarEqual(tmp_4, c);
                if (tmp_5) {
                    const tmp_6: List<Char> = { tag: 'nil', items: [] };
                    const tmp_7: List<Char> = (() => {
                        const value = xs_3 as List<Char>;
                        xs_3 = EMPTY;
                        return value;
                    })();
                    return [tmp_6, tmp_7];
                } else {
                    const tmp_9: List<Char> = (() => {
                        const value = xs_3 as List<Char>;
                        xs_3 = EMPTY;
                        return value;
                    })();
                    const tmp_10: readonly [List<Char>, List<Char>] = split(c, tmp_9);
                    y = tmp_10[0];
                    z = tmp_10[1];

                    const tmp_11: Char = (() => {
                        const value = x as Char;
                        x = EMPTY;
                        return value;
                    })();
                    const tmp_12: List<Char> = (() => {
                        const value = y as List<Char>;
                        y = EMPTY;
                        return value;
                    })();
                    const tmp_13: List<Char> = { tag: 'cons', items: [tmp_11, tmp_12] };
                    const tmp_14: List<Char> = (() => {
                        const value = z as List<Char>;
                        z = EMPTY;
                        return value;
                    })();
                    return [tmp_13, tmp_14];
                }
            }
        }
    }
}
function splitMany(c: Char, xs: List<Char>): List<List<Char>> {
    let word: unknown;
    let word_2: unknown;
    let tail: unknown;
    const tmp: readonly [List<Char>, List<Char>] = split(c, xs);
    {
        const matched: readonly [List<Char>, List<Char>] = tmp as readonly [List<Char>, List<Char>];
        if (true && matched[1].tag === 'nil' && true) {
            word = matched[0];
            const tmp_2: List<Char> = (() => {
                const value = word as List<Char>;
                word = EMPTY;
                return value;
            })();
            const tmp_3: List<List<Char>> = { tag: 'nil', items: [] };
            const tmp_4: List<List<Char>> = { tag: 'cons', items: [tmp_2, tmp_3] };
            return tmp_4;
        } else {
            word_2 = matched[0];
            tail = matched[1];
            const tmp_5: List<Char> = (() => {
                const value = word_2 as List<Char>;
                word_2 = EMPTY;
                return value;
            })();
            const tmp_6: List<Char> = (() => {
                const value = tail as List<Char>;
                tail = EMPTY;
                return value;
            })();
            const tmp_7: List<List<Char>> = splitMany(c, tmp_6);
            const tmp_8: List<List<Char>> = { tag: 'cons', items: [tmp_5, tmp_7] };
            return tmp_8;
        }
    }
}
function range(n: number): List<number> {
    let n_3: unknown;
    {
        const matched: number = n as number;
        if (scalarEqual(matched, 0)) {
            const tmp: List<number> = { tag: 'nil', items: [] };
            return tmp;
        } else {
            n_3 = matched;
            const tmp_2 = rt.scalarRead<number>(n_3);
            const tmp_3: number = (() => {
                const value = n_3 as number;
                n_3 = EMPTY;
                return value;
            })();
            const tmp_4 = checkedInt(tmp_3 - 1);
            const tmp_5: List<number> = range(tmp_4);
            const tmp_6: List<number> = { tag: 'cons', items: [tmp_2, tmp_5] };
            return tmp_6;
        }
    }
}

function program() {
    ((): readonly [List<Char>, List<Char>] => {
        const tmp: Char = new Char(32);
        const tmp_2: (a0: string) => List<Char> = (a0: string): List<Char> => stringChars(a0);
        const tmp_3: string = 'One two';
        const tmp_4: List<Char> = tmp_2(tmp_3);
        return split(tmp, tmp_4);
    })();
    ((): readonly [List<Char>, List<Char>] => {
        const tmp: (a0: string) => List<Char> = (a0: string): List<Char> => stringChars(a0);
        const tmp_2: string = 'One';
        const tmp_3: List<Char> = tmp(tmp_2);
        const tmp_4: (a0: string) => List<Char> = (a0: string): List<Char> => stringChars(a0);
        const tmp_5: string = 'two';
        const tmp_6: List<Char> = tmp_4(tmp_5);
        return [tmp_3, tmp_6];
    })();
    ((): readonly [List<Char>, List<Char>] => {
        const tmp: Char = new Char(32);
        const tmp_2: (a0: string) => List<Char> = (a0: string): List<Char> => stringChars(a0);
        const tmp_3: string = 'nope';
        const tmp_4: List<Char> = tmp_2(tmp_3);
        return split(tmp, tmp_4);
    })();
    ((): readonly [List<Char>, List<T_2>] => {
        const tmp: (a0: string) => List<Char> = (a0: string): List<Char> => stringChars(a0);
        const tmp_2: string = 'nope';
        const tmp_3: List<Char> = tmp(tmp_2);
        const tmp_4: List<T_2> = { tag: 'nil', items: [] };
        return [tmp_3, tmp_4];
    })();
    ((): List<List<Char>> => {
        const tmp: Char = new Char(32);
        const tmp_2: (a0: string) => List<Char> = (a0: string): List<Char> => stringChars(a0);
        const tmp_3: string = 'A B C';
        const tmp_4: List<Char> = tmp_2(tmp_3);
        return splitMany(tmp, tmp_4);
    })();
    ((): readonly [List<string>, List<string>, List<string>] => {
        const tmp: string = 'A';
        const tmp_2: List<string> = { tag: 'nil', items: [] };
        const tmp_3: List<string> = { tag: 'cons', items: [tmp, tmp_2] };
        const tmp_4: string = 'B';
        const tmp_5: List<string> = { tag: 'nil', items: [] };
        const tmp_6: List<string> = { tag: 'cons', items: [tmp_4, tmp_5] };
        const tmp_7: string = 'C';
        const tmp_8: List<string> = { tag: 'nil', items: [] };
        const tmp_9: List<string> = { tag: 'cons', items: [tmp_7, tmp_8] };
        return [tmp_3, tmp_6, tmp_9];
    })();
    ((): readonly [string, number] => {
        const tmp: string = 'This source file has the following average number of words per line:';
        return [tmp, 2];
    })();
    ((): number => {
        const tmp = 3.4 + 1.2;
        return tmp;
    })();
    ((): number => {
        return 4.6;
    })();
    ((): List<number> => {
        return range(10);
    })();
    return ((): List<number> => {
        const tmp: List<number> = { tag: 'nil', items: [] };
        const tmp_2: List<number> = { tag: 'cons', items: [1, tmp] };
        const tmp_3: List<number> = { tag: 'cons', items: [2, tmp_2] };
        const tmp_4: List<number> = { tag: 'cons', items: [3, tmp_3] };
        const tmp_5: List<number> = { tag: 'cons', items: [4, tmp_4] };
        const tmp_6: List<number> = { tag: 'cons', items: [5, tmp_5] };
        const tmp_7: List<number> = { tag: 'cons', items: [6, tmp_6] };
        const tmp_8: List<number> = { tag: 'cons', items: [7, tmp_7] };
        const tmp_9: List<number> = { tag: 'cons', items: [8, tmp_8] };
        const tmp_10: List<number> = { tag: 'cons', items: [9, tmp_9] };
        const tmp_11: List<number> = { tag: 'cons', items: [10, tmp_10] };
        return tmp_11;
    })();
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
