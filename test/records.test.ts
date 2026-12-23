import { isTypeDecl } from '../src/frontend/ast.ts';
import { describe, expect, it } from 'bun:test';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import type { Decl, FlatItem } from '../src/frontend/ast.ts';
import { Checker, checkTypedFile } from '../src/frontend/check.ts';
import { TypeDiagnostic, printType } from '../src/frontend/types.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';

const parseFile = (source: string): FlatItem[] =>
    readLines(source).nodes.map((node) => {
        const parsed = grammar.parse<FlatItem>('FileItem', node);
        if (parsed.type === 'failure') throw new Error(`Parse failed: ${source}`);
        return parsed.value;
    });
const typeOf = (source: string) => {
    const checker = new Checker();
    let last = '',
        declaration: Decl | undefined;
    for (const item of parseFile(source)) {
        if (item.type === 'decl') declaration = item;
        else if (isTypeDecl(item)) checker.addType(item);
        else {
            const checked = checker.check(item, declaration);
            declaration = undefined;
            last = printType(checked.type);
            if (item.type === 'fn' && item.name) checker.publish(checked);
        }
    }
    return last;
};
const run = (source: string) => executeTypedProgram(checkTypedFile(parseFile(source)).program);
const code = (source: string) => {
    try {
        typeOf(source);
    } catch (e) {
        if (e instanceof TypeDiagnostic) return e.code;
        throw e;
    }
    throw new Error('Expected a diagnostic');
};
/** The checked defaults of each nominal record type, by type and field name. */
const defaultsOf = (source: string) => {
    const checker = new Checker();
    const found: Record<string, Record<string, unknown>> = {};
    for (const item of parseFile(source)) {
        if (!isTypeDecl(item)) continue;
        checker.addType(item);
        const definition = checker.checkedInterface.types.get(item.name.text);
        if (definition?.kind === 'nominal' && definition.defaults)
            found[item.name.text] = definition.defaults;
    }
    return found;
};

describe('records: parsing', () => {
    it('parses literals, patterns and types', () => {
        const [lit] = parseFile('{x: 1, y: 2}');
        expect(lit).toMatchObject({ type: 'record', fields: [{ name: 'x' }, { name: 'y' }] });
        const [single] = parseFile('{x: 1}');
        expect(single).toMatchObject({ type: 'record', fields: [{ name: 'x' }] });
        const [fn] = parseFile('fn f(mut {x, y: b}) { x }');
        expect(fn).toMatchObject({
            args: [
                {
                    pat: {
                        type: 'record',
                        fields: [{ name: 'x', pat: { type: 'id' } }, { name: 'y' }],
                    },
                },
            ],
        });
        const [alias] = parseFile('type P = {x: Int, y: Bool}');
        expect(alias).toMatchObject({ alias: { type: 'record' } });
    });
});

describe('records: types', () => {
    it('infers structural, field-order independent types', () => {
        expect(typeOf('{y: true, x: 1}')).toBe('{x: Int, y: Bool}');
        expect(typeOf('{x: {y: 1}}')).toBe('{x: {y: Int}}');
        expect(typeOf('{x: 1}')).toBe('{x: Int}');
    });
    it('destructures, in any field order', () => {
        expect(typeOf('{\n let mut {y, x} = {x: 1, y: true}\n (y, x)\n}')).toBe('(Bool, Int)');
        expect(typeOf('{\n let mut {x: a, y: _} = {x: 1, y: true}\n a\n}')).toBe('Int');
    });
    it('checks annotations and aliases', () => {
        const src =
            'type P = {x: Int, y: Bool}\nf :: (mut P) => mut Int\nfn f(mut {x, y: _}) { x }\nf({y: false, x: 3})';
        expect(typeOf(src)).toBe('Int');
        expect(
            code('type P = {x: Int}\nf :: (mut P) => mut Int\nfn f(mut {x}) { x }\nf({x: true})'),
        ).toBe('type-mismatch');
    });
    it('rejects mismatches', () => {
        expect(code('{\n let mut {x, z} = {x: 1, y: 2}\n x\n}')).toBe('type-mismatch');
        // A pattern may name only some of the fields.
        expect(typeOf('{\n let mut {x} = {x: 1, y: 2}\n x\n}')).toBe('Int');
        expect(code('{x: 1, x: 2}')).toBe('duplicate-field');
        expect(code('{\n let mut {x, x} = {x: 1}\n x\n}')).toBe('duplicate-field');
    });
    it('keeps affine use per record', () => {
        expect(code('{\n let mut r = {x: 1}\n (r, r)\n}')).toBe('use-after-move');
    });
    it('supports lens patterns that update one field in place', () => {
        const src = `fn inc(mut ~c) { c := c + 1 }
fn bumpx(mut ~{x, y}) {
    inc(~x)
    2
}
{
    let mut r = {y: true, x: 1}
    (bumpx(~r), r)
}`;
        expect(typeOf(src)).toBe('(Int, {x: Int, y: Bool})');
    });
});

describe('records: field defaults', () => {
    it('parses a default after the complete field type', () => {
        const [decl] = parseFile('type X := {a: Int = 5, b: Int}');
        expect(decl).toMatchObject({
            backing: {
                fields: [
                    {
                        name: 'a',
                        type: { type: 'id', text: 'Int' },
                        default: { type: 'number', int: '5' },
                    },
                    { name: 'b' },
                ],
            },
        });
        // A field type that itself starts with `=` does not take the default's `=`.
        const [lens] = parseFile('type X := {a: =Int = 5}');
        expect(lens).toMatchObject({
            backing: {
                fields: [
                    {
                        name: 'a',
                        type: { type: 'lens', left: { type: 'id', text: 'Int' } },
                        default: { type: 'number', int: '5' },
                    },
                ],
            },
        });
    });
    it('canonicalizes scalar defaults without source positions', () => {
        const found = defaultsOf(`type X := {
    i: Int = -5,
    f: Float = -0.0,
    s: String = "hi\\n",
    b: Bool = true,
    c: Char = 'x',
    t: (Int, Bool) = (1, true),
}`);
        expect(found.X).toEqual({
            i: { kind: 'int', text: '-5', scalar: 'Int' },
            f: { kind: 'float', value: -0 },
            s: { kind: 'string', value: 'hi\n' },
            b: { kind: 'bool', value: true },
            c: { kind: 'char', value: 'x' },
            t: {
                kind: 'tuple',
                items: [
                    { kind: 'int', text: '1', scalar: 'Int' },
                    { kind: 'bool', value: true },
                ],
            },
        });
        expect(Object.is((found.X!.f as { value: number }).value, -0)).toBe(true);
        // A literal written for a Float field canonicalizes to that Float.
        expect(defaultsOf('type Y := {f: Float = 5}').Y).toEqual({
            f: { kind: 'float', value: 5 },
        });
        expect(defaultsOf('type Z := {n: U8 = 200}').Z).toEqual({
            n: { kind: 'int', text: '200', scalar: 'U8' },
        });
        expect(code('type Z := {n: U8 = 300}')).toBe('literal-range');
    });
    it('canonicalizes constructors, options, lists and records', () => {
        expect(
            defaultsOf(`type Color := [Red, Green]
type X := {
    color: Color = Color.Red,
    bare: Color = Red,
}`).X,
        ).toEqual({
            color: { kind: 'constructor', type: 'Color', tag: 'Red', args: [] },
            bare: { kind: 'constructor', type: 'Color', tag: 'Red', args: [] },
        });
        expect(defaultsOf('type X := {o: Option(Int) = None, s: Option(Int) = Some(1)}').X).toEqual(
            {
                o: { kind: 'option', value: null },
                s: { kind: 'option', value: { kind: 'int', text: '1', scalar: 'Int' } },
            },
        );
        expect(defaultsOf('type X := {l: List(Int) = [1, 2]}').X).toEqual({
            l: {
                kind: 'list',
                items: [
                    { kind: 'int', text: '1', scalar: 'Int' },
                    { kind: 'int', text: '2', scalar: 'Int' },
                ],
            },
        });
        expect(defaultsOf('type X := {r: {b: Bool, a: Int} = {a: 1, b: true}}').X).toEqual({
            r: {
                kind: 'record',
                fields: [
                    { name: 'a', value: { kind: 'int', text: '1', scalar: 'Int' } },
                    { name: 'b', value: { kind: 'bool', value: true } },
                ],
            },
        });
    });
    it('rejects defaults outside a nominal record backing', () => {
        expect(code('type S = {a: Int = 5}')).toBe('default-position');
        expect(code('type X := [A({a: Int = 5})]')).toBe('default-position');
        expect(code('type X := ({a: Int = 5}, Int)')).toBe('default-position');
        expect(code('fn f(mut x: {a: Int = 5}) { x }')).toBe('default-position');
        expect(code('f :: () ={n: Int = 5}> mut Int\nfn f() { 1 }')).toBe('default-position');
        expect(code('type X := {a: Int = 5, ...r}')).toBe('default-position');
        expect(code('type X(T) := {a: Int = 5}')).toBe('default-generic');
    });
    it('rejects defaults that are not closed literal data', () => {
        expect(code('fn f() { 1 }\ntype X := {a: Int = f}')).toBe('default-literal');
        expect(code('fn f(mut c: Int) { 1 }\ntype X := {a: Int = c}')).toBe('default-literal');
        expect(code('type X := {a: Int = f()}')).toBe('default-literal');
        expect(code('type X := {a: Int = 1 + 2}')).toBe('default-literal');
        expect(code('type X := {a: String = "a ${1}"}')).toBe('default-literal');
        expect(code('type X := {p: {a: Int} = {a: 1, ...r}}')).toBe('default-literal');
        expect(code('type X := {a: Int = if true { 1 } else { 2 }}')).toBe('default-literal');
    });
    it('checks the default against the field type at the value', () => {
        expect(code('type X := {a: Int = true}')).toBe('type-mismatch');
        expect(code('type X := {a: Option(Int) = Some(true)}')).toBe('type-mismatch');
    });
});

describe('records: applying field defaults', () => {
    it('fills the fields an explicit construction omits', () => {
        const settings = `type S := {w: U32 = 800, h: U32 = 600, t: String = "Untitled"}
{let mut s = S.{w: 1024}
(s.w, s.h, s.t)}`;
        expect(run(settings)).toEqual([1024, 600, 'Untitled']);
    });
    it('fills a contextual literal and construction through an alias', () => {
        const src = `type P := {x: Int = 1, y: Int = 2, req: Int}
type A = P
fn make(): A { {req: 3} }
{let mut a = make()
(a.x, a.y, a.req)}`;
        expect(run(src)).toEqual([1, 2, 3]);
    });
    it('fills nested defaults', () => {
        const src = `type Inner := {a: Int = 1, b: Int = 2}
type Outer := {inner: Inner = Inner.{a: 3}, c: Int = 4}
{let mut o = Outer.{c: 5}
(o.inner.a, o.inner.b, o.c)}`;
        expect(run(src)).toEqual([3, 2, 5]);
    });
    it('lets an explicit value win, including zero, false and None', () => {
        const src = `type C := {a: Int = 1, b: Bool = true, o: Option(Int) = None, n: Int}
{let mut c = C.{a: 0, b: false, o: Some(9), n: 1}
(c.a, c.b, match c.o { None -> 0; mut Some(x) -> x })}`;
        expect(run(src)).toEqual([0, false, 9]);
    });
    it('still requires a field without a default', () => {
        expect(code('type C := {a: Int = 1, b: Int}\nfn f() { C.{a: 2} }')).toBe('type-mismatch');
    });
    it('never falls back for an explicit value that does not check', () => {
        expect(code('type C := {a: Int = 1, b: Int}\nfn f() { C.{a: true, b: 2} }')).toBe(
            'type-mismatch',
        );
    });
    it('lowers values of every literal shape', () => {
        const src = `type Color := [Red, Green]
type C := {
    color: Color = Color.Green,
    opt: Option(Int) = Some(7),
    list: List(Int) = [1, 2],
    tup: (Int, Bool) = (3, true),
    rec: {a: Int} = {a: 9},
    n: Int,
}
{let mut c = C.{n: 0}
(match c.color { Red -> 0; Green -> 1 },
 match c.opt { None -> 0; mut Some(x) -> x },
 match c.list { [] -> 0; mut [h, ..._] -> h },
 c.tup,
 c.rec.a)}`;
        expect(run(src)).toEqual([1, 7, 1, [3, true], 9]);
    });
    it('refuses to rely on a default through a spread', () => {
        expect(
            code(`type P := {x: Int = 1, y: Int}
fn f(mut r: {z: Int}): P { P.{...r, y: 9} }
f({z: 5})`),
        ).toBe('default-spread');
    });
    it('allows a spread that supplies every defaulted field', () => {
        const src = `type P := {x: Int = 1, y: Int = 2}
fn bump(mut p: P): P { P.{...p, y = 9} }
{let mut p = P.{x: 5}
let mut q = bump(p)
(q.x, q.y)}`;
        expect(run(src)).toEqual([5, 9]);
    });
    it('fills omitted defaults at lowering, in declaration order', () => {
        const { program } = checkTypedFile(
            parseFile(`type P := {x: Int = 1, y: Int}
{let mut {x, y} = P.{y: 2}
(x, y)}`),
        );
        // The tuple is the constructed record in name order: the default x then the written y.
        expect(executeTypedProgram(program)).toEqual([1, 2]);
    });
});

describe('records: reference evaluation', () => {
    it('builds, destructures and updates', () => {
        // Evaluated as name-sorted tuples.
        expect(run('{y: 2, x: 1}')).toEqual([1, 2]);
        expect(run('{\n let mut {y, x} = {x: 1, y: 2}\n (y, x)\n}')).toEqual([2, 1]);
        expect(
            run(`fn inc(mut ~c) { c := c + 1 }
fn bumpx(mut ~{x, y}) {
    inc(~x)
    2
}
{
    let mut r = {y: 10, x: 1}
    (bumpx(~r), r)
}`),
        ).toEqual([2, [2, 10]]);
    });
    it('matches nested record patterns in case', () => {
        expect(
            run(`{
    match {a: Some(1), b: 5} {
        mut {a: Some(n), b} -> n + b
        mut {a: None, b} -> b
    }
}`),
        ).toEqual(6);
    });
    it('checks as well as executes a destructuring block', () => {
        expect(() =>
            checkTypedFile(parseFile('{\n let mut {y, x} = {x: 1, y: 2}\n (y, x)\n}')),
        ).not.toThrow();
    });
});

describe('records: attribute access', () => {
    it('moves one field out of a record, leaving the rest usable', () => {
        expect(typeOf('{\n let mut r = {x: 1, y: true}\n (r.y, r.x)\n}')).toBe('(Bool, Int)');
        expect(typeOf('{\n let mut r = {a: {b: 1}, c: 2}\n r.a.b\n}')).toBe('Int');
        expect(run('{\n let mut r = {y: 10, x: 1}\n (r.y, r.x)\n}')).toEqual([10, 1]);
        expect(run('{\n let mut r = {a: {b: 7}, c: 2}\n r.a.b + r.c\n}')).toEqual(9);
    });
    it('is affine per field', () => {
        expect(code('{\n let mut r = {x: 1}\n (r.x, r.x)\n}')).toBe('use-after-move');
        expect(code('{\n let mut r = {x: 1, y: 2}\n let mut a = r.x\n r\n}')).toBe(
            'use-after-move',
        );
    });
    it('rejects unknown fields and unknown record types', () => {
        expect(code('{\n let mut r = {x: 1}\n r.z\n}')).toBe('unknown-field');
        // A value of unknown type becomes a record with at least that field.
        expect(typeOf('fn f(mut r) { r.x }')).toBe('(mut {x: a, ...b}) => mut a');
        expect(code('{\n let mut r = 1\n r.x\n}')).toBe('unknown-record');
        expect(code('f(1).x')).toBe('field-target');
    });
    it('focuses a field as a lens', () => {
        const src = `fn inc(mut ~c) { c := c + 1 }
{
    let mut r = {y: 10, x: 1}
    inc(~r.x)
    r.x := r.x + 5
    r
}`;
        expect(typeOf(src)).toBe('{x: Int, y: Int}');
        expect(run(src)).toEqual([7, 10]);
        expect(
            run(`fn inc(mut ~c) { c := c + 1 }
{
    let mut r = {a: {b: 1}, c: 0}
    inc(~r.a.b)
    r
}`),
        ).toEqual([[2], 0]);
    });
    it('supports persistent field aliases', () => {
        const src = `fn inc(mut ~c) { c := c + 1 }
{
    let mut r = {y: 10, x: 1}
    {
        let a = ~r.x
        inc(~a)
    }
    r
}`;
        expect(run(src)).toEqual([2, 10]);
    });
    it('checks a bare field read', () => {
        expect(checkTypedFile(parseFile('{\n let mut r = {x: 1}\n r.x\n}')).program).toBeDefined();
    });
});
