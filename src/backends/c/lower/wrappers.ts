import { givesReadOnly } from '@/src/backend/lowering-frame.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { requireImport } from '@/src/runtime-imports.ts';
import {
    maxCollectionLength,
    maxCollectionBytes,
    arrayResourceMessage,
} from '@/src/resource-limits.ts';
import { isIntegerStorage } from '@/src/scalars.ts';
import { cBytes } from '../strings.ts';
import { boundaryMarshalFamily } from '../boundary-marshal.ts';
import type { Statement } from '../syntax.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import type { LowerContext } from './context.ts';

/** Wrapper functions: dispose wrappers, host and native wrappers (the boundary wrappers come from the boundary family), and lens result adapters. Moved verbatim out of `lowerC`; `ctx` carries what these bodies read. */
export function wrapperFamily(ctx: LowerContext) {
    const {
        auxTypes,
        cText,
        cc,
        codes,
        declarations,
        disposers,
        dot,
        drop,
        duplicate,
        element,
        endpoint,
        equalValues,
        flush,
        helpers,
        incoming,
        joinCode,
        layout,
        member,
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
        tagOf,
        tagValue,
        type,
        unit,
        unsupported,
        use,
        variant,
        vectorAt,
        vectorSlice,
        zero,
    } = ctx;
    for (const w of program.wrappers) {
        if (w.kind !== 'dispose' || !w.captures.length) continue;
        const name = disposers.get(w.id)!;
        refs.within(name, () => {
            const signature = cText`${type(unit.id)} ${name}(void *environment)`;
            declarations.push(new Declaration(name, signature + ';'));
            const body: Statement[] = [cc`${type(w.environment)} *captured = environment;`];
            // The environment may be shared: only its last holder drops what it captured.
            const drops: Statement[] = [];
            w.captures.forEach((id, i) =>
                drop({ expression: cc`captured->capture${i}`, layout: id }, drops),
            );
            if (drops.length)
                body.push({ head: cc`if (${use('unique_context')}(captured))`, body: drops });
            body.push(cc`${use('release_context')}(captured);`, cc`return ${zero(unit.id)};`);
            helpers.push({ name, signature, body });
        });
    }
    // Native values fill their type's ABI entries; direct intrinsics retain the
    // explicit storage lowering below.
    const nativeEntries = new Set([
        ...program.wrappers
            .filter((w) => w.kind === 'native' && program.abis.find((a) => a.id === w.abi)?.error)
            .map((w) => w.id),
        ...program.callables
            .filter((c) => c.descriptor.kind === 'native')
            .flatMap((c) => c.entries.map((e) => e.wrapper)),
        // Result normalization calls its native source directly.
        ...program.wrappers.flatMap((w) =>
            'source' in w && program.wrappers.some((x) => x.id === w.source && x.kind === 'native')
                ? [w.source]
                : [],
        ),
    ]);
    const { emitBoundaryExport, emitHostWrapper, boundaryHelpers, nativeCodes } =
        boundaryMarshalFamily(ctx);
    for (const w of program.wrappers) {
        if (w.kind === 'host') {
            emitHostWrapper(w);
            continue;
        }
        if (w.kind !== 'native' || !nativeEntries.has(w.id)) continue;
        const abi = program.abis.find((a) => a.id === w.abi)!;
        const name = cText`native${nativeCodes.size}`;
        nativeCodes.set(w.id, name);
        refs.within(name, () => {
            const signature = cText`${returns(abi)} ${name}(void *environment${abi.arguments.map((id, i) => cText`, ${type(id)} arg${i}`).join('')})`;
            declarations.push(signature + ';');
            const body: Statement[] = [
                '(void)environment;',
                ...abi.arguments.map((_, i) => cc`(void)arg${i};`),
            ];
            let result: Expr;
            const op = requireImport(
                runtimeDefinition(program.semantic.program, w.definition),
                'c',
            ).name;
            const failure = (label: string, payload?: Expr): Statement[] => {
                if (!abi.error) return unsupported('A checked native requires an error ABI');
                const statements: Statement[] = [];
                const n = tagOf(abi.error, label);
                const v = variant(abi.error, n);
                let contents: Expr = payload ?? zero(v.layout);
                if (v.boxed) {
                    statements.push(
                        cc`${type(v.layout)} *failurePayload = ${use('allocate_context')}(sizeof *failurePayload);`,
                        cc`*failurePayload = ${contents};`,
                    );
                    contents = 'failurePayload';
                }
                statements.push(
                    cc`return (${returns(abi)}){.failed=true, .as.error=(${type(abi.error)}){.tag=${tagValue(abi.error, n)}, .as.v${n}=${contents}}};`,
                );
                return statements;
            };
            const string = (text: string): Expr => {
                const bytes = cBytes(text);
                return cc`${use('string_new')}(${bytes.literal}, ${bytes.length})`;
            };
            const recordPayload = (label: string, items: Expr[]): Expr => {
                const payload = variant(abi.error!, tagOf(abi.error!, label)).layout;
                return cc`(${type(payload)}){${joinCode(
                    layout(payload).fields.map((f, n) => cc`.${f.name}=${items[n]}`),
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
                ].includes(op)
            ) {
                const io = (resource: Expr, message: Expr): Statement[] =>
                    failure('IoError', recordPayload('IoError', [message, string(op), resource]));
                const errnoMessage = cc`${use('string_new')}(strerror(savedError), strlen(strerror(savedError)))`;
                const ioErrno = (resource: Expr): Statement[] => io(resource, errnoMessage);
                const savedError = 'int savedError = errno ? errno : EIO;';
                if (op === 'print' || op === 'write' || op === 'getInput') {
                    body.push('int outputFailed = 0;', {
                        head: 'if (arg0 && fwrite(arg0->bytes, 1, arg0->length, stdout) != arg0->length)',
                        body: ['outputFailed = 1;'],
                    });
                    if (op === 'print')
                        body.push({
                            head: "if (fputc('\\n', stdout) == EOF)",
                            body: ['outputFailed = 1;'],
                        });
                    body.push(
                        'if (fflush(stdout) != 0) outputFailed = 1;',
                        cc`${use('string_drop')}(arg0);`,
                        {
                            head: 'if (outputFailed)',
                            body: [savedError, ...ioErrno(string('stdout'))],
                        },
                    );
                    if (op === 'getInput') {
                        body.push(
                            'string_builder line = {0};',
                            'int input;',
                            {
                                head: 'while ((input = getchar()) != EOF && input != 10)',
                                body: [
                                    'char byte = (char)input;',
                                    cc`${use('builder_bytes')}(&line, &byte, 1);`,
                                ],
                            },
                            {
                                head: 'if (ferror(stdin))',
                                body: [
                                    savedError,
                                    'free(line.bytes);',
                                    ...ioErrno(string('stdin')),
                                ],
                            },
                            cc`return ${returning(abi, cc`${use('builder_finish')}(&line)`)};`,
                        );
                    } else body.push(cc`return ${returning(abi, zero(abi.result))};`);
                } else if (op === 'waitKey') {
                    body.push(
                        {
                            head: 'if (fflush(stdout) != 0)',
                            body: [savedError, ...ioErrno(string('stdout'))],
                        },
                        'struct termios saved;',
                        'int raw = 0, savedError = 0;',
                        {
                            head: 'if (isatty(0))',
                            body: [
                                {
                                    head: 'if (tcgetattr(0, &saved) != 0)',
                                    body: ['savedError = errno ? errno : EIO;'],
                                },
                                {
                                    head: 'else',
                                    body: [
                                        'struct termios unbuffered = saved;',
                                        'unbuffered.c_lflag &= (tcflag_t)~(ICANON | ECHO);',
                                        'unbuffered.c_cc[VMIN] = 1;',
                                        'unbuffered.c_cc[VTIME] = 0;',
                                        {
                                            head: 'if (tcsetattr(0, TCSANOW, &unbuffered) != 0)',
                                            body: ['savedError = errno ? errno : EIO;'],
                                        },
                                        { head: 'else', body: ['raw = 1;'] },
                                    ],
                                },
                            ],
                        },
                        'char byte = 0;',
                        'ssize_t count = 0;',
                        {
                            head: 'if (!savedError)',
                            body: [
                                'int timeout = arg0 < 0 ? 0 : arg0 > 2147483647 ? 2147483647 : (int)arg0;',
                                'struct pollfd ready = {0, POLLIN, 0};',
                                'int readyCount = poll(&ready, 1, timeout);',
                                {
                                    head: 'if (readyCount < 0 || (ready.revents & (POLLERR | POLLNVAL)))',
                                    body: ['savedError = errno ? errno : EIO;'],
                                },
                                {
                                    head: 'else if (readyCount > 0)',
                                    body: [
                                        'count = read(0, &byte, 1);',
                                        {
                                            head: 'if (count < 0)',
                                            body: ['savedError = errno ? errno : EIO;'],
                                        },
                                    ],
                                },
                            ],
                        },
                        {
                            head: 'if (raw && tcsetattr(0, TCSANOW, &saved) != 0 && !savedError)',
                            body: ['savedError = errno ? errno : EIO;'],
                        },
                        { head: 'if (savedError)', body: ioErrno(string('stdin')) },
                        cc`return ${returning(abi, cc`${use('string_new')}(&byte, count == 1 ? 1 : 0)`)};`,
                    );
                } else {
                    const ownedVector: Statement[] = [];
                    if (op === 'writeFile')
                        drop({ expression: 'arg1', layout: abi.arguments[1]! }, ownedVector);
                    if (op === 'writeFile') {
                        const invalid = recordPayload('InvalidByte', ['(int64_t)index', 'invalid']);
                        body.push({
                            head: 'for (size_t index = 0; index < arg1.length; index++)',
                            body: [
                                'int64_t invalid = arg1.elements[index];',
                                {
                                    head: 'if (invalid < 0 || invalid >= 256)',
                                    body: [
                                        cc`${use('string_drop')}(arg0);`,
                                        ...ownedVector,
                                        ...failure('InvalidByte', invalid),
                                    ],
                                },
                            ],
                        });
                    }
                    body.push(
                        'char path[4096];',
                        {
                            head: 'if (arg0 && (arg0->length >= sizeof path || memchr(arg0->bytes, 0, arg0->length)))',
                            body: [
                                ...ownedVector,
                                ...io('arg0', string('Invalid or unsupported path')),
                            ],
                        },
                        'size_t pathLength = arg0 ? arg0->length : 0;',
                        'if (pathLength) memcpy(path, arg0->bytes, pathLength);',
                        'path[pathLength] = 0;',
                    );
                    if (op === 'readBytes') {
                        body.push(
                            'FILE *file = fopen(path, "rb");',
                            { head: 'if (!file)', body: [savedError, ...ioErrno('arg0')] },
                            'string_builder contents = {0};',
                            'char chunk[4096];',
                            'size_t count;',
                            {
                                head: 'while ((count = fread(chunk, 1, sizeof chunk, file)) != 0)',
                                body: [cc`${use('builder_bytes')}(&contents, chunk, count);`],
                            },
                            'int savedError = ferror(file) ? (errno ? errno : EIO) : 0;',
                            'if (fclose(file) != 0 && !savedError) savedError = errno ? errno : EIO;',
                            {
                                head: 'if (savedError)',
                                body: ['free(contents.bytes);', ...ioErrno('arg0')],
                            },
                            cc`${type(abi.result)} result = {0};`,
                            {
                                head: 'if (contents.length)',
                                body: [
                                    'result.length = result.capacity = contents.length;',
                                    cc`result.elements = ${use('allocate_context')}(contents.length);`,
                                    'memcpy(result.elements, contents.bytes, contents.length);',
                                ],
                            },
                            'free(contents.bytes);',
                            cc`${use('string_drop')}(arg0);`,
                            cc`return ${returning(abi, 'result')};`,
                        );
                    } else {
                        const vector =
                            op === 'writeFile'
                                ? abi.arguments[1]!
                                : endpoint(abi.arguments[1]!, 'read');
                        const source =
                            op === 'writeFile'
                                ? 'arg1'
                                : read(storage.get(incoming('arg1', abi.arguments[1]!)), vector);
                        body.push(cc`${type(vector)} bytes = ${source};`);
                        const packedCleanup: Statement[] =
                            op === 'writeFile'
                                ? [
                                      {
                                          head: 'if (packed)',
                                          body: [cc`${use('release_context')}(packed);`],
                                      },
                                  ]
                                : [];
                        if (op === 'writeFile')
                            body.push(
                                cc`unsigned char *packed = bytes.length ? ${use('allocate_context')}(bytes.length) : NULL;`,
                                {
                                    head: 'for (size_t index = 0; index < bytes.length; index++)',
                                    body: ['packed[index] = (unsigned char)bytes.elements[index];'],
                                },
                            );
                        body.push(
                            'FILE *file = fopen(path, "wb");',
                            {
                                head: 'if (!file)',
                                body: [
                                    savedError,
                                    ...packedCleanup,
                                    ...ownedVector,
                                    ...ioErrno('arg0'),
                                ],
                            },
                            cText`size_t written = bytes.length ? fwrite(${op === 'writeFile' ? 'packed' : 'bytes.elements'}, 1, bytes.length, file) : 0;`,
                            'int savedError = written != bytes.length ? (errno ? errno : EIO) : 0;',
                            'if (fclose(file) != 0 && !savedError) savedError = errno ? errno : EIO;',
                            ...packedCleanup,
                            ...ownedVector,
                            { head: 'if (savedError)', body: ioErrno('arg0') },
                            cc`${use('string_drop')}(arg0);`,
                            cc`return ${returning(abi, zero(abi.result))};`,
                        );
                    }
                }
                helpers.push({ name, signature, body });
                return;
            }
            if (abi.error && op === 'panic') {
                body.push(...failure('Panic', 'arg0'));
                helpers.push({ name, signature, body });
                return;
            }
            if (abi.error) {
                const check = (condition: string, label: string, payload?: Expr) =>
                    body.push({ head: cText`if (${condition})`, body: failure(label, payload) });
                if (op === 'array') {
                    const discard: Statement[] = [];
                    drop({ expression: 'arg1', layout: abi.arguments[1]! }, discard);
                    body.push({
                        head: 'if (arg0 < 0)',
                        body: [...discard, ...failure('InvalidArrayLength', 'arg0')],
                    });
                    body.push({
                        // Check division before multiplication, including the allocation
                        // header. This works on both native and wasm32 size_t.
                        head: cText`if ((uint64_t)arg0 > ${maxCollectionLength} || (uint64_t)arg0 > (${maxCollectionBytes} - 2 * sizeof(size_t)) / sizeof arg1)`,
                        body: [
                            ...discard,
                            ...failure('ResourceLimit', string(arrayResourceMessage)),
                        ],
                    });
                }
                if (op === '[]' || op === 'swapElements' || op === 'slice') {
                    const parameter = op === '[]' ? 1 : 2;
                    const v = endpoint(abi.arguments[parameter]!, 'read');
                    const source = read(
                        storage.get(incoming(cText`arg${parameter}`, abi.arguments[parameter]!)),
                        v,
                    );
                    const length = cc`(int64_t)${dot(source, 'length')}`;
                    if (op === 'slice')
                        check(
                            cText`arg0 < 0 || arg1 < arg0 || arg1 > ${length}`,
                            'InvalidSlice',
                            recordPayload('InvalidSlice', ['arg1', length, 'arg0']),
                        );
                    else
                        for (const index of op === '[]' ? ['arg0'] : ['arg0', 'arg1'])
                            check(
                                cText`${index} < 0 || ${index} >= ${length}`,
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
                    check('arg0 < 1 || arg0 >= INT64_C(4294967296)', 'InvalidRandomBound', 'arg0');
                if (op === 'assert') {
                    check('!arg0', 'AssertionFailed', string('The condition is false'));
                    body.push(cc`return ${returning(abi, zero(abi.result))};`);
                    helpers.push({ name, signature, body });
                    return;
                }
                if (op === 'assertEqual') {
                    const bad = failure('AssertionFailed', string('assertEqual failed'));
                    const dropped: Statement[] = [];
                    abi.arguments.forEach((id, n) =>
                        drop({ expression: cText`arg${n}`, layout: id }, dropped),
                    );
                    body.push(
                        {
                            head: cc`if (!${equalValues('arg0', 'arg1', abi.arguments[0]!)})`,
                            body: [...dropped, ...bad],
                        },
                        ...dropped,
                        cc`return ${returning(abi, zero(abi.result))};`,
                    );
                    helpers.push({ name, signature, body });
                    return;
                }
            }
            const simple = simpleNative(
                op,
                abi.arguments.map((_, i) => `arg${i}`),
                abi.result,
                abi.arguments,
            );
            if (simple !== undefined) result = simple;
            else if (op === '[]') {
                const vector = endpoint(abi.arguments[1]!, 'read');
                const source = read(storage.get(incoming('arg1', abi.arguments[1]!)), vector);
                body.push(cc`${type(element(vector))} *at = ${vectorAt(vector)}(${source}, arg0);`);
                result = cc`(${type(abi.result)}){.read=at${layout(abi.result).fields.some((f) => f.name === 'replacement') ? ', .replacement=at' : ''}}`;
            } else if (op === 'slice') {
                const vector = endpoint(abi.arguments[2]!, 'read');
                const source = read(storage.get(incoming('arg2', abi.arguments[2]!)), vector);
                const restore = cText`restore_${name}`;
                const restoreSignature = refs.within(
                    restore,
                    () =>
                        cText`${type(unit.id)} ${restore}(void *opaque, ${type(vector)} replacement)`,
                );
                declarations.push(new Declaration(restore, restoreSignature + ';'));
                refs.within(restore, () =>
                    helpers.push({
                        name: restore,
                        signature: restoreSignature,
                        body: [
                            '(void)replacement;',
                            cc`${use('release_context')}(opaque);`,
                            cc`return ${zero(unit.id)};`,
                        ],
                    }),
                );
                use(restore);
                body.push(
                    cc`${type(vector)} *header = ${use('allocate_context')}(sizeof *header);`,
                    cc`*header = ${vectorSlice(vector)}(${source}, arg0, arg1);`,
                );
                result = cc`(${type(abi.result)}){.read=header, .restore=${restore}, .context=header${layout(abi.result).fields.some((f) => f.name === 'replacement') ? ', .replacement=header' : ''}}`;
            } else if (op === 'swapElements') {
                const vector = endpoint(abi.arguments[2]!, 'read');
                result = cc`${swapElements(vector, abi.result)}(${read(storage.get(incoming('arg2', abi.arguments[2]!)), vector)}, arg0, arg1)`;
            } else if (op === 'size') {
                const vector = endpoint(abi.arguments[0]!, 'read');
                result = cc`(int64_t)${dot(read(storage.get(incoming('arg0', abi.arguments[0]!)), vector), 'length')}`;
            } else if (op === 'dup')
                result = duplicate(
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
                        // Distinct replacement backing must preserve every untouched field.
                        const reads = layout(pointer.layout).fields,
                            writes = layout(replacement.layout).fields;
                        for (let n = 1; n < writes.length; n++) {
                            const from = reads[n]!,
                                to = writes[n]!;
                            if (
                                from.kind !== 'value' ||
                                to.kind !== 'value' ||
                                from.layout !== to.layout
                            )
                                return unsupported('Native fst changed an untouched field');
                            body.push(
                                cc`arg0.replacement->${member(to.name)} = arg0.read->${member(from.name)};`,
                            );
                        }
                    }
                    result = cc`(${type(abi.result)}){.read=&arg0.read->item0${output.fields.some((f) => f.name === 'replacement') ? cc`, .replacement=&arg0.${replacement ? 'replacement' : 'read'}->item0` : ''}}`;
                } else result = 'arg0.item0';
            } else return unsupported(cText`Native import ${w.definition}`);
            body.push(cc`return ${returning(abi, result)};`);
            helpers.push({ name, signature, body });
        });
    }
    const resultAdapters = new Map(
        program.wrappers
            .filter((w) => w.kind === 'adapt-lens-result')
            .map((w, n) => [w.id, `result_adapter${n}`]),
    );
    for (const w of program.wrappers) {
        if (w.kind !== 'adapt-lens-result') continue;
        const abi = program.abis.find((a) => a.id === w.abi)!;
        const source = program.wrappers.find((source) => source.id === w.source)!;
        if (source.kind !== 'invoke' && source.kind !== 'native')
            return unsupported('Result adapter requires a concrete body or native import');
        const raw = program.abis.find((a) => a.id === source.abi)!;
        const adapter = resultAdapters.get(w.id)!;
        const signature = refs.within(
            adapter,
            () =>
                cText`${returns(abi)} ${adapter}(void *environment${abi.arguments.map((id, n) => cText`, ${type(id)} arg${n}`).join('')})`,
        );
        declarations.push(new Declaration(adapter, signature + ';'));
        if (w.kind === 'adapt-lens-result') {
            const context = `LensResult${adapter}`,
                restore = `restore_${adapter}`;
            const input = endpoint(abi.result, 'read'),
                replacement = endpoint(abi.result, 'replacement');
            const separate = layout(abi.result).fields.some((f) => f.name === 'replacement');
            auxTypes.push(
                new Declaration(
                    context,
                    refs.within(
                        context,
                        () =>
                            cText`typedef struct { ${type(raw.result)} source; ${type(input)} read; ${separate ? cc`${type(replacement)} write;` : ''} } ${context};`,
                    ),
                ),
            );
            // The restoration function runs when the lens ends; it and its context
            // exist only because the adapter hands them out.
            refs.within(restore, () => {
                use(context);
                const restoreSignature = cText`${type(unit.id)} ${restore}(void *environment, ${type(replacement)} replacement)`;
                declarations.push(new Declaration(restore, restoreSignature + ';'));
                const fallback: Statement[] = [];
                // What a read-only lens is of may be shared, so nothing is written there.
                const writes = !givesReadOnly(program, source.id);
                if (writes && sumParts(raw.result))
                    sumWriteBack('ctx->source', raw.result, 'replacement', fallback);
                else if (writes)
                    flush(
                        'ctx->source',
                        raw.result,
                        { expression: 'replacement', layout: replacement },
                        fallback,
                    );
                helpers.push({
                    name: restore,
                    signature: restoreSignature,
                    body: [
                        cc`${context} *ctx = environment;`,
                        {
                            head: 'if (ctx->source.restore)',
                            body: ['ctx->source.restore(ctx->source.context, replacement);'],
                        },
                        ...(fallback.length ? [{ head: 'else', body: fallback }] : []),
                        cc`${use('release_context')}(ctx);`,
                        cc`return ${zero(unit.id)};`,
                    ],
                });
            });
            refs.within(adapter, () => {
                use(context);
                use(restore);
                const sourceCode = use(
                    source.kind === 'invoke'
                        ? codes.get(source.code)!
                        : nativeCodes.get(source.id)!,
                );
                helpers.push({
                    name: adapter,
                    signature,
                    body: [
                        ...(abi.error
                            ? [
                                  cc`${returns(raw)} outcome = ${sourceCode}(environment${abi.arguments.map((_, n) => cc`, arg${n}`).join('')});`,
                                  {
                                      head: 'if (outcome.failed)',
                                      body: [
                                          cc`return (${returns(abi)}){.failed = true, .as.error = outcome.as.error};`,
                                      ],
                                  },
                                  cc`${type(raw.result)} result = outcome.as.ok;`,
                              ]
                            : [
                                  cc`${type(raw.result)} result = ${sourceCode}(environment${abi.arguments.map((_, n) => cc`, arg${n}`).join('')});`,
                              ]),
                        cc`${context} *ctx = ${use('allocate_context')}(sizeof *ctx);`,
                        'ctx->source = result;',
                        cc`ctx->read = ${read(storage.get(incoming('ctx->source', raw.result)), input)};`,
                        cc`return ${returning(abi, cc`(${type(abi.result)}){.read=&ctx->read${separate ? ', .replacement=&ctx->write' : ''}, .restore=${restore}, .context=ctx}`)};`,
                    ],
                });
            });
            continue;
        }
    }
    /** Whether a directly called wrapper reads its environment: only captured code does. */
    const takesEnvironment = (id: string): boolean => {
        const w = program.wrappers.find((w) => w.id === id)!;
        return w.kind === 'invoke'
            ? program.code.find((c) => c.id === w.code)!.captures.length > 0
            : w.kind === 'adapt-lens-result'
              ? takesEnvironment(w.source)
              : false;
    };
    const wrapperFunction = (id: string): string => {
        const w = program.wrappers.find((w) => w.id === id)!;
        return use(
            (w.kind === 'invoke' ? codes.get(w.code) : undefined) ??
                resultAdapters.get(id) ??
                nativeCodes.get(id) ??
                unsupported('Wrapper has no callable function'),
        );
    };
    return {
        resultAdapters,
        takesEnvironment,
        wrapperFunction,
        emitBoundaryExport,
        boundaryHelpers,
        nativeCodes,
    };
}
