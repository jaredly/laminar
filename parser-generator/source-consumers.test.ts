// Stage 4 of docs/plans/direct-layout-matching-plan.md: the consumers that used to read grouped
// trees (raw captures, grammar generation, trace evidence, debugging output, builders) read
// source sequences, ranges and evidence by range instead. Each test is for one such consumer.
import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { grammar as self } from './self-lexer.ts';
import {
    Grammar,
    LayoutDeclarationError,
    b,
    list,
    lit,
    option,
    type File,
    type FileItem,
    type Node,
    type RawRule,
} from './grammar-lexer.ts';
import { compact, dsl, grammarConfig, readFile, readSourceLayout, stringify } from './lexer.ts';
import { toFile, toSyntax } from './toFile.ts';
import { findDeepest, showDeepest, showFull } from './debugFailures.ts';
import { sequenceRange } from './layout-cursor.ts';
import { ProjectionSession, compileLayout } from './layout.ts';
import { evidenceKey, TraceEvidence } from './trace-evidence.ts';

const sequence = (node: Node) => {
    if (node.type !== 'sequence') throw new Error(`expected a sequence, found ${node.type}`);
    return node;
};
const parseGrammar = (text: string): File => {
    const result = self.parseSource<File>('File', readSourceLayout(text, grammarConfig).root);
    if (result.type !== 'success') throw new Error(result.failure.reason);
    return result.value;
};

// -- raw captures and grammar generation --------------------------------------------------------

const grammarText = `
@config {
    reserved: [a]
}
Thing:{name: string} {
    [" " "a" ...rest:*any] -> ({rest})
}
function twice(x: number, y?: number): number { return x + (y ?? 0); }
const limit = {a: 1, b: [2, 3]}
import {readFileSync} from "fs"
`;

it('captures raw code, imports and annotations as source nodes, not grouped trees', () => {
    const items = parseGrammar(grammarText);
    const raw = items.filter((item) => ['function', 'const', 'import'].includes(item.type));
    expect(raw.map((item) => item.type)).toEqual(['function', 'const', 'import']);
    for (const item of raw as Extract<FileItem, { rest: Node }>[]) {
        // The rest of the line is a shallow slice of the file's sequence, with no `list` of a
        // layout kind anywhere at its top.
        expect(item.rest.type).toBe('sequence');
        expect(JSON.stringify(compact(item.rest))).not.toMatch(/\["[ :\n]"|\[""/);
    }
    const rule = items.find((item) => item.type === 'rule') as { type: 'rule'; rule: RawRule };
    // An annotation that is one atom is that atom.
    expect(rule.rule.name.ann?.type).toBe('wrapper');
    expect(stringify(rule.rule.name.ann!)).toBe('{name: string}');
    const generated = toFile(items, { lib: './lib.ts', types: './types.ts' });
    expect(generated).toContain('function twice(x: number, y?: number): number {');
    expect(generated).toContain('const limit = {a: 1, b: [2, 3]}');
    expect(generated).toContain('import {readFileSync} from "fs"');
    expect(generated).toContain('node:Node}): {name: string} => ({rest})');
});

it('generates the same grammar from source sequences as from the legacy grouped reader', () => {
    for (const path of [
        'parser-generator/self.cst',
        'src/frontend/laminar.cst',
        'src/ir.cst',
        'src/value-passing/ir.cst',
    ]) {
        const text = readFileSync(path, 'utf-8');
        const direct = parseGrammar(text);
        const legacy = self.parse<File>('File', readFile(text, grammarConfig).node);
        if (legacy.type !== 'success') throw new Error(`${path}: ${legacy.failure.reason}`);
        const config = { lib: './lib.ts', types: './types.ts' };
        expect(toFile(direct, config)).toBe(toFile(legacy.value, config));
        // Deterministic: a second generation of the same text is byte for byte the same.
        expect(toFile(parseGrammar(text), config)).toBe(toFile(direct, config));
    }
});

it('accepts a grammar file of a single line', () => {
    const items = parseGrammar('A { "a" -> 1 }');
    expect(items.map((item) => item.type)).toEqual(['rule']);
    expect(parseGrammar('function f(x: number) { return x }').map((item) => item.type)).toEqual([
        'function',
    ]);
});

it('reports a malformed layout declaration at the span of its captured slice', () => {
    const text = '@layout bad = "\\n" < ":" < ()\nA { "a" }';
    expect(() => parseGrammar(text)).toThrow(LayoutDeclarationError);
    try {
        parseGrammar(text);
    } catch (error) {
        expect(error).toBeInstanceOf(LayoutDeclarationError);
        const at = error as LayoutDeclarationError;
        // The bad level is the empty alias group, found where it is written.
        expect(text.slice(at.loc, at.end)).toBe('()');
    }
});

// -- debugging output --------------------------------------------------------------------------

it('describes failing source slices as ranges of atoms, bounded in size', () => {
    const g = new Grammar();
    g.add('Sum', [option(list(' ', b('a', 'id'), lit('+'), b('b', 'id')), () => 0)]);
    const large = readSourceLayout(Array.from({ length: 400 }, () => 'x').join(' + ') + ' +').root;
    const result = g.parseSource('Sum', large);
    if (result.type !== 'failure') throw new Error('expected a failure');
    const deepest = findDeepest(result.failure);
    const shown = showDeepest(deepest!, g, '', (loc) => String(loc));
    // A slice is described as it is written (atoms and the class of each gap), not as a
    // grouping of its parts, and one as large as a file is cut short, not described in full.
    expect(shown).toContain('node: ["seq","x"," ","+"');
    expect(shown).toContain('"…"');
    expect(shown.length).toBeLessThan(1500);
    expect(showFull(result.failure, g, '', (loc) => String(loc)).length).toBeLessThan(5000);
    expect(JSON.stringify(compact(large, false, { left: 5 }))).toBe(
        '["seq","x"," ","+"," ","x"," ","+","…"]',
    );
    expect(JSON.stringify(compact(large))).not.toContain('…');
});

// -- builders ----------------------------------------------------------------------------------

it('builds source sequences that read, print and match like the reader makes them', () => {
    const built = dsl.seq('a', [':', 'b'], [' ', 'c']);
    expect(stringify(built)).toBe('a: b c');
    expect(compact(built)).toEqual(compact(readSourceLayout('a: b c').root));
    const g = new Grammar();
    g.add('Line', [
        option(
            list(' ', list(':', b('name', 'id'), b('value', 'id')), b('then', 'id')),
            ({ name, value, then }: any) => [name.text, value.text, then.text],
        ),
    ]);
    const match = (node: Node) => {
        const result = g.parseSource<string[]>('Line', node);
        return result.type === 'success' ? result.value : result.failure.reason;
    };
    expect(match(built)).toEqual(['a', 'b', 'c']);
    expect(match(readSourceLayout('a: b c').root)).toEqual(['a', 'b', 'c']);
    // Layout classes are decided by the gaps, as for source: the grouped form is only adapted.
    expect(match(dsl.list(' ', [dsl.list(':', ['a', 'b']), 'c']))).toEqual(['a', 'b', 'c']);
    expect(match(dsl.seq('a', [' ', 'b'], [':', 'c']))).not.toEqual(['a', 'b', 'c']);
    // Nothing is a gap when there is one atom, and a wrapper owns its contents directly.
    expect(stringify(dsl.w('(', dsl.seq('a', [' ', 'b'])))).toBe('(a b)');
    expect(sequence(dsl.seq('x')).tail).toEqual([]);
});

// -- trace evidence ----------------------------------------------------------------------------

it('records evidence by source range and layout, with no projected nodes', () => {
    const g = new Grammar({ defaultLayout: 'statement' }, { statement: ['\n', ' ', ':'] });
    g.add('Pair', [option(list(' ', lit('let'), b('name', 'id')), () => 1)]);
    g.add('Item', [option(b('pair', 'Pair'), () => 1)]);
    const root = sequence(readSourceLayout('let x\nlet y z').root);
    const first = sequenceRange(root, 0, 2);
    const second = sequenceRange(root, 2, 5);
    const project = ProjectionSession.prototype.project;
    ProjectionSession.prototype.project = () => {
        throw new Error('tracing must not project');
    };
    try {
        const layout = g.layoutForRule('Item');
        const accepted = g.traceInput('Item', first);
        expect(accepted.layout).toBe(layout);
        expect(accepted.evidence.matched(first, layout)).toBe(true);
        const refused = g.traceInput('Item', second);
        expect(refused.evidence.matched(second, layout)).toBe(false);
        expect(refused.evidence.refused(second, layout)?.has('Pair')).toBe(true);
        // Another range, or the same range under another layout, has no evidence.
        expect(refused.evidence.refused(first, layout)).toBeUndefined();
        expect(refused.evidence.refused(second, compileLayout([':', ' ', '\n']))).toBeUndefined();
    } finally {
        ProjectionSession.prototype.project = project;
    }
});

it('gives a fixed list of one entry, or standing alone among atoms, the identity of its entry', () => {
    const root = sequence(readSourceLayout('a b\nc, d\ne;').root);
    const lines = root.tail.map(({ atom }) => atom).concat(root.head);
    const fixed = lines.filter((atom) => atom.type === 'list');
    // `c, d` is a list of two entries standing for its line; `e;` has one entry, which is the line.
    expect(fixed.map((atom) => (atom.type === 'list' ? atom.kind : ''))).toEqual([',', ';']);
    const [pair, one] = fixed;
    const at = (atom: Node) => root.tail.findIndex((tail) => tail.atom === atom) + 1;
    expect(evidenceKey(sequenceRange(root, at(pair), at(pair) + 1))).toEqual({
        owner: pair,
        key: '',
    });
    const entry = (one as Extract<Node, { type: 'list' }>).children[0];
    expect(evidenceKey(sequenceRange(root, at(one), at(one) + 1))).toEqual(
        evidenceKey(sequenceRange(sequence(entry))),
    );
    const evidence = new TraceEvidence();
    const layout = compileLayout(['\n', ' ', ':']);
    evidence.record('refused', sequenceRange(root, at(pair), at(pair) + 1), layout, 'Line');
    expect(evidence.refused(pair, layout)?.has('Line')).toBe(true);
});
