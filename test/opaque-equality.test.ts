import { describe, expect, it } from 'bun:test';
import { checkSource, CompileError } from './backend/checked-source.ts';
import { checkProgram, MemoryModuleHost } from '../src/modules.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { specializeProgram } from '../src/specialize/specialize.ts';
import { wasm32Emscripten } from '../src/backend/target.ts';
import { irCon } from '../src/typed-ir/typed-ir.ts';
import { reportingName } from '../src/reporting.ts';
import { rootType } from './root-identity.ts';

const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const module = (derive = false, backing = 'Int') => `type opaque Token := ${backing}
impl Token {
${derive ? 'derive eq' : ''}
fn make(x) { Token.(x) }
}`;
const codes = (run: () => unknown) => {
    try {
        run();
        return [];
    } catch (e) {
        if (!(e instanceof CompileError)) throw e;
        return e.diagnostics.map((d) => d.code);
    }
};
const imported = (body: string, derive = false, mode: 'pure' | 'dual' = 'pure', backing = 'Int') =>
    checkProgram(root(`import Token as T\n${body}`), {
        host: new MemoryModuleHost({ '/app/Token.lm': module(derive, backing) }),
        mode,
    });
function verified(source: string) {
    const p = checkSource(source);
    verifyTypedProgram(JSON.parse(JSON.stringify(p)));
    return p;
}

describe('opaque equality contracts', () => {
    for (const operation of [
        'a == b',
        'a != b',
        'try { assertEqual(a, b) } catch { AssertionFailed(_) -> () }',
        'compare(a, b)',
    ]) {
        const helper = 'fn compare(a, b) { a == b }\n';
        it(`requires opt-in inside and outside the defining file: ${operation}`, () => {
            expect(
                codes(() =>
                    checkSource(
                        `${module()}\n${helper}{ let a = Token.(1)\nlet b = Token.(1)\n${operation} }`,
                    ),
                ),
            ).toContain('not-comparable');
            const body = `${helper}{ let a = T.make(1)\nlet b = T.make(1)\n${operation} }`;
            expect(codes(() => imported(body))).toContain('not-comparable');
            const p = imported(body, true);
            verifyTypedProgram(JSON.parse(JSON.stringify(p)));
            const specialized = specializeProgram(p, wasm32Emscripten('test'), [
                { unit: p.units.at(-1)!.id, arguments: [] },
            ]);
            expect(executeTypedProgram(specialized.program)).toEqual(executeTypedProgram(p));
        });
    }
    it('propagates parameter obligations through recursive derives', () => {
        const declarations = `type opaque A(a) := [End(a), Next(B(a))]
type opaque B(a) := [Next(A(a))]
impl A { derive eq }
impl B { derive eq }
fn same(a, b) { a == b }`;
        expect(executeTypedProgram(verified(`${declarations}\nsame(A.End(1), A.End(1))`))).toBe(
            true,
        );
        expect(
            codes(() =>
                checkSource(`${declarations}\nsame(A.End(fn () { 1 }), A.End(fn () { 1 }))`),
            ),
        ).toContain('not-comparable');
    });
    it('exports generic equality obligations and compares transparent containers after opt-in', () => {
        const source = `type opaque Token(a) := a
impl Token { derive eq
fn make(x) { Token.(x) }
}`;
        const check = (body: string) =>
            checkProgram(root(`import Token as T\n${body}`), {
                host: new MemoryModuleHost({ '/app/Token.lm': source }),
                mode: 'dual',
            });
        const p = check('type Holder := T(Int)\nHolder.(T.make(1)) == Holder.(T.make(1))');
        verifyTypedProgram(p);
        expect(executeTypedProgram(p)).toBe(true);
        expect(codes(() => check('T.make(fn () { 1 }) == T.make(fn () { 1 })'))).toContain(
            'not-comparable',
        );
        const phantom = verified(
            'type opaque Phantom(a) := Int\nimpl Phantom { derive eq }\nfn same(x: Phantom(() => Int), y: Phantom(() => Int)) { x == y }\nsame(Phantom.(1), Phantom.(1))',
        );
        expect(executeTypedProgram(phantom)).toBe(true);
    });
    it('validates recursive derives and reports impossible ones at their item', () => {
        const valid =
            'type opaque Chain := [End, Next(Chain)]\nimpl Chain { derive eq }\nChain.Next(Chain.End) == Chain.Next(Chain.End)';
        expect(executeTypedProgram(verified(valid))).toBe(true);
        const invalid =
            'type opaque A := [Next(B)]\ntype opaque B := [Next(A), Callback(() ={![]}> Int)]\nimpl A { derive eq }\nimpl B { derive eq }';
        expect(codes(() => checkSource(invalid))).toContain('impossible-derive');
        try {
            checkSource(invalid);
        } catch (e) {
            expect(e).toBeInstanceOf(CompileError);
            expect((e as CompileError).diagnostics[0]!.primary!.span.start).toBe(
                invalid.indexOf('derive eq'),
            );
        }
    });
    it('blocks transparent containers and hidden opaque children without opt-in', () => {
        for (const wrap of ['[T.make(1)]', '(T.make(1), 2)', 'Holder.(T.make(1))'])
            expect(codes(() => imported(`type Holder := T\n${wrap} == ${wrap}`))).toContain(
                'not-comparable',
            );
        const source =
            'type opaque Hidden := Int\ntype opaque Outer := Hidden\nimpl Outer { derive eq }';
        expect(codes(() => checkSource(source))).toContain('impossible-derive');
        expect(
            codes(() =>
                checkSource('type opaque Callback := () ={![]}> Int\nimpl Callback { derive eq }'),
            ),
        ).toContain('impossible-derive');
    });
    it('retains pure and dual copy/drop rules when equality is disabled', () => {
        for (const mode of ['pure', 'dual'] as const) {
            const p = imported(
                `{ let x = T.make(1)\nlet y = ${mode === 'pure' ? '!x' : '(x, x)'}\ntrue }`,
                false,
                mode,
            );
            verifyTypedProgram(p);
            expect(executeTypedProgram(p)).toBe(true);
        }
        expect(
            codes(() =>
                imported('{ let x = T.make(fn () { 1 })\n!x }', false, 'pure', '() ={![]}> Int'),
            ),
        ).toContain('function-copy');
    });
    it('retains dual linear restrictions despite derived equality', () => {
        const source = 'type linear opaque R := Int\nimpl R { derive eq }\n';
        expect(
            codes(() => checkSource(`${source}{ let mut x = R.(1)\ndup(~x) }`, { mode: 'dual' })),
        ).toContain('dup-linear');
        expect(
            codes(() => checkSource(`${source}{ let mut x = R.(1)\n1 }`, { mode: 'dual' })),
        ).toContain('linear-unconsumed');
    });
    it('preserves throw cleanup and closure captures without granting equality', () => {
        for (const mode of ['pure', 'dual'] as const) {
            const p = imported(
                '{ let x = T.make(1)\nlet f = fn () { x }\nlet y = f()\ntry { throw Bad(1) } catch { Bad(_) -> true } }',
                false,
                mode,
            );
            verifyTypedProgram(p);
            expect(executeTypedProgram(p)).toBe(true);
        }
        const source = 'type linear opaque R := Int\nimpl R { derive eq }\n';
        for (const body of [
            'R.(1) == R.(1)',
            '{ let mut x = R.(1)\nlet mut f = fn () { x }\n1 }',
            '{ let mut x = R.(1)\ntry { throw Bad(1) } catch { Bad(_) -> 0 } }',
        ])
            expect(codes(() => checkSource(source + body, { mode: 'dual' }))).toContain(
                body.startsWith('R.') ? 'dup-linear' : 'linear-unconsumed',
            );
    });
    it('requires opaque metadata even when constructors remain in detached IR', () => {
        const p = imported('T.make(1) == T.make(1)', true);
        p.nominalTypes = p.nominalTypes!.filter((t) => !t.opaque);
        expect(() => verifyTypedProgram(p)).toThrow('Missing opaque nominal metadata');
    });
    it('rejects missing empty-type metadata and impossible forged derives', () => {
        const empty = structuredClone(
            checkSource(
                'type opaque Empty := []\nimpl Empty { derive eq }\nfn same(x: Empty, y: Empty) { x == y }',
            ),
        );
        empty.nominalTypes = empty.nominalTypes!.filter((t) => reportingName(t.name) !== 'Empty');
        expect(() => verifyTypedProgram(empty)).toThrow();
        const callback = structuredClone(checkSource('type opaque Callback := () ={![]}> Int'));
        callback.nominalTypes!.find((t) => reportingName(t.name) === 'Callback')!.deriveEq = {
            loc: 0,
        };
        expect(() => verifyTypedProgram(callback)).toThrow('Invalid derived equality metadata');
    });
    it('checks opaque equality obligations on explicit specialization roots', () => {
        for (const derive of [false, true]) {
            const p = checkSource(`${module(derive)}\nfn same(a, b) { a == b }`);
            const same = p.units.find((u) => u.definition?.endsWith('%40same'))!;
            const specialize = () =>
                specializeProgram(p, wasm32Emscripten('test'), [
                    { unit: same.id, arguments: [irCon(rootType('Token'))] },
                ]);
            if (derive) expect(specialize).not.toThrow();
            else expect(specialize).toThrow('Comparable');
        }
    });
    it('rejects forged equality calls and generic bounds in detached IR', () => {
        for (const source of [
            `${module(true)}\nToken.(1) == Token.(1)`,
            `${module(true)}\nfn same(a, b) { a == b }\nsame(Token.(1), Token.(1))`,
        ]) {
            const p = JSON.parse(JSON.stringify(checkSource(source)));
            delete p.nominalTypes.find((t: { name: string }) => reportingName(t.name) === 'Token')
                .deriveEq;
            expect(() => verifyTypedProgram(p)).toThrow();
            expect(() =>
                specializeProgram(p, wasm32Emscripten('test'), [
                    { unit: p.units.at(-1)!.id, arguments: [] },
                ]),
            ).toThrow();
        }
    });
});
