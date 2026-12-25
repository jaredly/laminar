import { baseline } from './implementations.ts';
import { scalarFeatures } from './features.ts';
import { variantControls } from './fixtures.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';
// Invoked in a fresh Bun process by the runner. Never part of execution samples.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
const compilerRoot = process.env.LAMINAR_BENCH_COMPILER_ROOT ?? resolve(import.meta.dir, '../..');
const { compileProgram, buildCompiled, compileTs, compileWasmProgram } = await import(
    pathToFileURL(join(compilerRoot, 'src/compiler.ts')).href
);
const { detectTsTarget, detectTarget } = await import(
    pathToFileURL(join(compilerRoot, 'src/backend/host.ts')).href
);
const { preparePlatformProject } = await import(
    pathToFileURL(join(compilerRoot, 'src/platform/prepare.ts')).href
);
const { MemoryModuleHost } = await import(pathToFileURL(join(compilerRoot, 'src/modules.ts')).href);
const [implementation, workload, output, profile = 'timing', sourceOverride] = process.argv.slice(
    2,
) as [string, string, string, string?, string?];
const { wasmTarget } = await import(
    pathToFileURL(join(compilerRoot, 'src/backend/target.ts')).href
);
const root = resolve(import.meta.dir);
const directory = resolve(output);
const now = () => performance.now();
const start = now();
let command: string,
    args: string[] = [];
const phases: Record<string, number> = {};
const backend = baseline(implementation);
const ts = backend === 'ts',
    wasm = backend === 'wasm';
const generated = implementation.startsWith('laminar-');
const sourceFile = ts
    ? 'program.ts'
    : wasm
      ? generated
          ? null
          : 'program.wat'
      : backend === 'go'
        ? 'main.go'
        : 'program.c';
const sourceFiles = sourceFile ? [sourceFile] : [];
const binaryFile = ts ? null : wasm ? 'program.wasm' : 'program';
const script = join(directory, 'program.ts');
if (generated) {
    const target =
        ts || wasm
            ? detectTsTarget()
            : detectTarget(implementation === 'laminar-c' ? 'native' : 'go');
    const rawSource = sourceOverride
        ? readFileSync(sourceOverride, 'utf8')
        : readFileSync(join(root, 'laminar/io.lm'), 'utf8') +
          '\n' +
          readFileSync(join(root, `laminar/${workload}.lm`), 'utf8');
    const source = checkedEntry(rawSource);
    writeFileSync(join(directory, 'source.lm'), source);
    // The corpus is an application of the benchmark platform, whose Console.getInput is a
    // compiler runtime service. Target and adapter profile stay aligned.
    const platformRoot = join(root, 'platform');
    const platformText = (name: string) => readFileSync(join(platformRoot, name), 'utf8');
    const contractPath = join(platformRoot, 'platform.lm');
    const configPath = join(platformRoot, 'platform.json');
    const applicationPath = join(root, 'laminar', `${workload}.lm`);
    const host = new MemoryModuleHost({
        [contractPath]: platformText('platform.lm'),
        [configPath]: platformText('platform.json'),
        [join(platformRoot, 'Console.lm')]: platformText('Console.lm'),
    });
    let at = now();
    const project = preparePlatformProject({
        root: { id: applicationPath, path: applicationPath, text: source },
        contract: { id: contractPath, path: contractPath, text: platformText('platform.lm') },
        config: { id: configPath, path: configPath, text: platformText('platform.json') },
        host,
        profile: ts || wasm ? 'ts-node' : implementation === 'laminar-c' ? 'c-native' : 'go-native',
        target,
        typeErrors: 'strict',
    });
    const program = project.program;
    phases.frontendMs = now() - at;
    at = now();
    // Both Bun hosts use the platform's synchronous Console contract. Direct
    // Wasm selects its own layout and import capabilities during specialization.
    if (ts || wasm) {
        command = process.execPath;
        args = [script];
        const emissionTarget = wasm ? wasmTarget({ stdin: true }) : target;
        const lines = `import { readFileSync as readInput } from 'node:fs';
const inputLines=readInput(0,'utf8').split('\\n');
let cursor=0;
const stdin=()=>inputLines[cursor++] ?? '';
`;
        if (ts) {
            const compiled = compileTs(program);
            for (const [name, text] of Object.entries(
                compiled.supportFiles as Record<string, string>,
            ))
                writeFileSync(join(directory, name), text);
            writeFileSync(
                script,
                compiled.code +
                    '\n' +
                    lines +
                    `
const result=main({stdin,stdout:text=>process.stdout.write(text)});
console.log(JSON.stringify({kind:'variant',name:result.tag,items:resultProtocol(result.items)}));
`,
            );
        } else {
            const compiled = compileWasmProgram(program, project.checked.graph.sources, {
                target: emissionTarget,
                maxMemoryPages: 16384,
                optimization: { optimize: true },
            });
            writeFileSync(join(directory, 'program.wasm'), compiled.bytes);
            // Retained builds must keep using this checkout's host across compiler revisions.
            await Bun.build({
                entrypoints: [join(compilerRoot, 'src/backends/wasm/run.ts')],
                target: 'bun',
                outdir: directory,
            });
            writeFileSync(
                script,
                lines +
                    `
import {runWasm} from './run.js';
process.stdout.write(runWasm(readInput(import.meta.dir+'/program.wasm'),{stdin}).text);
`,
            );
        }
        phases.lowerAndEmitMs = now() - at;
        writeFileSync(join(directory, 'target.json'), JSON.stringify(emissionTarget, null, 2));
        writeFileSync(join(directory, 'command.json'), JSON.stringify({ command, args }, null, 2));
    } else {
        const compiled = compileProgram(program, source, { target });
        phases.lowerAndEmitMs = now() - at;
        at = now();
        const built = buildCompiled(compiled, target, {
            directory,
            optimize: true,
            sanitize: profile === 'sanitize',
        });
        phases.downstreamMs = now() - at;
        command = built.command;
        args = built.args;
        writeFileSync(
            join(directory, 'command.json'),
            JSON.stringify(
                compiled.language === 'go'
                    ? { command: 'go', args: ['build', '-o', command, 'main.go'], cwd: directory }
                    : {
                          command: 'clang',
                          args: [
                              '-std=c11',
                              '-Wall',
                              '-Wextra',
                              '-Werror',
                              '-pedantic',
                              '-O2',
                              join(directory, 'program.c'),
                              '-o',
                              command,
                              '-lm',
                              ...(profile === 'sanitize'
                                  ? [
                                        '-fsanitize=address,undefined',
                                        '-fno-omit-frame-pointer',
                                        '-fno-sanitize-recover=all',
                                    ]
                                  : []),
                          ],
                      },
                null,
                2,
            ),
        );
        writeFileSync(join(directory, 'target.json'), JSON.stringify(target, null, 2));
    }
} else if (ts || wasm) {
    command = process.execPath;
    args = [script];
    const kernel =
        workload in variantControls
            ? variantControls[workload as keyof typeof variantControls]
            : workload;
    const packed = /-(packed|view)$/.test(workload) || ['crc32', 'fnv1a32'].includes(kernel);
    const read = (file: string) => readFileSync(join(root, file), 'utf8');
    if (ts) {
        const modules = [kernel];
        if (kernel === 'zlib-stored') modules.push('adler32');
        for (const name of modules) {
            sourceFiles.push(name + '.ts');
            writeFileSync(join(directory, name + '.ts'), read('ts/' + name + '.ts'));
        }
        writeFileSync(
            script,
            `import {kernel} from './${kernel}.ts';\n` +
                read('ts/main.ts') +
                `\nrun(kernel,${packed});\n`,
        );
        writeFileSync(join(directory, 'command.json'), JSON.stringify({ command, args }, null, 2));
    } else {
        const wat = join(directory, 'program.wat');
        const buildArgs = [wat, '-o', join(directory, 'program.wasm')];
        const shape =
            kernel === 'mergesort'
                ? 'records'
                : kernel === 'zlib-stored'
                  ? 'stream'
                  : ['adler32', 'crc32', 'fnv1a32', ...scalarFeatures].includes(kernel)
                    ? 'scalar'
                    : 'trace';
        sourceFiles.push('program.ts');
        writeFileSync(
            script,
            read('wat/host.ts') + `\nexecute(${packed}, ${JSON.stringify(shape)});\n`,
        );
        writeFileSync(
            wat,
            [
                '(module',
                // Imports come before every definition.
                ...(kernel === 'float-format'
                    ? [read('wat/float-format.wat'), read('wat/common.wat')]
                    : [
                          read('wat/common.wat'),
                          ['adler32', 'zlib-stored'].includes(kernel) ? read('wat/adler.wat') : '',
                          ['string-build', 'word-count'].includes(kernel)
                              ? read('wat/text.wat')
                              : '',
                          read('wat/' + kernel + '.wat'),
                      ]),
                ')',
            ].join('\n'),
        );
        writeFileSync(
            join(directory, 'command.json'),
            JSON.stringify({ command: 'watr', args: buildArgs }, null, 2),
        );
        const r = spawnSync('watr', buildArgs, { encoding: 'utf8' });
        if (r.status !== 0) throw Error(r.error?.message ?? r.stderr);
        new WebAssembly.Module(readFileSync(join(directory, 'program.wasm')));
    }
} else {
    const go = implementation === 'go';
    const nativeWorkload =
        (
            {
                'heap-indexed': 'heap',
                'heap-swap': 'heap',
                'adler32-view': 'adler32-packed',
            } as Record<string, string>
        )[workload] ?? workload;
    const source = readFileSync(
        sourceOverride ?? join(root, implementation, `${nativeWorkload}.${go ? 'go' : 'c'}`),
        'utf8',
    );
    const file = join(directory, go ? 'main.go' : 'program.c');
    writeFileSync(file, source);
    command = join(directory, 'program');
    const buildArgs = go
        ? ['build', '-o', command, file]
        : [
              '-std=c11',
              '-Wall',
              '-Wextra',
              '-Werror',
              '-pedantic',
              '-O2',
              file,
              '-o',
              command,
              '-lm',
              ...(profile === 'sanitize'
                  ? [
                        '-fsanitize=address,undefined',
                        '-fno-sanitize-recover=all',
                        '-fno-omit-frame-pointer',
                    ]
                  : []),
          ];
    writeFileSync(
        join(directory, 'command.json'),
        JSON.stringify({ command: go ? 'go' : 'clang', args: buildArgs }, null, 2),
    );
    const env = { ...process.env };
    delete env.CPATH;
    delete env.C_INCLUDE_PATH;
    delete env.CPLUS_INCLUDE_PATH;
    const result = spawnSync(go ? 'go' : 'clang', buildArgs, { encoding: 'utf8', env });
    if (result.status !== 0) throw Error(result.error?.message ?? result.stderr);
}
writeFileSync(
    join(directory, 'build.json'),
    JSON.stringify(
        { command, args, sourceFiles, binaryFile, phases, workerMs: now() - start },
        null,
        2,
    ),
);
