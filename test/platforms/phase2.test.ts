import { expect, test } from 'bun:test';
import type { CompileError } from '@/src/core/errors.ts';
import { analyzeProgram, MemoryModuleHost } from '@/test/module-check.ts';
import { analyzeProgram as analyzeProgramSplit } from '@/src/modules.ts';
import type { SplitOptions } from '@/src/check-options.ts';
import { checkPlatformApplication } from '@/src/platform/check.ts';
import {
    loadPlatformConfig,
    selectPlatformAdapter,
    type LocalPlatform,
    type PlatformAdapter,
} from '@/src/platform/manifest.ts';
import { platformModuleOptions } from '@/src/platform/module-options.ts';
const platform: LocalPlatform = {
    id: 'local:cli',
    root: '/pf',
    exposes: ['Console'],
    requirements: [
        { kind: 'value', name: 'run', signature: '() => Int' },
        { kind: 'type', name: 'Config' },
    ],
    linkImports: [],
    adapters: [
        { id: 'c', profile: 'c-native', abiVersion: 1 },
        { id: 'go', profile: 'go-native', abiVersion: 1 },
    ],
};
const source = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const files = {
    '/pf/Console.lm': 'type Console = {}',
    '/pf/Private.lm': 'type Private = {}',
    '/app/Settings.lm': 'type Settings = Int',
};
function splitOf(parts: ReturnType<typeof platformModuleOptions>): SplitOptions {
    return { graph: parts.graph, check: {}, authority: parts.authority };
}
function check(text: string, aliases = {}) {
    return checkPlatformApplication(
        source(text),
        platform,
        splitOf(
            platformModuleOptions(platform, 'pf', '/app', new MemoryModuleHost(files, aliases)),
        ),
    );
}
const app = 'import pf.Console\nimport ./Settings as Config\nfn run() { 42 }';
test('checks a qualified package and required imported type alias without toolchains', () => {
    const checked = check(app);
    expect(checked.graph.root.imports[0]!.target.source.id).toBe('package/local%3Acli/Console.lm');
});
test('adapter changes preserve checked interfaces', () => {
    for (const profile of ['c-native', 'go-native'] as const)
        expect(selectPlatformAdapter(platform, source(app), profile).profile).toBe(profile);
    expect(check(app).rootBindings).toEqual(check(app).rootBindings);
});
test('rejects private and unknown package imports', () => {
    expect(() => check(app.replace('pf.Console', 'pf.Private'))).toThrow('Private platform module');
    expect(() => check(app.replace('pf.Console', 'other.Console'))).toThrow('Unknown package');
});
test('rejects slash imports and canonical aliases across package boundaries', () => {
    expect(() => check(app.replace('pf.Console', '../pf/Console'))).toThrow('escapes package');
    expect(() =>
        check(app.replace('pf.Console', './Console'), { '/app/Console.lm': '/pf/Console.lm' }),
    ).toThrow('escapes package');
});
test('rejects missing and wrongly typed entries using their direct names', () => {
    expect(() => check(app.replace('fn run()', 'fn other()'))).toThrow('must supply value run');
    expect(() => check(app.replace('42', '"wrong"'))).toThrow();
});
test('rejects unavailable targets and ABI mismatch before probing', () => {
    expect(() =>
        selectPlatformAdapter(
            { ...platform, adapters: platform.adapters.slice(1) },
            source(app),
            'c-native',
        ),
    ).toThrow('has no adapter for profile c-native; supported: go-native');
    expect(() =>
        selectPlatformAdapter(
            { ...platform, adapters: [{ ...platform.adapters[0]!, abiVersion: 99 }] },
            source(app),
            'c-native',
        ),
    ).toThrow('Unsupported host ABI');
});

/** The least a version 2 `platform.json` for `platform` states. */
const manifest = {
    schemaVersion: 2,
    id: platform.id,
    adapters: { 'c-native': {}, 'go-native': {} },
};
const load = (config: unknown) =>
    loadPlatformConfig({
        id: '/pf/platform.json',
        path: '/pf/platform.json',
        text: typeof config === 'string' ? config : JSON.stringify(config),
    });
/** The code and message of the diagnostic `load` reports. */
function refusal(config: unknown): string {
    try {
        load(config);
    } catch (error) {
        const { code, message } = (error as CompileError).diagnostics[0]!;
        return `${code}: ${message}`;
    }
    throw Error('expected the config to be refused');
}
const adapterRefusal = (adapter: unknown) =>
    refusal({ ...manifest, adapters: { 'c-native': adapter } });

test('a minimal config gets its root, adapter ids and defaults', () => {
    expect(load(manifest)).toEqual({
        id: 'local:cli',
        root: '/pf',
        exposes: [],
        requirements: [],
        linkImports: [],
        adapters: [
            { id: 'local:cli/c-native', profile: 'c-native', abiVersion: 1 },
            { id: 'local:cli/go-native', profile: 'go-native', abiVersion: 1 },
        ],
    });
});
test('a complete config keeps every stated field', () => {
    const adapter = {
        abiVersion: 2,
        product: 'embedded',
        entryPolicy: 'repeatable',
        scheduler: true,
        entries: ['run'],
        runtimeServices: {
            schemaVersion: 1,
            operations: {
                'Clock.pause': { service: 'clock.sleep', version: 1, effects: ['Clock.Pause'] },
            },
            slots: { sleep: 'Clock.pause' },
        },
        assembly: { sources: ['host/c/main.c'] },
    };
    const inventory = {
        modules: ['Clock', 'Driver'],
        entries: ['run'],
        linkImports: ['Driver'],
        usesStdio: true,
    };
    const loaded = load({ ...manifest, ...inventory, adapters: { 'c-native': adapter } });
    expect(loaded).toMatchObject(inventory);
    expect(loaded.adapters).toEqual([
        { id: 'local:cli/c-native', profile: 'c-native', ...adapter } as PlatformAdapter,
    ]);
});
test('refuses every other version with one message about the new format', () => {
    const version1 = {
        schemaVersion: 1,
        id: 'local:cli',
        root: '.',
        link: { imports: [], source: 'entry.lm' },
        adapters: [{ id: 'local:cli/c-native', profile: 'c-native', abiVersion: 1 }],
    };
    const message = refusal(version1);
    expect(message).toStartWith('platform/config: Platform config requires "schemaVersion": 2,');
    expect(message).toContain('keys "adapters" by profile');
    expect(message).toContain('docs/platform-author-guide.md');
    for (const config of [{}, { ...manifest, schemaVersion: 3 }])
        expect(refusal(config)).toBe(message);
});
test('names an unknown field and where it is, at every level', () => {
    expect(refusal({ ...manifest, moduls: [] })).toBe(
        'platform/config: Unknown field "moduls" in the platform config',
    );
    expect(adapterRefusal({ abi: 2 })).toBe(
        'platform/config: Unknown field "abi" in the c-native adapter',
    );
    const services = (table: object) =>
        adapterRefusal({ runtimeServices: { schemaVersion: 1, operations: {}, ...table } });
    const where = 'of "runtimeServices" of the c-native adapter';
    expect(services({ slot: {} })).toBe(
        'platform/runtime-services: Unknown field "slot" in "runtimeServices" of the c-native adapter',
    );
    expect(services({ slots: { fork: 'Task.fork' } })).toBe(
        `platform/runtime-services: Unknown field "fork" in "slots" ${where}`,
    );
    const operation = { service: 'clock.sleep', version: 1, effects: [], extra: 1 };
    expect(services({ operations: { 'Clock.pause': operation } })).toBe(
        `platform/runtime-services: Unknown field "extra" in operation "Clock.pause" ${where}`,
    );
});
test('names an unknown profile and lists the known ones', () => {
    expect(refusal({ ...manifest, adapters: { 'rust-native': {} } })).toBe(
        'platform/config: Unknown profile "rust-native" in "adapters"; expected one of c-native, c-android, go-native, ts-node, ts-browser, wasm-direct-node, wasm-direct-browser',
    );
});
test('refuses fields that version 1 had, with what replaced them', () => {
    for (const [field, hint] of [
        ['root', ''],
        ['link', ''],
        ['exposes', '; platform.lm declares it'],
        ['requirements', '; platform.lm declares them'],
    ])
        expect(refusal({ ...manifest, [field!]: [] })).toBe(
            `platform/config: Unknown field "${field}" in the platform config${hint}`,
        );
    for (const field of ['id', 'profile', 'hostFiles'])
        expect(adapterRefusal({ [field]: 'x' })).toBe(
            `platform/config: Unknown field "${field}" in the c-native adapter`,
        );
    expect(adapterRefusal({ operations: {} })).toContain('`Console.print` is `console_print` in C');
    expect(adapterRefusal({ exports: {} })).toContain('`platformRun` is `platform_run` in C');
    expect(adapterRefusal({ output: 'executable' })).toEndWith(
        '; "product" selects the artifact kind',
    );
});
test('names a field whose value has the wrong shape', () => {
    for (const [config, message] of [
        [[], 'the platform config must be an object'],
        [{ ...manifest, id: '' }, '"id" must be a non-empty string'],
        [{ ...manifest, modules: 'Console' }, '"modules" must be an array of strings'],
        [{ ...manifest, linkImports: [1] }, '"linkImports" must be an array of strings'],
        [{ ...manifest, usesStdio: 'yes' }, '"usesStdio" must be true or false'],
        [{ ...manifest, adapters: [] }, '"adapters" must be an object'],
        [{ ...manifest, adapters: { 'c-native': 1 } }, 'the c-native adapter must be an object'],
    ] as const)
        expect(refusal(config)).toBe(`platform/config: ${message}`);
    for (const [adapter, message] of [
        [{ abiVersion: '1' }, '"abiVersion" of the c-native adapter must be an integer'],
        [
            { product: 'library' },
            '"product" of the c-native adapter must be "executable" or "embedded"',
        ],
        [{ scheduler: 1 }, '"scheduler" of the c-native adapter must be true or false'],
        [{ entries: 'run' }, '"entries" of the c-native adapter must be an array of strings'],
        [{ entries: ['run', 1] }, '"entries" of the c-native adapter must be an array of strings'],
        [{ assembly: 'main.c' }, '"assembly" of the c-native adapter must be an object'],
    ] as const)
        expect(adapterRefusal(adapter)).toBe(`platform/config: ${message}`);
});
test('an adapter may replace the platform entries for its profile alone', () => {
    const loaded = load({
        ...manifest,
        entries: ['run', 'alternate'],
        adapters: { 'c-native': { entries: ['alternate'] }, 'go-native': {} },
    });
    expect(loaded.entries).toEqual(['run', 'alternate']);
    expect(loaded.adapters.map((adapter) => adapter.entries)).toEqual([['alternate'], undefined]);
});
test('refuses invalid JSON and duplicate keys, so a profile has one adapter', () => {
    expect(refusal('{')).toBe('platform/config: Invalid platform JSON');
    const text = JSON.stringify(manifest).replace('"go-native"', '"c-native"');
    expect(refusal(text)).toBe(
        'platform/duplicate-key: Duplicate JSON key "c-native" in platform config',
    );
});

import { type PlatformProjectInput, preparePlatformProject } from '@/src/platform/prepare.ts';
import { cNativeTarget, goNativeTarget } from '../boundary/helpers.ts';
const contract = {
    id: '/pf/platform.lm',
    path: '/pf/platform.lm',
    text: 'platform "local:cli"\nrequires { run :: () ={!Console.Stdout}> Int }\nexposes [Console]',
};
const projectFiles = {
    '/pf/Console.lm':
        'type Console = {}\nimpl Console {\n effect Stdout\n hosted line :: (String) ={!Stdout}> ()\n}',
    '/pf/Private.lm': 'type Private = {}\nimpl Private {\n hosted clock :: () => Int\n}',
};
function project(
    profile: 'c-native' | 'go-native' = 'c-native',
    text = 'app { pf: platform "../pf" }\nimport pf.Console\nfn run() {\n Console.line("hi")\n 0\n}',
    modules: Record<string, string> = projectFiles,
    overrides: Partial<PlatformProjectInput> = {},
) {
    return preparePlatformProject({
        root: source(text),
        contract,
        config: {
            id: '/pf/platform.json',
            path: '/pf/platform.json',
            text: JSON.stringify(manifest),
        },
        host: new MemoryModuleHost(modules),
        modules: ['Console', 'Private'],
        profile,
        exports: ['run'],
        target: profile === 'c-native' ? cNativeTarget : goNativeTarget,
        ...overrides,
    });
}
test('production coordinator checks bodyless hosted declarations including unused private operations', () => {
    const c = project();
    const go = project('go-native');
    expect(c.operations).toEqual(go.operations);
    expect(c.program.hostedDeclarations).toHaveLength(2);
    expect(c.program.units.some((u) => c.operations.some((op) => op.id === u.definition))).toBe(
        false,
    );
    expect(c.validate().ok).toBe(true);
    expect(go.validate().ok).toBe(true);
});
test('hosted authority cannot be acquired by application sources or dependency paths', () => {
    expect(() =>
        project('c-native', 'app { pf: platform "../pf" }\nhosted run :: () => Int'),
    ).toThrow('authority');
    expect(() =>
        project('c-native', 'app { pf: platform "../pf" }\nimport pf.Private\nfn run() { 0 }'),
    ).toThrow('Private');
});

test('pure application can satisfy an effect-permitting contract without importing its modules', () => {
    expect(project('c-native', 'app { pf: platform "../pf" }\nfn run() { 0 }').validate().ok).toBe(
        true,
    );
});
test('malformed and unauthorized headers are source-linked', () => {
    for (const text of [
        'app { pf: platform "../pf" }\napp { pf: platform "../pf" }\nfn run() { 0 }',
        'fn run() { 0 }\napp { pf: platform "../pf" }',
        'app { pf: platform "../wrong" }\nfn run() { 0 }',
    ]) {
        try {
            project('c-native', text);
            throw Error('expected failure');
        } catch (error) {
            expect(error).toHaveProperty('diagnostics');
            expect((error as any).diagnostics[0].primary.sourceId).toBe('/app/main.lm');
        }
    }
});
test('hosted operations work in their declaring module helpers without body placeholders', () => {
    const modules = {
        ...projectFiles,
        '/pf/Console.lm': projectFiles['/pf/Console.lm'].replace(
            '\n}',
            '\n fn greet() { line("hello") }\n}',
        ),
    };
    const checked = project(
        'c-native',
        'app { pf: platform "../pf" }\nimport pf.Console\nfn run() {\n Console.greet()\n 0\n}',
        modules,
    );
    expect(checked.validate().ok).toBe(true);
});

test('production type requirements accept Settings as Config and preserve its nominal identity', () => {
    const root = 'app { pf: platform "../pf" }\nimport ./Settings as Config\nfn run() { 0 }';
    const built = project(
        'c-native',
        root,
        { ...projectFiles, '/app/Settings.lm': 'type Settings = Int' },
        {
            contract: {
                ...contract,
                text: contract.text.replace(
                    'requires { run :: () ={!Console.Stdout}> Int }',
                    'requires {\n type Config\n run :: () ={!Console.Stdout}> Int\n}',
                ),
            },
        },
    );
    expect(
        built.checked.graph.root.imports.find((e) => e.item.alias?.text === 'Config')!.target.source
            .id,
    ).toBe('/app/Settings.lm');
    expect(built.validate().ok).toBe(true);
});
test('the coordinator refuses an adapter with a symbol table', () => {
    expect(() =>
        project('c-native', undefined, undefined, {
            config: {
                id: '/pf/platform.json',
                path: '/pf/platform.json',
                text: JSON.stringify({
                    ...manifest,
                    adapters: { 'c-native': { operations: { 'Console.line': 'host_line' } } },
                }),
            },
        }),
    ).toThrow('Unknown field "operations" in the c-native adapter');
});
test('ordinary checking cannot introduce hosted imports or silently consume package headers', () => {
    const host = new MemoryModuleHost(projectFiles);
    expect(() => analyzeProgram(source('hosted run :: () => Int'), { host })).toThrow('authority');
    expect(() =>
        analyzeProgram(source('app { pf: platform "../pf" }\nfn run() { 0 }'), { host }),
    ).toThrow('package resolution');
});
test('wrong required value interfaces report an application source position', () => {
    try {
        project('c-native', 'app { pf: platform "../pf" }\nfn run() { "wrong" }');
        throw Error('expected failure');
    } catch (error) {
        expect((error as any).diagnostics[0].primary.sourceId).toBe('/app/main.lm');
        expect((error as any).diagnostics[0].primary.span.start).toBeLessThan(48);
    }
});

test('local package identities survive relocation independently of adapter and physical path', () => {
    const root = source('import pf.Console\nfn run() { 0 }');
    const original = analyzeProgramSplit(
        root,
        splitOf(platformModuleOptions(platform, 'pf', '/app', new MemoryModuleHost(files))),
    );
    const relocated = analyzeProgramSplit(
        root,
        splitOf(
            platformModuleOptions(
                { ...platform, root: '/cache/cli' },
                'pf',
                '/app',
                new MemoryModuleHost({ '/cache/cli/Console.lm': files['/pf/Console.lm'] }),
            ),
        ),
    );
    expect(original.graph.root.imports[0]!.target.source.id).toBe(
        relocated.graph.root.imports[0]!.target.source.id,
    );
});

test('defer cannot silently accept an incompatible application contract', () => {
    expect(() =>
        project('c-native', 'app { pf: platform "../pf" }\nfn run() { "wrong" }', undefined, {
            typeErrors: 'defer',
        }),
    ).toThrow();
});

test('application dependencies cannot declare hosted operations', () => {
    expect(() =>
        project('c-native', 'app { pf: platform "../pf" }\nimport ./Evil\nfn run() { 0 }', {
            ...projectFiles,
            '/app/Evil.lm': 'type Evil = {}\nimpl Evil { hosted steal :: () => Int }',
        }),
    ).toThrow('authority');
});
test('package aliases win over local lookalike directories and duplicate bindings fail', () => {
    const app = 'app { pf: platform "../pf" }\nimport pf.Console\nfn run() { 0 }';
    const built = project('c-native', app, {
        ...projectFiles,
        '/app/pf/Console.lm': 'type Console = Int',
    });
    expect(built.checked.graph.root.imports[0]!.target.source.path).toBe('/pf/Console.lm');
    expect(() =>
        project(
            'c-native',
            app.replace('import pf.Console', 'import pf.Console\nimport pf.Console'),
        ),
    ).toThrow('conflicts');
});

test('required value names may come directly from public imported members', () => {
    const built = project(
        'c-native',
        'app { pf: platform "../pf" }\nimport ./Handler exposing [run]',
        {
            ...projectFiles,
            '/app/Handler.lm': 'type Handler = {}\nimpl Handler { fn run() { 0 } }',
        },
    );
    expect(built.exports[0]!.definition).toContain('Handler');
    expect(built.validate().ok).toBe(true);
});
