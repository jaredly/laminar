import { expect, it } from 'bun:test';
import { returned } from './backend/checked-entry.ts';
import { startTypedProgram, type Argument, type ForeignOperation } from '../src/eval-typed.ts';
import { testHostDefinitions, testHostForeign, testHostProject } from './platforms/test-host.ts';

it('runs a synchronous foreign hook to its plain result', () => {
    const project = testHostProject(`{
        Console.print("first")
        Console.print("second")
        "done"
    }`);
    const printed: string[] = [];
    const print: ForeignOperation = (args: readonly Argument[]) => {
        printed.push(String(args[0]));
        return null;
    };
    const foreign = new Map(testHostForeign(project));
    foreign.set(testHostDefinitions(project).get('Console.print')!, print);
    const execution = startTypedProgram(project.program, { foreign });
    expect(execution.next()).toEqual({ done: true, value: returned('done') });
    expect(printed).toEqual(['first', 'second']);
});
