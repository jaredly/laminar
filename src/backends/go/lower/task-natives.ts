/**
 * Tasks and channels in generated Go (docs/done/async-plan.md, phase 5). A task is a goroutine with
 * a context of its own, which is done once the task is cancelled. Whatever may be cancelled is
 * given it as a hidden parameter (`Names.taskParameters`), and what waits selects on it. A context
 * that is never done stands for a mask, so neither knows of one. Under ABI 3 that context is the
 * instance's, which is done once the instance is stopped: by a panic in any task, or by `Destroy`.
 *
 * Tasks run in parallel. What one does before it hands over a value, or finishes, happens before
 * what the other side does with that.
 */
import type { Expr } from '@/src/backend/imperative/code.ts';
import { importNode } from '../reachable.ts';
import type { Statement } from '../syntax.ts';
import { goText } from './code.ts';
import { handleTable, returnUnit, type HostCall } from './host-calls.ts';
import { declareState, hotName, messageLayout, onInstance, stateValue } from './hot.ts';
import { unsupported } from './layouts.ts';
import type { GoLowering } from './module.ts';
import { cancelled, type NativeFunction } from './native-failures.ts';

/**
 * A cancelled task is told before it does anything, even if it would not have to wait. A `select`
 * cannot see to that, as it takes any case that is ready.
 */
const leaveFirst = (low: GoLowering, result: string): Statement => ({
    head: 'if task.Err() != nil',
    body: leaves(low, result),
});

/**
 * What a wait does once its task is done, which gives `result` if the task is cancelled. The tasks
 * of an instance that is stopped are done too, and go no further.
 */
const leaves = (low: GoLowering, result: string): string[] => [
    ...(low.reference?.scheduler ? [onInstance(low, 'proceed')] : []),
    `return ${result}`,
];
/** The same as a case of a `select`. */
const leaving = (low: GoLowering, result: string): string[] => [
    'case <-task.Done():',
    ...leaves(low, result).map((line) => `\t${line}`),
];

/** The channel that `handle` names, in the local `channel`. */
const findChannel: Statement[] = [
    'channel, ok := hostLookup(handle).(chan any)',
    { head: 'if !ok', body: ['panic("not a channel handle")'] },
];

/** `value` as what a channel or a finished task carries, which is the same for every type. */
const message = (low: GoLowering, layout: string, value: Expr): Expr =>
    low.hot
        ? low.code
              .go`${hotName(low.hot, 'HotBox')}[${low.names.type(layout)}](${messageLayout(low, layout)}, ${value})`
        : value;

/** The value of layout `layout` that a message carries. */
const contents = (low: GoLowering, layout: string, carried: string): Expr => {
    const type = low.names.type(layout);
    return low.hot
        ? `*(*${type})(${hotName(low.hot, 'HotUnbox')}(${messageLayout(low, layout)}, ${carried}))`
        : `${carried}.(${type})`;
};

/** `sleep`, which gives whether it slept to the end. */
export function sleep(n: NativeFunction): void {
    const { hostFunction, hostImports } = n.low.registry;
    hostImports.add('time');
    const helper = hostFunction('hostSleep', () => ({
        signature: 'func hostSleep(task context.Context, milliseconds int64) bool',
        uses: [importNode('context'), importNode('time')],
        body: [
            leaveFirst(n.low, 'false'),
            'timer := time.NewTimer(time.Duration(milliseconds) * time.Millisecond)',
            'defer timer.Stop()',
            'select {',
            'case <-timer.C:',
            '\treturn true',
            ...leaving(n.low, 'false'),
            '}',
        ],
    }));
    finishUnlessCancelled(n, `${helper}(task, arg0)`);
}

/** One Go channel type carries every `Chan(a)`: the checker keeps each to one type. */
export function chanNew({ low }: HostCall): Expr {
    handleTable(low);
    const helper = low.registry.hostFunction('hostChanNew', () => ({
        signature: 'func hostChanNew() int64',
        uses: ['hostRegister'],
        body: ['return hostRegister(make(chan any))'],
    }));
    return low.code.go`${helper}()`;
}

const sending = (n: NativeFunction, task: string): Expr => {
    const { low, abi } = n;
    handleTable(low);
    const helper = low.registry.hostFunction('hostChanSend', () => ({
        signature: 'func hostChanSend(task context.Context, handle int64, value any) bool',
        uses: ['hostLookup', importNode('context')],
        body: [
            ...findChannel,
            leaveFirst(low, 'false'),
            'select {',
            'case channel <- value:',
            '\treturn true',
            ...leaving(low, 'false'),
            '}',
        ],
    }));
    return low.code.go`${helper}(${task}, arg0, ${message(low, abi.arguments[1]!, 'arg1')})`;
};

export const chanSend = (n: NativeFunction): void => finishUnlessCancelled(n, sending(n, 'task'));

/**
 * The send of a value that is not `Droppable`, which being cancelled would lose. It says that it
 * may be cancelled and never is: the task is told at its next wait.
 */
export function chanSendLinear(n: NativeFunction): void {
    const { code, names } = n.low;
    n.body.push(
        sending(n, names.noTask()),
        code.go`return ${code.returning(n.abi, code.zero(n.abi.result))}`,
    );
}

export function chanRecv(n: NativeFunction): void {
    handleTable(n.low);
    const helper = n.low.registry.hostFunction('hostChanRecv', () => ({
        signature: 'func hostChanRecv(task context.Context, handle int64) (any, bool)',
        uses: ['hostLookup', importNode('context')],
        body: [
            ...findChannel,
            leaveFirst(n.low, 'nil, false'),
            'select {',
            'case value := <-channel:',
            '\treturn value, true',
            ...leaving(n.low, 'nil, false'),
            '}',
        ],
    }));
    receive(n, `${helper}(task, arg0)`);
}

/** Returns nothing, or throws if `wait` is false, which says that the task was cancelled. */
function finishUnlessCancelled(n: NativeFunction, wait: Expr): void {
    const { go, returning, zero } = n.low.code;
    n.body.push(
        { head: goText`if !${wait}`, body: cancelled(n) },
        go`return ${returning(n.abi, zero(n.abi.result))}`,
    );
}

/** Returns what `wait` gives, or throws if it says that the task was cancelled. */
function receive(n: NativeFunction, wait: Expr): void {
    const { go, returning } = n.low.code;
    n.body.push(
        go`received, ok := ${wait}`,
        { head: 'if !ok', body: cancelled(n) },
        go`return ${returning(n.abi, contents(n.low, n.abi.result, 'received'))}`,
    );
}

/**
 * What the handle of a task names. `Finished` is closed once `Result` holds what the task gave,
 * or once it has unwound. `Order` is then how many tasks had finished, and not 0, and `Failed` says
 * that `Result` is what it threw. `Tell` is how who waits for the task, of whom there is one at
 * most, hears of that. It is called with `hostMu` held, which guards `Order` and `Tell`. It is an alias, so that it is one type in every version of a program that is replaced while
 * it runs.
 */
function declareTask(low: GoLowering): string {
    handleTable(low);
    declareState(low, { name: 'hostFinished', type: 'int64' });
    return low.registry.declareOnce(
        'hostTask',
        'type hostTask = struct {\n\tCancel   func()\n\tFinished chan struct{}\n\tResult   any\n\tOrder    int64\n\tFailed   bool\n\tTell     func()\n}',
    );
}

/** Says that a task has finished, whose `Result` is there if it has one. */
function finishing(low: GoLowering): void {
    const finished = stateValue(low, 'hostFinished');
    low.registry.hostFunction('hostTaskFinish', () => ({
        signature: 'func hostTaskFinish(task *hostTask)',
        uses: ['hostTask', 'hostMu', 'hostFinished'],
        body: [
            'hostMu.Lock()',
            'defer hostMu.Unlock()',
            `${finished}++`,
            `task.Order = ${finished}`,
            'close(task.Finished)',
            { head: 'if task.Tell != nil', body: ['task.Tell()'] },
        ],
    }));
}

/** Starts a goroutine that calls the function it is given, which has one entry, for this call. */
export function taskStart({ low, args, parameters }: HostCall): Expr {
    const { member } = low.code;
    const work = parameters[0]!;
    declareTask(low);
    finishing(low);
    const helper = low.registry.unionHelper('hostTaskStart', work, (name) => {
        const entry = low.layouts.program.callables
            .find((c) => c.descriptor.kind === 'callable' && c.layout === work)
            ?.entries.find((e) => !low.layouts.abi(e.abi).arguments.length);
        const given = entry && low.layouts.abi(entry.abi).result;
        // A task that cannot throw has no such case in what it gives.
        const err = given
            ? low.layouts.layout(given).fields.findIndex((f) => f.name === 'Err')
            : -1;
        const stops = !!low.reference?.scheduler;
        return {
            signature: goText`func ${name}(work ${low.names.type(work)}) int64`,
            uses: ['hostTask', 'hostRegister', 'hostTaskFinish', importNode('context')],
            body: !entry
                ? // No code makes a function of this type.
                  ['panic("unreachable")']
                : [
                      `task, cancel := context.WithCancel(${low.names.noTask()})`,
                      'started := &hostTask{Cancel: cancel, Finished: make(chan struct{})}',
                      'go func() {',
                      ...(stops
                          ? [
                                // A task that panics stops the instance, and says no more. The
                                // context of the instance holds this one until it is cancelled.
                                `\tdefer func() { ${onInstance(low, 'leaveTask', 'recover()', 'cancel')} }()`,
                                `\t${onInstance(low, 'proceed')}`,
                            ]
                          : []),
                      goText`\tresult, _, failed := work.${member(entry.field)}(work.environment, task)`,
                      '\tif !failed {',
                      goText`\t\tstarted.Result = ${message(low, low.layouts.abi(entry.abi).result, 'result')}`,
                      ...(err < 0
                          ? []
                          : [
                                goText`\t\tstarted.Failed = result.${low.names.field('tag')} == ${low.names.tagValue(given!, err)}`,
                            ]),
                      '\t}',
                      '\thostTaskFinish(started)',
                      '}()',
                      'return hostRegister(started)',
                  ],
        };
    });
    return low.code.go`${helper}(${args[0]})`;
}

/** Waits until one task of a list has finished, and gives the position and result of the first. */
export function taskWait(n: NativeFunction): void {
    const { low, abi, body } = n;
    const { layout, tagOf, variant } = low.layouts;
    const { caseMember, field, tagValue, type } = low.names;
    const { go, member, returning } = low.code;
    declareTask(low);
    const objects = stateValue(low, 'hostObjects');
    const helper = low.registry.hostFunction('hostTaskWait', () => ({
        signature: 'func hostTaskWait(task context.Context, handles []int64) (int, any, bool)',
        uses: ['hostTask', 'hostMu', 'hostObjects', importNode('context')],
        body: [
            leaveFirst(low, '0, nil, false'),
            'finished := make(chan struct{}, 1)',
            // One is enough: who waits looks for itself which task was first.
            'tell := func() {',
            '\tselect {',
            '\tcase finished <- struct{}{}:',
            '\tdefault:',
            '\t}',
            '}',
            {
                head: 'for',
                body: [
                    'var first *hostTask',
                    'at := 0',
                    'hostMu.Lock()',
                    {
                        head: 'for i, handle := range handles',
                        body: [
                            `awaited := ${objects}[handle].(*hostTask)`,
                            'awaited.Tell = tell',
                            {
                                head: 'if awaited.Order != 0 && (first == nil || awaited.Order < first.Order)',
                                body: ['first, at = awaited, i'],
                            },
                        ],
                    },
                    'hostMu.Unlock()',
                    { head: 'if first != nil', body: ['return at, first.Result, true'] },
                    'select {',
                    'case <-finished:',
                    ...leaving(low, '0, nil, false'),
                    '}',
                ],
            },
        ],
    }));
    const list = abi.arguments[0]!;
    const cons = tagOf(list, 'cons');
    if (!variant(list, cons).boxed) return unsupported('List cells must be boxed');
    const [at, result] = layout(abi.result).fields as { name: string; layout: string }[];
    body.push(
        'var handles []int64',
        {
            head: goText`for rest := arg0; rest.${field('tag')} == ${tagValue(list, cons)}; rest = rest.${caseMember(list, cons)}.${field('item1')}`,
            body: [
                goText`handles = append(handles, rest.${caseMember(list, cons)}.${field('item0')})`,
            ],
        },
        goText`at, received, ok := ${helper}(task, handles)`,
        { head: 'if !ok', body: cancelled(n) },
        go`return ${returning(
            abi,
            go`${type(abi.result)}{${member(at!.name)}: int64(at), ${member(result!.name)}: ${contents(low, result!.layout, 'received')}}`,
        )}`,
    );
}

/**
 * Waits until every task of a list has finished, or one has thrown, and gives the position of the
 * one that threw first, or -1. Each is heard from once, so the work is in proportion to how many
 * there are.
 */
export function taskWaitAll(n: NativeFunction): void {
    const { low, abi, body } = n;
    const { tagOf, variant } = low.layouts;
    const { caseMember, field, tagValue } = low.names;
    const { go, returning } = low.code;
    declareTask(low);
    const objects = stateValue(low, 'hostObjects');
    const helper = low.registry.hostFunction('hostTaskWaitAll', () => ({
        signature: 'func hostTaskWaitAll(task context.Context, handles []int64) (int, bool)',
        uses: ['hostTask', 'hostMu', 'hostObjects', importNode('context')],
        body: [
            leaveFirst(low, '0, false'),
            'decided := make(chan struct{}, 1)',
            'failed, remaining := -1, 0',
            'var first int64',
            'hostMu.Lock()',
            {
                head: 'for i, handle := range handles',
                body: [
                    'at := i',
                    `awaited := ${objects}[handle].(*hostTask)`,
                    {
                        head: 'if awaited.Order != 0',
                        body: [
                            {
                                head: 'if awaited.Failed && (failed < 0 || awaited.Order < first)',
                                body: ['failed, first = at, awaited.Order'],
                            },
                            'continue',
                        ],
                    },
                    'remaining++',
                    'awaited.Tell = func() {',
                    '\tremaining--',
                    '\tif failed < 0 && awaited.Failed {',
                    '\t\tfailed = at',
                    '\t}',
                    '\tif failed >= 0 || remaining == 0 {',
                    '\t\tselect {',
                    '\t\tcase decided <- struct{}{}:',
                    '\t\tdefault:',
                    '\t\t}',
                    '\t}',
                    '}',
                ],
            },
            'waiting := failed < 0 && remaining > 0',
            'hostMu.Unlock()',
            {
                head: 'if waiting',
                body: ['select {', 'case <-decided:', ...leaving(low, '0, false'), '}'],
            },
            'hostMu.Lock()',
            'defer hostMu.Unlock()',
            'return failed, true',
        ],
    }));
    const list = abi.arguments[0]!;
    const cons = tagOf(list, 'cons');
    if (!variant(list, cons).boxed) return unsupported('List cells must be boxed');
    body.push(
        'var handles []int64',
        {
            head: goText`for rest := arg0; rest.${field('tag')} == ${tagValue(list, cons)}; rest = rest.${caseMember(list, cons)}.${field('item1')}`,
            body: [
                goText`handles = append(handles, rest.${caseMember(list, cons)}.${field('item0')})`,
            ],
        },
        goText`failed, ok := ${helper}(task, handles)`,
        { head: 'if !ok', body: cancelled(n) },
        go`return ${returning(abi, 'int64(failed)')}`,
    );
}

/** Ends a task that has not been detached. What it gave, if nothing took it, goes with the handle. */
export function taskEnd(call: HostCall): Expr {
    const { low, args, result } = call;
    declareTask(low);
    const helper = low.registry.hostFunction('hostTaskEnd', () => ({
        signature: goText`func hostTaskEnd(handle int64) ${low.names.type(result)}`,
        uses: ['hostTask', 'hostLookup', 'hostRelease'],
        body: [
            {
                head: 'if ended, ok := hostLookup(handle).(*hostTask); ok',
                body: [
                    'ended.Cancel()',
                    ...(low.reference?.scheduler
                        ? [
                              'select {',
                              'case <-ended.Finished:',
                              // One that has panicked never finishes.
                              `case <-${low.names.noTask()}.Done():`,
                              `\t${onInstance(low, 'proceed')}`,
                              '}',
                          ]
                        : ['<-ended.Finished']),
                    'hostRelease(handle)',
                ],
            },
            returnUnit(call),
        ],
    }));
    return low.code.go`${helper}(${args[0]})`;
}

/** Gives up the handle, so the `taskEnd` that follows finds no task to end. */
export function taskDetach(call: HostCall): Expr {
    const { low, args, result } = call;
    handleTable(low);
    const helper = low.registry.hostFunction('hostTaskDetach', () => ({
        signature: goText`func hostTaskDetach(handle int64) ${low.names.type(result)}`,
        uses: ['hostRelease'],
        body: ['hostRelease(handle)', returnUnit(call)],
    }));
    return low.code.go`${helper}(${args[0]})`;
}
