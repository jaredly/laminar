import { expect, it } from 'bun:test';
import { returned } from './backend/checked-entry.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { startTestHost, testHostForeign, testHostProject } from './platforms/test-host.ts';

it('pauses at each input request and resumes with the answer', () => {
    let output = '';
    const execution = startTestHost(
        `{
            let name = Console.getInput("name? ")
            Console.print(name)
            Console.waitKey(150)
        }`,
        { stdout: (text) => (output += text) },
    );
    expect(execution.next()).toEqual({ done: false, value: { op: 'input' } });
    expect(output).toBe('name? ');
    expect(execution.next('ada')).toEqual({
        done: false,
        value: { op: 'key', milliseconds: 150 },
    });
    expect(output).toBe('name? ada\n');
    expect(execution.next('w')).toEqual({ done: true, value: returned('w') });
});

it('pauses inside nested calls', () => {
    const execution = startTestHost(
        `fn ask(prompt) { Console.getInput(prompt) }
        fn both() { (ask("a"), ask("b")) }
        both()`,
        { stdout: () => {} },
    );
    execution.next();
    execution.next('1');
    expect(execution.next('2')).toEqual({ done: true, value: returned(['1', '2']) });
});

it('reports a missing input service when run without pausing', () => {
    const getInput = testHostProject('Console.getInput("? ")');
    expect(() =>
        executeTypedProgram(getInput.program, {
            foreign: testHostForeign(getInput),
            stdout: () => {},
        }),
    ).toThrow('The host does not provide `stdin`');
    const waitKey = testHostProject('Console.waitKey(1)');
    expect(() =>
        executeTypedProgram(waitKey.program, { foreign: testHostForeign(waitKey) }),
    ).toThrow('The host does not provide `key`');
});
