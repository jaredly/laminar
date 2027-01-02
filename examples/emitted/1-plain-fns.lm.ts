import {Char, HashMap, HashSet, StringBuilder, HashNode, HashKey, makeHashKey, Vector, EMPTY, Empty, Path, Tagged, LaminarUncaught, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, isListCell, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, stringCharCount, stringByteCount, stringSplit, stringJoin, stringStripPrefix, markReported, reportedMarker, reportingName, LaminarThrow, LaminarTrap} from '../../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, floatToBits, floatFromBits, scalarOrder, numU32, numU64} from '../../src/backends/ts/numeric.ts';

const rt = createRuntime({ debug: false });
function add5(x: number): number {
    return checkedInt(checkedInt(x + 2) + 3);
}
function width(): number {
    return 20;
}
function fib(n: number): number {
    if (n < 2) {
        return 1;
    } else {
        return checkedInt(fib(checkedInt(n - 1)) + n);
    }
}

function program(): readonly [number, number] {
    return [add5(width()), fib(5)];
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
