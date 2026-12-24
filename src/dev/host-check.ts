/**
 * Type checks the host's TypeScript, and the declarations that a host imports, for an accepted
 * build of `laminar dev` (docs/plans/browser-dev-server.md, phase 8). The pinned `tsc` runs in a child
 * process, one check at a time: a newer build supersedes a check that is still running, and the
 * result of a superseded check is dropped. Nothing waits for it, so a page is never held up by it.
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { TS_BROWSER_COMPILER_OPTIONS } from '../backends/ts/assembly.ts';
import type { DevBuild, SourceFile } from './session.ts';

const require = createRequire(import.meta.url);

/** The pinned compiler, run by this runtime as `assembly.ts` runs it. */
const pinnedTsc = (): string[] => [
    process.execPath,
    join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc'),
];

export type HostTypeResult = {
    /** The build whose sources were checked. */
    readonly generation: number;
    /** `tsc`'s output with the platform's paths, or `null` if the sources check. */
    readonly diagnostics: string | null;
};

export type HostCheckOptions = {
    /** Receives the result of a check that was not superseded. */
    report(result: HostTypeResult): void;
    /** A line for the terminal. */
    log(line: string): void;
    /** Runs in place of the pinned `tsc`, with the arguments `tsc` is given. For tests. */
    command?: readonly string[];
};

export type HostChecker = {
    /** How many runs of `tsc` have started, superseded or not. */
    readonly started: number;
    /**
     * Checks the sources of `build`, unless they are those of the last check. Called for each
     * accepted build, so an edit that leaves the declarations alone starts nothing.
     */
    check(build: DevBuild): void;
    /** Kills a running check and removes the temporary directory. */
    close(): Promise<void>;
};

type Run = {
    readonly generation: number;
    readonly packageRoot: string;
    readonly directory: string;
    superseded: boolean;
    child?: Bun.Subprocess<'ignore', 'pipe', 'pipe'>;
    finished: Promise<void>;
};

/** A hash of the sources a check reads, so that the same sources are never checked twice in a row. */
function keyOf(sources: readonly SourceFile[]): string {
    const hash = createHash('sha256');
    const ordered = [...sources].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    for (const { path, text } of ordered) hash.update(`${path}\0${text}\0`);
    return hash.digest('hex');
}

/** Writes the sources into `directory`, with the configuration that `tsc` reads there. */
function writeProgram(directory: string, sources: readonly SourceFile[]): void {
    for (const { path, text } of sources) {
        const file = join(directory, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
    }
    // Node's module resolution reads the nearest package.json, as the build's tree has it too.
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ type: 'module' }, null, 2));
    writeFileSync(
        join(directory, 'tsconfig.json'),
        JSON.stringify(
            {
                compilerOptions: {
                    ...TS_BROWSER_COMPILER_OPTIONS,
                    // Types are stripped one module at a time, so each must be valid alone.
                    isolatedModules: true,
                    noEmit: true,
                },
                files: sources.map(({ path }) => path),
            },
            null,
            2,
        ),
    );
}

/**
 * The diagnostics of a run, with each path made the platform package's: `null` if it passed, and
 * `undefined` if `tsc` failed without reporting any error, which means it did not check at all.
 */
function diagnosticsOf(
    output: string,
    status: number,
    packageRoot: string,
): string | null | undefined {
    if (status === 0) return null;
    const lines = output.trimEnd().split('\n');
    if (!lines.some((line) => /error TS\d+:/.test(line))) return undefined;
    return lines
        .map((line) => {
            const at = /^(.+?)\((\d+),(\d+)\): /.exec(line);
            if (!at) return line;
            return `${join(packageRoot, at[1]!)}:${at[2]}:${at[3]}: ${line.slice(at[0].length)}`;
        })
        .join('\n');
}

export function createHostChecker(options: HostCheckOptions): HostChecker {
    /** Made by the first check, so a server that does not get to run leaves nothing behind. */
    let root: string | undefined;
    const command = options.command ?? pinnedTsc();
    const runs = new Set<Run>();
    let counter = 0;
    let latest: string | undefined;
    let current: Run | undefined;
    let closed = false;
    let failureLogged = false;
    let started = 0;

    const supersede = (run: Run): void => {
        run.superseded = true;
        run.child?.kill();
    };

    const start = (build: DevBuild): Run | undefined => {
        let directory: string | undefined;
        let child: Bun.Subprocess<'ignore', 'pipe', 'pipe'>;
        try {
            root ??= realpathSync(mkdtempSync(join(tmpdir(), 'laminar-dev-check-')));
            directory = join(root, `check-${counter++}`);
            writeProgram(directory, build.sources);
            const project = join(directory, 'tsconfig.json');
            const args = [...command, '--project', project, '--pretty', 'false'];
            child = Bun.spawn(args, { cwd: directory, stdout: 'pipe', stderr: 'pipe' });
        } catch (error) {
            if (directory) rmSync(directory, { recursive: true, force: true });
            if (!failureLogged) {
                failureLogged = true;
                options.log(`could not run tsc to check the host: ${String(error)}`);
            }
            return undefined;
        }
        const run: Run = {
            generation: build.generation,
            packageRoot: build.project.packageRoot,
            directory,
            superseded: false,
            child,
            finished: undefined!,
        };
        runs.add(run);
        run.finished = (async () => {
            const [stdout, stderr, status] = await Promise.all([
                new Response(child.stdout).text(),
                new Response(child.stderr).text(),
                child.exited,
            ]);
            runs.delete(run);
            rmSync(run.directory, { recursive: true, force: true });
            if (run.superseded || closed) return;
            const diagnostics = diagnosticsOf(`${stdout}${stderr}`, status, run.packageRoot);
            if (diagnostics === undefined) {
                if (!failureLogged) {
                    failureLogged = true;
                    options.log(`tsc did not check the host (exit ${status}): ${stdout}${stderr}`);
                }
                return;
            }
            options.report({ generation: run.generation, diagnostics });
        })();
        return run;
    };

    return {
        get started() {
            return started;
        },
        check(build) {
            if (closed) return;
            const key = keyOf(build.sources);
            if (key === latest) return;
            if (current) supersede(current);
            const run = start(build);
            if (!run) return;
            latest = key;
            current = run;
            started++;
        },
        async close() {
            if (closed) return;
            closed = true;
            const pending = [...runs];
            for (const run of pending) supersede(run);
            await Promise.all(pending.map((run) => run.finished));
            if (root) rmSync(root, { recursive: true, force: true });
        },
    };
}
