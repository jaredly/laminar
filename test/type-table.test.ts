// One object for each type of a definition (docs/plans/shared-checked-types-plan.md, Phase 5).
import { describe, expect, it } from 'bun:test';
import { effectSealer, type SemanticFlow, type SemanticType } from '../src/core/semantic.ts';
import { TypeTable } from '../src/core/type-table.ts';
import type { Elaboration } from '../src/frontend/elaborated.ts';
import { Checker } from '../src/frontend/check.ts';
import { elaborateSource } from './backend/typed-program.ts';

const made = () => {
    const effects = effectSealer();
    return { effects, table: new TypeTable(effects) };
};

describe('a type table', () => {
    it('gives equal types as one object, and everything else a type holds tells it apart', () => {
        const { table } = made();
        const int = table.share<SemanticType>({ tag: 'con', name: 'Int', args: [] });
        const unit = table.share<SemanticType>({ tag: 'tuple', items: [] });
        const plain = table.share<SemanticFlow>({ tag: 'plain', value: int });
        const other = table.share<SemanticFlow>({ tag: 'plain', value: unit });
        const none = table.share<SemanticType>({ tag: 'record', fields: [] });
        const a = { name: 'a', type: int };
        const b = { name: 'b', type: int };
        const fn = { tag: 'fn', args: [plain], result: plain } as const;
        const lens = { tag: 'flow', read: int, write: int } as const;
        // Each differs from one before it in a single field. `typeKey` ignores some of those.
        const different: (() => SemanticType | SemanticFlow)[] = [
            () => ({ tag: 'variable', id: 'a', rigid: false }),
            () => ({ tag: 'variable', id: 'a', rigid: true }),
            () => ({ tag: 'variable', id: 'b', rigid: false }),
            () => ({ tag: 'con', name: 'Int', args: [] }),
            () => ({ tag: 'con', name: 'Int', args: [int] }),
            () => ({ tag: 'con', name: 'Int', args: [int, int] }),
            () => ({ tag: 'con', name: 'Bool', args: [] }),
            () => ({ tag: 'tuple', items: [] }),
            () => ({ tag: 'tuple', items: [int] }),
            () => ({ tag: 'tuple', items: [unit] }),
            () => ({ tag: 'record', fields: [] }),
            () => ({ tag: 'record', fields: [a] }),
            () => ({ tag: 'record', fields: [a], rest: int }),
            () => ({ tag: 'record', fields: [a, b] }),
            () => ({ tag: 'record', fields: [{ name: 'a,0:1:b', type: int }] }),
            () => ({ tag: 'needs', entries: [a] }),
            () => ({ tag: 'needs', entries: [a], rest: int }),
            () => ({ tag: 'union', row: none }),
            () => ({ tag: 'union', row: int }),
            () => ({ tag: 'plain', value: int }),
            () => ({ tag: 'plain', value: int, mode: 'shared' }),
            () => ({ tag: 'plain', value: unit }),
            () => ({ ...lens }),
            () => ({ ...lens, read: unit }),
            () => ({ ...lens, write: unit }),
            () => ({ ...lens, replaceable: false }),
            () => ({ ...lens, replaceability: int }),
            () => ({ ...lens, lensMode: 'own' }),
            () => ({ ...lens, lensMode: 'read' }),
            () => ({ ...fn, args: [plain] }),
            () => ({ ...fn, args: [] }),
            () => ({ ...fn, args: [other] }),
            () => ({ ...fn, args: [plain], result: other }),
            () => ({ ...fn, args: [plain], capture: 'linear' }),
            () => ({ ...fn, args: [plain], capture: 'state' }),
            () => ({ ...fn, args: [plain], needs: int }),
            () => ({ ...fn, args: [plain], throws: int }),
            () => ({ ...fn, args: [plain], released: [0] }),
            () => ({ ...fn, args: [plain], released: [0, 1] }),
        ];
        const shared = different.map((make) => table.share(make()));
        expect(new Set(shared).size).toBe(different.length);
        different.forEach((make, i) => expect(table.share(make())).toBe(shared[i]!));
    });

    it('shares an arrow or a lens only with one of the same effect variable', () => {
        const { effects, table } = made();
        const unit = table.share<SemanticType>({ tag: 'tuple', items: [] });
        const result = table.share<SemanticFlow>({ tag: 'plain', value: unit });
        const arrow = (id?: number) =>
            table.share<SemanticType>({ tag: 'fn', args: [], result }, id);
        const lens = (id?: number) =>
            table.share<SemanticFlow>({ tag: 'flow', read: unit, write: unit }, id);
        for (const share of [arrow, lens]) {
            expect(share(1)).toBe(share(1));
            expect(share(1)).not.toBe(share(2) as never);
            expect(share(1)).not.toBe(share() as never);
        }
        effects.seal('f', () => ({
            renamed: new Map(),
            entries: [{ id: 1, names: ['Out'], includes: [], limits: [] }],
        }));
        for (const share of [arrow, lens]) {
            expect(share(1)).toMatchObject({ effects: { names: ['Out'] } });
            expect(share(2)).not.toHaveProperty('effects');
            expect(share()).not.toHaveProperty('effects');
        }
    });

    it('refuses a part that it does not know', () => {
        const unit: SemanticType = { tag: 'tuple', items: [] };
        expect(() => made().table.share({ tag: 'plain', value: unit })).toThrow('has a part');
    });
});

/** Every type and position of the checked part of `elaboration`, each object once. */
function held(elaboration: Elaboration): (SemanticType | SemanticFlow)[] {
    const { source: _source, declaration: _declaration, ...checked } = elaboration;
    const found = new Set<object>();
    const visit = (value: unknown): void => {
        if (!value || typeof value !== 'object' || found.has(value)) return;
        found.add(value);
        Object.values(value).forEach(visit);
    };
    visit(checked);
    return [...found].filter((value) => 'tag' in value) as (SemanticType | SemanticFlow)[];
}

describe('an elaboration', () => {
    const source = `fn use(f, mut g: (Int, String), items: List<(Int, String)>) {
    let h = fn (x) (f(x), x)
    let q = h(1)
    let (n, s) = g
    (q, s, n, h(n), items)
}`;
    const [elaboration] = elaborateSource(source, new Checker(undefined, 'test')).slice(-1);

    it('has each type that says nothing of effects once in its body', () => {
        const { signature, ...body } = elaboration!;
        const types = held({ ...body, signature: { ...signature, type: signature.bodyType } });
        const texts = types.map((t) => JSON.stringify(t)).filter((t) => !t.includes('"fn"'));
        expect(texts.length).toBeGreaterThan(10);
        expect(texts.filter((text, i) => texts.indexOf(text) !== i)).toEqual([]);
    });

    it('does not let anyone change a shared type under verification', () => {
        for (const type of held(elaboration!)) expect(Object.isFrozen(type)).toBe(true);
    });
});
