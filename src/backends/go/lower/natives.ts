import { wordOperations, wordConversions } from '@/src/backend/words.ts';
import { isWordStorage, type WordStorage } from '@/src/scalars.ts';
import { infixImports } from '@/src/runtime-imports.ts';
import { importNode } from '../reachable.ts';
import { goWordHelper } from '../words.ts';
import { goSyntax, type GoFunction } from '../syntax.ts';
import { goScalars } from '../types.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { LowerContext } from './context.ts';

/** Native operations: the natives that take and return plain data, and the host functions and package state they declare. Moved verbatim out of `lowerGo`; `ctx` carries what these bodies read. */
export function nativeFamily(ctx: LowerContext) {
    const {
        addHelper,
        charList,
        declarePackage,
        equalValues,
        go,
        goText,
        hostImports,
        joinCode,
        layout,
        packageNames,
        pkg,
        program,
        refs,
        type,
        unsupported,
        use,
        vectorArray,
        zero,
    } = ctx;
    /** The ABI argument layouts of a wrapper's native call. */
    const nativeParameters = (w: { abi: string }): readonly string[] =>
        program.abis.find((a) => a.id === w.abi)!.arguments;
    const hostHelpers = new Map<string, string>();
    // Go forbids generic function values, and a boundary program binds its functions as local
    // variables. One helper per received type keeps both the ordinary and boundary programs
    // compiling; the channel still carries every `Chan(a)` as `chan any`.
    const hostChanRecvNames = new Map<string, string>();
    // The lowering of a call site runs once per call, so package state is declared once.
    const declareOnce = (name: string, text: string, uses: readonly string[] = []) => {
        if (!hostHelpers.has(`var ${name}`)) {
            hostHelpers.set(`var ${name}`, name);
            declarePackage(name, text, uses);
        }
        return use(name);
    };
    /** A host function, built (and so its mentions attributed to it) the first time it is asked for. */
    const hostFunction = (name: string, make: () => GoFunction) => {
        if (!hostHelpers.has(name)) {
            hostHelpers.set(name, name);
            addHelper(name, make);
        }
        return use(name);
    };
    // Handles name host objects (channels, listeners, connections) in one locked table, so
    // the program only ever holds numbers and the host decides what they mean.
    const table = () => {
        hostImports.add('sync');
        declareOnce('hostMu', 'var hostMu sync.Mutex', [importNode('sync')]);
        declareOnce('hostObjects', 'var hostObjects = map[int64]any{}');
        declareOnce('hostNext', 'var hostNext int64');
        hostFunction('hostRegister', () => ({
            signature: 'func hostRegister(object any) int64',
            uses: ['hostMu', 'hostNext', 'hostObjects'],
            body: [
                'hostMu.Lock()',
                'defer hostMu.Unlock()',
                'hostNext++',
                'hostObjects[hostNext] = object',
                'return hostNext',
            ],
        }));
        hostFunction('hostLookup', () => ({
            signature: 'func hostLookup(handle int64) any',
            uses: ['hostMu', 'hostObjects'],
            body: ['hostMu.Lock()', 'defer hostMu.Unlock()', 'return hostObjects[handle]'],
        }));
    };
    /** Natives that take and return plain data, by registered name. Lens natives are separate. */
    const simpleNative = (
        op: string,
        args: Expr[],
        result: string,
        parameters: readonly string[] = [],
    ): Expr | undefined => {
        if ((op === '==' || op === '!=') && parameters[0]) {
            const same = equalValues(args[0]!, args[1]!, parameters[0]);
            return op === '==' ? same : go`(!${same})`;
        }
        const operands = parameters[0] ? layout(parameters[0]).kind : undefined;
        const binary = (left: Expr, spelled: string, right: Expr): Expr =>
            ctx.activeLocals
                ? ctx.activeLocals.binary(spelled, left, right)
                : go`(${left} ${spelled} ${right})`;
        /** A constant the shared passes can fold into the operator it is given to. */
        const constant = (value: number | bigint): Expr => {
            const text = goSyntax.scalar(value);
            return ctx.activeLocals ? ctx.activeLocals.scalar(text, value) : text;
        };
        // Go wraps `+`, `-` and `*` itself. Dividing can panic, and a constant zero divisor
        // would not compile, so it is a call.
        const converted = wordConversions[op];
        if (converted) {
            // A call, as for `toFloat` below: converting a constant out of range will not compile.
            const to = goScalars[converted],
                from = goScalars[operands as 'i64' | WordStorage];
            const name = hostFunction(`laminar_${to}_of_${from}`, () => ({
                signature: `func laminar_${to}_of_${from}(x ${from}) ${to}`,
                body: [`return ${to}(x)`],
            }));
            return go`${name}(${args[0]})`;
        }
        if (isWordStorage(operands)) {
            const suffix = wordOperations[op];
            if (suffix) {
                const name = `laminar_${operands}_${suffix}`;
                hostFunction(name, () => goWordHelper(operands, suffix, name));
                return go`${use(name)}(${joinCode(args, ', ')})`;
            }
        }
        if (operands === 'i64' && (op === '/' || op === '%')) {
            const name = op === '/' ? 'laminarDiv' : 'laminarRem';
            hostFunction(name, () => ({
                signature: `func ${name}(a int64, b int64) int64`,
                body: [`return a ${op} b`],
            }));
            return go`${use(name)}(${args[0]}, ${args[1]})`;
        }
        if (infixImports.includes(op)) return binary(args[0]!, op, args[1]!);
        if (op === '~-')
            return operands === 'i64'
                ? binary(constant(0n), '-', args[0]!)
                : // Times -1, which also swaps the two zeros.
                  binary(constant(-1), '*', args[0]!);
        if (op === 'charCode' || op === 'charFromCode') {
            const name = op === 'charCode' ? 'laminarCode' : 'laminarChar';
            hostFunction(name, () =>
                op === 'charCode'
                    ? // A call, as for `toFloat` below.
                      { signature: 'func laminarCode(c rune) int64', body: ['return int64(c)'] }
                    : {
                          signature: 'func laminarChar(code int64) rune',
                          body: [
                              {
                                  head: 'if code < 0 || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF)',
                                  body: ['panic("no Char has this code")'],
                              },
                              'return rune(code)',
                          ],
                      },
            );
            return go`${use(name)}(${args[0]})`;
        }
        // A conversion of a constant is a constant to Go, which then refuses to divide by a
        // zero one, so this is a call.
        if (op === 'toFloat') {
            hostFunction('laminarFloat', () => ({
                signature: 'func laminarFloat(x int64) float64',
                body: ['return float64(x)'],
            }));
            return go`${use('laminarFloat')}(${args[0]})`;
        }
        if (op === 'floor' || op === 'ceil' || op === 'trunc' || op === 'round') {
            hostFunction('laminarInt', () => ({
                signature: 'func laminarInt(x float64) int64',
                body: [
                    {
                        // Written so that NaN fails too. Both bounds are exact.
                        head: 'if !(x >= -9223372036854775808.0 && x < 9223372036854775808.0)',
                        body: ['panic("no Int for this Float")'],
                    },
                    'return int64(x)',
                ],
            }));
            if (op !== 'round') {
                const rounded = { floor: 'Floor', ceil: 'Ceil', trunc: 'Trunc' }[op];
                pkg('math');
                return go`${use('laminarInt')}(math.${rounded}(${args[0]}))`;
            }
            hostFunction('laminarRound', () => ({
                signature: 'func laminarRound(x float64) float64',
                uses: [importNode('math')],
                body: [
                    // Halves go toward +Infinity.
                    'rounded := math.Floor(x)',
                    { head: 'if x-rounded >= 0.5', body: ['rounded++'] },
                    'return rounded',
                ],
            }));
            return go`${use('laminarInt')}(${use('laminarRound')}(${args[0]}))`;
        }
        if (op === 'not') return go`(!${args[0]})`;
        if (op === '%') {
            // math.Mod is a software loop; whole numbers, the common case, take the integer path.
            hostFunction('laminarMod', () => ({
                signature: 'func laminarMod(a float64, b float64) float64',
                uses: [importNode('math')],
                body: [
                    {
                        head: 'if b != 0 && a == math.Trunc(a) && b == math.Trunc(b) && math.Abs(a) < 9007199254740992 && math.Abs(b) < 9007199254740992',
                        body: [
                            'r := float64(int64(a) % int64(b))',
                            // The result keeps the dividend's sign, even for zero.
                            {
                                head: 'if r == 0 && math.Signbit(a)',
                                body: ['return math.Copysign(0, -1)'],
                            },
                            'return r',
                        ],
                    },
                    'return math.Mod(a, b)',
                ],
            }));
            return go`${use('laminarMod')}(${args[0]}, ${args[1]})`;
        }
        if (op === 'charList') return go`${charList(result)}(${args[0]})`;
        if (op === 'heapsize') return constant(0n);
        if (op === '[::]') return zero(result);
        if (op === '[:push:]') return go`append(${args[0]}, ${args[1]})`;
        if (op === 'array') return go`${vectorArray(result)}(${args[0]}, ${args[1]})`;
        /** A call of a host helper, made on first use; `make` runs inside the helper's scope. */
        const helper = (name: string, make: () => GoFunction, declaration?: string) => {
            if (!hostHelpers.has(name)) {
                const actual = /^host(Print|Write)_/.test(name) ? packageNames.unique(name) : name;
                hostHelpers.set(name, actual);
                addHelper(actual, () => {
                    const fn = make();
                    return {
                        ...fn,
                        signature: fn.signature.replace(/^func [A-Za-z_]\w*/, `func ${actual}`),
                    };
                });
                if (declaration)
                    refs.ignoring(() =>
                        declarePackage('stdin', declaration, [importNode('bufio')]),
                    );
            }
            return go`${use(hostHelpers.get(name)!)}(${args[0]})`;
        };
        if (op === 'print')
            return helper(goText`hostPrint_${type(result)}`, () => ({
                signature: goText`func hostPrint_${type(result)}(value string) ${type(result)}`,
                uses: [importNode('fmt')],
                body: ['fmt.Print(value + "\\n")', go`return ${zero(result)}`],
            }));
        if (op === 'write')
            return helper(goText`hostWrite_${type(result)}`, () => ({
                signature: goText`func hostWrite_${type(result)}(value string) ${type(result)}`,
                uses: [importNode('fmt')],
                body: ['fmt.Print(value)', go`return ${zero(result)}`],
            }));
        if (op === 'spawn')
            return unsupported(
                'spawn runs a task detached, which only programs with shared bindings can express',
            );
        const unit = () => go`return ${zero(result)}`;
        if (op === 'sleep') {
            hostImports.add('time');
            hostFunction('hostSleep', () => ({
                signature: goText`func hostSleep(milliseconds int64) ${type(result)}`,
                uses: [importNode('time')],
                body: ['time.Sleep(time.Duration(milliseconds) * time.Millisecond)', unit()],
            }));
            return go`${use('hostSleep')}(${args[0]})`;
        }
        if (op === 'chanNew') {
            table();
            // One Go channel type carries every `Chan(a)`: the checker keeps each to one type.
            hostFunction('hostChanNew', () => ({
                signature: 'func hostChanNew() int64',
                uses: ['hostRegister'],
                body: ['return hostRegister(make(chan any))'],
            }));
            return go`${use('hostChanNew')}()`;
        }
        if (op === 'chanSend') {
            table();
            hostFunction('hostChanSend', () => ({
                signature: goText`func hostChanSend(handle int64, value any) ${type(result)}`,
                uses: ['hostLookup'],
                body: [
                    'channel, ok := hostLookup(handle).(chan any)',
                    { head: 'if !ok', body: ['panic("not a channel handle")'] },
                    'channel <- value',
                    unit(),
                ],
            }));
            return go`${use('hostChanSend')}(${args[0]}, ${args[1]})`;
        }
        if (op === 'chanRecv') {
            table();
            // The assertion is inside, so a discarded receive is still a call statement.
            const element = refs.ignoring(() => type(result));
            let name = hostChanRecvNames.get(element);
            if (!name) {
                name = packageNames.unique(`hostChanRecv${hostChanRecvNames.size}`);
                hostChanRecvNames.set(element, name);
            }
            const received = name;
            hostFunction(received, () => ({
                signature: goText`func ${received}(handle int64) ${type(result)}`,
                uses: ['hostLookup'],
                body: [
                    'channel, ok := hostLookup(handle).(chan any)',
                    { head: 'if !ok', body: ['panic("not a channel handle")'] },
                    `return (<-channel).(${type(result)})`,
                ],
            }));
            return go`${use(received)}(${args[0]})`;
        }
        if (op === 'listen') {
            table();
            hostImports.add('net').add('strconv');
            hostFunction('hostListen', () => ({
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
            return go`${use('hostListen')}(${args[0]})`;
        }
        if (op === 'accept') {
            table();
            hostImports.add('net');
            hostFunction('hostAccept', () => ({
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
            return go`${use('hostAccept')}(${args[0]})`;
        }
        if (op === 'recv') {
            table();
            hostImports.add('net');
            hostFunction('hostRecv', () => ({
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
            return go`${use('hostRecv')}(${args[0]})`;
        }
        if (op === 'send') {
            table();
            hostImports.add('net');
            hostFunction('hostSend', () => ({
                signature: goText`func hostSend(handle int64, text string) ${type(result)}`,
                uses: ['hostLookup', importNode('net')],
                body: [
                    'connection, ok := hostLookup(handle).(net.Conn)',
                    { head: 'if ok', body: ['connection.Write([]byte(text))'] },
                    unit(),
                ],
            }));
            return go`${use('hostSend')}(${args[0]}, ${args[1]})`;
        }
        if (op === 'closeHandle') {
            table();
            hostImports.add('net');
            hostFunction('hostClose', () => ({
                signature: goText`func hostClose(handle int64) ${type(result)}`,
                uses: ['hostMu', 'hostObjects', importNode('net')],
                body: [
                    'hostMu.Lock()',
                    'object := hostObjects[handle]',
                    'delete(hostObjects, handle)',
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
                    unit(),
                ],
            }));
            return go`${use('hostClose')}(${args[0]})`;
        }
        if (op === 'readBytes') {
            hostImports.add('os');
            return helper('hostReadBytes', () => ({
                signature: goText`func hostReadBytes(path string) ${type(result)}`,
                uses: [importNode('os')],
                body: [
                    'data, err := os.ReadFile(path)',
                    { head: 'if err != nil', body: ['panic(err)'] },
                    'return data',
                ],
            }));
        }
        if (op === 'writeFile') {
            hostImports.add('os');
            hostFunction('hostWriteFile', () => ({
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
                    go`return ${zero(result)}`,
                ],
            }));
            return go`${use('hostWriteFile')}(${args[0]}, ${args[1]})`;
        }
        if (op === 'random') {
            hostImports.add('os').add('time');
            declareOnce('hostRandomState', 'var hostRandomState uint32');
            return helper('hostRandom', () => ({
                signature: 'func hostRandom(bound int64) int64',
                uses: [
                    'hostRandomState',
                    importNode('os'),
                    importNode('strconv'),
                    importNode('time'),
                ],
                body: [
                    {
                        head: 'if bound < 1 || bound >= 4294967296',
                        body: ['panic("random bound must be an integer in [1, 2^32)")'],
                    },
                    {
                        head: 'if hostRandomState == 0',
                        body: [
                            'hostRandomState = uint32(time.Now().UnixNano())',
                            {
                                head: 'if seed, ok := os.LookupEnv("LAMINAR_SEED"); ok',
                                body: [
                                    'n, _ := strconv.ParseUint(seed, 10, 64)',
                                    'hostRandomState = uint32(n)',
                                ],
                            },
                            {
                                head: 'if hostRandomState == 0',
                                body: ['hostRandomState = 2463534242'],
                            },
                        ],
                    },
                    'hostRandomState ^= hostRandomState << 13',
                    'hostRandomState ^= hostRandomState >> 17',
                    'hostRandomState ^= hostRandomState << 5',
                    'return int64(hostRandomState % uint32(bound))',
                ],
            }));
        }
        if (op === 'waitKey') {
            hostImports.add('os').add('os/exec').add('strings').add('sync').add('time');
            declareOnce('hostKeys', 'var hostKeys chan byte');
            declareOnce('hostKeysOnce', 'var hostKeysOnce sync.Once', [importNode('sync')]);
            return helper('hostKey', () => ({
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
                    '\thostKeys = make(chan byte, 64)',
                    '\tgo func() {',
                    '\t\tdefer close(hostKeys)',
                    '\t\tone := make([]byte, 1)',
                    '\t\tfor {',
                    '\t\t\tn, err := os.Stdin.Read(one)',
                    '\t\t\tif n == 1 {',
                    '\t\t\t\thostKeys <- one[0]',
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
                    'case b, ok := <-hostKeys:',
                    '\tif !ok {',
                    '\t\treturn ""',
                    '\t}',
                    '\treturn string([]byte{b})',
                    'case <-time.After(time.Duration(milliseconds) * time.Millisecond):',
                    '\treturn ""',
                    '}',
                ],
            }));
        }
        if (op === 'getInput') {
            hostImports.add('bufio').add('os');
            return helper(
                'hostInput',
                () => ({
                    signature: 'func hostInput(prompt string) string',
                    uses: ['stdin', importNode('bufio'), importNode('fmt'), importNode('os')],
                    body: [
                        'fmt.Print(prompt)',
                        { head: 'if stdin == nil', body: ['stdin = bufio.NewReader(os.Stdin)'] },
                        "line, _ := stdin.ReadString('\\n')",
                        {
                            head: "if len(line) > 0 && line[len(line)-1] == '\\n'",
                            body: ['line = line[:len(line)-1]'],
                        },
                        'return line',
                    ],
                }),
                'var stdin *bufio.Reader',
            );
        }
        return undefined;
    };
    return { nativeParameters, hostFunction, declareOnce, table, simpleNative };
}
