/** Reproducible small cache probe: each invocation checks/emits all eight cases again. */
import { performance } from 'node:perf_hooks';
import { compileSource } from '../src/compiler.ts';
import { detectTarget } from '../src/backend/host.ts';
import { buildAndRun } from '../src/backends/c/build.ts';
import { buildAndRunGo } from '../src/backends/go/build.ts';
const [backend, variant = 'baseline'] = process.argv.slice(2);
if (!['native', 'go'].includes(backend) || !['baseline', 'partial', 'wrong'].includes(variant))
    throw Error('Usage: bun bench/backend-cache.ts native|go [baseline|partial|wrong]');
const target = detectTarget(backend as 'native' | 'go');
let emissionMs = 0;
const at = performance.now();
for (let i = 0; i < 8; i++) {
    const value = i + (variant === 'partial' && i === 0 ? 100 : 0);
    const source = `{let x = ${value}\n let f = fn (y) {y + 1}\n f(x)}`;
    const checking = performance.now();
    const { code } = compileSource(source, { target });
    emissionMs += performance.now() - checking;
    const expected = [variant === 'wrong' && i === 0 ? -1 : value + 1];
    if (backend === 'go') await buildAndRunGo(code, { target, expected });
    else {
        await buildAndRun(code, { target, compiler: 'clang', sanitize: true, expected });
        await buildAndRun(code, { target, compiler: 'clang', optimize: true, expected });
    }
}
console.log(
    JSON.stringify({
        backend,
        variant,
        cases: 8,
        buildsRequested: backend === 'go' ? 8 : 16,
        checkingAndEmissionMs: emissionMs,
        wallMs: performance.now() - at,
    }),
);
