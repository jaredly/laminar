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
    const tmp: Lens<number, number> = rt.project<number, number>(
        rt.ref<unknown, unknown>(
            () => n_2,
            (v) => {
                n_2 = v;
            },
        ),
        [],
    );
    const tmp_2: (a0: Lens<number, number>) => number = (a0: Lens<number, number>): number =>
        rt.copy(rt.read(a0));
    const tmp_3: number = (() => {
        tmp.replace(tmp.peek() as number as unknown as number);
        let result: number;
        try {
            result = tmp_2(tmp);
        } catch (error) {
            if (!(error instanceof LaminarThrow)) throw error;
            tmp.finish();
            throw error;
        }
        tmp.finish();
        return result;
    })();
    const tmp_4: boolean = tmp_3 < 2;
    {
        const matched: boolean = tmp_4 as boolean;
        if (matched) {
            return 1;
        } else {
            const tmp_5: Lens<number, number> = rt.project<number, number>(
                rt.ref<unknown, unknown>(
                    () => n_2,
                    (v) => {
                        n_2 = v;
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
            const tmp_8: number = checkedInt(tmp_7 - 1);
            const tmp_9 = fib(tmp_8);
            const tmp_10: number = (() => {
                const value = n_2 as number;
                n_2 = EMPTY;
                return value;
            })();
            const tmp_11: number = checkedInt(tmp_9 + tmp_10);
            return tmp_11;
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
