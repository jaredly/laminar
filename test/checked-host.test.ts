import { expect, it } from 'bun:test';
import { compileSource } from './backend/checked-source.ts';
import { selectedBackends, expectRun, whereAsync } from './backend/backends.ts';
import { goTarget } from '../src/backend/target.ts';
import { runTestHost, testNetwork } from './platforms/test-host.ts';
import { successfulValue } from './backend/checked-entry.ts';

// Output is a platform operation now. Compiled-backend output coverage lives with the
// `demo-io` conformance test; this exercises the reference host through the test platform.
it('runs Console.print and Console.write through the test platform host', () => {
    const { result, output } = runTestHost(
        'try { Console.print("hello")\n Console.write("world")\n 42 } catch { IoError(_) -> -1 }',
    );
    expect(successfulValue(result)).toBe(42);
    expect(output).toBe('hello\nworld');
});

it('handles a missing file as the checked IoError on the test platform', () => {
    const { result } = runTestHost(
        `try { let _ = File.readBytes("missing")\n ("success", "") } catch { IoError({operation, resource}) -> (operation, resource) }`,
    );
    expect(successfulValue(result)).toEqual(['readBytes', 'missing']);
});

it('handles an invalid byte and leaves the file untouched on the test platform', () => {
    const { result, files } = runTestHost(
        `try { File.writeFile("bytes", [:1,256:])\n 0 } catch { InvalidByte({index, value}) -> index + value\n IoError(_) -> -1 }`,
        { files: { bytes: Uint8Array.from([9, 8, 7]) } },
    );
    expect(successfulValue(result)).toBe(257);
    expect([...files.bytes!]).toEqual([9, 8, 7]);
});

it('restores a borrowed vector after a failed write on the test platform', () => {
    const { result } = runTestHost(
        `{ let mut bytes = [:U8.fromInteger(1),U8.fromInteger(2):]
try { File.writeFile("dir", [:1,256:]) } catch { InvalidByte(_) -> () }
bytes }`,
        {},
    );
    expect(successfulValue(result)).toEqual([1, 2] as never);
});

it('handles a file error inside cleanup on the test platform', () => {
    const { result, output } = runTestHost(
        `fn hold(mut n) ~{ lens x <- n
    try { let _ = File.readBytes("missing")
        () } catch {
        IoError(_) -> try { Console.print("cleanup caught") } catch { IoError(_) -> () }
    }
}
{ let x = ~hold(1)
 () }`,
        {},
    );
    expect(successfulValue(result)).toBeNull();
    expect(output).toBe('cleanup caught\n');
});

it('reference handles end of input for the moved host operations', () => {
    expect(successfulValue(runTestHost('Console.getInput("")', { stdin: '' }).result)).toBe('');
    expect(successfulValue(runTestHost('Console.waitKey(0)', { key: '' }).result)).toBe('');
});

it('normalizes an injected stdout failure without catching implementation faults', () => {
    const { result } = runTestHost(
        'try { Console.print("x")\n ("ok", "", "") } catch { IoError({message, operation, resource}) -> (message, operation, resource) }',
        {
            host: {
                stdout: () => {
                    throw Error('broken pipe');
                },
            },
        },
    );
    expect(successfulValue(result)).toEqual(['broken pipe', 'print', 'stdout']);
});

const channelSource = `{ let ch = chanNew()
 Task.detach(~async chanSend(ch, 7))
 chanRecv(ch) }`;
it('emits channel code for the compiler runtime service', () =>
    whereAsync('go', () =>
        expect(
            compileSource(channelSource, { target: goTarget('test') }).code.length,
        ).toBeGreaterThan(0),
    ));
if (selectedBackends().includes('go'))
    it(
        'Go keeps channel handles intact beside a task',
        () => expectRun('go', channelSource, { expected: 7 }),
        60000,
    );

// Network is a foreign platform operation now. The in-repo test platform supplies
// deterministic sockets through the reference evaluator's foreign hook.
it('runs Network listen, accept and send through the test platform', () => {
    const { result, network } = runTestHost(
        `{ let listener = Network.listen(0)
 let conn = Network.accept(listener)
 Network.send(conn, "pong")
 1 }`,
    );
    expect(successfulValue(result)).toBe(1);
    expect(network.listeners.size).toBe(1);
    expect([...network.connections.values()].map((conn) => conn.sent)).toEqual(['pong']);
});

it('runs Network recv through the test platform', () => {
    const { result } = runTestHost(
        `{ let listener = Network.listen(0)
 let conn = Network.accept(listener)
 Network.recv(conn) }`,
        { network: testNetwork({ acceptInbox: ['ping'] }) },
    );
    expect(successfulValue(result)).toBe('ping');
});

it('closes an unknown network handle harmlessly', () => {
    const { result } = runTestHost('{ Network.closeHandle(999)\n Network.closeHandle(999)\n 1 }');
    expect(successfulValue(result)).toBe(1);
});

it('reports InvalidPort and InvalidHandle as checked errors on the test platform', () => {
    const port = runTestHost(
        'try { let _ = Network.listen(-1)\n -1 } catch { InvalidPort(n) -> n }',
    );
    expect(successfulValue(port.result)).toBe(-1);
    const handle = runTestHost(
        'try { let _ = Network.accept(99)\n -1 } catch { InvalidHandle({handle, operation}) -> handle }',
    );
    expect(successfulValue(handle.result)).toBe(99);
});
