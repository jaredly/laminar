import { expect, test } from 'bun:test';
import { verifyIR } from '../src/verification.ts';

const probe = `
import { checkSource, compileSource, compileWasmSource, CompileError } from './test/backend/checked-source.ts';
import { lowerC } from './src/backends/c/lower.ts';
import { lowerWasm } from './src/backends/wasm/lower.ts';
import { verifyConcreteProgram } from './src/concrete-ir/verify-concrete.ts';
import { backends } from './web/backends.ts';
import { verifyIR } from './src/verification.ts';
const compiled = compileSource('fn id(x) x\\n(id(1), id(true))', { target: backends.c.target });
const corrupted = { ...compiled.concrete(), schemaVersion: 2 };
const wasm = compileWasmSource('(1, true)');
const corruptedWasm = { ...wasm.concrete(), schemaVersion: 2 };
function rejects(action) {
    try { action(); return false; }
    catch (error) {
        if (error.code !== 'invalid-concrete-ir') throw error;
        return true;
    }
}
let sourceRejects = false;
try { checkSource('1 + true'); }
catch (error) {
    if (!(error instanceof CompileError)) throw error;
    sourceRejects = true;
}
console.log(JSON.stringify({
    sourceRejects,
    enabled: verifyIR,
    code: compiled.code,
    automaticRejects: rejects(() => lowerC(corrupted)),
    explicitRejects: rejects(() => verifyConcreteProgram(corrupted)),
    wasmBytes: Buffer.from(wasm.bytes).toString('base64'),
    wasmAutomaticRejects: rejects(() => lowerWasm(corruptedWasm)),
    wasmExplicitRejects: rejects(() => verifyConcreteProgram(corruptedWasm)),
}));
`;

function run(setting?: string) {
    const env = { ...process.env };
    delete env.LAMINAR_VERIFY_IR;
    if (setting !== undefined) env.LAMINAR_VERIFY_IR = setting;
    const child = Bun.spawnSync([process.execPath, '--eval', probe], {
        cwd: `${import.meta.dir}/..`,
        env,
        stdout: 'pipe',
        stderr: 'pipe',
    });
    expect(child.stderr.toString()).toBe('');
    expect(child.exitCode).toBe(0);
    return JSON.parse(child.stdout.toString());
}

test('the test runner enables compiler verification', () => {
    expect(verifyIR).toBe(true);
});

test('normal compilation skips assertions; opt-in verification preserves generated code', () => {
    const normal = run();
    const debug = run('1');
    expect(normal.enabled).toBe(false);
    expect(debug.enabled).toBe(true);
    expect(normal.code).toBe(debug.code);
    expect(normal.sourceRejects).toBe(true);
    expect(debug.sourceRejects).toBe(true);
    expect(normal.automaticRejects).toBe(false);
    expect(debug.automaticRejects).toBe(true);
    expect(normal.explicitRejects).toBe(true);
    expect(debug.explicitRejects).toBe(true);
    expect(normal.wasmBytes).toBe(debug.wasmBytes);
    expect(normal.wasmAutomaticRejects).toBe(false);
    expect(debug.wasmAutomaticRejects).toBe(true);
    expect(normal.wasmExplicitRejects).toBe(true);
    expect(debug.wasmExplicitRejects).toBe(true);
});
