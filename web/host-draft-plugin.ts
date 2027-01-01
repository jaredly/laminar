import type { Plugin } from 'vite';
import { build as viteBuild } from 'vite';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import ts from 'typescript-browser';
import { gameHostStatePath } from './host-draft.ts';

const require = createRequire(import.meta.url);
const typeScriptLib = dirname(require.resolve('typescript-browser'));
const browserHostContract = '/playground/host-api/browser-platform.d.ts';
const browserHostRequests = '/playground/host-api/eval-tasks.d.ts';

function typeDeclarations(path: string, text: string, names: readonly string[]) {
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const found = source.statements.filter(
        (stmt): stmt is ts.TypeAliasDeclaration | ts.InterfaceDeclaration =>
            (ts.isTypeAliasDeclaration(stmt) || ts.isInterfaceDeclaration(stmt)) &&
            names.includes(stmt.name.text),
    );
    if (found.length !== names.length)
        throw new Error(`Could not read the browser host type declarations from ${path}`);
    return found.map((stmt) => stmt.getText(source)).join('\n\n');
}

/** Serve the shipped type inputs as text. The build worker cannot read the filesystem. */
export function playgroundHostTypes(root: string): Plugin {
    const id = 'virtual:playground-host-types';
    return {
        name: 'playground-host-types',
        resolveId(source) {
            if (source === id) return '\0' + id;
        },
        async load(source) {
            if (source !== '\0' + id) return;
            const api = join(root, 'src/browser-platform.ts');
            const requests = join(root, 'src/eval-tasks.ts');
            const gameTypes = join(
                root,
                'examples/platforms/game-2d/platform/host/browser/state.ts',
            );
            for (const path of [api, requests, gameTypes]) this.addWatchFile(path);
            const [apiText, requestsText, gameText, libraryNames] = await Promise.all([
                readFile(api, 'utf8'),
                readFile(requests, 'utf8'),
                readFile(gameTypes, 'utf8'),
                readdir(typeScriptLib),
            ]);
            const libraries = Object.fromEntries(
                await Promise.all(
                    libraryNames
                        .filter((name) => /^lib\.(es[\w.]+|webworker[\w.]*)\.d\.ts$/.test(name))
                        .map(async (name) => [
                            '/type-lib/' + name,
                            await readFile(join(typeScriptLib, name), 'utf8'),
                        ]),
                ),
            );
            const files = {
                ...libraries,
                [browserHostContract]:
                    "import type { HostRequest } from './eval-tasks.d.ts';\n" +
                    typeDeclarations(api, apiText, [
                        'BrowserPlatformContext',
                        'HostedOperation',
                        'BrowserPlatformWasmProgram',
                        'BrowserPlatformRun',
                        'BrowserPlatformHost',
                        'ReplCellEngine',
                        'ConsolePlatformEvent',
                    ]),
                [browserHostRequests]: typeDeclarations(requests, requestsText, ['HostRequest']),
                [gameHostStatePath]:
                    "import type { ConsolePlatformEvent } from '@/src/browser-platform.ts';\n" +
                    typeDeclarations(gameTypes, gameText, [
                        'TouchMode',
                        'Touch',
                        'GameConfig',
                        'GameInput',
                        'Color',
                        'DrawCommand',
                        'GameEvent',
                    ]),
            };
            return `export const files = ${JSON.stringify(files)};
                export const contract = ${JSON.stringify(browserHostContract)};
                export const requests = ${JSON.stringify(browserHostRequests)};`;
        },
    };
}

/** Make the runner a single trusted module. Its sandbox does not load work from this origin. */
export function playgroundHostRunner(root: string, compilerVersion: string): Plugin {
    const id = 'virtual:playground-host-runner';
    return {
        name: 'playground-host-runner',
        resolveId(source) {
            if (source === id) return '\0' + id;
        },
        async load(source) {
            if (source !== '\0' + id) return;
            const entry = join(root, 'web/host-runner.worker.ts');
            this.addWatchFile(entry);
            const result = await viteBuild({
                configFile: false,
                root,
                logLevel: 'error',
                resolve: { alias: { '@': root } },
                define: { __LAMINAR_COMPILER_VERSION__: JSON.stringify(compilerVersion) },
                build: {
                    write: false,
                    target: 'esnext',
                    lib: {
                        entry,
                        formats: ['iife'],
                        name: 'LaminarHostRunner',
                        fileName: 'host-runner',
                    },
                    rolldownOptions: { output: { codeSplitting: false, minify: true } },
                },
            });
            const bundle = Array.isArray(result) && result.length === 1 ? result[0] : result;
            if (!('output' in bundle) || bundle.output.length !== 1)
                throw new Error('Expected one self-contained playground host runner module');
            const chunk = bundle.output[0];
            if (chunk.type !== 'chunk' || chunk.imports.length)
                throw new Error('The playground host runner cannot load modules from the page');
            for (const path of Object.keys(chunk.modules)) this.addWatchFile(path);
            return `export default ${JSON.stringify(chunk.code)};`;
        },
    };
}
