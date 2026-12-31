// Platforms built from other platforms: which packages a contract's `uses` brings in, what each
// file may import, and where every mistake is reported.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MemoryModuleHost } from '@/test/module-check.ts';
import { CompileError } from '@/src/core/errors.ts';
import type { Diagnostic } from '@/src/diagnostics.ts';
import type { SourceRegistry } from '@/src/sources.ts';
import { analyzeFileDocument } from '@/src/language-service/filesystem.ts';
import { documentSnapshot } from '@/src/language-service/documents.ts';
import { emitArtifact, prepareProject } from '@/src/platform-project.ts';
import { contractCheckTarget } from '@/src/platform-target.ts';
import { analyzePlatformProject, preparePlatformProject } from '@/src/platform/prepare.ts';
import { cNativeTarget } from '../boundary/helpers.ts';
import { boundNames } from './bound-names.ts';

type Files = Record<string, string>;

/** The entry wrapper of every platform here, linked into the application. */
const ENTRY = 'fn platformRun() { () }\n()\n';

/** A platform's two files; the inventory and the id default to what the contract needs. */
const platform = (
    directory: string,
    options: {
        id?: string;
        manifestId?: string;
        uses?: string;
        requires?: string;
        exposes: string;
        modules: string[];
        linkImports?: string[];
    },
): Files => {
    const id = options.id ?? `local:${directory.split('/').at(-1)}`;
    return {
        [`${directory}/platform.lm`]: `platform "${id}"\n${options.uses ? `uses {\n${options.uses}\n}\n` : ''}requires { ${options.requires ?? 'main :: () => Int'} }\nexposes [${options.exposes}]\n`,
        [`${directory}/platform.json`]: JSON.stringify({
            schemaVersion: 2,
            id: options.manifestId ?? id,
            modules: options.modules,
            entries: ['platformRun'],
            linkImports: options.linkImports,
            adapters: { 'c-native': { abiVersion: 2, assembly: { sources: ['host.c'] } } },
        }),
        [`${directory}/entry.lm`]: ENTRY,
        [`${directory}/host.c`]: '/* checked, never compiled */\n',
    };
};

const LOG =
    'type Log = []\nimpl Log {\n    effect Write\n    hosted line :: (String) ={!Write}> ()\n}\n';
/** `File` uses the private `Path`, and `Log`; `Extra` does not parse. */
const FS: Files = {
    ...platform('/fs', { exposes: 'File, Log', modules: ['File', 'Log', 'Path', 'Extra'] }),
    '/fs/File.lm':
        'import Log\nimport Path\ntype resource File\nimpl File {\n    hosted open :: (String) => mut File\n    hosted close :: (mut File) => ()\n    root :: () => Path\n    fn root() { {name: "/"} }\n}\n',
    '/fs/Log.lm': LOG,
    '/fs/Path.lm': 'type Path = {name: String}\n',
    '/fs/Extra.lm': 'type Extra = ((\n',
};
const NET: Files = {
    ...platform('/net', { exposes: 'Net, Log', modules: ['Net', 'Log'] }),
    '/net/Net.lm': 'type Net = []\nimpl Net {\n    hosted port :: () => Int\n}\n',
    '/net/Log.lm': LOG,
};
const FS_USES = '    fs: "../fs" [File, Log, Path]';
const NET_USES = '    net: "../net" [Net, Log]';
const SHOP = 'type Shop = []\nimpl Shop {\n    fn id(x) { x }\n}\n';

/** The composite at `/shop`, with `body` as its own module. */
const shop = (
    exposes = 'Shop',
    body = SHOP,
    uses = `${FS_USES}\n${NET_USES}`,
    more: Partial<Parameters<typeof platform>[1]> = {},
): Files => ({
    ...FS,
    ...NET,
    ...platform('/shop', { uses, exposes, modules: ['Shop'], ...more }),
    '/shop/Shop.lm': body,
});
const APP = 'app { pf: platform "../shop" }\n';
const MAIN = 'fn main() { 0 }\n';

function input(files: Files, app = MAIN, links: Record<string, string> = {}, aliases = {}) {
    const unit = (path: string) => ({ id: path, path, text: files[path]! });
    const text = `${APP}${app}\n`;
    return {
        root: { id: '/app/main.lm', path: '/app/main.lm', text: text + ENTRY },
        linkStart: text.length,
        contract: unit('/shop/platform.lm'),
        config: unit('/shop/platform.json'),
        host: new MemoryModuleHost(files, aliases),
        profile: 'c-native' as const,
        loadPackage(root: string) {
            const real = links[root] ?? root;
            if (files[`${real}/platform.lm`] === undefined) return undefined;
            return {
                contract: unit(`${real}/platform.lm`),
                config: unit(`${real}/platform.json`),
            };
        },
    };
}
const check = (...args: Parameters<typeof input>) => analyzePlatformProject(input(...args));

type Found = { code: string; in: string; at: string; message: string; related: string[] };
function describe(diagnostics: readonly Diagnostic[], sources: SourceRegistry): Found[] {
    const place = ({
        sourceId,
        span,
    }: {
        sourceId?: string;
        span: Diagnostic['related'][0]['span'];
    }) => {
        const { path, text } = sources.get(sourceId!);
        return { path, text: text.slice(span.start, span.end), start: span.start };
    };
    return diagnostics.map((d) => {
        const { path, text } = place(d.primary!);
        return {
            code: d.code,
            in: path,
            at: text,
            message: d.message,
            related: d.related.map((one) => {
                const { path, text, start } = place(one);
                return `${path}@${start}: ${text}`;
            }),
        };
    });
}
/** Every error of a check, by what the source says where it points. */
function failures(...args: Parameters<typeof input>): Found[] {
    try {
        check(...args);
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        return describe(error.diagnostics, error.sources!);
    }
    throw Error('expected the check to fail');
}
function failure(...args: Parameters<typeof input>): Found {
    const found = failures(...args);
    expect(found.map((one) => one.code)).toHaveLength(1);
    return found[0]!;
}
const loaded = (checked: ReturnType<typeof check>['checked']) =>
    [...checked.graph.units.keys()].filter((id) => id.startsWith('package/')).sort();

test('a composite loads its own and its listed modules, and no other', () => {
    const { checked, resolved } = check(shop());
    // Nothing imports any of these. `Extra`, which does not parse, is not listed.
    expect(loaded(checked)).toEqual([
        'package/local%3Afs/File.lm',
        'package/local%3Afs/Log.lm',
        'package/local%3Afs/Path.lm',
        'package/local%3Anet/Log.lm',
        'package/local%3Anet/Net.lm',
        'package/local%3Ashop/Shop.lm',
    ]);
    expect(resolved.packages.all.map((one) => one.id)).toEqual([
        'local:fs',
        'local:net',
        'local:shop',
    ]);
    expect(failures(shop('Shop', SHOP, '    fs: "../fs" [Extra]'))[0]!.in).toBe('/fs/Extra.lm');
});

test('modules of the same name in two packages stay apart', () => {
    const body =
        'import fs.Log as FsLog\nimport net.Log\ntype Shop = []\nimpl Shop {\n    both :: () ={!FsLog.Write, !Log.Write}> ()\n    fn both() {\n        FsLog.line("a")\n        Log.line("b")\n    }\n}\n';
    const { checked } = check(
        shop('Shop, fs.Log as FsLog, net.Log', body, undefined, {
            requires: 'main :: () ={!FsLog.Write, !Log.Write}> Int',
        }),
        'import pf.Shop\nimport pf.Log\nimport pf.FsLog\nmain :: () ={!FsLog.Write, !Log.Write}> Int\nfn main() {\n    Shop.both()\n    0\n}\n',
    );
    const lines = checked.hostedDeclarations.filter((one) => one.definition.includes('line'));
    expect(new Set(lines.map((one) => one.definition)).size).toBe(2);
    // The two effects are different ones, so the contract tells them apart too.
    expect(
        failure(
            shop('Shop, fs.Log as FsLog, net.Log', body, undefined, {
                requires: 'main :: () ={!Log.Write}> Int',
            }),
            'import pf.FsLog\nfn main() {\n    FsLog.line("a")\n    0\n}\n',
        ),
    ).toMatchObject({ in: '/app/main.lm' });
});

test('an import of a renamed module binds the exposed name unless it has its own', () => {
    const files = shop('fs.Log as FsLog, net.Net');
    const bound = (app: string) =>
        check(files, app).checked.graph.root.imports.flatMap(({ item, target }) =>
            item.compilerOnly ? [] : [[item.alias?.text ?? target.typeName, target.source.id]],
        );
    const log = 'package/local%3Afs/Log.lm';
    const quiet = 'fn quiet() { FsLog.line("a") }\n';
    // `main` itself may not write: the contract allows no effect.
    expect(bound(`import pf.FsLog\n${quiet}${MAIN}`)).toEqual([['FsLog', log]]);
    expect(bound(`import pf.FsLog as L\n${quiet.replace('FsLog', 'L')}${MAIN}`)).toEqual([
        ['L', log],
    ]);
    expect(bound(`import pf.Net\n${MAIN}`)).toEqual([['Net', 'package/local%3Anet/Net.lm']]);
    // The name in the declaring package is not one the application can use.
    expect(failure(files, `import pf.Log\n${MAIN}`)).toMatchObject({
        code: 'import-path',
        in: '/app/main.lm',
        message: 'Private platform module Log',
    });
    expect(failure(files, `import pf.FsLog\nfn f() { Log.line("a") }\n${MAIN}`).in).toBe(
        '/app/main.lm',
    );
});

test('contract signatures see own and exposed modules by their exposed names', () => {
    const signed = (exposes: string, type: string) =>
        shop(exposes, SHOP, undefined, { requires: `main :: (mut ~${type}) => Int` });
    const app = 'fn main(mut ~file) { 0 }\n';
    check(signed('fs.File', 'File'), app);
    check(signed('fs.File as Handle', 'Handle'), app);
    for (const files of [signed('Shop', 'File'), signed('fs.File as Handle', 'File')])
        expect(failure(files, app).message).toContain('File');
});

test('an application and its libraries cannot name what a composite uses', () => {
    const files = shop('fs.Log as FsLog', 'import fs.File\n' + SHOP);
    expect(failure(files, `import fs.File\n${MAIN}`)).toMatchObject({
        code: 'import-path',
        in: '/app/main.lm',
        message: 'Unknown package fs',
    });
    for (const [path, message] of [
        ['fs.File', 'Unknown package fs'],
        ['pf.Shop', 'Private platform module Shop'],
        ['../fs/File', 'Import escapes package: ../fs/File'],
    ])
        expect(
            failure(
                { ...files, '/app/Lib.lm': `import ${path}\ntype Lib = []\n` },
                `import ./Lib\n${MAIN}`,
            ),
        ).toMatchObject({ code: 'import-path', in: '/app/Lib.lm', at: 'i', message });
});

test('a platform module sees the aliases of its own package only', () => {
    for (const path of ['pf.Shop', 'other.Shop'])
        expect(failure(shop('Shop', `import ${path}\n${SHOP}`))).toMatchObject({
            code: 'import-path',
            in: '/shop/Shop.lm',
            message: `Unknown package ${path.split('.')[0]}`,
        });
    // `net` is an alias of `shop`, not of `fs`.
    const files = shop();
    files['/fs/Path.lm'] = `import net.Net\n${files['/fs/Path.lm']}`;
    expect(failure(files)).toMatchObject({ in: '/fs/Path.lm', message: 'Unknown package net' });
    // Paths do not reach another package either.
    expect(failure(shop('Shop', `import ../fs/File\n${SHOP}`))).toMatchObject({
        in: '/shop/Shop.lm',
        message: 'Import escapes package: ../fs/File',
    });
});

test('every unlisted module that is reached is reported at the entry that lacks it', () => {
    const uses = '    fs: "../fs" [File]\n    net: "../net" [Net]';
    const found = failures(shop('Shop', `import net.Log\n${SHOP}`, uses));
    expect(found).toMatchObject([
        {
            code: 'platform/unlisted-module',
            in: '/shop/platform.lm',
            at: 'net',
            message:
                '`Shop` imports `local:net/Log`, which `uses` does not list; add `Log` to `net`',
            related: ['/shop/Shop.lm@0: import'],
        },
        {
            code: 'platform/unlisted-module',
            in: '/shop/platform.lm',
            at: 'fs',
            message:
                '`local:fs/File` imports `local:fs/Log`, which `uses` does not list; add `Log` to `fs`',
            related: ['/fs/File.lm@0: import'],
        },
        {
            code: 'platform/unlisted-module',
            in: '/shop/platform.lm',
            at: 'fs',
            message:
                '`local:fs/File` imports `local:fs/Path`, which `uses` does not list; add `Path` to `fs`',
            related: ['/fs/File.lm@11: import'],
        },
    ]);
    // A module that its own package does not declare can never be listed.
    const files = shop();
    files['/fs/Path.lm'] = `import ./Hidden\n${files['/fs/Path.lm']}`;
    files['/fs/Hidden.lm'] = 'type Hidden = []\n';
    expect(failure(files)).toMatchObject({
        code: 'platform/unlisted-module',
        at: 'fs',
        message:
            '`local:fs/Path` imports `local:fs/Hidden`, which `uses` does not list; it is not in the module list of `local:fs`, so no platform can use it',
    });
});

test('a private module can be listed but not imported or exposed', () => {
    expect(failure(shop('Shop', `import fs.Path\n${SHOP}`))).toMatchObject({
        code: 'import-path',
        in: '/shop/Shop.lm',
        message: 'Private platform module Path',
    });
    expect(failure(shop('Shop, fs.Path'))).toMatchObject({
        code: 'platform/private-module',
        in: '/shop/platform.lm',
        at: 'Path',
    });
});

test('the names of uses and exposes must exist, be listed and not clash', () => {
    const cases: [Files, Partial<Found>][] = [
        [
            shop('Shop', SHOP, '    fs: "../fs" [File, Nope]'),
            { code: 'platform/unknown-module', at: 'Nope' },
        ],
        [shop('fs.Nope'), { code: 'platform/unknown-module', at: 'Nope' }],
        [shop('Shop, db.File'), { code: 'platform/unknown-alias', at: 'db' }],
        [
            shop('fs.File', SHOP, '    fs: "../fs" [Log]'),
            { code: 'platform/unlisted-module', at: 'File' },
        ],
        [shop('fs.Log, net.Log'), { code: 'platform/duplicate-binding', at: 'Log' }],
        [shop('fs.File as Shop'), { code: 'platform/duplicate-binding', at: 'Shop' }],
        [shop('net.Net as Log, fs.Log'), { code: 'platform/duplicate-binding', at: 'Log' }],
    ];
    for (const [files, expected] of cases)
        expect(failure(files)).toMatchObject({ ...expected, in: '/shop/platform.lm' });
    // The second of two clashing names is the one reported.
    const files = shop('fs.Log, net.Log');
    const first = files['/shop/platform.lm']!.lastIndexOf('fs.Log') + 'fs.'.length;
    expect(failure(files).related).toEqual([`/shop/platform.lm@${first}: Log`]);
});

test('a uses path must lead to a platform whose two files agree', () => {
    const using = (path: string) => shop('Shop', SHOP, `    fs: "${path}" [File, Log, Path]`);
    for (const path of ['/fs', 'fs', '../nowhere'])
        expect(failure(using(path))).toMatchObject({
            code: 'platform/package-path',
            in: '/shop/platform.lm',
            at: path,
        });
    expect(
        failure({
            ...using('../fs'),
            ...platform('/fs', {
                manifestId: 'local:other',
                exposes: 'File',
                modules: ['File'],
            }),
        }),
    ).toMatchObject({
        code: 'platform/contract-identity',
        in: '/shop/platform.lm',
        at: '../fs',
        message:
            'The platform at `../fs` is `local:fs` in platform.lm but `local:other` in platform.json',
    });
});

/** `/mid` re-exports `fs.Log`, and keeps to itself that it uses `File`. */
const MID: Files = {
    ...platform('/mid', {
        uses: FS_USES,
        exposes: 'Mid, fs.Log as FsLog',
        modules: ['Mid'],
    }),
    '/mid/Mid.lm':
        'import fs.File\nimport fs.Log\ntype linear opaque Mid = File\nimpl Mid {\n    open :: (String) => mut Mid\n    fn open(path) { Mid.(File.open(path)) }\n    close :: (mut Mid) => ()\n    fn close(mut mid) {\n        match mid { mut Mid.(file) -> File.close(file) }\n    }\n}\n',
};

test('packages must be distinct, separate and free of cycles', () => {
    const copy = { ...FS };
    for (const [path, text] of Object.entries(FS)) copy[path.replace('/fs/', '/copy/')] = text;
    const duplicate = failure({
        ...shop('Shop', SHOP, `${FS_USES}\n    copy: "../copy" [Log]`),
        ...copy,
    });
    expect(duplicate).toMatchObject({
        code: 'platform/duplicate-package',
        in: '/shop/platform.lm',
        at: '../copy',
        message: '`local:fs` is at two directories, /fs and /copy; a build can have only one',
    });
    expect(duplicate.related).toHaveLength(1);
    // The two uses may be written in different contracts.
    const across = failure({
        ...shop('Shop', SHOP, `    mid: "../mid" [Mid]\n    copy: "../copy" [Log]`),
        ...MID,
        ...copy,
    });
    expect(across.at).toBe('../copy');
    expect(across.related[0]).toStartWith('/mid/platform.lm@');

    const cyclic = shop('Shop', SHOP, '    mid: "../mid" [Mid]');
    Object.assign(
        cyclic,
        platform('/mid', { uses: '    shop: "../shop" [Shop]', exposes: '', modules: [] }),
    );
    expect(failure(cyclic)).toMatchObject({
        code: 'platform/package-cycle',
        in: '/mid/platform.lm',
        at: '../shop',
        message:
            'Platforms cannot use each other in a cycle: local:shop -> local:mid -> local:shop',
    });
    expect(failure(shop('Shop', SHOP, '    me: "./" [Shop]'))).toMatchObject({
        code: 'platform/package-cycle',
        at: './',
    });

    const nested: Files = {};
    for (const [path, text] of Object.entries(FS)) nested[path.replace('/fs/', '/shop/fs/')] = text;
    expect(failure({ ...shop('Shop', SHOP, '    fs: "./fs" [Log]'), ...nested })).toMatchObject({
        code: 'platform/nested-package',
        in: '/shop/platform.lm',
        at: './fs',
    });
});

test('a nested composite needs its own entry for each package below it', () => {
    const using = (uses: string, exposes = 'mid.Mid') => ({ ...shop(exposes, SHOP, uses), ...MID });
    // `Mid` leads to `fs`, which `shop` does not mention: the entry that led there is at fault.
    const found = failures(using('    mid: "../mid" [Mid]'));
    expect(found.map((one) => [one.at, one.message])).toEqual([
        [
            'mid',
            '`local:mid/Mid` imports `local:fs/File`, which `uses` does not list; add an entry for `local:fs` that lists `File`',
        ],
        // `mid` re-exports this one, so its own entry can list it.
        [
            'mid',
            '`local:fs/File` imports `local:fs/Log`, which `uses` does not list; add `FsLog` to `mid`',
        ],
        [
            'mid',
            '`local:fs/File` imports `local:fs/Path`, which `uses` does not list; add an entry for `local:fs` that lists `Path`',
        ],
    ]);
    expect(failure(using('    mid: "../mid" [Mid]\n    fs: "../fs" [File, Log]'))).toMatchObject({
        at: 'fs',
        message:
            '`local:fs/File` imports `local:fs/Path`, which `uses` does not list; add `Path` to `fs`',
    });
    check(using('    mid: "../mid" [Mid]\n    fs: "../fs" [File, Log, Path]'));
    // A module listed through the package that re-exports it is the same module.
    const { checked } = check(
        using('    mid: "../mid" [Mid, FsLog]\n    fs: "../fs" [File, Path]', 'mid.Mid, mid.FsLog'),
        `import pf.FsLog\nimport pf.Mid\n${MAIN}`,
    );
    expect(loaded(checked).filter((id) => id.endsWith('Log.lm'))).toEqual([
        'package/local%3Afs/Log.lm',
    ]);
    // An incomplete list in the nested contract is reported there.
    const lacking = using('    mid: "../mid" [Mid]\n    fs: "../fs" [File, Log, Path]');
    lacking['/mid/platform.lm'] = MID['/mid/platform.lm']!.replace('[File, Log, Path]', '[Log]');
    expect(failure(lacking)).toMatchObject({
        code: 'platform/unlisted-module',
        in: '/mid/platform.lm',
        at: 'fs',
        message: '`Mid` imports `local:fs/File`, which `uses` does not list; add `File` to `fs`',
    });
});

test('two routes to one package give one type', () => {
    const body =
        'import fs.File\nimport mid.Mid\ntype Shop = []\nimpl Shop {\n    close :: (mut Mid) => ()\n    fn close(mut mid) { Mid.close(mid) }\n    open :: () => mut Mid\n    fn open() { Mid.wrap(File.open("a")) }\n}\n';
    const files = {
        ...shop('Shop', body, `    mid: "../mid" [Mid]\n${FS_USES}`),
        ...MID,
    };
    files['/mid/Mid.lm'] = MID['/mid/Mid.lm']!.replace(
        '    close ::',
        '    wrap :: (mut File) => mut Mid\n    fn wrap(mut file) { Mid.(file) }\n    close ::',
    );
    check(files);
    const own = 'type resource File\nimpl File {\n    hosted open :: (String) => mut File\n}\n';
    files['/shop/Shop.lm'] = body.replace('fs.File', './File');
    files['/shop/File.lm'] = own;
    expect(failures(files).map((one) => one.in)).toContain('/shop/Shop.lm');
});

test('a link import may name a private own module, from the application root only', () => {
    const files = shop('fs.Log as FsLog', SHOP, undefined, {
        linkImports: ['Shop'],
    });
    const linked = (files: Files, app: string) =>
        analyzePlatformProject({ ...input(files, app), linkedModules: ['Shop'] });
    linked(files, `import pf.Shop\n${MAIN}`);
    expect(() =>
        linked(
            { ...files, '/app/Lib.lm': 'import pf.Shop\ntype Lib = []\n' },
            `import ./Lib\n${MAIN}`,
        ),
    ).toThrow('Private platform module Shop');
});

test('a module cannot leave its package through a symlink', () => {
    const files = shop();
    delete files['/fs/Path.lm'];
    files['/net/Path.lm'] = FS['/fs/Path.lm']!;
    expect(failure(files, MAIN, {}, { '/fs/Path.lm': '/net/Path.lm' })).toMatchObject({
        code: 'platform/import-path',
        in: '/shop/platform.lm',
        at: 'Path',
        message: 'Canonical import escapes package: Path',
    });
});

/** The host names of a composite's operations, by the identity of each operation. */
function bound(files: Files): Record<string, string> {
    const { spec } = preparePlatformProject({ ...input(files), target: cNativeTarget });
    return boundNames(spec.bindings);
}
const FS_BOUND = {
    'local:fs/File.open': 'fs_file_open',
    'local:fs/File.close': 'fs_file_close',
    'local:fs/Log.line': 'fs_log_line',
};
const NET_BOUND = {
    'local:net/Net.port': 'net_net_port',
    'local:net/Log.line': 'net_log_line',
};
const RING = 'type Shop = []\nimpl Shop {\n    hosted ring :: () => ()\n}\n';
const RING_BOUND = { 'local:shop/Shop.ring': 'shop_ring' };

test('a host implements exactly the hosted functions of own and listed modules', () => {
    const files = shop('Shop, fs.Log as FsLog', RING);
    const { operations, spec, runtimeAuthority } = preparePlatformProject({
        ...input(files),
        target: cNativeTarget,
    });
    // The declaring package owns an operation, whatever the platform calls its module.
    expect(operations.map((one) => one.ownerId).sort()).toEqual([
        'local:fs',
        'local:fs',
        'local:fs',
        'local:net',
        'local:net',
        'local:shop',
    ]);
    expect([spec.ownerId, runtimeAuthority.ownerId]).toEqual(['local:shop', 'local:shop']);
    expect(runtimeAuthority.dependencies).toEqual(['local:fs', 'local:net']);
    // The alias is in the name of a dependency's operation; the new name in `exposes` is not.
    const all = { ...RING_BOUND, ...FS_BOUND, ...NET_BOUND };
    expect(bound(files)).toEqual(all);
    // Nothing calls it, so listing it is all it takes.
    const extra = { '/fs/Extra.lm': 'type Extra = []\nimpl Extra { hosted shred :: () => () }\n' };
    expect(bound({ ...files, ...extra })).toEqual(all);
    const listed = `    fs: "../fs" [File, Log, Path, Extra]\n${NET_USES}`;
    expect(bound({ ...shop('Shop', RING, listed), ...extra })).toEqual({
        ...all,
        'local:fs/Extra.shred': 'fs_extra_shred',
    });
    // The program's own errors come first.
    expect(() => bound(shop('Shop', `import fs.Path\n${SHOP}`))).toThrow('Private platform');
});

test('a host name follows the spelling of the first `uses` entry that lists the module', () => {
    const names = (uses: string) => bound({ ...shop('Shop', SHOP, uses), ...MID });
    const FILE = {
        'local:fs/File.open': 'fs_file_open',
        'local:fs/File.close': 'fs_file_close',
    };
    // `mid` calls the module `FsLog`, so that is its name here; its own package calls it `Log`.
    const throughMid = '    mid: "../mid" [Mid, FsLog]';
    expect(names(`${throughMid}\n    fs: "../fs" [File, Path]`)).toEqual({
        ...FILE,
        'local:fs/Log.line': 'mid_fs_log_line',
    });
    // Two entries list one module, and it still has one name.
    const direct = '    fs: "../fs" [File, Path, Log]';
    expect(names(`${throughMid}\n${direct}`)['local:fs/Log.line']).toBe('mid_fs_log_line');
    expect(names(`${direct}\n${throughMid}`)).toEqual({
        ...FILE,
        'local:fs/Log.line': 'fs_log_line',
    });
    // Another alias is another name.
    expect(names(FS_USES.replace('fs:', 'disk:'))).toEqual({
        'local:fs/File.open': 'disk_file_open',
        'local:fs/File.close': 'disk_file_close',
        'local:fs/Log.line': 'disk_log_line',
    });
});

test('a clash with a dependency operation is reported at the alias to rename', () => {
    const clash = (files: Files): Found[] => {
        try {
            bound(files);
        } catch (error) {
            if (!(error instanceof CompileError)) throw error;
            return describe(error.diagnostics, error.sources!);
        }
        throw Error('expected a clash');
    };
    const at = { code: 'platform/foreign-name', in: '/shop/platform.lm' };
    // The platform's own `Fs.Log.line` and the dependency's `fs.Log.line`.
    const own = {
        ...shop('Shop', SHOP, FS_USES, { modules: ['Shop', 'Fs'] }),
        '/shop/Fs.lm':
            'type Fs = []\nimpl Fs {\n    type Log = []\n    impl Log {\n        hosted line :: () => ()\n    }\n}\n',
    };
    const [found, ...more] = clash(own);
    expect(more).toEqual([]);
    expect(found).toMatchObject({ ...at, at: 'fs' });
    expect(found!.message).toContain('have the same C name `fs_log_line`; rename the alias `fs`');
    expect(found!.message).toContain('`fs.Log.line`');
    expect(found!.message).toContain('`Fs.Log.line`');
    expect(found!.related).toHaveLength(1);
    expect(found!.related[0]).toStartWith('/shop/Fs.lm@');
    expect(
        bound({
            ...own,
            ...platform('/shop', {
                uses: FS_USES.replace('fs:', 'disk:'),
                exposes: 'Shop',
                modules: ['Shop', 'Fs'],
            }),
        }),
    ).toMatchObject({
        'local:shop/Fs.Log.line': 'fs_log_line',
        'local:fs/Log.line': 'disk_log_line',
    });

    // Two aliases that read the same once their case is gone.
    const two = shop('Shop', SHOP, `    aB: "../fs" [Log]\n    a_b: "../net" [Log]`);
    expect(clash(two)).toMatchObject([
        {
            ...at,
            at: 'a_b',
            message:
                '`aB.Log.line` and `a_b.Log.line` have the same C name `a_b_log_line`; rename the alias `a_b`',
        },
    ]);

    // An alias cannot separate the names of what it lists itself.
    const DbFoo = {
        ...shop('Shop', SHOP, '    fs: "../fs" [Db, DbFoo]'),
        ...platform('/fs', { exposes: 'Db, DbFoo', modules: ['Db', 'DbFoo'] }),
        '/fs/Db.lm': 'type Db = []\nimpl Db {\n    hosted fooBar :: () => ()\n}\n',
        '/fs/DbFoo.lm': 'type DbFoo = []\nimpl DbFoo {\n    hosted bar :: () => ()\n}\n',
    };
    const [inOne] = clash(DbFoo);
    expect(inOne).toMatchObject({ ...at, at: 'fs' });
    expect(inOne!.message).toEndWith('; list one of the modules under another alias');
    expect(
        bound({
            ...DbFoo,
            ...platform('/shop', {
                uses: '    fs: "../fs" [Db]\n    more: "../fs" [DbFoo]',
                exposes: 'Shop',
                modules: ['Shop'],
            }),
        }),
    ).toEqual({ 'local:fs/Db.fooBar': 'fs_db_foo_bar', 'local:fs/DbFoo.bar': 'more_db_foo_bar' });
});

test('a reserved name of a dependency operation is reported at the alias to rename', () => {
    // Generated C names start with `lm_`.
    const files = shop('Shop', SHOP, FS_USES.replace('fs:', 'lm:'));
    try {
        bound(files);
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        const found = describe(error.diagnostics, error.sources!);
        expect(found).toHaveLength(3);
        for (const one of found) {
            expect(one).toMatchObject({ code: 'platform/foreign-name', in: '/shop/platform.lm' });
            expect(one.at).toBe('lm');
            expect(one.message).toEndWith('which is reserved; rename the alias `lm`');
        }
        return;
    }
    throw Error('expected a reserved name');
});

function writeTree(root: string, files: Files) {
    for (const [path, text] of Object.entries(files)) {
        const file = join(root, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
    }
}

test('packages are found on disk by their real directories', () => {
    const root = mkdtempSync(join(tmpdir(), 'laminar-composition-'));
    const write = (files: Files) => writeTree(root, files);
    const file = join(root, 'app/main.lm');
    const request = (text = APP + MAIN) => ({
        file,
        text,
        sourceId: file,
        target: 'native',
        typeErrors: 'strict' as const,
        resolveTarget: contractCheckTarget,
    });
    const diagnose = (work: () => unknown) => {
        try {
            work();
        } catch (error) {
            if (!(error instanceof CompileError)) throw error;
            return describe(error.diagnostics, error.sources!);
        }
        throw Error('expected a refusal');
    };
    try {
        // One package by its own path and through a link: still one package.
        const uses = `    a: "../fs" [File, Log]\n    b: "../link" [Path]`;
        write(shop('Shop, a.File', SHOP, uses));
        write({ '/app/main.lm': APP + MAIN });
        symlinkSync('fs', join(root, 'link'));
        prepareProject(request());
        expect(
            diagnose(() => prepareProject(request(`${APP}import a.File\n${MAIN}`))),
        ).toMatchObject([{ message: 'Unknown package a' }]);
        // The editor finds the same packages.
        const uri = pathToFileURL(file).href;
        const document = documentSnapshot(uri, 1, `${APP}import pf.File\n${MAIN}`);
        expect(analyzeFileDocument(document, [], { workspaceRoot: root }).diagnostics).toEqual([]);

        // A real copy is a second package with the same id.
        rmSync(join(root, 'link'));
        cpSync(join(root, 'fs'), join(root, 'link'), { recursive: true });
        expect(diagnose(() => prepareProject(request()))).toMatchObject([
            { code: 'platform/duplicate-package', at: '../link' },
        ]);
        rmSync(join(root, 'link'), { recursive: true });
        expect(diagnose(() => prepareProject(request()))).toMatchObject([
            { code: 'platform/package-path', at: '../link' },
        ]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('`check` covers the adapter of a composite as it does any other', () => {
    const root = mkdtempSync(join(tmpdir(), 'laminar-composition-cli-'));
    const cli = (...args: string[]) =>
        spawnSync(process.execPath, [join(import.meta.dir, '../../cli/laminar.ts'), ...args], {
            encoding: 'utf8',
        });
    try {
        const write = (uses: string) => writeTree(root, shop('Shop, one.File', SHOP, uses));
        write('    one: "../fs" [File, Log, Path]');
        writeTree(root, { '/app/main.lm': APP + MAIN });
        const file = join(root, 'app/main.lm');
        expect(cli('check', file)).toMatchObject({ status: 0, stderr: '' });
        write('    one: "../fs" [File, Path]\n    lm: "../fs" [Log]');
        const { status, stderr } = cli('check', file);
        expect(status).toBe(1);
        expect(stderr).toContain('The C name of `lm.Log.line` is `lm_log_line`, which is reserved');
        write('    one: "../fs" [File, Log, Path]');
        rmSync(join(root, 'shop/host.c'));
        // Check is source-only; assembly preparation for emit/build still needs the host file.
        expect(cli('check', file)).toMatchObject({ status: 0, stderr: '' });
        const emit = () =>
            emitArtifact(
                prepareProject({
                    file,
                    text: APP + MAIN,
                    sourceId: file,
                    target: 'native',
                    typeErrors: 'strict',
                    resolveTarget: contractCheckTarget,
                }),
                { destination: join(root, 'emitted'), cache: { mode: 'disabled' } },
            );
        expect(emit).toThrow(/host\.c/);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}, 60_000);
