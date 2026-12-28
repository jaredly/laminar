/**
 * Test files that a job of their own runs in .github/workflows/backend.yml, each with the command
 * that job uses. The sharded corpus jobs pass `--skip-dedicated` to test/run-tier.ts to leave these
 * out, so that each file runs in one place. test/ci-split.test.ts checks that the workflow still runs
 * every one.
 */
export const dedicatedTests: Readonly<Record<string, string>> = {
    'test/ts/**': 'bun test test/ts',
    'test/wasm/**': 'bun run test:wasm',
    'test/dev/browser.test.ts': 'bun test test/dev/browser.test.ts',
    ...Object.fromEntries(
        [
            'concurrency',
            'distribution',
            'extensibility',
            'go-http',
            'restricted',
            'sqlite',
            'sqlite-repl',
            'tea-ui',
        ].map((gate) => {
            const file = `test/platforms/phase6-${gate}.test.ts`;
            return [file, `bun test ${file}`];
        }),
    ),
};
