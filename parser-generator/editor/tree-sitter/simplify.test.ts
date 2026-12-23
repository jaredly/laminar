// The passes between lowering and printing (subsume.ts, statements.ts and factor.ts) keep the language
// of a grammar. The first and the last give it fewer derivations. Each is checked on small grammars
// (statements.ts in statements.test.ts), and all of them together on Laminar's.
import { describe, expect, test } from 'bun:test';
import { classSet } from './contexts.ts';
import { factorShared } from './factor.ts';
import { Interpreter, flatten, render, sample, seeded } from './form-interpreter.ts';
import { cst, fixture, read } from './lower-fixtures.ts';
import { corpus, loweredLaminar } from './laminar-parity.ts';
import type { Form, LoweredGrammar } from './lower.ts';
import { flattenStatements } from './statements.ts';
import { covers, dropSubsumed } from './subsume.ts';

const word = (text: string): Form => ({
    k: 'token',
    token: { t: 'literal', text, lexeme: 'word' },
});
const seq = (...items: Form[]): Form => ({ k: 'seq', items });
const optional = (item: Form): Form => ({ k: 'optional', item });
const repeat = (item: Form, min: 0 | 1): Form => ({ k: 'repeat', item, min });
const choice = (...alternatives: Form[]): Form => ({ k: 'choice', alternatives });
const name: Form = { k: 'token', token: { t: 'name' } };
const upper: Form = { k: 'token', token: { t: 'class', class: 'upper', source: '^[A-Z]' } };
const [a, b, c] = ['a', 'b', 'c'].map(word);

describe('covers', () => {
    test('is true where every sentence of the second form is one of the first', () => {
        const yes: [Form, Form][] = [
            [a, a],
            [seq(a, optional(b)), a],
            [seq(a, optional(b)), seq(a, b)],
            [seq(a, repeat(b, 0), c), seq(a, c)],
            [seq(a, repeat(b, 0), c), seq(a, b, b, c)],
            [seq(a, repeat(b, 0)), seq(a, repeat(b, 1))],
            [choice(a, b), b],
            [choice(a, b, c), choice(c, a)],
            [name, upper],
            [{ k: 'field', name: 'x', item: a }, a],
        ];
        for (const [x, y] of yes) expect(covers(x, y)).toBe(true);
    });

    test('is false otherwise', () => {
        const no: [Form, Form][] = [
            [a, b],
            [a, seq(a, b)],
            [seq(a, b), seq(a, optional(b))],
            [repeat(a, 1), repeat(a, 0)],
            [choice(a, b), choice(a, c)],
            [upper, name],
            [{ k: 'token', token: { t: 'name', except: ['upper'] } }, upper],
        ];
        for (const [x, y] of no) expect(covers(x, y)).toBe(false);
    });

    test('gives up on forms that never end', () => {
        const loop = repeat(optional(a), 0);
        expect(covers(loop, seq(...Array(5).fill(b)))).toBe(false);
    });
});

/** Simplify as the emitter does. */
const simplify = (lowered: LoweredGrammar) =>
    factorShared(flattenStatements(dropSubsumed(lowered, ['upper', 'lower']).grammar).grammar)
        .grammar;

/** Texts drawn from a grammar and damaged copies of them, on which two grammars must agree. */
function disagreements(before: LoweredGrammar, after: LoweredGrammar, count: number, seed: number) {
    const [x, y] = [new Interpreter(before), new Interpreter(after)];
    const random = seeded(seed);
    const different: string[] = [];
    let accepted = 0;
    let rejected = 0;
    const check = (text: string) => {
        const root = read(text);
        if (!root) return;
        const events = flatten(root);
        const expected = x.accepts(events);
        if (expected) accepted++;
        else rejected++;
        if (y.accepts(events) !== expected) different.push(text);
    };
    for (let i = 0; i < count; i++) {
        const events = sample(before, random, { depth: 4 });
        if (events.length > 60) continue;
        check(render(events));
        for (let m = 0; m < 3; m++) {
            const at = Math.floor(random() * events.length);
            check(render(events.filter((_, j) => j !== at)));
        }
    }
    return { different, accepted, rejected };
}

describe('dropSubsumed', () => {
    const lower = (alternatives: string[]) =>
        fixture(cst({ Top: alternatives, Item: ['x:id'] })).lower('Top');

    test('drops the special cases listed after a general one', () => {
        const lowered = lower(['["(," ...xs:Item]', '["(" one:Item]', '["("]']);
        const { grammar, subsumed } = dropSubsumed(lowered, []);
        expect(subsumed.map((s) => [s.rank, s.by])).toEqual([
            [1, 0],
            [2, 0],
        ]);
        expect(disagreements(lowered, grammar, 200, 1).different).toEqual([]);
    });

    test('keeps a special case that comes first, and narrows the general one', () => {
        const lowered = lower(['["("]', '["(," ...xs:Item]']);
        const { grammar, subsumed, narrowed } = dropSubsumed(lowered, []);
        expect(subsumed).toEqual([]);
        expect(narrowed.map((s) => [s.rank, s.by])).toEqual([[1, 0]]);
        const top = grammar.rules.find((rule) => rule.rule === 'Top')!;
        // The second alternative no longer derives `()`.
        expect(covers(top.alternatives[1].form, top.alternatives[0].form)).toBe(false);
        expect(disagreements(lowered, grammar, 200, 2).different).toEqual([]);
    });

    test('two alternatives cannot each be dropped because of the other', () => {
        const f = fixture(
            cst({
                Top: ['one:P', 'two:Q'],
                P: ['"a"', 'q:Q', '"b"'],
                Q: ['"c"', 'p:P', '"b"'],
            }),
        );
        const lowered = f.lower('Top');
        const { grammar } = dropSubsumed(lowered, []);
        const interpreter = new Interpreter(grammar);
        for (const text of ['a', 'b', 'c'])
            expect(interpreter.accepts(flatten(read(text)!))).toBe(true);
        expect(interpreter.accepts(flatten(read('d')!))).toBe(false);
    });
});

describe('factorShared', () => {
    test('moves what two specializations share into one rule', () => {
        const f = fixture(
            cst({
                Top: ['["\\n" first:E ...rest:*E]', 'one:E'],
                E: ['x:id', '["" "!" y:id]', '[" " "do" z:id]', '["\\n" e:E ...rest:*E]'],
            }),
        );
        const lowered = f.lower('Top');
        const own = lowered.rules.filter((rule) => rule.rule === 'E');
        expect(own.length).toBeGreaterThan(1);
        const { grammar, stats } = factorShared(lowered);
        expect(stats.shared).toBeGreaterThan(0);
        expect(stats.alternativesAfter).toBeLessThan(stats.alternativesBefore + stats.shared);
        // Each alternative of the source rule now stands in one place only.
        const ranks = grammar.rules
            .filter((rule) => rule.rule === 'E')
            .flatMap((rule) =>
                rule.alternatives.filter((alt) => !alt.shared).map((alt) => alt.rank),
            );
        expect(new Set(ranks).size).toBe(ranks.length);
        expect(disagreements(lowered, grammar, 200, 3).different).toEqual([]);
        for (const rule of grammar.rules) expect(classSet(rule.classes)).toEqual([...rule.classes]);
    });
});

describe('the Laminar grammar', () => {
    const lowered = loweredLaminar();
    const simple = simplify(lowered);

    test('accepts the same texts before and after', () => {
        const result = disagreements(lowered, simple, 1500, 7);
        expect(result.different).toEqual([]);
        expect(result.accepted).toBeGreaterThan(500);
        expect(result.rejected).toBeGreaterThan(200);
    });

    test('accepts the corpus after', () => {
        const after = new Interpreter(simple);
        const missed = corpus().filter(
            (file) => file.accepted && !after.accepts(flatten(read(file.text)!)),
        );
        expect(missed.map((file) => file.path)).toEqual([]);
    });
});
