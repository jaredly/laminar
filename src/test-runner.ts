/** Runs a file's tests on the reference evaluator. Platform neutral, as the front end is. */
import { executeTypedProgram, type ReferenceOptions } from './eval-typed.ts';
import { displayValue } from './frontend/display.ts';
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
 * Each test runs in an evaluator of its own, and escaping checked errors fail only that test. Input reads see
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
    let output = '', raisedAt: string | undefined;
    try {
        const result = executeTypedProgram(program, {
            ...host,
            stdout: (text) => (output += text),
            stdin: () => '',
            key: () => '',
            onRaise: origin => {raisedAt = origin;},
        });
        const outcome = testResult(result);
        if (outcome.failure && raisedAt) {
            const diagnostic = backendError(new BackendDiagnostic(outcome.failure.code, outcome.failure.message, raisedAt), source, program);
            Object.assign(outcome.failure, {location: diagnostic.location, ...marked(diagnostic.source, diagnostic.diagnostics[0]!)});
        }
        return { name, location, output, ...outcome };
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

/** The typed test boundary's value, shared by reference and compiled runners. */
export function testResult(result: unknown): { failure?: TestFailure } {
    if (!result || typeof result !== 'object' || !('name' in result))
        throw new Error('Invalid test boundary result');
    if (result.name === 'TestPassed') return {};
    if (result.name !== 'TestFailed' || !('items' in result) || !Array.isArray(result.items))
        throw new Error('Invalid test boundary result');
    const display = (value: unknown): string => {
        if (
            value &&
            typeof value === 'object' &&
            'kind' in value &&
            value.kind === 'variant' &&
            'name' in value &&
            'items' in value &&
            Array.isArray(value.items)
        )
            return (
                String(value.name) +
                (value.items.length ? `(${value.items.map(display).join(', ')})` : '')
            );
        return displayValue(value);
    };
    const error = result.items[0] as {name?: string; items?: unknown[]};
    const message = error?.items?.[0];
    if (typeof message === 'string' && (error.name === 'Panic' || error.name === 'AssertionFailed'))
        return {failure: {code: error.name === 'Panic' ? 'panic' : message.startsWith('assertEqual failed') ? 'assert-equal' : 'assert', message}};
    return { failure: { code: 'uncaught-error', message: display(error) } };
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
