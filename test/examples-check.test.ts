// The examples corpus gate: every `.lm` under `examples/` is checked in its inferred context and
// analyzed by the language service, with pure-mode, negative and anchor entries explicit in the
// data-only expectation table.
import { expect, setDefaultTimeout, test } from 'bun:test';
import { checkExamples, exampleFiles } from '../scripts/check-examples.ts';
import { expectedErrorExamples } from './support/example-check-expectations.ts';

setDefaultTimeout(300_000);

test('every example is checked in context and matches the expectation table', async () => {
    const report = await checkExamples();
    expect(report.problems).toEqual([]);
    expect(report.outcomes.map((outcome) => outcome.file).sort()).toEqual(exampleFiles());
    expect(
        report.outcomes
            .filter((outcome) => !outcome.ok)
            .map((outcome) => outcome.file)
            .sort(),
    ).toEqual(Object.keys(expectedErrorExamples).sort());
});
