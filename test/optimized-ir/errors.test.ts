import { expect, test } from 'bun:test';
import { checkSource, compileSource } from '../backend/checked-source.ts';
import { prepareProgram } from '../../src/optimized-ir/optimize.ts';
import {
    composeErrorMappings,
    errorRowMapping,
    forwardingErrorRoutes,
} from '../../src/optimized-ir/errors.ts';
import { verifyOptimizedProgram } from '../../src/optimized-ir/verify.ts';
import { graphNodes } from '../../src/optimized-ir/walk.ts';
import { concreteBlocks, type ConcreteBlock } from '../../src/concrete-ir/concrete-ir.ts';
import { verifyConcreteProgram } from '../../src/concrete-ir/verify-concrete.ts';
import { lowerTs } from '../../src/backends/ts/lower.ts';
import { compileTsJavaScript } from '../../src/backends/ts/javascript.ts';
import { goTarget } from '../../src/backend/target.ts';
import { detectTarget } from '../../src/backend/host.ts';
import { buildAndRun } from '../../src/backends/c/build.ts';
import { buildAndRunGo } from '../../src/backends/go/build.ts';
import { executionEnabled } from '../backend/backends.ts';
import { exampleSource } from './aggregate-fixtures.ts';
import { observe } from './observations.ts';

const freeze = <T extends object>(value: T) => {
    graphNodes(value).reverse().forEach(Object.freeze);
    return value;
};

test('checked-edge summaries preserve contracts, partial handlers, callback rows and deferred cleanup', () => {
    const original = checkSource(exampleSource('errors'));
    const before = JSON.stringify(original),
        p = prepareProgram(original);
    const digits = p.body.units.find((u) => u.id.endsWith('/digits'))!.functions[0]!;
    const edges = p.facts.checked.edges.filter(
        (e) =>
            e.instruction.origin === digits.body.origin || e.possible.cases.includes('NotADigit'),
    );
    expect(edges.length).toBeGreaterThan(0);
    expect(
        p.facts.checked.edges.some(
            (e) =>
                e.cleanup.some(
                    (c) => c.observation === 'discard' && c.release === 'elide-observation',
                ) && !e.release.length,
        ),
    ).toBe(true);
    expect(
        p.facts.checked.handlers.some(
            (h) =>
                h.caught.cases.includes('Empty') &&
                h.residual.cases.includes('NotADigit') &&
                !h.residual.cases.includes('Empty'),
        ),
    ).toBe(true);
    const twice = p.body.units.find((u) => u.id.endsWith('/twice'))!;
    const callback = p.facts.checked.edges.filter(
        (e) => 'out' in e.instruction && e.instruction.out.id.startsWith(twice.id + '/'),
    );
    expect(callback.filter((e) => e.possible.open)).toHaveLength(2);
    expect(
        p.facts.checked.summaries.some(
            (s) => s.root !== digits.body && !s.possible.cases.length && !s.possible.open,
        ),
    ).toBe(true);
    expect(
        p.facts.checked.edges.some(
            (e) => e.release.some((s) => s.kind === 'release') && e.cleanupErrors === 'unknown',
        ),
    ).toBe(true);
    expect(p.body.units.map((u) => u.signature)).toEqual(original.units.map((u) => u.signature));
    expect(JSON.stringify(original)).toBe(before);
    expect(observe(p.body)).toEqual(observe(original));
});

test('release no-op discards do not allocate catch/pending wrappers or forwarding values', () => {
    const p = checkSource(exampleSource('errors'));
    const release = lowerTs(p).code,
        debug = lowerTs(p, { debug: true }).code;
    expect(release).not.toContain('rt.dispose(');
    expect(debug).toContain('rt.dispose(');
    const digits = release.slice(
        release.indexOf('function digits('),
        release.indexOf('function _kw_number('),
    );
    expect(digits).not.toContain('catch(');
    expect(digits).not.toContain('pending');
    expect(release).toContain('caughtValue'); // source handlers still execute
    expect(lowerTs(p, { optimization: { optimize: false } }).code).toContain('rt.dispose(');
});

test('semantic row composition cancels injections and residuals while preserving physical tag remaps', () => {
    const a = errorRowMapping(['Z'], ['A', 'Z']);
    const b = errorRowMapping(['A', 'Z'], ['Z'], true);
    expect(composeErrorMappings(a, b)).toEqual(errorRowMapping(['Z'], ['Z']));
    expect(errorRowMapping(['Z'], ['A', 'Z']).cases).toEqual([{ name: 'Z', from: 0, to: 1 }]);
    expect(composeErrorMappings(a, errorRowMapping(['Z', 'A'], ['Z']))).toMatchObject({
        kind: 'unknown',
    });
    expect(errorRowMapping(['Missing'], ['A']).kind).toBe('unknown');
});

test('forwarding proof preserves payloads and rejects effectful handlers and forged facts', () => {
    const p = prepareProgram(
        checkSource(
            '// laminar: dual\ntype E = [A, B(Int)]\nfail :: () ={E}> mut Int\nfn fail() {throw B(7)}\ntry {try {fail()} catch {A() -> 0}} catch {B(n) -> n}',
        ),
    );
    const h = p.facts.checked.handlers.find((h) => h.caught.cases.includes('B'))!;
    expect(h.forwarding.map((r) => r.name)).toEqual(['B']);
    expect(h.forwarding[0]!.mapping.kind).toBe('identity');
    const bad = structuredClone(h.instruction.handler);
    bad.instructions.unshift({
        op: 'constant',
        origin: bad.origin,
        out: { id: 'extra', type: { tag: 'plain', value: { tag: 'tuple', items: [] } } },
        value: null,
    });
    expect(forwardingErrorRoutes(bad, h.instruction.caught.id, [{ name: 'B', arity: 1 }])).toEqual(
        [],
    );
    const forged = freeze({
        ...p,
        facts: { ...p.facts, checked: { ...p.facts.checked, edges: [] } },
    });
    expect(() => verifyOptimizedProgram(forged)).toThrow('checked-error');
});

const routingSamples = [
    {
        name: 'narrow residual crosses two handlers',
        source: '// laminar: dual\ntype E = [A, Z(Int)]\nfail :: () ={E}> mut Int\nfn fail() {throw Z(7)}\ntry {try {if false then fail() else throw Z(7)} catch {A() -> 0}} catch {Z(n) -> n}',
        result: 7,
    },
    {
        name: 'partial catch handles its selected case',
        source: '// laminar: dual\ntype E = [A, Z(Int)]\nfail :: () ={E}> mut Int\nfn fail() {throw A()}\ntry {try {fail()} catch {A() -> 4}} catch {Z(n) -> n}',
        result: 4,
    },
    {
        name: 'payload survives tag injection and residual remapping',
        source: '// laminar: dual\ntype E = [A, Z(String)]\nfail :: () ={E}> mut String\nfn fail() {throw Z("payload")}\ntry {try {if false then fail() else throw Z("payload")} catch {A() -> "a"}} catch {Z(n) -> n}',
        result: 'payload',
    },
    {
        name: 'actual source handler remains observable',
        source: '{let n = 0\nlet x = try {try {throw Z(7)} catch {Z(v) -> {n := 9\nthrow Z(v)}}} catch {Z(v) -> v}\n(x,n)}',
        result: [7, 9],
    },
];
for (const sample of routingSamples)
    test(
        sample.name,
        async () => {
            const p = checkSource(sample.source);
            expect(observe(prepareProgram(p).body)).toEqual(observe(p));
            for (const optimize of [false, true]) {
                for (const debug of [false, true])
                    expect(
                        compileTsJavaScript(p, { debug, optimization: { optimize } }).program.main(
                            {},
                        ),
                    ).toEqual(sample.result);
                for (const backend of ['native', 'go'] as const) {
                    if (!executionEnabled(backend)) continue;
                    const target =
                        backend === 'native' ? detectTarget('native') : goTarget('baseline');
                    const { code } = compileSource(sample.source, {
                        target,
                        optimization: { optimize },
                    });
                    const options = {
                        target,
                        compiler: backend === 'native' ? 'clang' : 'go',
                        expected: [sample.result],
                        ...(backend === 'native' ? { sanitize: true } : {}),
                    };
                    const result =
                        backend === 'native'
                            ? await buildAndRun(code, options)
                            : await buildAndRunGo(code, options);
                    expect(result).toEqual([sample.result]);
                }
            }
        },
        90_000,
    );

test('concrete forwarding permissions are recomputed after union erasure and reject forgery', () => {
    const p = compileSource(routingSamples[0]!.source, { target: goTarget('baseline') }).concrete;
    const walk = (b: ConcreteBlock): ConcreteBlock['instructions'] =>
        b.instructions.flatMap((i) => [i, ...concreteBlocks(i).flatMap(walk)]);
    const all = p.code.flatMap((c) => walk(c.body));
    expect(all.some((i) => i.op === 'try' && i.forwarding.length)).toBe(true);
    const forged = structuredClone(p);
    const i = forged.code
        .flatMap((c) => walk(c.body))
        .find((i) => i.op === 'try' && i.forwarding.length)!;
    if (i.op !== 'try') throw Error('missing routing witness');
    i.forwarding = [];
    expect(() => verifyConcreteProgram(forged)).toThrow('forwarding permission');
});
