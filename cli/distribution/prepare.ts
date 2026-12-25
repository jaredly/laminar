// Preparing an application whether or not it is locked, for every command that builds one.
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { CompileError } from '@/src/frontend.ts';
import {
    prepareProject,
    type PlatformProjectRequest,
    type PreparedPlatformProject,
} from '@/src/platform-project.ts';
import { MODULES_DIRECTORY } from './install.ts';
import { LOCKFILE } from './manifest.ts';
import { explainDiagnostics, loadResolution, lockedRequest, withDistribution } from './resolve.ts';

/**
 * `prepareProject`, where a lockfile beside the application mounts the locked packages. The
 * installed tree is verified against the lock before anything is checked.
 */
export function prepareApplication(request: PlatformProjectRequest): PreparedPlatformProject {
    const directory = dirname(realpathSync(resolve(request.file)));
    const lockfile = join(directory, LOCKFILE);
    request.reads?.file(lockfile);
    if (!existsSync(lockfile)) return prepareProject(request);
    request.reads?.tree(join(directory, MODULES_DIRECTORY));
    const resolution = loadResolution(directory);
    try {
        const prepared = prepareProject(lockedRequest(resolution, request));
        return withDistribution(prepared, resolution);
    } catch (error) {
        throw error instanceof CompileError ? explainDiagnostics(error, resolution) : error;
    }
}
