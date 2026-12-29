import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileSource } from '../backend/checked-source.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { buildCompiled } from '@/src/build.ts';
import { stackExhaustionExitStatus, stackExhaustionMessage } from '@/src/resource-limits.ts';

/** The work after the call keeps each level's frame, at any optimization level. */
const recursion = (depth: number) =>
    `fn down(n) {match n {0 -> 0; _ -> down(n - 1) * 3 + n}}\ndown(${depth})`;

/** Builds as `laminar build` does, with `patch` applied to the C, and runs it. */
function run(depth: number, options: { optimize?: boolean; sanitize?: boolean }, patch = '') {
    const target = detectTarget('native');
    const { code } = compileSource(recursion(depth), { target });
    const built = buildCompiled({ code, language: 'c' }, target, options);
    try {
        if (patch) {
            writeFileSync(join(built.directory, 'patch.c'), patch);
            const rebuilt = spawnSync(
                'clang',
                ['program.c', 'stack-guard.c', 'patch.c', '-lm', '-o', 'program'],
                { cwd: built.directory, encoding: 'utf8' },
            );
            if (rebuilt.status !== 0) throw Error(rebuilt.stderr);
        }
        return spawnSync(built.command, { encoding: 'utf8' });
    } finally {
        rmSync(built.directory, { recursive: true, force: true });
    }
}

const execute = process.env.LAMINAR_EXEC ? it : it.skip;

for (const optimize of [false, true])
    execute(
        `reports stack exhaustion${optimize ? ' when optimized' : ''}`,
        () => {
            const ran = run(100_000_000, { optimize });
            expect(ran.stderr).toBe(`${stackExhaustionMessage}\n`);
            expect(ran.status).toBe(stackExhaustionExitStatus);
        },
        60000,
    );

execute(
    'leaves a sanitizer its own report',
    () => {
        const ran = run(100_000_000, { sanitize: true });
        expect(ran.stderr).toContain('AddressSanitizer: stack-overflow');
        expect(ran.stderr).not.toContain(stackExhaustionMessage);
    },
    60000,
);

execute(
    'does not claim an unrelated segmentation fault',
    () => {
        const patch = `__attribute__((constructor)) static void crash(void) {
    volatile int *nowhere = (volatile int *)8;
    *nowhere = 1;
}
`;
        const ran = run(1, {}, patch);
        expect(ran.signal).toBe('SIGSEGV');
        expect(ran.stderr).toBe('');
    },
    60000,
);
