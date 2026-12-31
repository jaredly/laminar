import { expect, test } from 'bun:test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryModuleHost, analyzeProgram } from '@/test/module-check.ts';
import { CompileError } from '@/src/core/errors.ts';
import { createFilesystemModuleHost } from '@/src/module-filesystem.ts';
import { toModulePath } from '@/src/module-path.ts';
import { schemaModuleId } from '@/src/frontend/schema-library.ts';
import {
    analyzePlatformPackage,
    analyzePlatformPackageForEditor,
    validatePlatformPackage,
} from '@/src/platform/check-package.ts';
import { packageLoader } from '@/src/platform-project.ts';
import { packageSourceId } from '@/src/frontend/identity.ts';

const examplePackage = (relative: string) => {
    const directory = fileURLToPath(
        new URL(`../../examples/platforms/${relative}/`, import.meta.url),
    );
    const read = (name: string) => {
        const filename = join(directory, name);
        const path = toModulePath(realpathSync(filename));
        return { id: path, path, text: readFileSync(filename, 'utf8') };
    };
    const contract = read('platform.lm');
    const config = read('platform.json');
    return {
        contract,
        config,
        host: createFilesystemModuleHost(),
        loadPackage: packageLoader(),
    };
};

const codeOf = (action: () => unknown): string => {
    try {
        action();
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        return error.diagnostics[0]!.code;
    }
    throw Error('expected the check to fail');
};

const diagnosticSource = (action: () => unknown) => {
    try {
        action();
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        const { primary, code } = error.diagnostics[0]!;
        return { code, sourceId: primary?.sourceId };
    }
    throw Error('expected the check to fail');
};

test('a platform package contract validates without an application', () => {
    const input = examplePackage('game-2d/platform');
    const resolved = validatePlatformPackage(input);
    expect(resolved.platform.id).toBe('local:game-2d');
    expect(resolved.platform.exposes).toEqual(['Draw', 'Input', 'Driver']);
    expect(resolved.entryNames).toEqual(['platformConfig', 'platformStart', 'platformStep']);
    expect(resolved.compilerLibraries).toEqual([]);
    // Contract errors point at platform.lm.
    const broken = {
        ...input,
        contract: {
            ...input.contract,
            text: input.contract.text.replace(
                '    done :: (~State) ={![]}> Bool',
                '    done :: (~State) ={![]}> Bool\n    done :: (~State) ={![]}> Bool',
            ),
        },
    };
    expect(diagnosticSource(() => validatePlatformPackage(broken))).toEqual({
        code: 'platform/duplicate-binding',
        sourceId: input.contract.id,
    });
});

test('game-2d package modules check under package authority with canonical ids', () => {
    const input = examplePackage('game-2d/platform');
    for (const module of ['Draw', 'Driver', 'Input']) {
        const analysis = analyzePlatformPackage({ ...input, module });
        const expectedId = packageSourceId('local:game-2d', `${module}.lm`);
        expect(analysis.module.source.id).toBe(expectedId);
        expect(analysis.checked.graph.root.source.id).toBe(expectedId);
        expect(analysis.checked.diagnostics).toEqual([]);
    }
});

test('contract derives schema supplies Schema to package modules', () => {
    const imageDraw = analyzePlatformPackage({
        ...examplePackage('image-draw'),
        module: 'Cli',
    });
    expect(imageDraw.resolved.compilerLibraries).toEqual(['Schema']);
    expect(imageDraw.checked.graph.units.has(schemaModuleId)).toBe(true);

    const teaUi = examplePackage('tea-ui/platform');
    for (const module of ['Driver', 'Snapshot']) {
        const analysis = analyzePlatformPackage({ ...teaUi, module });
        expect(analysis.resolved.compilerLibraries).toEqual(['Schema']);
        expect(analysis.checked.graph.units.has(schemaModuleId)).toBe(true);
    }
});

test('package modules can use adapter runtime service slots', () => {
    const analysis = analyzePlatformPackage({
        ...examplePackage('declarative-ui/platform'),
        module: 'Driver',
    });
    expect(analysis.checked.diagnostics).toEqual([]);
});

const memoryPackage = () => {
    const unit = (path: string, text: string) => ({ id: path, path, text });
    const files = {
        '/lib/platform.lm': 'platform "local:lib"\nrequires {}\nexposes [Public]\n',
        '/lib/platform.json': JSON.stringify({
            schemaVersion: 2,
            id: 'local:lib',
            modules: ['Public', 'Secret'],
            entries: [],
            adapters: { 'c-native': { abiVersion: 1 } },
        }),
        '/lib/Public.lm': 'type Public = []\n',
        '/lib/Secret.lm': 'type Secret = []\n',
        '/shop/platform.lm':
            'platform "local:shop"\nuses { lib: "../lib" [Public, Secret] }\nrequires {}\nexposes [Shop]\n',
        '/shop/platform.json': JSON.stringify({
            schemaVersion: 2,
            id: 'local:shop',
            modules: ['Shop'],
            entries: [],
            adapters: { 'c-native': { abiVersion: 1 } },
        }),
        '/shop/Shop.lm': 'import lib.Public\ntype Shop = []\n',
    };
    const loadPackage = (root: string) => {
        const contract = files[`${root}/platform.lm` as keyof typeof files];
        const config = files[`${root}/platform.json` as keyof typeof files];
        return contract && config
            ? {
                  contract: unit(`${root}/platform.lm`, contract),
                  config: unit(`${root}/platform.json`, config),
              }
            : undefined;
    };
    return {
        contract: unit('/shop/platform.lm', files['/shop/platform.lm']),
        config: unit('/shop/platform.json', files['/shop/platform.json']),
        host: new MemoryModuleHost(files),
        loadPackage,
        files,
    };
};

test('package modules see another package only through its exposures', () => {
    const input = memoryPackage();
    expect(() => analyzePlatformPackage({ ...input, module: 'Shop' })).not.toThrow();
    const withBody = (body: string) => {
        input.files['/shop/Shop.lm'] = body;
        return {
            ...input,
            contract: { ...input.contract, text: input.files['/shop/platform.lm'] },
            host: new MemoryModuleHost(input.files),
            module: 'Shop',
        };
    };
    // A listed private module stays private.
    const ownError = (body: string) => {
        try {
            analyzePlatformPackage(withBody(body));
        } catch (error) {
            if (!(error instanceof CompileError)) throw error;
            return error.diagnostics[0]!;
        }
        throw Error('expected the check to fail');
    };
    expect(ownError('import lib.Secret\ntype Shop = []\n')).toMatchObject({
        code: 'import-path',
        message: 'Private platform module Secret',
    });
    // An import cannot escape the package.
    expect(ownError('import ../lib/Public\ntype Shop = []\n')).toMatchObject({
        code: 'import-path',
        message: 'Import escapes package: ../lib/Public',
    });
});

test('hosted declarations, effects and resources still require package ownership', () => {
    for (const [text, code] of [
        ['hosted f :: () => ()', 'platform/unauthorized-hosted'],
        ['type T = {}\nimpl T {\n    effect Secret\n}', 'platform/unauthorized-effect'],
        ['type resource R', 'platform/unauthorized-resource'],
    ] as const) {
        const source = { id: '/app/Lib.lm', path: '/app/Lib.lm', text };
        expect(codeOf(() => analyzeProgram(source, {}))).toBe(code);
    }
});

test('the editor variant checks a package module in the same package namespace', () => {
    const input = examplePackage('game-2d/platform');
    const editor = analyzePlatformPackageForEditor({ ...input, module: 'Draw' });
    expect(editor.graph.root.source.id).toBe(packageSourceId('local:game-2d', 'Draw.lm'));
    expect(editor.diagnostics).toEqual([]);
});
