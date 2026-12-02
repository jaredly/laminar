import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarTrap, LaminarThrow, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

const rt = createRuntime({ debug: false });
function add5(x: number): number {
    const tmp: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 + a1);
    const tmp_2: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
        checkedInt(a0 + a1);
    const tmp_3: number = tmp_2(x, 2);
    const tmp_4: number = tmp(tmp_3, 3);
    return tmp_4;
}
function width(): number {
    return 20;
}
function fib(n: number): number {
    let n_2: unknown;
    n_2 = n;
    const tmp: (a0: number, a1: number) => boolean = (a0: number, a1: number): boolean => a0 < a1;
    const tmp_2: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => n_2,
            (v) => {
                n_2 = v;
            },
        ),
        [],
    );
    const tmp_3: (a0: Lens<number, number>) => number = (a0: Lens<number, number>): number =>
        rt.copy(rt.read(a0));
    const tmp_4: number = (() => {
        tmp_2.replace(tmp_2.peek() as number as unknown as number);
        let result: number;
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
    const tmp_5: boolean = tmp(tmp_4, 2);
    {
        const matched: boolean = tmp_5 as boolean;
        if (matched) {
            return 1;
        } else {
            const tmp_6: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                checkedInt(a0 + a1);
            const tmp_7: (a0: number, a1: number) => number = (a0: number, a1: number): number =>
                checkedInt(a0 - a1);
            const tmp_8: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => n_2,
                    (v) => {
                        n_2 = v;
                    },
                ),
                [],
            );
            const tmp_9: (a0: Lens<number, number>) => number = (
                a0: Lens<number, number>,
            ): number => rt.copy(rt.read(a0));
            const tmp_10: number = (() => {
                tmp_8.replace(tmp_8.peek() as number as unknown as number);
                let result: number;
                try {
                    result = tmp_9(tmp_8);
                } catch (error) {
                    if (!(error instanceof LaminarThrow)) throw error;
                    tmp_8.finish();
                    throw error;
                }
                tmp_8.finish();
                return result;
            })();
            const tmp_11: number = tmp_7(tmp_10, 1);
            const tmp_12 = fib(tmp_11);
            const tmp_13: number = (() => {
                const value = n_2 as number;
                n_2 = EMPTY;
                return value;
            })();
            const tmp_14: number = tmp_6(tmp_12, tmp_13);
            return tmp_14;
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
