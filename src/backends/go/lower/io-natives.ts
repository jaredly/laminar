import type { Expr } from '@/src/backend/imperative/code.ts';
import { importNode } from '../reachable.ts';
import { goBytes } from '../strings.ts';
import type { Statement } from '../syntax.ts';
import { declareState, stateValue } from './hot.ts';
import { failure, recordPayload, type NativeFunction } from './native-failures.ts';

/** Throws an `IoError` about `resource`. */
const ioError = (n: NativeFunction, resource: Expr, message: Expr): Statement[] =>
    failure(n, 'IoError', recordPayload(n, 'IoError', [message, goBytes(n.op), resource]));

/** Throws the error that Go gave, if it gave one, which is in `err`. */
const checkError = (n: NativeFunction, resource: Expr): Statement => ({
    head: 'if err != nil',
    body: ioError(n, resource, 'err.Error()'),
});

/** Returns `result`, or the zero value of the native's result. */
function finish({ low, abi, body }: NativeFunction, result?: Expr): void {
    const { go, returning, zero } = low.code;
    body.push(go`return ${returning(abi, result ?? zero(abi.result))}`);
}

/** The packages that every native with an `IoError` may need. */
const importIo = ({ low }: NativeFunction): void =>
    void low.registry.hostImports.add('os').add('io');

/** `print`, `write` and `getInput`, which writes a prompt and then reads a line. */
export function writeOutput(n: NativeFunction): void {
    const { low, op, body } = n;
    const { pkg } = low.registry;
    importIo(n);
    pkg('os');
    pkg('io');
    body.push(
        low.code.go`outputText := arg0${op === 'print' ? ' + "\\n"' : ''}`,
        'written, err := io.WriteString(os.Stdout, outputText)',
        {
            head: 'if err == nil && written != len(outputText)',
            body: ['err = io.ErrShortWrite'],
        },
        checkError(n, '"stdout"'),
    );
    if (op === 'getInput') readLine(n);
    else finish(n);
}

function readLine(n: NativeFunction): void {
    const { hostImports, pkg } = n.low.registry;
    const stdin = stateValue(n.low, 'checkedStdin');
    hostImports.add('bufio');
    pkg('bufio');
    declareState(n.low, {
        name: 'checkedStdin',
        type: '*bufio.Reader',
        uses: [importNode('bufio')],
    });
    n.body.push(
        {
            head: `if ${stdin} == nil`,
            body: [`${stdin} = bufio.NewReader(os.Stdin)`],
        },
        `line, err := ${stdin}.ReadString('\\n')`,
        {
            head: 'if err != nil && err != io.EOF',
            body: ioError(n, '"stdin"', 'err.Error()'),
        },
        {
            head: "if len(line) > 0 && line[len(line)-1] == '\\n'",
            body: ['line = line[:len(line)-1]'],
        },
    );
    finish(n, 'line');
}
