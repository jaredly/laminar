// Library exports over tasks and channels: the wrapper drives the scheduler to completion. One that
// performs `!Async` gives a promise, and sleeps in real time.
import { describe, expect, test } from 'bun:test';
import { checkSource, compileTs, type TsExport } from '../backend/checked-source.ts';
import { buildTsPackage } from '@/src/backends/ts/build.ts';

const library = (source: string, exports: readonly TsExport[] = [{ name: 'run' }]) =>
    compileTs(checkSource(source), { exports }).code;

function packageRun(source: string, consumer: string) {
    return buildTsPackage({
        packageName: 'laminar-async-library',
        moduleSource: library(source),
        consumerSource: consumer,
    });
}

describe('a library export may use tasks', () => {
    test('the wrapper gives a promise of the completed value on Bun and Node', () => {
        const build = packageRun(
            `fn run() {
    let ch = chanNew()
    Task.detach(~async chanSend(ch, 42))
    chanRecv(ch)
}`,
            `import { run } from 'laminar-async-library';
console.log(JSON.stringify(await run()));`,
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
    }, 120_000);

    test('sleep yields in scheduler order and main-task completion drops outstanding tasks', () => {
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
console.log(JSON.stringify(await run()));`,
        );
        try {
            for (const result of build.consumerRuns)
                expect(JSON.parse(result.stdout)).toEqual([1, 2]);
        } finally {
            build.cleanup();
        }
    }, 120_000);

    test('a deadlocked program traps at the scheduler boundary', () => {
        const build = packageRun(
            `fn run() {
    let ch = chanNew()
    chanRecv(ch)
}`,
            `import { run, LaminarTrap } from 'laminar-async-library';
try { await run(); console.log('returned'); }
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

    test('a returned closure is directly callable and Laminar calls a host function', () => {
        const build = packageRun(
            `run :: ((Int) ={![]}> Int) ={![Channel, Async]}> (Int) ={![]}> Int
fn run(f) {
    let ch = chanNew()
    Task.detach(~async chanSend(ch, 10))
    let base = chanRecv(ch)
    let doubled = f(base)
    fn (m) { base + doubled + m }
}`,
            `import { run } from 'laminar-async-library';
const js = ((n: number) => n * 2) as unknown as Parameters<typeof run>[0];
const add = (await run(js)) as unknown as (m: number) => number;
const value: unknown = add(5);
console.log(JSON.stringify({ kind: typeof value, value }));`,
        );
        try {
            for (const result of build.consumerRuns)
                expect(JSON.parse(result.stdout)).toEqual({ kind: 'number', value: 35 });
        } finally {
            build.cleanup();
        }
    }, 120_000);
});
