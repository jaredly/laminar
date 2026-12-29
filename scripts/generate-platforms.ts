// Refresh the in-source mirrors that the example platform hosts import.
import { Glob } from 'bun';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { MODULES_DIRECTORY } from '../cli/distribution/install.ts';
import { LOCKFILE } from '../cli/distribution/manifest.ts';
import { isGeneratedPath } from '../src/boundary/assemble/path.ts';
import { CompileError } from '../src/core/errors.ts';
import { describeError } from '../src/describe-error.ts';
import { ItemCache, sessionOf } from '../src/item-cache.ts';
import {
    contractCheckTarget,
    emitProject,
    prepareProject,
    readLocalPlatformApplication,
    targetForProfile,
    writeInPlaceGeneratedSources,
} from '../src/platform-project.ts';
import { defaultPlatformId } from '../src/platform/manifest.ts';

const portablePath = (path: string) => path.split(sep).join('/');
const isInstalledPath = (path: string) => portablePath(path).split('/').includes(MODULES_DIRECTORY);

/** Process applications in path order, so a shared host module has a deterministic final mirror. */
export function generatePlatforms(root = join(import.meta.dir, '../examples/platforms')): number {
    const cwd = realpathSync(root);
    const files = new Glob('**/*.lm').scanSync({ cwd, onlyFiles: true });
    const session = sessionOf(new ItemCache());
    let generated = 0;
    let skipped = 0;
    let failed = 0;
    const skip = (label: string, reason: string) => {
        console.log(`Skipped ${label}: ${reason}`);
        skipped++;
    };
    const fail = (label: string, error: unknown) => {
        console.error(`Failed ${label}\n${describeError(error, label, (e) => e.format(label))}`);
        failed++;
    };
    for (const name of Array.from(files, portablePath).sort()) {
        if (isGeneratedPath(name) || isInstalledPath(name)) continue;
        try {
            const file = realpathSync(join(cwd, name));
            const text = readFileSync(file, 'utf8');
            const app = session
                .parse(text)
                .items.flatMap((item) => (item.kind === 'valid' ? [item.value] : []))
                .find((item) => item.type === 'app-header');
            if (!app) continue;
            if (app.path === defaultPlatformId) {
                skip(name, 'uses the bundled platform');
                continue;
            }
            if (existsSync(join(dirname(file), LOCKFILE))) {
                skip(name, 'uses a locked platform');
                continue;
            }
            const { packageRoot, configured } = readLocalPlatformApplication(
                { id: file, path: file, text },
                undefined,
                session.parse,
            );
            const packagePath = relative(cwd, packageRoot);
            if (
                isAbsolute(packagePath) ||
                packagePath.split(sep)[0] === '..' ||
                isInstalledPath(packagePath)
            ) {
                skip(name, 'uses a platform outside the authored examples');
                continue;
            }
            const profiles = configured.adapters.map((adapter) => adapter.profile).sort();
            if (!profiles.length) skip(name, 'the platform declares no adapters');
            for (const profile of profiles) {
                const label = `${name} (${profile})`;
                try {
                    const project = prepareProject({
                        file,
                        text,
                        sourceId: file,
                        target: targetForProfile(profile),
                        resolveTarget: contractCheckTarget,
                        typeErrors: 'strict',
                        session,
                    });
                    writeInPlaceGeneratedSources(project, emitProject(project));
                    console.log(`Generated ${label}`);
                    generated++;
                } catch (error) {
                    // Some examples are deliberately rejected during application checking.
                    if (
                        error instanceof CompileError &&
                        (error.stage === 'usage' ||
                            error.stage === 'parse' ||
                            error.stage === 'type')
                    )
                        skip(label, error.format(label));
                    else fail(label, error);
                }
            }
        } catch (error) {
            if (error instanceof CompileError && error.stage === 'parse')
                skip(name, error.format(name));
            else fail(name, error);
        }
    }
    console.log(`Generated ${generated}, skipped ${skipped}, failed ${failed}.`);
    return failed > 0 ? 1 : 0;
}

if (import.meta.main) process.exitCode = generatePlatforms();
