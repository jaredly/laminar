import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkSource, compileWasmSource } from './backend/checked-source.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { deeplyFrozen, VerifiedMemo, verifierRuns } from '../src/verified-memo.ts';
import type { IRUnit, TypedProgram } from '../src/typed-ir/typed-ir.ts';

/** Freezes every object reachable from `value`, without stopping at one that is already frozen. */
function freezeAll<T>(value: T, seen = new Set<object>()): T {
    if (value && typeof value === 'object' && !seen.has(value)) {
        seen.add(value);
        for (const child of Object.values(value)) freezeAll(child, seen);
        Object.freeze(value);
    }
    return value;
}

const source = 'fn f(x) { x + 1 }\nfn use(x) { (f(x), 1) }\nuse(1)';
const program = (): TypedProgram => checkSource(source);
const named = (p: TypedProgram, name: string): IRUnit =>
    p.units.find((u) => u.definition?.endsWith(`%40${name}`))!;
const typedRuns = () => verifierRuns.typed;

test('deeplyFrozen checks every object, including those under a frozen parent', () => {
    expect(deeplyFrozen(freezeAll({ a: { b: [1, { c: 'x' }] } }))).toBe(true);
    expect(deeplyFrozen(Object.freeze({ a: { b: 1 } }))).toBe(false);
    expect(deeplyFrozen(Object.freeze({ m: Object.freeze(new Map()) }))).toBe(false);
    expect(deeplyFrozen(Object.freeze({ s: Object.freeze(new Set([1])) }))).toBe(false);
    expect(deeplyFrozen(Object.freeze({ bytes: new Uint8Array(1) }))).toBe(false);
    expect(
        deeplyFrozen(
            Object.freeze({
                get x() {
                    return 1;
                },
            }),
        ),
    ).toBe(false);
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    expect(deeplyFrozen(Object.freeze(cyclic))).toBe(true);
});

test('a memo remembers only deeply frozen programs, and pairs need both halves frozen', () => {
    const memo = new VerifiedMemo();
    const frozen = freezeAll({ a: { b: 1 } });
    const shallow = Object.freeze({ a: { b: 1 } });
    memo.remember(shallow);
    expect(memo.has(shallow)).toBe(false);
    memo.remember(frozen);
    expect(memo.has(frozen)).toBe(true);
    const analysis = freezeAll({ c: 2 });
    memo.remember(frozen, Object.freeze({ c: 2 }));
    expect(memo.has(frozen, analysis)).toBe(false);
    memo.remember(frozen, analysis);
    expect(memo.has(frozen, analysis)).toBe(true);
});

test('a deeply frozen program is verified once, then answered from memory', () => {
    const p = freezeAll(program());
    const before = typedRuns();
    verifyTypedProgram(p);
    verifyTypedProgram(p);
    expect(typedRuns() - before).toBe(1);
});

test('an unfrozen program is verified each time, and a mutation is caught', () => {
    const p = structuredClone(program());
    const before = typedRuns();
    verifyTypedProgram(p);
    verifyTypedProgram(p);
    expect(typedRuns() - before).toBe(2);
    named(p, 'f').functions.length = 0;
    expect(() => verifyTypedProgram(p)).toThrow();
});

test('a program with a shallow freeze is not remembered', () => {
    const p = Object.freeze({ ...program() });
    const before = typedRuns();
    verifyTypedProgram(p);
    verifyTypedProgram(p);
    expect(typedRuns() - before).toBe(2);
});

test('a forged copy of a verified program is verified in full and fails', () => {
    const p = freezeAll(program());
    verifyTypedProgram(p);
    const gutted = freezeAll({ ...named(p, 'f'), functions: [] });
    const forged = freezeAll({
        ...p,
        units: p.units.map((u) => (u === named(p, 'f') ? gutted : u)),
    });
    const before = typedRuns();
    expect(() => verifyTypedProgram(forged)).toThrow();
    expect(() => verifyTypedProgram(forged)).toThrow();
    expect(typedRuns() - before).toBe(2);
    // A copy that is not changed still verifies, in full, as a new object.
    verifyTypedProgram({ ...p });
    expect(typedRuns() - before).toBe(3);
});

test('a program with an observer always runs the walk, even when remembered', () => {
    const p = freezeAll(program());
    verifyTypedProgram(p);
    const before = typedRuns();
    verifyTypedProgram(p, { observe: () => {} });
    expect(typedRuns() - before).toBe(1);
});

test('unions.lm to Wasm runs fewer typed verifications than the 15 the review measured', () => {
    const text = readFileSync(new URL('../examples/unions.lm', import.meta.url), 'utf8');
    const before = typedRuns();
    compileWasmSource(text);
    expect(typedRuns() - before).toBeLessThan(15);
});
