import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    TEST_PLATFORM_RELATIVE,
    testPlatformDirectory,
    testPlatformSelection,
    testPlatformHeader,
} from './test-platform.ts';

const root = join(import.meta.dir, '../..');
const command = join(root, 'cli/laminar.ts');
const cli = (...args: string[]) =>
    spawnSync(process.execPath, [command, ...args], { encoding: 'utf8', cwd: root });
const printApp = join(root, 'examples/platforms/test-platform/apps/print.lm');

it('declares the minimal unit-main contract with no throws row or effects', () => {
    const contract = readFileSync(join(testPlatformDirectory, 'platform.lm'), 'utf8');
    expect(contract).toContain('platform "local:test-platform"');
    expect(contract).toContain('requires { main :: () => () }');
    expect(contract).toContain('exposes [Console]');
    expect(contract).not.toMatch(/throws|effects/);
    expect(testPlatformSelection().ownerId).toBe('local:test-platform');
    expect(testPlatformHeader(join(testPlatformDirectory, 'apps/main.lm'))).toBe(
        'app { pf: platform "../" }\n',
    );
    expect(TEST_PLATFORM_RELATIVE).toBe('./platforms/test-platform');
});

it('checks and runs a platform application that uses Console.print', () => {
    const checked = cli('check', printApp);
    expect({ status: checked.status, stderr: checked.stderr }).toEqual({ status: 0, stderr: '' });
    const ran = cli('run', printApp, '--target', 'ts');
    expect({ status: ran.status, stdout: ran.stdout, stderr: ran.stderr }).toEqual({
        status: 0,
        stdout: 'test-platform\n',
        stderr: '',
    });
});
