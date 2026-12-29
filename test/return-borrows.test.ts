/**
 * Return borrow clauses: see `docs/plans/return-borrow-annotations-plan.md`. Clauses are read and
 * recorded on function types, but one that releases an argument is refused until stage 2a. Each
 * fixture is also checked without its clause, so that it fails for the lack of the feature and for
 * no other reason. Stage 2 replaces these with tests of `source` against `feature`.
 */
import { describe, expect, it } from 'bun:test';
import { checkSource, firstCode } from './backend/checked-source.ts';
import { internalOutputBindings } from './backend/internal-output.ts';
import { referenceRun } from './backend/reference-run.ts';
import { returnBorrowFixtures, withoutBorrows } from './backend/return-borrow-samples.ts';
import { boundaryTypeKey } from '../src/boundary/function-types.ts';
import { importScheme } from '../src/core/ir-scheme.ts';
import { freshEffect } from '../src/effects.ts';
import {
    con,
    flow,
    fn,
    mapEffects,
    mapType,
    OWN_LENS,
    plain,
    printType,
    READ_LENS,
    rebuildFn,
    REPLACEABLE,
    Solver,
    WRITE_LENS,
    type Ty,
} from '../src/frontend/types.ts';
import { interfaceFingerprint } from '../src/runtime/fingerprint.ts';
import { lowerImportNeeds } from '../src/specialize/lower-needs.ts';
import {
    irCon,
    mapSemantic,
    ownershipFits,
    ownershipKey,
    typeKey,
} from '../src/typed-ir/typed-ir.ts';
import type { SemanticType } from '../src/frontend/elaborated.ts';

describe('return borrow fixtures, without their clauses', () => {
    for (const { name, source, today } of returnBorrowFixtures)
        it(name, () => {
            const program = withoutBorrows(source);
            if ('rejects' in today) expect(firstCode(program)).toBe(today.rejects);
            else {
                const checked = checkSource(program, {
                    serviceBindings: internalOutputBindings(),
                });
                expect(referenceRun(checked).output).toBe(today.output);
            }
        });
});

/** The fixtures whose clauses list every borrowed parameter, or are wrong. */
const handled = new Set([
    'a true projection keeps its input',
    'a true projection blocks its input while it lives',
    'a cleanup that captures an input keeps it',
    'a moved owned parameter cannot be listed',
]);

describe('return borrow fixtures, as written', () => {
    for (const { name, source, feature } of returnBorrowFixtures)
        if (handled.has(name))
            it(name, () => {
                if ('rejects' in feature) expect(firstCode(source)).toBe(feature.rejects);
                else {
                    const checked = checkSource(source, {
                        serviceBindings: internalOutputBindings(),
                    });
                    expect(referenceRun(checked).output).toBe(feature.output);
                }
            });
        else {
            it(`is refused for now: ${name}`, () => {
                expect(firstCode(source)).toBe('unsupported-borrows');
            });
            it.todo(name);
        }
});

/** The first diagnostic of a program that only declares a signature of `written`. */
const declared = (written: string) => firstCode(`apply :: (${written}) => ()\nfn apply(f) ()\n0`);

describe('return borrow clauses', () => {
    it.each([
        ['(x: mut ~Int) => mut ~Int borrows [y]', 'invalid-borrows'],
        ['(mut ~Int) => mut ~Int borrows [x]', 'invalid-borrows'],
        ['(x: mut ~Int, x: mut ~Int) => mut ~Int', 'invalid-borrows'],
        ['(x: mut ~Int) => mut ~Int borrows [x, x]', 'invalid-borrows'],
        ['(x: Int, y: mut ~Int) => mut ~Int borrows [x]', 'invalid-borrows'],
        ['(x: own ~Int) => own ~Int borrows [x]', 'invalid-borrows'],
        ['(x: mut ~Int) => Int borrows []', 'invalid-borrows'],
        ['(x: mut ~Int) => mut Vector(Int) borrows []', 'invalid-borrows'],
        // A label of an outer type cannot be named in an inner one.
        ['(x: mut ~Int) => (mut ~Int) => mut ~Int borrows [x]', 'invalid-borrows'],
        ['(mut ~Int) => mut ~Int borrows []', 'lens-ownership-mismatch'],
        ['(mut ~Int) => own ~Int', 'lens-ownership-mismatch'],
        ['(x: mut ~Int) => own ~Int borrows [x]', 'lens-ownership-mismatch'],
        ['(mut ~Int) => own ~Int borrows []', 'unsupported-borrows'],
        ['(x: mut ~Int, y: mut ~Int) => mut ~Int borrows [y]', 'unsupported-borrows'],
    ])('refuses %s', (written, code) => {
        expect(declared(written)).toBe(code);
    });

    it.each([
        '(x: mut ~Int) => mut ~Int borrows [x]',
        '(x: ~Int, y: own ~Int) => ~Int borrows [x]',
        '() => own ~Int borrows []',
        '(x: own ~Int) => own ~Int borrows []',
        '(count: Int) => Int',
    ])('accepts %s', (written) => {
        expect(declared(written)).toBe('accepted');
    });

    it('refuses a clause outside a function type', () => {
        expect(firstCode('alias L = mut ~Int borrows []\n0')).toBe('invalid-borrows');
    });
});

/** A function type from one borrowed lens to another, releasing what `released` says. */
const solverType = (released?: number[]) => {
    const lens = flow(con('Int'), con('Int'), REPLACEABLE, WRITE_LENS);
    return fn([lens], lens, undefined, undefined, undefined, freshEffect(), released) as Ty & {
        tag: 'fn';
    };
};
const irType = (released?: number[]): SemanticType & { tag: 'fn' } => {
    const lens = { tag: 'flow' as const, read: irCon('Int'), write: irCon('Int') };
    return { tag: 'fn', args: [lens], result: lens, ...(released ? { released } : {}) };
};

describe('the released set of a function type', () => {
    it('is absent when empty', () => {
        expect(solverType([])).not.toHaveProperty('released');
    });

    it('survives rebuilding', () => {
        const type = solverType([0]);
        for (const rebuilt of [
            mapType(type, () => undefined),
            mapEffects(type, (id) => id),
            rebuildFn(type, { capture: 'linear' }),
        ])
            expect(rebuilt).toHaveProperty('released', [0]);
    });

    it('has to be equal for two function types to be one', () => {
        const solver = new Solver();
        expect(() => solver.unify(solverType([0]), solverType([0]), 0)).not.toThrow();
        expect(() => solver.unify(solverType([0]), solverType(), 0)).toThrow(
            expect.objectContaining({ code: 'borrow-contract-mismatch' }),
        );
    });

    it('is part of semantic identity and ownership', () => {
        const released = irType([0]);
        const retaining = irType();
        const scheme = (type: SemanticType) => ({ quantified: [], type });
        expect(typeKey(released)).not.toBe(typeKey(retaining));
        expect(ownershipKey(released)).not.toBe(ownershipKey(retaining));
        expect(boundaryTypeKey(released)).not.toBe(boundaryTypeKey(retaining));
        expect(interfaceFingerprint(scheme(released))).not.toBe(
            interfaceFingerprint(scheme(retaining)),
        );
        expect(ownershipFits(released, retaining)).toBe(false);
        expect(ownershipFits(retaining, released)).toBe(false);
        expect(ownershipFits(released, irType([0]))).toBe(true);
        expect(mapSemantic(released, () => undefined)).toEqual(released);
    });

    it('is imported into the typed IR', () => {
        expect(importScheme('f', { quantified: [], body: solverType([0]) }).type).toHaveProperty(
            'released',
            [0],
        );
    });

    it('moves with the arguments when needs become the first one', () => {
        const type: SemanticType = {
            ...irType([0]),
            needs: { tag: 'needs', entries: [{ name: 'n', type: irCon('Int') }] },
        };
        const [lowered] = lowerImportNeeds([{ definition: 'f', quantified: [], type }]);
        expect(lowered!.type).toHaveProperty('released', [1]);
    });
});

/** A function type as it is printed, and whether that text is accepted back as a type. */
describe('printing the contract of a function type', () => {
    const int = con('Int');
    const borrowed = flow(int, int, REPLACEABLE, WRITE_LENS);
    const read = flow(int, int, REPLACEABLE, READ_LENS);
    const owned = flow(int, int, REPLACEABLE, OWN_LENS);

    it('labels the parameters a lens result keeps borrowed', () => {
        expect(printType(fn([borrowed, plain(int)], borrowed))).toBe(
            '(arg1: mut ~Int, mut Int) => mut ~Int borrows [arg1]',
        );
        expect(printType(fn([read, borrowed], read))).toBe(
            '(arg1: ~Int, arg2: mut ~Int) => ~Int borrows [arg1, arg2]',
        );
    });

    it('says so for an owned result with nothing kept', () => {
        expect(printType(fn([plain(int)], owned))).toBe('(mut Int) => own ~Int borrows []');
    });

    it('says nothing about a plain result', () => {
        expect(printType(fn([borrowed], plain(int)))).toBe('(mut ~Int) => mut Int');
    });

    it('omits the labels of released parameters', () => {
        const released = fn(
            [borrowed, borrowed],
            borrowed,
            undefined,
            undefined,
            undefined,
            undefined,
            [0],
        );
        expect(printType(released)).toBe('(mut ~Int, arg2: mut ~Int) => mut ~Int borrows [arg2]');
    });

    it('prints clauses that are read back as the same contract', () => {
        for (const type of [
            fn([borrowed], borrowed),
            fn([plain(int)], owned),
            fn([read], read),
            fn([plain(fn([borrowed], borrowed))], owned),
        ]) {
            const printed = printType(type);
            expect(declared(printed)).toBe('accepted');
        }
    });

    it('refuses to recheck a released contract until it is implemented', () => {
        const released = fn([borrowed], owned, undefined, undefined, undefined, undefined, [0]);
        expect(declared(printType(released))).toBe('unsupported-borrows');
    });
});
