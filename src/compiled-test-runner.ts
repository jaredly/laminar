/** Runs a file's tests as compiled programs. Needs the target's toolchain, under Node or Bun. */
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { buildCompiled, compileProgram, CompileError } from './compiler.ts';
import type { TargetConfig } from './backend/target.ts';
import type { CheckedTest, TestFailure } from './frontend.ts';
import {
    isRejection,
    runOnReference,
    selectTests,
    testResult,
    type TestOptions,
    type TestReport,
} from './test-runner.ts';

export type CompiledTestOptions = TestOptions & {
    target: TargetConfig;
    optimize?: boolean;
    sanitize?: boolean;
    /** How long one test may run, in milliseconds. */
    timeout?: number;
};

/**
 * Each test is built and run as a program of its own, so a trap ends only that test, and
 * something the target does not support fails only the tests that use it.
 */
export function runCompiledTests(source: string, options: CompiledTestOptions): TestReport[] {
    return selectTests(source, options.mode, options.filter).map((test) =>
        isRejection(test) ? { ...test, output: '' } : runCompiled(source, test, options),
    );
}

function runCompiled(source: string, test: CheckedTest, options: CompiledTestOptions): TestReport {
    const { name, location } = test,
        { target, timeout = 10_000 } = options;
    let built: ReturnType<typeof buildCompiled>;
    try {
        built = buildCompiled(compileProgram(test.program, source, { target }), target, options);
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        const { code, message, location: at } = error;
        return { name, location, output: '', failure: { code, message, location: at } };
    }
    try {
        const ran = spawnSync(built.command, built.args, {
            input: '',
            encoding: 'utf8',
            timeout,
            maxBuffer: 16 * 1024 * 1024,
        });
        const output = ran.stdout ?? '';
        // A run that finishes prints the test's `()` last, after a record separator if the
        // program does any host I/O.
        if (ran.status === 0) {
            // The runner boundary catches language errors and returns a display string.
            // Host output precedes the final JSON string, separated by a record marker.
            const end = output.trimEnd();
            const start = end.lastIndexOf('\x1e') + 1;
            const result = JSON.parse(end.slice(start)) as unknown;
            return {
                name,
                location,
                output: output.slice(0, start ? start - 1 : 0),
                ...testResult(result),
            };
        }
        if ((ran.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT')
            return {
                name,
                location,
                output,
                failure: { code: 'timeout', message: `Still running after ${timeout} ms` },
            };
        const failure = explain(source, test, trapped(ran.stderr ?? '', ran.signal), options);
        return { name, location, output, failure };
    } finally {
        rmSync(built.directory, { recursive: true, force: true });
    }
}

/** What a failed run says: an assertion's own line, or whatever else stopped it. */
function trapped(stderr: string, signal: string | null): TestFailure {
    const found = stderr.match(/laminar trap \[([a-z-]+)\]: ([\s\S]*)\n/);
    if (found) return { code: found[1]!, message: found[2]! };
    const said = stderr.trim().split('\n')[0];
    return {
        code: 'trap',
        message: said || `The program stopped${signal ? ` with ${signal}` : ''}`,
    };
}

/**
 * Compiled code cannot say where it trapped, or what `assertEqual` compared. The reference
 * evaluator can, so a failed test runs there too. Its account is used when it agrees, and
 * when it does not, that is reported: the two backends should behave alike.
 */
function explain(
    source: string,
    test: CheckedTest,
    compiled: TestFailure,
    options: CompiledTestOptions,
): TestFailure {
    const { seed, writeFileSync, maxSteps } = options;
    const reference = runOnReference(source, test, { seed, writeFileSync, maxSteps }).failure;
    // `trap` stands for any failure that does not name itself.
    if (reference && (compiled.code === 'trap' || compiled.code === reference.code))
        return reference;
    const disagreement = reference
        ? `fails differently: ${reference.code}: ${reference.message}`
        : 'passes this test';
    return {
        ...compiled,
        message: `${compiled.message}\nThe reference evaluator ${disagreement}`,
    };
}
