/** Runs a file's tests on the reference evaluator. Platform neutral, as the front end is. */
import { executeTypedProgram, type ReferenceOptions } from './eval-typed.ts';
import { displayValue } from './frontend/display.ts';
import { backendError } from './frontend/unit-check.ts';
import { excerpt, locate } from './diagnostics.ts';
import {
    CompileError,
    programSource,
    type Diagnostic,
    type CheckedRejection,
    type CheckedTest,
    type SourceLocation,
    type TestFailure,
} from './frontend.ts';
import { BackendDiagnostic } from './backend/target.ts';
import { splitOptions, type SplitOptions } from './check-options.ts';
import { checkProgramTests } from './modules.ts';
import type { SourceOptions } from './frontend.ts';
import type { SourceUnit } from './sources.ts';
import { isHeader } from './frontend/ast.ts';
import { blankExpressions } from './document-cells.ts';
import { parseSource } from './parse.ts';

export type { TestFailure } from './frontend.ts';
export type TestReport = {
    source?: SourceUnit;
    name: string;
    location: SourceLocation;
    /** What the test wrote to stdout. */
    output: string;
    failure?: TestFailure;
};

/** The host services the reference evaluator takes from whoever runs the tests. */
export type TestHost = Pick<ReferenceOptions, 'seed' | 'writeFileSync' | 'maxSteps'>;

/** Entry-only inputs of a test selection, beside the split check options. */
export type TestEntryOptions = {
    /** Identity of the root source checked; defaults to an anonymous `<source>.lm`. */
    source?: Pick<SourceUnit, 'id' | 'path'>;
    /**
     * Where platform-appended text begins in `source`, when the source is a linked application
     * root; defaults to the end of `source`. Top-level expressions at or after it are kept.
     */
    linkStart?: number;
    /** Run only the tests whose names contain this. */
    filter?: string;
    /** Also include tests declared by imported dependencies. */
    dependencies?: boolean;
};

export type TestOptions = SourceOptions & TestEntryOptions & TestHost;

/**
 * The tests and `rejects` blocks of a file whose names contain `filter`, in file order, with
 * already-split check options.
 *
 * Top-level expressions are blanked first (docs/done/retire-implicit-main.md, decision 4): a test
 * run ignores them, so one that cannot compile, or is slow, cannot fail or delay the run. The
 * file must parse cleanly and be an application the CLI would assemble (header-less, or with an
 * app header); anything else is checked as written. Only characters are replaced, so every offset
 * of the tests and `rejects` blocks is unchanged.
 */
export function selectTestsSplit(
    source: string,
    split: SplitOptions,
    options: TestEntryOptions = {},
): (CheckedTest | CheckedRejection)[] {
    const parsed = parseSource(source);
    const headers = parsed.items.flatMap((item) =>
        item.kind === 'valid' && isHeader(item.value) ? [item.value] : [],
    );
    // A header-less file (the bundled default platform) or a single app header is an
    // application the CLI assembles. Other headers describe a platform package, not an
    // application, and are checked as written.
    const isApplication =
        headers.length <= 1 && headers.every((header) => header.type === 'app-header');
    const linkStart = options.linkStart ?? source.length;
    const text =
        isApplication && !parsed.diagnostics.length ? blankExpressions(source, linkStart) : source;
    return checkProgramTests(
        programSource(text, { source: options.source }),
        split,
        options.dependencies,
    ).filter((test) => test.name.includes(options.filter ?? ''));
}

export function selectTests(source: string, filter = '', options: TestOptions = {}) {
    const split = splitOptions(options, 'test checking');
    const { source: identity, linkStart, dependencies } = options;
    return selectTestsSplit(source, split, {
        source: identity,
        linkStart,
        filter,
        dependencies,
    });
}

/** A `rejects` block is settled already. */
export const isRejection = (test: CheckedTest | CheckedRejection): test is CheckedRejection =>
    !('program' in test);

/**
 * One report for each test and `rejects` block, in the order of the file, with already-split
 * check options.
 * Each test runs in an evaluator of its own, and escaping checked errors fail only that test. Input reads see
 * the end of input. A file that does not check throws a `CompileError`.
 */
export function runTestsSplit(
    source: string,
    split: SplitOptions,
    options: TestEntryOptions & TestHost = {},
): TestReport[] {
    const { source: identity, linkStart, filter, dependencies, ...host } = options;
    return selectTestsSplit(source, split, {
        source: identity,
        linkStart,
        filter,
        dependencies,
    }).map((test) =>
        isRejection(test) ? { ...test, output: '' } : runOnReference(source, test, host),
    );
}

export function runTests(source: string, options: TestOptions = {}): TestReport[] {
    const split = splitOptions(options, 'test checking');
    const {
        source: identity,
        linkStart,
        filter,
        dependencies,
        seed,
        writeFileSync,
        maxSteps,
    } = options;
    return runTestsSplit(source, split, {
        source: identity,
        linkStart,
        filter,
        dependencies,
        seed,
        writeFileSync,
        maxSteps,
    });
}

export function runOnReference(source: string, test: CheckedTest, host: TestHost): TestReport {
    const { name, location, program } = test;
    const sourceMap = test.sources ?? source;
    let output = '',
        raisedAt: string | undefined;
    try {
        const result = executeTypedProgram(program, {
            ...host,
            stdout: (text) => (output += text),
            stdin: () => '',
            key: () => '',
            onRaise: (origin) => {
                raisedAt = origin;
            },
        });
        const outcome = testResult(result);
        if (outcome.failure && raisedAt) locateRaise(outcome.failure, raisedAt, sourceMap, program);
        return { name, location, source: test.source, output, ...outcome };
    } catch (error) {
        // A deferred type error is reported where its cause is, not where it was reached.
        if (error instanceof BackendDiagnostic && error.source) {
            const failure = trapFailure(source, test, error.code, error.message, error.source);
            if (failure) return { name, location, source: test.source, output, failure };
        }
        const failure =
            error instanceof BackendDiagnostic
                ? backendError(error, sourceMap, program)
                : { code: 'internal', message: (error as Error).message };
        return {
            name,
            location,
            source: test.source,
            output,
            failure: {
                code: failure.code,
                message: failure.message,
                location: 'location' in failure ? failure.location : undefined,
                ...(failure instanceof CompileError
                    ? {
                          ...attribution(failure),
                          ...marked(
                              attribution(failure).source?.text ?? failure.source,
                              failure.diagnostics[0]!,
                          ),
                      }
                    : {}),
            },
        };
    }
}

/** The source file that `error` is in, where it has more than one. */
const attribution = (error: CompileError) => {
    const id = error.diagnostics[0]?.primary?.sourceId;
    return id && error.sources ? { source: error.sources.get(id) } : {};
};

/** Says where `failure` was raised: at the origin `raisedAt` of `program`. */
export function locateRaise(
    failure: TestFailure,
    raisedAt: string,
    sourceMap: NonNullable<CheckedTest['sources']> | string,
    program: CheckedTest['program'],
): void {
    const diagnostic = backendError(
        new BackendDiagnostic(failure.code, failure.message, raisedAt),
        sourceMap,
        program,
    );
    const attributed = attribution(diagnostic);
    Object.assign(failure, {
        ...attributed,
        location: diagnostic.location,
        ...marked(
            // A graph names the source of each mark; it has no one text of its own.
            attributed.source?.text ?? diagnostic.source,
            diagnostic.diagnostics[0]!,
        ),
    });
}

/** The failure of a test that reached a deferred type error, if its source is at hand. */
export function trapFailure(
    source: string,
    test: CheckedTest,
    code: string,
    message: string,
    cause: { file: string; span: { start: number; end: number } },
): TestFailure | undefined {
    const unit =
        test.sources?.byPath(cause.file) ??
        (test.sources || cause.file !== '<source>.lm'
            ? undefined
            : { id: cause.file, path: cause.file, text: source });
    if (!unit) return undefined;
    return {
        code,
        message,
        location: locate(unit.text, cause.span.start),
        ...(test.sources ? { source: unit } : {}),
        ...marked(unit.text, {
            stage: 'type',
            code,
            message,
            primary: { span: cause.span },
            related: [],
            help: [],
        }),
    };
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
    const error = result.items[0] as { name?: string; items?: unknown[] };
    const message = error?.items?.[0];
    if (typeof message === 'string' && (error.name === 'Panic' || error.name === 'AssertionFailed'))
        return {
            failure: {
                code:
                    error.name === 'Panic'
                        ? 'panic'
                        : message.startsWith('assertEqual failed')
                          ? 'assert-equal'
                          : 'assert',
                message,
            },
        };
    return { failure: { code: 'uncaught-error', message: display(error) } };
}

const marked = (source: string | undefined, diagnostic: Diagnostic) => {
    const lines = source === undefined ? [] : excerpt(source, diagnostic);
    return lines.length ? { excerpt: lines } : {};
};

/** One line for each test, with the details of a failure under it, then the totals. */
export function formatReports(reports: readonly TestReport[], file: string): string {
    const lines: string[] = [];
    for (const { name, location, source, output, failure } of reports) {
        lines.push(`${failure ? 'FAIL' : 'ok  '} ${source ? source.path + ': ' : ''}${name}`);
        if (!failure) continue;
        const at = failure.location ?? location;
        lines.push(
            `  ${failure.source?.path ?? source?.path ?? file}:${at.line}:${
                at.column
            }: ${failure.code}: ${indent(failure.message)}`,
        );
        if (failure.excerpt) lines.push(...failure.excerpt.map((line) => `  ${line}`));
        if (output) lines.push('  output:', `    ${indent(output.replace(/\n$/, ''), '    ')}`);
    }
    const failed = reports.filter((r) => r.failure).length;
    lines.push(`${reports.length - failed} passed, ${failed} failed`);
    return lines.join('\n') + '\n';
}

const indent = (text: string, by = '  ') => text.replaceAll('\n', '\n' + by);
