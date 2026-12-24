/** Check the real APIs, execute their tests, and verify the intentionally rejected APIs.
 * Run from any directory: bun examples/declarative-ui/check.ts [--native]
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkSource, CompileError } from '../../src/compiler.ts';
import { runTests } from '../../src/test-runner.ts';
import { executeTypedProgram } from '../../src/eval-typed.ts';

const native = process.argv.slice(2).includes('--native');
if (process.argv.slice(2).some((arg) => arg !== '--native')) {
    throw new Error('usage: bun examples/declarative-ui/check.ts [--native]');
}
const accepted = [
    '../declarative-ui.lm',
    'b-slots.lm',
    'c-instances.lm',
    'd-signals.lm',
    'e-graph.lm',
    'callback-reuse.lm',
    'editor.lm',
];
const rejected = [
    'fail/borrowed-handler.lm',
    'fail/shared-stateful-cell.lm',
    'fail/graph-construction-capture.lm',
    'fail/build-after-finish.lm',
    'fail/callback-result-mode.lm',
];
let failures = 0;
let totalTests = 0;
for (const name of accepted) {
    const path = fileURLToPath(new URL(name, import.meta.url));
    const source = readFileSync(path, 'utf8');
    try {
        const program = checkSource(source);
        executeTypedProgram(program, { stdin: () => 'close', stdout: () => {} });
        const reports = runTests(source);
        if (!reports.length) throw new Error('Example has no behavior checks');
        for (const report of reports) {
            if (report.failure) throw new Error(`${report.name}: ${report.failure.message}`);
        }
        totalTests += reports.length;
        console.log(`PASS ${name}: typechecks; entry runs; ${reports.length} reference tests`);
        if (native) {
            const result = spawnSync(
                process.execPath,
                [
                    fileURLToPath(new URL('../../cli/laminar.ts', import.meta.url)),
                    'test',
                    path,
                    '--target',
                    'native',
                    '--sanitize',
                ],
                { encoding: 'utf8' },
            );
            if (result.error) throw result.error;
            if (result.status !== 0) throw new Error(result.stdout + result.stderr);
            console.log(`PASS ${name}: native tests with sanitizers`);
        }
    } catch (error) {
        failures++;
        console.error(
            `FAIL ${name}: ${error instanceof CompileError ? error.render(path) : error}`,
        );
    }
}
for (const name of rejected) {
    const path = fileURLToPath(new URL(name, import.meta.url));
    const source = readFileSync(path, 'utf8');
    const expected = source.match(/^\/\/ expect: (\S+)$/m)?.[1];
    if (!expected) throw new Error(`${name} must name its expected diagnostic`);
    try {
        checkSource(source);
        failures++;
        console.error(`FAIL ${name}: unexpectedly typechecks (expected ${expected})`);
    } catch (error) {
        if (
            !(error instanceof CompileError) ||
            error.stage !== 'type' ||
            error.code !== expected ||
            error.diagnostics.length !== 1
        ) {
            failures++;
            console.error(`FAIL ${name}: expected one type error [${expected}], got ${error}`);
        } else {
            console.log(`REJECT ${name}: ${error.format(path)}`);
        }
    }
}
console.log(
    `${accepted.length} positive examples, ${totalTests} reference tests, ` +
        `${rejected.length} expected rejections; ${failures} unexpected failures`,
);
process.exitCode = failures ? 1 : 0;
