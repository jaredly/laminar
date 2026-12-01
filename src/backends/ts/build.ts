import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { BackendDiagnostic } from '../../backend/target.ts';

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
            `import { main, resultProtocol, LaminarTrap } from './${sample.name}.ts';\nlet stdout='';\nconst input=new TextEncoder().encode(${JSON.stringify(sample.stdin ?? '')});let inputOffset=0;\nconst files:Record<string,number[]>=Object.assign(Object.create(null),JSON.parse(${JSON.stringify(JSON.stringify(sample.files ?? {}))}));\ntry {\n const result = (main as (host?:unknown)=>unknown)({stdout:(text:string)=>{stdout+=text;},seed:${sample.seed ?? 7},stdin:()=>{let end=inputOffset;while(end<input.length && input[end]!==10)end++;const line=new TextDecoder().decode(input.slice(inputOffset,end));inputOffset=Math.min(end+1,input.length);return line;},key:()=>inputOffset<input.length ? String.fromCharCode(input[inputOffset++]!) : '',writeFileSync:(path:string,bytes:Uint8Array)=>{files[path]=Array.from(bytes);},readFileSync:(path:string)=>{if(!Object.hasOwn(files,path))throw new Error('Missing file: '+path);return Uint8Array.from(files[path]!);}});\n console.log(stdout + '\\u001e' + JSON.stringify({ result: resultProtocol(result), files }));\n} catch (error) {\n if (error instanceof RangeError) { console.log(stdout + '\\u001e' + JSON.stringify({ runtimeFailure: 'stack-overflow', files })); }
 else if (!(error instanceof LaminarTrap)) throw error;
 else\n console.log(stdout + '\\u001e' + JSON.stringify({ trap: error.code, files }));\n}\n`,
        );
    }
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ type: 'module' }));
    writeFileSync(
        join(directory, 'tsconfig.json'),
        JSON.stringify({ compilerOptions: tsCompilerOptions, files }, null, 2),
    );
    const commands: string[][] = [];
    const run = (command: string, args: string[]) => {
        commands.push([command, ...args]);
        writeFileSync(join(directory, 'commands.json'), JSON.stringify(commands, null, 2));
        const result = spawnSync(command, args, {
            cwd: directory,
            encoding: 'utf8',
            timeout: 60_000,
        });
        if (result.error || result.status !== 0) {
            const message = `TS backend command failed: ${[command, ...args].join(' ')}\n${result.error ?? ''}\n${result.stdout}\n${result.stderr}\nArtifacts: ${directory}`;
            writeFileSync(join(directory, 'failure.txt'), message);
            throw new BackendDiagnostic('ts-build', message);
        }
        return result.stdout;
    };
    run('node', [join(dirname(require.resolve('oxfmt/package.json')), 'bin', 'oxfmt'), ...files]);
    // Resolve from this checkout's pinned TypeScript package; no network or global tsc.
    run('node', [
        join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc'),
        '--project',
        join(directory, 'tsconfig.json'),
    ]);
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

export function runtimeSource(): string {
    return (
        readFileSync(fileURLToPath(new URL('./runtime.ts', import.meta.url)), 'utf8') +
        '\n' +
        readFileSync(fileURLToPath(new URL('./numeric.ts', import.meta.url)), 'utf8').replace(
            "import { LaminarTrap, LaminarThrow, Char, Vector } from './runtime.ts';\n",
            '',
        )
    );
}
