import { expect, test } from 'bun:test';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { buildTs } from '@/src/backends/ts/build.ts';
import { phase3Families } from './phase3-families.ts';
import { phase3Coverage } from './phase3-coverage.ts';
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
test('Phase 3 named gates: strict batch, both Int modes, Bun and Node match evaluator', () => {
    const entries = [];
    const output = new Map<string, string>();
    for (const [family, samples] of Object.entries(phase3Families)) {
        const coverage = phase3Coverage[family as keyof typeof phase3Coverage];
        expect([...coverage.claimed, ...Object.keys(coverage.deferred)].sort()).toEqual(
            samples.map((s) => s.name).sort(),
        );
        for (const s of samples) {
            const p = checkSource(checkedEntry(s.source));
            if (!(coverage.claimed as readonly string[]).includes(s.name)) {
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
            output.set(family + ': ' + s.name, stdout);
            for (const ints of ['default', 'exact'] as const)
                entries.push({
                    name: 'p3_' + entries.length,
                    source: compileTs(p, { ints, debug: true }).code,
                    expected,
                    label: family + ': ' + s.name,
                });
        }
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
}, 180_000);
test('deep self-tail calls through nominal focus cases retain iterative restoration', () => {
    const entries = [];
    const sources = [
        'type Box(a) = [Box(a)]\nfn loop(mut n, mut ~box) {match ~box {Box(x) -> if dup(~n) == 0 { dup(~x) } else { loop(n - 1, ~Box(x)) }}}\n{let mut x = 7\n(loop(20000, ~Box(x)), x)}',
        'type Box(a) = [Box(a)]\nfn loop(mut n, mut ~box) ~{match ~box {Box(x) -> match (dup(~n) == 0) {true -> x; false -> loop(n - 1, ~Box(x))}}}\n{let mut x = 7\nloop(20000, ~Box(x)) := 9\nx}',
        // A borrowed branch returns a field, whose write must reach its original owner on finish.
        'fn pick(mut ~a) ~{Some(a)}\n{let mut x = (1,2)\nlet mut before = dup(~x)\nlet mut backup = 0\n{let field = ~{match ~pick(~x) {Some((a,b)) -> a; None -> backup}}\nfield := 9}\n(before,x)}',
        '{let mut x = {__proto__: 1, constructor: 2, items: 3, tag: 4}\nx.__proto__ := 5\n(x.__proto__, x.constructor, x.items, x.tag)}',
    ];
    for (const source of sources) {
        const p = checkSource(checkedEntry(source));
        const expected = canonical(
            executeTypedProgram(checkSource(checkedEntry(source.replaceAll('20000', '30'))), {
                maxSteps: 20_000_000,
            }),
        );
        for (const ints of ['default', 'exact'] as const)
            for (const debug of [true, false])
                entries.push({
                    name: 'focus_' + entries.length,
                    source: compileTs(p, { ints, debug }).code,
                    expected,
                });
    }
    const build = buildTs(entries);
    expect(build.tscInvocations).toBe(1);
    for (const run of build.runs)
        expect(canonical(run.result)).toEqual({
            result: entries.find((e) => e.name === run.name)!.expected,
        });
    build.cleanup();
}, 120_000);
