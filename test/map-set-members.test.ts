import { describe, expect, it } from 'bun:test';
import { checkSource, CompileError } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { builtinInfoByName } from '../src/frontend/builtin-docs.ts';
import { analyzeDocument } from '../src/language-service/analyze.ts';
import { documentSnapshot } from '../src/language-service/documents.ts';
import { builtinAt, completionAt } from '../src/language-service/queries.ts';

const run = (text: string) => executeTypedProgram(checkSource(text));

describe('bundled Map and Set members', () => {
    it('builds maps with later duplicates winning and supplies defaults', () => {
        expect(
            run(`{
            let mut m = Map.fromList([("a", 1), ("b", 2), ("a", 3)])
            let get = Map.getOr
            (Map.isEmpty(~m), get(~m, "a", 0), Map.getOr(~m, "missing", 9))
        }`),
        ).toEqual([false, 3, 9]);
        expect(
            run(`fn empty(): Map(Int, Int) { Map.fromList([]) }
            { let mut m = empty()
              Map.isEmpty(~m) }`),
        ).toBe(true);
    });

    it('performs set algebra without modifying its inputs', () => {
        expect(
            run(`{
            let mut a = Set.fromList([1, 2, 2, 3])
            let mut b = Set.fromList([3, 4])
            let mut u = Set.union(~a, ~b)
            let mut i = Set.intersection(~a, ~b)
            let mut d = Set.difference(~a, ~b)
            let mut empty = Set.fromList([])
            (Set.size(~u), Set.contains(~u, 4), Set.size(~i), Set.contains(~i, 3),
             Set.size(~d), Set.contains(~d, 1), Set.size(~a), Set.size(~b),
             Set.contains(~empty, 1) == false)
        }`),
        ).toEqual([4, true, 1, true, 2, true, 3, 2, true]);
    });

    it('supports qualified calls on fields and indexed places', () => {
        expect(
            run(`try {
            let mut scores = Map.empty()
            let mut seen = Set.empty()
            let old = match Map.insert(~scores, "Ada", 7) {
                Option.None -> true
                _ -> false
            }
            let first = Set.insert(~seen, "Ada")
            let mut box = {scores: scores, seen: seen}
            let mut rows = [:box:]
            let found = Set.contains(~rows[0].seen, "Ada")
            let keys = Map.keys(~rows[0].scores)
            (old, first, found, keys)
        } catch { _ -> (false, false, false, []) }`),
        ).toEqual([true, true, true, ['Ada']]);
    });

    it('publishes member signatures and descriptions to editor queries', () => {
        const text = 'fn work() { Map.isEmpty(~Map.empty()) }';
        const analysis = analyzeDocument({
            document: documentSnapshot('untitled:main.lm', 1, text),
            source: { id: '/workspace/main.lm', path: '/workspace/main.lm' },
            configurationRevision: 1,
        });
        const unit = analysis.units[0]!;
        for (const name of [
            'Map.isEmpty',
            'Map.getOr',
            'Map.fromList',
            'Set.union',
            'Set.difference',
        ]) {
            expect(builtinInfoByName(name)).toMatchObject({
                kind: 'function',
                description: expect.any(String),
                signature: expect.any(String),
            });
        }
        expect(builtinAt(unit, text.indexOf('isEmpty') + 1)?.info?.name).toBe('Map.isEmpty');
        expect(
            completionAt(analysis, unit, text.indexOf('isEmpty')).some(
                ({ name }) => name === 'isEmpty',
            ),
        ).toBe(true);
    });

    it('rejects missing methods and incorrect arity', () => {
        for (const text of [
            'fn empty(): Map(Int, Int) { Map.empty() }\n{ let mut m = empty()\n m.missing() }',
            'fn empty(): Set(Int) { Set.empty() }\n{ let mut s = empty()\n Set.insert(~s) }',
        ]) {
            expect(() => checkSource(text)).toThrow(CompileError);
        }
    });

    it('lowers only reachable bundled definitions', () => {
        expect(checkSource('1').units).toHaveLength(1);
        const program = checkSource(`{ let mut m = Map.fromList([(1, 2)])
            Map.isEmpty(~m) }`);
        expect(program.units.length).toBeGreaterThan(1);
        expect(executeTypedProgram(program)).toBe(false);
    });
});
