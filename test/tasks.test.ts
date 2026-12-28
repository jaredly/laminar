import { expect, it } from 'bun:test';
import { checkSource } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import { taskSamples } from './backend/task-samples.ts';

// The others have no channels.
for (const backend of selectedBackends().filter((b) => ['reference', 'ts', 'go'].includes(b)))
    for (const sample of taskSamples)
        (backendAvailable(backend) ? it : it.skip)(
            `${backend} runs: ${sample.name}`,
            async () => {
                await expectRun(backend, sample.source, sample);
            },
            60_000,
        );

const run = (source: string, maxSteps?: number) =>
    executeTypedProgram(checkSource(`${source}`), {
        maxSteps,
        stdout: () => {},
    });

it('reports a deadlock when every task waits', () => {
    expect(() => run('{let ch = chanNew()\n chanRecv(ch)}')).toThrow('Every task is blocked');
    expect(() => run('{let ch = chanNew()\n chanSend(ch, 1)}')).toThrow('Every task is blocked');
    // two tasks, each waiting for the other to go first
    expect(() =>
        run(
            '{let a = chanNew()\n let b = chanNew()\n Task.detach(~async (fn () {let x = chanRecv(a)\n chanSend(b, x)})())\n let y = chanRecv(b)\n chanSend(a, y)}',
        ),
    ).toThrow('Every task is blocked');
});

it('does not wait in real time to sleep', () => {
    const start = performance.now();
    expect(run('{sleep(60000)\n 1}')).toBe(1);
    expect(performance.now() - start).toBeLessThan(5000);
});

it('detaches only a task that gives nothing and cannot throw', () => {
    const refused = 'argument 1 of `Task.detach` must be `Task((), [])`';
    expect(() => run('Task.detach(~async (fn () {1})())')).toThrow(refused);
    expect(() => run('Task.detach(~async (fn () {throw Boom})())')).toThrow(refused);
    expect(() =>
        run('fn start(mut task) {Task.detach(~async task())}\n{start(fn () {1})\n sleep(1)}'),
    ).toThrow('`()` is expected and `Int` is found');
});

it('limits the steps of all tasks together', () => {
    const forever = 'fn spin() {spin()}\n{Task.detach(~async spin())\n sleep(1)}';
    expect(() => run(forever, 1000)).toThrow('step limit');
});

it('recurses further than the JavaScript stack would allow, in any task', () => {
    const count = 'fn count(n) {if n == 0 { 0 } else {1 + count(n - 1)}}\n';
    expect(run(`${count}count(50000)`)).toBe(50000);
    expect(
        run(
            `${count}{let ch = chanNew()\n Task.detach(~async (fn () {chanSend(ch, count(50000))})())\n chanRecv(ch)}`,
        ),
    ).toBe(50000);
});
