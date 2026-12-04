// Stage 2 of docs/plans/deferred-type-errors-plan.md: signed definitions that fail to check
// are published as trapping stubs. Compiled backends run when selected, as in the corpus
// (`LAMINAR_BACKENDS=reference,linear,native,go,ts`); the reference always runs.
import { describe, expect, it, spyOn } from 'bun:test';
import { executionEnabled, selectedBackends } from './backend/backends.ts';
import { detectTarget } from '../src/backend/host.ts';
import { goTarget, wasm32Emscripten } from '../src/backend/target.ts';
import { buildAndRun } from '../src/backends/c/build.ts';
import { buildAndRunGo } from '../src/backends/go/build.ts';
import { runJs } from '../src/backends/js/emit.ts';
import { buildTs } from '../src/backends/ts/build.ts';
import {
    CompileError,
    checkSourceWithItems,
    compileLibrary,
    compileLinear,
    compileLinearWithDiagnostics,
    compileSource,
    compileTs,
} from '../src/compiler.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { Checker } from '../src/frontend/check.ts';
import { checkTests } from '../src/frontend.ts';
import { MemoryModuleHost } from '../src/modules.ts';

type Case = {
    source: string;
    /** Codes of the retained diagnostics, in order. */
    diagnostics: string[];
    /** The code of the trap the program reaches, if it reaches one. */
    trap?: string;
    /** What it prints before it ends. */
    output?: string;
    /** The linear backend has no dependencies. */
    linear?: false;
};

const bad = `bad :: (Int) => Int
fn bad(x) { "no" }
`;
const badNullary = `bad :: () ={x: Int}> Int
fn bad() { "no" }
`;
/** A mutual group in which only `odd` is wrong. */
const parity = `even :: (Int) => Bool
fn even(n) {
    match !n {
        0 -> true
        _ -> odd(n - 1)
    }
}
odd :: (Int) => Bool
fn odd(n) {
    match !n {
        0 -> "x"
        _ -> even(n - 1)
    }
}
`;
const mismatch = ['type-mismatch'];

const cases: Record<string, Case> = {
    'unused broken function': { source: `${bad}1`, diagnostics: mismatch },
    'called broken function': {
        source: `${bad}bad(1)`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'arguments run before the stub traps': {
        source: `${bad}fn arg() {
    try { print("arg") } catch { _ -> () }
    1
}
bad(arg())`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
        output: 'arg\n',
    },
    'function value that is never called': {
        source: `${bad}fn get() { bad }
{
    let f = get()
    3
}`,
        diagnostics: mismatch,
    },
    'function value that is called': {
        source: `${bad}fn use(f) { f(1) }
use(bad)`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'broken higher-order function': {
        source: `bad :: ((Int) => Int) => Int
fn bad(f) { "no" }
fn inc(x) { x + 1 }
bad(inc)`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'refutable parameters are not inspected': {
        source: `bad :: ((Int, Int)) => Int
fn bad((a, b)) { "no" }
bad((1, 2))`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'unused constant': { source: `bad :: Int\nconst bad = "no"\n1`, diagnostics: mismatch },
    'used constant': {
        source: `bad :: Int\nconst bad = "no"\nbad + 1`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'unused generic': {
        source: `bad :: (a, b) => a\nfn bad(x, y) { y }\n1`,
        diagnostics: mismatch,
    },
    'called generic at two types': {
        source: `bad :: (a) => a
fn bad(x) { 1 + true }
fn go() {
    match false {
        true -> {
            let s = bad("s")
            bad(1)
        }
        false -> 2
    }
}
go()`,
        diagnostics: mismatch,
    },
    'declared throws': {
        source: `bad :: (Int) ={[Boom]}> Int
fn bad(x) { "no" }
fn go() {
    try { bad(1) } catch { Boom -> 2 }
}
go()`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'declared needs, held by a caller with more': {
        source: `${badNullary}fn use(f) { #y + f() }
fn go() {
    inject x = 1
    inject y = 2
    use(bad)
}
go()`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
        linear: false,
    },
    'lens argument': {
        source: `bad :: (~String) => Int
fn bad(~x) { "no" }
fn go() {
    let a = "a"
    bad(~a)
}
go()`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'lens result': {
        source: `bad :: (~String) => ~String
fn bad(~x) { ~{ let y = 1 + true
    x } }
fn go() {
    let a = "a"
    {
        let m = ~bad(~a)
        m := "z"
        ()
    }
    a
}
go()`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'self recursion': {
        source: `f :: (Int) => Int
fn f(n) {
    match !n {
        0 -> "x"
        _ -> f(n - 1)
    }
}
f(1)`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
    'valid member of a recursive group': {
        source: `${parity}even(0)`,
        diagnostics: mismatch,
    },
    'broken member of a recursive group': {
        source: `${parity}even(1)`,
        diagnostics: mismatch,
        trap: 'type-mismatch',
    },
};

type Trapped = { message: string; source: { file: string; span: { start: number } } };

const stdoutOf = (work: () => void) => {
    try {
        work();
        return undefined;
    } catch (error) {
        return error as { code?: string; diagnostic?: { code: string }; message: string };
    }
};

function inProcess(run: (stdout: (text: string) => void) => void, expected: Case) {
    let output = '';
    const error = stdoutOf(() => run((text) => (output += text)));
    expect(error?.diagnostic?.code ?? error?.code).toBe(expected.trap);
    expect(output).toBe(expected.output ?? '');
}

describe('signed stubs', () => {
    for (const [name, expected] of Object.entries(cases)) {
        describe(name, () => {
            it('is rejected by strict checking', () => {
                expect(() => checkSourceWithItems(expected.source)).toThrow(CompileError);
            });
            it('runs in the reference evaluator', () => {
                const checked = checkSourceWithItems(expected.source, { typeErrors: 'defer' });
                expect(checked.diagnostics.map((d) => d.code)).toEqual(expected.diagnostics);
                inProcess((stdout) => executeTypedProgram(checked.program, { stdout }), expected);
            });
            it.skipIf(expected.linear === false)('runs in the linear backend', () => {
                const compiled = compileLinearWithDiagnostics(expected.source, {
                    typeErrors: 'defer',
                });
                expect(compiled.diagnostics.map((d) => d.code)).toEqual(expected.diagnostics);
                inProcess((stdout) => runJs(compiled.program, { stdout }), expected);
            });
            const compiled = (target: ReturnType<typeof detectTarget>) =>
                compileSource(expected.source, { target, typeErrors: 'defer' });
            it('emits C and Go', () => {
                for (const target of [detectTarget('native'), goTarget('test')])
                    expect(compiled(target).diagnostics.map((d) => d.code)).toEqual(
                        expected.diagnostics,
                    );
            });
            const native = async (work: Promise<unknown>) => {
                if (!expected.trap) await work;
                else await expect(work).rejects.toThrow(`laminar trap [${expected.trap}]`);
            };
            it.skipIf(!executionEnabled('native'))(
                'runs natively',
                () => {
                    const target = detectTarget('native');
                    return native(
                        buildAndRun(compiled(target).code, { compiler: 'clang', target }),
                    );
                },
                90_000,
            );
            it.skipIf(!executionEnabled('go'))(
                'runs as Go',
                () => native(buildAndRunGo(compiled(goTarget('test')).code)),
                90_000,
            );
        });
    }

    it.skipIf(!selectedBackends().includes('ts'))(
        'runs as TypeScript',
        () => {
            const samples = Object.values(cases).map((c, i) => ({
                name: `case${i}`,
                source: compileTs(checkSourceWithItems(c.source, { typeErrors: 'defer' }).program)
                    .code,
            }));
            const build = buildTs(samples, ['bun']);
            try {
                expect(build.runs.map((r) => (r.result as { trap?: string })?.trap)).toEqual(
                    Object.values(cases).map((c) => c.trap),
                );
            } finally {
                build.cleanup();
            }
        },
        180_000,
    );

    it('keeps dual-mode ownership contracts', () => {
        const source = `// laminar: dual
type linear Token := Int
bad :: (mut Token) => Int
fn bad(mut t) { "no" }
shared :: (a) => a
fn shared(x) { 1 + true }
fn go() { bad(Token.(1)) }
go()`;
        const checked = checkSourceWithItems(source, { typeErrors: 'defer' });
        expect(checked.diagnostics.map((d) => d.code)).toEqual(['type-mismatch', 'type-mismatch']);
        inProcess((stdout) => executeTypedProgram(checked.program, { stdout }), {
            source,
            diagnostics: [],
            trap: 'type-mismatch',
        });
        compileSource(source, { target: detectTarget('native'), typeErrors: 'defer' });
    });

    it('reports where the trap came from', () => {
        const { program } = checkSourceWithItems(`${bad}bad(1)`, { typeErrors: 'defer' });
        const error = stdoutOf(() => executeTypedProgram(program)) as unknown as Trapped;
        expect(error.message).toContain('the result of `bad` must be `Int`');
        expect(error.source.span.start).toBe(bad.indexOf('"no"'));
    });

    it('lists each member of a group that is wrong, and describes every item', () => {
        const source = `${parity.replace('0 -> true', '0 -> 1')}1`;
        const checked = checkSourceWithItems(source, { typeErrors: 'defer' });
        expect(checked.diagnostics).toHaveLength(2);
        expect(checked.items.map((i) => [i.name, i.type])).toEqual([
            ['even', '(Int) => Bool'],
            ['odd', '(Int) => Bool'],
            ['entry', 'Int'],
        ]);
    });

    it('does not change how a valid program checks', () => {
        const source = parity.replace('0 -> "x"', '0 -> false') + 'even(3)';
        expect(checkSourceWithItems(source, { typeErrors: 'defer' }).program).toEqual(
            checkSourceWithItems(source).program,
        );
    });

    it('exports a trapping host function for a valid signature', () => {
        const library = compileLibrary(`${bad}1`, {
            target: wasm32Emscripten('test'),
            exports: [{ name: 'bad' }],
            typeErrors: 'defer',
        });
        expect(library.diagnostics.map((d) => d.code)).toEqual(mismatch);
        expect(library.header).toContain('bad');
    });

    it('keeps recovered definitions in test programs, and rejects blocks strict', () => {
        const source = `${bad}test "unrelated" { () }
rejects "type-mismatch" {
    fn other() { 1 + true }
}`;
        const results = checkTests(source, { typeErrors: 'defer' });
        expect(results).toHaveLength(2);
        const [test, rejection] = results;
        expect('program' in test!).toBe(true);
        if ('program' in test!) executeTypedProgram(test.program);
        expect((rejection as { failure?: unknown }).failure).toBeUndefined();
    });
});

describe('modules', () => {
    const lib = `type Lib := Int
impl Lib {
    broken :: (Int) => Lib
    fn broken(x) { x }
    fn fine(x) { x + 1 }
}`;
    const options = () => ({
        host: new MemoryModuleHost({ '/app/Lib.lm': lib }),
        source: { id: '/app/main.lm', path: '/app/main.lm' },
    });

    it('keeps valid exports beside a recovered one', () => {
        const source = 'import Lib\nLib.fine(1)';
        expect(() => checkSourceWithItems(source, options())).toThrow(CompileError);
        const checked = checkSourceWithItems(source, { ...options(), typeErrors: 'defer' });
        expect(checked.diagnostics.map((d) => d.code)).toEqual(mismatch);
        expect(String(executeTypedProgram(checked.program))).toBe('2');
        inProcess(
            (stdout) =>
                runJs(compileLinear(source, { ...options(), typeErrors: 'defer' }), { stdout }),
            { source, diagnostics: [] },
        );
    });

    it('builds test programs that include a recovered import', () => {
        const [test] = checkTests('import Lib\ntest "unrelated" { () }', {
            ...options(),
            typeErrors: 'defer',
        });
        expect('program' in test!).toBe(true);
        if ('program' in test!) executeTypedProgram(test.program);
    });

    it('traps in the imported file, in the names diagnostics use', () => {
        const source = 'import Lib\n{\n    let x = Lib.broken(1)\n    2\n}';
        const checked = checkSourceWithItems(source, { ...options(), typeErrors: 'defer' });
        const error = stdoutOf(() => executeTypedProgram(checked.program)) as unknown as Trapped;
        expect(error.message).toBe(checked.diagnostics[0]!.message);
        expect(error.message).not.toContain('@');
        expect(error.source.file).toBe('/app/Lib.lm');
        compileSource(source, {
            ...options(),
            target: detectTarget('native'),
            typeErrors: 'defer',
        });
    });
});

describe('what still blocks emission', () => {
    const defer = (source: string) => () => checkSourceWithItems(source, { typeErrors: 'defer' });
    const code = (work: () => unknown) => {
        try {
            work();
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            return (error as CompileError).diagnostics.map((d) => d.code);
        }
        return [];
    };

    it('parse and import failures', () => {
        expect(code(defer(`${bad}1 +`))).toContain('syntax');
        expect(code(defer(`import Missing\n${bad}1`))).toEqual(['import-loader-required']);
        expect(
            code(() =>
                checkSourceWithItems('import Missing\n1', {
                    typeErrors: 'defer',
                    host: new MemoryModuleHost({}),
                    source: { id: '/app/main.lm', path: '/app/main.lm' },
                }),
            ),
        ).not.toEqual([]);
    });

    it('a signature that is not a valid interface', () => {
        expect(code(defer(`bad :: (Nope) => Int\nfn bad(x) { 1 }\n1`))).toEqual(['unknown-type']);
        expect(code(defer(`bad :: (Int) => Int\nfn bad(x, y) { 1 }\n1`))).not.toEqual([]);
        expect(
            code(defer(`a :: () => Int\nfn a() { 1 }\na :: () => Int\nfn a() { 2 }\n1`)),
        ).toEqual(['duplicate-definition']);
    });

    // Stages 3 and 4 give these a recovery; until then they must not emit.
    it('failures with no signature to stand in', () => {
        expect(code(defer('fn bad() { 1 + true }\n1'))).toEqual(mismatch);
        expect(code(defer(`${bad}1 + true`))).toEqual(['type-mismatch', 'type-mismatch']);
    });

    it('compiler invariant failures, even beside a type error', () => {
        const spy = spyOn(Checker.prototype, 'checkGroup').mockImplementation(() => {
            throw new Error('invariant');
        });
        try {
            expect(code(defer(`${bad}1`))).toContain('internal');
        } finally {
            spy.mockRestore();
        }
    });

    it('strict compilation, which is the default', () => {
        expect(code(() => compileSource(`${bad}1`, { target: detectTarget('native') }))).toEqual(
            mismatch,
        );
        expect(code(() => compileLinear(`${bad}1`))).toEqual(mismatch);
    });
});
