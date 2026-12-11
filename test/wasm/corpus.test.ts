import { afterAll, expect, it } from 'bun:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordDefaultSamples } from '../backend/record-default-samples.ts';
import { samples } from '../backend/execution-samples.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';
import { normalize } from '../backend/backends.ts';
import { executeTypedProgram } from '../../src/eval-typed.ts';
import { compileWasmSource } from '../backend/checked-source.ts';
import { runWasm } from '../../src/backends/wasm/run.ts';

const nodeCases: { name: string; bytes: string; expected: unknown[]; output: string }[] = [];
for (const sample of [...samples, ...recordDefaultSamples]) {
    // These fixtures exercise host stdin or real files, outside the standalone profile.
    const hostIO = sample.stdin !== undefined || sample.fileBytes !== undefined;
    it(`${hostIO ? 'rejects host I/O: ' : ''}${sample.name}`, () => {
        const source = checkedEntry(sample.source);
        if (hostIO) {
            expect(() => compileWasmSource(source)).toThrow(/has no wasm implementation/);
            return;
        }
        const compiled = compileWasmSource(source);
        const expected = [returned(sample.expected)],
            output = sample.output ?? '';
        expect(
            normalize(executeTypedProgram(compiled.program, { stdout: () => {}, seed: 7 })),
        ).toEqual(expected[0]);
        const result = runWasm(compiled.bytes, { seed: 7 });
        expect(result.results).toEqual(expected);
        expect(result.output).toBe(output);
        nodeCases.push({
            name: sample.name,
            bytes: Buffer.from(compiled.bytes).toString('base64'),
            expected,
            output,
        });
    });
}

// The same binaries run under V8, independently of Bun's Wasm engine. Bundle only the
// browser-safe host adapter; Node needs no TypeScript transformer at runtime.
afterAll(async () => {
    const directory = await mkdtemp(join(tmpdir(), 'laminar-wasm-node-'));
    const built = await Bun.build({
        entrypoints: [join(import.meta.dir, '../../src/backends/wasm/run.ts')],
        target: 'browser',
        format: 'esm',
        outdir: directory,
    });
    expect(built.success).toBe(true);
    await writeFile(join(directory, 'cases.json'), JSON.stringify(nodeCases));
    await writeFile(
        join(directory, 'runner.mjs'),
        `
import { readFileSync } from 'node:fs';
import { runWasm } from './run.js';
const cases = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url)));
for (const sample of cases) {
  const got = runWasm(new Uint8Array(Buffer.from(sample.bytes, 'base64')), { seed: 7 });
  if (JSON.stringify(got.results) !== JSON.stringify(sample.expected) || got.output !== sample.output)
    throw Error(sample.name + ': ' + JSON.stringify({results:got.results,output:got.output}));
}
console.log('Direct Wasm: ' + cases.length + ' shared programs passed on Node ' + process.version);
`,
    );
    const child = Bun.spawn(['node', join(directory, 'runner.mjs')], {
        stdout: 'pipe',
        stderr: 'pipe',
    });
    const [status, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
    ]);
    if (status !== 0) throw Error(`${stderr}\nArtifacts: ${directory}`);
    console.log(stdout.trim());
    await rm(directory, { recursive: true });
}, 60000);
