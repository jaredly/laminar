import {Char, HashMap, HashSet, StringBuilder, HashNode, HashKey, makeHashKey, Vector, EMPTY, Empty, Path, Tagged, LaminarUncaught, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, isListCell, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, stringCharCount, stringByteCount, stringSplit, stringJoin, stringStripPrefix, markReported, reportedMarker, reportingName, LaminarThrow, LaminarTrap} from '../../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, floatToBits, floatFromBits, scalarOrder, numU32, numU64} from '../../src/backends/ts/numeric.ts';

type List<T> =
    | { readonly tag: 'nil'; readonly items: readonly [] }
    | { readonly tag: 'cons'; readonly items: readonly [T, List<T>] };

const rt = createRuntime({ debug: false });
function bump(xs: Lens<List<number>, List<number>>): null {
    tail: while (true) {
        let xs_2: unknown;
        xs_2 = xs;
        const tmp: Lens<List<number>, List<number>> = xs_2 as unknown as Lens<
            List<number>,
            List<number>
        >;
        const tmp_2 = tmp;

        const tmp_3: Lens<List<number>, List<number>> = xs_2 as unknown as Lens<
            List<number>,
            List<number>
        >;
        {
            const cell: List<number> = rt.target(tmp_3) as List<number>;
            switch (cell['tag']) {
                case 'nil': {
                    return null;
                }
                case 'cons': {
                    const tmp_4 = rt.scalarRead<number>(cell.items[0]);
                    const tmp_5 = checkedInt(tmp_4 + 1);
                    rt.slot(cell.items, 0).replace(tmp_5);
                    const tmp_6: Lens<List<number>, List<number>> = rt.slot<
                        List<number>,
                        List<number>
                    >(cell.items, 1);
                    xs = tmp_6 as unknown as Lens<List<number>, List<number>>;
                    continue tail;
                }
            }
        }
    }
}

function program(): List<number> {
    let x: unknown;
    const tmp: List<number> = { tag: 'nil', items: [] };
    const tmp_2: List<number> = { tag: 'cons', items: [3, tmp] };
    const tmp_3: List<number> = { tag: 'cons', items: [2, tmp_2] };
    const tmp_4: List<number> = { tag: 'cons', items: [1, tmp_3] };
    x = tmp_4;

    const tmp_5: Lens<List<number>, List<number>> = rt.ref<List<number>, List<number>>(
        () => x as List<number> | Empty,
        (v) => {
            x = v;
        },
    );
    bump(tmp_5);
    const tmp_6: List<number> = (() => {
        const value = x as List<number>;
        x = EMPTY;
        return value;
    })();
    return tmp_6;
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
