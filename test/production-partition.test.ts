// Stage 5 of docs/plans/direct-layout-matching-plan.md: production parsing and action-free
// tooling read bounded ranges of the original source. Reporting partitions the complete input
// with the entry layout and passes item ranges on, over one document-local session; coloring
// shares splitting, aliases and coercion with the matcher. No path builds a projected tree.
import { expect, it } from 'bun:test';
import { ProjectionSession } from '../parser-generator/layout.ts';
import { LayoutSession } from '../parser-generator/layout-cursor.ts';
import { itemsOf, locOf, spanOf } from '../parser-generator/layout-shape.ts';
import { readSourceLayout } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { parseSource } from '../src/parse.ts';
import { highlightSource } from '../src/highlight.ts';
import { caughtEntry, checkedEntry } from '../src/entry-boundary.ts';
import { formatSource } from '../web/format-source.ts';
import { runSnapshot } from './fixtures.ts';

/** Run `work` where building any projected tree is an error. */
const withoutProjection = <T>(work: () => T): T => {
    const keys = ['project', 'intern', 'slice', 'listSlice'] as const;
    const proto = ProjectionSession.prototype as unknown as Record<string, unknown>;
    const saved = keys.map((key) => proto[key]);
    for (const key of keys)
        proto[key] = () => {
            throw new Error(`production must not call ProjectionSession.${key}`);
        };
    try {
        return work();
    } finally {
        keys.forEach((key, index) => (proto[key] = saved[index]));
    }
};

const program = [
    'fn double(x) { x + 1 }',
    'type T := Int',
    'const c = 2',
    'fn broken x y z',
    'impl T { fn g(x) { x } }',
    'double(c)',
].join('\n');

it('reports items from original ranges without building a projected tree', () => {
    const report = withoutProjection(() => parseSource(program));
    expect(report.items.map((item) => item.kind)).toEqual([
        'valid',
        'valid',
        'valid',
        'invalid',
        'valid',
        'valid',
    ]);
    // Item spans are the atoms' spans in the original source.
    const starts = program
        .split('\n')
        .map((_, i, all) => all.slice(0, i).join('\n').length + (i ? 1 : 0));
    for (const [index, start] of starts.entries())
        expect(report.items[index].span.start).toBe(start);
    expect(program.slice(report.items[0].span.start, report.items[0].span.end)).toBe(
        'fn double(x) { x + 1 }',
    );
    expect(report.diagnostics.length).toBeGreaterThan(0);
});

it('partitions complete input once, by the entry layout, into item ranges', () => {
    const root = readSourceLayout(program).root;
    const session = new LayoutSession();
    const entry = { layout: grammar.layoutForRule('File'), session };
    const items = itemsOf(entry, root);
    expect(items.length).toBe(6);
    // The items are ranges over the file's own sequence, not nodes of a regrouped file.
    for (const item of items) expect('owner' in item && item.owner === root).toBe(true);
    expect(items.map((item) => locOf(item))).toEqual(
        program.split('\n').map((_, i, all) => all.slice(0, i).join('\n').length + (i ? 1 : 0)),
    );
    // A one-atom file, an empty file and a file that is a lone `;` list are one item or none.
    expect(itemsOf(entry, readSourceLayout('x').root).length).toBe(1);
    expect(itemsOf(entry, readSourceLayout('').root)).toEqual([]);
    expect(itemsOf(entry, readSourceLayout('a; b').root).length).toBe(1);
    // Spans locate items without any node being made for them.
    expect(program.slice(spanOf(items[2]).loc, spanOf(items[2]).end)).toBe('const c = 2');
    const again = itemsOf(entry, root);
    expect(again.length).toBe(items.length);
});

it('reuses a document-local session and builds no grouping node or projection frame', () => {
    const counters: Record<string, number> = {};
    const holder = globalThis as { __laminarLayoutCounters?: Record<string, number> };
    holder.__laminarLayoutCounters = counters;
    try {
        const lines = Array.from({ length: 200 }, (_, i) => `fn f${i}(x) { x + ${i} }`).join('\n');
        const report = parseSource(lines);
        expect(report.items.every((item) => item.kind === 'valid')).toBe(true);
    } finally {
        delete holder.__laminarLayoutCounters;
    }
    expect(counters.groupingNodes).toBe(0);
    expect(counters.projectionFrames).toBe(0);
    // The whole file is classified once for its newline boundaries, not once per item.
    expect(counters.cacheMisses).toBeGreaterThan(0);
    expect(counters.cacheHits).toBeGreaterThan(0);
});

it('keeps the item limit, recoveries and per-item limits with partitioned ranges', () => {
    const many = Array.from({ length: 6 }, (_, i) => `const c${i} = ${i}`).join('\n');
    const limited = withoutProjection(() => parseSource(many, { maxItems: 3 }));
    expect(limited.complete).toBe(false);
    expect(limited.diagnostics.map((d) => d.code)).toContain('parse-limit');
    expect(limited.items.at(-1)).toMatchObject({ kind: 'invalid' });
    const stopped = parseSource(many, { grammarLimits: { maxSteps: 5 } });
    expect(stopped.complete).toBe(false);
    expect(stopped.diagnostics.every((d) => d.code === 'parse-limit')).toBe(true);
    // Damage between items stays visible.
    const damaged = parseSource('const a = 1\n)\nconst b = 2');
    expect(damaged.recoveries.length).toBeGreaterThan(0);
    expect(damaged.items.filter((item) => item.kind === 'valid').length).toBe(2);
});

it('colors, formats and adapts entries without a projected tree', () => {
    const source = 'fn double(x: Int): Int { x + 1 }\ntype T := Int\ndouble(2)';
    const colored = withoutProjection(() => highlightSource(source));
    expect(colored.grammarComplete).toBe(true);
    expect(colored.spans.some((span) => span.basis === 'grammar')).toBe(true);
    expect(withoutProjection(() => formatSource(source))).toBe(formatSource(source));
    const checked = withoutProjection(() => checkedEntry(source));
    expect(checked).toContain('try {CorpusReturned(double(2)');
    expect(withoutProjection(() => caughtEntry('fn f() { 1 }\nthrow(1)', 'Boom'))).toContain(
        'catch {Boom -> true',
    );
});

it('splits embedded IR fixtures from item ranges without a projected tree', () => {
    const source = '{\n    let x = 2\n    x\n}\n\n2\n\nir-> block{let *x0 = 2}{*x0}{}\n';
    const result = withoutProjection(() => runSnapshot(source, 'in-memory'));
    expect(result.text).toContain('ir->');
});
