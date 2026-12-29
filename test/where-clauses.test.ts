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
const analyze = (source: string) =>
    analyzeText(
        { id: '/where.lm', path: '/where.lm', text: source },
        { sources: new SourceRegistry(), typeErrors: 'strict' },
    );
const code = (source: string) => {
    try {
        analyze(source);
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
        expect(code('type N = Int\nimpl N { fn where(n) n }\nN.(1).where()')).toEqual([]);
    });
    it('retains clauses and renames referenced types during impl expansion', () => {
        const file = prepareFile(
            parsed(`type N = Int
impl N {
    type Answer = String
    show :: (a) => Answer where [a.show : (a) => Answer]
    fn show(a) Answer.(a.show())
}`),
        );
        expect(file.errors).toEqual([]);
        const decl = [...file.functions.values()].find((f) => f.name === 'N.show')!.declaration!;
        expect(decl.name.text).toBe('N.show');
        expect(decl.constraints![0]!.ann).toMatchObject({ type: 'fn', body: { text: 'N.Answer' } });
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
            'f :: (a) => a where [a.show : (~b) => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : (mut ~List(a)) => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : (own ~a) => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : (~(a, a)) => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : (mut b) => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : (mut List(a)) => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : (b) => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : (a) => String, a.show : (a) => Int]\nfn f(a) a',
        ];
        const constant = 'f :: List(a) where [a.show : (a) => String]\nconst f = []';
        for (const source of [...cases, constant]) {
            expect(code(source)).toEqual(['invalid-where-clause']);
            const result = runTests(`rejects "invalid-where-clause" {\n${source}\n}`);
            expect(result).toHaveLength(1);
            expect(result[0]!.failure).toBeUndefined();
        }
    });
    it('orders concrete types used only in clauses before their signatures', () => {
        expect(
            code('f :: (a) => a where [a.show : (a) => Answer]\nfn f(a) a\ntype Answer = String'),
        ).toEqual([]);
    });
    it('rejects unsupported placements and applied receivers in syntax', () => {
        for (const source of [
            'type N = Int where [a.show : (a) => String]',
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
            '/Text.lm': 'type Text = String\nimpl Text { type Name = String }',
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
const name = `type Name = String
impl Name { fn show(Name.(s)) s }`;

describe('where clause checking', () => {
    const succeeds = (source: string) => expect(code(source)).toEqual([]);
    const fails = (source: string, expected: string) => expect(code(source)).toEqual([expected]);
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
        fails(`${show}\nforward :: (b) => String\nfn forward(x) render(x)`, 'ambiguous-constraint');
        // A clause cannot silently refine a supposedly generic signature to a concrete type.
        fails(
            'fn concrete(x: Int) x\nf :: (a) => String where [a.show : (a) => String]\nfn f(x) { let y = concrete(x)\n "x" }',
            'type-mismatch',
        );
    });
    it('forwards through recursion and mutual recursion', () => {
        succeeds(`${show}
recur :: (a, Bool) => String where [a.show : (a) => String]
fn recur(x, again) { if again { recur(x, false) } else { render(x) } }
${name}
recur(Name.("ok"), true)`);
        succeeds(`first :: (a, Bool) => String where [a.show : (a) => String]
fn first(x, again) { if again { second(x, false) } else { x.show() } }
second :: (b, Bool) => String where [b.show : (b) => String]
fn second(x, again) { if again { first(x, false) } else { x.show() } }
${name}
first(Name.("ok"), true)`);
    });
    it('determines a result and selects a method on it without rechecking the body', () => {
        succeeds(`fetch :: (c) => item where [c.get : (c, Int) => item]
fn fetch(c) c.get(0)
type Container = Name
impl Container { fn get(Container.(x), index: Int) x }
${name}
fetch(Container.(Name.("ok"))).show()`);
        succeeds(`fetch :: (c) => String where [c.get : (c) => item, item.show : (item) => String]
fn fetch(c) c.get().show()
type Container = Name
impl Container { fn get(Container.(x)) x }
${name}
fetch(Container.(Name.("ok")))`);
    });
    it('solves a generic member and its smaller nested requirement', () => {
        const box = `type Box(a) = a
impl Box {
show :: (Box(a)) => String where [a.show : (a) => String]
fn show(Box.(x)) x.show()
}`;
        succeeds(`${show}\n${box}\n${name}\nrender(Box.(Name.("ok")))`);
        fails(`${show}\n${box}\nrender(Box.(1))`, 'unsatisfied-method');
    });
    it('bounds recursive requirement solving and reports the chain', () => {
        const source = `${show}
type Box(a) = a
impl Box {
show :: (Box(a)) => String where [a.get : (a) => item, item.show : (item) => String]
fn show(Box.(x)) x.get().show()
}
type N = Int
impl N { fn get(n: N) Box.(n) }
render(Box.(N.(1)))`;
        fails(source, 'changing-specialization-recursion');
        try {
            analyze(source);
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
        const source = `${show}\ntype N = Int\nimpl N { fn show(N.(n)) n }\nrender(N.(1))`;
        fails(source, 'unsatisfied-method');
        try {
            analyze(source);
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
type N = Int
impl N { fn visit(n) () }
try run(N.(1)) catch { Bad -> () }`);
        fails(
            `run :: (a) => () where [a.visit : (a) => ()]
fn run(x) x.visit()
type N = Int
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
type N = Int
impl N { fn visit(n) { let x = #number
 if x == 0 { throw Bad } else { () } } }
{ inject number = 1
 try forward(N.(1)) catch { Bad -> () } }`);
    });
    it('prints constraints alongside a built-in bound', () => {
        const source = `f :: (a, mut b) => String where [a.show : (a) => String]\nfn f(x, mut unused) x.show()`;
        const result = analyze(source);
        const scheme = result.interface.values.get('f')!.scheme;
        expect(printScheme(scheme)).toContain('[a.show : (a) ={![]}> String]');
        expect(printScheme(scheme)).toContain('Droppable(b)');
    });
    it('propagates a selected member built-in bound into a generic caller', () => {
        succeeds(`type Box(a) = a
impl Box { fn show(Box.(x)) "${'${x}'}" }
use :: (Box(a)) => String
fn use(x) render(x)
${show}`);
        const result = analyze(
            `type Box(a) = a
impl Box { fn show(Box.(x)) "${'${x}'}" }
use :: (Box(a)) => String
fn use(x) render(x)
${show}`,
        );
        expect(printScheme(result.interface.values.get('use')!.scheme)).toContain('Display(a)');
    });
});

describe('where clauses with a `mut` receiver', () => {
    const spend = `spend :: (mut a) => mut Int where [a.redeem : (mut a) => mut Int]
fn spend(mut x) x.redeem()`;
    const ticket = `type linear Ticket = Int
impl Ticket { fn redeem(mut Ticket.(n)) n }`;
    const succeeds = (source: string) => expect(code(source)).toEqual([]);
    const fails = (source: string, expected: string) => expect(code(source)).toEqual([expected]);
    it('consumes the receiver, which may be linear', () => {
        succeeds(`${spend}\n${ticket}\nspend(Ticket.(1))`);
        fails(
            `twice :: (mut a) => mut Int where [a.redeem : (mut a) => mut Int]
fn twice(mut x) { let n = x.redeem()
 n + x.redeem() }`,
            'use-after-move',
        );
    });
    it('is forwarded by a generic caller that states it too', () => {
        succeeds(`${spend}
forward :: (mut b) => mut Int where [b.redeem : (mut b) => mut Int]
fn forward(mut x) spend(x)
${ticket}
forward(Ticket.(1))`);
        // A forwarded clause fits as a member does: sharing where moving is asked, not the reverse.
        succeeds(`${spend}
forward :: (mut b) => mut Int where [b.redeem : (b) => mut Int]
fn forward(mut x) spend(x)`);
        fails(
            `share :: (a) => mut Int where [a.redeem : (a) => mut Int]
fn share(x) x.redeem()
forward :: (b) => mut Int where [b.redeem : (mut b) => mut Int]
fn forward(x) share(x)`,
            'unsatisfied-method',
        );
    });
    it('accepts a member that only shares its receiver, but not the reverse', () => {
        succeeds(`run :: (mut a) => String where [a.show : (mut a) => String]
fn run(mut x) x.show()
${name}
run(Name.("ok"))`);
        fails(
            `run :: (a) => mut Int where [a.redeem : (a) => mut Int]
fn run(x) x.redeem()
type N = Int
impl N { fn redeem(mut N.(n)) n }
run(N.(1))`,
            'unsatisfied-method',
        );
    });
    it('prints the ownership of the receiver', () => {
        const scheme = analyze(spend).interface.values.get('spend')!.scheme;
        expect(printScheme(scheme)).toContain('[a.redeem : (mut a) ');
    });
});

const box = `type Box(a) = {value: a, n: Int}
impl Box {
    fn size(~b: ~Box(a)) { dup(~b.n) }
    fn grow(mut ~b: mut ~Box(a), by: Int) { b.n = dup(~b.n) + by }
    fn part(mut ~b: mut ~Box(a)) ~b.value
    fn look(~b: ~Box(a)) ~b.value
    fn taken(b: Box(a)) { b.n + 0 }
}`;
describe('where clauses with a lens receiver', () => {
    const measure = `measure :: (~a) => mut Int where [a.size : (~a) => mut Int]
fn measure(~x) x.size()`;
    const enlarge = `enlarge :: (mut ~a) => mut () where [a.grow : (mut ~a, Int) => mut ()]
fn enlarge(mut ~x) x.grow(1)`;
    const succeeds = (source: string) => expect(code(source)).toEqual([]);
    const fails = (source: string, expected: string) => expect(code(source)).toEqual([expected]);
    const message = (source: string) => {
        try {
            analyze(source);
        } catch (e) {
            if (e instanceof CompileError) return e.diagnostics[0]!.message;
            throw e;
        }
        return '';
    };
    it('borrows the receiver, which is there afterwards', () => {
        succeeds(`${measure}\n${box}\n{ let mut b = Box.{value: 1, n: 2}
 let n = measure(~b)
 (n, b) }`);
        succeeds(`twice :: (mut a) => mut a where [a.grow : (mut ~a, Int) => mut ()]
fn twice(mut x) { x.grow(1)
 x.grow(2)
 x }`);
    });
    it('needs a place that it may write for a writable receiver', () => {
        fails(
            `f :: (a) => mut () where [a.grow : (mut ~a, Int) => mut ()]
fn f(x) x.grow(1)`,
            'plain-lens',
        );
        fails(
            `f :: (~a) => mut () where [a.grow : (mut ~a, Int) => mut ()]
fn f(~x) x.grow(1)`,
            'lens-access-mismatch',
        );
    });
    it('refuses arguments that overlap the receiver', () => {
        fails(
            `f :: (mut ~a) => mut () where [a.mix : (mut ~a, mut ~a) => mut ()]
fn f(mut ~x) x.mix(~x)`,
            'alias-conflict',
        );
    });
    it('needs a receiver that is a place', () => {
        fails(
            `f :: ((mut Int) => mut a) => mut Int where [a.size : (~a) => mut Int]
fn f(make) make(1).size()`,
            'method-receiver',
        );
    });
    it('is forwarded, weakening a writable lens to one that reads', () => {
        succeeds(`${measure}
f :: (mut ~b) => mut Int where [b.size : (~b) => mut Int]
fn f(mut ~x) measure(~x)`);
        const loose = `loose :: (mut ~a) => mut Int where [a.size : (mut ~a) => mut Int]
fn loose(mut ~x) x.size()`;
        succeeds(`${loose}
f :: (mut ~b) => mut Int where [b.size : (~b) => mut Int]
fn f(mut ~x) loose(~x)`);
        succeeds(`${loose}\n${box}\n{ let mut b = Box.{value: 1, n: 2}\n loose(~b) }`);
    });
    it('refuses a member whose receiver does not fit', () => {
        const on = (clause: string) => `${box}
f :: (a) => () where [a.${clause}]
fn f(x) ()
f(Box.{value: 1, n: 1})`;
        succeeds(on('size : (~a) => mut Int'));
        succeeds(on('grow : (mut ~a, Int) => mut ()'));
        // One that writes cannot be given a lens that only reads.
        fails(on('grow : (~a, Int) => mut ()'), 'unsatisfied-method');
        // A member that takes a value is not one that borrows, nor the reverse.
        fails(on('taken : (~a) => mut Int'), 'unsatisfied-method');
        fails(on('size : (a) => mut Int'), 'unsatisfied-method');
        fails(on('size : (mut a) => mut Int'), 'unsatisfied-method');
        expect(message(on('grow : (~a, Int) => mut ()'))).toContain('required (~Box(b), Int)');
    });
    it('suggests the receiver the function has', () => {
        expect(message('f :: (~a) => Int\nfn f(~x) x.size()')).toContain(
            'where [a.size : (~a) => result]',
        );
        expect(message('f :: (mut ~a) => Int\nfn f(mut ~x) x.size()')).toContain(
            'where [a.size : (mut ~a) => result]',
        );
        expect(message('f :: (a) => Int\nfn f(x) x.size()')).toContain(
            'where [a.size : (a) => result]',
        );
    });
    it('does not change dot calls on a type that is known', () => {
        fails(`${box}\n{ let mut b = Box.{value: 1, n: 2}\n b.size() }`, 'method-not-callable');
        // The clause gives `a` a method of the name, and says nothing of the one on `Tag`.
        succeeds(`type Tag = Int
impl Tag { fn size(Tag.(n)) n }
f :: (~a, Tag) => (Int, Int) where [a.size : (~a) => mut Int]
fn f(~x, tag) (x.size(), tag.size())`);
    });
    it('prints the lens of the receiver', () => {
        const shown = (source: string, name: string) =>
            printScheme(analyze(source).interface.values.get(name)!.scheme);
        expect(shown(measure, 'measure')).toContain('[a.size : (~a) ');
        expect(shown(enlarge, 'enlarge')).toContain('[a.grow : (mut ~a, Int) ');
    });
});

describe('where clause dependency ordering', () => {
    it('adds hidden member edges even when the constrained function never uses the clause', () => {
        const file = prepareFile(
            parsed(`keep :: (a) => String where [a.show : (a) => String]
fn keep(x) "ignored"
fn user() keep(N.(1))
type N = Int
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
type N = Int
impl N { fn show(N.(x)) render(Other.(x)) }
type Other = Int
impl Other { fn show(Other.(x)) "ok" }
render(N.(1))`;
        expect(code(source).length).toBeGreaterThan(0);
    });
});

it('checks owned callback parameters of a constraint without assuming callsOnce', () => {
    const clause = `apply :: (a, mut ((Int) => Int)) => Int where [a.apply : (a, mut ((Int) => Int)) => Int]
fn apply(x, mut f) x.apply(f)`;
    expect(code(clause)).toEqual([]);
    expect(analyze(clause).interface.values.get('apply')!.scheme.callsOnce?.includes(1)).not.toBe(
        true,
    );
    expect(
        code(
            `apply :: (a) => String where [a.apply : (a, mut ((Int) => Int)) => String]
fn apply(x) {
 let mut v = [:1:]
 x.apply(fn (n) { let mut held = v
 let value = Vector.size(~held)
 n })
}`,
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
type Name = String
impl Name { fn show(Name.(s)) s }
type Label = String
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
fn forward(x, again) { if again { forward(x, false) } else { render(x) } }
type Name = String
impl Name { fn show(Name.(s)) s }
type Box(a) = a
impl Box {
show :: (Box(a)) => String where [a.show : (a) => String]
fn show(Box.(x)) x.show()
}
fetch :: (c) => String where [c.get : (c) => item, item.show : (item) => String]
fn fetch(c) c.get().show()
type Container = Name
impl Container { fn get(Container.(x)) x }
(forward(Box.(Name.("ok")), true), fetch(Container.(Name.("yes"))))`;
        expect(executeTypedProgram(checkSource(source))).toEqual(['ok', 'yes']);
    });
    for (const backend of new Set(['reference', ...selectedBackends()] as const))
        it(`executes concrete evidence on ${backend}`, async () => {
            await expectRun(backend, executableWhere, { expected: ['one', 'two'] });
        }, 120_000);
});

it('reads the shared receiver of a clause on the linear backend', async () => {
    await expectRun('linear', executableWhere, { expected: ['one', 'two'] });
});

// The move walker of docs/plans/for-loops-plan.md, over elements that cannot be dropped. It is
// called from a generic function, and through a second one that forwards the clause.
const moveWalker = `type linear Ticket = Int
impl Ticket { fn redeem(mut Ticket.(n)) n }
type linear Tree(a) = [Tip, Node(Tree(a), a, Tree(a))]
impl Tree {
    fn walkOwned(mut t: Tree(a), mut ~env, visit) {
        match t {
            mut Tree.Tip -> ()
            mut Tree.Node(left, value, right) -> {
                walkOwned(left, ~env, visit)
                visit(value, ~env)
                walkOwned(right, ~env, visit)
            }
        }
    }
}
each :: (mut c, mut ~Int, (mut item, mut ~Int) => mut ()) => mut () where [
    c.walkOwned : (mut c, mut ~Int, (mut item, mut ~Int) => mut ()) => mut ()
]
fn each(mut c, mut ~out, visit) { c.walkOwned(~out, visit) }
forward :: (mut c, mut ~Int, (mut item, mut ~Int) => mut ()) => mut () where [
    c.walkOwned : (mut c, mut ~Int, (mut item, mut ~Int) => mut ()) => mut ()
]
fn forward(mut c, mut ~out, visit) { each(c, ~out, visit) }
{
    let mut out = 0
    forward(
        Tree.Node(
            Tree.Node(Tree.Tip, Ticket.(1), Tree.Tip),
            Ticket.(2),
            Tree.Node(Tree.Tip, Ticket.(3), Tree.Tip),
        ),
        ~out,
        fn (mut ticket, mut ~out) {
            out = dup(~out) * 10 + Ticket.redeem(ticket)
        },
    )
    dup(~out)
}`;
for (const backend of new Set([
    'reference',
    'linear',
    'ts',
    'wasm',
    ...selectedBackends(),
] as const))
    it(`moves linear elements out through a constrained walker on ${backend}`, async () => {
        await expectRun(backend, moveWalker, { expected: 123 });
    }, 120_000);

const lensWriters = `${box.replace(/    fn (size|look).*\n/g, '')}
enlarge :: (mut ~a) => mut () where [a.grow : (mut ~a, Int) => mut ()]
fn enlarge(mut ~x) { x.grow(2)
 x.grow(3) }
owned :: (mut a) => mut a where [a.grow : (mut ~a, Int) => mut ()]
fn owned(mut x) { x.grow(10)
 enlarge(~x)
 x }
inside :: (mut ~{it: a}) => mut () where [a.grow : (mut ~a, Int) => mut ()]
fn inside(mut ~r) r.it.grow(100)
fill :: (mut ~c, item) => mut () where [c.part : (mut ~c) => mut ~item]
fn fill(mut ~c, value) { let p = ~c.part()
 p = dup(value) }
{
    let mut held = {it: owned(Box.{value: "old", n: 1})}
    inside(~held)
    fill(~held.it, "new")
    "\${dup(~held.it.n)} \${dup(~held.it.value)}"
}`;
const lensReaders = `${box}
type linear Held = Int
impl Held {
    fn size(~h: ~Held) { let Held.(n) = ~h
 dup(~n) }
    fn close(mut Held.(n)) n
}
captured :: (a) => mut Int where [a.size : (~a) => mut Int]
fn captured(x) { let size = fn () x.size()
 size() + size() }
result :: (c) => String where [c.look : (~c) => ~String]
fn result(c) { let p = ~c.look()
 dup(~p) }
matched :: (~Option(a)) => mut Int where [a.size : (~a) => mut Int]
fn matched(~o) { match ~o { None -> 0
 Some(x) -> x.size() } }
closed :: (mut a) => mut Int where [a.size : (~a) => mut Int, a.close : (mut a) => mut Int]
fn closed(mut x) { let n = x.size()
 x.close() + n }
type Tag = Int
impl Tag { fn size(Tag.(n)) n }
measure :: (~a) => mut Int where [a.size : (~a) => mut Int]
fn measure(~x) x.size()
shared :: (a, Tag) => mut Int where [a.size : (~a) => mut Int]
fn shared(x, tag) { x.size() + x.size() + tag.size() }
inside :: ({it: a}) => mut Int where [a.size : (~a) => mut Int]
fn inside(r) r.it.size()
loose :: (mut ~a) => mut Int where [a.size : (mut ~a) => mut Int]
fn loose(mut ~x) x.size()
forward :: (mut ~a) => mut Int where [a.size : (~a) => mut Int]
fn forward(mut ~x) { loose(~x) * 10 + measure(~x) }
{
    let mut b = Box.{value: "text", n: 3}
    let s = Box.{value: "text", n: 4}
    let first = measure(~b)
    let second = forward(~b)
    let third = loose(~b)
    (first, second, third, measure(~s), shared(s, Tag.(5)), inside({it: s}),
        captured(s), result(s), matched(~Some(b)), closed(Held.(20)))
}`;
// The lens walkers of docs/plans/for-loops-plan.md. The read-only one takes a `view` as well.
const lensWalkers = `type Tree = [Tip, Node(Tree, Int, Tree)]
impl Tree {
    fn walk(~t: ~Tree, mut ~env, ~view, visit) {
        match ~t {
            Tree.Tip -> ()
            Tree.Node(left, value, right) -> {
                walk(~left, ~env, ~view, visit)
                visit(~value, ~env, ~view)
                walk(~right, ~env, ~view, visit)
            }
        }
    }
    fn walkMut(mut ~t: mut ~Tree, mut ~env, visit) {
        match ~t {
            Tree.Tip -> ()
            Tree.Node(left, value, right) -> {
                walkMut(~left, ~env, visit)
                visit(~value, ~env)
                walkMut(~right, ~env, visit)
            }
        }
    }
}
change :: (mut ~c, mut ~Int, (mut ~item, mut ~Int) => mut ()) => mut () where [
    c.walkMut : (mut ~c, mut ~Int, (mut ~item, mut ~Int) => mut ()) => mut ()
]
fn change(mut ~c, mut ~env, visit) { c.walkMut(~env, visit) }
`;
const tree = 'Tree.Node(Tree.Node(Tree.Tip, 1, Tree.Tip), 2, Tree.Node(Tree.Tip, 3, Tree.Tip))';
const writingWalk = `${lensWalkers.replace(/    fn walk\([^]*?\n    }\n/, '')}{
    let mut t = ${tree}
    let mut out = 0
    let digits = fn (mut ~x, mut ~out) {
        out = dup(~out) * 10 + dup(~x)
        x = dup(~x) + 4
    }
    change(~t, ~out, digits)
    change(~t, ~out, digits)
    dup(~out)
}`;
const readingWalk = `${lensWalkers}each :: (~c, mut ~Int, ~Int, (~item, mut ~Int, ~Int) => mut ()) => mut () where [
    c.walk : (~c, mut ~Int, ~Int, (~item, mut ~Int, ~Int) => mut ()) => mut ()
]
fn each(~c, mut ~env, ~view, visit) { c.walk(~env, ~view, visit) }
{
    let mut t = ${tree}
    let mut out = 0
    let base = 10
    each(~t, ~out, ~base, fn (~x, mut ~out, ~base) {
        out = dup(~out) * dup(~base) + dup(~x)
    })
    dup(~out)
}`;
for (const backend of new Set([
    'reference',
    'linear',
    'ts',
    'wasm',
    ...selectedBackends(),
] as const)) {
    it(`writes through a constrained lens receiver on ${backend}`, async () => {
        await expectRun(backend, lensWriters, { expected: '116 new' });
        await expectRun(backend, writingWalk, { expected: 123567 });
    }, 120_000);
    // The linear backend has no read-only lenses yet.
    if (backend !== 'linear')
        it(`reads through a constrained lens receiver on ${backend}`, async () => {
            await expectRun(backend, lensReaders, {
                expected: [3, 33, 3, 4, 13, 4, 8, 'text', 3, 40],
            });
            await expectRun(backend, readingWalk, { expected: 123 });
        }, 120_000);
}

it('executes evidence effect widening, shared effects rows, mutual recursion and value uses', () => {
    const programs = [
        [
            `run :: (a) ={[Bad]}> () where [a.visit : (a) ={[Bad]}> ()]
fn run(x) x.visit()
type N = Int
impl N { fn visit(n) () }
try run(N.(1)) catch { Bad -> () }`,
            null,
        ],
        [
            `run :: (a) ={e}> Int where [a.visit : (a) ={e}> Int]
fn run(x) x.visit()
forward :: (a) ={e}> Int where [a.visit : (a) ={e}> Int]
fn forward(x) run(x)
type N = Int
impl N { fn visit(n) { let x = #number
 if x == 0 { throw Bad } else { 3 } } }
{ inject number = 3
 try forward(N.(1)) catch { Bad -> 0 } }`,
            3,
        ],
        [
            `first :: (a, Bool) => String where [a.show : (a) => String]
fn first(x, again) { if again { second(x, false) } else { x.show() } }
second :: (b, Bool) => String where [b.show : (b) => String]
fn second(x, again) { if again { first(x, false) } else { x.show() } }
type Name = String
impl Name { fn show(Name.(s)) s }
{let f = first
 f(Name.("ok"), true)}`,
            'ok',
        ],
    ] as const;
    for (const [source, expected] of programs) {
        const p = checkSource(source);
        expect(executeTypedProgram(p)).toEqual(expected);
        const r = specializeProgram(p, wasmTarget(), [{ unit: p.units.at(-1)!.id, arguments: [] }]);
        expect(executeTypedProgram(r.program)).toEqual(expected);
    }
});

it('includes explicit member evidence in specialization identity without looking names up again', () => {
    const source = `join :: (a) => String where [a.show : (a) => String]
fn join(x) x.show()
type Name = String
impl Name { fn show(Name.(s)) s
 alternate :: (Name) => String
 fn alternate(n) "alternate" }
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
            checkSource(source, { platform: legacySelection() });
        } catch (e) {
            if (e instanceof CompileError) return e.diagnostics.map((d) => d.code);
            throw e;
        }
        return [];
    };
    const line = `type Line = Int
impl Line { fn go(Line.(n)) { sleep(n) } }`;
    it('refuses a member that performs what a bare arrow does not allow', () => {
        const run = 'run :: (a) => () where [a.go : (a) => ()]\nfn run(x) x.go()';
        expect(code(`${run}\n${line}\nrun(Line.(1))`)).toEqual(['undeclared-effect']);
        expect(
            code(`${run}\ntype Quiet = Int\nimpl Quiet { fn go(Quiet.(_)) () }\nrun(Quiet.(1))`),
        ).toEqual([]);
    });
    it('passes effects through a shared variable, and holds callers to them', () => {
        const run =
            'run :: (a) ={!e, [...r]}> () where [a.go : (a) ={!e, [...r]}> ()]\nfn run(x) x.go()';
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
type Name = String
impl Name { fn show(Name.(s)) s }
const greeting = render(Name.("hi"))
greeting`,
        );
        expect(executeTypedProgram(program)).toBe('hi');
    });
});
