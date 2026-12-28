import { diSamples as programs } from './backend/di-samples.ts';
import { executionEnabled, runsAsync, whereAsync } from './backend/backends.ts';
import { checkedEntry, returned, successfulValue } from './backend/checked-entry.ts';
import { isTypeDecl } from '../src/frontend/ast.ts';
import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import type { Decl, FlatItem } from '../src/frontend/ast.ts';
import { Checker } from '../src/frontend/check.ts';
import {
    CompileError,
    buildCompiled,
    checkSource,
    compileLibrary,
    compileSource,
    startsTasks,
} from './backend/checked-source.ts';
import { detectTarget } from '../src/backend/host.ts';
import { cTestTarget } from './backend/test-target.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { specializeProgram } from '../src/specialize/specialize.ts';
import { TypeDiagnostic, printScheme } from '../src/frontend/types.ts';
import { internalOutputBindings } from './backend/internal-output.ts';

/** The scheme of the last definition or expression. */
const scheme = (source: string) => {
    const checker = new Checker(undefined, undefined, internalOutputBindings());
    let declaration: Decl | undefined,
        last = '';
    for (const node of readLines(source).nodes) {
        const parsed = grammar.parse<FlatItem>('FileItem', node);
        if (parsed.type === 'failure') throw new Error(`Parse failed: ${source}`);
        const item = parsed.value;
        if (item.type === 'decl') declaration = item;
        else if (isTypeDecl(item)) checker.addType(item);
        else {
            const checked = checker.check(item, declaration);
            declaration = undefined;
            last = printScheme(checked.scheme);
            if (item.type === 'fn' && item.name) checker.publish(checked);
        }
    }
    return last;
};
const code = (source: string) => {
    try {
        scheme(source);
    } catch (e) {
        if (e instanceof TypeDiagnostic) return e.code;
        throw e;
    }
    return 'accepted';
};

const aliases =
    'alias Http = {get: (String) => String, put: (String, String) => String}\nalias Clock = {now: () => String}\n';

describe('dependencies: syntax', () => {
    it('writes function types as record fields without extra parentheses', () => {
        expect(code(`${aliases}1`)).toBe('accepted');
    });
    it('does not make an entry a lens', () => {
        expect(() => code('fn f() { inc(~#x) }')).toThrow('Parse failed');
    });
});

describe('dependencies: inferred needs', () => {
    it.each([
        ['fn f() { (#a, #b) }', '() ={a: a, b: b, ...c, ![]}> (a, b)'],
        ['fn f() { (#b, #a) }', '() ={a: a, b: b, ...c, ![]}> (b, a)'],
        // A function that needs nothing says nothing.
        ['fn inc(x) { x + 1 }', '(Int) ={![]}> mut Int'],
        // Callbacks share the caller's needs.
        [
            'fn f(g, h) { g()\n h() }',
            '(() ={a, !e}> mut b, () ={a, !f}> mut c) ={a, ![...e, ...f]}> mut c',
        ],
        [
            'fn a() { dup(#a) }\nfn b() { dup(#b) }\nfn f(g, h) { g()\n h() }\nfn go() { f(a, b) }',
            '() ={a: a, b: b, ...c, ![]}> mut b',
        ],
        ['fn go() { #log("x") }', '() ={log: (String) ={!e}> mut a, ...b, !e}> mut a'],
        [
            'fn go() { #http.get("x") }',
            '() ={http: {get: (String) ={!e}> mut a, ...b}, ...c, !e}> mut a',
        ],
        [
            'fn f() {\n let before = #a + 1\n let inner = {\n inject a = "s"\n #a\n }\n (before, inner, #a + 2)\n }',
            '() ={a: Int, ...a, ![]}> (Int, String, Int)',
        ],
        // A callback under `inject` needs the injected entry in front of the outer one.
        [
            'fn quiet(m) { 0 }\nfn quietly(job) {\n let loud = #log\n inject log = quiet\n (loud, job())\n }',
            '(() ={log: (a) ={![]}> mut Int, log: b, ...c, !e}> mut d) ={log: b, ...c, !e}> (b, d)',
        ],
        // An injected function's needs are supplied there, so they become the injector's.
        [
            'fn stamp(m) { "${#now()} ${m}" }\nfn go() {\n inject log = stamp\n #log("x")\n }',
            '() ={now: () ={!e}> mut a, ...b, !e}> mut String where Display(a), Display(String)',
        ],
        [
            'fn loop(n) { if n > 0 { loop(n - #step) } else { 0 } }',
            '(Int) ={step: Int, ...a, ![]}> mut Int',
        ],
    ])('%s', (source, expected) => {
        const found = scheme(source);
        // `Display` bounds are incidental to the needs under test.
        expect(found.split(' where ')[0]).toBe(expected.split(' where ')[0]!);
    });
});

describe('dependencies: rejections', () => {
    it.each<[string, string]>([
        ['#x', 'missing-dependency'],
        ['fn f() { #a }\nf()', 'missing-dependency'],
        ['fn f() { #x := 1 }', 'dependency-assignment'],
        ['fn go() {\n inject r = {f: (fn () { #a })}\n 1\n }', 'needy-dependency'],
        ['fn a() { #k + 1 }\nfn f() { (a(), #k == "s") }', 'type-mismatch'],
        ['fn loop(n) {\n inject depth = n\n loop(1)\n }', 'infinite-type'],
        ['fn c() ~{\n lens x <- 1\n print("${#a}")\n }', 'dependency-in-cleanup'],
        [
            'fn bump(mut ~x) { x := x + #k }\n{\n inject k = 1\n inject f = bump\n 1\n }',
            'unsupported-dependency',
        ],
        ['type linear H = Int\nfn go() {\n inject h = H.(1)\n 1\n }', 'linear-dependency'],
        ['fn go() {\n let mut v = #v\n v\n }', 'shared-into-mut'],
    ])('%s', (source, expected) => {
        expect(code(source)).toBe(expected);
    });
    it('points at the `#name` that needs what is missing', () => {
        let found: CompileError | undefined;
        try {
            checkSource('fn log(m) {\n    "${#now()} ${m}"\n}\nfn work() { log("w") }\nwork()');
        } catch (e) {
            found = e as CompileError;
        }
        expect(found?.code).toBe('missing-dependency');
        expect(found?.location?.line).toBe(2);
        expect(found?.message).toContain('now');
    });
});

describe('dependencies: signatures', () => {
    it('limits the body of a definition to a closed list, not its callers', () => {
        expect(code('f :: (Int) ={}> Int\nfn f(n) { n + #a }')).toBe('missing-dependency');
        expect(scheme('f :: (Int) ={}> Int\nfn f(n) { n + 1 }')).toBe('(Int) ={![]}> Int');
        expect(code(`${aliases}f :: (String) ={Clock}> String\nfn f(u) { #get(u) }`)).toBe(
            'missing-dependency',
        );
        expect(code('fn g() { #b }\nf :: () ={a: Int}> Int\nfn f() { g() }')).toBe(
            'missing-dependency',
        );
        expect(scheme('f :: () ={a: Int}> Int\nfn f() { #a }\nfn g() { (f(), #b) }')).toBe(
            '() ={a: Int, b: a, ...b, ![]}> (Int, a) where Copyable(a)',
        );
    });
    it('merges record aliases', () => {
        expect(scheme(`${aliases}f :: (String) ={Http, Clock}> String\nfn f(u) { #get(u) }`)).toBe(
            '(String) ={get: (String) ={!e}> String, now: () ={!f}> String, put: (String, String) ={!g}> String, ...a, !e}> String',
        );
        expect(code(`${aliases}f :: () ={Clock, Clock}> String\nfn f() { #now() }`)).toBe(
            'duplicate-dependency',
        );
        expect(code('f :: () ={Int}> Int\nfn f() { 1 }')).toBe('invalid-needs');
    });
    it('infers needs a signature leaves out', () => {
        expect(scheme('f :: (Int) => Int\nfn f(n) { n + #a }')).toBe(
            '(Int) ={a: Int, ...a, ![]}> Int',
        );
    });
    it('takes a row variable as the row itself', () => {
        expect(scheme('f :: (() ={e}> a) ={e}> a\nfn f(g) { g() }')).toBe(
            '(() ={a, !e}> b) ={a, !e}> b where Copyable(b)',
        );
    });
    it('holds a closed list against callbacks the body calls', () => {
        // Calling a callback is something the body does, so it may need no more than the list.
        expect(
            code('f :: (() => Int) ={}> Int\nfn f(g) { g() }\nfn a() { #a }\nfn go() { f(a) }'),
        ).toBe('needs-mismatch');
    });
    it('means no needs in a union, unless the union takes the row', () => {
        const union = 'type Job = () ={![]}> Int\n';
        expect(code(`${union}fn a() { #a + 0 }\nfn go() { Job.(a) }`)).toBe('needs-mismatch');
        expect(
            scheme(
                'type Job(e) = [Job(() ={e, ![]}> Int)]\nfn run(j) { match j { Job.Job(f) -> f() } }\nfn a() { #a + 0 }\nfn go() { run(Job.Job(a)) }',
            ),
        ).toBe('() ={a: Int, ...a, ![]}> Int');
    });
    it('declares dependencies with plain entry parameters', () => {
        expect(
            code(
                `${aliases}f :: (String) ={Http}> String\nfn f(u) { #get(u) }\nfn get(u) { "g \${u}" }\nfn put(a, b) { "p" }\nfn go() {\n inject get = get\n inject put = put\n f("x")\n }\ngo()`,
            ),
        ).toBe('accepted');
        // An annotation says nothing about who owns a definition's own parameters.
        expect(code('f :: (String) => String\nfn f(u) { u }')).toBe('accepted');
    });
});

describe('`mut` in written function types', () => {
    const reads = 'fn show(s) { "x ${s}" }\n';
    const takes = 'fn take(mut s) { "x ${s}" }\n';
    const ap = (type: string) => `ap :: (${type}) => String\nfn ap(f) { f("a") }\n`;
    it.each([
        // An unmarked parameter only reads, as in a definition; `mut` takes ownership.
        [ap('(String) => String') + reads + 'ap(show)', 'accepted'],
        [ap('(String) => String') + 'ap(fn (s) { "x ${s}" })', 'accepted'],
        [ap('(mut String) => String') + takes + 'ap(take)', 'accepted'],
        [ap('(String) => String') + takes + 'ap(take)', 'mode-mismatch'],
        // A function that only reads fits where one that takes ownership is expected.
        [ap('(mut String) => String') + reads + 'ap(show)', 'accepted'],
        ['type Op = (String) ={![]}> String\n' + reads + 'Op.(show)', 'accepted'],
        ['type Op = (mut String) ={![]}> String\n' + takes + 'Op.(take)', 'accepted'],
        [
            'alias Op = {run: (mut String) => String}\nx :: (Op) => String\nfn x(o) { match o { {run: r} -> r("a") } }\n1',
            'accepted',
        ],
        // A signature must agree with its definition about `mut`.
        ['f :: (mut Int) => Int\nfn f(mut x) { x }\n1', 'accepted'],
        ['f :: (Int) => Int\nfn f(mut x) { x }\n1', 'mode-mismatch'],
        ['f :: (mut Int) => Int\nfn f(x) { x }\n1', 'mode-mismatch'],
        ['f :: (String) => String\nfn f(x) { x }\n1', 'accepted'],
        [
            'f :: (mut Int) => Int\nfn f(mut x) { x }\nx :: (mut Int) => mut Int\nfn x(mut n) { n }\n1',
            'accepted',
        ],
    ])('%s', (source, expected) => {
        expect(code(source)).toBe(expected);
    });
    it('is only for the parameters of a function type', () => {
        expect(code('f :: (Chan(mut Int)) => ()\nfn f(c) { () }\n1')).toBe('invalid-mut');
    });
});

describe('dependencies: host exports', () => {
    it('rejects an export that needs anything', () => {
        expect(() =>
            compileLibrary('fn needy(x) { x + #k }', {
                target: detectTarget('native'),
                exports: [{ name: 'needy' }],
            }),
        ).toThrow('a host cannot supply');
    });
});

describe('dependencies: execution', () => {
    it.each(programs)('%s', (_, source, result) => {
        const checked = checkSource(checkedEntry(source));
        expect(successfulValue(executeTypedProgram(checked, { stdout: () => {} }))).toEqual(
            result as never,
        );
        // Specialized, dependencies are ordinary parameters and records are tuples.
        if (source.includes('Job.Job(needy)')) return;
        const { program } = specializeProgram(checked, cTestTarget('test'), [
            { unit: checked.units.at(-1)!.id, arguments: [] },
        ]);
        // A union constructor keeps its generic signature, row parameter and all.
        expect(JSON.stringify(program.units)).not.toMatch(
            /"needs"|"op":"(need|inject|supply|widen)"/,
        );
        expect(successfulValue(executeTypedProgram(program, { stdout: () => {} }))).toEqual(
            result as never,
        );
    });
    it('cannot yet compile a union holding a function with needs', () => {
        const source = programs.find(([, s]) => s.includes('Job.Job(needy)'))![1];
        expect(() => compileSource(checkedEntry(source), { target: cTestTarget('test') })).toThrow(
            'cannot be compiled yet',
        );
    });
});

// Building needs the toolchains; opt in with LAMINAR_EXEC=1.
describe('dependencies: native execution', () => {
    const buildable = programs.filter(([, s]) => !s.includes('Job.Job(needy)'));
    for (const target of ['native', 'go'] as const)
        (executionEnabled(target) ? it : it.skip).each(
            buildable.filter(([, s]) => target === 'go' || !s.includes('chanNew')),
        )(
            `${target}: %s`,
            async (_, source, result) => {
                const config = detectTarget(target);
                if (startsTasks(source) && !runsAsync(target))
                    return whereAsync(target, () =>
                        compileSource(checkedEntry(source), { target: config }),
                    );
                const built = buildCompiled(
                    compileSource(checkedEntry(source), { target: config }),
                    config,
                    {
                        // AddressSanitizer reports a dependency freed while another holder reads it.
                        sanitize: target === 'native',
                    },
                );
                const run = spawnSync(built.command, built.args, { encoding: 'utf8' });
                expect([run.status, run.stderr]).toEqual([0, '']);
                // The result follows anything the program printed, after a record separator.
                const reported = run.stdout.slice(run.stdout.lastIndexOf('\u001e') + 1);
                expect(JSON.parse(reported)).toEqual(returned(result));
                rmSync(built.directory, { recursive: true, force: true });
            },
            60_000,
        );
    (executionEnabled('go') && runsAsync('go') ? it : it.skip)(
        'tasks read dependencies without racing what started them',
        () => {
            const [, source] = programs.find(([name]) => name === 'a task gets ambient entries')!;
            const config = detectTarget('go');
            const built = buildCompiled(
                compileSource(checkedEntry(source), { target: config }),
                config,
            );
            const run = spawnSync('go', ['run', '-race', 'main.go'], {
                cwd: built.directory,
                encoding: 'utf8',
            });
            expect([run.status, run.stderr]).toEqual([0, '']);
            rmSync(built.directory, { recursive: true, force: true });
        },
        120_000,
    );
});
