import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { cachedBuild } from '@/src/build-cache.ts';
import type { TargetConfig } from '@/src/backend/target.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { parseRun } from '@/src/backend/protocol.ts';
import { structuralEqual } from '@/src/structural-equal.ts';

export type GoBuildOptions = {
    compiler?: string;
    target?: TargetConfig;
    gofmt?: string;
    format?: boolean;
    expected?: unknown[];
    env?: NodeJS.ProcessEnv;
    /** Text supplied on the program's stdin. */
    stdin?: string;
    /** Exact host output expected besides the result lines. */
    output?: string;
};

// Keep subprocesses asynchronous so independent builds can overlap.
function runProcess(command: string, args: string[], env = process.env, cwd?: string, input = '') {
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
            { encoding: 'utf8', timeout: 60000, env, cwd },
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
export function getVersion(command: string): Promise<string> {
    let result = versions.get(command);
    if (!result) {
        result = runProcess(command, ['version']).then((r) => r.stdout.trim() || r.stderr.trim());
        versions.set(command, result);
    }
    return result;
}

/** Compilation and execution of Go programs. Temporary failure directories are retained. */
export async function buildAndRunGo(
    source: string,
    options: GoBuildOptions = {},
): Promise<unknown[]> {
    const compiler = options.compiler ?? 'go';
    const gofmt = options.gofmt ?? 'gofmt';
    const directory = await mkdtemp(join(tmpdir(), 'laminar-go-'));
    const input = join(directory, 'main.go');
    const output = join(directory, process.platform === 'win32' ? 'program.exe' : 'program');

    await writeFile(input, source);

    const [compilerVersion] = await Promise.all([getVersion(compiler)]);

    await writeFile(
        join(directory, 'build.json'),
        JSON.stringify(
            {
                options: { ...options, env: options.env ? '[fingerprinted, omitted]' : undefined },
                compilerVersion,
            },
            null,
            2,
        ),
    );

    const run = async (
        command: string,
        args: string[],
        stage: 'go-fmt' | 'go-build' | 'go-runtime',
        input = '',
    ) => {
        const env = { ...process.env, ...options.env };
        const result = await runProcess(command, args, env, directory, input);
        if (result.error || result.status !== 0) {
            await writeFile(
                join(directory, `${stage}.json`),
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
                `${command}: ${result.error?.message ?? result.stderr}\nArtifacts: ${directory}`,
            );
        }
        return result.stdout;
    };

    if (options.format !== false) {
        await run(gofmt, ['-w', 'main.go'], 'go-fmt');
    }

    await cachedBuild(
        {
            source: await readFile(input, 'utf8'),
            language: 'go',
            target: options.target,
            compiler,
            flags: ['build', '-o', '<output>', 'main.go'],
            env: { ...process.env, ...options.env },
            environmentOverrides: options.env,
            output,
        },
        () => run(compiler, ['build', '-o', output, 'main.go'], 'go-build'),
    );
    const text = await run(output, [], 'go-runtime', options.stdin);

    try {
        const { results, output: printed } = parseRun(text);
        if (options.output !== undefined && printed !== options.output)
            throw Error(
                `Expected output ${JSON.stringify(options.output)}, got ${JSON.stringify(printed)}`,
            );

        if (options.expected && !structuralEqual(results, options.expected)) {
            throw Error(
                `Expected ${JSON.stringify(options.expected)}, got ${JSON.stringify(results)}`,
            );
        }

        await rm(directory, { recursive: true });
        return results;
    } catch (e) {
        throw new BackendDiagnostic(
            'go-result',
            `Invalid result: ${text}\nArtifacts: ${directory}\n${e}`,
        );
    }
}
