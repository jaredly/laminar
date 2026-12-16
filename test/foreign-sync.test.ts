import { expect, it } from 'bun:test';
import { returned } from './backend/checked-entry.ts';
import { startTypedProgram, type Argument, type ForeignOperation } from '../src/eval-typed.ts';
import { testHostDefinitions, testHostForeign, testHostProject } from './platforms/test-host.ts';
import { LaminarThrow } from '../src/backends/ts/runtime.ts';
import { named } from '../src/runtime-values.ts';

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

const ioFailure = (message: string, operation: string, resource: string) =>
    new LaminarThrow({
        tag: 'IoError',
        items: [named([message, operation, resource], ['message', 'operation', 'resource'])],
    });

it('turns a LaminarThrow from a synchronous hook into a catchable Laminar error', () => {
    const project = testHostProject(`{
        try {
            Console.print("first")
            "not caught"
        } catch {
            IoError(_) -> "caught"
        }
    }`);
    const print: ForeignOperation = () => {
        throw ioFailure('stdout closed', 'print', 'stdout');
    };
    const foreign = new Map(testHostForeign(project));
    foreign.set(testHostDefinitions(project).get('Console.print')!, print);
    const execution = startTypedProgram(project.program, { foreign });
    expect(execution.next()).toEqual({ done: true, value: returned('caught') });
});

it('turns a LaminarThrow from a generator hook, thrown after a yield, into a catchable error', () => {
    const project = testHostProject(`{
        try {
            Console.getInput("name?")
        } catch {
            IoError(_) -> "caught"
        }
    }`);
    const getInput: ForeignOperation = function* () {
        yield { op: 'input' } as const;
        throw ioFailure('reply was bad', 'getInput', 'stdin');
    };
    const foreign = new Map(testHostForeign(project));
    foreign.set(testHostDefinitions(project).get('Console.getInput')!, getInput);
    const execution = startTypedProgram(project.program, { foreign });
    expect(execution.next()).toEqual({ done: false, value: { op: 'input' } });
    expect(execution.next('ignored')).toEqual({ done: true, value: returned('caught') });
});

it('lets a plain Error from a hook propagate rather than catching it', () => {
    const project = testHostProject(`{
        try {
            Console.print("first")
            "not caught"
        } catch {
            IoError(_) -> "caught"
        }
    }`);
    const print: ForeignOperation = () => {
        throw new Error('plain failure');
    };
    const foreign = new Map(testHostForeign(project));
    foreign.set(testHostDefinitions(project).get('Console.print')!, print);
    const execution = startTypedProgram(project.program, { foreign });
    expect(() => execution.next()).toThrow('plain failure');
});
