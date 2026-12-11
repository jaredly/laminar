import { expect, it } from 'bun:test';
import { compileSource } from '../backend/checked-source.ts';
import { wasm32Emscripten } from '../../src/backend/target.ts';
import { expectRun, executionEnabled } from '../backend/backends.ts';
const compile = (source: string) =>
    compileSource(source, { target: wasm32Emscripten('test') }).code;
const execute = executionEnabled('native') ? it : it.skip;

it('omits unused layout definitions, forwards and direct-call ABI typedefs', () => {
    const code = compile('true');
    expect(code).not.toContain('typedef');
    expect(code).not.toContain('struct ');
    expect(code).toContain('bool entry(void *environment)');
});

it('retains recursive union payloads and types used only by callable signatures', () => {
    const list = compile('[1, 2, 3]');
    expect(list).toContain('typedef struct List_Int List_Int;');
    expect(list).toContain('struct Tuple_Int_List_Int { int64_t item0; List_Int item1; };');
    expect(list).toContain('Unit v0; Tuple_Int_List_Int *v1;');
    const callable = compile('fn maker(n) {fn (x) {n + x}}\nmaker(2)(3)');
    expect(callable).toMatch(
        /typedef int64_t \(\*Func_int64_t_to_int64_t_\w+\)\(void \*, int64_t\);/,
    );
    expect(callable).not.toContain('struct Environment_Empty');
});

execute(
    'C type reachability preserves returned captured callables',
    () => expectRun('native', 'fn maker(n) {fn (x) {n + x}}\nmaker(2)(3)', { expected: 5 }),
    60000,
);
