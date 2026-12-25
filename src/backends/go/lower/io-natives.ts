import type { Expr } from '@/src/backend/imperative/code.ts';
import { importNode } from '../reachable.ts';
import { goBytes } from '../strings.ts';
import type { Statement } from '../syntax.ts';
import { declareState, stateValue } from './hot.ts';
import { failure, recordPayload, type NativeFunction } from './native-failures.ts';
import { readLens } from './storage.ts';

/** Throws an `IoError` about `resource`. */
export const ioError = (n: NativeFunction, resource: Expr, message: Expr): Statement[] =>
    failure(n, 'IoError', recordPayload(n, 'IoError', [message, goBytes(n.op), resource]));

/** Throws the error that Go gave, if it gave one, which is in `err`. */
export const checkError = (n: NativeFunction, resource: Expr): Statement => ({
    head: 'if err != nil',
    body: ioError(n, resource, 'err.Error()'),
});

/** Returns `result`, or the zero value of the native's result. */
export function finish({ low, abi, body }: NativeFunction, result?: Expr): void {
    const { go, returning, zero } = low.code;
    body.push(go`return ${returning(abi, result ?? zero(abi.result))}`);
}

/** The packages that every native with an `IoError` may need. */
export const importIo = ({ low }: NativeFunction): void =>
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

export function readBytes(n: NativeFunction): void {
    const { low, abi, body } = n;
    importIo(n);
    low.registry.pkg('os');
    body.push('contents, err := os.ReadFile(arg0)', checkError(n, 'arg0'));
    finish(n, low.code.go`${low.names.type(abi.result)}(contents)`);
}

/** `writeFile`, which is given Ints that have to be bytes, and `writeBytes`, which borrows bytes. */
export function writeContents(n: NativeFunction): void {
    const { low, op, abi, body } = n;
    importIo(n);
    if (op === 'writeFile')
        body.push('contents := make([]byte, len(arg1))', {
            head: 'for index, value := range arg1',
            body: [
                {
                    head: 'if value < 0 || value > 255',
                    body: failure(
                        n,
                        'InvalidByte',
                        recordPayload(n, 'InvalidByte', ['int64(index)', 'value']),
                    ),
                },
                'contents[index] = byte(value)',
            ],
        });
    else {
        const id = abi.arguments[1]!;
        const source = readLens(low, 'arg1', id, low.layouts.endpoint(id, 'read'));
        body.push(low.code.go`contents := []byte(${source})`);
    }
    low.registry.pkg('os');
    body.push('err := os.WriteFile(arg0, contents, 0o644)', checkError(n, 'arg0'));
    finish(n);
}

/** Reads one key within a time limit, without waiting for the end of the line. */
export function waitKey(n: NativeFunction): void {
    const { low } = n;
    const { hostFunction, hostImports } = low.registry;
    const keys = stateValue(low, 'checkedKeys');
    const failed = stateValue(low, 'checkedKeyFailure');
    importIo(n);
    hostImports.add('sync').add('time').add('os/exec').add('strings');
    declareState(low, {
        name: 'checkedKeys',
        type: 'chan byte',
        initial: 'make(chan byte, 1)',
    });
    declareState(low, {
        name: 'checkedKeysOnce',
        type: 'sync.Once',
        uses: [importNode('sync')],
    });
    declareState(low, { name: 'checkedKeyFailure', type: 'error' });
    const helper = hostFunction('checkedWaitKey', () => ({
        signature: 'func checkedWaitKey(milliseconds int64) (value string, failure error)',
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
            `checkedKeysOnce.Do(func() { go func() { defer close(${keys}); buffer := make([]byte, 1); for { n, err := os.Stdin.Read(buffer); if n > 0 { ${keys} <- buffer[0] }; if err != nil { if err != io.EOF { ${failed} = err }; return } } }() })`,
            { head: 'if milliseconds < 0', body: ['milliseconds = 0'] },
            {
                head: 'if milliseconds > 9223372036854',
                body: ['milliseconds = 9223372036854'],
            },
            'select {',
            `case keyByte, ok := <-${keys}:`,
            `\tif !ok { return "", ${failed} }`,
            '\treturn string([]byte{keyByte}), nil',
            'case <-time.After(time.Duration(milliseconds) * time.Millisecond):',
            '\treturn "", nil',
            '}',
        ],
    }));
    n.body.push(`key, err := ${helper}(arg0)`, checkError(n, '"stdin"'));
    finish(n, 'key');
}
