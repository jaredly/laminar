import { expect, test } from 'bun:test';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { computedAliases } from '../backend/computed-alias-samples.ts';
import { lensResultSamples } from '../backend/lens-result-samples.ts';
import { aggregateResultSamples } from '../backend/aggregate-result-samples.ts';
import { backendCorpus } from '../backend/corpus.ts';
import { stringSamples } from '../backend/string-samples.ts';
import { phase2Coverage } from './phase2-coverage.ts';
import { buildTs } from '@/src/backends/ts/build.ts';
const canonical = (v: unknown): unknown => {
    if (typeof v === 'bigint') return Number(v);
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if ('bigint' in o) return Number(o.bigint);
        if (o.kind === 'variant') return { tag: o.name, items: canonical(o.items) };
        return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, canonical(x)]));
    }
    return v;
};
test('Phase 2 named gates: strict batch and evaluator agreement in both Int modes and runtimes', () => {
    const entries = [];
    const output = new Map<string, string>();
    for (const [family, samples] of Object.entries({
        computedAliases,
        lensResultSamples,
        aggregateResultSamples,
        corpus: backendCorpus.filter(
            (s) =>
                s.name in phase2Coverage.corpus.deferred ||
                (phase2Coverage.corpus.claimed as readonly string[]).includes(s.name),
        ),
        string: stringSamples.filter(
            (s) =>
                s.name in phase2Coverage.string.deferred ||
                (phase2Coverage.string.claimed as readonly string[]).includes(s.name),
        ),
    })) {
        const coverage = phase2Coverage[family as keyof typeof phase2Coverage];
        expect([...coverage.claimed, ...Object.keys(coverage.deferred)].sort()).toEqual(
            samples.map((s) => s.name).sort(),
        );
        for (const sample of samples) {
            const p = checkSource(checkedEntry(sample.source));
            if (!(coverage.claimed as readonly string[]).includes(sample.name)) {
                expect(() => compileTs(p)).toThrow();
                continue;
            }
            let stdout = '';
            const expected = canonical(
                executeTypedProgram(p, {
                    maxSteps: 20_000_000,
                    stdout: (text) => {
                        stdout += text;
                    },
                }),
            );
            output.set(family + ': ' + sample.name, stdout);
            for (const ints of ['default', 'exact'] as const)
                entries.push({
                    name: 's' + entries.length,
                    source: compileTs(p, { ints, debug: true }).code,
                    expected,
                    label: family + ': ' + sample.name,
                });
        }
    }
    for (const [label, source] of [
        [
            'deep borrowed tail scalar',
            'fn loop(mut n, mut ~x) {if dup(~n) == 0 { dup(~x) } else { loop(n - 1, ~x) }}\n{let mut x = 7\n(loop(100000, ~x), x)}',
        ],
        [
            'deep borrowed tail lens',
            'fn loop(mut n, mut ~x) ~{let f = ~x\nmatch (dup(~n) == 0) {true -> f; false -> loop(n - 1, ~f)}}\n{let mut x = 7\nloop(20000, ~x) := true\nx}',
        ],
        [
            'borrowed tail checked throw',
            'fn loop(mut n, mut ~x) {if dup(~n) == 0 { 1 / 0 } else { loop(n - 1, ~x) }}\n{let mut x = 7\nlet mut answer = try {loop(100, ~x)} catch {DivisionByZero -> dup(~x)}\n(answer,x)}',
        ],
        ['materialize unit', 'fn fill(mut ~x) {x := 9}\n{let mut x = ()\nfill(~x)\nx}'],
        ['moved RHS', '{let mut x = 1\nlet mut y = x\nlet mut old = x := y\n(old, x)}'],
        [
            'nested empty unit',
            'fn fill(mut ~(x,y)) {x := true\ny := false}\n{let mut x = ()\nlet mut y = ()\nfill(~(x,y))\n(x,y)}',
        ],
    ] as const) {
        const p = checkSource(checkedEntry(source));
        const expected = canonical(
            executeTypedProgram(
                label.startsWith('deep borrowed')
                    ? checkSource(
                          checkedEntry(source.replace('100000', '100').replace('20000', '100')),
                      )
                    : p,
                { maxSteps: 20_000_000 },
            ),
        );
        for (const ints of ['default', 'exact'] as const)
            for (const debug of [true, false])
                entries.push({
                    name: 's' + entries.length,
                    source: compileTs(p, { ints, debug }).code,
                    expected,
                    label,
                });
    }
    const build = buildTs(entries);
    expect(build.tscInvocations).toBe(1);
    for (const run of build.runs) {
        const entry = entries.find((e) => e.name === run.name)!;
        expect({ label: entry.label, result: canonical(run.result) }).toEqual({
            label: entry.label,
            result: { result: entry.expected },
        });
        expect(run.stdout).toBe(output.get(entry.label) ?? '');
    }
    build.cleanup();
}, 120_000);

test('borrowed tail-loop traps bypass pending language cleanup', () => {
    const p = checkSource(
        checkedEntry(
            'fn loop(mut n, mut ~x) {if dup(~n) == 0 { 9007199254740991 + 1 } else { loop(n - 1, ~x) }}\n{let mut x = 7\nloop(100, ~x)}',
        ),
    );
    const build = buildTs(
        [true, false].map((debug) => ({
            name: 'trap-' + debug,
            source: compileTs(p, { debug }).code,
        })),
    );
    for (const run of build.runs) expect(run.result).toEqual({ trap: 'int-range' });
    build.cleanup();
}, 60_000);
