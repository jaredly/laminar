import { describe, expect, it } from 'bun:test';
import {
    canonicalJson,
    DEFAULT_GENERATOR_VERSION,
    encodeFloat,
    encodeInteger,
    float64Bits,
    validateBoundary,
} from '@/src/boundary/index.ts';
import { bindingFile, buildFixture, goNativeTarget, validateFixture } from './helpers.ts';

const consoleModule = `type Console = {}
impl Console {
    type Inner = { s: String }
    type Outer = { n: U32, i: Inner }
    echo :: (Outer) => Outer
    fn echo(o) { o }
    touch :: (U8) => U8
    fn touch(b) { b }
}`;

const operations = [
    { module: '/app/Console.lm', name: 'Console.echo', ownerId: 'cli' },
    { module: '/app/Console.lm', name: 'Console.touch', ownerId: 'cli' },
];

const modules = {
    '/app/Console.lm': consoleModule,
    '/app/main.lm': `import Console
fn main() { () }
()`,
};

describe('canonical JSON', () => {
    it('sorts keys, omits undefined members and emits no whitespace', () => {
        expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
        expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
        expect(canonicalJson([3, 1, 2])).toBe('[3,1,2]');
        expect(canonicalJson({ nested: { z: 'ü', A: true } })).toBe(
            '{"nested":{"A":true,"z":"ü"}}',
        );
    });

    it('refuses undefined array entries and lossy numbers', () => {
        expect(() => canonicalJson([undefined])).toThrow();
        expect(() => canonicalJson(1.5)).toThrow();
        expect(() => canonicalJson(Number.NaN)).toThrow();
        expect(() => canonicalJson(10n)).toThrow();
    });

    it('encodes semantic constants without lossy JSON numbers', () => {
        expect(encodeInteger(9007199254740993n)).toEqual({ integer: '9007199254740993' });
        expect(canonicalJson(encodeInteger('42'))).toBe('{"integer":"42"}');
        expect(float64Bits(-0)).toBe('8000000000000000');
        expect(float64Bits(0)).toBe('0000000000000000');
        expect(float64Bits(Number.NaN)).toBe('7ff8000000000000');
        expect(float64Bits(Infinity)).toBe('7ff0000000000000');
        expect(canonicalJson(encodeFloat(-0))).toBe('{"float64Bits":"8000000000000000"}');
    });
});

describe('ABI fingerprint', () => {
    it('is deterministic for the same semantic input', () => {
        const first = buildFixture({ modules, operations });
        const second = buildFixture({ modules, operations });
        const a = validateFixture(first);
        const b = validateFixture(second);
        expect(a.ok).toBe(true);
        expect(b.ok).toBe(true);
        if (a.ok && b.ok) {
            expect(a.value.abiFingerprint).toBe(b.value.abiFingerprint);
            expect(a.value.abiFingerprint.startsWith('sha256:')).toBe(true);
        }
    });

    it('is independent of operation and binding entry order', () => {
        // Symbols are tied to identities by sorted id, then entries are reordered.
        const stable = (fixture: ReturnType<typeof buildFixture>) => {
            const hosted = [...fixture.operations]
                .sort((a, b) => (a.id < b.id ? -1 : 1))
                .map((operation, index) => ({
                    operation: operation.id,
                    symbol: `host_${index}`,
                }));
            const exports = [...fixture.exports]
                .sort((a, b) => (a.definition < b.definition ? -1 : 1))
                .map((wrapper, index) => ({
                    definition: wrapper.definition,
                    symbol: `app_${index}`,
                }));
            return { schemaVersion: 1 as const, abiVersion: 1, hosted, exports };
        };
        const forward = buildFixture({ modules, operations });
        const reversed = buildFixture({ modules, operations: [...operations].reverse() });
        const a = validateBoundary(forward.program, {
            ...forward.spec,
            bindings: { kind: 'parsed', file: stable(forward) },
        });
        const b = validateBoundary(reversed.program, {
            ...reversed.spec,
            bindings: {
                kind: 'parsed',
                file: {
                    ...stable(reversed),
                    hosted: [...stable(reversed).hosted].reverse(),
                    exports: [...stable(reversed).exports].reverse(),
                },
            },
        });
        expect(a.ok).toBe(true);
        expect(b.ok).toBe(true);
        if (a.ok && b.ok) expect(a.value.abiFingerprint).toBe(b.value.abiFingerprint);
    });

    it('changes with the target layout and generator version', () => {
        const fixture = buildFixture({ modules, operations });
        const base = validateFixture(fixture);
        expect(base.ok).toBe(true);
        if (!base.ok) return;

        const otherTarget = buildFixture({
            modules,
            operations,
            profile: 'go-native',
            target: goNativeTarget,
        });
        const go = validateBoundary(otherTarget.program, {
            ...otherTarget.spec,
            bindings: {
                kind: 'parsed',
                file: {
                    schemaVersion: 1,
                    abiVersion: 1,
                    hosted: otherTarget.operations.map((operation, index) => ({
                        operation: operation.id,
                        symbol: `Host${index}`,
                    })),
                    exports: otherTarget.exports.map((wrapper, index) => ({
                        definition: wrapper.definition,
                        symbol: `App${index}`,
                    })),
                },
            },
        });
        expect(go.ok).toBe(true);
        if (go.ok) expect(go.value.abiFingerprint).not.toBe(base.value.abiFingerprint);

        // Only the current generator version is accepted: it is part of the fingerprint, so
        // advancing it (version 2 publishes unions on every profile, version 3 lists, version 4
        // nominal sums and recursive types, version 5 the TypeScript reference interface, version 6
        // its `hot` export, version 7 operations that wait) changes every ABI fingerprint and cache key rather than being
        // selectable per boundary.
        expect(DEFAULT_GENERATOR_VERSION).toBe(7);
        for (const generatorVersion of [1, 2, 3, 4, 5, 6]) {
            const generator = validateBoundary(fixture.program, {
                ...fixture.spec,
                generatorVersion,
                bindings: bindingFile(fixture),
            });
            expect(generator.ok).toBe(false);
            if (!generator.ok)
                expect(
                    generator.diagnostics.some(
                        (diagnostic) => diagnostic.code === 'boundary/unsupported-generator',
                    ),
                ).toBe(true);
        }
    });
});

describe('ABI fingerprint: nominal sums', () => {
    const sumModule = (cases: string) => ({
        '/app/Console.lm': `type Console = {}
impl Console {
    type Msg = [${cases}]
    echo :: (Msg) => Msg
    fn echo(m) { m }
}`,
        '/app/main.lm': modules['/app/main.lm'],
    });
    const fingerprintOf = (cases: string, allow = true) => {
        const fixture = buildFixture({
            modules: sumModule(cases),
            operations: [operations[0]!],
        });
        fixture.spec.allowNominalSums = allow;
        const result = validateFixture(fixture);
        return result.ok ? result.value.abiFingerprint : result.diagnostics.map((d) => d.code);
    };

    it('covers the nominal sum: cases, payloads and discriminators', () => {
        const base = fingerprintOf('A(Int), B');
        expect(typeof base).toBe('string');
        expect(fingerprintOf('A(Int), B')).toBe(base);
        expect(fingerprintOf('B, A(Int)')).toBe(base);
        expect(fingerprintOf('A(Int), C')).not.toBe(base);
        expect(fingerprintOf('A(U32), B')).not.toBe(base);
        expect(fingerprintOf('A(Int), B, C')).not.toBe(base);
    });

    it('is gated: without the internal flag a nominal sum is still rejected', () => {
        expect(fingerprintOf('A(Int), B', false)).toEqual([
            'boundary/unsupported-nominal',
            'boundary/unsupported-nominal',
        ]);
    });

    it('does not change the fingerprint of a program with no nominal sum', () => {
        const plain = (allow: boolean) => {
            const fixture = buildFixture({ modules, operations });
            fixture.spec.allowNominalSums = allow;
            const result = validateFixture(fixture);
            if (!result.ok) throw Error('expected acceptance');
            return result.value.abiFingerprint;
        };
        expect(plain(true)).toBe(plain(false));
    });
});

// Lowering keys encode IR float constants independently of structural metadata numbers.
describe('checked program lowering constants', () => {
    it('preserves integer precision, binary64 signed zero, infinities and canonical NaN', async () => {
        const { canonicalCheckedProgram } = await import('@/src/boundary/fingerprint.ts');
        expect(canonicalCheckedProgram({ op: 'constant', value: 1 })).toEqual({
            op: 'constant',
            value: { float64Bits: '3ff0000000000000' },
        });
        expect(
            canonicalCheckedProgram({ op: 'constant', value: { int: '18446744073709551615' } }),
        ).toEqual({ op: 'constant', value: { integer: '18446744073709551615' } });
        expect(canonicalCheckedProgram({ op: 'constant', value: { number: '-0' } })).toEqual({
            op: 'constant',
            value: { float64Bits: '8000000000000000' },
        });
        expect(canonicalCheckedProgram({ op: 'constant', value: { number: 'NaN' } })).toEqual({
            op: 'constant',
            value: { float64Bits: '7ff8000000000000' },
        });
        expect(canonicalCheckedProgram({ op: 'constant', value: { number: 'Infinity' } })).toEqual({
            op: 'constant',
            value: { float64Bits: '7ff0000000000000' },
        });
        expect(canonicalCheckedProgram({ schemaVersion: 1, parameters: 2 })).toEqual({
            schemaVersion: 1,
            parameters: 2,
        });
    });
});
