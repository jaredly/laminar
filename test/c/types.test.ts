import { expect, it } from 'bun:test';
import { compileSource } from '../backend/checked-source.ts';
import { cTestTarget } from '@/test/backend/test-target.ts';
import { expectRun, executionEnabled } from '../backend/backends.ts';
const compile = (source: string) => compileSource(source, { target: cTestTarget('test') }).code;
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
    const callable = compile('fn maker(mut n) {fn (mut x) {n + x}}\nmaker(2)(3)');
    expect(callable).toMatch(
        /typedef int64_t \(\*Func_int64_t_to_int64_t_\w+\)\(void \*, int64_t\);/,
    );
    expect(callable).not.toContain('struct Environment_Empty');
});

execute(
    'C type reachability preserves returned captured callables',
    () => expectRun('native', 'fn maker(mut n) {fn (mut x) {n + x}}\nmaker(2)(3)', { expected: 5 }),
    60000,
);

it('keeps a type only for the code that is kept', () => {
    // The thin-update program builds a capture-free callable value that nothing reads.
    const code = compile('fn inc(mut ~x) {x := x + 1}\n{let mut x = 1\n inc(~x)\n x}');
    expect(code).not.toContain('Callable_Value');
    expect(code).toContain('struct Lens_int64_t');
});

it('attributes a shared helper signature to the helper, not its first caller', () => {
    // `print` and `drop` of the entry result share one helper per union; both stay declared.
    const code = compile('[1, 2, 3]');
    expect(code).toMatch(/void print_List_Int\(List_Int value\)/);
    expect(code).toMatch(/Unit drop_List_Int\(List_Int value\)/);
});
