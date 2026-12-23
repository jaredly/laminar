import { givesReadOnly } from '@/src/backend/lowering-frame.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { requireImport } from '@/src/runtime-imports.ts';
import { printGoStatements, type Statement } from '../syntax.ts';
import {
    maxCollectionLength,
    maxCollectionBytes,
    arrayResourceMessage,
} from '@/src/resource-limits.ts';
import { isIntegerStorage } from '@/src/scalars.ts';
import { importNode } from '../reachable.ts';
import { goBytes } from '../strings.ts';
import { boundaryMarshalFamily } from '../boundary-marshal.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { LowerContext } from './context.ts';

/** Wrapper functions: host and native wrappers (the boundary wrappers come from the boundary family) and lens result adapters. Moved verbatim out of `lowerGo`; `ctx` carries what these bodies read. */
export function wrapperFamily(ctx: LowerContext) {
    const {
        callCode,
        codes,
        copyValue,
        declareOnce,
        endpoint,
        equalValues,
        field,
        flush,
        go,
        goText,
        helpers,
        hostFunction,
        hostImports,
        incoming,
        joinCode,
        layout,
        pkg,
        program,
        read,
        refs,
        returning,
        returns,
        simpleNative,
        storage,
        sumParts,
        sumWriteBack,
        swapElements,
        table,
        tagOf,
        tagValue,
        type,
        unit,
        unsupported,
        use,
        variant,
        vectorSlice,
        writeBytes,
        zero,
    } = ctx;
    const nativeEntries = new Set([
        ...program.wrappers
            .filter((w) => w.kind === 'native' && program.abis.find((a) => a.id === w.abi)?.error)
            .map((w) => w.id),
        ...program.callables
            .filter((c) => c.descriptor.kind === 'native')
            .flatMap((c) => c.entries.map((e) => e.wrapper)),
        ...program.wrappers.flatMap((w) => ('source' in w ? [w.source] : [])),
    ]);
    const { emitGoHostWrapper, emitGoRun, boundaryHelpers, nativeCodes } =
        boundaryMarshalFamily(ctx);

    for (const w of program.wrappers) {
        if (w.kind === 'host') {
            emitGoHostWrapper(w);
            continue;
        }
        if (w.kind !== 'native' || !nativeEntries.has(w.id)) continue;
        const abi = program.abis.find((a) => a.id === w.abi)!;
        const name = goText`native${nativeCodes.size}`;
        nativeCodes.set(w.id, name);
        refs.within(name, () => {
            const args = joinCode(
                abi.arguments.map((id, i) => go`, arg${i} ${type(id)}`),
                '',
            );
            const signature = goText`func ${name}(environment any${args}) ${returns(abi)}`;
            const body: Statement[] = [];
            let result: Expr;
            const op = requireImport(
                runtimeDefinition(program.semantic.program, w.definition),
                'go',
            ).name;
            const failure = (label: string, payload?: Expr): Statement[] => {
                if (!abi.error) return unsupported('A checked native requires an error ABI');
                const statements: Statement[] = [];
                const n = tagOf(abi.error, label);
                const v = variant(abi.error, n);
                const contents = v.boxed ? '&failurePayload' : (payload ?? zero(v.layout));
                if (v.boxed) statements.push(go`failurePayload := ${payload ?? zero(v.layout)}`);
                statements.push(
                    go`return ${zero(abi.result)}, ${type(abi.error)}{tag: ${tagValue(abi.error, n)}, v${n}: ${contents}}, true`,
                );
                return statements;
            };
            const recordPayload = (label: string, items: Expr[]): Expr => {
                const payload = variant(abi.error!, tagOf(abi.error!, label)).layout;
                return go`${type(payload)}{${joinCode(
                    layout(payload).fields.map((f, n) => go`${field(f.name)}: ${items[n]}`),
                    ', ',
                )}}`;
            };
            if (
                abi.error &&
                [
                    'print',
                    'write',
                    'getInput',
                    'waitKey',
                    'readBytes',
                    'writeFile',
                    'writeBytes',
                    'listen',
                    'accept',
                    'recv',
                    'send',
                    'closeHandle',
                ].includes(op)
            ) {
                const io = (resource: Expr, message: Expr): Statement[] =>
                    failure('IoError', recordPayload('IoError', [message, goBytes(op), resource]));
                hostImports.add('os').add('io');
                const finish = (result: Expr = zero(abi.result)) =>
                    body.push(go`return ${returning(abi, result)}`);
                const error = (resource: Expr) => ({
                    head: 'if err != nil',
                    body: io(resource, 'err.Error()'),
                });
                if (op === 'print' || op === 'write' || op === 'getInput') {
                    pkg('os');
                    pkg('io');
                    body.push(
                        go`outputText := arg0${op === 'print' ? ' + "\\n"' : ''}`,
                        'written, err := io.WriteString(os.Stdout, outputText)',
                        {
                            head: 'if err == nil && written != len(outputText)',
                            body: ['err = io.ErrShortWrite'],
                        },
                        error('"stdout"'),
                    );
                    if (op === 'getInput') {
                        hostImports.add('bufio');
                        pkg('bufio');
                        declareOnce('checkedStdin', 'var checkedStdin *bufio.Reader', [
                            importNode('bufio'),
                        ]);
                        body.push(
                            {
                                head: 'if checkedStdin == nil',
                                body: ['checkedStdin = bufio.NewReader(os.Stdin)'],
                            },
                            "line, err := checkedStdin.ReadString('\\n')",
                            {
                                head: 'if err != nil && err != io.EOF',
                                body: io('"stdin"', 'err.Error()'),
                            },
                            {
                                head: "if len(line) > 0 && line[len(line)-1] == '\\n'",
                                body: ['line = line[:len(line)-1]'],
                            },
                        );
                        finish('line');
                    } else finish();
                } else if (op === 'readBytes') {
                    pkg('os');
                    body.push('contents, err := os.ReadFile(arg0)', error('arg0'));
                    finish(go`${type(abi.result)}(contents)`);
                } else if (op === 'writeBytes' || op === 'writeFile') {
                    if (op === 'writeFile') {
                        body.push('contents := make([]byte, len(arg1))', {
                            head: 'for index, value := range arg1',
                            body: [
                                {
                                    head: 'if value < 0 || value > 255',
                                    body: failure(
                                        'InvalidByte',
                                        recordPayload('InvalidByte', ['int64(index)', 'value']),
                                    ),
                                },
                                'contents[index] = byte(value)',
                            ],
                        });
                    } else {
                        const vector = endpoint(abi.arguments[1]!, 'read');
                        body.push(
                            go`contents := []byte(${read(storage.get(incoming('arg1', abi.arguments[1]!)), vector)})`,
                        );
                    }
                    pkg('os');
                    body.push('err := os.WriteFile(arg0, contents, 0o644)', error('arg0'));
                    finish();
                } else if (op === 'waitKey') {
                    hostImports.add('sync').add('time').add('os/exec').add('strings');
                    declareOnce('checkedKeys', 'var checkedKeys = make(chan byte, 1)');
                    declareOnce('checkedKeysOnce', 'var checkedKeysOnce sync.Once', [
                        importNode('sync'),
                    ]);
                    declareOnce('checkedKeyFailure', 'var checkedKeyFailure error');
                    hostFunction('checkedWaitKey', () => ({
                        signature:
                            'func checkedWaitKey(milliseconds int64) (value string, failure error)',
                        uses: [
                            'checkedKeys',
                            'checkedKeysOnce',
                            'checkedKeyFailure',
                            importNode('io'),
                            importNode('os'),
                            importNode('os/exec'),
                            importNode('strings'),
                            importNode('time'),
                        ],
                        body: [
                            'info, err := os.Stdin.Stat()',
                            { head: 'if err != nil', body: ['return "", err'] },
                            {
                                head: 'if info.Mode()&os.ModeCharDevice != 0',
                                body: [
                                    'query := exec.Command("stty", "-g")',
                                    'query.Stdin = os.Stdin',
                                    'saved, err := query.Output()',
                                    { head: 'if err != nil', body: ['return "", err'] },
                                    'raw := exec.Command("stty", "-icanon", "-echo")',
                                    'raw.Stdin = os.Stdin',
                                    {
                                        head: 'if err := raw.Run(); err != nil',
                                        body: ['return "", err'],
                                    },
                                    'defer func() { back := exec.Command("stty", strings.TrimSpace(string(saved))); back.Stdin = os.Stdin; if err := back.Run(); failure == nil { failure = err } }()',
                                ],
                            },
                            'checkedKeysOnce.Do(func() { go func() { defer close(checkedKeys); buffer := make([]byte, 1); for { n, err := os.Stdin.Read(buffer); if n > 0 { checkedKeys <- buffer[0] }; if err != nil { if err != io.EOF { checkedKeyFailure = err }; return } } }() })',
                            { head: 'if milliseconds < 0', body: ['milliseconds = 0'] },
                            {
                                head: 'if milliseconds > 9223372036854',
                                body: ['milliseconds = 9223372036854'],
                            },
                            'select {',
                            'case keyByte, ok := <-checkedKeys:',
                            '\tif !ok { return "", checkedKeyFailure }',
                            '\treturn string([]byte{keyByte}), nil',
                            'case <-time.After(time.Duration(milliseconds) * time.Millisecond):',
                            '\treturn "", nil',
                            '}',
                        ],
                    }));
                    body.push(`key, err := ${use('checkedWaitKey')}(arg0)`, error('"stdin"'));
                    finish('key');
                } else {
                    table();
                    hostImports.add('net').add('strconv');
                    pkg('strconv');
                    const invalid = (): Statement[] =>
                        failure(
                            'InvalidHandle',
                            recordPayload('InvalidHandle', ['arg0', goBytes(op)]),
                        );
                    if (op === 'listen') {
                        body.push(
                            {
                                head: 'if arg0 < 0 || arg0 >= 65536',
                                body: failure('InvalidPort', 'arg0'),
                            },
                            'listener, err := net.Listen("tcp", ":"+strconv.FormatInt(arg0, 10))',
                            error('strconv.FormatInt(arg0, 10)'),
                        );
                        pkg('net');
                        finish(`${use('hostRegister')}(listener)`);
                    } else if (op === 'accept') {
                        body.push(
                            'listener, valid := hostLookup(arg0).(net.Listener)',
                            { head: 'if !valid', body: invalid() },
                            'connection, err := listener.Accept()',
                            error('strconv.FormatInt(arg0, 10)'),
                        );
                        pkg('net');
                        use('hostLookup');
                        finish(`${use('hostRegister')}(connection)`);
                    } else if (op === 'closeHandle') {
                        use('hostMu');
                        use('hostObjects');
                        body.push(
                            'hostMu.Lock()',
                            'object := hostObjects[arg0]',
                            {
                                head: 'if object == nil',
                                body: [
                                    'hostMu.Unlock()',
                                    go`return ${returning(abi, zero(abi.result))}`,
                                ],
                            },
                            'closer, valid := object.(interface { Close() error })',
                            { head: 'if !valid', body: ['hostMu.Unlock()', ...invalid()] },
                            'delete(hostObjects, arg0)',
                            'hostMu.Unlock()',
                            'err := closer.Close()',
                            error('strconv.FormatInt(arg0, 10)'),
                        );
                        finish();
                    } else {
                        pkg('net');
                        pkg('io');
                        use('hostLookup');
                        body.push('connection, valid := hostLookup(arg0).(net.Conn)', {
                            head: 'if !valid',
                            body: invalid(),
                        });
                        if (op === 'recv') {
                            body.push(
                                'buffer := make([]byte, 8192)',
                                'n, err := connection.Read(buffer)',
                                {
                                    head: 'if n == 0 && err != nil && err != io.EOF',
                                    body: io('strconv.FormatInt(arg0, 10)', 'err.Error()'),
                                },
                            );
                            finish('string(buffer[:n])');
                        } else {
                            body.push('remaining := []byte(arg1)', {
                                head: 'for len(remaining) > 0',
                                body: [
                                    'n, err := connection.Write(remaining)',
                                    error('strconv.FormatInt(arg0, 10)'),
                                    {
                                        head: 'if n == 0',
                                        body: io(
                                            'strconv.FormatInt(arg0, 10)',
                                            'io.ErrNoProgress.Error()',
                                        ),
                                    },
                                    'remaining = remaining[n:]',
                                ],
                            });
                            finish();
                        }
                    }
                }
                helpers.push({ signature, body });
                return;
            }
            if (abi.error && op === 'panic') {
                body.push(...failure('Panic', 'arg0'));
                helpers.push({ signature, body });
                return;
            }
            if (abi.error) {
                const check = (condition: string, label: string, payload?: Expr) =>
                    body.push({ head: goText`if ${condition}`, body: failure(label, payload) });
                if (op === 'array') {
                    check('arg0 < 0', 'InvalidArrayLength', 'arg0');
                    hostImports.add('unsafe');
                    pkg('unsafe');
                    body.push('elementBytes := uint64(unsafe.Sizeof(arg1))', {
                        head: 'if elementBytes == 0',
                        body: ['elementBytes = 1'],
                    });
                    check(
                        goText`arg0 > ${maxCollectionLength} || uint64(arg0) > ${maxCollectionBytes} / elementBytes`,
                        'ResourceLimit',
                        JSON.stringify(arrayResourceMessage),
                    );
                }
                if (op === '[]' || op === 'swapElements' || op === 'slice') {
                    const parameter = op === '[]' ? 1 : 2;
                    const v = endpoint(abi.arguments[parameter]!, 'read');
                    const source = read(
                        storage.get(incoming(goText`arg${parameter}`, abi.arguments[parameter]!)),
                        v,
                    );
                    const length = go`int64(len(${source}))`;
                    if (op === 'slice')
                        check(
                            goText`arg0 < 0 || arg1 < arg0 || arg1 > ${length}`,
                            'InvalidSlice',
                            recordPayload('InvalidSlice', ['arg1', length, 'arg0']),
                        );
                    else
                        for (const index of op === '[]' ? ['arg0'] : ['arg0', 'arg1'])
                            check(
                                goText`${index} < 0 || ${index} >= ${length}`,
                                'IndexOutOfBounds',
                                recordPayload('IndexOutOfBounds', [index, length]),
                            );
                }
                if (['/', '%'].includes(op) && isIntegerStorage(layout(abi.arguments[0]!).kind))
                    check('arg1 == 0', 'DivisionByZero');
                if (['bitShiftLeft', 'bitShiftRight'].includes(op))
                    check('arg1 < 0', 'NegativeShift', 'arg1');
                if (op === 'charFromCode')
                    check(
                        'arg0 < 0 || arg0 > 0x10FFFF || (arg0 >= 0xD800 && arg0 <= 0xDFFF)',
                        'InvalidCharCode',
                        'arg0',
                    );
                if (['round', 'floor', 'ceil', 'trunc'].includes(op))
                    check(
                        '!(arg0 >= -9223372036854775808.0 && arg0 < 9223372036854775808.0)',
                        'IntConversion',
                        'arg0',
                    );
                if (op === 'random')
                    check('arg0 < 1 || arg0 >= 4294967296', 'InvalidRandomBound', 'arg0');
                if (op === 'assert') {
                    check('!arg0', 'AssertionFailed', '"The condition is false"');
                    body.push(go`return ${returning(abi, zero(abi.result))}`);
                    helpers.push({ signature, body });
                    return;
                }
                if (op === 'assertEqual') {
                    check(
                        goText`!${equalValues('arg0', 'arg1', abi.arguments[0]!)}`,
                        'AssertionFailed',
                        '"assertEqual failed"',
                    );
                    body.push(go`return ${returning(abi, zero(abi.result))}`);
                    helpers.push({ signature, body });
                    return;
                }
            }
            const simple = simpleNative(
                op,
                abi.arguments.map((_, i) => go`arg${i}`),
                abi.result,
                abi.arguments,
            );
            if (simple !== undefined) result = simple;
            else if (op === '[]') {
                const vector = endpoint(abi.arguments[1]!, 'read');
                const source = read(storage.get(incoming('arg1', abi.arguments[1]!)), vector);
                body.push(go`at := &(${source})[arg0]`);
                result = go`${type(abi.result)}{read: at${layout(abi.result).fields.some((f) => f.name === 'replacement') ? ', replacement: at' : ''}}`;
            } else if (op === 'slice') {
                const vector = endpoint(abi.arguments[2]!, 'read');
                const source = read(storage.get(incoming('arg2', abi.arguments[2]!)), vector);
                body.push(go`header := ${vectorSlice(vector)}(${source}, arg0, arg1)`);
                result = go`${type(abi.result)}{read: &header${layout(abi.result).fields.some((f) => f.name === 'replacement') ? ', replacement: &header' : ''}}`;
            } else if (op === 'swapElements') {
                const vector = endpoint(abi.arguments[2]!, 'read');
                body.push(
                    go`${swapElements(vector)}(${read(storage.get(incoming('arg2', abi.arguments[2]!)), vector)}, arg0, arg1)`,
                );
                result = zero(abi.result);
            } else if (op === 'writeBytes') {
                const vector = endpoint(abi.arguments[1]!, 'read');
                body.push(
                    go`${writeBytes(vector)}(arg0, ${read(storage.get(incoming('arg1', abi.arguments[1]!)), vector)})`,
                );
                result = zero(abi.result);
            } else if (op === 'size') {
                const vector = endpoint(abi.arguments[0]!, 'read');
                result = go`int64(len(${read(storage.get(incoming('arg0', abi.arguments[0]!)), vector)}))`;
            } else if (op === 'dup')
                result = copyValue(
                    read(storage.get(incoming('arg0', abi.arguments[0]!)), abi.result),
                    abi.result,
                );
            else if (op === 'fst') {
                const input = layout(abi.arguments[0]!),
                    output = layout(abi.result);
                const pointer = input.fields.find((f) => f.name === 'read');
                if (pointer?.kind === 'pointer' && pointer.layout) {
                    const replacement = input.fields.find((f) => f.name === 'replacement');
                    if (replacement?.kind === 'pointer' && replacement.layout) {
                        layout(replacement.layout)
                            .fields.slice(1)
                            .forEach((f) =>
                                body.push(
                                    go`arg0.replacement.${field(f.name)} = arg0.read.${field(f.name)}`,
                                ),
                            );
                    }
                    result = go`${type(abi.result)}{read: &arg0.read.item0${output.fields.some((f) => f.name === 'replacement') ? go`, replacement: &arg0.${replacement ? 'replacement' : 'read'}.item0` : ''}}`;
                } else result = 'arg0.item0';
            } else return unsupported(goText`Native import ${w.definition}`);
            body.push(go`return ${returning(abi, result)}`);
            helpers.push({ signature, body });
        });
    }

    const resultAdapters = new Map(
        program.wrappers
            .filter((w) => w.kind === 'adapt-lens-result')
            .map((w, n) => [w.id, go`result_adapter${n}`]),
    );

    for (const w of program.wrappers) {
        if (w.kind !== 'adapt-lens-result') {
            continue;
        }
        const abi = program.abis.find((a) => a.id === w.abi)!;
        const source = program.wrappers.find((s) => s.id === w.source)!;
        if (source.kind !== 'invoke' && source.kind !== 'native') {
            return unsupported('Result adapter requires a concrete body or native import');
        }
        const sourceCode =
            source.kind === 'invoke' ? codes.get(source.code)! : nativeCodes.get(source.id)!;
        refs.within(String(resultAdapters.get(w.id)), () => {
            use(sourceCode);
            const args = joinCode(
                abi.arguments.map((id, n) => go`, arg${n} ${type(id)}`),
                '',
            );
            const signature = goText`func ${resultAdapters.get(w.id)}(environment any${args}) ${returns(abi)}`;

            {
                const raw = program.abis.find((a) => a.id === source.abi)!;
                const input = endpoint(abi.result, 'read'),
                    replacement = endpoint(abi.result, 'replacement');
                const separate = layout(abi.result).fields.some((f) => f.name === 'replacement');
                const fallback: Statement[] = [];
                // What a read-only lens is of may be shared, so nothing is written there.
                const writes = !givesReadOnly(program, source.id);
                if (writes && sumParts(raw.result))
                    sumWriteBack('result', raw.result, 'replacement', fallback);
                else if (writes)
                    flush(
                        'result',
                        raw.result,
                        { expression: 'replacement', layout: replacement },
                        fallback,
                    );
                helpers.push({
                    signature,
                    body: [
                        go`${abi.error ? 'result, thrown, failed' : 'result'} := ${
                            source.kind === 'invoke'
                                ? callCode(
                                      source.code,
                                      () => 'environment',
                                      abi.arguments.map((_, n) => go`arg${n}`),
                                  )
                                : go`${sourceCode}(environment${joinCode(
                                      abi.arguments.map((_, n) => go`, arg${n}`),
                                      '',
                                  )})`
                        }`,
                        ...(abi.error
                            ? [
                                  {
                                      head: 'if failed',
                                      body: [go`return ${zero(abi.result)}, thrown, true`],
                                  },
                              ]
                            : []),
                        go`focus := ${read(storage.get(incoming('result', raw.result)), input)}`,
                        ...(separate ? [go`var write ${type(replacement)}`] : []),
                        go`return ${returning(abi, go`${type(abi.result)}{read: &focus${separate ? ', replacement: &write' : ''}, restore: func(_ any, replacement ${type(replacement)}) ${type(unit.id)} {\n${joinCode(printGoStatements([{ head: 'if result.restore != nil', body: ['result.restore(result.context, replacement)'] }, ...(fallback.length ? [{ head: 'else', body: fallback }] : []), go`return ${zero(unit.id)}`], 1), '\n')}\n}}`)}`,
                    ],
                });
            }
        });
    }
    return { resultAdapters, emitGoRun, boundaryHelpers, nativeCodes };
}
