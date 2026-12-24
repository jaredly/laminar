import { expect, test } from 'bun:test';
import { analyzeProgram, MemoryModuleHost } from '@/test/module-check.ts';
import { analyzeProgram as analyzeProgramSplit } from '@/src/modules.ts';
import type { SplitOptions } from '@/src/check-options.ts';
import { checkPlatformApplication } from '@/src/platform/check.ts';
import {
    loadPlatformConfig,
    selectPlatformAdapter,
    type LocalPlatform,
} from '@/src/platform/manifest.ts';
import { platformModuleOptions } from '@/src/platform/module-options.ts';
const platform: LocalPlatform = {
    schemaVersion: 1,
    id: 'local:cli',
    root: '/pf',
    exposes: ['Console'],
    requirements: [
        { kind: 'value', name: 'main', signature: '() => Int' },
        { kind: 'type', name: 'Config' },
    ],
    adapters: [
        { id: 'c', profile: 'c-native', abiVersion: 1 },
        { id: 'go', profile: 'go-native', abiVersion: 1 },
    ],
};
const source = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const files = {
    '/pf/Console.lm': 'type Console := {}',
    '/pf/Private.lm': 'type Private := {}',
    '/app/Settings.lm': 'type Settings := Int',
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
const app = 'import pf.Console\nimport ./Settings as Config\nfn main() { 42 }';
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
    expect(() => check(app.replace('fn main()', 'fn other()'))).toThrow('must supply value main');
    expect(() => check(app.replace('42', '"wrong"'))).toThrow();
});
test('rejects ambiguity, unavailable targets and ABI mismatch before probing', () => {
    expect(() => selectPlatformAdapter(platform, source(app))).toThrow('exactly one');
    expect(() =>
        selectPlatformAdapter(
            { ...platform, adapters: platform.adapters.slice(1) },
            source(app),
            'c-native',
        ),
    ).toThrow('has no adapter for profile c-native; supported: go (go-native)');
    expect(() =>
        selectPlatformAdapter(
            { ...platform, adapters: [{ ...platform.adapters[0]!, abiVersion: 99 }] },
            source(app),
        ),
    ).toThrow('Unsupported host ABI');
});
test('loads and validates config with duplicate bindings rejected', () => {
    const config = source(JSON.stringify({ ...platform, root: '../pf' }));
    expect(loadPlatformConfig(config).root).toBe('/pf');
    expect(() =>
        loadPlatformConfig(
            source(JSON.stringify({ ...platform, exposes: ['Console', 'Console'] })),
        ),
    ).toThrow('Duplicate');
    expect(() => loadPlatformConfig(source('{}'))).toThrow('Invalid');
    expect(() =>
        loadPlatformConfig(source(JSON.stringify({ ...platform, usesStdio: 'yes' }))),
    ).toThrow('Invalid');
});
test('rejects removed configuration fields with migration guidance', () => {
    const config = (mutate: (json: any) => void) => {
        const json = JSON.parse(JSON.stringify({ ...platform, root: '../pf' }));
        mutate(json);
        return source(JSON.stringify(json));
    };
    expect(() =>
        loadPlatformConfig(
            config((json) => {
                json.assembly = 'assembly.toml';
            }),
        ),
    ).toThrow('assembly');
    expect(() =>
        loadPlatformConfig(
            config((json) => {
                json.adapters[0].hostFiles = ['host/c/main.c'];
            }),
        ),
    ).toThrow('hostFiles');
    expect(() =>
        loadPlatformConfig(
            config((json) => {
                json.adapters[0].output = 'executable';
            }),
        ),
    ).toThrow('output');
});
test('rejects duplicate keys and unsupported schema versions', () => {
    const text = JSON.stringify({ ...platform, root: '../pf' });
    const duplicated = text.replace('"root":"../pf"', '"root":"../pf","root":"../pf"');
    expect(() => loadPlatformConfig(source(duplicated))).toThrow('Duplicate');
    expect(() =>
        loadPlatformConfig(source(JSON.stringify({ ...platform, schemaVersion: 2 }))),
    ).toThrow('schemaVersion');
});

import { type PlatformProjectInput, preparePlatformProject } from '@/src/platform/prepare.ts';
import { cNativeTarget, goNativeTarget } from '../boundary/helpers.ts';
const contract = {
    id: '/pf/platform.lm',
    path: '/pf/platform.lm',
    text: 'platform "local:cli"\nrequires { main :: () ={!Console.Stdout}> Int }\nexposes [Console]',
};
const projectFiles = {
    '/pf/Console.lm':
        'type Console := {}\nimpl Console {\n effect Stdout\n hosted line :: (String) ={!Stdout}> ()\n}',
    '/pf/Private.lm': 'type Private := {}\nimpl Private {\n hosted clock :: () => Int\n}',
};
function project(
    profile: 'c-native' | 'go-native' = 'c-native',
    text = 'app { pf: platform "../pf" }\nimport pf.Console\nfn main() {\n Console.line("hi")\n 0\n}',
    modules: Record<string, string> = projectFiles,
    overrides: Partial<PlatformProjectInput> = {},
) {
    return preparePlatformProject({
        root: source(text),
        contract,
        config: {
            id: '/pf/platform.json',
            path: '/pf/platform.json',
            text: JSON.stringify({
                ...platform,
                root: '.',
                requirements: [],
                adapters: platform.adapters.map((a) => ({
                    ...a,
                    operations: {
                        'Console.line': a.profile === 'c-native' ? 'host_line' : 'Line',
                        'Private.clock': a.profile === 'c-native' ? 'host_clock' : 'Clock',
                    },
                    exports: { main: a.profile === 'c-native' ? 'app_main' : 'Main' },
                })),
            }),
        },
        host: new MemoryModuleHost(modules),
        modules: ['Console', 'Private'],
        profile,
        exports: ['main'],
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
        project('c-native', 'app { pf: platform "../pf" }\nhosted main :: () => Int'),
    ).toThrow('authority');
    expect(() =>
        project('c-native', 'app { pf: platform "../pf" }\nimport pf.Private\nfn main() { 0 }'),
    ).toThrow('Private');
});

test('pure application can satisfy an effect-permitting contract without importing its modules', () => {
    expect(project('c-native', 'app { pf: platform "../pf" }\nfn main() { 0 }').validate().ok).toBe(
        true,
    );
});
test('malformed and unauthorized headers are source-linked', () => {
    for (const text of [
        'app { pf: platform "../pf" }\napp { pf: platform "../pf" }\nfn main() { 0 }',
        'fn main() { 0 }\napp { pf: platform "../pf" }',
        'app { pf: platform "../wrong" }\nfn main() { 0 }',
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
        'app { pf: platform "../pf" }\nimport pf.Console\nfn main() {\n Console.greet()\n 0\n}',
        modules,
    );
    expect(checked.validate().ok).toBe(true);
});

test('production type requirements accept Settings as Config and preserve its nominal identity', () => {
    const root = 'app { pf: platform "../pf" }\nimport ./Settings as Config\nfn main() { 0 }';
    const built = project(
        'c-native',
        root,
        { ...projectFiles, '/app/Settings.lm': 'type Settings := Int' },
        {
            contract: {
                ...contract,
                text: contract.text.replace(
                    'requires { main :: () ={!Console.Stdout}> Int }',
                    'requires {\n type Config\n main :: () ={!Console.Stdout}> Int\n}',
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
test('selected adapters must bind unused private operations too', () => {
    expect(() =>
        project('c-native', undefined, undefined, {
            config: {
                id: '/pf/platform.json',
                path: '/pf/platform.json',
                text: JSON.stringify({
                    schemaVersion: 1,
                    id: platform.id,
                    root: '.',
                    adapters: [
                        {
                            id: 'partial',
                            profile: 'c-native',
                            abiVersion: 1,
                            operations: { 'Console.line': 'host_line' },
                            exports: { main: 'app_main' },
                        },
                    ],
                }),
            },
        }),
    ).toThrow('every hosted operation');
});
test('ordinary checking cannot introduce hosted imports or silently consume package headers', () => {
    const host = new MemoryModuleHost(projectFiles);
    expect(() => analyzeProgram(source('hosted main :: () => Int'), { host })).toThrow('authority');
    expect(() =>
        analyzeProgram(source('app { pf: platform "../pf" }\nfn main() { 0 }'), { host }),
    ).toThrow('package resolution');
});
test('wrong required value interfaces report an application source position', () => {
    try {
        project('c-native', 'app { pf: platform "../pf" }\nfn main() { "wrong" }');
        throw Error('expected failure');
    } catch (error) {
        expect((error as any).diagnostics[0].primary.sourceId).toBe('/app/main.lm');
        expect((error as any).diagnostics[0].primary.span.start).toBeLessThan(48);
    }
});

test('local package identities survive relocation independently of adapter and physical path', () => {
    const root = source('import pf.Console\nfn main() { 0 }');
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
        project('c-native', 'app { pf: platform "../pf" }\nfn main() { "wrong" }', undefined, {
            typeErrors: 'defer',
        }),
    ).toThrow();
});

test('application dependencies cannot declare hosted operations', () => {
    expect(() =>
        project('c-native', 'app { pf: platform "../pf" }\nimport ./Evil\nfn main() { 0 }', {
            ...projectFiles,
            '/app/Evil.lm': 'type Evil := {}\nimpl Evil { hosted steal :: () => Int }',
        }),
    ).toThrow('authority');
});
test('package aliases win over local lookalike directories and duplicate bindings fail', () => {
    const app = 'app { pf: platform "../pf" }\nimport pf.Console\nfn main() { 0 }';
    const built = project('c-native', app, {
        ...projectFiles,
        '/app/pf/Console.lm': 'type Console := Int',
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
        'app { pf: platform "../pf" }\nimport ./Handler exposing [main]',
        {
            ...projectFiles,
            '/app/Handler.lm': 'type Handler := {}\nimpl Handler { fn main() { 0 } }',
        },
    );
    expect(built.exports[0]!.definition).toContain('Handler');
    expect(built.validate().ok).toBe(true);
});
