import { describe, expect, it } from 'bun:test';
import { checkProgram, MemoryModuleHost } from './module-check.ts';
import { CompileError } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { sourceDomain } from '../src/lowering/pattern-coverage.ts';
import { coversPatterns } from '../src/pattern-coverage.ts';
import { con } from '../src/frontend/types.ts';

const scalar =
    'type opaque Token := Int\nimpl Token { fn make() { wrap(7) }\n fn read(Token.(n)) { n } }\nfn wrap(n) { Token.(n) }';
const record =
    'type opaque Token := { secret: Int, extra: Int }\nimpl Token { fn make() { Token.{ secret: 7, extra: 8 } }\n fn read(Token.{ secret, extra }) { secret + extra } }';
const union =
    'type opaque Token := [Secret(Int), Hidden]\nimpl Token { fn make() { Token.Secret(7) }\n fn read(t: Token) { match t { Secret(n) -> n; Hidden -> 0 } } }';
const source = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
function check(body: string, module = scalar) {
    return checkProgram(source(`import Token as T\n${body}`), {
        host: new MemoryModuleHost({ '/app/Token.lm': module }),
    });
}
function refused(body: string, module = scalar) {
    try {
        check(body, module);
    } catch (error) {
        expect(error).toBeInstanceOf(CompileError);
        const diagnostics = (error as CompileError).diagnostics;
        expect(diagnostics.map((d) => d.code)).toContain('opaque-representation');
        const d = diagnostics.find((d) => d.code === 'opaque-representation')!;
        expect(d.primary?.sourceId).toBe('/app/main.lm');
        expect(d.related).toContainEqual(
            expect.objectContaining({
                sourceId: '/app/Token.lm',
                label: 'opaque type declared here',
            }),
        );
        expect(d.help.join(' ')).toContain('exported operation');
        expect(d.message).not.toContain('Secret');
        expect(d.message).not.toContain('Hidden');
        expect(d.message).not.toContain('secret');
        return;
    }
    throw Error(`Unexpectedly accepted: ${body}`);
}

describe('opaque representation operation audit', () => {
    it('lets an opaque record declare a field default', () => {
        const withDefault =
            'type opaque Token := { secret: Int = 7, extra: Int }\nimpl Token { fn make() { Token.{ secret: 7, extra: 8 } }\n fn read(Token.{ secret, extra }) { secret + extra } }';
        expect(() => check('T.read(T.make())', withDefault)).not.toThrow();
    });
    const shapes = [
        ['scalar', scalar, 'T.(7)', 'T.(n)'],
        [
            'tuple',
            'type opaque Token := (Int, Int)\nimpl Token { fn make() { Token.(7, 8) } }',
            'T.(7, 8)',
            'T.(a, b)',
        ],
        ['record', record, 'T.{ secret: 1, extra: 2 }', 'T.{ secret, ...rest }'],
        [
            'list',
            'type opaque Token := List(Int)\nimpl Token { fn make() { Token.([7]) } }',
            'T.([7])',
            'T.([n, ...rest])',
        ],
        ['union', union, 'T.Secret(7)', 'T.Secret(n)'],
    ];
    for (const [name, module, construction, pattern] of shapes) {
        it(`refuses qualified ${name} construction`, () => refused(construction, module));
        it(`refuses ${name} parameter inspection`, () =>
            refused(`fn inspect(${pattern}) { 0 }`, module));
        it(`refuses owned ${name} let inspection`, () =>
            refused(`{ let ${pattern} = T.make()\n0 }`, module));
        it(`refuses owned ${name} match inspection`, () =>
            refused(`match T.make() { ${pattern} -> 0; _ -> 1 }`, module));
        it(`refuses borrowed ${name} parameter inspection`, () =>
            refused(`fn inspect(mut ~${pattern}) { 0 }`, module));
        it(`refuses borrowed ${name} let inspection`, () =>
            refused(`{ let mut t = dup(T.make())\nlet ${pattern} = ~t\n0 }`, module));
        it(`refuses borrowed ${name} match inspection`, () =>
            refused(
                `{ let mut t = dup(T.make())\nmatch ~t { ${pattern} -> (); _ -> () }\nt }`,
                module,
            ));
    }
    for (const body of [
        'T.Hidden',
        'T.Misspelled',
        'fn take(x: T) { x }\ntake(Secret(1))',
        'fn inspect(t: T) { match t { Secret(n) -> n; _ -> 0 } }',
        'fn inspect(t: T) { match t { Hidden -> 0; T.Secret(n) -> n } }',
        'fn inspect(t: T) { match t { ...rest -> rest } }',
        'fn inspect(mut t: T) { match ~t { ...rest -> () } }',
    ])
        it(`refuses union context: ${body}`, () => refused(body, union));
    for (const body of [
        'fn take(x: T) { x }\ntake({ secret: 1, extra: 2 })',
        'fn inspect(t: T) { let {} = t\n0 }',
        'fn inspect(t: T) { let { secret } = t\nsecret }',
        '{ let mut t = dup(T.make())\nt.secret }',
        '{ let mut t = dup(T.make())\nt.misspelled }',
        '{ let mut t = dup(T.make())\nt.secret := 1\nt }',
        '{ let mut t = dup(T.make())\nlet s = ~t.secret\n!s }',
        '{ let mut t = dup(T.make())\n{ ...t } }',
        '{ ...T.make() }',
        '{ let mut t = dup(T.make())\n{ ...t, secret = 1 } }',
        '{ let t = { token: T.make() }\nt.token.secret }',
        'type Parent := { token: T }\n{ let t = Parent.{ token: T.make() }\nt.token.secret }',
        'type Parent := { token: T }\nfn inspect(Parent.{ token: {secret} }) { secret }',
    ])
        it(`refuses record context: ${body}`, () => refused(body, record));
    it('refuses constructor lenses before checking restoration of their arguments', () => {
        refused('{ let mut a = 1\nlet b = ~T.(a)\n!b }');
        refused('{ let mut a = 1\nlet b = ~T.Secret(a)\n!b }', union);
    });
    it('refuses raw scalar/tuple/list patterns without treating an opaque value as structural', () => {
        refused('fn inspect(t: T) { match t { 7 -> 1; _ -> 0 } }');
        refused('fn inspect(t: T) { let (a, b) = t\na }');
        refused('fn inspect(t: T) { match t { [] -> 1; _ -> 0 } }');
    });
    it('retains whole-value binding, catch-alls, borrowing and replacement', () => {
        for (const module of [scalar, record, union]) {
            const p = check(
                `fn pass(t: T) { match t { whole -> whole } }
fn replace(mut ~t) { t := dup(T.make()) }
{ let mut t = dup(pass(T.make()))
{ let whole = ~t
replace(~whole) }
T.read(t) }`,
                module,
            );
            verifyTypedProgram(p);
            expect(executeTypedProgram(p)).toBe(module === record ? 15 : 7);
        }
    });
    it('keeps same-file helpers, sibling impls, nested types and rejects inside the boundary', () => {
        const module = `type opaque Token := { secret: Int }
impl Token {
 fn make() { helper(7) }
 fn read(t) { Sibling.read(t) }
 type opaque Nested := Int
 fn nested() { Nested.(8) }
 fn nestedRead(Nested.(n)) { n }
}
type Sibling := []
impl Sibling {
 fn read(t: Token) { let {secret} = t
 secret }
}
fn helper(n) { Token.{secret: n} }
borrow :: (mut ~Token) => ()
fn borrow(mut ~t) { match ~t { Token.{secret} -> { secret := 9
 () } } }
fn spread(t: Token) { {...t} }
rejects "same file sees fields" { let mut t = dup(Token.make())
 t.secret + true }
test "same file borrows representation" { let mut t = dup(Token.make())
 borrow(~t)
 assertEqual(Token.read(t), 9) }`;
        const p = check('(T.read(T.make()), T.nestedRead(T.nested()))', module);
        verifyTypedProgram(p);
        expect(executeTypedProgram(p)).toEqual([7, 8]);
    });
    it('checks dual-mode owned, borrowed and whole-value operations with existing ownership rules', () => {
        for (const body of [
            'inspect :: (mut T) => mut Int\nfn inspect(mut t) { let mut T.(n) = t\nn }',
            '{ let mut t = dup(T.make())\nmatch ~t { T.(n) -> () }\nt }',
        ])
            refused(body, scalar);
        const p = check('fn pass(t: T) { t }\nT.read(pass(T.make()))', scalar);
        verifyTypedProgram(p);
        expect(executeTypedProgram(p)).toBe(7);
    });
    it('uses canonical ownership across exposed names and local aliases', () => {
        for (const body of [
            'import Token as T exposing [Inner]\nInner.(1)',
            'import Token as T\ntype Alias = T.Inner\nAlias.(1)',
            'import Token as T\ntype Token := Int\nT.Inner.(1)',
        ]) {
            try {
                checkProgram(source(body), {
                    host: new MemoryModuleHost({
                        '/app/Token.lm':
                            'type Token := []\nimpl Token { type opaque Inner := Int }',
                    }),
                });
            } catch (error) {
                expect(error).toBeInstanceOf(CompileError);
                expect((error as CompileError).diagnostics.map((d) => d.code)).toContain(
                    body.includes('type Alias') ? 'not-nominal' : 'opaque-representation',
                );
                continue;
            }
            throw Error(`Unexpectedly accepted: ${body}`);
        }
    });
    it('keeps diagnostics and cross-file source excerpts free of hidden representation details', () => {
        try {
            check('T.Misspelled', union);
        } catch (error) {
            const rendered = (error as CompileError).render();
            expect(rendered).toContain('/app/Token.lm:');
            expect(rendered).toContain('opaque type declared here');
            for (const hidden of ['Secret', 'Hidden', ':=', 'laminar-module:'])
                expect(rendered).not.toContain(hidden);
            return;
        }
        throw Error('Unexpectedly accepted');
    });
    it('retains structural bare tags without an opaque context', () => {
        expect(executeTypedProgram(check('match Secret(9) { Secret(n) -> n }', union))).toBe(9);
    });
    it('keeps an external empty opaque domain abstract', () => {
        const abstract = {
            kind: 'abstract' as const,
            opaque: true as const,
            params: [],
            capabilities: { impossible: false, required: [] },
        };
        const domain = sourceDomain(con('Empty'), (t) => t, new Map([['Empty', abstract]]));
        expect(domain.constructors).toBeUndefined();
        expect(coversPatterns(domain, [])).toBe(false);
        expect(coversPatterns(domain, [null])).toBe(true);
        refused('fn inspect(t: T) { match t { T.NoSuchCase -> 0 } }', 'type opaque Token := []');
    });
});
