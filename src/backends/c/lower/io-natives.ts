import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Statement } from '../syntax.ts';
import { failure, newString, recordPayload, type NativeFunction } from './native-failures.ts';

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
