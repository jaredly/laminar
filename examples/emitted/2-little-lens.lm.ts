import {Char, HashMap, HashSet, StringBuilder, HashNode, HashKey, makeHashKey, Vector, EMPTY, Empty, Path, Tagged, LaminarUncaught, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, isListCell, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, stringCharCount, stringByteCount, stringSplit, stringJoin, stringStripPrefix, markReported, reportedMarker, reportingName, LaminarThrow, LaminarTrap} from '../../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, floatToBits, floatFromBits, scalarOrder, numU32, numU64} from '../../src/backends/ts/numeric.ts';

const rt = createRuntime({ debug: false });
function inc(x: Lens<number, number>): null {
    const tmp = rt.read(x);
    const tmp_2 = checkedInt(tmp + 1);
    x.replace(tmp_2);
    return null;
}

function program(): number {
    let x: number | Empty;
    x = 2;

    x = 3;
    const tmp: Lens<number, number> = rt.ref<number, number>(
        () => x,
        (v) => {
            x = v;
        },
    );
    inc(tmp);
    return rt.scalarRead<number>(x);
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
