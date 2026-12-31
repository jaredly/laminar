import { afterEach, describe, expect, test } from 'bun:test';
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
    createFileContextResolver,
    FileContextResolver,
    type FileContextFilesystem,
} from '@/src/file-context.ts';
import { toModulePath } from '@/src/module-path.ts';

const nodeFilesystem: FileContextFilesystem = {
    exists: (path) => existsSync(path),
    read: (path) => readFileSync(path, 'utf8'),
    readdir: (path) => readdirSync(path),
    realpath: (path) => toModulePath(realpathSync(path)),
};

const canonical = (path: string) => toModulePath(realpathSync(path));

const temporary: string[] = [];
function workspace(): { root: string; write(path: string, text: string): string } {
    const root = mkdtempSync(join(tmpdir(), 'laminar-context-'));
    temporary.push(root);
    const write = (relative: string, text: string) => {
        const path = join(root, relative);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
        return path;
    };
    return { root, write };
}

function cleanTemporary() {
    for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
}

afterEach(cleanTemporary);

function writePlatform(
    workspaceRoot: { write(path: string, text: string): string },
    directory = 'platform',
    options: { modules?: readonly string[]; entries?: readonly string[] } = {},
) {
    const modules = options.modules ?? ['Support'];
    workspaceRoot.write(
        `${directory}/platform.lm`,
        `platform "local:test"
requires {}
exposes [${modules.join(', ')}]
`,
    );
    workspaceRoot.write(
        `${directory}/platform.json`,
        JSON.stringify({
            schemaVersion: 2,
            id: 'local:test',
            modules,
            entries: options.entries ?? [],
            adapters: { 'c-native': { abiVersion: 1 } },
        }),
    );
    for (const module of modules) {
        const path = module.replace(/\./g, '/');
        workspaceRoot.write(`${directory}/${path}.lm`, `type ${module.split('.').at(-1)} = {}\n`);
    }
}

function applicationSource(platformPath: string, imports: readonly string[] = []) {
    return `app { pf: platform ${JSON.stringify(platformPath)} }
${imports.map((path) => `import ${path}\n`).join('')}
fn main() { () }
`;
}

describe('file context discovery', () => {
    test('classifies platform package contracts, entries and modules from the nearest package', () => {
        const project = workspace();
        writePlatform(project, 'platform', {
            modules: ['Support', 'Helper'],
            entries: ['run'],
        });
        project.write('platform/entry.lm', 'fn run() { () }\n');
        project.write('platform/Extra.lm', 'type Extra = {}\n');
        project.write('platform/nested/Deep.lm', 'type Deep = {}\n');
        const resolver = createFileContextResolver({
            filesystem: nodeFilesystem,
            workspaceRoot: project.root,
        });

        expect(resolver.resolve('platform/platform.lm')).toEqual({
            kind: 'platform-package',
            path: canonical(join(project.root, 'platform/platform.lm')),
            packageRoot: canonical(join(project.root, 'platform')),
            role: 'contract',
        });
        expect(resolver.resolve('platform/entry.lm')).toEqual({
            kind: 'platform-package',
            path: canonical(join(project.root, 'platform/entry.lm')),
            packageRoot: canonical(join(project.root, 'platform')),
            role: 'entry',
        });
        expect(resolver.resolve('platform/Helper.lm')).toEqual({
            kind: 'platform-package',
            path: canonical(join(project.root, 'platform/Helper.lm')),
            packageRoot: canonical(join(project.root, 'platform')),
            role: 'module',
            module: 'Helper',
            listed: true,
        });
        expect(resolver.resolve('platform/Extra.lm')).toEqual({
            kind: 'platform-package',
            path: canonical(join(project.root, 'platform/Extra.lm')),
            packageRoot: canonical(join(project.root, 'platform')),
            role: 'module',
            module: 'Extra',
            listed: false,
        });
        expect(resolver.resolve('platform/nested/Deep.lm')).toMatchObject({
            kind: 'platform-package',
            role: 'module',
            module: 'nested/Deep',
            listed: false,
        });
    });

    test('prefers explicit application and app-header roots over package layout', () => {
        const project = workspace();
        writePlatform(project);
        const app = project.write(
            'apps/main.lm',
            applicationSource('../platform', ['../libs/Shared']),
        );
        const helper = project.write('libs/Shared.lm', 'type Shared = {}\n');
        const platformHelper = project.write('platform/Support.lm', 'type Support = {}\n');
        const resolver = createFileContextResolver({
            filesystem: nodeFilesystem,
            workspaceRoot: project.root,
        });

        expect(resolver.resolve(app)).toEqual({
            kind: 'application',
            path: canonical(app),
            platform: '../platform',
            platformPackage: canonical(join(project.root, 'platform')),
        });
        // Platform files stay package files even when named as a standalone application.
        expect(resolver.resolve(platformHelper)).toMatchObject({
            kind: 'platform-package',
            role: 'module',
            module: 'Support',
            listed: true,
        });
        // An explicit application pins a module that is otherwise owned by nobody.
        expect(resolver.resolve(helper, app)).toEqual({
            kind: 'application',
            path: canonical(app),
            platform: '../platform',
            platformPackage: canonical(join(project.root, 'platform')),
        });
    });

    test('finds a nested application submodule and reports multiple owning applications deterministically', () => {
        const project = workspace();
        writePlatform(project);
        const appA = project.write(
            'apps/a/main.lm',
            applicationSource('../../platform', ['./libs/Deep']),
        );
        project.write('apps/a/libs/Deep.lm', 'type Deep = {}\n');
        const shared = project.write('shared/Shared.lm', 'type Shared = {}\n');
        const ownerA = project.write(
            'apps/a.lm',
            applicationSource('../platform', ['shared/Shared']),
        );
        const ownerZ = project.write(
            'apps/z.lm',
            applicationSource('../platform', ['shared/Shared']),
        );
        const resolver = createFileContextResolver({
            filesystem: nodeFilesystem,
            workspaceRoot: project.root,
            sourceRoot: project.root,
        });

        expect(resolver.resolve(join(project.root, 'apps/a/libs/Deep.lm'))).toEqual({
            kind: 'module',
            path: canonical(join(project.root, 'apps/a/libs/Deep.lm')),
            applications: [canonical(appA)],
        });
        const owners = [canonical(ownerA), canonical(ownerZ)].sort();
        expect(resolver.resolve(shared)).toEqual({
            kind: 'module',
            path: canonical(shared),
            applications: owners,
        });
        // Resolving again and from a fresh resolver gives the same deterministic result.
        expect(resolver.resolve(shared)).toEqual({
            kind: 'module',
            path: canonical(shared),
            applications: owners,
        });
        expect(
            createFileContextResolver({
                filesystem: nodeFilesystem,
                workspaceRoot: project.root,
                sourceRoot: project.root,
            }).resolve(shared),
        ).toEqual({ kind: 'module', path: canonical(shared), applications: owners });
    });

    test('uses canonical paths through symlinked workspaces and files', () => {
        const project = workspace();
        writePlatform(project, 'real/platform');
        project.write('real/platform/Helper.lm', 'type Helper = {}\n');
        const linked = join(project.root, 'linked');
        try {
            symlinkSync(join(project.root, 'real'), linked, 'junction');
        } catch {
            // Directory symlinks may be unavailable on restricted Windows hosts.
            return;
        }
        const resolver = createFileContextResolver({
            filesystem: nodeFilesystem,
            workspaceRoot: linked,
        });
        expect(resolver.resolve(join(linked, 'platform/Helper.lm'))).toEqual({
            kind: 'platform-package',
            path: canonical(join(project.root, 'real/platform/Helper.lm')),
            packageRoot: canonical(join(project.root, 'real/platform')),
            role: 'module',
            module: 'Helper',
            listed: false,
        });
    });

    test('honors overlays for open app headers and package contracts/manifests', () => {
        const project = workspace();
        writePlatform(project);
        const draft = project.write('draft.lm', 'fn main() { () }\n');
        project.write(
            'pack/platform.json',
            JSON.stringify({
                schemaVersion: 2,
                id: 'local:other',
                modules: ['Other'],
                entries: [],
                adapters: {},
            }),
        );
        const helper = project.write('pack/Helper.lm', 'type Helper = {}\n');
        const resolver = createFileContextResolver({
            filesystem: nodeFilesystem,
            workspaceRoot: project.root,
            overlay: new Map([[draft, 'fn pending() { () }\n']]),
        });

        expect(resolver.resolve(draft)).toEqual({
            kind: 'module',
            path: canonical(draft),
            applications: [],
        });
        expect(resolver.resolve(helper)).toEqual({
            kind: 'module',
            path: canonical(helper),
            applications: [],
        });

        // Opening the app header makes the document an application root.
        resolver.setOverlay(new Map([[draft, applicationSource('./platform')]]));
        expect(resolver.resolve(draft)).toEqual({
            kind: 'application',
            path: canonical(draft),
            platform: './platform',
            platformPackage: canonical(join(project.root, 'platform')),
        });

        // Opening a contract file turns the directory into a package; opening its manifest
        // selects whether the module is in the declared inventory.
        resolver.setOverlay(
            new Map([
                [
                    join(project.root, 'pack/platform.lm'),
                    'platform "local:other"\nrequires {}\nexposes [Other]\n',
                ],
                [
                    join(project.root, 'pack/platform.json'),
                    JSON.stringify({
                        schemaVersion: 2,
                        id: 'local:other',
                        modules: ['Other'],
                        entries: [],
                        adapters: {},
                    }),
                ],
            ]),
        );
        expect(resolver.resolve(helper)).toMatchObject({
            kind: 'platform-package',
            role: 'module',
            module: 'Helper',
            listed: false,
        });
        resolver.setOverlay(
            new Map([
                [
                    join(project.root, 'pack/platform.lm'),
                    'platform "local:other"\nrequires {}\nexposes [Other]\n',
                ],
                [
                    join(project.root, 'pack/platform.json'),
                    JSON.stringify({
                        schemaVersion: 2,
                        id: 'local:other',
                        modules: ['Other', 'Helper'],
                        entries: [],
                        adapters: {},
                    }),
                ],
            ]),
        );
        expect(resolver.resolve(helper)).toMatchObject({
            kind: 'platform-package',
            role: 'module',
            module: 'Helper',
            listed: true,
        });
    });

    test('does not discover applications or packages above the workspace root', () => {
        const project = workspace();
        // An app above the workspace root imports a workspace module via the default platform.
        project.write(
            'parent-app.lm',
            `app { pf: platform "laminar:default" }
import ./workspace/Shared
fn main() { () }
`,
        );
        // A platform package above the workspace root must not classify workspace files.
        project.write('platform.lm', 'platform "local:above"\nrequires {}\nexposes [Support]\n');
        project.write(
            'platform.json',
            JSON.stringify({
                schemaVersion: 2,
                id: 'local:above',
                modules: ['Support'],
                entries: [],
                adapters: { 'c-native': { abiVersion: 1 } },
            }),
        );
        const shared = project.write('workspace/Shared.lm', 'type Shared = {}\n');
        const inside = project.write('workspace/lib/Thing.lm', 'type Thing = {}\n');
        const resolver = createFileContextResolver({
            filesystem: nodeFilesystem,
            workspaceRoot: join(project.root, 'workspace'),
        });

        expect(resolver.resolve(shared)).toEqual({
            kind: 'module',
            path: canonical(shared),
            applications: [],
        });
        expect(resolver.resolve(inside)).toEqual({
            kind: 'module',
            path: canonical(inside),
            applications: [],
        });
    });

    test('resolves app-local files without scanning the workspace and caches the workspace index', () => {
        const project = workspace();
        writePlatform(project);
        project.write('unrelated/app.lm', applicationSource('../platform'));
        project.write('shared/Shared.lm', 'type Shared = {}\n');
        const deepApp = project.write(
            'apps/main.lm',
            applicationSource('../platform', ['./libs/Deep']),
        );
        project.write('apps/libs/Deep.lm', 'type Deep = {}\n');
        const ownerA = project.write(
            'owners/a.lm',
            applicationSource('../platform', ['shared/Shared']),
        );
        const ownerB = project.write(
            'owners/b.lm',
            applicationSource('../platform', ['shared/Shared']),
        );
        const shared = join(project.root, 'shared/Shared.lm');
        const normalizedReads: string[] = [];
        const listed: string[] = [];
        const filesystem: FileContextFilesystem = {
            ...nodeFilesystem,
            read: (path) => {
                normalizedReads.push(toModulePath(path));
                return nodeFilesystem.read(path);
            },
            readdir: (path) => {
                listed.push(toModulePath(path));
                return nodeFilesystem.readdir(path);
            },
        };
        const resolver = new FileContextResolver({
            filesystem,
            workspaceRoot: project.root,
            sourceRoot: project.root,
        });

        expect(resolver.resolve(join(project.root, 'apps/libs/Deep.lm'))).toEqual({
            kind: 'module',
            path: canonical(join(project.root, 'apps/libs/Deep.lm')),
            applications: [canonical(deepApp)],
        });
        expect(listed.some((path) => path.includes('/unrelated'))).toBe(false);
        expect(normalizedReads.some((path) => path.endsWith('/unrelated/app.lm'))).toBe(false);

        const owners = [canonical(ownerA), canonical(ownerB)].sort();
        expect(resolver.resolve(shared)).toEqual({
            kind: 'module',
            path: canonical(shared),
            applications: owners,
        });
        const appReads = () =>
            normalizedReads.filter(
                (path) => path.endsWith('/owners/a.lm') || path.endsWith('/owners/b.lm'),
            ).length;
        const before = appReads();
        expect(resolver.resolve(shared)).toEqual({
            kind: 'module',
            path: canonical(shared),
            applications: owners,
        });
        expect(appReads()).toBe(before);
    });
});
