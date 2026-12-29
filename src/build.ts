import { cachedBuildSync } from './build-cache.ts';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CompileError } from './frontend.ts';
import { stackGuardFingerprint, writeStackGuard } from './backends/c/stack-guard.ts';
import type { Compiled } from './compiler.ts';
import type { TargetConfig } from './backend/target.ts';

/**
 * Build emitted code with the target's toolchain, returning the command that runs
 * it. Build failures keep their directory, named in the error.
 */
export function buildCompiled(
    compiled: Pick<Compiled, 'code' | 'language'>,
    target: TargetConfig,
    options: { optimize?: boolean; sanitize?: boolean; directory?: string } = {},
): { command: string; args: string[]; directory: string } {
    const directory = options.directory ?? mkdtempSync(join(tmpdir(), 'laminar-build-'));
    const fail = (command: string, stderr: string): never => {
        throw new CompileError(
            'build',
            `${target.toolchain.compiler}-build`,
            `${command}: ${stderr}\nArtifacts: ${directory}`,
        );
    };
    if (compiled.language === 'go') {
        const input = join(directory, 'main.go'),
            output = join(directory, 'program');
        writeFileSync(input, compiled.code);
        writeFileSync(
            join(directory, 'build.json'),
            JSON.stringify({ compiler: 'go', args: ['build', '-o', output, 'main.go'], target }),
        );
        cachedBuildSync(
            {
                source: compiled.code,
                language: 'go',
                target,
                compiler: 'go',
                flags: ['build', '-o', '<output>', 'main.go'],
                env: process.env,
                output,
            },
            () => {
                const result = spawnSync('go', ['build', '-o', output, 'main.go'], {
                    cwd: directory,
                    encoding: 'utf8',
                });
                if (result.status !== 0) fail('go', result.error?.message ?? result.stderr);
            },
        );
        return { command: output, args: [], directory };
    }
    const input = join(directory, 'program.c'),
        output = join(directory, 'program');
    writeFileSync(input, compiled.code);
    const guard = writeStackGuard(directory);
    const compiler = target.toolchain.compiler;
    const args = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic'];
    args.push(options.optimize ? '-O2' : '-O0', input, guard, '-o', output, '-lm');
    if (options.sanitize)
        args.push(
            '-fsanitize=address,undefined',
            '-fno-omit-frame-pointer',
            '-fno-sanitize-recover=all',
        );
    const env = { ...process.env };
    delete env.CPATH;
    delete env.C_INCLUDE_PATH;
    delete env.CPLUS_INCLUDE_PATH;
    writeFileSync(join(directory, 'build.json'), JSON.stringify({ compiler, args, target }));
    cachedBuildSync(
        {
            source: compiled.code,
            language: 'c',
            target,
            compiler,
            flags: args.map((a) =>
                a === input
                    ? '<input>'
                    : a === guard
                      ? stackGuardFingerprint
                      : a === output
                        ? '<output>'
                        : a,
            ),
            env,
            output,
        },
        () => {
            const result = spawnSync(compiler, args, { encoding: 'utf8', env });
            if (result.status !== 0) fail(compiler, result.error?.message ?? result.stderr);
        },
    );
    return { command: output, args: [], directory };
}
