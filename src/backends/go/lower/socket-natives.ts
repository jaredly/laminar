import { goBytes } from '../strings.ts';
import type { Statement } from '../syntax.ts';
import { handleTable } from './host-natives.ts';
import { stateValue } from './hot.ts';
import { checkError, finish, importIo, ioError } from './io-natives.ts';
import { failure, recordPayload, type NativeFunction } from './native-failures.ts';

/** The handle or port in `arg0`, as text for an error. */
const resource = 'strconv.FormatInt(arg0, 10)';

/** The handle table, and the packages that every socket native may need. */
function startSocket(n: NativeFunction): void {
    const { hostImports, pkg } = n.low.registry;
    importIo(n);
    handleTable(n.low);
    hostImports.add('net').add('strconv');
    pkg('strconv');
}

/** Throws where the handle in `arg0` does not name an object of the right kind. */
const invalidHandle = (n: NativeFunction): Statement[] =>
    failure(n, 'InvalidHandle', recordPayload(n, 'InvalidHandle', ['arg0', goBytes(n.op)]));

export function listen(n: NativeFunction): void {
    startSocket(n);
    n.body.push(
        {
            head: 'if arg0 < 0 || arg0 >= 65536',
            body: failure(n, 'InvalidPort', 'arg0'),
        },
        'listener, err := net.Listen("tcp", ":"+strconv.FormatInt(arg0, 10))',
        checkError(n, resource),
    );
    n.low.registry.pkg('net');
    finish(n, `${n.low.names.use('hostRegister')}(listener)`);
}

export function accept(n: NativeFunction): void {
    const { use } = n.low.names;
    startSocket(n);
    n.body.push(
        'listener, valid := hostLookup(arg0).(net.Listener)',
        { head: 'if !valid', body: invalidHandle(n) },
        'connection, err := listener.Accept()',
        checkError(n, resource),
    );
    n.low.registry.pkg('net');
    use('hostLookup');
    finish(n, `${use('hostRegister')}(connection)`);
}

export function closeHandle(n: NativeFunction): void {
    const { low, abi, body } = n;
    const { go, returning, zero } = low.code;
    startSocket(n);
    const objects = stateValue(low, 'hostObjects');
    low.names.use('hostMu');
    low.names.use('hostObjects');
    body.push(
        'hostMu.Lock()',
        `object := ${objects}[arg0]`,
        {
            head: 'if object == nil',
            body: ['hostMu.Unlock()', go`return ${returning(abi, zero(abi.result))}`],
        },
        'closer, valid := object.(interface { Close() error })',
        { head: 'if !valid', body: ['hostMu.Unlock()', ...invalidHandle(n)] },
        `delete(${objects}, arg0)`,
        'hostMu.Unlock()',
        'err := closer.Close()',
        checkError(n, resource),
    );
    finish(n);
}

/** Finds the connection that `recv` and `send` use. */
function openConnection(n: NativeFunction): void {
    const { pkg } = n.low.registry;
    startSocket(n);
    pkg('net');
    pkg('io');
    n.low.names.use('hostLookup');
    n.body.push('connection, valid := hostLookup(arg0).(net.Conn)', {
        head: 'if !valid',
        body: invalidHandle(n),
    });
}

export function recv(n: NativeFunction): void {
    openConnection(n);
    n.body.push('buffer := make([]byte, 8192)', 'n, err := connection.Read(buffer)', {
        head: 'if n == 0 && err != nil && err != io.EOF',
        body: ioError(n, resource, 'err.Error()'),
    });
    finish(n, 'string(buffer[:n])');
}

export function send(n: NativeFunction): void {
    openConnection(n);
    n.body.push('remaining := []byte(arg1)', {
        head: 'for len(remaining) > 0',
        body: [
            'n, err := connection.Write(remaining)',
            checkError(n, resource),
            {
                head: 'if n == 0',
                body: ioError(n, resource, 'io.ErrNoProgress.Error()'),
            },
            'remaining = remaining[n:]',
        ],
    });
    finish(n);
}
