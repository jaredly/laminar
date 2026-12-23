import { expect, test } from 'bun:test';
import { checkSource, compileSource } from '../backend/checked-source.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import { goTarget } from '@/src/backend/target.ts';
import { cTestTarget } from '@/test/backend/test-target.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { printOptimizedProgram } from '@/src/optimized-ir/print.ts';
import { expandNativeProgram } from '@/src/optimized-ir/expand.ts';
import { walkProgram } from '@/src/optimized-ir/walk.ts';
import { verifyTypedProgram } from '@/src/typed-ir/verify-ir.ts';
import type { Instruction, TypedProgram } from '@/src/typed-ir/typed-ir.ts';
import { selectedBackends, expectRun } from '../backend/backends.ts';
import { differential } from './observations.ts';
import { witnesses } from './fixtures.ts';
import { rootDefinition } from '../root-identity.ts';

const nativeDefinitions = (program: TypedProgram): string[] => {
    const found: string[] = [];
    walkProgram(program, (i) => {
        if (i.op === 'native') found.push(i.instance.definition);
    });
    return found;
};

const firstNative = (program: TypedProgram): Instruction & { op: 'native' } => {
    let found: (Instruction & { op: 'native' }) | undefined;
    walkProgram(program, (i) => {
        if (!found && i.op === 'native') found = i;
    });
    if (!found) throw new Error('Expected a direct native instruction');
    return found;
};

const add5 = (source: string): string => {
    const match = /function add5[\s\S]*?\n}/.exec(lowerTs(checkSource(source)).code);
    if (!match) throw new Error('Expected an add5 function');
    return match[0];
};

test('supported scalar natives are direct and leave no forwarding value', () => {
    const source = witnesses[0]!.source;
    const optimized = prepareProgram(checkSource(source));
    const definitions = nativeDefinitions(optimized.body);
    expect(definitions).toContain('native/+');
    expect(definitions).toContain('native/-');
    expect(definitions).toContain('native/<');
    // The direct form replaces the global/call pair for every supported use.
    const globals: string[] = [];
    walkProgram(optimized.body, (i) => {
        if (i.op === 'global' && i.instance.definition.startsWith('native/'))
            globals.push(i.instance.definition);
    });
    expect(globals).not.toContain('native/+');
    expect(globals).not.toContain('native/-');
    expect(globals).not.toContain('native/<');

    expect(add5(source)).toContain('checkedInt(x + 2)');
    expect(add5(source)).not.toContain('=>');
    // Disabling passes keeps the original first-class native and call.
    const disabled = lowerTs(checkSource(source), { optimization: { optimize: false } }).code;
    expect(disabled).toContain('=>');
});

test('the deterministic printer exposes the direct form and conservative facts', () => {
    const optimized = prepareProgram(checkSource('1 + 2'));
    const printed = printOptimizedProgram(optimized);
    expect(printed).toContain('native native/+');
    expect(printed).toContain('effects=unknown completion=unknown');
    expect(printOptimizedProgram(prepareProgram(optimized.body))).toBe(printed);
});

test('generic instantiations keep their dictionary in scope', () => {
    const source = 'fn negate(mut x) { -x }\n(negate(2), negate(2.5))';
    const optimized = prepareProgram(checkSource(source));
    expect(nativeDefinitions(optimized.body)).toContain('native/~-');
    const code = lowerTs(checkSource(source)).code;
    expect(code).toContain('num_T.neg(x)');
    // The dictionary is a parameter of the generic function, not a captured arrow.
    expect(code).not.toContain('((num_T');
});

test('first-class and aliased natives stay materialized', () => {
    const source = '{let mut f = Bool.not\nf(true)}';
    const optimized = prepareProgram(checkSource(source));
    expect(nativeDefinitions(optimized.body)).not.toContain('native/not');
    const globals: string[] = [];
    walkProgram(optimized.body, (i) => {
        if (i.op === 'global') globals.push(i.instance.definition);
    });
    expect(globals).toContain('native/not');
    expect(compileTsJavaScript(checkSource(source)).program.main()).toBe(false);
});

test('checked division and remainder errors flow through the direct form', () => {
    for (const [source, expected] of [
        ['try {1 / 0} catch {DivisionByZero -> 9}', 9],
        ['try {7 % 0} catch {DivisionByZero -> 8}', 8],
        ['try {assert(false)} catch {AssertionFailed(_) -> ()}\n3', 3],
        ['try {assertEqual(1, 2)} catch {AssertionFailed(_) -> ()}\n4', 4],
    ] as const) {
        expect(nativeDefinitions(prepareProgram(checkSource(source)).body)).toContain(
            source.includes('assert')
                ? source.includes('assertEqual')
                    ? 'native/assertEqual'
                    : 'native/assert'
                : source.includes('%')
                  ? 'native/%'
                  : 'native//',
        );
        expect(compileTsJavaScript(checkSource(source)).program.main()).toBe(expected);
    }
});

test('overflow traps and Float edges remain correct', () => {
    const overflow = compileTsJavaScript(
        checkSource('fn add(mut a, mut b) { a + b }\nadd(9007199254740991, 1)'),
    );
    expect(() => overflow.program.main()).toThrow('Int exceeds the safe range');
    const floats = compileTsJavaScript(
        checkSource('try { (1.0 / 0.0, 0.0 / 0.0) } catch { DivisionByZero -> (0.0, 0.0) }'),
    );
    const [infinity, nan] = floats.program.main() as number[];
    expect(infinity).toBe(Infinity);
    expect(Number.isNaN(nan)).toBe(true);
});

test('unsigned wrapping keeps the instance width through the direct form', () => {
    const source =
        '// laminar: dual\nfn add(a, b) { a + b }\nadd(U8.fromInteger(255), U8.fromInteger(1))';
    expect(nativeDefinitions(prepareProgram(checkSource(source)).body)).toContain('native/+');
    expect(compileTsJavaScript(checkSource(source)).program.main()).toBe(0);
});

test('effectful operands are evaluated once and in source order', () => {
    const source =
        'fn side(mut n) {\n    try { print("s") } catch { IoError(_) -> () }\n    n\n}\nside(1) + side(2)';
    const comparison = differential(checkSource(source), (input) => prepareProgram(input).body);
    expect(comparison.after).toEqual(comparison.before);
    let output = '';
    const value = compileTsJavaScript(checkSource(source)).program.main({
        stdout: (text: string) => {
            output += text;
        },
    });
    expect(value).toBe(3);
    expect(output).toBe('s\ns\n');
});

test('the same generic rewrite feeds specialization and every selected backend', async () => {
    const source = witnesses[0]!.source;
    for (const target of [goTarget('test'), cTestTarget('test')]) {
        const compiled = compileSource(source, { target });
        expect(nativeDefinitions(compiled.optimized.body)).toContain('native/+');
        expect(compiled.code.length).toBeGreaterThan(0);
    }
    for (const backend of selectedBackends()) {
        await expectRun(backend, source, { expected: [25, 15] });
    }
});

test('expansion restores the original vocabulary and verifies', () => {
    const optimized = prepareProgram(checkSource(witnesses[0]!.source));
    const expanded = expandNativeProgram(optimized.body);
    expect(nativeDefinitions(expanded)).toEqual([]);
    verifyTypedProgram(expanded);
    const callIds = new Set<string>();
    walkProgram(expanded, (i) => {
        if (i.op === 'global') callIds.add(i.out.id);
    });
    walkProgram(expanded, (i) => {
        if (i.op === 'call') expect(callIds.has(i.callee)).toBe(true);
    });
});

test('the verifier rejects malformed direct calls', () => {
    const body = prepareProgram(checkSource('1 + 2')).body;
    const arity = structuredClone(body);
    firstNative(arity).args = [];
    expect(() => verifyTypedProgram(arity)).toThrow('Call arity mismatch');

    const nonNative = structuredClone(body);
    firstNative(nonNative).instance = {
        ...firstNative(nonNative).instance,
        definition: rootDefinition('add5'),
    };
    expect(() => verifyTypedProgram(nonNative)).toThrow('non-native definition');

    const unsupported = structuredClone(body);
    firstNative(unsupported).instance = {
        ...firstNative(unsupported).instance,
        definition: 'native/slice',
    };
    expect(() => verifyTypedProgram(unsupported)).toThrow('Unsupported direct native operation');

    const mismatched = structuredClone(body);
    const native = firstNative(mismatched);
    native.instance = {
        ...native.instance,
        arguments: native.instance.arguments.map((a) => ({
            ...a,
            type: { tag: 'con' as const, name: 'Bool', args: [] },
        })),
        type: { tag: 'con' as const, name: 'Bool', args: [] },
    };
    expect(() => verifyTypedProgram(mismatched)).toThrow();
});
