import { describe, expect, it } from 'bun:test';
import { checkSource, CompileError } from './backend/checked-source.ts';
import { analyzeUnit } from '../src/frontend.ts';
import { parseSource } from '../src/parse.ts';
import { prepareFile } from '../src/frontend/dependencies.ts';
import { MemoryModuleHost } from '../src/modules.ts';
import { highlightSource } from '../src/highlight.ts';
import { SourceRegistry } from '../src/sources.ts';
import { policyFor } from '../src/frontend/mode.ts';

const analyze = (text: string, options: { mode?: 'pure' | 'dual' } = {}) =>
    analyzeUnit(
        { id: 'test', path: 'test.lm', text },
        { sources: new SourceRegistry(), policy: policyFor(options.mode ?? 'pure') },
    );

function items(source: string) {
    const parsed = parseSource(source);
    expect(parsed.diagnostics).toEqual([]);
    return parsed.items.map((item) => {
        if (item.kind !== 'valid') throw Error('invalid item');
        return item.value;
    });
}
function diagnostics(source: string, mode: 'pure' | 'dual' = 'pure') {
    try {
        checkSource(source, { mode });
    } catch (error) {
        if (error instanceof CompileError) return error.diagnostics;
        throw error;
    }
    return [];
}

describe('opaque declaration syntax and metadata', () => {
    it('parses scalar, parameterized and linear opaque declarations', () => {
        for (const [source, flags] of [
            ['type opaque Token := String', { opaque: true }],
            ['type opaque Box(a) := {value: a}', { opaque: true, args: [{ text: 'a' }] }],
            ['type linear opaque Resource := Int', { opaque: true, linear: true }],
            [
                'type linear opaque Resource(a) := [Value(a)]',
                { opaque: true, linear: true, args: [{ text: 'a' }] },
            ],
        ] as const) {
            expect(items(source)[0]).toMatchObject({ type: 'nominal', ...flags });
            expect(diagnostics(source, 'dual')).toEqual([]);
        }
    });
    it('preserves ordinary identifiers and transparent declarations', () => {
        expect(diagnostics('fn opaque(derive) { derive }\nopaque(1)')).toEqual([]);
        expect(diagnostics('type opaque = Int\nfn derive(x: opaque) { x }')).toEqual([]);
        const nodes = items('type Plain := Int\ntype linear Resource := Int');
        expect(nodes[0]).not.toHaveProperty('opaque');
        expect(nodes[1]).toMatchObject({ linear: true });
        expect(nodes[1]).not.toHaveProperty('opaque');
    });
    it('refuses aliases and reversed modifiers with targeted diagnostics', () => {
        for (const source of [
            'type opaque T = Int',
            'type opaque T(a) = a',
            'type linear opaque T = Int',
        ])
            expect(diagnostics(source, 'dual').map((d) => d.code)).toEqual(['opaque-alias']);
        expect(parseSource('type opaque linear T := Int').diagnostics[0]?.message).toContain(
            'linear opaque',
        );
        expect(diagnostics('type linear opaque T := Int')[0]?.code).toBe('dual-only');
    });
    it('attaches derive to its resolved nested target and retains its item location', () => {
        const source = `impl Outer {
    derive eq
    impl Inner { derive eq }
    type opaque Inner(a) := [Next(Inner(a)), End(a)]
}
type opaque Outer := Int
impl Peer { derive eq }
type opaque Peer := [Next(Outer)]`;
        const prepared = prepareFile(items(source));
        expect(prepared.errors).toEqual([]);
        const nested = prepared.items.find(
            ({ item }) => item.type === 'nominal' && item.name.text === 'Outer.Inner',
        )!.item;
        expect(nested).toMatchObject({
            opaque: true,
            deriveEq: { loc: source.indexOf('derive eq', source.indexOf('impl Inner')) },
        });
        expect(
            prepared.items.some(({ item }) => (item as { type: string }).type === 'derive'),
        ).toBe(false);
        expect(prepared.names.members.size).toBe(0);
        const checked = analyze(source);
        expect(checked.interface.types.get('Outer.Inner')).toMatchObject({
            kind: 'nominal',
            opaque: true,
            deriveEq: { loc: source.indexOf('derive eq', source.indexOf('impl Inner')) },
        });
        expect(checked.nominalTypes.find((t) => t.name === 'Outer.Inner')).toMatchObject({
            opaque: true,
            deriveEq: { loc: source.indexOf('derive eq', source.indexOf('impl Inner')) },
        });
    });
    it('retains flags for recursive groups and unused empty opaque types', () => {
        const source =
            'type opaque A := [Next(B)]\ntype opaque B := [Next(A)]\nimpl B { derive eq }\nimpl A { derive eq }\ntype linear opaque Empty := []';
        const checked = analyze(source, { mode: 'dual' });
        expect(checked.nominalTypes.filter((t) => t.opaque)).toHaveLength(3);
        for (const name of ['A', 'B']) {
            expect(checked.interface.types.get(name)).toMatchObject({
                opaque: true,
                deriveEq: { loc: source.indexOf('derive eq', source.indexOf(`impl ${name}`)) },
            });
        }
        expect(checked.nominalTypes.find((t) => t.name === 'Empty')).toMatchObject({
            opaque: true,
            linear: true,
            cases: [],
        });
    });
    it('rejects unknown, duplicate, transparent and misplaced derives', () => {
        for (const source of [
            'type opaque T := Int\nimpl T { derive show }',
            'type opaque T := Int\nimpl T {\nderive eq\nderive eq\n}',
            'type T := Int\nimpl T { derive eq }',
            'derive eq',
        ])
            expect(diagnostics(source).map((d) => d.code)).toEqual(['invalid-derive']);
        expect(diagnostics('type T = Int\nimpl T { derive eq }')[0]?.code).toBe('impl-alias');
        const source = 'type opaque T := Int\nimpl T {\nderive eq\nderive eq\n}';
        const [error] = diagnostics(source);
        expect(error?.primary?.span.start).toBe(source.lastIndexOf('derive eq'));
        expect(error?.related[0]?.span.start).toBe(source.indexOf('derive eq'));
        expect(parseSource('fn f() { derive eq }').diagnostics.length).toBeGreaterThan(0);
    });
    it('validates backing comparability at the derive item', () => {
        expect(
            diagnostics('type opaque Callback := () ={![]}> Int\nimpl Callback { derive eq }').map(
                (d) => d.code,
            ),
        ).toEqual(['impossible-derive']);
    });
    it('preserves opaque and derive metadata through module identity renaming and linking', () => {
        const source = 'import ./Token as T\n1';
        const program = checkSource(source, {
            source: { id: '/app/main.lm', path: '/app/main.lm' },
            sourceRoot: '/app',
            host: new MemoryModuleHost({
                '/app/Token.lm': 'impl Token { derive eq }\ntype opaque Token := []',
            }),
        });
        expect(program.nominalTypes?.filter((t) => t.opaque)).toHaveLength(1);
        expect(program.nominalTypes?.find((t) => t.opaque)).toMatchObject({
            parameters: 0,
            cases: [],
            deriveEq: { loc: 13 },
        });
    });
    it('highlights contextual modifiers and derive items while keeping identifiers usable', () => {
        const source = 'type linear opaque T(a) := [Value(a)]\nimpl T { derive eq }';
        const found = highlightSource(source);
        expect(found.grammarComplete).toBe(true);
        const roles = found.spans.map((s) => [source.slice(s.start, s.end), s.role]);
        for (const word of ['opaque', 'derive', 'eq'])
            expect(roles).toContainEqual([word, 'keyword']);
        const names = 'fn opaque(derive) { derive }';
        expect(
            highlightSource(names)
                .spans.filter((s) => s.role === 'keyword')
                .map((s) => names.slice(s.start, s.end)),
        ).toEqual(['fn']);
    });
});
