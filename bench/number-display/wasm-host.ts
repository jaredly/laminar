// Runs one direct Wasm module in a fresh process, for the runner to time. It prints the program's
// output on stdout, and on stderr a line `memory-bytes <n>` with the module's linear memory size
// at exit (the arena is never shrunk, so this is the most memory the run reached).
import { readFileSync } from 'node:fs';
import { runWasm } from '../../src/backends/wasm/run.ts';

const bytes = new Uint8Array(readFileSync(process.argv[2]!));
const { text, instance } = runWasm(bytes);
process.stdout.write(text.replaceAll('\x1e', ''));
const memory = instance.exports.memory as WebAssembly.Memory;
process.stderr.write(`memory-bytes ${memory.buffer.byteLength}\n`);
