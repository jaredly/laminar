// Library exports over tasks and channels: the wrapper drives the scheduler to completion,
// so a host receives an ordinary value while task semantics still apply.
import { describe, expect, test } from 'bun:test';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { runsAsync, whereAsync } from '../backend/backends.ts';
import { buildTsPackage } from '@/src/backends/ts/build.ts';

const library = (source: string) =>
    compileTs(checkSource(source), {
        exports: [{ name: 'run' }],
    }).code;

function packageRun(source: string, consumer: string) {
    return buildTsPackage({
        packageName: 'laminar-async-library',
        moduleSource: library(source),
        consumerSource: consumer,
    });
}

describe('a library export may use tasks', () => {
    // Until the TypeScript scheduler runs `async` (docs/plans/async-plan.md, phase 4).
    const tasks = test.skipIf(!runsAsync('ts'));
    test('refuses `async` until then', () =>
        whereAsync('ts', () =>
            expect(library('fn f() { 1 }\nfn run() { Task.await(~async f()) }')).toBeTruthy(),
        ));

    tasks(
        'the wrapper returns the completed value on Bun and Node',
        () => {
            const build = packageRun(
                `fn run() {
    let ch = chanNew()
    Task.detach(~async chanSend(ch, 42))
    chanRecv(ch)
}`,
                `import { run } from 'laminar-async-library';
console.log(JSON.stringify(run()));`,
            );
            try {
                for (const result of build.consumerRuns)
                    expect({ runtime: result.runtime, value: JSON.parse(result.stdout) }).toEqual({
                        runtime: result.runtime,
                        value: 42,
                    });
            } finally {
                build.cleanup();
            }
        },
        120_000,
    );

    tasks(
        'sleep yields in scheduler order and main-task completion drops outstanding tasks',
        () => {
            const build = packageRun(
                `fn run() {
    let order = chanNew()
    let waiting = chanNew()
    Task.detach(~async (fn () { sleep(20)
        chanSend(order, 2) })())
    Task.detach(~async chanSend(order, 1))
    Task.detach(~async (fn () { let ignored = chanRecv(waiting)
        () })())
    (chanRecv(order), chanRecv(order))
}`,
                `import { run } from 'laminar-async-library';
console.log(JSON.stringify(run()));`,
            );
            try {
                for (const result of build.consumerRuns)
                    expect(JSON.parse(result.stdout)).toEqual([1, 2]);
            } finally {
                build.cleanup();
            }
        },
        120_000,
    );

    test('a deadlocked program traps at the scheduler boundary', () => {
        const build = packageRun(
            `fn run() {
    let ch = chanNew()
    chanRecv(ch)
}`,
            `import { run, LaminarTrap } from 'laminar-async-library';
try { run(); console.log('returned'); }
catch (error) { console.log(error instanceof LaminarTrap ? error.code : 'wrong-error'); }`,
        );
        try {
            for (const result of build.consumerRuns) expect(result.stdout.trim()).toBe('deadlock');
        } finally {
            build.cleanup();
        }
    }, 120_000);

    test('setHost supplies output for an exported wrapper', () => {
        const build = packageRun(
            `fn run() {
    try { print("from the host") } catch { IoError(_) -> () }
}`,
            `import { run, setHost } from 'laminar-async-library';
let output = '';
setHost({ stdout: (text) => { output += text; } });
run();
console.log(JSON.stringify(output));`,
        );
        try {
            for (const result of build.consumerRuns)
                expect(JSON.parse(result.stdout)).toBe('from the host\n');
        } finally {
            build.cleanup();
        }
    }, 120_000);
});
