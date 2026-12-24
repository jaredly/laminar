import type { Expr } from '@/src/backend/imperative/code.ts';
import { importNode } from '../reachable.ts';
import { goText } from './code.ts';
import { declareState, hotName, messageLayout, stateValue } from './hot.ts';
import { unsupported } from './layouts.ts';
import type { GoLowering } from './module.ts';

/** A native that uses the host and throws no checked error. */
type HostCall = {
    readonly low: GoLowering;
    readonly args: Expr[];
    readonly result: string;
    readonly parameters: readonly string[];
};

/** A host native as a call of its function, which is made on first use, if there is one. */
export const hostNative = (
    low: GoLowering,
    op: string,
    args: Expr[],
    result: string,
    parameters: readonly string[],
): Expr | undefined => natives.get(op)?.({ low, args, result, parameters });

const natives: ReadonlyMap<string, (call: HostCall) => Expr> = new Map([
    ['print', (call) => output(call, 'hostPrint', 'fmt.Print(value + "\\n")')],
    ['write', (call) => output(call, 'hostWrite', 'fmt.Print(value)')],
    [
        'spawn',
        () =>
            unsupported(
                'spawn runs a task detached, which only programs with shared bindings can express',
            ),
    ],
    ['sleep', sleep],
    ['chanNew', chanNew],
    ['chanSend', chanSend],
    ['chanRecv', chanRecv],
    ['listen', listen],
    ['accept', accept],
    ['recv', recv],
    ['send', send],
    ['closeHandle', closeHandle],
    ['readBytes', readBytes],
    ['writeFile', writeFile],
    ['random', random],
    ['waitKey', waitKey],
    ['getInput', getInput],
]);

/** What a function ends with that gives nothing, which is the unit value. */
const returnUnit = ({ low, result }: HostCall): Expr =>
    low.code.go`return ${low.code.zero(result)}`;

/**
 * Handles name host objects (channels, listeners, connections) in one locked table, so
 * the program only ever holds numbers and the host decides what they mean.
 */
export function handleTable(low: GoLowering): void {
    const { hostFunction, hostImports } = low.registry;
    const objects = stateValue(low, 'hostObjects');
    const next = stateValue(low, 'hostNext');
    hostImports.add('sync');
    declareState(low, {
        name: 'hostMu',
        type: 'sync.Mutex',
        uses: [importNode('sync')],
    });
    declareState(low, {
        name: 'hostObjects',
        type: 'map[int64]any',
        initial: 'map[int64]any{}',
    });
    declareState(low, { name: 'hostNext', type: 'int64' });
    hostFunction('hostRegister', () => ({
        signature: 'func hostRegister(object any) int64',
        uses: ['hostMu', 'hostNext', 'hostObjects'],
        body: [
            'hostMu.Lock()',
            'defer hostMu.Unlock()',
            `${next}++`,
            `${objects}[${next}] = object`,
            `return ${next}`,
        ],
    }));
    hostFunction('hostLookup', () => ({
        signature: 'func hostLookup(handle int64) any',
        uses: ['hostMu', 'hostObjects'],
        body: ['hostMu.Lock()', 'defer hostMu.Unlock()', `return ${objects}[handle]`],
    }));
}

function output(
    { low, args, result }: HostCall,
    kind: 'hostPrint' | 'hostWrite',
    statement: string,
): Expr {
    const { type } = low.names;
    const { go, zero } = low.code;
    const helper = low.registry.unionHelper(kind, result, (name) => ({
        signature: goText`func ${name}(value string) ${type(result)}`,
        uses: [importNode('fmt')],
        body: [statement, go`return ${zero(result)}`],
    }));
    return go`${helper}(${args[0]})`;
}

function sleep(call: HostCall): Expr {
    const { low, args, result } = call;
    const { hostFunction, hostImports } = low.registry;
    hostImports.add('time');
    const helper = hostFunction('hostSleep', () => ({
        signature: goText`func hostSleep(milliseconds int64) ${low.names.type(result)}`,
        uses: [importNode('time')],
        body: ['time.Sleep(time.Duration(milliseconds) * time.Millisecond)', returnUnit(call)],
    }));
    return low.code.go`${helper}(${args[0]})`;
}

/** One Go channel type carries every `Chan(a)`: the checker keeps each to one type. */
function chanNew({ low }: HostCall): Expr {
    handleTable(low);
    const helper = low.registry.hostFunction('hostChanNew', () => ({
        signature: 'func hostChanNew() int64',
        uses: ['hostRegister'],
        body: ['return hostRegister(make(chan any))'],
    }));
    return low.code.go`${helper}()`;
}

function chanSend(call: HostCall): Expr {
    const { low, args, result, parameters } = call;
    const { hot } = low;
    const { go } = low.code;
    handleTable(low);
    const helper = low.registry.hostFunction('hostChanSend', () => ({
        signature: goText`func hostChanSend(handle int64, value any) ${low.names.type(result)}`,
        uses: ['hostLookup'],
        body: [
            'channel, ok := hostLookup(handle).(chan any)',
            { head: 'if !ok', body: ['panic("not a channel handle")'] },
            'channel <- value',
            returnUnit(call),
        ],
    }));
    const layout = parameters[1]!;
    const sent = hot
        ? go`${hotName(hot, 'HotBox')}[${low.names.type(layout)}](${messageLayout(
              low,
              layout,
          )}, ${args[1]})`
        : args[1];
    return go`${helper}(${args[0]}, ${sent})`;
}

/**
 * Go forbids generic function values, and a boundary program binds its functions as local
 * variables. One helper per received type keeps both the ordinary and boundary programs
 * compiling; the channel still carries every `Chan(a)` as `chan any`.
 */
function chanRecv({ low, args, result }: HostCall): Expr {
    const { spelling, type } = low.names;
    const { hot } = low;
    const { hostFunction, receivers } = low.registry;
    handleTable(low);
    // The assertion is inside, so a discarded receive is still a call statement.
    const element = spelling(result);
    let name = receivers.get(element);
    if (!name) {
        name = low.names.package.unique(`hostChanRecv${receivers.size}`);
        receivers.set(element, name);
    }
    const received = name;
    const helper = hostFunction(received, () => ({
        signature: goText`func ${received}(handle int64) ${type(result)}`,
        uses: ['hostLookup'],
        body: [
            'channel, ok := hostLookup(handle).(chan any)',
            { head: 'if !ok', body: ['panic("not a channel handle")'] },
            hot
                ? `return *(*${type(result)})(${hotName(
                      hot,
                      'HotUnbox',
                  )}(${messageLayout(low, result)}, <-channel))`
                : `return (<-channel).(${type(result)})`,
        ],
    }));
    return low.code.go`${helper}(${args[0]})`;
}

function listen({ low, args }: HostCall): Expr {
    const { hostFunction, hostImports } = low.registry;
    handleTable(low);
    hostImports.add('net').add('strconv');
    const helper = hostFunction('hostListen', () => ({
        signature: 'func hostListen(port int64) int64',
        uses: ['hostRegister', importNode('net'), importNode('strconv')],
        body: [
            {
                head: 'if port < 0 || port >= 65536',
                body: ['panic("listen needs a port from 0 to 65535")'],
            },
            'listener, err := net.Listen("tcp", ":"+strconv.Itoa(int(port)))',
            { head: 'if err != nil', body: ['panic(err)'] },
            'return hostRegister(listener)',
        ],
    }));
    return low.code.go`${helper}(${args[0]})`;
}

function accept({ low, args }: HostCall): Expr {
    const { hostFunction, hostImports } = low.registry;
    handleTable(low);
    hostImports.add('net');
    const helper = hostFunction('hostAccept', () => ({
        signature: 'func hostAccept(handle int64) int64',
        uses: ['hostLookup', 'hostRegister', importNode('net')],
        body: [
            'listener, ok := hostLookup(handle).(net.Listener)',
            { head: 'if !ok', body: ['panic("not a listener handle")'] },
            'connection, err := listener.Accept()',
            { head: 'if err != nil', body: ['panic(err)'] },
            'return hostRegister(connection)',
        ],
    }));
    return low.code.go`${helper}(${args[0]})`;
}

function recv({ low, args }: HostCall): Expr {
    const { hostFunction, hostImports } = low.registry;
    handleTable(low);
    hostImports.add('net');
    const helper = hostFunction('hostRecv', () => ({
        signature: 'func hostRecv(handle int64) string',
        uses: ['hostLookup', importNode('net')],
        body: [
            'connection, ok := hostLookup(handle).(net.Conn)',
            { head: 'if !ok', body: ['return ""'] },
            'buffer := make([]byte, 8192)',
            'n, _ := connection.Read(buffer)',
            'return string(buffer[:n])',
        ],
    }));
    return low.code.go`${helper}(${args[0]})`;
}

function send(call: HostCall): Expr {
    const { low, args, result } = call;
    const { hostFunction, hostImports } = low.registry;
    handleTable(low);
    hostImports.add('net');
    const helper = hostFunction('hostSend', () => ({
        signature: goText`func hostSend(handle int64, text string) ${low.names.type(result)}`,
        uses: ['hostLookup', importNode('net')],
        body: [
            'connection, ok := hostLookup(handle).(net.Conn)',
            { head: 'if ok', body: ['connection.Write([]byte(text))'] },
            returnUnit(call),
        ],
    }));
    return low.code.go`${helper}(${args[0]}, ${args[1]})`;
}

function closeHandle(call: HostCall): Expr {
    const { low, args, result } = call;
    const { hostFunction, hostImports } = low.registry;
    handleTable(low);
    hostImports.add('net');
    const helper = hostFunction('hostClose', () => ({
        signature: goText`func hostClose(handle int64) ${low.names.type(result)}`,
        uses: ['hostMu', 'hostObjects', importNode('net')],
        body: [
            'hostMu.Lock()',
            `object := ${stateValue(low, 'hostObjects')}[handle]`,
            `delete(${stateValue(low, 'hostObjects')}, handle)`,
            'hostMu.Unlock()',
            {
                head: 'switch object := object.(type)',
                body: [
                    'case net.Conn:',
                    '\tobject.Close()',
                    'case net.Listener:',
                    '\tobject.Close()',
                ],
            },
            returnUnit(call),
        ],
    }));
    return low.code.go`${helper}(${args[0]})`;
}

function readBytes({ low, args, result }: HostCall): Expr {
    const { hostFunction, hostImports } = low.registry;
    hostImports.add('os');
    const helper = hostFunction('hostReadBytes', () => ({
        signature: goText`func hostReadBytes(path string) ${low.names.type(result)}`,
        uses: [importNode('os')],
        body: [
            'data, err := os.ReadFile(path)',
            { head: 'if err != nil', body: ['panic(err)'] },
            'return data',
        ],
    }));
    return low.code.go`${helper}(${args[0]})`;
}

function writeFile(call: HostCall): Expr {
    const { low, args, result, parameters } = call;
    const { type } = low.names;
    const { hostFunction, hostImports } = low.registry;
    hostImports.add('os');
    const helper = hostFunction('hostWriteFile', () => ({
        signature: goText`func hostWriteFile(path string, bytes ${type(parameters[1]!)}) ${type(result)}`,
        uses: [importNode('os')],
        body: [
            'out := make([]byte, len(bytes))',
            {
                head: 'for i, b := range bytes',
                body: [
                    {
                        head: 'if b < 0 || b >= 256',
                        body: ['panic("writeFile bytes must be integers in [0, 255]")'],
                    },
                    'out[i] = byte(b)',
                ],
            },
            {
                head: 'if err := os.WriteFile(path, out, 0o644); err != nil',
                body: ['panic(err)'],
            },
            returnUnit(call),
        ],
    }));
    return low.code.go`${helper}(${args[0]}, ${args[1]})`;
}

function random({ low, args }: HostCall): Expr {
    const { hostFunction, hostImports } = low.registry;
    const state = stateValue(low, 'hostRandomState');
    hostImports.add('os').add('time');
    declareState(low, { name: 'hostRandomState', type: 'uint32' });
    const helper = hostFunction('hostRandom', () => ({
        signature: 'func hostRandom(bound int64) int64',
        uses: ['hostRandomState', importNode('os'), importNode('strconv'), importNode('time')],
        body: [
            {
                head: 'if bound < 1 || bound >= 4294967296',
                body: ['panic("random bound must be an integer in [1, 2^32)")'],
            },
            {
                head: `if ${state} == 0`,
                body: [
                    `${state} = uint32(time.Now().UnixNano())`,
                    {
                        head: 'if seed, ok := os.LookupEnv("LAMINAR_SEED"); ok',
                        body: ['n, _ := strconv.ParseUint(seed, 10, 64)', `${state} = uint32(n)`],
                    },
                    {
                        head: `if ${state} == 0`,
                        body: [`${state} = 2463534242`],
                    },
                ],
            },
            `${state} ^= ${state} << 13`,
            `${state} ^= ${state} >> 17`,
            `${state} ^= ${state} << 5`,
            `return int64(${state} % uint32(bound))`,
        ],
    }));
    return low.code.go`${helper}(${args[0]})`;
}

function waitKey({ low, args }: HostCall): Expr {
    const { hostFunction, hostImports } = low.registry;
    const keys = stateValue(low, 'hostKeys');
    hostImports.add('os').add('os/exec').add('strings').add('sync').add('time');
    declareState(low, { name: 'hostKeys', type: 'chan byte' });
    declareState(low, {
        name: 'hostKeysOnce',
        type: 'sync.Once',
        uses: [importNode('sync')],
    });
    const helper = hostFunction('hostKey', () => ({
        signature: 'func hostKey(milliseconds int64) string',
        uses: [
            'hostKeys',
            'hostKeysOnce',
            importNode('fmt'),
            importNode('os'),
            importNode('os/exec'),
            importNode('strings'),
            importNode('time'),
        ],
        body: [
            'fmt.Print("")',
            // One reader goroutine owns stdin; a closed channel means end of input.
            'hostKeysOnce.Do(func() {',
            `\t${keys} = make(chan byte, 64)`,
            '\tgo func() {',
            `\t\tdefer close(${keys})`,
            '\t\tone := make([]byte, 1)',
            '\t\tfor {',
            '\t\t\tn, err := os.Stdin.Read(one)',
            '\t\t\tif n == 1 {',
            `\t\t\t\t${keys} <- one[0]`,
            '\t\t\t}',
            '\t\t\tif err != nil {',
            '\t\t\t\treturn',
            '\t\t\t}',
            '\t\t}',
            '\t}()',
            '})',
            // On a terminal, input is unbuffered and unechoed only while waiting.
            'restore := func() {}',
            'if info, err := os.Stdin.Stat(); err == nil && info.Mode()&os.ModeCharDevice != 0 {',
            '\tquery := exec.Command("stty", "-g")',
            '\tquery.Stdin = os.Stdin',
            '\tif saved, err := query.Output(); err == nil {',
            '\t\traw := exec.Command("stty", "-icanon", "-echo")',
            '\t\traw.Stdin = os.Stdin',
            '\t\traw.Run()',
            '\t\trestore = func() {',
            '\t\t\tback := exec.Command("stty", strings.TrimSpace(string(saved)))',
            '\t\t\tback.Stdin = os.Stdin',
            '\t\t\tback.Run()',
            '\t\t}',
            '\t}',
            '}',
            'defer restore()',
            'select {',
            `case b, ok := <-${keys}:`,
            '\tif !ok {',
            '\t\treturn ""',
            '\t}',
            '\treturn string([]byte{b})',
            'case <-time.After(time.Duration(milliseconds) * time.Millisecond):',
            '\treturn ""',
            '}',
        ],
    }));
    return low.code.go`${helper}(${args[0]})`;
}

function getInput({ low, args }: HostCall): Expr {
    const { hostFunction, hostImports } = low.registry;
    const stdin = stateValue(low, 'stdin');
    hostImports.add('bufio').add('os');
    const helper = hostFunction('hostInput', () => {
        declareState(low, {
            name: 'stdin',
            type: '*bufio.Reader',
            uses: [importNode('bufio')],
        });
        return {
            signature: 'func hostInput(prompt string) string',
            uses: ['stdin', importNode('bufio'), importNode('fmt'), importNode('os')],
            body: [
                'fmt.Print(prompt)',
                {
                    head: `if ${stdin} == nil`,
                    body: [`${stdin} = bufio.NewReader(os.Stdin)`],
                },
                `line, _ := ${stdin}.ReadString('\\n')`,
                {
                    head: "if len(line) > 0 && line[len(line)-1] == '\\n'",
                    body: ['line = line[:len(line)-1]'],
                },
                'return line',
            ],
        };
    });
    return low.code.go`${helper}(${args[0]})`;
}
