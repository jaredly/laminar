// Ordered choice: where a text can be read in several ways, tree-sitter must take the alternative
// that the strict matcher takes. See laminar-choices.ts for how the two are compared, and
// `measure.ts choices` for a larger run with a table of the differences.
import { beforeAll, describe, expect, test } from 'bun:test';
import type { Parser } from 'web-tree-sitter';
import { grammar as strict } from '../../../src/frontend/laminar-parser.ts';
import { syntax } from '../../../src/frontend/laminar-syntax.ts';
import { readSourceLayout } from '../../lexer.ts';
import { loadGenerated } from './laminar-build.ts';
import { compareChoices, compareNodes, loadDebugParser, strictPicks } from './laminar-choices.ts';
import { corpus, sampleFiles } from './laminar-parity.ts';
import { snippets } from './laminar-snippets.ts';

let parser: Parser;
let shipped: Parser;
beforeAll(async () => {
    parser = await loadDebugParser();
    ({ parser: shipped } = await loadGenerated());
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
        const assign = 'a.b := 3';
        const choice = strictPicks(assign)!.find(
            (p) => p.rule === 'Linear' && p.end === assign.length,
        );
        expect(syntax.labels?.Linear?.[choice!.option]).toBe('assignment_expression');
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

describe('the labelled nodes of the shipped parser are the alternatives the strict matcher takes', () => {
    /** The labelled nodes that are missing from a tree, or that no choice of the matcher asks for. */
    const wrongNodes = (text: string) => {
        const { missing, extra } = compareNodes(text, shipped.parse(text)!.rootNode)!;
        return [...missing.map((node) => `no ${node}`), ...extra.map((node) => `extra ${node}`)];
    };

    test('for applied types nested in parentheses', () => {
        for (const text of [
            'x :: (List(B(e))) => Int',
            'x :: (List(B(e)), Int) => Option(P(e))',
            'x :: (A(B(C(D(e)))), Int) => Int',
            'x :: (A(B(e))/C(D(e))) => Int',
        ])
            expect(wrongNodes(text)).toEqual([]);
    });

    test('over the corpus, by name, range and fields', () => {
        let compared = 0;
        const wrong: string[] = [];
        for (const file of corpus()) {
            if (!file.accepted) continue;
            const result = compareNodes(file.text, shipped.parse(file.text)!.rootNode)!;
            compared += result.compared;
            for (const node of [...result.missing, ...result.extra])
                wrong.push(`${file.path}: ${node}`);
        }
        expect(wrong).toEqual([]);
        expect(compared).toBeGreaterThan(20_000);
    });

    test('over the snippets and random texts, unless an action refused the first match', () => {
        expect(snippets.filter((text) => !refused(text)).flatMap(wrongNodes)).toEqual([]);
        const texts = sampleFiles(400, 23).filter((text) => !refused(text));
        const wrong = texts.filter((text) => wrongNodes(text).length > 0);
        expect(wrong.length).toBeLessThanOrEqual(texts.length / 500);
    });

    test('a tree with the wrong alternative is noticed', () => {
        // The tree of another text with the same ranges: `a.b` is not `a+b`, and `{x}` is no record.
        const tree = (text: string) => shipped.parse(text)!.rootNode;
        expect(compareNodes('a.b', tree('a.b'))!.extra).toEqual([]);
        expect(compareNodes('{x: 1}', tree('{xyz1}'))!.extra).toEqual(['block[0,6) items']);
        // The same name and range, but a field that only another alternative has.
        expect(compareNodes('!x.y', tree('!xyz'))!.extra).toEqual(['copy_expression[0,4) value']);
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
