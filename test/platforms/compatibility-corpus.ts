/** Baseline lifecycle/output cases shared by existing execution paths during migration. */
import type { BackendName, Expectation } from '../backend/backends.ts';
import { taskSamples } from '../backend/task-samples.ts';
export type CompatibilitySample = Expectation & {
    name: string;
    source: string;
    backends: BackendName[];
    wasm?: boolean;
};
const synchronous: BackendName[] = ['reference', 'native', 'go', 'ts', 'linear'];
export const compatibilitySamples: CompatibilitySample[] = [
    {
        name: 'unit result after output',
        source: 'print("unit")',
        expected: null,
        output: 'unit\n',
        backends: synchronous,
        wasm: true,
    },
    {
        name: 'first class output preserves ordering',
        source: '{ let p = print\n write("before:")\n p("value")\n 42 }',
        expected: 42,
        output: 'before:value\n',
        backends: synchronous,
        wasm: true,
    },
    {
        name: 'input prompts and EOF',
        source: '{ let a = getInput("first> ")\n let b = getInput("next> ")\n (a, b) }',
        stdin: 'last',
        expected: ['last', ''],
        output: 'first> next> ',
        backends: synchronous,
        wasm: true,
    },
    ...taskSamples
        .filter((s) =>
            [
                'a task answers over a channel',
                'sleep lets other tasks run',
                'the program ends while a task still waits',
                'a spawned task takes a connection and its cleanup',
            ].includes(s.name),
        )
        .map((s) => ({ ...s, backends: ['reference', 'go', 'ts'] as BackendName[] })),
];
/** Independent checked list: a new observable builtin must update this migration inventory. */
export const effectMigrationInventory = {
    Stdout: ['print', 'write', 'getInput', 'waitKey'],
    Stdin: ['getInput', 'waitKey'],
    FileRead: ['readBytes'],
    FileWrite: ['writeFile', 'writeBytes'],
    Network: ['listen', 'accept', 'recv', 'send', 'closeHandle'],
    Spawn: ['spawn'],
    Channel: ['chanNew', 'chanSend', 'chanRecv'],
    Sleep: ['sleep'],
    Random: ['random'],
    Heap: ['heapsize'],
} as const;
