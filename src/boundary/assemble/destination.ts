// An artifact is built in its destination directory, which holds a marker until the build
// completes. A marked directory is the remains of a build, so the next one may clear it; any
// other directory with contents is the user's and is never touched.
import {
    existsSync,
    lstatSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { ARTIFACT_FILE_NAME } from './artifact.ts';

/** Names the process building the directory. No artifact may contain a file of this name. */
export const INCOMPLETE_FILE_NAME = '.laminar-incomplete';

function isRunning(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code !== 'ESRCH';
    }
}

/** Why a build may not write to `destination`, if it may not. Changes nothing. */
export function destinationProblem(destination: string): string | undefined {
    try {
        if (!lstatSync(destination).isDirectory())
            return 'destination exists and is not a directory';
        const names = readdirSync(destination);
        if (names.length === 0) return undefined;
        if (!names.includes(INCOMPLETE_FILE_NAME)) return 'destination exists and is not empty';
        const pid = Number(readFileSync(join(destination, INCOMPLETE_FILE_NAME), 'utf8'));
        // This process assembles one artifact at a time, so its own marker is an earlier failure.
        if (pid !== process.pid && isRunning(pid))
            return `process ${pid} is building here; if it is not, delete the directory`;
        return undefined;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        return `cannot inspect destination: ${(error as Error).message}`;
    }
}

/** Mark `destination` as being built and remove whatever an earlier build left in it. */
export function claimDestination(destination: string): void {
    const problem = destinationProblem(destination);
    if (problem) throw Error(problem);
    mkdirSync(destination, { recursive: true });
    const marker = join(destination, INCOMPLETE_FILE_NAME);
    // `wx` lets only one of two builds starting on an empty directory have it.
    writeFileSync(marker, String(process.pid), { flag: existsSync(marker) ? 'w' : 'wx' });
    // The description goes first: a directory that is partly cleared must not claim to be whole.
    const names = readdirSync(destination).sort(
        (a, b) => Number(b === ARTIFACT_FILE_NAME) - Number(a === ARTIFACT_FILE_NAME),
    );
    for (const name of names)
        if (name !== INCOMPLETE_FILE_NAME)
            rmSync(join(destination, name), { recursive: true, force: true, maxRetries: 5 });
}

/** Remove the marker, once everything including the artifact description has been written. */
export function completeDestination(destination: string): void {
    rmSync(join(destination, INCOMPLETE_FILE_NAME));
}
