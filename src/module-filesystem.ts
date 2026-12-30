// Node-only host; never imported by the platform-neutral front end.
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { parse, resolve, join, sep } from 'node:path';
import type { ImportRequest, ModuleHost } from './modules.ts';
import { importFilename, ModuleHostError } from './module-path.ts';

/** Directory access is injectable so exact-case behavior can be tested on any filesystem. */
export type ModuleFilesystem = {
    readdir(path: string): readonly string[];
    realpath(path: string): string;
    readFile(path: string): string;
};
const filesystem: ModuleFilesystem = {
    readdir: readdirSync,
    realpath: realpathSync,
    readFile: (path) => readFileSync(path, 'utf8'),
};

/** Filesystem paths enter the compiler's module graph using portable separators. */
export const modulePathFromFilesystem = (path: string): string =>
    sep === '/' ? path : path.split(sep).join('/');

export function createFilesystemModuleHost(fs: ModuleFilesystem = filesystem): ModuleHost {
    return {
        load({ path, importer, sourceRoot }: ImportRequest) {
            const filename = resolve(importFilename(path, importer.path, sourceRoot));
            let checked = parse(filename).root;
            try {
                for (const component of filename.slice(checked.length).split(sep)) {
                    const entries = fs.readdir(checked);
                    if (!entries.includes(component)) {
                        const actual = entries.find(
                            (e) => e.toLowerCase() === component.toLowerCase(),
                        );
                        if (actual)
                            throw new ModuleHostError(
                                'import-case',
                                `Import component "${component}" has actual spelling "${actual}"`,
                            );
                        throw new ModuleHostError(
                            'import-not-found',
                            `Cannot find module ${filename}`,
                        );
                    }
                    checked = join(checked, component);
                }
                const canonical = fs.realpath(checked);
                return {
                    id: canonical,
                    path: modulePathFromFilesystem(canonical),
                    text: fs.readFile(canonical),
                };
            } catch (e) {
                if (e instanceof ModuleHostError) throw e;
                throw new ModuleHostError(
                    'import-not-found',
                    `Cannot load module ${filename}: ${(e as Error).message}`,
                );
            }
        },
    };
}
