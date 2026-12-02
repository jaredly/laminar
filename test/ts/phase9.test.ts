import { expect, test } from 'bun:test';
import { compileTs, checkSource } from '../../src/compiler.ts';
import { checkedEntry } from '../../src/entry-boundary.ts';
import { buildTs } from '../../src/backends/ts/build.ts';
import { compileTsJavaScript } from '../../src/backends/ts/javascript.ts';
import { resultProtocol } from '../../src/backends/ts/runtime.ts';
import { gate } from './phase6-gate.ts';
import { taskSamples } from '../backend/task-samples.ts';
import { linearWrapperSamples } from '../backend/nominal-union-samples.ts';

test('Phase 9 task and channel programs, strict batch, both Int modes and runtimes', () => {
    gate(
        taskSamples.map(({ name, source }) => ({ name, source })),
        'p9',
        [true, false],
    );
}, 180_000);

test('Phase 9 a tail-recursive task keeps the iterative continuation', () => {
    const count = (n: number) =>
        `// laminar: dual\nfn count(n) {if n == 0 then 0 else count(n - 1)}\n{let ch = chanNew()\n spawn(fn () {chanSend(ch, count(${n}))})\n chanRecv(ch)}`;
    gate(
        [
            {
                name: 'deep tail recursion inside a task',
                source: count(30_000),
                oracleSource: count(30),
            },
        ],
        'p9w',
        [true],
    );
}, 180_000);

test('Phase 9 a channel of jobs in a linear wrapper', () => {
    const sample = linearWrapperSamples.find(
        (s) => s.name === 'a channel of jobs held in a wrapper',
    )!;
    gate([{ name: sample.name, source: sample.source }], 'p9wrapper', [true]);
}, 180_000);

test('Phase 9 every task blocked traps instead of returning', () => {
    const deadlocks = [
        '{let ch = chanNew()\n chanRecv(ch)}',
        '{let ch = chanNew()\n chanSend(ch, 1)}',
        '{let a = chanNew()\n let b = chanNew()\n spawn(fn () {let x = chanRecv(a)\n chanSend(b, x)})\n let y = chanRecv(b)\n chanSend(a, y)}',
    ];
    const samples = deadlocks.map((source, index) => ({
        name: 'deadlock' + index,
        source: compileTs(checkSource(`// laminar: dual\n${source}`)).code,
        expected: { trap: 'deadlock' },
    }));
    const build = buildTs(samples);
    expect(build.tscInvocations).toBe(1);
    for (const run of build.runs)
        expect({ runtime: run.runtime, result: run.result }).toEqual({
            runtime: run.runtime,
            result: { trap: 'deadlock' },
        });
    build.cleanup();
}, 120_000);

test('Phase 9 type-free JavaScript embedding runs the task corpus', () => {
    // The playground evaluates this form without a TypeScript transpiler, with the
    // runtime module supplied as free variables by the embedding host.
    for (const sample of taskSamples) {
        const compiled = compileTsJavaScript(checkSource(checkedEntry(sample.source)));
        let stdout = '';
        const value = compiled.program.main({
            stdout: (text: string) => {
                stdout += text;
            },
        });
        expect({
            name: sample.name,
            result: resultProtocol(value),
            stdout,
        }).toEqual({
            name: sample.name,
            result: { tag: 'CorpusReturned', items: [sample.expected] },
            stdout: sample.output ?? '',
        });
    }
});

test('Phase 9 startProgram yields host requests for an embedding host', () => {
    const compiled = compileTs(
        checkSource(
            '// laminar: dual\ntry {let x = getInput("> ")\n x} catch {IoError(_) -> "failed"}',
        ),
        { suspending: true },
    ).code.replace(
        'export function main(host: TsHost={})',
        'function programMain(host: TsHost={})',
    );
    const source =
        compiled +
        `
export function main(host:TsHost={}) {
    rt.setHost(host);
    const run = startProgram(host);
    let reply: HostReply = '';
    for (;;) {
        const step = run.next(reply);
        if (step.done) return step.value;
        reply = step.value.op === 'input' ? 'line' : '';
    }
}`;
    const build = buildTs([{ name: 'startprogram', source }]);
    for (const run of build.runs) {
        expect(run.result).toEqual({ result: 'line' });
        expect(run.stdout).toBe('> ');
    }
    build.cleanup();
}, 120_000);
