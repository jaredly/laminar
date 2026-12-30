import { Locals } from '@/src/backend/imperative/locals.ts';
import { cSyntax, printStatements as printCStatements } from '@/src/backends/c/syntax.ts';
import { MemoryModuleHost } from '@/src/modules.ts';
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSource, compileSource, compileTs } from '../backend/checked-source.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { tsTypes } from '@/src/backends/ts/types.ts';
import { buildTsPackage } from '@/src/backends/ts/build.ts';
import { goTarget } from '@/src/backend/target.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { type SemanticType } from '@/src/frontend/elaborated.ts';
import { exampleSource } from './aggregate-fixtures.ts';

const dual = (source: string) => `${source}`;
const variable = (id: string): SemanticType => ({ tag: 'variable', id, rigid: false });
const row = (payload: SemanticType, rest?: SemanticType): SemanticType => ({
    tag: 'union',
    row: {
        tag: 'record',
        fields: [
            { name: 'Bad', type: { tag: 'tuple', items: [] } },
            { name: 'Good', type: { tag: 'tuple', items: [payload] } },
        ],
        ...(rest ? { rest } : {}),
    },
});

test('structural aliases are alpha-stable, parameterized and keep distinct nominal identities', () => {
    const types = tsTypes(false, [], new Set(['a', 'b', 'c', 'd']), { exportDeclarations: true });
    const first = types.type(row(variable('a'), variable('b')));
    const second = types.type(row(variable('c'), variable('d')));
    expect(first.split('<')[0]).toBe(second.split('<')[0]);
    expect(first).not.toBe(second);
    const declarations = types.declarations();
    expect(declarations).toContain('export type ErrorRow1<T,U>');
    expect(declarations).toContain('keyof U');
    expect(declarations).not.toContain('alias0');
    // Nominal identities are opaque even when two source modules use the same spelling.
    const nominal = (name: string): SemanticType => ({ tag: 'con', name, args: [] });
    const imported = ['@left@Box', '@right@Box'].map((name) => ({
        definition: `constructor/${name}/Box`,
        quantified: [],
        type: {
            tag: 'fn' as const,
            args: [],
            result: { tag: 'plain' as const, value: nominal(name) },
        },
    }));
    const named = tsTypes(false, imported);
    expect(named.type(row(nominal('@left@Box')))).not.toBe(named.type(row(nominal('@right@Box'))));
    expect(named.declarations().match(/type ErrorRow/g)?.length).toBe(2);
});

test('source error aliases survive both API and module checking and are reused in catch types', () => {
    const source = exampleSource('errors');
    for (const options of [
        {},
        { source: { id: '/project/errors.lm', path: '/project/errors.lm' } },
    ]) {
        const program = checkSource(source, options);
        expect(program.typeAliases?.some((a) => a.name === 'ParseError')).toBe(true);
        const code = lowerTs(program).code;
        expect(code).toContain('type ParseError =');
        expect(code).toContain('caughtValue<ParseError>');
        expect(code.match(/type ParseError =/g)?.length).toBe(1);
        expect(code).not.toMatch(/\(\(\)=>\{[^{}]*throw new LaminarThrow/);
    }
});

test('exported structural aliases remain usable through generated declarations', () => {
    const program = checkSource(dual('fn choose(x) {if x { Good(1) } else { Bad("no") }}'));
    const module = compileTs(program, { exports: [{ name: 'choose' }] });
    const build = buildTsPackage({
        packageName: '@laminar/rows',
        moduleSource: module.code,
        consumerSource:
            'import {choose, type ErrorRow1} from "@laminar/rows";\nconst result: ErrorRow1<{}> = choose<{}>(true);\nif(result.tag === "Good") {const value: number = result.items[0]; console.log(value);}',
    });
    try {
        expect(build.declaration).toContain('export type ErrorRow1<T>');
        expect(build.consumerRuns.map((r) => r.stdout)).toEqual(['1\n', '1\n']);
    } finally {
        build.cleanup();
    }
});

test('native modules retain short source names and singleton injections need no routing helper', () => {
    const source = exampleSource('errors');
    for (const target of [detectTarget('native'), goTarget('test')]) {
        const compiled = compileSource(source, {
            target,
            source: { id: '/project/errors.lm', path: '/project/errors.lm' },
        });
        expect(compiled.code).toMatch(/\bdigit\(/);
        expect(compiled.code).toMatch(/\bsession\(/);
        expect(compiled.code).not.toContain('_u40_');
        // Only one genuinely multi-case layout pair remains in this example. It divides by
        // literals only, so no `DivisionByZero` widens its error unions.
        const helpers = [
            ...compiled.code.matchAll(
                target.abi === 'go'
                    ? /^func convertError\d+\(/gm
                    : /^\w+ convert_error\d+\([^;]+\) \{/gm,
            ),
        ];
        expect(helpers.length).toBe(1);
        if (target.abi === 'go') expect(compiled.code).not.toMatch(/_, _ = raised/);
    }
});

test('Stage 5 retains the decomposed records and reduces types and routing independently', () => {
    const read = (stage: number) =>
        JSON.parse(readFileSync(join(import.meta.dir, `aggregate-stage${stage}.json`), 'utf8'));
    const before = read(4),
        after = read(5);
    const errors = (capture: typeof before) =>
        capture.metrics
            .find((m: { name: string }) => m.name === 'errors')
            .modes.find((m: { optimize: boolean }) => m.optimize).targets;
    for (const target of ['ts', 'go', 'native'])
        expect(errors(after)[target].bytes).toBeLessThan(errors(before)[target].bytes);
    expect(errors(after).ts.sections.types.bytes).toBeGreaterThan(0);
    for (const target of ['go', 'native'])
        expect(errors(after)[target].sections.errorConversions.declarations).toBeLessThan(
            errors(before)[target].sections.errorConversions.declarations,
        );
});

test('module display names disambiguate same-named imports, keywords and specializations', () => {
    const host = new MemoryModuleHost({
        '/app/left/Cell.lm': 'type Cell = Int\nimpl Cell {fn get(Cell.(x)) {x}}',
        '/app/right/Cell.lm': 'type Cell = Int\nimpl Cell {fn get(Cell.(x)) {x + 1}}',
    });
    const source =
        'import left/Cell as A\nimport right/Cell as B\nfn id(x) {x}\nfn func(range) {let range = range + 1\nrange}\n(A.get(A.(1)), B.get(B.(2)), id(3), id(true), func(4))';
    for (const target of [detectTarget('native'), goTarget('test')]) {
        const options = { target, source: { id: '/app/main.lm', path: '/app/main.lm' }, host };
        const result = compileSource(source, options);
        expect(compileSource(source, options).code).toBe(result.code);
        expect(result.code).toContain('Cell_u2e_get(');
        expect(result.code).toContain('Cell_u2e_get_2(');
        expect(result.code).toContain('id_int(');
        expect(result.code).toContain('id_bool(');
        expect(result.code).not.toMatch(/^(?:func |\w+ )_u40_\w*\(/m);
        if (target.abi === 'go') expect(result.code).toContain('func func_2(');
    }
});

test('empty-branch simplification preserves effectful condition order, once evaluation and traps', () => {
    const locals = new Locals(cSyntax);
    const body = locals.place([
        { kind: 'if', arms: [{ condition: 'observe()', body: [[], []] }, { body: ['effect();'] }] },
    ]);
    const source = printCStatements(body).join('\n');
    expect(source).toContain('if (!(observe()))');
    expect(source).not.toContain('else');
    const run = new Function('observe', 'effect', source);
    for (const value of [true, false]) {
        const events: string[] = [];
        run(
            () => {
                events.push('condition');
                return value;
            },
            () => events.push('effect'),
        );
        expect(events).toEqual(value ? ['condition'] : ['condition', 'effect']);
    }
    const events: string[] = [];
    expect(() =>
        run(
            () => {
                events.push('trap');
                throw new Error('trap');
            },
            () => events.push('effect'),
        ),
    ).toThrow('trap');
    expect(events).toEqual(['trap']);
});
