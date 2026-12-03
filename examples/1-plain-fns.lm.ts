import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarTrap, LaminarThrow, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

const rt = createRuntime({ debug: false });
function add5(x: number): number {
    const tmp: number = checkedInt(x + 2);
    const tmp_2: number = checkedInt(tmp + 3);
    return tmp_2;
}
function width(): number {
    return 20;
}
function fib(n: number): number {
    let n_2: unknown;
    n_2 = n;
    const tmp: number = rt.scalarRead<number>(n_2);
    const tmp_2: boolean = tmp < 2;
    {
        const matched: boolean = tmp_2 as boolean;
        if (matched) {
            return 1;
        } else {
            const tmp_3: number = rt.scalarRead<number>(n_2);
            const tmp_4: number = checkedInt(tmp_3 - 1);
            const tmp_5 = fib(tmp_4);
            const tmp_6: number = (() => {
                const value = n_2 as number;
                n_2 = EMPTY;
                return value;
            })();
            const tmp_7: number = checkedInt(tmp_5 + tmp_6);
            return tmp_7;
        }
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
