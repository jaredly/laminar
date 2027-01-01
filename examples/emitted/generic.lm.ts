import {Char, HashMap, HashSet, StringBuilder, HashNode, HashKey, makeHashKey, Vector, EMPTY, Empty, Path, Tagged, LaminarUncaught, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, isListCell, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, stringCharCount, stringByteCount, stringSplit, stringJoin, stringStripPrefix, markReported, reportedMarker, reportingName, LaminarThrow, LaminarTrap} from '../../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, floatToBits, floatFromBits, scalarOrder, numU32, numU64} from '../../src/backends/ts/numeric.ts';

const rt = createRuntime({ debug: false });
function identity<T>(x: T): T {
    return x;
}

function program(): readonly [number, boolean] {
    return [identity<number>(42), identity<boolean>(true)];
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
