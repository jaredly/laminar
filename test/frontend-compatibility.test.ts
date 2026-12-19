// `isCompatible`: whether a definition may stand where a signature is required. Each case checks a
// root unit, reads the scheme of `main` it published, elaborates the required signature in that
// unit's scope, and asks the checker. The verdicts are those of passing `main` to a parameter of
// the signature's type, which is how a platform requirement used to be checked by probing.
import { describe, expect, it } from 'bun:test';
import { isCompatible, type CompatibilityOptions } from '../src/frontend/compatibility.ts';
import { TypeDiagnostic } from '../src/frontend/types.ts';
import { analyzeProgram } from './module-check.ts';
import { legacySelection } from './platforms/test-host.ts';

type Mode = 'pure' | 'dual';

/** `'OK'`, or the code of the diagnostic: of the root, of the signature, or of the mismatch. */
function verdict(
    text: string,
    signature: string,
    mode: Mode = 'pure',
    options: CompatibilityOptions = {},
    name = 'main',
): string {
    const checked = analyzeProgram(
        { id: '/app/main.lm', path: '/app/main.lm', text },
        { mode, platformSelection: legacySelection(mode === 'dual') },
    );
    const id = checked.rootScope.values.get(name)!;
    const entry = [...checked.root.interface.values.values()].find((v) => v.definition === id)!;
    try {
        const required = checked.root.elaborateSignature(signature);
        const result = isCompatible(entry.scheme, required, {
            linearTypes: mode === 'dual',
            types: checked.root.interface.types,
            ...options,
        });
        return result.compatible ? 'OK' : result.error.code;
    } catch (error) {
        if (error instanceof TypeDiagnostic) return error.code;
        throw error;
    }
}

describe('isCompatible: shapes', () => {
    it('accepts a matching signature', () => {
        expect(verdict('fn main() { 42 }', '() => Int')).toBe('OK');
        expect(verdict('fn main(x: Int, y: String) { x }', '(Int, String) => Int')).toBe('OK');
    });

    it('rejects a wrong result or parameter type, saying where they differ', () => {
        expect(verdict('fn main() { "x" }', '() => Int')).toBe('type-mismatch');
        expect(verdict('fn main(x: String) { 1 }', '(Int) => Int')).toBe('type-mismatch');
        const checked = analyzeProgram(
            { id: '/app/main.lm', path: '/app/main.lm', text: 'fn main() { "x" }' },
            {},
        );
        const entry = [...checked.root.interface.values.values()][0]!;
        const result = isCompatible(entry.scheme, checked.root.elaborateSignature('() => Int'));
        if (result.compatible) throw new Error('expected a mismatch');
        expect(result.error.message).toBe(
            'the definition must be `() => Int`, but it is `() => String`. They differ in the result, where `Int` is expected and `String` is found',
        );
        expect(result.mismatch?.path.map((s) => s.kind)).toEqual(['parameter', 'result']);
    });

    it('rejects a different arity', () => {
        expect(verdict('fn main(a) { 42 }', '() => Int')).toBe('arity-mismatch');
        expect(verdict('fn main() { 42 }', '(Int) => Int')).toBe('arity-mismatch');
    });

    it('compares function parameters, and nested function types', () => {
        expect(verdict('fn main(f) { f() }', '(() => ()) => ()')).toBe('OK');
        expect(verdict('fn main(f: (Int) => Int) { () }', '((Int) => Int) => ()')).toBe('OK');
        expect(verdict('fn main(f: (Int) => String) { () }', '((Int) => Int) => ()')).toBe(
            'type-mismatch',
        );
    });

    it('rejects a signature that does not parse or that names nothing known', () => {
        expect(verdict('fn main() { 42 }', '() => Missing')).toBe('unknown-type');
        expect(verdict('fn main() { 42 }', '() =>')).toBe('invalid-signature');
    });
});

describe('isCompatible: polymorphism', () => {
    it('accepts a more general definition than the signature', () => {
        expect(verdict('fn main(x) { x }', '(Int) => Int')).toBe('OK');
        expect(verdict('fn main(x) { x }', '(a) => a')).toBe('OK');
        expect(verdict('fn main(x) { 1 }', '(List(Int)) => Int')).toBe('OK');
        expect(verdict('fn main(x, y) { x }', '(Int, String) => Int')).toBe('OK');
    });

    it('accepts a signature variable standing for what the definition fixes, as the probe did', () => {
        expect(verdict('fn main(x: Int) { x }', '(a) => a')).toBe('OK');
        expect(verdict('fn main(x: List(a)) { 1 }', '(List(Int)) => Int')).toBe('OK');
    });

    it('rejects a result that is not what the parameters say', () => {
        expect(verdict('fn main(x, y) { x }', '(Int, String) => String')).toBe('type-mismatch');
    });
});

describe('isCompatible: ownership modes', () => {
    it('rejects a parameter that is shared where an owned one is required, and the reverse', () => {
        expect(verdict('fn main(x) { () }', '(~Int) => ()', 'pure')).toBe('mode-mismatch');
        expect(verdict('fn main(x) { () }', '(~Int) => ()', 'dual')).toBe('mode-mismatch');
        expect(verdict('fn main(x: Int) { x }', '(~Int) => Int')).toBe('mode-mismatch');
    });

    it('accepts a signature that says nothing about ownership of a shared parameter', () => {
        expect(verdict('fn main(x) { () }', '(Int) => ()')).toBe('OK');
    });

    it('rejects an owned result where a shared one is required', () => {
        expect(verdict('fn main(x: Int) { x }', '(Int) => ~Int')).toBe('lens-ownership-mismatch');
    });

    it('rejects a callback whose ownership differs', () => {
        expect(verdict('fn main(f) { f() }', '(~(() => ())) => ()')).toBe('mode-mismatch');
    });
});

describe('isCompatible: resource types', () => {
    const token = 'type linear Token := Int\n';

    it('rejects an owned linear parameter against either spelling, as the probe did', () => {
        expect(
            verdict(
                `${token}fn main(mut t) { match t { mut Token.(n) -> () } }`,
                '(~Token) => ()',
                'dual',
            ),
        ).toBe('mode-mismatch');
        expect(
            verdict(
                `${token}fn main(mut t) { match t { mut Token.(n) -> () } }`,
                '(Token) => ()',
                'dual',
            ),
        ).toBe('mode-mismatch');
    });

    it('rejects a linear value where it would be duplicated or dropped', () => {
        expect(verdict(`${token}fn main(t) { () }`, '(Token) => ()', 'dual')).toBe('dup-linear');
        expect(verdict(`${token}fn main() { Token.(1) }`, '() => Token', 'dual')).toBe(
            'linear-plain',
        );
        expect(verdict(`${token}fn main(mut x) { x }`, '(Token) => Token', 'dual')).toBe(
            'linear-plain',
        );
    });

    it('accepts a generic definition and a signature of no linear type', () => {
        expect(verdict(`${token}fn main(x) { x }`, '(a) => a', 'dual')).toBe('OK');
        expect(verdict(`${token}fn main() { 1 }`, '() => Int', 'dual')).toBe('OK');
    });
});

describe('isCompatible: effects', () => {
    it('accepts a definition that does more than a signature that lists none', () => {
        expect(verdict('fn main() sleep(1)', '() => ()')).toBe('OK');
    });

    it('accepts a definition that does less than the signature allows', () => {
        expect(verdict('fn main() { () }', '() ={!Sleep}> ()')).toBe('OK');
        expect(verdict('fn main() sleep(1)', '() ={!Sleep}> ()')).toBe('OK');
    });

    it('rejects a definition that performs an effect the signature does not list', () => {
        expect(verdict('fn main() sleep(1)', '() ={!Spawn}> ()')).toBe('undeclared-effect');
    });
});

describe('isCompatible: thrown errors', () => {
    const boom = 'type Boom := {}\n';

    it('accepts a definition that throws more than a signature that lists none', () => {
        expect(verdict(`${boom}fn main() { throw Boom(1) }`, '() => ()')).toBe('OK');
    });

    it('accepts a definition that throws no more than the signature lists', () => {
        expect(verdict(`${boom}fn main() { () }`, '() ={[Boom(Int)]}> ()')).toBe('OK');
        expect(verdict(`${boom}fn main() { throw Boom(1) }`, '() ={[Boom(Int)]}> ()')).toBe('OK');
    });

    it('rejects a thrown case that the signature lists differently', () => {
        expect(verdict(`${boom}fn main() { throw Boom(1) }`, '() ={[Boom(String)]}> ()')).toBe(
            'throws-mismatch',
        );
        expect(verdict(`${boom}fn main() { throw Boom(1) }`, '() ={[]}> ()')).toBe(
            'throws-mismatch',
        );
        expect(
            verdict(
                `${boom}type Other := {}\nfn main() { throw Other(1) }`,
                '() ={[Boom(Int)]}> ()',
            ),
        ).toBe('throws-mismatch');
    });

    it('lets defer mode accept the cases a signature does not list when their payloads agree', () => {
        const defer = { allowEntryThrows: true };
        const other = `${boom}type Other := {}\nfn main() { throw Other(1) }`;
        expect(verdict(other, '() ={[Boom(Int)]}> ()', 'pure', defer)).toBe('OK');
        expect(verdict(`${boom}fn main() { throw Boom(1) }`, '() ={[]}> ()', 'pure', defer)).toBe(
            'OK',
        );
        expect(
            verdict(
                `${boom}fn main() { throw Boom(1) }`,
                '() ={[Boom(String)]}> ()',
                'pure',
                defer,
            ),
        ).toBe('throws-mismatch');
    });
});

describe('elaborateSignature', () => {
    it('sees the unit`s own types', () => {
        expect(verdict('type Box := { n: Int }\nfn main(b: Box) { b.n }', '(Box) => Int')).toBe(
            'OK',
        );
        expect(verdict('type Box := { n: Int }\nfn main(b: Box) { b.n }', '(Box) => String')).toBe(
            'type-mismatch',
        );
    });

    it('counts the location of a failure from the start of the signature', () => {
        const checked = analyzeProgram(
            { id: '/app/main.lm', path: '/app/main.lm', text: 'fn main() { 1 }' },
            {},
        );
        try {
            checked.root.elaborateSignature('(Int) => Missing');
            throw new Error('expected a failure');
        } catch (error) {
            expect(error).toBeInstanceOf(TypeDiagnostic);
            expect((error as TypeDiagnostic).code).toBe('unknown-type');
            expect((error as TypeDiagnostic).loc).toBe('(Int) => '.length);
        }
    });

    it('defines nothing in the unit', () => {
        const checked = analyzeProgram(
            { id: '/app/main.lm', path: '/app/main.lm', text: 'fn main() { 1 }' },
            {},
        );
        checked.root.elaborateSignature('() => Int');
        expect(checked.root.elaborations.map((e) => e.id)).toHaveLength(1);
        expect([...checked.root.interface.values.keys()]).toHaveLength(1);
    });
});
