/** Runs a file's tests as compiled programs. Needs the target's toolchain, under Node or Bun. */
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { buildCompiled, compileProgram, CompileError } from './compiler.ts';
import type { TargetConfig } from './backend/target.ts';
import type { CheckedTest } from './frontend.ts';
import {
    isRejection,
    selectTests,
    testResult,
    trapFailure,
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
 * Each test is built and run as a program of its own, so a checked failure ends only that test, and
 * something the target does not support fails only the tests that use it.
 */
export function runCompiledTests(source: string, options: CompiledTestOptions): TestReport[] {
    return selectTests(source, options.mode, options.filter, options).map((test) =>
        isRejection(test)
            ? { ...test, output: '' }
            : { ...runCompiled(source, test, options), source: test.source },
    );
}

function runCompiled(source: string, test: CheckedTest, options: CompiledTestOptions): TestReport {
    const { name, location } = test,
        { target, timeout = 10_000 } = options;
    let built: ReturnType<typeof buildCompiled>;
    try {
        built = buildCompiled(
            compileProgram(test.program, test.sources ?? source, { target }),
            target,
            options,
        );
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        const { code, message, location: at } = error;
        const id = error.diagnostics[0]?.primary?.sourceId;
        return {
            name,
            location,
            output: '',
            failure: {
                code,
                message,
                location: at,
                ...(id && error.sources ? { source: error.sources.get(id) } : {}),
            },
        };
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
        const said = (ran.stderr ?? '').trim();
        // A trap with a source location is a deferred type error; report it as the reference does.
        const trapped = /^laminar trap \[([^\]]+)\]: ([\s\S]*?)\n(.+):(\d+)-(\d+)$/m.exec(said);
        if (trapped) {
            const [, code, message, file, start, end] = trapped as unknown as string[];
            const failure = trapFailure(source, test, code!, message!, {
                file: file!,
                span: { start: Number(start), end: Number(end) },
            });
            if (failure) return { name, location, output, failure };
        }
        const failure = {
            code: 'execution-failure',
            message:
                said ||
                `The program stopped${ran.signal ? ` with ${ran.signal}` : ` with exit status ${ran.status}`}`,
        };
        return { name, location, output, failure };
    } finally {
        rmSync(built.directory, { recursive: true, force: true });
    }
}
