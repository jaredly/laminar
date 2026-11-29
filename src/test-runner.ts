/** Runs a file's tests on the reference evaluator. Platform neutral, as the front end is. */
import { executeTypedProgram, type ReferenceOptions } from './eval-typed.ts';
import { excerpt } from './diagnostics.ts';
import {
    CompileError,
    backendError,
    checkTests,
    type Diagnostic,
    type CheckedRejection,
    type CheckedTest,
    type SourceLocation,
    type TestFailure,
} from './frontend.ts';
import { BackendDiagnostic } from './backend/target.ts';
import type { Mode } from './frontend/mode.ts';

export type { TestFailure } from './frontend.ts';
export type TestReport = {
    name: string;
    location: SourceLocation;
    /** What the test wrote to stdout. */
    output: string;
    failure?: TestFailure;
};

/** The host services the reference evaluator takes from whoever runs the tests. */
export type TestHost = Pick<ReferenceOptions, 'seed' | 'writeFileSync' | 'maxSteps'>;

export type TestOptions = {
    mode?: Mode;
    /** Run only the tests whose names contain this. */
    filter?: string;
} & TestHost;

/** The tests and `rejects` blocks of a file whose names contain `filter`, in file order. */
export function selectTests(source: string, mode?: Mode, filter = '') {
    return checkTests(source, { mode }).filter((test) => test.name.includes(filter));
}

/** A `rejects` block is settled already. */
export const isRejection = (test: CheckedTest | CheckedRejection): test is CheckedRejection =>
    !('program' in test);

/**
 * One report for each test and `rejects` block, in the order of the file.
 * Each test runs in an evaluator of its own, so a trap ends only that test. Input reads see
 * the end of input. A file that does not check throws a `CompileError`.
 */
export function runTests(source: string, options: TestOptions = {}): TestReport[] {
    const { mode, filter, ...host } = options;
    return selectTests(source, mode, filter).map((test) =>
        isRejection(test) ? { ...test, output: '' } : runOnReference(source, test, host),
    );
}

export function runOnReference(source: string, test: CheckedTest, host: TestHost): TestReport {
    const { name, location, program } = test;
    let output = '';
    try {
        executeTypedProgram(program, {
            ...host,
            stdout: (text) => (output += text),
            stdin: () => '',
            key: () => '',
        });
        return { name, location, output };
    } catch (error) {
        const failure =
            error instanceof BackendDiagnostic
                ? backendError(error, source, program)
                : { code: 'internal', message: (error as Error).message };
        return {
            name,
            location,
            output,
            failure: {
                code: failure.code,
                message: failure.message,
                location: 'location' in failure ? failure.location : undefined,
                ...(failure instanceof CompileError
                    ? marked(failure.source, failure.diagnostics[0]!)
                    : {}),
            },
        };
    }
}

const marked = (source: string | undefined, diagnostic: Diagnostic) => {
    const lines = source === undefined ? [] : excerpt(source, diagnostic);
    return lines.length ? { excerpt: lines } : {};
};

/** One line for each test, with the details of a failure under it, then the totals. */
export function formatReports(reports: readonly TestReport[], file: string): string {
    const lines: string[] = [];
    for (const { name, location, output, failure } of reports) {
        lines.push(`${failure ? 'FAIL' : 'ok  '} ${name}`);
        if (!failure) continue;
        const at = failure.location ?? location;
        lines.push(
            `  ${file}:${at.line}:${at.column}: ${failure.code}: ${indent(failure.message)}`,
        );
        if (failure.excerpt) lines.push(...failure.excerpt.map((line) => `  ${line}`));
        if (output) lines.push('  output:', `    ${indent(output.replace(/\n$/, ''), '    ')}`);
    }
    const failed = reports.filter((r) => r.failure).length;
    lines.push(`${reports.length - failed} passed, ${failed} failed`);
    return lines.join('\n') + '\n';
}

const indent = (text: string, by = '  ') => text.replaceAll('\n', '\n' + by);
