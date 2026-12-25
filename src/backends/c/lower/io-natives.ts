import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Statement } from '../syntax.ts';
import { cText } from './code.ts';
import { failure, newString, recordPayload, type NativeFunction } from './native-failures.ts';
import { drop } from './ownership.ts';
import { readLens } from './storage.ts';

const savedError = 'int savedError = errno ? errno : EIO;';

/** Throws an `IoError` about `resource`. */
const ioError = (n: NativeFunction, resource: Expr, message: Expr): Statement[] =>
    failure(n, 'IoError', recordPayload(n, 'IoError', [message, newString(n.low, n.op), resource]));

/** Throws the error that the operating system gave, whose number is in `savedError`. */
const errnoError = (n: NativeFunction, resource: Expr): Statement[] =>
    ioError(
        n,
        resource,
        n.low.code
            .cc`${n.low.names.use('string_new')}(strerror(savedError), strlen(strerror(savedError)))`,
    );

/** `print`, `write` and `getInput`, which writes a prompt and then reads a line. */
export function writeOutput(n: NativeFunction): void {
    const { low, op, abi, body } = n;
    const { cc, returning, zero } = low.code;
    body.push('int outputFailed = 0;', {
        head: 'if (arg0 && fwrite(arg0->bytes, 1, arg0->length, stdout) != arg0->length)',
        body: ['outputFailed = 1;'],
    });
    if (op === 'print')
        body.push({ head: "if (fputc('\\n', stdout) == EOF)", body: ['outputFailed = 1;'] });
    body.push(
        'if (fflush(stdout) != 0) outputFailed = 1;',
        cc`${low.names.use('string_drop')}(arg0);`,
        {
            head: 'if (outputFailed)',
            body: [savedError, ...errnoError(n, newString(low, 'stdout'))],
        },
    );
    if (op === 'getInput') readLine(n);
    else body.push(cc`return ${returning(abi, zero(abi.result))};`);
}

function readLine(n: NativeFunction): void {
    const { low, abi, body } = n;
    const { use } = low.names;
    const { cc, returning } = low.code;
    body.push(
        'string_builder line = {0};',
        'int input;',
        {
            head: 'while ((input = getchar()) != EOF && input != 10)',
            body: ['char byte = (char)input;', cc`${use('builder_bytes')}(&line, &byte, 1);`],
        },
        {
            head: 'if (ferror(stdin))',
            body: [savedError, 'free(line.bytes);', ...errnoError(n, newString(low, 'stdin'))],
        },
        cc`return ${returning(abi, cc`${use('builder_finish')}(&line)`)};`,
    );
}

/** Reads one key within a time limit, without waiting for the end of the line. */
export function waitKey(n: NativeFunction): void {
    const { low, abi, body } = n;
    const { cc, returning } = low.code;
    const failsIf = (condition: string): Statement => ({
        head: `if (${condition})`,
        body: ['savedError = errno ? errno : EIO;'],
    });
    body.push(
        {
            head: 'if (fflush(stdout) != 0)',
            body: [savedError, ...errnoError(n, newString(low, 'stdout'))],
        },
        'struct termios saved;',
        'int raw = 0, savedError = 0;',
        {
            head: 'if (isatty(0))',
            body: [
                failsIf('tcgetattr(0, &saved) != 0'),
                {
                    head: 'else',
                    body: [
                        'struct termios unbuffered = saved;',
                        'unbuffered.c_lflag &= (tcflag_t)~(ICANON | ECHO);',
                        'unbuffered.c_cc[VMIN] = 1;',
                        'unbuffered.c_cc[VTIME] = 0;',
                        failsIf('tcsetattr(0, TCSANOW, &unbuffered) != 0'),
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
                failsIf('readyCount < 0 || (ready.revents & (POLLERR | POLLNVAL))'),
                {
                    head: 'else if (readyCount > 0)',
                    body: ['count = read(0, &byte, 1);', failsIf('count < 0')],
                },
            ],
        },
        failsIf('raw && tcsetattr(0, TCSANOW, &saved) != 0 && !savedError'),
        { head: 'if (savedError)', body: errnoError(n, newString(low, 'stdin')) },
        cc`return ${returning(abi, cc`${low.names.use('string_new')}(&byte, count == 1 ? 1 : 0)`)};`,
    );
}

/** Copies the file name in `arg0` to `path`, with a zero at its end. */
function openPath(n: NativeFunction, cleanup: Statement[]): void {
    n.body.push(
        'char path[4096];',
        {
            head: 'if (arg0 && (arg0->length >= sizeof path || memchr(arg0->bytes, 0, arg0->length)))',
            body: [
                ...cleanup,
                ...ioError(n, 'arg0', newString(n.low, 'Invalid or unsupported path')),
            ],
        },
        'size_t pathLength = arg0 ? arg0->length : 0;',
        'if (pathLength) memcpy(path, arg0->bytes, pathLength);',
        'path[pathLength] = 0;',
    );
}

export function readBytes(n: NativeFunction): void {
    const { low, abi, body } = n;
    const { type, use } = low.names;
    const { cc, returning } = low.code;
    openPath(n, []);
    body.push(
        'FILE *file = fopen(path, "rb");',
        { head: 'if (!file)', body: [savedError, ...errnoError(n, 'arg0')] },
        'string_builder contents = {0};',
        'char chunk[4096];',
        'size_t count;',
        {
            head: 'while ((count = fread(chunk, 1, sizeof chunk, file)) != 0)',
            body: [cc`${use('builder_bytes')}(&contents, chunk, count);`],
        },
        'int savedError = ferror(file) ? (errno ? errno : EIO) : 0;',
        'if (fclose(file) != 0 && !savedError) savedError = errno ? errno : EIO;',
        { head: 'if (savedError)', body: ['free(contents.bytes);', ...errnoError(n, 'arg0')] },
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
}

/** `writeFile` owns a vector of `Int`, whose elements have to be bytes. */
export function writeFile(n: NativeFunction): void {
    const { low, abi, body } = n;
    const { use } = low.names;
    const { cc } = low.code;
    const vector = abi.arguments[1]!;
    const dropped: Statement[] = [];
    drop(low, { expression: 'arg1', layout: vector }, dropped);
    const invalid = recordPayload(n, 'InvalidByte', ['(int64_t)index', 'invalid']);
    body.push({
        head: 'for (size_t index = 0; index < arg1.length; index++)',
        body: [
            'int64_t invalid = arg1.elements[index];',
            {
                head: 'if (invalid < 0 || invalid >= 256)',
                body: [
                    cc`${use('string_drop')}(arg0);`,
                    ...dropped,
                    ...failure(n, 'InvalidByte', invalid),
                ],
            },
        ],
    });
    openPath(n, dropped);
    body.push(
        cc`${low.names.type(vector)} bytes = arg1;`,
        cc`unsigned char *packed = bytes.length ? ${use('allocate_context')}(bytes.length) : NULL;`,
        {
            head: 'for (size_t index = 0; index < bytes.length; index++)',
            body: ['packed[index] = (unsigned char)bytes.elements[index];'],
        },
    );
    const freed = { head: 'if (packed)', body: [cc`${use('release_context')}(packed);`] };
    writeContents(n, 'packed', [freed, ...dropped]);
}

/** `writeBytes` borrows a vector of bytes. */
export function writeBytes(n: NativeFunction): void {
    const { low, abi, body } = n;
    const vector = low.layouts.endpoint(abi.arguments[1]!, 'read');
    openPath(n, []);
    const source = readLens(low, 'arg1', abi.arguments[1]!, vector);
    body.push(low.code.cc`${low.names.type(vector)} bytes = ${source};`);
    writeContents(n, 'bytes.elements', []);
}

/** Writes `bytes.length` bytes from `source` to the file at `path`. */
function writeContents(n: NativeFunction, source: string, cleanup: Statement[]): void {
    const { low, abi, body } = n;
    const { cc, returning, zero } = low.code;
    body.push(
        'FILE *file = fopen(path, "wb");',
        { head: 'if (!file)', body: [savedError, ...cleanup, ...errnoError(n, 'arg0')] },
        cText`size_t written = bytes.length ? fwrite(${source}, 1, bytes.length, file) : 0;`,
        'int savedError = written != bytes.length ? (errno ? errno : EIO) : 0;',
        'if (fclose(file) != 0 && !savedError) savedError = errno ? errno : EIO;',
        ...cleanup,
        { head: 'if (savedError)', body: errnoError(n, 'arg0') },
        cc`${low.names.use('string_drop')}(arg0);`,
        cc`return ${returning(abi, zero(abi.result))};`,
    );
}
