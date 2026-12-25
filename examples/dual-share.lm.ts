import {Char, Vector, EMPTY, Empty, Path, Tagged, LaminarUncaught, HostRequest, HostReply, Request, Run, SchedulerTask, Channel, Lens, TsHost, RuntimeOptions, createRuntime, resultProtocol, caughtValue, recordRest, RuntimeList, stringChars, markReported, reportedMarker, reportingName, LaminarThrow, LaminarTrap} from '../src/backends/ts/runtime.ts';
import {Num, checkedInt, scalarError, numInt, numFloat, numExact, numU8, wordBits, scalarEqual, scalarDisplay, scalarDescribe, roundInt, scalarOrder, numU32, numU64} from '../src/backends/ts/numeric.ts';

type List<T> =
    | { readonly tag: 'nil'; readonly items: readonly [] }
    | { readonly tag: 'cons'; readonly items: readonly [T, List<T>] };

const rt = createRuntime({ debug: false });
function sum(xs: List<number>): number {
    let xs_2: unknown;
    let head: unknown;
    let tail: unknown;
    xs_2 = xs;
    const tmp: List<number> = rt.scalarRead<List<number>>(xs_2);
    {
        const matched: List<number> = tmp as List<number>;
        switch (matched['tag']) {
            case 'nil': {
                return 0;
            }
            case 'cons': {
                head = matched.items[0];
                tail = matched.items[1];

                return checkedInt(
                    rt.scalarRead<number>(head) + sum(rt.scalarRead<List<number>>(tail)),
                );
            }
        }
    }
}
function bump(xs: Lens<List<number>, List<number>>): null {
    const pending: { ok: () => void; lens: () => void; prepare: () => void; raised: () => void }[] =
        [];
    const drain = (raised: boolean, lens = false) => {
        while (pending.length) {
            const step = pending.pop()!;
            if (raised) step.raised();
            else if (lens) step.lens();
            else step.ok();
        }
    };
    const settle = (result: null): null => {
        drain(false);
        return result;
    };
    try {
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
                const matched: List<number> = rt.read(tmp_3) as List<number>;
                switch (matched['tag']) {
                    case 'nil': {
                        tmp_3.replace(
                            markReported({ tag: 'nil', items: [] }, undefined) as unknown as never,
                        );
                        return settle(null);
                    }
                    case 'cons': {
                        let head: readonly [number, List<number>] | Empty = [
                            matched.items[0],
                            matched.items[1],
                        ] as readonly [number, List<number>];
                        const tmp_5 = () => {
                            tmp_3.replace(
                                markReported(
                                    {
                                        tag: 'cons',
                                        items: [
                                            (head as readonly [number, List<number>])[0],
                                            (head as readonly [number, List<number>])[1],
                                        ],
                                    },
                                    undefined,
                                ) as unknown as never,
                            );
                        };
                        const tmp_6: number = rt.slot(head, 0).replace(EMPTY) as number;
                        const tmp_7 = checkedInt(tmp_6 + 1);
                        rt.slot(head, 0).replace(tmp_7);
                        const tmp_8: Lens<List<number>, List<number>> = rt.slot<
                            List<number>,
                            List<number>
                        >(head, 1);
                        {
                            const complete = () => {
                                tmp_5();
                            };
                            pending.push({
                                ok: complete,
                                lens: complete,
                                prepare: () => {},
                                raised: () => {},
                            });
                        }
                        xs = tmp_8 as unknown as Lens<List<number>, List<number>>;
                        continue tail;
                    }
                }
            }
        }
    } catch (error) {
        if (error instanceof LaminarThrow) drain(true);
        throw error;
    }
}

function program(): readonly [number, number, number] {
    let xs: unknown;
    let copy: unknown;
    const tmp: List<number> = { tag: 'nil', items: [] };
    const tmp_2: List<number> = { tag: 'cons', items: [3, tmp] };
    const tmp_3: List<number> = { tag: 'cons', items: [2, tmp_2] };
    const tmp_4: List<number> = { tag: 'cons', items: [1, tmp_3] };
    xs = tmp_4;

    const tmp_5: List<number> = rt.copy(rt.scalarRead<List<number>>(xs));
    copy = tmp_5;

    const tmp_6: Lens<List<number>, List<number>> = rt.ref<List<number>, List<number>>(
        () => copy as List<number> | Empty,
        (v) => {
            copy = v;
        },
    );
    bump(tmp_6);
    const tmp_7: List<number> = rt.scalarRead<List<number>>(xs);
    const tmp_8 = sum(tmp_7);
    const tmp_9: List<number> = (() => {
        const value = copy as List<number>;
        copy = EMPTY;
        return value;
    })();
    const tmp_13: readonly [number, number, number] = [
        tmp_8,
        sum(tmp_9),
        sum(rt.scalarRead<List<number>>(xs)),
    ];
    return tmp_13;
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
