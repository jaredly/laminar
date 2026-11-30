// Separate, explicitly instrumented Go CPU profile; never a timing binary.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const [build, inputPath, destination] = process.argv.slice(2);
if (!build || !inputPath || !destination)
    throw Error('usage: profile.ts <Go build directory> <input> <fresh output directory>');
const out = resolve(destination);
mkdirSync(out, { recursive: true });
const source = readFileSync(join(build, 'main.go'), 'utf8')
    .replace('package main', 'package main\nimport (profilepprof "runtime/pprof"; profileos "os")')
    .replace(
        'func main() {',
        'func main() {\n profileFile, profileError := profileos.Create("cpu.pprof"); if profileError != nil {panic(profileError)}; if profileError = profilepprof.StartCPUProfile(profileFile); profileError != nil {panic(profileError)}; defer profileFile.Close(); defer profilepprof.StopCPUProfile()',
    );
if (!source.includes('profileFile,')) throw Error('main adapter not found');
writeFileSync(join(out, 'main.go'), source);
const buildResult = spawnSync('go', ['build', '-o', join(out, 'program'), join(out, 'main.go')], {
    encoding: 'utf8',
    timeout: 120000,
});
if (buildResult.status !== 0) throw Error(buildResult.stderr);
const result = spawnSync(join(out, 'program'), [], {
    input: readFileSync(inputPath),
    cwd: out,
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 32 * 1024 * 1024,
});
writeFileSync(join(out, 'stdout'), result.stdout ?? '');
writeFileSync(join(out, 'stderr'), result.stderr ?? '');
if (result.status !== 0) throw Error('profile run failed');
const top = spawnSync(
    'go',
    ['tool', 'pprof', '-top', join(out, 'program'), join(out, 'cpu.pprof')],
    { encoding: 'utf8', timeout: 120000 },
);
writeFileSync(join(out, 'top.txt'), top.stdout + top.stderr);
console.log(top.stdout);
if (top.status !== 0) process.exitCode = 1;
