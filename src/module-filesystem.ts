// Node-only host; never imported by the platform-neutral front end.
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { parse, resolve, join } from 'node:path';
import type { ImportRequest, ModuleHost } from './modules.ts';
import { importFilename, ModuleHostError, toModulePath } from './module-path.ts';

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

export function createFilesystemModuleHost(fs: ModuleFilesystem = filesystem): ModuleHost {
    return {
        load({ path, importer, sourceRoot }: ImportRequest) {
            const filename = resolve(importFilename(path, importer.path, sourceRoot));
            let checked = parse(filename).root;
            try {
                const components = filename.slice(checked.length).split(/[\\/]/).filter(Boolean);
                for (const component of components) {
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
                            `Cannot find module ${toModulePath(filename)}`,
                        );
                    }
                    checked = join(checked, component);
                }
                const canonical = toModulePath(fs.realpath(checked));
                return { id: canonical, path: canonical, text: fs.readFile(canonical) };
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
