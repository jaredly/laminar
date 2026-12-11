import { expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkSource, compileSource } from '../src/compiler.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { selectedBackends, expectRun } from './backend/backends.ts';
import { goTarget, wasm32Emscripten } from '../src/backend/target.ts';
import { runTestHost } from './platforms/test-host.ts';
import { successfulValue } from './backend/checked-entry.ts';

const directory = mkdtempSync(join(tmpdir(), 'laminar-checked-host-'));
const missing = join(directory, 'missing');
const file = join(directory, 'bytes');
const quote = JSON.stringify;
const sources: [string, string, unknown][] = [
    [
        'missing file',
        `try { let _ = readBytes(${quote(missing)})\n ("success", "") } catch { IoError({operation, resource}) -> (operation, resource) }`,
        ['readBytes', missing],
    ],
    [
        'unwritable file',
        `try { writeFile(${quote(directory)}, [:1:])\n ("success", "") } catch { IoError({operation, resource}) -> (operation, resource)\n InvalidByte(_) -> ("bad byte", "") }`,
        ['writeFile', directory],
    ],
    [
        'invalid byte',
        `try { writeFile(${quote(file)}, [:1,256:])\n 0 } catch { InvalidByte({index, value}) -> index + value\n IoError(_) -> -1 }`,
        257,
    ],
    [
        'borrow after failed write',
        `// laminar: dual\n{ let mut bytes = [:U8.fromInteger(1),U8.fromInteger(2):]\ntry { writeBytes(${quote(directory)}, ~bytes) } catch { IoError(_) -> () }\nbytes }`,
        [1, 2],
    ],
    [
        'normal stdout',
        'try { print("hello")\n write("world")\n 42 } catch { IoError(_) -> -1 }',
        42,
    ],
    [
        'file error handled inside cleanup',
        `// laminar: dual
fn hold(mut n) ~{ lens x <- n
    try { writeFile(${quote(directory)}, [:1:]) } catch {
        IoError(_) -> try { print("cleanup caught") } catch { IoError(_) -> () }
        InvalidByte(_) -> ()
    }
}
{ let x = ~hold(1)
 () }`,
        null,
    ],
];
for (const [name, source, expected] of sources) {
    it(`checks host contract ${name}`, () => {
        for (const target of [goTarget('test'), wasm32Emscripten('test')])
            expect(compileSource(source, { target }).code.length).toBeGreaterThan(0);
    });
    for (const backend of selectedBackends())
        it(`${backend} handles ${name}`, async () => {
            writeFileSync(file, new Uint8Array([9, 8, 7]));
            if (backend === 'reference') {
                let output = '';
                expect<unknown>(
                    executeTypedProgram(checkSource(source), {
                        readFileSync: (path) => readFileSync(path),
                        writeFileSync,
                        stdout: (text) => (output += text),
                        stdin: () => '',
                        key: () => '',
                    }),
                ).toEqual(expected);
                expect(output).toBe(
                    name === 'normal stdout'
                        ? 'hello\nworld'
                        : name === 'file error handled inside cleanup'
                          ? 'cleanup caught\n'
                          : '',
                );
            } else
                await expectRun(backend, source, {
                    expected,
                    output:
                        name === 'normal stdout'
                            ? 'hello\nworld'
                            : name === 'file error handled inside cleanup'
                              ? 'cleanup caught\n'
                              : '',
                });
            if (name === 'invalid byte') expect([...readFileSync(file)]).toEqual([9, 8, 7]);
        }, 60000);
}

it('reference handles end of input for the moved host operations', () => {
    expect(successfulValue(runTestHost('Console.getInput("")', { stdin: '' }).result)).toBe('');
    expect(successfulValue(runTestHost('Console.waitKey(0)', { key: '' }).result)).toBe('');
});

it('normalizes an injected stdout failure without catching implementation faults', () => {
    const source =
        'try { print("x")\n "ok" } catch { IoError({message, operation, resource}) -> (message, operation, resource) }';
    // Keep both branches at the same type.
    const typed = source.replace('"ok"', '("ok", "", "")');
    expect(
        executeTypedProgram(checkSource(typed), {
            stdout: () => {
                throw Error('broken pipe');
            },
        }),
    ).toEqual(['broken pipe', 'print', 'stdout']);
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

process.on('exit', () => rmSync(directory, { recursive: true, force: true }));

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
