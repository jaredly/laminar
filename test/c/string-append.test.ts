import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectTarget } from '@/src/backend/host.ts';
import { expectRun, executionEnabled } from '../backend/backends.ts';
import { compileSource } from '../backend/checked-source.ts';
import { appendCases, go } from '../backend/string-append-cases.ts';

// C appends in place to a string of 64 bytes or more that nothing else holds.
describe('interpolation that starts with', () => {
    for (const { name, source, expected } of appendCases(100))
        describe(name, () => {
            test('reference', () => expectRun('reference', source, { expected }));
            test.skipIf(!executionEnabled('native'))('native', () =>
                expectRun('native', source, { expected }),
            );
        });
});

/** The program is compiled against an allocator that adds up what is asked of it. */
const allocator = `#include <stdio.h>
#include <stdlib.h>
static size_t requested = 0;
static void report(void) { fprintf(stderr, "%zu", requested); }
static void *test_malloc(size_t size) {
    if (!requested) atexit(report);
    requested += size;
    return malloc(size);
}
static void *test_realloc(void *old, size_t size) { requested += size; return realloc(old, size); }
#define malloc test_malloc
#define realloc test_realloc
`;

function bytesRequested(source: string): number {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-append-'));
    try {
        const { code } = compileSource(source, { target: detectTarget('native') });
        writeFileSync(join(directory, 'allocator.h'), allocator);
        writeFileSync(join(directory, 'program.c'), code);
        const build = spawnSync(
            'clang',
            ['-include', 'allocator.h', 'program.c', '-lm', '-o', 'program'],
            { cwd: directory, encoding: 'utf8' },
        );
        if (build.status !== 0) throw Error(build.stderr);
        const run = spawnSync(join(directory, 'program'), { encoding: 'utf8' });
        expect(run.status).toBe(0);
        return Number(run.stderr);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

test.skipIf(!executionEnabled('native'))(
    'an append loop allocates in proportion to its result, not its square',
    () => {
        // Copying every time would ask for 50 MB.
        expect(bytesRequested(`${go}go(10000, "")`)).toBeLessThan(100_000);
    },
    60000,
);
