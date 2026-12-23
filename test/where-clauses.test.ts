import { describe, expect, it } from 'bun:test';
import { parseSource } from '../src/parse.ts';
import { analyzeText } from './unit-items.ts';
import { checkingOrder, prepareFile } from '../src/frontend/dependencies.ts';
import { analyzeProgram, MemoryModuleHost } from './module-check.ts';
import { lowerCheckedUnits } from '../src/module-check.ts';
import { defaultSourceId } from '../src/frontend/identity.ts';
import { legacySelection } from './platforms/test-host.ts';
import { rootDefinition } from './root-identity.ts';
import {
    CompileError,
    checkSource,
    compileWasmSource,
    runTests,
} from './backend/checked-source.ts';
import { formatSource } from '../web/format-source.ts';
import { SourceRegistry } from '../src/sources.ts';
import { pureMode, dualMode, type Policy } from '../src/frontend/mode.ts';
import { printScheme } from '../src/frontend/types.ts';
import type { TopItem } from '../src/frontend/ast.ts';

const parsed = (source: string): TopItem[] => {
    const report = parseSource(source);
    expect(report.diagnostics).toEqual([]);
    return report.items.map((item) => {
        if (item.kind !== 'valid') throw new Error('Expected valid syntax');
        return item.value;
    });
};
const analyze = (source: string, policy: Policy = pureMode) =>
    analyzeText(
        { id: '/where.lm', path: '/where.lm', text: source },
        { sources: new SourceRegistry(), policy, typeErrors: 'strict' },
    );
const code = (source: string, policy: Policy = pureMode) => {
    try {
        analyze(source, policy);
    } catch (e) {
        if (e instanceof CompileError) return e.diagnostics.map((d) => d.code);
        throw e;
    }
    return [];
};
const withoutLocations = (value: unknown): unknown =>
    JSON.parse(JSON.stringify(value, (key, v) => (key === 'loc' || key === 'end' ? undefined : v)));

describe('where clause syntax and signatures (phase 1)', () => {
    it('snapshots one and several constraints', () => {
        expect(
            withoutLocations(parsed('f :: (a) => String where [a.show : (a) => String]')),
        ).toMatchSnapshot();
        expect(
            withoutLocations(
                parsed('f :: (a) => String where [a.show : (a) => String, a.visit : (a) => ()]'),
            ),
        ).toMatchSnapshot();
    });
    it('supports multiline bracket contents and stable formatting', () => {
        const source = `f :: (a) => String where [
    a.show : (a) => String
    a.visit : (a) => ()
]
fn f(a) a.show()
`;
        const formatted = formatSource(source);
        expect(withoutLocations(parsed(formatted))).toEqual(withoutLocations(parsed(source)));
        expect(formatSource(formatted)).toBe(formatted);
        expect(formatted).toMatchSnapshot();
        expect(
            parseSource('f :: (a) => String\n    where [a.show : (a) => String]').diagnostics
                .length,
        ).toBeGreaterThan(0);
    });
    it('leaves where as an ordinary value, type variable and member name', () => {
        expect(code('fn where(x) x\nwhere(1)')).toEqual([]);
        expect(code('f :: (where) => where\nfn f(x) x')).toEqual([]);
        expect(code('type N := Int\nimpl N { fn where(n) n }\nN.(1).where()')).toEqual([]);
    });
    it('retains clauses and renames referenced types during impl expansion', () => {
        const file = prepareFile(
            parsed(`type N := Int
impl N {
    type Result := String
    show :: (a) => Result where [a.show : (a) => Result]
    fn show(a) Result.(a.show())
}`),
        );
        expect(file.errors).toEqual([]);
        const decl = [...file.functions.values()].find((f) => f.name === 'N.show')!.declaration!;
        expect(decl.name.text).toBe('N.show');
        expect(decl.constraints![0]!.ann).toMatchObject({ type: 'fn', body: { text: 'N.Result' } });
        expect(decl.constraints![0]!.receiver).toMatchObject({ text: 'a' });
    });
    it('checks valid clauses against their stated types', () => {
        for (const source of [
            'f :: (a) => String where [a.show : (a) => String]\nfn f(a) a.show()',
            'f :: (c) => item where [c.get : (c, Int) => item, item.show : (item) => String]\nfn f(c) c.get(0)',
            'f :: (a) ={e}> () where [a.visit : (a) ={e}> ()]\nfn f(a) a.visit()',
        ])
            expect(code(source)).toEqual([]);
        expect(code('f :: (a) => a where [a.show : (a) => String]\nfn f(a) missing(a)')).toEqual([
            'unbound-name',
        ]);
    });
    it('validates rejected signature shapes through rejects blocks', () => {
        const cases = [
            'f :: Int where [a.show : (a) => String]\nfn f() 1',
            'f :: (a) => a where [Int.show : (Int) => String]\nfn f(a) a',
            'f :: (a) => a where [b.show : (b) => String]\nfn f(a) a',
            'f :: ({x: Int, ...r}) => Int where [r.show : (r) => String]\nfn f(x) 1',
            'f :: (a) ={dep: b}> a where [b.show : (b) => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : Int]\nfn f(a) a',
            'f :: (a) => a where [a.show : () => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : (~a) => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : (mut a) => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : (b) => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : (a) => String, a.show : (a) => Int]\nfn f(a) a',
        ];
        // Only dual mode has constants.
        const constant = 'f :: List(a) where [a.show : (a) => String]\nconst f = []';
        for (const [source, policy] of [
            ...cases.map((source) => [source, pureMode] as const),
            [constant, dualMode] as const,
        ]) {
            expect(code(source, policy)).toEqual(['invalid-where-clause']);
            const result = runTests(`rejects "invalid-where-clause" {\n${source}\n}`, {
                mode: policy.mode,
            });
            expect(result).toHaveLength(1);
            expect(result[0]!.failure).toBeUndefined();
        }
    });
    it('orders concrete types used only in clauses before their signatures', () => {
        expect(
            code('f :: (a) => a where [a.show : (a) => Result]\nfn f(a) a\ntype Result := String'),
        ).toEqual([]);
    });
    it('rejects unsupported placements and applied receivers in syntax', () => {
        for (const source of [
            'type N := Int where [a.show : (a) => String]',
            'const f = 1 where [a.show : (a) => String]',
            'fn f(x: a where [a.show : (a) => String]) x',
            'f :: (a) => a where [List(a).show : (a) => String]',
        ])
            expect(parseSource(source).diagnostics.length).toBeGreaterThan(0);
    });
    it('keeps imported clauses visible to validation after module rewriting', () => {
        const host = new MemoryModuleHost({
            '/main.lm':
                'import Text\nf :: (a) => Text.Name where [a.show : (a) => Text.Name]\nfn f(a) a.show()',
            '/Text.lm': 'type Text := String\nimpl Text { type Name := String }',
        });
        analyzeProgram(
            {
                id: '/main.lm',
                path: '/main.lm',
                text: 'import Text\nf :: (a) => Text.Name where [a.show : (a) => Text.Name]\nfn f(a) a.show()',
            },
            { host, typeErrors: 'strict' },
        );
    });
});

const show = `render :: (a) => String where [a.show : (a) => String]
fn render(x) x.show()`;
const name = `type Name := String
impl Name { fn show(Name.(s)) s }`;

for (const policy of [pureMode, dualMode])
    describe(`where clause checking (${policy.mode})`, () => {
        const succeeds = (source: string) => expect(code(source, policy)).toEqual([]);
        const fails = (source: string, expected: string) =>
            expect(code(source, policy)).toEqual([expected]);
        it('checks a body once against the clause and satisfies a concrete use', () => {
            succeeds(`${show}\n${name}\nrender(Name.("ok"))`);
            fails(`${show}\nrender(1)`, 'unsatisfied-method');
            fails(`${show}\nrender({show: fn (x) "x"})`, 'unsatisfied-method');
            succeeds('fn f(x: a) x.show()');
            fails('f :: (a) => String\nfn f(x) x.show()', 'missing-constraint');
        });
        it('requires forwarding to be written on the generic caller', () => {
            succeeds(`${show}
forward :: (b) => String where [b.show : (b) => String]
fn forward(x) render(x)
${name}
forward(Name.("ok"))`);
            fails(
                `${show}\nforward :: (b) => String\nfn forward(x) render(x)`,
                'ambiguous-constraint',
            );
            // A clause cannot silently refine a supposedly generic signature to a concrete type.
            fails(
                'fn concrete(x: Int) x\nf :: (a) => String where [a.show : (a) => String]\nfn f(x) { let y = concrete(x)\n "x" }',
                'type-mismatch',
            );
        });
        it('forwards through recursion and mutual recursion', () => {
            succeeds(`${show}
recur :: (a, Bool) => String where [a.show : (a) => String]
fn recur(x, again) { if again then recur(x, false) else render(x) }
${name}
recur(Name.("ok"), true)`);
            succeeds(`first :: (a, Bool) => String where [a.show : (a) => String]
fn first(x, again) { if again then second(x, false) else x.show() }
second :: (b, Bool) => String where [b.show : (b) => String]
fn second(x, again) { if again then first(x, false) else x.show() }
${name}
first(Name.("ok"), true)`);
        });
        it('determines a result and selects a method on it without rechecking the body', () => {
            succeeds(`fetch :: (c) => item where [c.get : (c, Int) => item]
fn fetch(c) c.get(0)
type Container := Name
impl Container { fn get(Container.(x), index: Int) x }
${name}
fetch(Container.(Name.("ok"))).show()`);
            succeeds(`fetch :: (c) => String where [c.get : (c) => item, item.show : (item) => String]
fn fetch(c) c.get().show()
type Container := Name
impl Container { fn get(Container.(x)) x }
${name}
fetch(Container.(Name.("ok")))`);
        });
        it('solves a generic member and its smaller nested requirement', () => {
            const box = `type Box(a) := a
impl Box {
show :: (Box(a)) => String where [a.show : (a) => String]
fn show(Box.(x)) x.show()
}`;
            succeeds(`${show}\n${box}\n${name}\nrender(Box.(Name.("ok")))`);
            fails(`${show}\n${box}\nrender(Box.(1))`, 'unsatisfied-method');
        });
        it('bounds recursive requirement solving and reports the chain', () => {
            const source = `${show}
type Box(a) := a
impl Box {
show :: (Box(a)) => String where [a.get : (a) => item, item.show : (item) => String]
fn show(Box.(x)) x.get().show()
}
type N := Int
impl N { fn get(n: N) Box.(n) }
render(Box.(N.(1)))`;
            fails(source, 'changing-specialization-recursion');
            try {
                analyze(source, policy);
                throw new Error('expected failure');
            } catch (error) {
                expect((error as Error).message).toContain('Box(N).show -> Box(N).show');
            }
        });
        it('supports use as a function value and refuses undetermined value uses', () => {
            succeeds(
                `${show}\n${name}\ninvoke :: ((Name) => String, Name) => ()\nfn invoke(f, x) { let s = f(x)\n () }\ninvoke(render, Name.("ok"))`,
            );
            fails(`${show}\n{ let f = render\n () }`, 'ambiguous-constraint');
        });
        it('shows both the member and required types when a member does not fit', () => {
            const source = `${show}\ntype N := Int\nimpl N { fn show(N.(n)) n }\nrender(N.(1))`;
            fails(source, 'unsatisfied-method');
            try {
                analyze(source, policy);
                throw new Error('expected failure');
            } catch (error) {
                expect(error).toBeInstanceOf(CompileError);
                expect((error as Error).message).toContain('Int');
                expect((error as Error).message).toContain('String');
            }
        });
        it('keeps a bare constraint arrow pure, and accepts a member throwing less', () => {
            succeeds(`run :: (a) ={[Bad]}> () where [a.visit : (a) ={[Bad]}> ()]
fn run(x) x.visit()
type N := Int
impl N { fn visit(n) () }
try run(N.(1)) catch { Bad -> () }`);
            fails(
                `run :: (a) => () where [a.visit : (a) => ()]
fn run(x) x.visit()
type N := Int
impl N { fn visit(n) { throw Bad } }
run(N.(1))`,
                'unsatisfied-method',
            );
        });
        it('shares needs and throws rows with the clause and forwards them', () => {
            succeeds(`run :: (a) ={e}> () where [a.visit : (a) ={e}> ()]
fn run(x) x.visit()
forward :: (a) ={e}> () where [a.visit : (a) ={e}> ()]
fn forward(x) run(x)
type N := Int
impl N { fn visit(n) { let x = #number
 if x == 0 then { throw Bad } else () } }
{ inject number = 1
 try forward(N.(1)) catch { Bad -> () } }`);
        });
        it('prints constraints alongside a built-in bound', () => {
            const source = policy.linearTypes
                ? `f :: (a, mut b) => String where [a.show : (a) => String]\nfn f(x, mut unused) x.show()`
                : `f :: (a, b) => String where [a.show : (a) => String]\nfn f(x, unused) x.show()`;
            const result = analyze(source, policy);
            const scheme = result.interface.values.get('f')!.scheme;
            expect(printScheme(scheme, policy.linearTypes)).toContain(
                '[a.show : (a) ={![]}> String]',
            );
            if (policy.linearTypes) expect(printScheme(scheme, true)).toContain('Droppable(b)');
        });
        it('propagates a selected member built-in bound into a generic caller', () => {
            succeeds(`type Box(a) := a
impl Box { fn show(Box.(x)) "${'${x}'}" }
use :: (Box(a)) => String
fn use(x) render(x)
${show}`);
            const result = analyze(
                `type Box(a) := a
impl Box { fn show(Box.(x)) "${'${x}'}" }
use :: (Box(a)) => String
fn use(x) render(x)
${show}`,
                policy,
            );
            expect(printScheme(result.interface.values.get('use')!.scheme)).toContain('Display(a)');
        });
    });

describe('where clause dependency ordering', () => {
    it('adds hidden member edges even when the constrained function never uses the clause', () => {
        const file = prepareFile(
            parsed(`keep :: (a) => String where [a.show : (a) => String]
fn keep(x) "ignored"
fn user() keep(N.(1))
type N := Int
impl N { fn show(N.(x)) "ok" }`),
        );
        const byName = new Map([...file.functions.values()].map((f) => [f.name, f]));
        expect(byName.get('user')!.functions).toContain(byName.get('N.show')!.index);
        const order = checkingOrder(file)
            .filter((u) => u.kind === 'functions')
            .flatMap((u) => u.indices);
        expect(order.indexOf(byName.get('N.show')!.index)).toBeLessThan(
            order.indexOf(byName.get('user')!.index),
        );
    });
    it('does not infer polymorphic recursion when conservative edges merge a group', () => {
        const source = `render :: (a) => String where [a.show : (a) => String]
fn render(x) x.show()
type N := Int
impl N { fn show(N.(x)) render(Other.(x)) }
type Other := Int
impl Other { fn show(Other.(x)) "ok" }
render(N.(1))`;
        for (const policy of [pureMode, dualMode]) {
            expect(code(source, policy).length).toBeGreaterThan(0);
        }
    });
});

it('checks owned callback parameters of a constraint without assuming callsOnce', () => {
    const clause = `apply :: (a, mut ((Int) => Int)) => Int where [a.apply : (a, mut ((Int) => Int)) => Int]
fn apply(x, mut f) x.apply(f)`;
    expect(code(clause, dualMode)).toEqual([]);
    expect(
        analyze(clause, dualMode).interface.values.get('apply')!.scheme.callsOnce?.includes(1),
    ).not.toBe(true);
    expect(
        code(
            `apply :: (a) => String where [a.apply : (a, mut ((Int) => Int)) => String]
fn apply(x) {
 let mut v = [:1:]
 x.apply(fn (n) { let mut held = v
 let value = Vector.size(~held)
 n })
}`,
            dualMode,
        ),
    ).toEqual(['shared-closure']);
});

// Phase 3: the checker records selection; execution never performs method lookup.
import { executeTypedProgram } from '../src/eval-typed.ts';
import { resolveMethodEvidence } from '../src/specialize/method-evidence.ts';
import { specializeProgram } from '../src/specialize/specialize.ts';
import { wasmTarget } from '../src/backend/target.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { nestedBlocks, type IRBlock, type Instance } from '../src/typed-ir/typed-ir.ts';
import { expectRun, selectedBackends } from './backend/backends.ts';

const executableWhere = `join :: (List(a)) => String where [a.show : (a) => String]
fn join(items) { match items { [] -> ""
 [item, ...rest] -> "\${item.show()}\${join(rest)}" } }
type Name := String
impl Name { fn show(Name.(s)) s }
type Label := String
impl Label { fn show(Label.(s)) s }
(join([Name.("one")]), join([Label.("two")]))`;
/** What the checker gives, before clauses are resolved. */
const rawProgram = (source: string) =>
    lowerCheckedUnits(
        analyzeProgram(
            { id: defaultSourceId, path: defaultSourceId, text: source },
            { typeErrors: 'strict' },
        ),
    );
const globals = (b: IRBlock): Instance[] =>
    b.instructions.flatMap((i) => [
        ...(i.op === 'global' ? [i.instance] : []),
        ...nestedBlocks(i).flatMap(globals),
    ]);

describe('where clause evidence and specialization (phase 3)', () => {
    it('retains two concrete selections and replaces clause callees with direct members', () => {
        const raw = rawProgram(executableWhere);
        const p = checkSource(executableWhere);
        const generic = raw.units.find((u) => u.definition === rootDefinition('join'))!;
        expect(generic.signature.constraints).toHaveLength(1);
        expect(
            generic.functions.flatMap((f) => globals(f.body)).some((i) => i.constraint === 0),
        ).toBe(true);
        const r = specializeProgram(p, wasmTarget(), [{ unit: p.units.at(-1)!.id, arguments: [] }]);
        expect(
            r.instances.filter((i) => i.source.startsWith(`${rootDefinition('join')}~`)),
        ).toHaveLength(2);
        for (const u of r.program.units) {
            expect(u.signature.constraints).toBeUndefined();
            for (const i of [...globals(u.entry), ...u.functions.flatMap((f) => globals(f.body))]) {
                expect(i.constraint).toBeUndefined();
                expect(i.evidence).toBeUndefined();
            }
        }
        expect(executeTypedProgram(p)).toEqual(['one', 'two']);
        expect(executeTypedProgram(r.program)).toEqual(['one', 'two']);
    });
    it('rejects absent, surplus, wrong-type and invalid forwarded evidence', () => {
        for (const change of [
            (i: Instance) => {
                delete i.evidence;
            },
            (i: Instance) => {
                i.evidence!.push(i.evidence![0]!);
            },
            (i: Instance) => {
                i.evidence![0]!.type = { tag: 'con', name: 'Int', args: [] };
            },
            (i: Instance) => {
                i.evidence![0] = {
                    definition: '$constraint',
                    constraint: 99,
                    arguments: [],
                    type: i.evidence![0]!.type,
                };
            },
        ]) {
            const p = structuredClone(rawProgram(executableWhere));
            const selected = globals(p.units.at(-1)!.entry).find((i) => i.evidence?.length)!;
            change(selected);
            expect(() => verifyTypedProgram(p)).toThrow();
        }
    });
    it('executes forwarding, recursive forwarding, nested requirements and a determined result', () => {
        const source = `render :: (a) => String where [a.show : (a) => String]
fn render(x) x.show()
forward :: (b, Bool) => String where [b.show : (b) => String]
fn forward(x, again) { if again then forward(x, false) else render(x) }
type Name := String
impl Name { fn show(Name.(s)) s }
type Box(a) := a
impl Box {
show :: (Box(a)) => String where [a.show : (a) => String]
fn show(Box.(x)) x.show()
}
fetch :: (c) => String where [c.get : (c) => item, item.show : (item) => String]
fn fetch(c) c.get().show()
type Container := Name
impl Container { fn get(Container.(x)) x }
(forward(Box.(Name.("ok")), true), fetch(Container.(Name.("yes"))))`;
        for (const policy of [pureMode, dualMode])
            expect(
                executeTypedProgram(
                    checkSource(source, { mode: policy.linearTypes ? 'dual' : 'pure' }),
                ),
            ).toEqual(['ok', 'yes']);
    });
    for (const backend of [...new Set(['reference', 'linear', ...selectedBackends()] as const)])
        it(`executes concrete evidence on ${backend}`, async () => {
            await expectRun(backend, executableWhere, { expected: ['one', 'two'] });
        }, 120_000);
});

it('executes evidence effect widening, shared effects rows, mutual recursion and value uses', () => {
    const programs = [
        [
            `run :: (a) ={[Bad]}> () where [a.visit : (a) ={[Bad]}> ()]
fn run(x) x.visit()
type N := Int
impl N { fn visit(n) () }
try run(N.(1)) catch { Bad -> () }`,
            null,
        ],
        [
            `run :: (a) ={e}> Int where [a.visit : (a) ={e}> Int]
fn run(x) x.visit()
forward :: (a) ={e}> Int where [a.visit : (a) ={e}> Int]
fn forward(x) run(x)
type N := Int
impl N { fn visit(n) { let x = #number
 if x == 0 then { throw Bad } else 3 } }
{ inject number = 3
 try forward(N.(1)) catch { Bad -> 0 } }`,
            3,
        ],
        [
            `first :: (a, Bool) => String where [a.show : (a) => String]
fn first(x, again) { if again then second(x, false) else x.show() }
second :: (b, Bool) => String where [b.show : (b) => String]
fn second(x, again) { if again then first(x, false) else x.show() }
type Name := String
impl Name { fn show(Name.(s)) s }
{let f = first
 f(Name.("ok"), true)}`,
            'ok',
        ],
    ] as const;
    for (const [source, expected] of programs)
        for (const mode of ['pure', 'dual'] as const) {
            const p = checkSource(source, { mode });
            expect(executeTypedProgram(p)).toEqual(expected);
            const r = specializeProgram(p, wasmTarget(), [
                { unit: p.units.at(-1)!.id, arguments: [] },
            ]);
            expect(executeTypedProgram(r.program)).toEqual(expected);
        }
});

it('includes explicit member evidence in specialization identity without looking names up again', () => {
    const source = `join :: (a) => String where [a.show : (a) => String]
fn join(x) x.show()
type Name := String
impl Name { fn show(Name.(s)) s
 fn alternate(n: Name) "alternate" }
(join(Name.("one")), join(Name.("two")))`;
    const raw = structuredClone(rawProgram(source));
    const calls = globals(raw.units.at(-1)!.entry).filter((i) => i.evidence?.length);
    const alternate = raw.units.find((u) => u.definition === rootDefinition('Name.alternate'))!;
    calls[1]!.evidence![0]!.definition = alternate.definition!;
    verifyTypedProgram(raw);
    const p = resolveMethodEvidence(raw);
    const r = specializeProgram(p, wasmTarget(), [{ unit: p.units.at(-1)!.id, arguments: [] }]);
    expect(
        r.instances.filter((i) => i.source.startsWith(`${rootDefinition('join')}~`)),
    ).toHaveLength(2);
    expect(executeTypedProgram(r.program)).toEqual(['one', 'alternate']);
});

import { runWasm } from '../src/backends/wasm/run.ts';
for (const ints of ['default', 'exact'] as const)
    it(`executes constrained join on Wasm (${ints})`, () => {
        const { bytes } = compileWasmSource(executableWhere, { ints });
        expect(runWasm(bytes).results).toEqual([['one', 'two']]);
    });

describe('where clauses and effects', () => {
    /** Like `code`, with the test host, which supplies `sleep`. */
    const code = (source: string) => {
        try {
            checkSource(source, { platform: legacySelection(false) });
        } catch (e) {
            if (e instanceof CompileError) return e.diagnostics.map((d) => d.code);
            throw e;
        }
        return [];
    };
    const line = `type Line := Int
impl Line { fn go(Line.(n)) { sleep(n) } }`;
    it('refuses a member that performs what a bare arrow does not allow', () => {
        const run = 'run :: (a) => () where [a.go : (a) => ()]\nfn run(x) x.go()';
        expect(code(`${run}\n${line}\nrun(Line.(1))`)).toEqual(['undeclared-effect']);
        expect(
            code(`${run}\ntype Quiet := Int\nimpl Quiet { fn go(Quiet.(_)) () }\nrun(Quiet.(1))`),
        ).toEqual([]);
    });
    it('passes effects through a shared variable, and holds callers to them', () => {
        const run = 'run :: (a) ={!e}> () where [a.go : (a) ={!e}> ()]\nfn run(x) x.go()';
        expect(code(`${run}\n${line}\nrun(Line.(1))`)).toEqual([]);
        expect(code(`${run}\n${line}\nquiet :: () ={![]}> ()\nfn quiet() run(Line.(1))`)).toEqual([
            'undeclared-effect',
        ]);
    });
    it('counts what a method performs against the function that calls it', () => {
        expect(
            code('run :: (a) ={![]}> () where [a.go : (a) ={!e}> ()]\nfn run(x) x.go()'),
        ).toEqual(['undeclared-effect']);
    });
    it('evaluates a constant that uses a clause', () => {
        const program = checkSource(
            `render :: (a) => String where [a.show : (a) => String]
fn render(x) x.show()
type Name := String
impl Name { fn show(Name.(s)) s }
const greeting = render(Name.("hi"))
greeting`,
            { mode: 'dual' },
        );
        expect(executeTypedProgram(program)).toBe('hi');
    });
});
