// The table of interned types (`src/core/intern.ts`): when two types are one object, what a copy
// takes for a type, and that a process does not keep every type it saw.
import { describe, expect, it } from 'bun:test';
import {
    detachInterned,
    detachWithoutEffects,
    internType,
    internedCount,
    isInterned,
    oncePerType,
} from '@/src/core/intern.ts';
import type { SemanticFlow, SemanticType } from '@/src/core/semantic.ts';
import { typeKey } from '@/src/typed-ir/typed-ir.ts';
import { graphNodes } from '@/src/optimized-ir/walk.ts';

const con = (name: string, ...args: SemanticType[]): SemanticType => ({ tag: 'con', name, args });
const plain = (value: SemanticType): SemanticFlow => ({ tag: 'plain', value });
const effects = (id: string) => ({
    id,
    names: ['io'],
    includes: [],
    limits: [{ names: ['io'], vars: [] }],
});
type Fn = SemanticType & { tag: 'fn' };
const fn = (more: Partial<Fn> = {}): SemanticType => ({
    tag: 'fn',
    args: [plain(con('Int'))],
    result: plain(con('Int')),
    ...more,
});

/** Types that all differ, in ways some of which `typeKey` ignores. */
const distinct = (): SemanticType[] => {
    const lens = (more: object = {}): SemanticType =>
        fn({ args: [{ tag: 'flow', read: con('Int'), write: con('Int'), ...more }] });
    const field = (...names: string[]): SemanticType => ({
        tag: 'record',
        fields: names.map((name) => ({ name, type: con('Int') })),
    });
    const rest: SemanticType = { tag: 'variable', id: 'a', rigid: false };
    return [
        rest,
        { tag: 'variable', id: 'a', rigid: true },
        { tag: 'variable', id: '1a', rigid: false },
        con('Int'),
        con('a|b', con('Int')),
        con('b', con('Int')),
        con('List', con('Int'), con('Int')),
        { tag: 'tuple', items: [] },
        { tag: 'tuple', items: [con('Int')] },
        field(),
        field('a', 'b'),
        field('a;1:b'),
        { tag: 'record', fields: [{ name: 'a', type: con('Int') }], rest },
        { tag: 'needs', entries: [] },
        { tag: 'needs', entries: [{ name: 'a', type: con('Int') }] },
        { tag: 'union', row: field('a', 'b') },
        fn(),
        fn({ capture: 'linear' }),
        fn({ capture: 'state' }),
        fn({ needs: con('Int') }),
        fn({ throws: con('Int') }),
        fn({ effects: effects('e0') }),
        fn({ effects: effects('e1') }),
        fn({ effects: { ...effects('e0'), limits: undefined } }),
        fn({ effects: { ...effects('e0'), limits: [] } }),
        fn({ args: [{ tag: 'plain', value: con('Int'), mode: 'shared' }] }),
        lens(),
        lens({ replaceable: false }),
        lens({ replaceability: rest }),
        lens({ lensMode: 'read' }),
        lens({ lensMode: 'own' }),
        lens({ effects: effects('e0') }),
    ];
};

describe('interned types', () => {
    it('are one frozen object when equal in every property, and only then', () => {
        const once = distinct().map(internType);
        const again = distinct().map(internType);
        once.forEach((type, i) => expect(type).toBe(again[i]!));
        expect(new Set(once).size).toBe(once.length);
        expect(once).toEqual(distinct());
        expect(once.flatMap((type) => graphNodes(type)).every(Object.isFrozen)).toBe(true);
    });

    it('are written as they were, and have the key they had', () => {
        for (const type of distinct()) {
            const interned = internType(type);
            expect(JSON.stringify(interned)).toBe(JSON.stringify(type));
            expect(typeKey(interned)).toBe(typeKey(type));
            expect(typeKey(interned)).toBe(typeKey(type));
        }
    });

    it('do not hold on to what they were made of', () => {
        const type = con('Vector', con('Int')) as SemanticType & { tag: 'con' };
        const interned = internType(type);
        type.args[0] = con('String');
        expect(interned).toEqual(con('Vector', con('Int')));
    });

    it('lose their effects and nothing else when asked', () => {
        const program = {
            type: fn({ effects: effects('e0'), capture: 'state' }),
            effects: effects('e1'),
        };
        for (const input of [program, detachInterned(program), detachInterned(program)])
            expect(detachWithoutEffects(input)).toEqual({
                value: { type: fn({ capture: 'state' }) } as never,
                erased: true,
            });
        expect(program.effects.id).toBe('e1');
        expect(detachWithoutEffects({ type: fn() }).erased).toBe(false);
    });

    it('are not confused with literals and constants, which have tags too', () => {
        const value = {
            // A constructor may have the name of a type's tag.
            literal: { kind: 'constructor', type: 'Paint', tag: 'plain', args: [] },
            constants: [
                {
                    definition: 'point',
                    type: con('Int'),
                    quantified: [],
                    value: {
                        tag: 'record',
                        fields: [
                            {
                                name: 'x',
                                value: { tag: 'tuple', items: [{ tag: 'bool', value: true }] },
                            },
                        ],
                    },
                    size: 3,
                },
            ],
        };
        const made = detachInterned(value);
        expect(made).toEqual(value);
        expect(JSON.stringify(made)).toBe(JSON.stringify(value));
        expect(isInterned(made.constants[0]!.type)).toBe(true);
        expect(detachWithoutEffects(value).value).toEqual(value);
        expect(graphNodes(made).every(Object.isFrozen)).toBe(true);
    });

    it('are rewritten once, to interned types, and other objects every time', () => {
        let calls = 0;
        const boxed = oncePerType((type) => {
            calls++;
            return con('Box', type as SemanticType);
        });
        const int = internType(con('Int'));
        expect(boxed(int)).toBe(internType(con('Box', con('Int'))));
        expect(boxed(int)).toBe(boxed(int));
        expect(calls).toBe(1);
        expect(isInterned(boxed(con('Int')) as object)).toBe(false);
        boxed(con('Int'));
        expect(calls).toBe(3);
    });

    it('are let go when many others have been asked for since', () => {
        const kept = internType(con('Kept', con('Int')));
        for (let i = 0; i < 150_000; i++) internType(con(`Fresh${i}`));
        expect(internedCount()).toBeLessThanOrEqual(1 << 16);
        // Forgotten or not, it is still the type it was.
        expect(internType(kept)).toBe(kept);
        expect(internType(con('Kept', con('Int')))).toEqual(kept);
    });
});
