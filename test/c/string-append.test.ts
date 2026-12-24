import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectTarget } from '@/src/backend/host.ts';
import { expectRun, executionEnabled } from '../backend/backends.ts';
import { compileSource } from '../backend/checked-source.ts';

// C appends in place to a string of 64 bytes or more that nothing else holds.
const go = `fn go(n: Int, s: String): String {if n == 0 then s else go(n - 1, "\${s}x")}\n`;
const x = (length: number) => 'x'.repeat(length);

const cases: { name: string; source: string; expected: unknown }[] = [
    { name: 'from the empty string', source: `${go}go(300, "")`, expected: x(300) },
    {
        name: 'a string given twice',
        source: `fn twice(n: Int, s: String): String {if n == 0 then s else twice(n - 1, "\${s}\${s}")}
twice(9, "x")`,
        expected: x(512),
    },
    {
        name: 'a string given twice around other text',
        source: `${go}{let s = go(100, "")\n "\${s}-\${s}"}`,
        expected: `${x(100)}-${x(100)}`,
    },
    {
        name: 'a string that is read again',
        source: `${go}{let s = go(100, "")\n let t = "\${s}y"\n let u = "\${s}z"\n (s, t, u)}`,
        expected: [x(100), `${x(100)}y`, `${x(100)}z`],
    },
    {
        name: 'a string in a list',
        source: `${go}fn head(l: List(String)): String {match l {[] -> ""\n[h, ..._] -> h}}
fn f(l: List(String)): (String, List(String)) {("\${head(l)}y", l)}
f([go(100, "")])`,
        expected: [`${x(100)}y`, [x(100)]],
    },
    {
        name: 'a string in a closure that runs twice',
        source: `${go}{let s = go(100, "")\n let f = fn (n: Int) "\${s}\${n}"\n (f(1), f(2))}`,
        expected: [`${x(100)}1`, `${x(100)}2`],
    },
    {
        name: 'a constant',
        source: `const k = "${x(100)}"\nfn f(n: Int) {"\${k}\${n}"}\n(f(1), f(2), k)`,
        expected: [`${x(100)}1`, `${x(100)}2`, x(100)],
    },
    {
        name: 'a constant made by appending',
        source: `${go}const k = "\${go(100, "")}y"\n("\${k}1", "\${k}2")`,
        expected: [`${x(100)}y1`, `${x(100)}y2`],
    },
    {
        name: 'a later part that throws',
        source: `${go}fn part(n: Int): String {if n == 2 then throw No else "y"}
fn f(n: Int): String {let s = go(100, "")\n try {"\${s}\${part(n)}"} catch {No -> "no"}}
(f(1), f(2))`,
        expected: [`${x(100)}y`, 'no'],
    },
    {
        name: 'parts of every kind, longer than the room left',
        source: `${go}"\${go(64, "")}\${1}\${true}\${2.5}\${'c'}\${("a", 2)}\${go(500, "")}!"`,
        expected: `${x(64)}1true2.5c("a", 2)${x(500)}!`,
    },
];

describe('interpolation that starts with', () => {
    for (const { name, source, expected } of cases)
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
