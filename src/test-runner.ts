/** Runs a file's tests on the reference evaluator. Platform neutral, as the front end is. */
import { executeTypedProgram, type ReferenceOptions } from './eval-typed.ts';
import { backendError, checkTests, type SourceLocation } from './frontend.ts';
import { BackendDiagnostic } from './backend/target.ts';
import type { Mode } from './mode.ts';

export type TestFailure = {
    code: string;
    message: string;
    /** Where the program trapped, when that is known. */
    location?: SourceLocation;
};
export type TestReport = {
    name: string;
    location: SourceLocation;
    /** What the test wrote to stdout. */
    output: string;
    failure?: TestFailure;
};

export type TestOptions = {
    mode?: Mode;
    /** Run only the tests whose names contain this. */
    filter?: string;
} & Pick<ReferenceOptions, 'seed' | 'writeFileSync' | 'maxSteps'>;

/**
 * Each test runs in an evaluator of its own, so a trap ends only that test. Input reads see
 * the end of input. A file that does not check throws a `CompileError`.
 */
export function runTests(source: string, options: TestOptions = {}): TestReport[] {
    const { mode, filter = '', ...host } = options;
    return checkTests(source, { mode })
        .filter((test) => test.name.includes(filter))
        .map(({ name, location, program }) => {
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
                    },
                };
            }
        });
}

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
        if (output) lines.push('  output:', `    ${indent(output.replace(/\n$/, ''), '    ')}`);
    }
    const failed = reports.filter((r) => r.failure).length;
    lines.push(`${reports.length - failed} passed, ${failed} failed`);
    return lines.join('\n') + '\n';
}

const indent = (text: string, by = '  ') => text.replaceAll('\n', '\n' + by);
