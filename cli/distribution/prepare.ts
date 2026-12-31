// Preparing an application whether or not it is locked, for every command that builds one.
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { CompileError } from '@/src/frontend.ts';
import {
    checkProject,
    prepareProject,
    type CheckedPlatformProject,
    type PlatformProjectRequest,
    type PreparedPlatformProject,
} from '@/src/platform-project.ts';
import { MODULES_DIRECTORY } from './install.ts';
import { LOCKFILE } from './manifest.ts';
import {
    explainDiagnostics,
    loadResolution,
    lockedRequest,
    withDistribution,
    type Resolution,
} from './resolve.ts';

/** Run `prepare` with a lockfile beside the application, verifying the installed tree first. */
function withLockedApplication<T>(
    request: PlatformProjectRequest,
    prepare: (request: PlatformProjectRequest) => T,
    finish?: (prepared: T, resolution: Resolution) => T,
): T {
    const directory = dirname(realpathSync(resolve(request.file)));
    const lockfile = join(directory, LOCKFILE);
    request.reads?.file(lockfile);
    if (!existsSync(lockfile)) return prepare(request);
    request.reads?.tree(join(directory, MODULES_DIRECTORY));
    const resolution = loadResolution(directory);
    try {
        const prepared = prepare(lockedRequest(resolution, request));
        return finish ? finish(prepared, resolution) : prepared;
    } catch (error) {
        throw error instanceof CompileError ? explainDiagnostics(error, resolution) : error;
    }
}

/**
 * `prepareProject`, where a lockfile beside the application mounts the locked packages. The
 * installed tree is verified against the lock before anything is checked.
 */
export function prepareApplication(request: PlatformProjectRequest): PreparedPlatformProject {
    return withLockedApplication(request, prepareProject, withDistribution);
}

/**
 * `checkProject`, preserving lockfile verification and locked package mounting without deriving
 * assembly host files.
 */
export function checkApplication(request: PlatformProjectRequest): CheckedPlatformProject {
    return withLockedApplication(request, checkProject);
}
