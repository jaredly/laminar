import { describe, expect, it } from 'bun:test';
import { analyzeProgram, checkProgram, MemoryModuleHost } from './module-check.ts';
import { CompileError } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';

const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const options = (files: Record<string, string>) => ({
    host: new MemoryModuleHost(files),
});
const token = `type Hidden := String
type opaque Token := Hidden
impl Token {
 fn make(text) { wrap(text) }
 fn reveal(token) { let Token.(Hidden.(text)) = token
 text }
}
fn wrap(text) { Token.(Hidden.(text)) }`;
function rejects(text: string, files: Record<string, string>, expected: string) {
    try {
        checkProgram(root(text), options(files));
        throw Error('unexpectedly accepted');
    } catch (e) {
        expect(e).toBeInstanceOf(CompileError);
        expect((e as CompileError).diagnostics.map((d) => d.code)).toContain(expected);
    }
}

describe('opaque imported interfaces', () => {
    it('accepts a private backing and publishes only an abstract source identity', () => {
        const files = { '/app/Token.lm': token };
        const checked = analyzeProgram(
            root('import Token as T\nT.reveal(T.make("secret"))'),
            options(files),
        );
        const iface = [...checked.interfaces.values()].find(
            (i) => i.source.path === '/app/Token.lm',
        )!;
        const id = iface.exports.get('')!.identity;
        expect(iface.checked.types.get(id)).toMatchObject({
            kind: 'abstract',
            opaque: true,
            params: [],
            capabilities: {
                impossible: false,
                required: [],
                equalityImpossible: true,
                equalityRequired: [],
            },
        });
        expect(iface.checked.types.size).toBe(1);
        for (const field of ['backing', 'cases', 'wraps', 'quantified'])
            expect(iface.checked.types.get(id)).not.toHaveProperty(field);
        expect(iface.checked.constructors.size).toBe(0);
        expect(iface.checked.implementation!.types.size).toBe(2);
        expect(iface.checked.implementation!.types.get(id)).toMatchObject({
            kind: 'nominal',
            opaque: true,
        });
        const p = checkProgram(
            root('import Token as T\nT.reveal(T.make("secret"))'),
            options(files),
        );
        expect(p.imports.some((i) => i.definition.startsWith(`constructor/${id}/`))).toBe(true);
        verifyTypedProgram(p);
        expect(executeTypedProgram(p)).toBe('secret');
    });

    it('still rejects a private backing on a transparent export', () => {
        rejects(
            'import Token',
            { '/app/Token.lm': token.replace('type opaque Token', 'type Token') },
            'private-type-leak',
        );
    });

    it('rejects private types in public methods, aliases, type arguments, needs and errors', () => {
        for (const extra of [
            'fn leak() { Hidden.("secret") }',
            'fn leak(x: Hidden) { x }',
            'alias Leak = List(Hidden)',
            'fn leak() { throw Secret(Hidden.("secret")) }',
            'fn leak() { take(#secret) }',
        ])
            rejects(
                'import Token',
                {
                    '/app/Token.lm': `${token.replace('impl Token {', `impl Token {\n${extra}\n`)}\nfn take(x: Hidden) { 1 }`,
                },
                'private-type-leak',
            );
        rejects(
            'import Box',
            {
                '/app/Box.lm':
                    'type Hidden := Int\ntype opaque Box(a) := a\nimpl Box { fn leak() { Box.(Hidden.(1)) } }',
            },
            'private-type-leak',
        );
    });

    it('allows a transparent public wrapper to contain an opaque public type', () => {
        const p = checkProgram(
            root('import Envelope\nEnvelope.read(Envelope.make(7))'),
            options({
                '/app/Envelope.lm': `type Hidden := Int
type Envelope := { token: Envelope.Token }
impl Envelope {
 type opaque Token := Hidden
 fn make(n) { Envelope.{ token: Token.(Hidden.(n)) } }
 fn read(Envelope.{ token }) { let Token.(Hidden.(n)) = token
 n }
}`,
            }),
        );
        expect(executeTypedProgram(p)).toBe(7);
    });

    it('keeps nested public opaque types and their members reachable through exposing', () => {
        const p = checkProgram(
            root('import Api as A exposing [Token]\nToken.read(A.Token.make(9))'),
            options({
                '/app/Api.lm': `type Api := []
type Hidden := Int
impl Api {
 type opaque Token := Hidden
 impl Token {
  fn make(n) { Token.(Hidden.(n)) }
  fn read(Token.(Hidden.(n))) { n }
 }
}`,
            }),
        );
        expect(executeTypedProgram(p)).toBe(9);
    });

    it('carries opaque constants through imported and exposed constant aliases', () => {
        const p = checkProgram(
            root('import Token as T exposing [value]\nconst copy = value\nT.read(copy)'),
            options({
                '/app/Token.lm': `type opaque Token := String
impl Token {
 const value = Token.("secret")
 fn read(Token.(text)) { text }
}`,
            }),
        );
        expect(executeTypedProgram(p)).toBe('secret');
    });

    it('hides the opaque values that a constant holds when the constant is reported', () => {
        const source = (result: string) => `type opaque Token := String
type Holder(a) := {held: a}
impl Token {
 const value = Token.("secret")
 const holder = Holder.({held: [value]})
}
const pair = (Token.value, [Token.value], {token: Token.value}, Has(Token.value), Token.holder)
${result}`;
        const reported = (result: string) =>
            JSON.stringify(executeTypedProgram(checkProgram(root(source(result)))));
        expect(reported('Token.value')).toBe('"<Token>"');
        expect(reported('pair').match(/<Token>/g)).toHaveLength(5);
        expect(reported('pair')).not.toContain('secret');
    });

    it('resolves exported aliases in their defining file while hiding backing dependencies', () => {
        const files = {
            '/app/Token.lm': `${token.replace('impl Token {', 'impl Token {\ntype Alias(a) = Private(a)\n')}\ntype Private(a) = Token`,
        };
        const source =
            'import Token as T exposing [Alias]\ntype Private = String\nfn pass(x: Alias(Int)) { x }\nT.reveal(pass(T.make("secret")))';
        const checked = analyzeProgram(root(source), options(files));
        const iface = [...checked.interfaces.values()].find(
            (i) => i.source.path === '/app/Token.lm',
        )!;
        const alias = iface.checked.types.get(iface.exports.get('Alias')!.identity)!;
        expect(alias).toMatchObject({ kind: 'alias', params: ['a'] });
        expect(alias).toHaveProperty('body');
        expect([...iface.checked.types.values()].filter((t) => t.kind === 'nominal')).toEqual([]);
        expect(executeTypedProgram(checkProgram(root(source), options(files)))).toBe('secret');
    });

    it('resolves erased private alias arguments without publishing their definitions', () => {
        const files = {
            '/app/Token.lm': `type opaque Token := String
type Hidden := Int
alias Ignore(a) = Token
impl Token {
 alias Alias = Ignore(Hidden)
 fn make() { Token.("secret") }
 fn read(Token.(text)) { text }
}`,
        };
        const text =
            'import Token as T exposing [Alias]\nfn pass(x: Alias) { x }\nT.read(pass(T.make()))';
        const checked = analyzeProgram(root(text), options(files));
        const iface = [...checked.interfaces.values()].find(
            (i) => i.source.path === '/app/Token.lm',
        )!;
        expect(iface.checked.types.size).toBe(2);
        rejects('import Token\nfn bad(x: Hidden) { x }', files, 'unknown-type');
        expect([...iface.checked.types.values()].filter((t) => t.kind === 'nominal')).toEqual([]);
        expect(executeTypedProgram(checkProgram(root(text), options(files)))).toBe('secret');
    });

    it('retains declaration order when an imported public union alias uses private aliases', () => {
        const p = checkProgram(
            root(
                'import Token as T\ntype Choice := T.Alias\nmatch Choice.Yes(3) { Choice.Yes(n) -> n; Choice.No -> 0 }',
            ),
            options({
                '/app/Token.lm':
                    'type opaque Token := []\nalias Private = [Yes(Int), No]\nimpl Token { alias Alias = Private }',
            }),
        );
        expect(executeTypedProgram(p)).toBe(3);
    });

    it('preserves identity and opacity through aliases, diamond imports and transitive schemes', () => {
        const files = {
            '/app/Token.lm': token,
            '/app/Left.lm':
                'import Token as T\ntype Left := []\nimpl Left { alias Alias = T\nfn make() { T.make("secret") } }',
            '/app/Right.lm':
                'import Token\ntype Right := []\nimpl Right { fn read(x: Token) { Token.reveal(x) } }',
        };
        const text =
            'import Left as L exposing [Alias]\nimport Right as R\nfn pass(x: Alias) { x }\nR.read(pass(L.make()))';
        const checked = analyzeProgram(root(text), options(files));
        expect(checked.graph.order.filter((u) => u.source.path === '/app/Token.lm')).toHaveLength(
            1,
        );
        const p = checkProgram(root(text), options(files));
        expect(p.nominalTypes?.filter((t) => t.opaque)).toHaveLength(1);
        expect(executeTypedProgram(p)).toBe('secret');
    });

    it('retains unused empty opaque linear declarations in abstract and linked registries', () => {
        const files = { '/app/Void.lm': 'type linear opaque Void(a) := []' };
        const checked = analyzeProgram(root('import Void\n1'), options(files));
        const iface = [...checked.interfaces.values()].find(
            (i) => i.source.path === '/app/Void.lm',
        )!;
        const id = iface.exports.get('')!.identity;
        expect(iface.checked.types.get(id)).toMatchObject({
            kind: 'abstract',
            opaque: true,
            linear: true,
            params: ['a'],
        });
        const p = checkProgram(root('import Void\n1'), options(files));
        expect(p.nominalTypes?.find((t) => t.name === id)).toMatchObject({
            opaque: true,
            linear: true,
            cases: [],
            parameters: 1,
        });
        verifyTypedProgram(p);
    });

    it('exports structural capability facts without the hidden function representation', () => {
        const files = {
            '/app/Callback.lm':
                'type Hidden := () ={![]}> Int\ntype opaque Callback := Hidden\nimpl Callback { fn make() { Callback.(Hidden.(fn () { 1 })) } }',
        };
        const checked = analyzeProgram(root('import Callback'), options(files));
        const iface = [...checked.interfaces.values()].find(
            (i) => i.source.path === '/app/Callback.lm',
        )!;
        expect(iface.checked.types.get(iface.exports.get('')!.identity)).toMatchObject({
            kind: 'abstract',
            capabilities: { impossible: true, required: [] },
        });
        checkProgram(root('import Callback\n{ let mut c = Callback.make()\n!c }'), options(files));
    });

    it('preserves generic capability obligations and propagation through transparent holders', () => {
        const files = {
            '/app/Box.lm': `type Hidden(a) := a
type opaque Box(a) := Hidden(a)
impl Box {
 derive eq
 fn make(x) { Box.(Hidden.(x)) }
}`,
        };
        const checked = analyzeProgram(root('import Box'), options(files));
        const iface = [...checked.interfaces.values()].find(
            (i) => i.source.path === '/app/Box.lm',
        )!;
        expect(iface.checked.types.get(iface.exports.get('')!.identity)).toMatchObject({
            kind: 'abstract',
            capabilities: {
                impossible: false,
                required: [0],
                equalityImpossible: false,
                equalityRequired: [0],
            },
        });
        rejects('import Box\n{ let a = Box.make(fn () { 1 })\na == a }', files, 'not-comparable');
        const callbacks = {
            '/app/Callback.lm':
                'type opaque Callback := () ={![]}> Int\nimpl Callback { fn make() { Callback.(fn () { 1 }) } }',
        };
        checkProgram(
            root(
                'import Callback\ntype Holder := Callback\n{ let mut h = Holder.(Callback.make())\n!h }',
            ),
            options(callbacks),
        );
    });

    it('retains private linear constructor facts for linking while enforcing public ownership', () => {
        const files = {
            '/app/Ticket.lm': `type linear Hidden := Int
type linear opaque Ticket := Hidden
impl Ticket {
 fn make() { Ticket.(Hidden.(5)) }
 take :: (mut Ticket) => mut Int
 fn take(mut t) { let mut Ticket.(Hidden.(n)) = t
 n }
}`,
        };
        const p = checkProgram(root('import Ticket\nTicket.take(Ticket.make())'), options(files));
        verifyTypedProgram(p);
        expect(executeTypedProgram(p)).toBe(5);
        expect(
            p.imports.filter((i) => i.definition.startsWith('constructor/') && i.linearResult),
        ).toHaveLength(2);
        rejects('import Ticket\n{ let mut t = Ticket.make()\n!t }', files, 'dup-linear');
        rejects('import Ticket\n{ let mut t = Ticket.make()\n0 }', files, 'linear-unconsumed');
    });
});
