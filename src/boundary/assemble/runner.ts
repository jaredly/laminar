// Runner for completed artifact inventories.
//
// Runs only inventories that carry a supported execution descriptor. It never guesses a command
// from a file name and rejects every non-runnable description with a useful diagnostic.
import { spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { BoundaryDiagnostic } from '../types.ts';
import { parseArtifactDescription, type ArtifactDescriptionV1 } from './artifact.ts';
import type { AssemblyDiagnostic, CompletedArtifact } from './assemble.ts';
import { isPathProblem, normalizeRelativePath } from './path.ts';

export type RunArtifactOptions = {
    /** Artifact root when passing a bare description rather than a CompletedArtifact. */
    readonly root?: string;
    /** Appended after the inventory's own execution args. */
    readonly args?: readonly string[];
    readonly environment?: NodeJS.ProcessEnv;
    readonly stdin?: string;
    /** Give the child this process's stdin, and capture the rest. For a caller that was piped to. */
    readonly inheritStdin?: boolean;
    readonly timeout?: number;
    /**
     * Connect the child's stdin, stdout and stderr to this process's streams instead of capturing
     * them. Interactive products (a terminal game) need the real terminal on both ends; the run
     * then reports only its status, with empty `stdout` and `stderr`.
     */
    readonly inheritStdio?: boolean;
};

export type ArtifactRunResult =
    | {
          readonly ok: true;
          readonly status: number | null;
          readonly signal: NodeJS.Signals | null;
          readonly stdout: string;
          readonly stderr: string;
          readonly command: string;
          readonly args: readonly string[];
          readonly cwd: string;
      }
    | { readonly ok: false; readonly diagnostics: readonly AssemblyDiagnostic[] };

const diag = (code: string, message: string): AssemblyDiagnostic => ({
    stage: 'build',
    code,
    message,
    related: [],
    help: [],
    category: 'validation',
});

const isCompleted = (value: unknown): value is CompletedArtifact =>
    typeof value === 'object' &&
    value !== null &&
    'description' in value &&
    'root' in value &&
    typeof (value as { root?: unknown }).root === 'string';

const withCategory = (diagnostics: readonly BoundaryDiagnostic[]): AssemblyDiagnostic[] =>
    diagnostics.map((entry) => ({ ...entry, category: 'validation' as const }));

/**
 * Validate and run an artifact. `artifact` may be a `CompletedArtifact` or a raw parsed/unknown
 * version-1 description (then `options.root` is required).
 *
 * @returns An `ArtifactRunResult`: on success
 *   `{ ok: true, status, signal, stdout, stderr, command, args, cwd }`, where `status` is the
 *   numeric exit code or `null` when a signal terminated the child, and `stdout`/`stderr` are
 *   captured UTF-8 strings (empty when `inheritStdio` is set, since the child writes to the
 *   inherited streams); or `{ ok: false, diagnostics }` with `assembly/*` validation/run
 *   diagnostics when the artifact is not runnable, its command or cwd is invalid, or the spawn
 *   fails. Validation and spawn failures are returned, not thrown.
 * @remarks `options.args` are appended after the inventory's execution args. In captured mode
 *   `options.stdin` is passed as the child's input (or `inheritStdin` gives it this process's) and `options.timeout` defaults to 120000 ms;
 *   with `inheritStdio` stdin/stdout/stderr are inherited from this process and there is no
 *   default timeout. `options.environment` replaces `process.env` for the child when set.
 */
export function runArtifact(
    artifact: CompletedArtifact | ArtifactDescriptionV1 | unknown,
    options: RunArtifactOptions = {},
): ArtifactRunResult {
    const descriptionValue = isCompleted(artifact) ? artifact.description : artifact;
    const root = isCompleted(artifact) ? artifact.root : options.root;
    if (!root)
        return {
            ok: false,
            diagnostics: [diag('assembly/run-root', 'A runner needs an artifact root')],
        };

    const parsed = parseArtifactDescription(descriptionValue);
    if (!parsed.ok) return { ok: false, diagnostics: withCategory(parsed.diagnostics) };
    const description = parsed.value;
    const execution = description.execution;
    if (!execution)
        return {
            ok: false,
            diagnostics: [
                diag(
                    'assembly/not-runnable',
                    `Artifact inventory (${description.kind}, state ${description.state}) has no execution descriptor; only built native executables are runnable`,
                ),
            ],
        };

    const commandEntry = description.files.find(
        (file) => file.path === execution.command && file.role === 'executable',
    );
    if (!commandEntry)
        return {
            ok: false,
            diagnostics: [
                diag(
                    'assembly/not-runnable',
                    `Execution command ${JSON.stringify(
                        execution.command,
                    )} does not name an inventoried executable`,
                ),
            ],
        };

    const rootPath = resolve(root);
    const commandPath = join(rootPath, execution.command);
    try {
        const stat = lstatSync(commandPath);
        if (!stat.isFile())
            return {
                ok: false,
                diagnostics: [
                    diag(
                        'assembly/run-command',
                        `Execution command ${JSON.stringify(execution.command)} is not a regular file`,
                    ),
                ],
            };
        if (process.platform !== 'win32' && (stat.mode & 0o111) === 0)
            return {
                ok: false,
                diagnostics: [
                    diag(
                        'assembly/run-command',
                        `Execution command ${JSON.stringify(execution.command)} is not executable`,
                    ),
                ],
            };
    } catch (error) {
        return {
            ok: false,
            diagnostics: [
                diag(
                    'assembly/run-command',
                    `Cannot inspect execution command ${JSON.stringify(
                        execution.command,
                    )}: ${(error as Error).message}`,
                ),
            ],
        };
    }

    const cwd = execution.cwd === '.' ? rootPath : join(rootPath, execution.cwd);
    const normalizedCwd = normalizeRelativePath(execution.cwd, { allowRoot: true });
    if (isPathProblem(normalizedCwd) || !cwd.startsWith(rootPath))
        return {
            ok: false,
            diagnostics: [
                diag(
                    'assembly/run-cwd',
                    `Execution cwd ${JSON.stringify(execution.cwd)} must stay inside the artifact`,
                ),
            ],
        };
    try {
        if (!lstatSync(cwd).isDirectory())
            return {
                ok: false,
                diagnostics: [
                    diag(
                        'assembly/run-cwd',
                        `Execution cwd ${JSON.stringify(execution.cwd)} is not a directory`,
                    ),
                ],
            };
    } catch {
        return {
            ok: false,
            diagnostics: [
                diag(
                    'assembly/run-cwd',
                    `Execution cwd ${JSON.stringify(execution.cwd)} does not exist in the artifact`,
                ),
            ],
        };
    }

    const args = [...execution.args, ...(options.args ?? [])];
    const result = options.inheritStdio
        ? spawnSync(commandPath, args, {
              cwd,
              env: options.environment ?? process.env,
              // An interactive run lasts as long as its user; no default deadline.
              ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
              stdio: 'inherit',
              shell: false,
          })
        : spawnSync(commandPath, args, {
              cwd,
              env: options.environment ?? process.env,
              encoding: 'utf8',
              timeout: options.timeout ?? 120000,
              ...(options.inheritStdin
                  ? { stdio: ['inherit', 'pipe', 'pipe'] as const }
                  : { input: options.stdin }),
              maxBuffer: 64 * 1024 * 1024,
              shell: false,
          });
    if (result.error)
        return {
            ok: false,
            diagnostics: [
                diag(
                    'assembly/run-failed',
                    `Cannot run ${JSON.stringify(execution.command)}: ${result.error.message}`,
                ),
            ],
        };
    // With an inherited stdio there is no captured output; with an encoding there is a string.
    const stdout = typeof result.stdout === 'string' ? result.stdout : '';
    const stderr = typeof result.stderr === 'string' ? result.stderr : '';
    return {
        ok: true,
        status: result.status,
        signal: result.signal,
        stdout,
        stderr,
        command: execution.command,
        args,
        cwd: execution.cwd,
    };
}
