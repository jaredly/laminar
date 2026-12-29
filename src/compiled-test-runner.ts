/** Runs a file's tests as compiled programs. Needs the target's toolchain, under Node or Bun. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCompiled, compileProgram, CompileError } from './compiler.ts';
import { splitOptions, type SplitOptions } from './check-options.ts';
import type { OptimizationMemo } from './cache-types.ts';
import type { TargetConfig } from './backend/target.ts';
import type { CheckedTest } from './frontend.ts';
import {
    isRejection,
    locateRaise,
    selectTestsSplit,
    testResult,
    trapFailure,
    type TestEntryOptions,
    type TestOptions,
    type TestReport,
} from './test-runner.ts';
import { mergeTestPrograms } from './typed-ir/merge-programs.ts';

/** Entry-only inputs of a compiled test run, beside the split check options. */
export type CompiledTestEntryOptions = TestEntryOptions & {
    target: TargetConfig;
    optimize?: boolean;
    sanitize?: boolean;
    /** How long one test may run, in milliseconds. */
    timeout?: number;
};

export type CompiledTestOptions = TestOptions & CompiledTestEntryOptions;

/**
 * The tests are built into one program, which is run once for each of them, so a checked failure
 * ends only that test. If that program cannot be built, each test is built as a program of its
 * own, so something the target does not support fails only the tests that use it.
 */
export function runCompiledTestsSplit(
    source: string,
    split: SplitOptions,
    options: CompiledTestEntryOptions,
): TestReport[] {
    const selected = selectTestsSplit(source, split, options);
    const tests = selected.filter((test): test is CheckedTest => !isRejection(test));
    const built = tests.length
        ? buildTogether(source, tests, options, split.optimization)
        : undefined;
    try {
        let index = 0;
        return selected.map((test) => {
            if (isRejection(test)) return { ...test, output: '' };
            const report = built
                ? runBuilt(built, [String(index++)], source, test, options)
                : runAlone(source, test, options, split.optimization);
            return { ...report, source: test.source };
        });
    } finally {
        if (built) rmSync(built.directory, { recursive: true, force: true });
    }
}

export function runCompiledTests(source: string, options: CompiledTestOptions): TestReport[] {
    const split = splitOptions(options, 'test checking');
    const {
        source: identity,
        linkStart,
        filter,
        dependencies,
        target,
        optimize,
        sanitize,
        timeout,
    } = options;
    return runCompiledTestsSplit(source, split, {
        source: identity,
        linkStart,
        filter,
        dependencies,
        target,
        optimize,
        sanitize,
        timeout,
    });
}

type Built = ReturnType<typeof buildCompiled>;

/** One program for all the tests, or nothing if the target refuses some part of it. */
function buildTogether(
    source: string,
    tests: readonly CheckedTest[],
    options: CompiledTestEntryOptions,
    optimizationMemo: OptimizationMemo | undefined,
): Built | undefined {
    const { target } = options;
    const directory = mkdtempSync(join(tmpdir(), 'laminar-build-'));
    try {
        const { program, entries } = mergeTestPrograms(tests.map((test) => test.program));
        const compiled = compileProgram(program, tests[0]!.sources ?? source, {
            target,
            dispatch: entries,
            recordRaises: true,
            optimizationMemo,
        });
        return buildCompiled(compiled, target, { ...options, directory });
    } catch (error) {
        // Nothing here is reported: building each test alone says what is wrong, and where.
        rmSync(directory, { recursive: true, force: true });
        if (!(error instanceof CompileError)) throw error;
        return undefined;
    }
}

function runAlone(
    source: string,
    test: CheckedTest,
    options: CompiledTestEntryOptions,
    optimizationMemo: OptimizationMemo | undefined,
): TestReport {
    const { name, location } = test,
        { target } = options;
    let built: Built;
    try {
        built = buildCompiled(
            compileProgram(test.program, test.sources ?? source, {
                target,
                optimizationMemo,
                recordRaises: true,
            }),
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
        return runBuilt(built, [], source, test, options);
    } finally {
        rmSync(built.directory, { recursive: true, force: true });
    }
}

function runBuilt(
    built: Built,
    args: readonly string[],
    source: string,
    test: CheckedTest,
    { timeout = 10_000 }: CompiledTestEntryOptions,
): TestReport {
    const { name, location } = test;
    const ran = spawnSync(built.command, [...built.args, ...args], {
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
        const outcome = testResult(result);
        // Says where the program last raised an error, which for a failed test is its failure's.
        const raisedAt = /^laminar raised at (.*)$/m.exec(ran.stderr ?? '')?.[1];
        if (outcome.failure && raisedAt)
            locateRaise(outcome.failure, raisedAt, test.sources ?? source, test.program);
        return {
            name,
            location,
            output: output.slice(0, start ? start - 1 : 0),
            ...outcome,
        };
    }
    if ((ran.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT')
        return {
            name,
            location,
            output,
            failure: {
                code: 'timeout',
                message: `Still running after ${timeout} ms`,
            },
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
            `The program stopped${
                ran.signal ? ` with ${ran.signal}` : ` with exit status ${ran.status}`
            }`,
    };
    return { name, location, output, failure };
}
