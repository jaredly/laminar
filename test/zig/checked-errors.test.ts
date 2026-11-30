import { expect, it } from 'bun:test';
import { checkSource } from '../../src/compiler.ts';
import { compileConcreteProgram } from '../../src/concrete-ir/lower-concrete.ts';
import { wasm32Emscripten } from '../../src/backend/target.ts';
import { lowerZig } from '../../src/backends/zig/lower.ts';
import { printZig } from '../../src/backends/zig/syntax.ts';
import { buildAndRunZig } from '../../src/backends/zig/build.ts';

const sources = [
    'fn fail() { throw Bad(3) }\ntry { fail() } catch { Bad(n) -> n }',
    'fn fail() { throw Bad(3) }\nfn again() { fail() }\ntry { again() } catch { Bad(n) -> n }',
    'fn fail() { throw Bad(3) }\nfn apply(f) { f() }\ntry { apply(fail) } catch { Bad(n) -> n }',
    'fn fail(b) { if b then throw Bad(3) else 42 }\ntry { fail(false) } catch { Bad(n) -> n }',
    'fn fail() { throw Bad(3) }\ntry { try { fail() } catch { Bad(1) -> 1 } } catch { Bad(n) -> n }',
    'try { 1 / 0 } catch { DivisionByZero -> 42 }',
    'try { 1 % 0 } catch { DivisionByZero -> 42 }',
    'fn divide(a, b) { a / b }\ntry { divide(12, 3) } catch { DivisionByZero -> 42 }',
];
for (const [n, source] of sources.entries())
    it(`Zig propagates checked scalar errors ${n}`, async () => {
        const p = checkSource(source);
        const concrete = compileConcreteProgram(p, wasm32Emscripten('test'), [
            { unit: p.units.at(-1)!.id, arguments: [] },
        ]);
        const code = printZig(lowerZig(concrete));
        expect(code).not.toContain('@panic');
        await buildAndRunZig(code, { expected: [n === 7 ? 4 : n === 3 || n >= 5 ? 42 : 3] });
    }, 60000);
