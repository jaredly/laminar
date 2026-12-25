/**
 * The allocator behind a platform's instances (`src/backends/c/pool.ts`), on its own. Programs
 * that use it are covered by the boundary conformance tests.
 */
import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { poolFunctions, poolGrow, poolTypes } from '../../src/backends/c/pool.ts';
import { executionEnabled } from '../backend/backends.ts';

const execute = executionEnabled('native') ? it : it.skip;

const source = [
    '#include <assert.h>',
    '#include <stdint.h>',
    '#include <stdio.h>',
    '#include <stdlib.h>',
    '#include <string.h>',
    ...poolTypes,
    'typedef struct { lm_pool pool; } lm_instance;',
    '_Thread_local lm_instance *lm_current_instance;',
    'static size_t tracked, refuse;',
    'void *lm_runtime_alloc(size_t size) { if (refuse) return NULL; tracked++; return malloc(size); }',
    'void lm_runtime_free(void *pointer) { tracked--; free(pointer); }',
    ...poolFunctions,
    ...poolGrow,
    `
enum { LIVE = 4000, STEPS = 400000 };
static uint64_t *live[LIVE];
static size_t sizes[LIVE];
static void fill(size_t i) { memset(live[i] + 1, (int)(i * 31 % 251), sizes[i] - 8); }
static void check(size_t i) {
    unsigned char *bytes = (unsigned char *)(live[i] + 1);
    for (size_t n = 0; n < sizes[i] - 8; n++) assert(bytes[n] == i * 31 % 251);
}
int main(void) {
    lm_instance first = {0}, second = {0};
    lm_current_instance = &first;
    /* Blocks of every size, freed in any order, never overlap and keep what they hold. */
    uint32_t random = 1;
    for (int step = 0; step < STEPS; step++) {
        random = random * 1664525u + 1013904223u;
        size_t i = (random >> 8) % LIVE;
        if (live[i]) {
            check(i);
            assert(*live[i] / 256 == 1);
            *live[i] -= 256;
            lm_block_free(live[i]);
            live[i] = NULL;
        } else {
            sizes[i] = 8 + (random >> 20) % 160;
            live[i] = lm_block_new(sizes[i]);
            assert(live[i] && (uintptr_t)live[i] % 8 == 0);
            assert(*live[i] == (LM_POOLED && sizes[i] <= LM_POOL_WORDS * 8 ? (sizes[i] + 7) / 8 : 0));
            *live[i] += 256;
            fill(i);
        }
    }
    for (size_t i = 0; i < LIVE; i++) if (live[i]) { check(i); *live[i] -= 256; lm_block_free(live[i]); }
    if (LM_POOLED) {
        /* Only chunks are left, and few: freed blocks were used again. */
        assert(tracked > 0 && tracked < 16);
        /* A freed block is the next one of its size, and no other instance's. */
        uint64_t *block = lm_block_new(24);
        *block += 256;
        *block -= 256;
        lm_block_free(block);
        lm_current_instance = &second;
        uint64_t *other = lm_block_new(24);
        assert(other != block);
        lm_current_instance = &first;
        assert(lm_block_new(17) == block);
    } else assert(tracked == 0);
    /* With no instance, a block is one of its own. */
    lm_current_instance = NULL;
    uint64_t *alone = lm_block_new(24);
    assert(*alone == 0);
    lm_block_free(alone);
    /* Running out of memory is reported, not written through. */
    lm_instance empty = {0};
    lm_current_instance = &empty;
    refuse = 1;
    assert(!lm_block_new(24) && !lm_block_new(4096));
    refuse = 0;
    assert(lm_block_new(24));
    puts("OK");
    return 0;
}
`,
].join('\n');

for (const [name, flags] of [
    ['on', ['-fsanitize=undefined', '-fno-sanitize-recover=all']],
    ['off under AddressSanitizer', ['-fsanitize=address,undefined', '-fno-sanitize-recover=all']],
] as const)
    execute(`hands out separate blocks with the pool ${name}`, () => {
        const root = mkdtempSync(join(tmpdir(), 'laminar-pool-'));
        try {
            writeFileSync(join(root, 'pool.c'), source);
            const run = (command: string, args: string[]) => {
                const out = spawnSync(command, args, {
                    cwd: root,
                    encoding: 'utf8',
                    env: { ...process.env, ASAN_OPTIONS: 'detect_leaks=0' },
                });
                if (out.status !== 0) throw Error(`${command}: ${out.error ?? out.stderr}`);
                return out.stdout;
            };
            const strict = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic', '-O1'];
            run('clang', [...strict, ...flags, 'pool.c', '-o', 'pool']);
            expect(run('./pool', [])).toBe('OK\n');
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
