// Ordered choice: where a text can be read in several ways, tree-sitter must take the alternative
// that the strict matcher takes. See laminar-choices.ts for how the two are compared, and
// `measure.ts choices` for a larger run with a table of the differences.
import { beforeAll, describe, expect, test } from 'bun:test';
import type { Parser } from 'web-tree-sitter';
import { grammar as strict } from '../../../src/frontend/laminar-parser.ts';
import { readSourceLayout } from '../../lexer.ts';
import { compareChoices, loadDebugParser, strictPicks } from './laminar-choices.ts';
import { corpus, sampleFiles } from './laminar-parity.ts';
import { snippets } from './laminar-snippets.ts';

let parser: Parser;
beforeAll(async () => {
    parser = await loadDebugParser();
}, 120_000);

const differences = (text: string) => {
    const tree = parser.parse(text)!;
    if (tree.rootNode.hasError) return [`${JSON.stringify(text)} does not parse`];
    return compareChoices(text, tree.rootNode)!.differ.map(
        (d) =>
            `${d.rule}: the matcher took #${d.strictOption}, tree-sitter #${d.treeOption}: ${text.slice(d.start, d.end)}`,
    );
};

/** Whether an action refused an alternative that matched, which no context-free parser can see. */
const refused = (text: string) =>
    strict.traceSource('File', readSourceLayout(text).root).faults.length > 0;

describe('tree-sitter takes the alternative that the strict matcher takes', () => {
    test('over the corpus', () => {
        let compared = 0;
        const wrong: string[] = [];
        for (const file of corpus()) {
            if (!file.accepted) continue;
            const result = compareChoices(file.text, parser.parse(file.text)!.rootNode)!;
            compared += result.compared;
            for (const d of result.differ)
                wrong.push(`${file.path}: ${d.rule} #${d.strictOption} against #${d.treeOption}`);
            // The parts of a string are lowered in place, so they have no node of their own.
            for (const m of result.missing)
                if (m.rule !== 'LinearInterp') wrong.push(`${file.path}: no ${m.rule} node`);
        }
        expect(wrong).toEqual([]);
        expect(compared).toBeGreaterThan(10_000);
    });

    test('for assignments, declarations, blocks, records, calls and types', () => {
        for (const text of [
            'fn f(a) { a.b := 3 }',
            'fn f(r) {\n    r.x := 1\n    r\n}',
            'fn f(v) { v[0] := 1 + 2 }',
            'x :: Int',
            'x :: (a, b) => Box<Box<a>>',
            'fn f() { {x: 1} }',
            'fn f() { {x} }',
            'fn f() {\n    a\n    b\n}',
            'fn f() { a + {} }',
            'fn f() { Name.(1) }',
            'fn f() { Some(x) }',
            'fn f() { 1.5 }',
            'fn f() { -x + 1 }',
            'fn f(x: Int, mut y: Int) { x }',
        ])
            expect(differences(text)).toEqual([]);
        // The assignment is alternative 31 of Linear, and infix the one after it.
        const assign = 'a.b := 3';
        expect(
            strictPicks(assign)!.find((p) => p.rule === 'Linear' && p.end === assign.length)
                ?.option,
        ).toBe(31);
    });

    test('for the snippets and random texts, unless an action refused the first match', () => {
        expect(snippets.filter((text) => !refused(text)).flatMap(differences)).toEqual([]);
        const texts = sampleFiles(400, 23).filter((text) => !refused(text));
        const wrong = texts.filter((text) => differences(text).length > 0);
        // Dynamic precedence is a sum and not an order, so a rare deep nesting can still differ
        // (2 of 14,483 texts in the run that the plan records).
        expect(wrong.length).toBeLessThanOrEqual(texts.length / 500);
    });
});

test('the matcher reports only the choices of the parse that succeeded', () => {
    const choice = strict.choicesSource('File', readSourceLayout('a + b').root)!;
    expect(choice.rule).toBe('File');
    const texts: string[] = [];
    const visit = (node: typeof choice) => {
        if (node.rule === 'Linear') texts.push('a + b'.slice(node.loc, node.end));
        node.children.forEach(visit);
    };
    visit(choice);
    // The whole expression and its operands once each, though other alternatives read `a` first.
    expect(texts).toEqual(['a + b', 'a', 'b']);
    expect(strict.choicesSource('File', readSourceLayout('fn fn fn').root)).toBeUndefined();
});
