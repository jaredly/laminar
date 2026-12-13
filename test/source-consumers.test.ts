// Stage 4 of docs/plans/direct-layout-matching-plan.md: the compiler's own consumers of source
// nodes read sequences, ranges and trace evidence directly. One group of tests per consumer
// that used to depend on a grouped (projected) tree.
import { expect, it } from 'bun:test';
import type { IfPart } from '../src/frontend/ast.ts';
import { Failed } from '../src/frontend/recovery.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { syntaxDiagnostic, syntaxDiagnostics } from '../src/frontend/syntax-errors.ts';
import { parseSource } from '../src/parse.ts';
import { ProjectionSession } from '../parser-generator/layout.ts';
import { bounded, sequenceRange } from '../parser-generator/layout-cursor.ts';
import {
    readLines,
    readSourceLayout,
    readSourceLayoutTolerant,
    type Node,
} from '../parser-generator/lexer.ts';
import { formatSource } from '../web/format-source.ts';

const sequence = (source: string) => {
    const root = readSourceLayout(source).root;
    if (root.type !== 'sequence') throw new Error(`expected a sequence for ${source}`);
    return root;
};

/** Run `work` where building a projected tree is an error. */
const withoutProjection = <T>(work: () => T): T => {
    const project = ProjectionSession.prototype.project;
    ProjectionSession.prototype.project = () => {
        throw new Error('this consumer must not project a grouped tree');
    };
    try {
        return work();
    } finally {
        ProjectionSession.prototype.project = project;
    }
};

// -- `braced` on an `if` part: an explicit capture, not a look at the node's shape ------------

const ifPart = (source: string): IfPart => {
    // `**IfPart` hands each operand over as a one-item range, which is what is matched here.
    const root = sequence(source);
    const result = grammar.parseInput<IfPart>('IfPart', bounded(sequenceRange(root), ''));
    if (result.type !== 'success') throw new Error(`${source}: ${result.failure.reason}`);
    return result.value;
};

it('marks a lone brace block as braced, and nothing else', () => {
    for (const braced of ['{ 1 }', '{a: 1}', '{}', '{ let y = 1\n y }', '{ 1\n 2 }'])
        expect(ifPart(braced)).toMatchObject({ kind: 'value', braced: true });
    for (const plain of ['x', '({ 1 })', '[ 1 ]', '{ 1 }.x', 'f({ 1 })', '"{"', '(x)'])
        expect(ifPart(plain)).toMatchObject({ kind: 'value', braced: false });
});

it('takes braced blocks as the branches of an `if` without `then`', () => {
    const items = (source: string) => parseSource(source).items.map((item) => item.kind);
    expect(items('fn f(c) { if c { 1 } else { 2 } }')).toEqual(['valid']);
    expect(items('fn f(c) { if c {} else {} }')).toEqual(['valid']);
    expect(items('fn f(c) { if c then 1 else 2 }')).toEqual(['valid']);
    // Wrapped, adjoined or spread over several atoms, a `{ }` is not a block of its own.
    for (const source of [
        'fn f(c) { if c ({ 1 }) else { 2 } }',
        'fn f(c) { if c { 1 }.x else { 2 } }',
    ])
        expect(parseSource(source).diagnostics.map((d) => d.message)).toEqual([
            '`if` needs `then`, or a `{...}` block after its condition',
        ]);
});

// -- diagnostics read the source's ranges and the trace's evidence -----------------------------

const messages = (source: string) => {
    const root = sequence(source);
    return withoutProjection(() => syntaxDiagnostic(sequenceRange(root)).message);
};

it('explains an item from its source range without building grouped nodes', () => {
    expect(messages('impl S(a) { fn f() { 1 } }')).toBe(
        'an `impl` names its type without parameters',
    );
    expect(messages('fn f(x) { match x { a => 1 } }')).toBe('a `match` arm uses `->`');
    expect(messages('let x')).toBe('expected `=` after the pattern of this `let`');
    expect(messages('fn f(x) { var y = 1 }')).toBe('Laminar has no `var`');
    expect(messages('const x: Int = 1')).toBe(
        'the type of a constant is written as a signature on the line before',
    );
    expect(messages('type T := [a, B]')).toBe(
        'the name of a constructor starts with a capital letter',
    );
});

it('finds the arms of a match that are wrong one by one', () => {
    const source = 'fn f(x) { match x { 1 -> 2\n 2 3\n 4 => 5 } }';
    const root = sequence(source);
    const found = withoutProjection(() => syntaxDiagnostics(sequenceRange(root)));
    expect(found.map((d) => d.message)).toEqual([
        'expected `->` after the pattern of this arm',
        'a `match` arm uses `->`',
    ]);
    expect(found.map((d) => source.slice(d.primary!.span.start, d.primary!.span.end))).toEqual([
        '3',
        '=>',
    ]);
});

it('explains a `;` island among the atoms of a source sequence, as the item it is', () => {
    // The `;` makes one line a fixed list, which stands among the atoms of the file.
    const source = 'fn f() { 1 }\ntype X ;:= {a: Int}\nfn use(x: X) { x }';
    const root = sequence(source);
    const island = root.tail.findIndex(({ atom }) => atom.type === 'list') + 1;
    expect(island).toBeGreaterThan(0);
    const diagnostic = withoutProjection(() =>
        syntaxDiagnostic(sequenceRange(root, island, island + 1)),
    );
    expect(diagnostic.message).toBe('items go on lines of their own, with no `;`');
    // It points just after the first item, where the `;` is written.
    expect(diagnostic.primary!.span.start).toBe(source.indexOf('type X') + 'type X'.length);
    // The report reaches the same diagnostic for the whole file.
    const report = parseSource(source);
    expect(report.diagnostics.map((d) => d.message)).toEqual([diagnostic.message]);
});

it('explains a grouped legacy node and the source range it stands for alike', () => {
    for (const source of ['let x', 'fn f(x) { match x { a => 1 } }', 'fn f() { if c 1 else 2 }']) {
        const legacy = syntaxDiagnostic(readLines(source).nodes[0] as Node);
        expect(legacy.message).toBe(messages(source));
        expect(legacy.primary).toEqual(
            withoutProjection(() => syntaxDiagnostic(sequenceRange(sequence(source)))).primary,
        );
    }
});

// -- recovery reads words and `::` from the sequence ----------------------------------------------

it('poisons the names an unparsed item would have defined, from its written atoms', () => {
    const poisoned = (source: string) => {
        const failed = new Failed();
        failed.addUnparsed(readSourceLayoutTolerant(source).root);
        return [[...failed.values.keys()], [...failed.types.keys()]];
    };
    expect(poisoned('fn foo(x')).toEqual([['foo'], []]);
    expect(poisoned('let mut y = (')).toEqual([['y'], []]);
    expect(poisoned('type linear T := [A, B(')).toEqual([[], ['T', 'A', 'B']]);
    // A signature that does not parse takes its function with it.
    expect(poisoned('foo :: Int =>')).toEqual([['foo'], []]);
    expect(poisoned('foo bar baz')).toEqual([[], []]);
});

// -- the formatter walks source nodes ---------------------------------------------------------------

it('prints redundant commas and semicolons as the normalized list', () => {
    expect(formatSource('f([a,,b,])')).toBe(formatSource('f([a,b])'));
    expect(formatSource('f([a,,b,])')).toBe('f([a, b])\n');
    expect(formatSource('{,x}')).toBe(formatSource('{x}'));
    expect(formatSource('f(a,,b)\ng(c,)')).toBe('f(a, b)\ng(c)\n');
    expect(formatSource('fn f() { 1;; 2 }')).toBe(formatSource('fn f() { 1; 2 }'));
    const once = formatSource('let x = [a,,b,]');
    expect(formatSource(once)).toBe(once);
});

it('formats without projecting, keeping comments and refusing broken input', () => {
    withoutProjection(() => {
        expect(formatSource('fn  id(x)   {x}\n id(  2 )')).toBe('fn id(x) {x}\nid(2)\n');
        expect(formatSource('a: b c // note\n/* x */ d')).toBe('a: b c\n// note\n/* x */ d\n');
        expect(() => formatSource('fn f(x) {')).toThrow();
    });
});
