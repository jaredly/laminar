import { expect, it } from 'bun:test';
import { analyzeProgram, checkProgram, MemoryModuleHost } from './module-check.ts';
import { CompileError } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { semanticDomain } from '../src/typed-ir/pattern-coverage.ts';
function program(text: string, files: Record<string, string>, mode: 'pure' | 'dual' = 'pure') {
    return checkProgram(
        { id: '/app/main.lm', path: '/app/main.lm', text },
        {
            host: new MemoryModuleHost(files),
            mode,
        },
    );
}
function leak(body: string) {
    try {
        program('import Api', { '/app/Api.lm': body });
        throw Error('accepted private leak');
    } catch (e) {
        expect(e).toBeInstanceOf(CompileError);
        const diagnostics = (e as CompileError).diagnostics;
        expect(diagnostics.map((d) => d.code)).toContain('private-type-leak');
        expect(diagnostics[0]!.primary?.sourceId).toBe('/app/Api.lm');
        expect((e as CompileError).render()).not.toContain('@%2F');
    }
}
it('rejects inferred and written public signatures leaking private nominals', () => {
    leak('type Api := Int\ntype Hidden := Int\nimpl Api { fn make() { Hidden.(1) } }');
    leak('type Api := Int\ntype Hidden := Int\nimpl Api { fn take(x: Hidden) { x } }');
});
it('rejects private nominal leaks through aliases, fields and case payloads', () => {
    leak('type Hidden := Int\ntype Api := { secret: Hidden }');
    leak('type Hidden := Int\ntype Api := [Secret(Hidden)]');
    leak(
        'type Api := Int\ntype Hidden := Int\ntype Secret = List(Hidden)\nimpl Api { type Exposed = Secret }',
    );
});
it('rejects private nominal leaks in inferred needs and errors', () => {
    leak(
        'type Api := Int\ntype Hidden := Int\nimpl Api { fn read() { take(#secret) } }\nfn take(x: Hidden) { 1 }',
    );
    leak(
        'type Api := Int\ntype Hidden := Int\nimpl Api { fn fail() { throw Secret(Hidden.(1)) } }',
    );
});
it('permits private aliases, unused private types and calls to private helpers', () => {
    const p = program(
        'import Api exposing [Count]\ntype Number = String\nfn f(x: Count) { Api.make(x) }\nf(4)',
        {
            '/app/Api.lm':
                'type Api := Int\ntype Hidden := Int\ntype Number = Int\nfn helper(x) { x + 1 }\nimpl Api { type Count = Number\n fn make(x: Count) { helper(x) } }',
        },
    );
    expect(executeTypedProgram(p)).toBe(5);
});
it('accepts transitive public types without giving them a source spelling', () => {
    const p = program('import Facade\nFacade.read(Facade.make(8))', {
        '/app/Cell.lm': 'type Cell := { value: Int }',
        '/app/Facade.lm':
            'import Cell\ntype Facade := Int\nimpl Facade { fn make(x) { Cell.{ value: x } }\n fn read(x: Cell) { let Cell.{ value } = x\n value } }',
    });
    expect(executeTypedProgram(p)).toBe(8);
});
it('supports empty namespaces with mutually recursive nested types and no constructor', () => {
    const files = {
        '/app/Ast.lm': `type Ast := []
impl Ast {
 type Expr := [Number(Int), Block(List(Stmt))]
 type Stmt := [Expr(Expr)]
 fn number(x) { Expr.Number(x) }
}`,
    };
    const p = program(
        'import Ast exposing [Expr, Stmt]\nmatch Ast.number(3) { Expr.Number(n) -> n; Expr.Block(_) -> 0 }',
        files,
    );
    expect(executeTypedProgram(p)).toBe(3);
    const checked = analyzeProgram(
        { id: '/app/main.lm', path: '/app/main.lm', text: 'import Ast' },
        { host: new MemoryModuleHost(files) },
    );
    const iface = [...checked.interfaces.values()].find((i) => i.source.path.endsWith('/Ast.lm'))!;
    const id = iface.exports.get('')!.identity;
    expect([...iface.checked.constructors.keys()].some((k) => k.startsWith(`${id}/`))).toBe(false);
    expect(p.nominalTypes?.find((t) => t.name === id)?.cases).toEqual([]);
    expect(
        semanticDomain(
            { tag: 'con', name: id, args: [] },
            p.imports,
            p.nominalTypes,
        ).constructors?.(),
    ).toEqual([]);
    const broken = structuredClone(p);
    broken.nominalTypes!.find((t) => t.name === id)!.cases.push('Invented');
    expect(() => verifyTypedProgram(broken)).toThrow('Nominal constructor metadata disagrees');
});
it('keeps uninhabited namespaces unconstructible and retains the empty-match rule', () => {
    const files = { '/app/Void.lm': 'type Void := []' };
    program('import Void', files);
    try {
        program('import Void\nfn absurd(x: Void) { match x {} }', files);
        throw Error('accepted empty match');
    } catch (e) {
        expect((e as CompileError).diagnostics.map((d) => d.code)).toContain('empty-case');
    }
    expect(() => program('import Void\nVoid.()', files)).toThrow(CompileError);
});
it('preserves transparent record operations, generic bounds, copying and dropping in both modes', () => {
    for (const mode of ['pure', 'dual'] as const) {
        const p = program(
            `import Cell as C
 { let ${mode === 'dual' ? 'mut ' : ''}cell = C.{ value: 3 }
 C.get(~cell) := 9
 let ${mode === 'dual' ? 'mut ' : ''}other = !cell
 let equal = C.equal(cell, !other)
 let ${mode === 'dual' ? 'mut ' : ''}C.{ value } = other
 if equal { value } else { 0 } }`,
            {
                '/app/Cell.lm': `type Cell(a) := { value: a }
impl Cell {
 fn get(${mode === 'dual' ? 'mut ' : ''}~Cell.{ value }) ~value
 fn equal(a, b) { a == b }
}`,
            },
            mode,
        );
        expect(executeTypedProgram(p)).toBe(9);
        // Function values do not satisfy an imported Comparable bound.
        expect(() =>
            program(
                'import Cell\nCell.equal(fn (x) x, fn (x) x)',
                {
                    '/app/Cell.lm': 'type Cell := Int\nimpl Cell { fn equal(a, b) { a == b } }',
                },
                mode,
            ),
        ).toThrow(CompileError);
    }
});
it('preserves linear nominal ownership through transitive interfaces in dual mode', () => {
    const files = {
        '/app/Ticket.lm': 'type linear Ticket := Int',
        '/app/Facade.lm': `import Ticket
 type Facade := []
 impl Facade {
 fn make() { Ticket.(5) }
 take :: (mut Ticket) => mut Int
 fn take(mut t) { let mut Ticket.(n) = t
 n }
 }`,
    };
    const p = program('import Facade\nFacade.take(Facade.make())', files, 'dual');
    expect(executeTypedProgram(p)).toBe(5);
    expect(p.nominalTypes?.some((t) => t.linear)).toBe(true);
    expect(() =>
        program('import Facade\n{ let mut t = Facade.make()\n !t }', files, 'dual'),
    ).toThrow(CompileError);
    expect(() =>
        program('import Facade\n{ let mut t = Facade.make()\n 0 }', files, 'dual'),
    ).toThrow(CompileError);
});
it('keeps needs and thrown labels structural across imports', () => {
    const files = {
        '/app/First.lm':
            'type First := []\nimpl First { fn read() { #setting + 1 }\n fn fail() { throw Oops(1) } }',
        '/app/Second.lm':
            'type Second := []\nimpl Second { fn read() { #setting == "yes" }\n fn fail() { throw Oops("bad") } }',
    };
    const p = program('import First\n{ inject setting = 4\n First.read() }', files);
    expect(executeTypedProgram(p)).toBe(5);
    for (const text of [
        'import First\nimport Second\nfn conflict() { (First.read(), Second.read()) }',
        'import First\nimport Second\nfn conflict(b) { if b { First.fail() } else { Second.fail() } }',
    ]) {
        try {
            program(text, files);
            throw Error('accepted conflicting labels');
        } catch (e) {
            expect(e).toBeInstanceOf(CompileError);
            expect((e as CompileError).diagnostics.map((d) => d.code)).toContain('type-mismatch');
        }
    }
});
it('expands unused alias arguments before checking public nominal reachability', () => {
    program('import Api', {
        '/app/Api.lm':
            'type Api := []\ntype Hidden := Int\ntype Ignore(a) = Int\nimpl Api { type Count = Ignore(Hidden) }',
    });
});
it('publishes no leaking interface and still diagnoses independent branches', () => {
    try {
        program('import Bad\nimport Other\nBad.make()', {
            '/app/Bad.lm':
                'type Bad := []\ntype Secret := Int\nimpl Bad { fn make() { Secret.(1) } }',
            '/app/Other.lm':
                'type Other := []\ntype Hidden := Int\nimpl Other { fn make() { Hidden.(2) } }',
        });
        throw Error('accepted leaking modules');
    } catch (e) {
        expect(e).toBeInstanceOf(CompileError);
        expect((e as CompileError).diagnostics.map((d) => d.code)).toEqual([
            'private-type-leak',
            'private-type-leak',
        ]);
        expect(
            (e as CompileError).diagnostics.every((d) =>
                d.related.some((r) => r.sourceId === '/app/main.lm'),
            ),
        ).toBe(true);
    }
});
