import { expect, test } from 'bun:test';
import { freezeTree } from '../src/frontend/elaborated.ts';
import { ItemCache, sessionOf } from '../src/item-cache.ts';
import type { IRUnit, TypedProgram } from '../src/typed-ir/typed-ir.ts';
import { VerifiedUnits } from '../src/typed-ir/verified-units.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { checkPlaygroundSource } from '../web/platform.ts';
import { checkSource } from './backend/checked-source.ts';

const caller = 'fn use(x) { (f(x), 1) }\n';
const program = (f: string): TypedProgram => freezeTree(checkSource(`${f}\n${caller}use(1)`));
const named = (p: TypedProgram, name: string): IRUnit =>
    p.units.find((u) => u.definition?.endsWith(`%40${name}`))!;
const replace = (p: TypedProgram, from: IRUnit, to: IRUnit): TypedProgram => ({
    ...p,
    units: p.units.map((u) => (u === from ? to : u)),
});

test('a program verified before is not verified again, wherever its units are written', () => {
    const verified = new VerifiedUnits();
    const p = program('fn f(x) { x + 1 }');
    verifyTypedProgram(p, { verified });
    expect(verified.stats).toEqual({ verified: p.units.length, held: 0 });
    const moved = p.units.map((u) =>
        freezeTree({ ...u, origins: u.origins.map((o) => ({ ...o, loc: (o.loc ?? 0) + 9 })) }),
    );
    verifyTypedProgram({ ...p, units: moved }, { verified });
    expect(verified.stats).toEqual({ verified: p.units.length, held: p.units.length });
});

test('a held unit is verified again when a definition it uses has another signature', () => {
    const verified = new VerifiedUnits();
    const p = program('fn f(x) { x + 1 }');
    const other = named(program('fn f(x) { "${x + 1}" }'), 'f');
    verifyTypedProgram(p, { verified });
    const broken = replace(p, named(p, 'f'), other);
    expect(() => verifyTypedProgram(broken)).toThrow();
    expect(() => verifyTypedProgram(broken, { verified })).toThrow();
    // A failure is not remembered as anything else.
    expect(() => verifyTypedProgram(broken, { verified })).toThrow();
    verifyTypedProgram(p, { verified });
});

test('a held unit is verified again when the imports or the phase are others', () => {
    const verified = new VerifiedUnits();
    const p = program('fn f(x) { x + 1 }');
    verifyTypedProgram(p, { verified });
    const used = JSON.stringify(p.units);
    const imports = p.imports.filter(
        (i) => !(i.definition.startsWith('native/') && used.includes(`"${i.definition}"`)),
    );
    expect(imports.length).toBeLessThan(p.imports.length);
    expect(() => verifyTypedProgram({ ...p, imports }, { verified })).toThrow('Unknown definition');
    const { verified: before } = verified.stats;
    verifyTypedProgram({ ...p, effectsErased: true }, { verified });
    expect(verified.stats.verified).toBe(before + p.units.length);
});

test('a changed part of a unit, and a unit that can still change, are always verified', () => {
    const verified = new VerifiedUnits();
    const p = program('fn f(x) { x + 1 }');
    verifyTypedProgram(p, { verified });
    const f = named(p, 'f');
    // The same entry block, which is what a unit is found by.
    const gutted = Object.freeze({ ...f, functions: [] });
    expect(() => verifyTypedProgram(replace(p, f, gutted), { verified })).toThrow();

    const mutable = structuredClone(p);
    verifyTypedProgram(mutable, { verified });
    named(mutable, 'f').functions.length = 0;
    expect(() => verifyTypedProgram(mutable, { verified })).toThrow();
});

test('an edit verifies the definition it changed, and what uses it only if its type did', () => {
    const cache = new ItemCache();
    const check = (f: string) => {
        const before = cache.verified.stats.verified;
        const { diagnostics } = checkPlaygroundSource(
            `${f}\nfn g(x) { f(x) }\nfn h(x) { x * 2 }\nConsole.print("\${g(1)} \${h(1)}")\n`,
            { session: sessionOf(cache) },
        );
        expect(diagnostics).toEqual([]);
        return cache.verified.stats.verified - before;
    };
    check('fn f(x) { x + 1 }');
    expect(check('fn f(x) { x + 1 }')).toBe(0);
    expect(check('fn f(x) { x + 25 }')).toBe(1);
    // `f`, `g`, and the entry that prints what `g` gives; not `h`.
    expect(check('fn f(x) { "${x + 25}" }')).toBe(3);
});
