// What a person sees when the compiled program they ran, or built, dies.
import { afterAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
    endedBySignalMessage,
    stackExhaustionExitStatus,
    stackExhaustionMessage,
} from '@/src/resource-limits.ts';
import { backendAvailable } from '../backend/backends.ts';
import { testPlatformDirectory } from './test-platform.ts';

const root = mkdtempSync(join(tmpdir(), 'laminar-crash-report-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const command = join(import.meta.dir, '../../cli/laminar.ts');
// CI reports the build cache on stderr, which these tests compare.
const { LAMINAR_BUILD_CACHE_STATS: _, ...env } = process.env;
const spawn = (program: string, ...args: string[]) => {
    const { status, signal, stdout, stderr } = spawnSync(program, args, {
        encoding: 'utf8',
        cwd: root,
        env,
    });
    return { status, signal, stdout, stderr };
};
const cli = (...args: string[]) => spawn(process.execPath, command, ...args);
const write = (path: string, text: string) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
};

/** The work after the call keeps each level's frame, at any optimization level. */
const down = 'fn down(n: Int): Int { match n { 0 -> 0; _ -> down(n - 1) * 3 + n } }\n';
const overflow = `${down}Console.print("start")\nConsole.print("\${down(100000000)}")\n`;
const reported = {
    status: stackExhaustionExitStatus,
    signal: null,
    stdout: 'start\n',
    stderr: `${stackExhaustionMessage}\n`,
};

describe.skipIf(!backendAvailable('native'))('a native program that dies', () => {
    for (const flags of [[], ['--optimize']])
        it(`says that its stack ran out from run ${flags.join('')}`, () => {
            const file = write('overflow.lm', overflow);
            expect(cli('run', file, '--target', 'native', ...flags)).toEqual(reported);
        }, 60_000);

    it('says that its stack ran out from build output', () => {
        const file = write('built.lm', overflow);
        const output = join(root, 'built');
        const built = cli('build', file, '--target', 'native', '-o', output);
        expect(built.stderr).toBe('');
        expect(spawn(join(output, 'bin/program'))).toEqual(reported);
    }, 60_000);

    it('says that its stack ran out when run without a project', () => {
        const file = write('plain.lm', `${down}down(100000000)\n`);
        const ran = cli('run', file, '--target', 'native', '--platform', testPlatformDirectory);
        expect(ran).toEqual({ ...reported, stdout: '' });
    }, 60_000);

    // The host's process is its own, so it gets no handler: only `run` can say what happened.
    const ownMain = (body: string) => {
        write(
            'own/platform.lm',
            'platform "own"\nrequires { main :: () ={![]}> Int }\nexposes []\n',
        );
        write(
            'own/platform.json',
            JSON.stringify({
                schemaVersion: 2,
                id: 'own',
                modules: [],
                entries: ['platformRun'],
                adapters: { 'c-native': {} },
            }),
        );
        write('own/entry.lm', 'fn platformRun(): Int { main() }\n');
        write('own/host/c/main.c', body);
        return write(
            'own.lm',
            `app { pf: platform "./own" }\n${down}fn main(): Int { down(100000000) }\n`,
        );
    };

    it('is named by its signal when the host has its own main', () => {
        const file = ownMain(`#include "./laminar_generated/bindings.h"
int main(void) {
    lm_host host = {0};
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(&host, &instance, &failure) != LM_STATUS_OK) return 1;
    lm_platform_run_outcome out = {0};
    return platform_run(instance, &out) == LM_STATUS_OK ? 0 : 2;
}
`);
        expect(cli('run', file, '--target', 'native')).toEqual({
            status: 70,
            signal: null,
            stdout: '',
            stderr: `${endedBySignalMessage('SIGSEGV')}\n`,
        });
    }, 60_000);

    it('gets no note on the stack for another signal', () => {
        const file = ownMain('#include <stdlib.h>\nint main(void) { abort(); }\n');
        expect(cli('run', file, '--target', 'native')).toEqual({
            status: 70,
            signal: null,
            stdout: '',
            stderr: 'laminar: the program was ended by SIGABRT\n',
        });
    }, 60_000);
});
