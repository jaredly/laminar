import { type CheckedTest } from '../src/frontend.ts';
/**
 * Compiled tests share one build: the merged program, its dispatching `main`, and the fallback to
 * one build for each test. The builds themselves need `LAMINAR_EXEC=1`.
 */
import { describe, expect, it, spyOn } from 'bun:test';
import { executionEnabled } from './backend/backends.ts';
import { moduleOptions } from './backend/module-fixtures.ts';
import { detectTarget } from '../src/backend/host.ts';
import { runCompiledTests, type CompiledTestOptions } from '../src/compiled-test-runner.ts';
import { checkTests, runTests } from './backend/checked-source.ts';

import type { TestReport } from '../src/test-runner.ts';
import { mergeTestPrograms } from '../src/typed-ir/merge-programs.ts';
import { legacySelection } from './platforms/legacy-host.ts';
import { legacyTaskSelection } from './platforms/test-host.ts';
import { testPlatformSelection } from './platforms/test-platform.ts';

const dependencies = () => ({
    ...moduleOptions(),
    platform: testPlatformSelection(),
    dependencies: true,
});
const importing = `import Stack as S
fn size(n) { S.of([n]) }
test "same" { assertEqual(size(1), S.push(S.empty(), 1)) }
test "again" { assertEqual(S.of([2]), size(2)) }`;

describe('merging test programs', () => {
    for (const [name, source, options] of [
        ['one file', 'fn id(x) { x }\ntest "a" { assertEqual(id(1), 1) }\ntest "b" { () }', {}],
        ['modules', importing, dependencies()],
    ] as const)
        it(`keeps each definition once and every entry: ${name}`, () => {
            const programs = checkTests(source, options)
                .filter((t): t is CheckedTest => 'program' in t)
                .map((t) => t.program);
            const { program, entries } = mergeTestPrograms(programs);
            const ids = program.units.map((u) => u.id);
            expect(new Set(ids).size).toBe(ids.length);
            expect(entries).toEqual(programs.map((p) => p.units.at(-1)!.id));
            // A unit identity means the same definition in every program that has it.
            const meaning = (unit: unknown) =>
                JSON.stringify(unit, (key, value) => (key === 'displayName' ? undefined : value));
            for (const unit of programs.flatMap((p) => p.units))
                expect(meaning(program.units.find((u) => u.id === unit.id))).toBe(meaning(unit));
        });
});

/** What each report says, without the parts of a trap that name the build directory. */
const summary = (reports: TestReport[]) =>
    reports.map(({ name, output, failure }) => ({ name, output, code: failure?.code }));

/** Run the tests, counting the builds it took. */
function counted(source: string, options: CompiledTestOptions) {
    const previous = process.env.LAMINAR_BUILD_CACHE_STATS;
    process.env.LAMINAR_BUILD_CACHE_STATS = '1';
    let builds = 0;
    const write = spyOn(process.stderr, 'write').mockImplementation((text) => {
        if (String(text).startsWith('laminar-build-cache ')) builds++;
        return true;
    });
    try {
        return { reports: runCompiledTests(source, options), builds };
    } finally {
        write.mockRestore();
        if (previous === undefined) delete process.env.LAMINAR_BUILD_CACHE_STATS;
        else process.env.LAMINAR_BUILD_CACHE_STATS = previous;
    }
}

for (const name of ['go', 'native'] as const) {
    const test = process.env.LAMINAR_EXEC && executionEnabled(name) ? it : it.skip;
    const options = (extra: Partial<CompiledTestOptions> = {}): CompiledTestOptions => ({
        target: detectTarget(name),
        platform: testPlatformSelection(),
        ...extra,
    });

    describe(`one build for compiled tests: ${name}`, () => {
        test('builds once, and a failed test does not affect the next', () => {
            const { reports, builds } = counted(
                `fn at(i) { let xs = [:1:]
    dup(~xs[i]) }
test "passes" { assertEqual(at(0), 1) }
test "trap" { assertEqual(at(5), 1) }
test "panic" { panic("no") }
test "still passes" { assertEqual(at(0), 1) }`,
                options(),
            );
            expect(builds).toBe(1);
            expect(reports.map((r) => !r.failure)).toEqual([true, false, false, true]);
            expect(reports[2]!.failure!.code).toBe('panic');
        }, 120_000);

        test('separates host output from results when only one test writes', () => {
            const source = `test "quiet" { () }
test "writes" {
    write("said")
    assert(false)
}
test "also quiet" { () }`;
            const selection = legacySelection();
            const { reports, builds } = counted(source, {
                ...options(),
                platform: selection,
            });
            expect(builds).toBe(1);
            expect(summary(reports)).toEqual(summary(runTests(source, { platform: selection })));
        }, 120_000);

        test('builds only the tests the filter selects, and reports them in file order', () => {
            const source = `test "keep one" { () }
test "drop" { assert(false) }
rejects "type-mismatch" { { 1 + "keep" } }
test "keep two" { assert(false) }`;
            const filter = 'keep';
            const { reports, builds } = counted(source, { ...options(), filter });
            expect(builds).toBe(1);
            expect(summary(reports)).toEqual(summary(runTests(source, { filter })));
        }, 120_000);

        test('builds the tests of imported modules together', () => {
            const { reports, builds } = counted(importing, {
                ...options(),
                ...dependencies(),
                sanitize: name === 'native',
            });
            expect(builds).toBe(1);
            expect(summary(reports)).toEqual(summary(runTests(importing, dependencies())));
            expect(reports.every((r) => !r.failure)).toBe(true);
        }, 120_000);
    });
}

(process.env.LAMINAR_EXEC && executionEnabled('native') ? it : it.skip)(
    'an unsupported test fails alone, and the others are built on their own',
    () => {
        const { reports, builds } = counted(
            `// laminar: dual
test "before" { () }
test "threads" {
    let channel = chanNew()
    chanSend(channel, 1)
}
test "after" { assert(false) }`,
            { target: detectTarget('native'), platformSelection: legacyTaskSelection(true) },
        );
        expect(reports.map((r) => r.failure?.code)).toEqual([
            undefined,
            'unsupported-import',
            'assert',
        ]);
        // The combined program is refused before any toolchain runs.
        expect(builds).toBe(2);
    },
    120_000,
);
