import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSource } from '../backend/checked-source.ts';
import { printTypedProgram } from '@/src/typed-ir/print-typed.ts';
import { verifyTypedProgram } from '@/src/typed-ir/verify-ir.ts';
import { differential } from './observations.ts';
import { witnesses } from './fixtures.ts';

for (const { name, source, result } of witnesses) {
    test(`${name}: independent no-op graph preserves observations and original IR`, () => {
        const program = checkSource(source);
        const printed = printTypedProgram(program);
        const comparison = differential(program, structuredClone);
        expect(comparison.transformed).not.toBe(comparison.original);
        verifyTypedProgram(comparison.transformed);
        expect(comparison.after).toEqual(comparison.before);
        expect(comparison.before).toEqual({ outcome: { result }, effects: [] });
        expect(printTypedProgram(program)).toBe(printed);
        expect(printTypedProgram(comparison.transformed)).toBe(printed);
        // Baseline semantic graph stays a regression oracle across optimizer stages.
        expect(printed).toBe(
            readFileSync(join(import.meta.dir, 'baseline', `${name}.typed.txt`), 'utf8'),
        );
    });
}

for (const [name, source] of [
    ['stdout order', 'try {print("first")\nprint("second")} catch {IoError(_) -> ()}\n42'],
    ['checked error', 'try {throw Boom(7)} catch {Boom(n) -> n}'],
    [
        'division after an effect',
        'try {print("before")} catch {IoError(_) -> ()}\ntry {1 / 0} catch {DivisionByZero -> 9}',
    ],
    [
        'restoration',
        'fn first(mut ~x) ~{let (a,b) = ~x\na}\n{let mut x = (1,2)\nfirst(~x) := 9\nx}',
    ],
    ['dual capture disposal', '{let x = 3\nlet f = fn () x\n()}'],
]) {
    test(`${name}: no-op differential compares effects, errors and diagnostic origins`, () => {
        const comparison = differential(checkSource(source), structuredClone);
        expect(comparison.after).toEqual(comparison.before);
        if (name === 'stdout order')
            expect(comparison.before.effects).toEqual([
                ['stdout', 'first\n'],
                ['stdout', 'second\n'],
            ]);
        if (name === 'checked error') {
            expect(comparison.before.outcome).toEqual({ result: 7 });
            expect(comparison.before.effects[0]).toEqual(['raise', expect.any(String)]);
        }
        if (name === 'division after an effect') {
            expect(comparison.before.outcome).toEqual({ result: 9 });
            expect(comparison.before.effects[0]).toEqual(['stdout', 'before\n']);
        }
        if (name === 'restoration') expect(comparison.before.outcome).toEqual({ result: [9, 2] });
        if (name === 'dual capture disposal')
            expect(comparison.before.effects).toContainEqual(['dispose-closure']);
    });
}

test('failure observations retain diagnostic category and origin', () => {
    const comparison = differential(checkSource('42'), structuredClone, { maxSteps: 0 });
    expect(comparison.after).toEqual(comparison.before);
    expect(comparison.before.outcome).toHaveProperty('error.code', 'reference-step-limit');
    expect(comparison.before.outcome).toHaveProperty('error.origin');
});
