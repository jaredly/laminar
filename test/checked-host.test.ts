import { expect, it } from 'bun:test';
import { compileSource } from './backend/checked-source.ts';
import { selectedBackends, expectRun } from './backend/backends.ts';
import { goTarget } from '../src/backend/target.ts';
import { runTestHost } from './platforms/test-host.ts';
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
        { mode: 'dual' },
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
        { mode: 'dual' },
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

for (const direct of ['accept(-1)', 'recv(-1)', 'send(-1, "x")', 'closeHandle(-1)'])
    for (const firstClass of [false, true]) {
        const name = direct.slice(0, direct.indexOf('('));
        const op = firstClass
            ? `{let invoke = ${name}\n invoke${direct.slice(direct.indexOf('('))}}`
            : direct;
        const source = `try { let _ = ${op}\n 0 } catch { InvalidHandle({handle}) -> handle\n IoError(_) -> -2 }`;
        it(`emits checked Go handle validation for ${op}`, () =>
            expect(compileSource(source, { target: goTarget('test') }).code.length).toBeGreaterThan(
                0,
            ));
        if (selectedBackends().includes('go'))
            it(
                `Go preserves checked handle behavior for ${op}`,
                () => expectRun('go', source, { expected: name === 'closeHandle' ? 0 : -1 }),
                60000,
            );
    }
const port = 'try { listen(-1) } catch { InvalidPort(n) -> n\n IoError(_) -> -2 }';
it('emits checked port validation', () =>
    expect(compileSource(port, { target: goTarget('test') }).code.length).toBeGreaterThan(0));
if (selectedBackends().includes('go'))
    it('Go rejects an invalid port', () => expectRun('go', port, { expected: -1 }), 60000);

const channelSource = `// laminar: dual
{ let ch = chanNew()
 try { closeHandle(1) } catch { InvalidHandle(_) -> ()\n IoError(_) -> () }
 spawn(fn () { chanSend(ch, 7) })
 chanRecv(ch) }`;
it('emits a network close that cannot invalidate a channel', () =>
    expect(compileSource(channelSource, { target: goTarget('test') }).code.length).toBeGreaterThan(
        0,
    ));
if (selectedBackends().includes('go'))
    it(
        'Go keeps channel handles intact after a forged network close',
        () => expectRun('go', channelSource, { expected: 7 }),
        60000,
    );
