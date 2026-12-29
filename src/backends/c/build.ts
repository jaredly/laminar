import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { stackGuardFingerprint, writeStackGuard } from './stack-guard.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { cachedBuild } from '@/src/build-cache.ts';
import type { TargetConfig } from '@/src/backend/target.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { parseRun } from '@/src/backend/protocol.ts';
import { structuralEqual } from '@/src/structural-equal.ts';
export type BuildOptions = {
    compiler: string;
    target?: TargetConfig;
    optimize?: boolean;
    sanitize?: boolean;
    expected?: unknown[];
    /** Text supplied on the program's stdin. */
    stdin?: string;
    /** Exact host output expected besides the result lines. */
    output?: string;
};
// Keep subprocesses asynchronous so independent builds can overlap.
function runProcess(command: string, args: string[], env = process.env, input = '') {
    return new Promise<{
        stdout: string;
        stderr: string;
        status: number | null;
        signal: NodeJS.Signals | null;
        error?: Error;
    }>((resolve) => {
        const child = execFile(
            command,
            args,
            { encoding: 'utf8', timeout: 60000, env },
            (error, stdout, stderr) => {
                resolve({
                    stdout,
                    stderr,
                    status: error ? (typeof error.code === 'number' ? error.code : null) : 0,
                    signal: error?.signal ?? null,
                    error: error && typeof error.code !== 'number' ? error : undefined,
                });
            },
        );
        // A program may exit without reading its input, which breaks the pipe. Its result says how
        // it ended.
        child.stdin?.on('error', () => {});
        child.stdin?.end(input);
    });
}
const versions = new Map<string, Promise<string>>();
function version(command: string): Promise<string> {
    let result = versions.get(command);
    if (!result) {
        result = runProcess(command, ['--version']).then((result) => result.stdout);
        versions.set(command, result);
    }
    return result;
}
export type CRun = {
    /** What each entry returned. */
    results: unknown[];
    /** What the program itself wrote to stdout. */
    output: string;
    stderr: string;
};

/** Build and run a test program, for its entries' results. */
export const buildAndRun = async (source: string, options: BuildOptions): Promise<unknown[]> =>
    (await runC(source, options)).results;

/** Compilation and execution are separate from emission. Failure directories are retained. */
export async function runC(source: string, options: BuildOptions): Promise<CRun> {
    const directory = await mkdtemp(join(tmpdir(), 'laminar-c-'));
    const input = join(directory, 'program.c'),
        output = join(directory, 'program'),
        guard = writeStackGuard(directory);
    const args = [
        '-std=c11',
        '-Wall',
        '-Wextra',
        '-Werror',
        '-pedantic',
        options.optimize ? '-O2' : '-O0',
        input,
        guard,
        '-o',
        output,
        '-lm',
    ];
    if (options.sanitize)
        args.push(
            '-fsanitize=address,undefined',
            '-fno-omit-frame-pointer',
            '-fno-sanitize-recover=all',
        );
    await writeFile(input, source);
    const compilerVersion = await version(options.compiler);
    await writeFile(
        join(directory, 'build.json'),
        JSON.stringify({ options, args, compilerVersion }, null, 2),
    );
    const run = async (
        command: string,
        args: string[],
        stage: 'c-build' | 'c-runtime',
        input = '',
    ) => {
        const env = { ...process.env };
        if (options.sanitize)
            env.ASAN_OPTIONS = [env.ASAN_OPTIONS, 'detect_stack_use_after_return=1']
                .filter(Boolean)
                .join(':');
        // Host SDK include injection bypasses native system-header treatment.
        delete env.CPATH;
        delete env.C_INCLUDE_PATH;
        delete env.CPLUS_INCLUDE_PATH;
        const result = await runProcess(command, args, env, input);
        if (result.error || result.status !== 0) {
            await writeFile(
                join(directory, stage + '.json'),
                JSON.stringify(
                    {
                        command,
                        args,
                        status: result.status,
                        signal: result.signal,
                        stdout: result.stdout,
                        stderr: result.stderr,
                    },
                    null,
                    2,
                ),
            );
            throw new BackendDiagnostic(
                stage,
                `${command}: ${result.error ?? result.stderr}\nArtifacts: ${directory}`,
            );
        }
        return result;
    };
    const buildEnv = { ...process.env };
    delete buildEnv.CPATH;
    delete buildEnv.C_INCLUDE_PATH;
    delete buildEnv.CPLUS_INCLUDE_PATH;
    await cachedBuild(
        {
            source,
            language: 'c',
            target: options.target,
            compiler: options.compiler,
            flags: args.map((a) =>
                a === input
                    ? '<input>'
                    : a === guard
                      ? stackGuardFingerprint
                      : a === output
                        ? '<output>'
                        : a,
            ),
            env: buildEnv,
            output,
        },
        () => run(options.compiler, args, 'c-build'),
    );
    const { stdout: text, stderr } = await run(output, [], 'c-runtime', options.stdin);
    try {
        const { results, output } = parseRun(text);
        if (options.expected && !structuralEqual(results, options.expected))
            throw Error(`Expected ${JSON.stringify(options.expected)}`);
        if (options.output !== undefined && output !== options.output)
            throw Error(`Expected output ${JSON.stringify(options.output)}`);
        await rm(directory, { recursive: true });
        return { results, output, stderr };
    } catch (e) {
        throw new BackendDiagnostic(
            'c-result',
            `Invalid result: ${text}\nArtifacts: ${directory}\n${e}`,
        );
    }
}
