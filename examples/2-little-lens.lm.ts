import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarTrap, LaminarThrow, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

const rt = createRuntime({ debug: false });
function inc(x: Lens<number, number>): null {
    let x_2: unknown;
    x_2 = x;
    const tmp: Lens<null, number> = rt.borrow<null, number>(x_2 as Lens<unknown, unknown>, []);
    const tmp_2: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 + a1);
    const tmp_3: number = rt.move(rt.borrow<number, number>(x_2 as Lens<unknown, unknown>, []));
    const tmp_4: number = tmp_2(tmp_3, 1);
    const tmp_5: null = rt.swap(tmp, tmp_4) as null;
    return tmp_5;
}

function program(): number {
    let x: unknown;
    x = 2;

    const tmp: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => x,
            (v) => {
                x = v;
            },
        ),
        [],
    );
    rt.swap(tmp, 3) as number;
    const tmp_2: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => x,
            (v) => {
                x = v;
            },
        ),
        [],
    );
    (() => {
        tmp_2.replace(tmp_2.peek() as number as unknown as number);
        let result: null;
        try {
            result = inc(tmp_2);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp_2.finish();
            throw error;
        }
        tmp_2.finish();
        return result;
    })();
    const tmp_3: number = (() => {
        const value = x as number;
        x = EMPTY;
        return value;
    })();
    return tmp_3;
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
