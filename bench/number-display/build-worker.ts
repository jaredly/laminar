// Builds one program for one target. Invoked by run.ts in a fresh process, up to four at once.
// Usage: bun build-worker.ts <c|go|wasm> <set> <format|control|check> <rounds> <directory>
// Prints one JSON line: { "program": <path to executable or module>, "bytes": <its size>, "buildMs": n }.
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildCompiled, compileSource, compileWasmSource } from '@/src/compiler.ts';
import { defaultPlatformSelection } from '@/src/default-platform.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { programSource, type Mode, type SetName } from './sources.ts';

const [targetName, setName, mode, roundsText, directoryText] = process.argv.slice(2) as [
    string,
    SetName,
    Mode,
    string,
    string,
];
const directory = resolve(directoryText);
mkdirSync(directory, { recursive: true });
const source = programSource(setName, mode, Number(roundsText));
writeFileSync(join(directory, 'program.lm'), source);
const start = performance.now();
let program: string;
if (targetName === 'wasm') {
    const compiled = compileWasmSource(source, {
        platform: defaultPlatformSelection(),
        optimization: { optimize: true },
        maxMemoryPages: 16384,
    });
    program = join(directory, 'program.wasm');
    writeFileSync(program, compiled.bytes);
} else if (targetName === 'c' || targetName === 'go') {
    const target = detectTarget(targetName === 'c' ? 'native' : 'go');
    const compiled = compileSource(source, { target, platform: defaultPlatformSelection() });
    program = buildCompiled(compiled, target, {
        directory,
        optimize: true,
        sanitize: false,
    }).command;
} else throw new Error(`unknown target ${targetName}`);
// Windows runs only files named *.exe. Go writes the bare name, so the build gets a copy with the suffix.
if (process.platform === 'win32' && !program.endsWith('.exe')) {
    if (existsSync(program)) copyFileSync(program, program + '.exe');
    program += '.exe';
}
const buildMs = performance.now() - start;
console.log(JSON.stringify({ program, bytes: statSync(program).size, buildMs }));
