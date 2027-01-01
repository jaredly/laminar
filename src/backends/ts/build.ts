import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { BackendDiagnostic } from '@/src/backend/target.ts';

export type TsSample = {
    name: string;
    source: string;
    stdin?: string;
    seed?: number;
    files?: Record<string, number[]>;
};
export type TsRun = {
    name: string;
    runtime: 'bun' | 'node';
    result: unknown;
    stdout: string;
    files: Record<string, number[]>;
};
export type TsBuild = { directory: string; runs: TsRun[]; tscInvocations: number; cleanup(): void };
const require = createRequire(import.meta.url);
export const tsCompilerOptions = {
    target: 'ES2022',
    module: 'NodeNext',
    moduleResolution: 'NodeNext',
    strict: true,
    erasableSyntaxOnly: true,
    isolatedModules: true,
    noImplicitReturns: true,
    allowImportingTsExtensions: true,
    noEmit: true,
    types: [],
    skipLibCheck: true,
};

/** Run one command, recording it and retaining failure artifacts. */
function runCommand(
    directory: string,
    commands: string[][],
    command: string,
    args: string[],
): string {
    commands.push([command, ...args]);
    writeFileSync(join(directory, 'commands.json'), JSON.stringify(commands, null, 2));
    const result = spawnSync(command, args, { cwd: directory, encoding: 'utf8', timeout: 60_000 });
    if (result.error || result.status !== 0) {
        const message = `TS backend command failed: ${[command, ...args].join(' ')}\n${result.error ?? ''}\n${result.stdout}\n${result.stderr}\nArtifacts: ${directory}`;
        writeFileSync(join(directory, 'failure.txt'), message);
        throw new BackendDiagnostic('ts-build', message);
    }
    return result.stdout;
}
const tscPath = () => join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');
const oxfmtPath = () => join(dirname(require.resolve('oxfmt/package.json')), 'bin', 'oxfmt');

/** One strict tsc invocation for the entire batch. Failure artifacts are always retained. */
export function buildTs(
    samples: readonly TsSample[],
    runtimes: readonly ('bun' | 'node')[] = ['bun', 'node'],
): TsBuild {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-ts-'));
    const names = new Set<string>();
    const files: string[] = [];
    for (const sample of samples) {
        if (
            !/^[a-zA-Z0-9_-]+$/.test(sample.name) ||
            names.has(sample.name) ||
            samples.some((s) => s.name === `${sample.name}-runner`)
        )
            throw new BackendDiagnostic(
                'ts-build',
                `Invalid or duplicate TS sample name: ${sample.name}; artifacts: ${directory}`,
            );
        names.add(sample.name);
        files.push(`${sample.name}.ts`, `${sample.name}-runner.ts`);
        writeFileSync(join(directory, `${sample.name}.ts`), sample.source);
        writeFileSync(
            join(directory, `${sample.name}-runner.ts`),
            `import { main, resultProtocol, LaminarTrap, LaminarUncaught } from './${sample.name}.ts';\nlet stdout='';\nconst input=new TextEncoder().encode(${JSON.stringify(sample.stdin ?? '')});let inputOffset=0;\nconst files:Record<string,number[]>=Object.assign(Object.create(null),JSON.parse(${JSON.stringify(JSON.stringify(sample.files ?? {}))}));\ntry {\n const result = (main as (host?:unknown)=>unknown)({stdout:(text:string)=>{stdout+=text;},seed:${sample.seed ?? 7},stdin:()=>{let end=inputOffset;while(end<input.length && input[end]!==10)end++;const line=new TextDecoder().decode(input.slice(inputOffset,end));inputOffset=Math.min(end+1,input.length);return line;},key:()=>inputOffset<input.length ? String.fromCharCode(input[inputOffset++]!) : '',writeFileSync:(path:string,bytes:Uint8Array)=>{files[path]=Array.from(bytes);},readFileSync:(path:string)=>{if(!Object.hasOwn(files,path))throw new Error('Missing file: '+path);return Uint8Array.from(files[path]!);}});\n console.log(stdout + '\\u001e' + JSON.stringify({ result: resultProtocol(result), files }));\n} catch (error) {\n if (error instanceof RangeError) { console.log(stdout + '\\u001e' + JSON.stringify({ runtimeFailure: 'stack-overflow', files })); }
 else if (error instanceof LaminarUncaught) { console.log(stdout + '\\u001e' + JSON.stringify({ uncaught: resultProtocol(error.value), files })); }
 else if (!(error instanceof LaminarTrap)) throw error;
 else\n console.log(stdout + '\\u001e' + JSON.stringify({ trap: error.code, ...(error.source && { diagnostic: { code: error.code, message: error.message, source: error.source } }), files }));\n}\n`,
        );
    }
    writeSupportFiles(directory);
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ type: 'module' }));
    writeFileSync(
        join(directory, 'tsconfig.json'),
        JSON.stringify({ compilerOptions: tsCompilerOptions, files }, null, 2),
    );
    const commands: string[][] = [];
    const run = (command: string, args: string[]) => runCommand(directory, commands, command, args);
    run('node', [oxfmtPath(), ...files]);
    // Resolve from this checkout's pinned TypeScript package; no network or global tsc.
    run('node', [tscPath(), '--project', join(directory, 'tsconfig.json')]);
    const runs: TsRun[] = [];
    for (const sample of samples) {
        for (const runtime of runtimes) {
            const output = run(runtime, [join(directory, `${sample.name}-runner.ts`)]);
            const marker = output.lastIndexOf('\u001e');
            if (marker < 0)
                throw new BackendDiagnostic(
                    'ts-result-protocol',
                    `No TS result protocol; artifacts: ${directory}`,
                );
            const { files: written, ...outcome } = JSON.parse(output.slice(marker + 1));
            runs.push({
                name: sample.name,
                runtime,
                result: outcome,
                files: written,
                stdout: output.slice(0, marker),
            });
        }
    }
    return {
        directory,
        runs,
        tscInvocations: 1,
        cleanup: () => rmSync(directory, { recursive: true, force: true }),
    };
}

export type TsPackageBuild = {
    directory: string;
    declaration: string;
    /** One run per runtime; `stdout` is what the consumer printed. */
    consumerRuns: { runtime: 'bun' | 'node'; stdout: string }[];
    tscInvocations: number;
    cleanup(): void;
};

/**
 * Package a generated module, then prove the package works from outside: emit `.js` and
 * `.d.ts`, resolve it as an ordinary npm dependency, strictly type-check a consumer against
 * the declaration, and run the consumer under each runtime.
 */
export function buildTsPackage(options: {
    packageName: string;
    moduleSource: string;
    consumerSource: string;
    runtimes?: readonly ('bun' | 'node')[];
}): TsPackageBuild {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-ts-package-'));
    const packageDirectory = join(directory, 'package');
    const consumerDirectory = join(directory, 'consumer');
    mkdirSync(join(packageDirectory, 'src'), { recursive: true });
    mkdirSync(consumerDirectory, { recursive: true });
    writeFileSync(join(packageDirectory, 'src', 'lib.ts'), options.moduleSource);
    writeSupportFiles(join(packageDirectory, 'src'));
    writeFileSync(
        join(packageDirectory, 'package.json'),
        JSON.stringify(
            {
                name: options.packageName,
                version: '1.0.0',
                type: 'module',
                main: 'dist/lib.js',
                types: 'dist/lib.d.ts',
                exports: { '.': { types: './dist/lib.d.ts', default: './dist/lib.js' } },
            },
            null,
            2,
        ),
    );
    writeFileSync(
        join(packageDirectory, 'tsconfig.json'),
        JSON.stringify(
            {
                compilerOptions: {
                    ...tsCompilerOptions,
                    allowImportingTsExtensions: undefined,
                    // The module imports its sibling `./errors.ts`; emit it as `./errors.js`.
                    rewriteRelativeImportExtensions: true,
                    noEmit: false,
                    declaration: true,
                    outDir: 'dist',
                    rootDir: 'src',
                },
                include: ['src'],
            },
            null,
            2,
        ),
    );
    writeFileSync(join(consumerDirectory, 'consumer.ts'), options.consumerSource);
    writeFileSync(
        join(consumerDirectory, 'package.json'),
        JSON.stringify({ type: 'module' }, null, 2),
    );
    writeFileSync(
        join(consumerDirectory, 'tsconfig.json'),
        JSON.stringify({ compilerOptions: tsCompilerOptions, include: ['consumer.ts'] }, null, 2),
    );
    const moduleLink = join(consumerDirectory, 'node_modules', ...options.packageName.split('/'));
    mkdirSync(dirname(moduleLink), { recursive: true });
    symlinkSync(packageDirectory, moduleLink, process.platform === 'win32' ? 'junction' : 'dir');
    const commands: string[][] = [];
    const run = (command: string, args: string[]) => runCommand(directory, commands, command, args);
    run('node', [
        oxfmtPath(),
        join(packageDirectory, 'src', 'lib.ts'),
        join(consumerDirectory, 'consumer.ts'),
    ]);
    run('node', [tscPath(), '--project', join(packageDirectory, 'tsconfig.json')]);
    run('node', [tscPath(), '--project', join(consumerDirectory, 'tsconfig.json')]);
    const consumerRuns = (options.runtimes ?? ['bun', 'node']).map((runtime) => ({
        runtime,
        stdout: run(runtime, [join(consumerDirectory, 'consumer.ts')]),
    }));
    return {
        directory,
        declaration: readFileSync(join(packageDirectory, 'dist', 'lib.d.ts'), 'utf8'),
        consumerRuns,
        tscInvocations: 2,
        cleanup: () => rmSync(directory, { recursive: true, force: true }),
    };
}

let cachedMainSource: null | string = null;
export function mainRuntimeSource() {
    return (
        cachedMainSource ??
        (cachedMainSource = readFileSync(
            fileURLToPath(new URL('./runtime.ts', import.meta.url)),
            'utf8',
        ))
    );
}
let cachedNumericSource: null | string = null;
export function numericRuntimeSource() {
    return (
        cachedNumericSource ??
        (cachedNumericSource = readFileSync(
            fileURLToPath(new URL('./numeric.ts', import.meta.url)),
            'utf8',
        ))
    );
}

const runtimeImports = {
    '../../runtime/errors.ts': 'errors',
    '../../open-table.ts': 'open-table',
    '../../resource-limits.ts': 'resource-limits',
    '../../structural-hash.ts': 'structural-hash',
    '../../scalars.ts': 'scalars',
};

let cachedErrorsSource: null | string = null;
function errorsRuntimeSource(): string {
    return (
        cachedErrorsSource ??
        (cachedErrorsSource = readFileSync(
            fileURLToPath(new URL('../../runtime/errors.ts', import.meta.url)),
            'utf8',
        ))
    );
}

/** Files, by name relative to the generated module, that the emitted runtime imports. */
let cachedTableSources: Record<string, string> | undefined;
export function runtimeSupportFiles(extension: '.ts' | '.js' = '.ts'): Record<string, string> {
    const files = (cachedTableSources ??= Object.fromEntries(
        ['open-table.ts', 'resource-limits.ts', 'scalars.ts', 'structural-hash.ts'].map((file) => [
            file,
            readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'),
        ]),
    ));
    return {
        'errors.ts': errorsRuntimeSource(),
        ...files,
        'open-table.ts': files['open-table.ts']!.replace(
            "'./runtime/errors.ts'",
            `'./errors${extension}'`,
        ).replace("'./resource-limits.ts'", `'./resource-limits${extension}'`),
        'structural-hash.ts': files['structural-hash.ts']!.replace(
            "'./scalars.ts'",
            `'./scalars${extension}'`,
        ),
    };
}

/** Write the runtime's support files into the directory holding a generated module. */
export function writeSupportFiles(directory: string): void {
    for (const [name, text] of Object.entries(runtimeSupportFiles()))
        writeFileSync(join(directory, name), text);
}

/**
 * The runtime source a generated module carries. `extension` is how the module's relative imports
 * are spelled: `.ts` for a standalone module that Bun, Node or `tsc --noEmit` consume directly,
 * `.js` for a boundary program compiled by the assembly's `tsc` alongside its `./bindings.js`.
 */
export function runtimeSource(extension: '.ts' | '.js' = '.ts'): string {
    let main = mainRuntimeSource();
    for (const [path, sibling] of Object.entries(runtimeImports)) {
        if (!main.includes(`'${path}'`))
            throw new BackendDiagnostic('ts-build', `TS runtime no longer imports ${path}`);
        main = main.replace(`'${path}'`, `'./${sibling}${extension}'`);
    }
    return (
        main +
        '\n' +
        numericRuntimeSource().replace(/^import \{[\s\S]*?\} from '\.\/runtime\.ts';\r?\n/, '')
    );
}
