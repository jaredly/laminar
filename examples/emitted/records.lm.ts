import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarUncaught, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, stringCharCount, stringByteCount, stringSplit, stringJoin, stringStripPrefix, markReported, reportedMarker, reportingName, LaminarThrow, LaminarTrap} from '../../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../../src/backends/ts/numeric.ts';

const rt = createRuntime({ debug: false });
function main_2(): { readonly age: number; readonly name: string } {
    let person: unknown;
    const tmp: string = 'Lam';
    const tmp_2: { readonly age: number; readonly name: string } = { ['age']: 5, ['name']: tmp };
    person = tmp_2;

    const tmp_3: Lens<
        { readonly age: number; readonly name: string },
        { readonly age: number; readonly name: string }
    > = rt.ref<
        { readonly age: number; readonly name: string },
        { readonly age: number; readonly name: string }
    >(
        () => person as { readonly age: number; readonly name: string } | Empty,
        (v) => {
            person = v;
        },
    );
    const tmp_4 = tmp_3;

    const tmp_5: string = 'Yes';
    const tmp_6: Lens<string, string> = rt.slot<string, string>(person, 'name');
    const tmp_7: string = rt.exchange(tmp_6, tmp_5) as string;

    const tmp_8: { readonly age: number; readonly name: string } = (() => {
        const value = person as { readonly age: number; readonly name: string };
        person = EMPTY;
        return value;
    })();
    return tmp_8;
}

function program(): { readonly age: number; readonly name: string } {
    return main_2();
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
