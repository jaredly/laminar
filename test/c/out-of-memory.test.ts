import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileSource } from '../backend/checked-source.ts';
import { detectTarget } from '../../src/backend/host.ts';
import { outOfMemoryExitStatus, outOfMemoryPrefix } from '../../src/resource-limits.ts';

/**
 * Real exhaustion has no portable trigger, so the program is compiled against an
 * allocator that refuses chosen requests. Only the test build is altered.
 */
const allocator = `#include <stdlib.h>
static void *test_malloc(size_t size) { return size > FAIL_ABOVE ? NULL : malloc(size); }
static void *test_realloc(void *old, size_t size) { return size > FAIL_ABOVE ? NULL : realloc(old, size); }
#define malloc test_malloc
#define realloc test_realloc
`;

function runWithAllocator(source: string, failAbove: number) {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-oom-'));
    try {
        const { code } = compileSource(source, { target: detectTarget('native') });
        writeFileSync(join(directory, 'allocator.h'), allocator);
        writeFileSync(join(directory, 'program.c'), code);
        const build = spawnSync(
            'clang',
            [
                `-DFAIL_ABOVE=${failAbove}`,
                '-include',
                'allocator.h',
                'program.c',
                '-lm',
                '-o',
                'program',
            ],
            { cwd: directory, encoding: 'utf8' },
        );
        if (build.status !== 0) throw Error(build.stderr);
        return spawnSync(join(directory, 'program'), { encoding: 'utf8' });
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

const cases = [
    {
        operation: 'a heap allocation',
        // The vector's buffer is the first request over the limit.
        source: 'try {let v = Vector.array(1000, 7)\n Vector.size(~v)} catch {_ -> -1}',
    },
    {
        operation: 'string building',
        // Interpolating a long literal grows the builder past the limit.
        source: `{let x = 1\n let s = "\${x}${'a'.repeat(600)}"\n s}`,
    },
];

for (const { operation, source } of cases)
    (process.env.LAMINAR_EXEC ? it : it.skip)(
        `reports exhaustion during ${operation} and exits with its own status`,
        () => {
            const run = runWithAllocator(source, 512);
            expect(run.stderr).toBe(`${outOfMemoryPrefix}${operation}\n`);
            expect(run.status).toBe(outOfMemoryExitStatus);
            expect(run.signal).toBeNull();
        },
        60000,
    );

it('has no abort left behind a failed allocation', () => {
    const { code } = compileSource(
        `{let v = [:1, 2:]\n let s = "\${1}"\n (String.charList(s), v)}`,
        { target: detectTarget('native') },
    );
    expect(code).not.toMatch(/if \(!(context|grown|points)\) \{\s*abort\(\);/);
});
