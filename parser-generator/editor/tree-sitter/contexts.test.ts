import { describe, expect, test } from 'bun:test';
import {
    ALL_CLASSES,
    classSet,
    classSetName,
    layoutOrder,
    LayoutOrderError,
    RuleLayouts,
    SpecializationTable,
    type GapClass,
} from './contexts.ts';

describe('class sets', () => {
    test('are ordered and named the same however they were built', () => {
        expect(classSet([':', '\n', ':', ''])).toEqual(['\n', ':', '']);
        expect(classSetName(classSet(['', ' ', ':']))).toBe('space_colon_tight');
        expect(classSetName(ALL_CLASSES)).toBe('all');
        expect(classSetName(classSet([]))).toBe('none');
    });
});

describe('layout order', () => {
    const statement = layoutOrder('statement', ['\n', ' ', ':']);
    const value = layoutOrder('value', ['\n', ':', ' ']);

    test('puts newline, semicolon and comma ahead of what the layout names', () => {
        expect(statement.groups).toEqual([['\n'], [';'], [','], [' '], [':'], ['']]);
        expect(value.groups).toEqual([['\n'], [';'], [','], [':'], [' '], ['']]);
    });

    test('says which classes bind tighter than a kind, and which stay with it', () => {
        expect(statement.tighter(' ', ALL_CLASSES)).toEqual([':', '']);
        expect(value.tighter(' ', ALL_CLASSES)).toEqual(['']);
        expect(value.tighter(':', ALL_CLASSES)).toEqual([' ', '']);
        expect(statement.tighter(',', ALL_CLASSES)).toEqual([' ', ':', '']);
        expect(statement.tighter('\n', ALL_CLASSES)).toEqual([';', ',', ' ', ':', '']);
        expect(statement.tighter('', ALL_CLASSES)).toEqual([]);
        expect(statement.inclusive(' ', ALL_CLASSES)).toEqual([' ', ':', '']);
        // Sets are always in the order of `GAP_CLASSES`, not the order of nesting.
        expect(value.inclusive(':', ALL_CLASSES)).toEqual([' ', ':', '']);
    });

    test('keeps only the classes of the input', () => {
        const within = classSet([' ', ''] as GapClass[]);
        expect(statement.tighter(' ', within)).toEqual(['']);
        expect(statement.inclusive(' ', within)).toEqual([' ', '']);
        expect(statement.tighter(':', within)).toEqual(['']);
        expect(statement.tighter('', within)).toEqual([]);
    });

    test('groups aliased classes, which split a list together', () => {
        const loose = layoutOrder('loose', ['\n', ':', [' ', '']]);
        expect(loose.groups).toEqual([['\n'], [';'], [','], [':'], [' ', '']]);
        expect(loose.group(' ')).toEqual([' ', '']);
        expect(loose.group('')).toEqual([' ', '']);
        expect(loose.tighter(':', ALL_CLASSES)).toEqual([' ', '']);
        expect(loose.tighter(' ', ALL_CLASSES)).toEqual([]);
    });

    test('adds tight as the tightest class when the layout leaves it out', () => {
        expect(layoutOrder('plain', ['\n', ' ', ':']).groups.at(-1)).toEqual(['']);
    });

    test('rejects a layout that breaks the fixed order of newline, ; and ,', () => {
        // Tight loosest: the reader groups newline, `;` and `,` before any layout is known.
        expect(() => layoutOrder('reverse', ['', '\n', [':', ' ']])).toThrow(LayoutOrderError);
        expect(() => layoutOrder('reverse', ['', '\n', [':', ' ']])).toThrow(
            /does not put newline first and alone/,
        );
        expect(() => layoutOrder('space-first', [' ', '\n', ':'])).toThrow(/newline first/);
        expect(() => layoutOrder('aliased', [['\n', ' '], ':'])).toThrow(/newline first and alone/);
    });

    test('rejects what the layout compiler rejects', () => {
        expect(() => layoutOrder('short', ['\n', ' '])).toThrow(/missing layout separator/);
        expect(() => layoutOrder('twice', ['\n', ' ', ':', ' '])).toThrow(/duplicate/);
    });
});

describe('rule layouts', () => {
    test('use the rule own layout, else the default, else the built-in one', () => {
        const layouts = new RuleLayouts({
            layouts: { statement: ['\n', ' ', ':'], value: ['\n', ':', ' '] },
            defaultLayout: 'statement',
            ruleLayouts: { Field: 'value' },
        });
        expect(layouts.of('Field').name).toBe('value');
        expect(layouts.of('Anything').name).toBe('statement');
        expect(new RuleLayouts({}).of('Any').groups).toEqual([
            ['\n'],
            [';'],
            [','],
            [' '],
            [':'],
            [''],
        ]);
    });

    test('reject a name that was never declared', () => {
        expect(() => new RuleLayouts({ layouts: {}, defaultLayout: 'nope' })).toThrow(
            /unknown default/,
        );
        expect(
            () => new RuleLayouts({ layouts: { a: ['\n', ' ', ':'] }, ruleLayouts: { R: 'b' } }),
        ).toThrow(/unknown layout b/);
    });
});

describe('specializations', () => {
    test('are keyed by rule, mode and classes, and handed out once, in request order', () => {
        const table = new SpecializationTable();
        const a = table.request('Item', 'rule', classSet([' ', '']));
        expect(table.request('Item', 'rule', classSet(['', ' ']))).toBe(a);
        const b = table.request('Item', 'rule', ALL_CLASSES);
        const c = table.request('Item', 'single', ALL_CLASSES);
        expect(new Set([a, b, c]).size).toBe(3);
        expect(a).toMatch(/^[A-Za-z0-9_]+$/);
        expect([table.take()?.id, table.take()?.id, table.take()?.id, table.take()]).toEqual([
            a,
            b,
            c,
            undefined,
        ]);
        expect(table.get(c)).toMatchObject({ rule: 'Item', mode: 'single' });
    });

    // Rules `X1` .. `Xn` of one rule X, whose definition is given by `body`.
    const merge = (
        order: 'forward' | 'backward',
        body: (id: string, canon: (ref: string) => string) => string,
    ) => {
        const table = new SpecializationTable();
        const sets = [classSet([' ', '']), ALL_CLASSES, classSet([':', ' ', ''])];
        const ids = (order === 'forward' ? sets : [...sets].reverse()).map((set) =>
            table.request('X', 'rule', set),
        );
        return { table, ids, result: table.mergeEquivalent(ids, body) };
    };

    test('merge when their definitions are the same, whatever order they were requested in', () => {
        const forward = merge('forward', () => 'one');
        const backward = merge('backward', () => 'one');
        const representatives = new Set(forward.result.values());
        expect(representatives.size).toBe(1);
        // The one with the most classes stands for the rest.
        expect([...representatives][0]).toBe('X__all');
        expect([...backward.result].sort()).toEqual([...forward.result].sort());
    });

    test('stay apart when their definitions differ', () => {
        const { ids, result } = merge('forward', (id) => (id.includes('colon') ? 'two' : 'one'));
        expect(result.get(ids[0])).toBe(result.get(ids[1]));
        expect(result.get(ids[2])).toBe(ids[2]);
    });

    test('never merge different rules or modes', () => {
        const table = new SpecializationTable();
        const ids = [
            table.request('X', 'rule', ALL_CLASSES),
            table.request('Y', 'rule', ALL_CLASSES),
            table.request('X', 'single', ALL_CLASSES),
        ];
        const result = table.mergeEquivalent(ids, () => 'same');
        expect(new Set(result.values()).size).toBe(3);
    });

    test('merge ones that refer to each other, and split ones whose references differ', () => {
        // A1 and A2 each refer to the other kind of B, and B1 and B2 to the other kind of A. They
        // are the same, but only by taking them as equal together.
        const table = new SpecializationTable();
        const a1 = table.request('A', 'rule', classSet([' ']));
        const a2 = table.request('A', 'rule', classSet([':']));
        const b1 = table.request('B', 'rule', classSet([' ']));
        const b2 = table.request('B', 'rule', classSet([':']));
        const refs: Record<string, string> = { [a1]: b1, [a2]: b2, [b1]: a2, [b2]: a1 };
        const result = table.mergeEquivalent(
            [a1, a2, b1, b2],
            (id, canon) => `to ${canon(refs[id])}`,
        );
        expect(result.get(a1)).toBe(result.get(a2));
        expect(result.get(b1)).toBe(result.get(b2));
        // When B1 and B2 differ, so do A1 and A2.
        const split = table.mergeEquivalent([a1, a2, b1, b2], (id, canon) =>
            id === b2 ? 'other' : `to ${canon(refs[id])}`,
        );
        expect(split.get(a1)).not.toBe(split.get(a2));
        expect(split.get(b1)).not.toBe(split.get(b2));
    });
});
