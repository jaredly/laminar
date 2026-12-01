import { checkedEntry } from '../../src/entry-boundary.ts';
// Invoked in a fresh Bun process by the runner. Never part of execution samples.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
const compilerRoot = process.env.LAMINAR_BENCH_COMPILER_ROOT ?? resolve(import.meta.dir, '../..');
const { checkSource, compileProgram, buildCompiled } = await import(
    pathToFileURL(join(compilerRoot, 'src/compiler.ts')).href
);
const { detectTarget } = await import(
    pathToFileURL(join(compilerRoot, 'src/backend/host.ts')).href
);
const [implementation, workload, output, profile = 'timing', sourceOverride] = process.argv.slice(
    2,
) as [string, string, string, string?, string?];
const root = resolve(import.meta.dir);
const directory = resolve(output);
const now = () => performance.now();
const start = now();
let command: string,
    args: string[] = [];
const phases: Record<string, number> = {};
if (implementation.startsWith('laminar')) {
    const target = detectTarget(implementation === 'laminar-c' ? 'native' : 'go');
    const rawSource = sourceOverride
        ? readFileSync(sourceOverride, 'utf8')
        : readFileSync(join(root, 'laminar/io.lm'), 'utf8') +
          '\n' +
          readFileSync(join(root, `laminar/${workload}.lm`), 'utf8');
    const source = checkedEntry(rawSource);
    writeFileSync(join(directory, 'source.lm'), source);
    let at = now();
    const program = checkSource(source);
    phases.frontendMs = now() - at;
    at = now();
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
    JSON.stringify({ command, args, phases, workerMs: now() - start }, null, 2),
);
