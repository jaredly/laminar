import { executionEnabled } from './backend/backends.ts';
import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CompileError, compileLibrary } from './backend/checked-source.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';

const source = `fn inc(x) {x + 1}
greet :: (String) => String
fn greet(name) {"hi \${name}"}
fn range(n) {match dup(~n) {0 -> []; _ -> {let m = dup(~n)
 [m, ...range(n - 1)]}}}
fn sum(l) {match l {[] -> 0; [x, ...rest] -> x + sum(rest)}}
pick :: (Bool, String) => String
fn pick(b, s) {match b {true -> s; false -> "no"}}
fn len(l) {match l {[] -> 0; [x, ...rest] -> 1 + len(rest)}}
fn count(s) {len(String.charList(s))}
twice :: (String, Int) => (String, Int)
fn twice(s, n) {(s, n)}
first :: ((String, Int)) => String
fn first(p) {match p {(s, n) -> s}}
noop :: (()) => ()
fn noop(u) u
id :: (a) => a
fn id(x) x`;
const exports = ['inc', 'greet', 'range', 'sum', 'pick', 'count', 'twice', 'first', 'noop'].map(
    (name) => ({ name }),
);
const library = () => compileLibrary(source, { target: cTestTarget('test'), exports });
const failure = (work: () => unknown) => {
    try {
        work();
    } catch (error) {
        if (error instanceof CompileError) return error;
        throw error;
    }
    throw Error('Expected a compile error');
};

it('declares a host ABI for scalars, buffers and handles', () => {
    const { header, code } = library();
    for (const line of [
        'int64_t laminar_inc(int64_t arg0);',
        'laminar_string *laminar_greet(const char *arg0, size_t arg0_length);',
        'typedef struct laminar_List_Int laminar_List_Int;',
        'void laminar_drop_List_Int(laminar_List_Int *handle);',
        'laminar_List_Int *laminar_range(int64_t arg0);',
        'int64_t laminar_sum(laminar_List_Int *arg0);',
        'laminar_string *laminar_pick(bool arg0, const char *arg1, size_t arg1_length);',
        'typedef struct laminar_Tuple_String_Int laminar_Tuple_String_Int;',
        'laminar_Tuple_String_Int *laminar_twice(const char *arg0, size_t arg0_length, int64_t arg1);',
        'void laminar_noop(void);',
        'size_t laminar_live_allocations(void);',
    ])
        expect(header).toContain(line);
    // A library has no test entry point and never prints results.
    expect(code).not.toContain('int main(void)');
    expect(library().code).toBe(code);
});

it('diagnoses exports without a host contract', () => {
    const target = cTestTarget('test');
    expect(
        failure(() => compileLibrary(source, { target, exports: [{ name: 'nope' }] })).code,
    ).toBe('unknown-export');
    expect(
        failure(() => compileLibrary(source, { target, exports: [{ name: 'id' }] })).message,
    ).toBe('Export id needs 1 type argument(s)');
    const number = { tag: 'con' as const, name: 'Int', args: [] };
    expect(() =>
        compileLibrary(source, {
            target,
            exports: [{ name: 'id', symbol: 'laminar_id_number', typeArguments: [number] }],
        }),
    ).not.toThrow();
    expect(
        failure(() =>
            compileLibrary('fn inc(~x) {x := x + 1}', { target, exports: [{ name: 'inc' }] }),
        ).message,
    ).toBe('Lens parameters need a host borrow contract');
    expect(failure(() => compileLibrary(source, { target: goTarget('test'), exports })).code).toBe(
        'unsupported-export',
    );
    expect(
        failure(() =>
            compileLibrary(source, {
                target,
                exports: [{ name: 'inc' }, { name: 'sum', symbol: 'laminar_inc' }],
            }),
        ).message,
    ).toBe('Duplicate host symbol laminar_inc');
});

const host = String.raw`#include <stdio.h>
#include <string.h>
#include "laminar.h"
static void show(laminar_string *s) {
    fwrite(laminar_string_data(s), 1, laminar_string_length(s), stdout);
    putchar('\n');
    laminar_string_free(s);
}
int main(void) {
    printf("%lld\n", (long long)laminar_inc(41));
    /* Length-delimited input: the embedded NUL is data, and the host keeps its buffer. */
    char name[] = {'a', 0, 'b'};
    laminar_string *greeting = laminar_greet(name, sizeof name);
    printf("%zu %d\n", laminar_string_length(greeting), memcmp(laminar_string_data(greeting), "hi a\0b", 6));
    laminar_string_free(greeting);
    show(laminar_pick(true, "yes", 3));
    show(laminar_pick(false, "yes", 3));
    show(laminar_greet("", 0));
    printf("%lld\n", (long long)laminar_count("h\xc3\xa9!", 4));
    /* A handle passed to an export transfers ownership; drop disposes of a kept one. */
    printf("%lld\n", (long long)laminar_sum(laminar_range(4)));
    laminar_drop_List_Int(laminar_range(100));
    laminar_drop_Tuple_String_Int(laminar_twice("kept", 4, 1));
    show(laminar_first(laminar_twice("moved", 5, 2)));
    laminar_noop();
    printf("live %zu\n", laminar_live_allocations());
    return laminar_live_allocations() != 0;
}
`;

const buildHost = (directory: string) => {
    const { code, header } = library();
    writeFileSync(join(directory, 'laminar.c'), code);
    writeFileSync(join(directory, 'laminar.h'), header);
    writeFileSync(join(directory, 'host.c'), host);
};
const env = { ...process.env };
delete env.CPATH;
delete env.C_INCLUDE_PATH;

(executionEnabled('native') ? it : it.skip)(
    'runs a native C host against the library',
    () => {
        const directory = mkdtempSync(join(tmpdir(), 'laminar-host-'));
        buildHost(directory);
        const flags = [
            '-std=c11',
            '-Wall',
            '-Wextra',
            '-Werror',
            '-pedantic',
            '-fsanitize=address,undefined',
            '-fno-sanitize-recover=all',
        ];
        const build = spawnSync('clang', [...flags, 'host.c', 'laminar.c', '-o', 'host', '-lm'], {
            cwd: directory,
            encoding: 'utf8',
            env,
        });
        expect(build.stderr).toBe('');
        const run = spawnSync(join(directory, 'host'), { encoding: 'utf8' });
        expect([run.status, run.stdout]).toEqual([
            0,
            '42\n6 0\nyes\nno\nhi \n3\n10\nmoved\nlive 0\n',
        ]);
        rmSync(directory, { recursive: true });
    },
    60000,
);

const emcc = executionEnabled('wasm32');
(emcc ? it : it.skip)(
    'refreshes Wasm memory views after an export grows memory',
    () => {
        const directory = mkdtempSync(join(tmpdir(), 'laminar-wasm-host-'));
        buildHost(directory);
        const exported = [
            '_laminar_greet',
            '_laminar_string_data',
            '_laminar_string_length',
            '_laminar_string_free',
            '_laminar_live_allocations',
            '_malloc',
            '_free',
        ];
        const build = spawnSync(
            'emcc',
            [
                '-std=c11',
                '-Wall',
                '-Wextra',
                '-Werror',
                'laminar.c',
                '-o',
                'laminar.js',
                '-sENVIRONMENT=node',
                '-sMODULARIZE',
                '-sALLOW_MEMORY_GROWTH=1',
                `-sEXPORTED_FUNCTIONS=${exported.join(',')}`,
                '-sEXPORTED_RUNTIME_METHODS=HEAPU8',
            ],
            { cwd: directory, encoding: 'utf8', env: { ...env, SDKROOT: undefined } },
        );
        expect(build.status).toBe(0);
        writeFileSync(
            join(directory, 'host.cjs'),
            `const create = require('./laminar.js');
create().then((m) => {
    const size = 24 << 20;
    const input = m._malloc(size);
    m.HEAPU8.fill(120, input, input + size);
    const before = m.HEAPU8;
    // The export copies its input and builds a larger result, growing memory.
    const result = m._laminar_greet(input, size);
    m._free(input);
    const grew = before.byteLength === 0 || before.buffer !== m.HEAPU8.buffer;
    // Views taken before the call are stale; read through the current one.
    const data = m._laminar_string_data(result), length = m._laminar_string_length(result);
    const text = Buffer.from(m.HEAPU8.subarray(data, data + 8)).toString();
    m._laminar_string_free(result);
    console.log(JSON.stringify({ grew, length, text, live: m._laminar_live_allocations() }));
});
`,
        );
        const run = spawnSync('node', ['host.cjs'], { cwd: directory, encoding: 'utf8' });
        expect(JSON.parse(run.stdout)).toEqual({
            grew: true,
            length: (24 << 20) + 3,
            text: 'hi xxxxx',
            live: 0,
        });
        rmSync(directory, { recursive: true });
    },
    120000,
);

it('emits a library and header from the command line', () => {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-lib-cli-'));
    const file = join(directory, 'lib.lm');
    writeFileSync(file, 'fn inc(x) {x + 1}\n');
    const cli = join(import.meta.dir, '../cli/laminar.ts');
    const header = join(directory, 'lib.h');
    const run = spawnSync(
        'bun',
        [
            cli,
            'emit',
            file,
            '--target',
            'native',
            '--export',
            'inc',
            '--header',
            header,
            '-o',
            join(directory, 'lib.c'),
        ],
        { encoding: 'utf8' },
    );
    expect([run.status, run.stderr]).toEqual([0, '']);
    expect(readFileSync(header, 'utf8')).toContain('int64_t laminar_inc(int64_t arg0);');
    const missing = spawnSync('bun', [cli, 'emit', file, '--export', 'inc'], { encoding: 'utf8' });
    expect(missing.stderr).toStartWith('--export needs emit and --header');
    rmSync(directory, { recursive: true });
});

const members = `type Point := {x: Int, y: Int}
const greeting = "hello"
impl Point {
    const origin = Point.{x: 0, y: 0}
    make :: (Int, Int) => Point
    fn make(x, y) { Point.{x: x, y: y} }
    total :: (Point) => Int
    fn total(p) {
        let Point.{x, y} = p
        x + y
    }
    type Names := List(String)
    impl Names {
        const usual = Names.(["a", "b"])
        count :: (Point.Names) => Int
        fn count(names) {
            let Names.(items) = names
            length(items)
        }
    }
}
fn length(items) {match items {[] -> 0; [_, ...rest] -> 1 + length(rest)}}`;
const memberExports = [
    'greeting',
    'Point.origin',
    'Point.make',
    'Point.total',
    'Point.Names.usual',
    'Point.Names.count',
].map((name) => ({ name }));
const memberLibrary = () =>
    compileLibrary(members, { target: cTestTarget('test'), exports: memberExports });

it('exports members and constants under symbols without dots', () => {
    const { header, code } = memberLibrary();
    for (const line of [
        // A constant is a function of no arguments, whose every result is the host's own.
        'laminar_string *laminar_greeting(void);',
        'laminar_Point *laminar_Point_origin(void);',
        'laminar_Point *laminar_Point_make(int64_t arg0, int64_t arg1);',
        'int64_t laminar_Point_total(laminar_Point *arg0);',
        'typedef struct laminar_Point_Names laminar_Point_Names;',
        'void laminar_drop_Point_Names(laminar_Point_Names *handle);',
        'laminar_Point_Names *laminar_Point_Names_usual(void);',
        'int64_t laminar_Point_Names_count(laminar_Point_Names *arg0);',
    ])
        expect(header).toContain(line);
    expect(header).not.toMatch(/laminar_\w*\./);
    expect(code).not.toMatch(/\blaminar_\w*\.\w/);
});

it('refuses two exports that would take one default symbol', () => {
    // A member's dot is written `_`, which a name of the user's own may already have.
    const source = `type A := Int
type A_b := Int
impl A { fn b_c() { 1 } }
impl A_b { fn c() { 2 } }`;
    const target = cTestTarget('test');
    expect(
        failure(() =>
            compileLibrary(source, { target, exports: [{ name: 'A.b_c' }, { name: 'A_b.c' }] }),
        ).message,
    ).toBe('Duplicate host symbol laminar_A_b_c');
    const { header } = compileLibrary(source, {
        target,
        exports: [{ name: 'A.b_c' }, { name: 'A_b.c', symbol: 'laminar_other' }],
    });
    expect(header).toContain('int64_t laminar_A_b_c(void);');
    expect(header).toContain('int64_t laminar_other(void);');
});

it('refuses a nested type whose handle another type already names', () => {
    const source = `type G := Int
type G_R := {n: Int}
impl G {
    type R := {s: Int}
    fn make() { R.{s: 1} }
}
fn other() { G_R.{n: 2} }`;
    expect(
        failure(() =>
            compileLibrary(source, {
                target: cTestTarget('test'),
                exports: [{ name: 'G.make' }, { name: 'other' }],
            }),
        ).message,
    ).toBe('Duplicate host symbol laminar_G_R');
});

const memberHost = String.raw`#include <stdio.h>
#include "laminar.h"
static void show(laminar_string *s) {
    fwrite(laminar_string_data(s), 1, laminar_string_length(s), stdout);
    putchar('\n');
    laminar_string_free(s);
}
int main(void) {
    /* Each call of a constant builds a value of its own. */
    show(laminar_greeting());
    show(laminar_greeting());
    printf("%lld\n", (long long)laminar_Point_total(laminar_Point_origin()));
    printf("%lld\n", (long long)laminar_Point_total(laminar_Point_make(2, 3)));
    printf("%lld\n", (long long)laminar_Point_Names_count(laminar_Point_Names_usual()));
    laminar_drop_Point_Names(laminar_Point_Names_usual());
    laminar_drop_Point(laminar_Point_origin());
    printf("live %zu\n", laminar_live_allocations());
    return laminar_live_allocations() != 0;
}
`;

(process.env.LAMINAR_EXEC ? it : it.skip)(
    'runs a native C host against exported members and constants',
    () => {
        const directory = mkdtempSync(join(tmpdir(), 'laminar-member-host-'));
        const { code, header } = memberLibrary();
        writeFileSync(join(directory, 'laminar.c'), code);
        writeFileSync(join(directory, 'laminar.h'), header);
        writeFileSync(join(directory, 'host.c'), memberHost);
        const build = spawnSync(
            'clang',
            [
                '-std=c11',
                '-Wall',
                '-Wextra',
                '-Werror',
                '-pedantic',
                '-fsanitize=address,undefined',
                '-fno-sanitize-recover=all',
                'host.c',
                'laminar.c',
                '-o',
                'host',
                '-lm',
            ],
            { cwd: directory, encoding: 'utf8', env },
        );
        expect(build.stderr).toBe('');
        const run = spawnSync(join(directory, 'host'), { encoding: 'utf8' });
        expect([run.status, run.stdout]).toEqual([0, 'hello\nhello\n0\n5\n2\nlive 0\n']);
        rmSync(directory, { recursive: true });
    },
    60000,
);
