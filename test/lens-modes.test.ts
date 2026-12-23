import { describe, expect, it } from 'bun:test';
import { importScheme } from '../src/core/ir-scheme.ts';
import {
    FIXED,
    OWN_LENS,
    READ_LENS,
    REPLACEABLE,
    WRITE_LENS,
    fn,
    flow,
    con,
    mapFlow,
    plain,
    printScheme,
    Solver,
    TypeDiagnostic,
    type Ty,
} from '../src/frontend/types.ts';
import { flowKey } from '../src/typed-ir/typed-ir.ts';

const int = con('Int');
const bool = con('Bool');

/** The lens a flow type is, or a failure saying it is not one. */
const lensOf = <T extends { tag: string }>(t: T | undefined): Extract<T, { tag: 'flow' }> => {
    if (t?.tag !== 'flow') throw new Error('expected a lens');
    return t as Extract<T, { tag: 'flow' }>;
};

/** A function of one lens parameter of the given mode, returning a plain `Int`. */
const takes = (mode: Ty, read: Ty = int, write: Ty = int): Ty =>
    fn([flow(read, write, REPLACEABLE, mode)], plain(int));

describe('lens modes in the solver', () => {
    it('keeps read, write and own lenses distinct', () => {
        const s = new Solver();
        expect([READ_LENS, WRITE_LENS, OWN_LENS].map((m) => s.lensMode(m))).toEqual([
            'read',
            'write',
            'own',
        ]);
        const a = s.fresh();
        expect(() =>
            s.unifyFlow(flow(a, a, REPLACEABLE, WRITE_LENS), flow(a, a, REPLACEABLE, OWN_LENS), 0),
        ).toThrow(TypeDiagnostic);
        expect(() =>
            s.unifyFlow(flow(a, a, REPLACEABLE, READ_LENS), flow(a, a, REPLACEABLE, WRITE_LENS), 0),
        ).toThrow(TypeDiagnostic);
        expect(() => s.unify(READ_LENS, OWN_LENS, 0)).toThrow(TypeDiagnostic);
    });

    it('unifies lenses of one mode, and leaves an unknown mode open', () => {
        const s = new Solver();
        const mode = s.fresh();
        expect(s.lensMode(mode)).toBe('unknown');
        s.unifyFlow(flow(int, int, REPLACEABLE, mode), flow(int, int, REPLACEABLE, OWN_LENS), 0);
        expect(s.lensMode(mode)).toBe('own');
        expect(() =>
            s.unifyFlow(
                flow(int, int, REPLACEABLE, READ_LENS),
                flow(int, int, REPLACEABLE, READ_LENS),
                0,
            ),
        ).not.toThrow();
    });
});

describe('canonical read-only lenses', () => {
    it('makes a read lens write its read type and be fixed, whatever was given', () => {
        const read = lensOf(flow(int, bool, REPLACEABLE, READ_LENS));
        expect(read.write).toEqual(int);
        expect(read.replaceable).toEqual(FIXED);
        const write = lensOf(flow(int, bool, REPLACEABLE, WRITE_LENS));
        expect(write.write).toEqual(bool);
        expect(write.replaceable).toEqual(REPLACEABLE);
    });

    it('keeps the canonical form through mapping', () => {
        const mapped = lensOf(
            mapFlow(flow(int, int, REPLACEABLE, READ_LENS), (t) =>
                t.tag === 'con' && t.name === 'Int' ? bool : t,
            ),
        );
        expect(mapped).toMatchObject({ tag: 'flow', lensMode: READ_LENS });
        expect(mapped.write).toEqual(bool);
        expect(mapped.replaceable).toEqual(FIXED);
    });

    it('keeps the mode of writable and owned lenses through mapping', () => {
        for (const mode of [WRITE_LENS, OWN_LENS]) {
            const mapped = lensOf(mapFlow(flow(int, bool, REPLACEABLE, mode), (t) => t));
            expect(mapped).toMatchObject({ tag: 'flow', lensMode: mode, write: bool });
        }
    });

    it('canonicalizes a read lens once its mode is substituted', () => {
        const s = new Solver();
        const mode = s.fresh();
        const read = s.fresh();
        const write = s.fresh();
        const type = fn([flow(read, write, REPLACEABLE, mode)], plain(int));
        s.unify(mode, READ_LENS, 0);
        const resolved = s.resolve(type);
        expect(resolved.tag === 'fn' && resolved.args[0]).toMatchObject({
            tag: 'flow',
            lensMode: READ_LENS,
            replaceable: FIXED,
        });
        const arg = lensOf(resolved.tag === 'fn' ? resolved.args[0] : undefined);
        expect(arg.write).toEqual(arg.read);
    });
});

describe('lens modes through generalization and instantiation', () => {
    it('keeps each mode through generalize and instantiate', () => {
        for (const mode of [READ_LENS, WRITE_LENS, OWN_LENS]) {
            const s = new Solver();
            const scheme = s.generalize(takes(mode), []);
            const instance = s.instantiate(scheme);
            const arg = instance.tag === 'fn' ? instance.args[0] : undefined;
            expect(arg?.tag === 'flow' && s.lensMode(arg.lensMode)).toBe(s.lensMode(mode));
        }
    });

    it('canonicalizes a read lens whose mode is only fixed after instantiation', () => {
        const s = new Solver();
        const mode = s.fresh();
        const parameter = s.fresh();
        const other = s.fresh();
        const generic = fn([flow(parameter, other, REPLACEABLE, mode)], plain(parameter));
        const instance = s.instantiate(s.generalize(generic, []));
        const arg = instance.tag === 'fn' ? instance.args[0] : undefined;
        if (arg?.tag !== 'flow') throw new Error('expected a lens parameter');
        expect(s.lensMode(arg.lensMode)).toBe('unknown');
        s.unify(arg.lensMode, READ_LENS, 0);
        const fixed = s.resolve(instance);
        const got = lensOf(fixed.tag === 'fn' ? fixed.args[0] : undefined);
        expect(got).toMatchObject({ tag: 'flow', lensMode: READ_LENS, replaceable: FIXED });
        expect(s.resolve(got.write)).toEqual(s.resolve(got.read));
    });
});

describe('lens modes in printed types', () => {
    it('prints each mode predictably', () => {
        // The pure language has no read-only lens: `~A` writes and `mut ~A` is owned.
        const pure = (mode: Ty) => printScheme({ quantified: [], body: takes(mode) });
        expect(pure(WRITE_LENS)).toBe('(~Int) => Int');
        expect(pure(OWN_LENS)).toBe('(mut ~Int) => Int');
        // Dual mode says what a lens may do.
        const dual = (mode: Ty) => printScheme({ quantified: [], body: takes(mode) }, true);
        expect(dual(READ_LENS)).toBe('(~Int) => mut Int');
        expect(dual(WRITE_LENS)).toBe('(mut ~Int) => mut Int');
        expect(dual(OWN_LENS)).toBe('(own ~Int) => mut Int');
    });

    it('prints a writable lens with a different write type as before', () => {
        const print = printScheme({
            quantified: [],
            body: takes(WRITE_LENS, int, bool),
        });
        expect(print).toBe('(Int/Bool) => Int');
    });
});

describe('lens modes in published types', () => {
    const scheme = (mode: Ty) => ({ quantified: [], body: takes(mode) });
    const arg = (mode: Ty) => {
        const imported = importScheme('m.f', scheme(mode));
        if (imported.type.tag !== 'fn') throw new Error('expected a function');
        return imported.type.args[0]!;
    };

    it('writes read and own lenses, and leaves a writable borrow unmarked', () => {
        expect(arg(WRITE_LENS)).toMatchObject({ tag: 'flow' });
        expect(arg(WRITE_LENS)).not.toHaveProperty('lensMode');
        expect(arg(OWN_LENS)).toMatchObject({ tag: 'flow', lensMode: 'own' });
        expect(arg(READ_LENS)).toMatchObject({ tag: 'flow', lensMode: 'read' });
    });

    it('keeps the three modes distinct in typed IR keys', () => {
        const keys = [WRITE_LENS, OWN_LENS, READ_LENS].map((m) => flowKey(arg(m)));
        expect(new Set(keys).size).toBe(3);
    });

    it('keeps a read lens canonical after publishing', () => {
        const read = lensOf(arg(READ_LENS));
        expect(read).toMatchObject({ lensMode: 'read', replaceable: false });
        expect(JSON.stringify(read.write)).toBe(JSON.stringify(read.read));
    });
});
