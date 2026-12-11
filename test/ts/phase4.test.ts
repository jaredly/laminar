import { expect, test } from 'bun:test';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { checkedEntry } from '../../src/entry-boundary.ts';
import { executeTypedProgram } from '../../src/eval-typed.ts';
import { buildTs, runtimeSource } from '../../src/backends/ts/build.ts';
import { phase4Families } from './phase4-families.ts';
import { phase4Coverage } from './phase4-coverage.ts';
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
test('Phase 4 named gates: strict batch, both Int modes, Bun and Node match evaluator', () => {
    const entries = [];
    const output = new Map<string, string>();
    for (const [family, samples] of Object.entries(phase4Families)) {
        const coverage = phase4Coverage[family as keyof typeof phase4Coverage];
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
            let disposed = 0;
            const expected = canonical(
                executeTypedProgram(p, {
                    maxSteps: 20_000_000,
                    stdout: (text) => {
                        stdout += text;
                    },
                    onDisposeClosure: () => {
                        disposed++;
                    },
                }),
            );
            output.set(family + ': ' + s.name, stdout);
            for (const ints of ['default', 'exact'] as const)
                entries.push({
                    name: 'p4_' + entries.length,
                    source:
                        compileTs(p, { ints, debug: true }).code.replace(
                            'export function main(',
                            'function programMain(',
                        ) +
                        '\nexport function main(host:TsHost={}){const result=programMain(host);return [result,disposalCount()] as const;}',
                    expected: [expected, disposed],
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
}, 300_000);

test('owned self-tail continuations, capture snapshots, traps and affine debug checks', () => {
    const entries: { name: string; source: string; expected: unknown; stdout: string }[] = [];
    const cases = [
        [
            'owned scalar tail',
            'fn temp() ~{lens x <- 7\n try {print("close ${x}")} catch {IoError(_) -> ()}}\nfn loop(mut n, mut ~x) {if dup(~n) == 0 then dup(~x) else loop(n - 1, ~x)}\nloop(30000, ~temp())',
        ],
        [
            'owned nominal tail',
            'type Box(a) := [Box(a)]\nfn temp() ~{lens x <- Box(7)\n match x {Box(v) -> try {print("close ${v}")} catch {IoError(_) -> ()}}}\nfn loop(mut n, mut ~x) {match (dup(~n) == 0) {true -> match ~x {Box(v) -> dup(~v)}; false -> loop(n - 1, ~x)}}\nloop(20000, ~temp())',
        ],
        [
            'owned checked unwind',
            'fn temp() ~{lens x <- 7\n try {print("close ${x}")} catch {IoError(_) -> ()}}\nfn own(mut ~x) {1 / 0}\ntry {own(~temp())} catch {DivisionByZero -> 9}',
        ],
        ['capture snapshot', '{let mut x = 3\nlet f = fn () x\nx := 9\n(f(),x)}'],
    ];
    for (const [label, source] of cases) {
        const p = checkSource(checkedEntry('// laminar: dual\n' + source!));
        const oracle = checkSource(
            checkedEntry(
                '// laminar: dual\n' + source!.replaceAll('30000', '30').replaceAll('20000', '30'),
            ),
        );
        let stdout = '';
        const expected = canonical(
            executeTypedProgram(oracle, {
                maxSteps: 20_000_000,
                stdout: (text) => {
                    stdout += text;
                },
            }),
        );
        for (const ints of ['default', 'exact'] as const)
            for (const debug of [true, false])
                entries.push({
                    name: 'tail' + entries.length,
                    source: compileTs(p, { ints, debug }).code,
                    expected: { result: expected },
                    stdout,
                });
    }
    const trapSource =
        '// laminar: dual\nfn temp() ~{lens x <- 7\ntry {print("unexpected cleanup")} catch {IoError(_) -> ()}}\nfn loop(mut n, mut ~x) {if dup(~n) == 0 then 9007199254740991 + 1 else loop(n - 1, ~x)}\nloop(20000, ~temp())';
    for (const debug of [true, false])
        entries.push({
            name: 'trap' + entries.length,
            source: compileTs(checkSource(checkedEntry(trapSource)), { debug }).code,
            expected: { trap: 'int-range' },
            stdout: '',
        });
    for (const [label, body, trap] of [
        ['invoke twice', 'const f=rt.closure(()=>()=>null,[] as const);f();f();', 'affine-twice'],
        [
            'dispose twice',
            'const f=rt.closure(()=>()=>null,[] as const);rt.dispose(f);rt.dispose(f);',
            'affine-twice',
        ],
        [
            'dispose after call',
            'const f=rt.closure(()=>()=>null,[] as const);f();rt.dispose(f);',
            'affine-twice',
        ],
        [
            'call after dispose',
            'const f=rt.closure(()=>()=>null,[] as const);rt.dispose(f);f();',
            'affine-twice',
        ],
        [
            'owned exit',
            'const held=rt.ownedLenses();held.hold("x",rt.cell(1));held.checkExit();',
            'owned-lens-leak',
        ],
    ])
        entries.push({
            name: 'debug' + entries.length,
            source:
                runtimeSource() +
                `\nconst rt=createRuntime({debug:true});export function main(){${body}return null;}`,
            expected: { trap },
            stdout: '',
        });
    const failedPrint = checkSource(
        checkedEntry('// laminar: dual\ntry {print("hello")\n""} catch {IoError(e) -> e.message}'),
    );
    const failedExpected = canonical(
        executeTypedProgram(failedPrint, {
            stdout: () => {
                throw new Error('offline');
            },
        }),
    );
    for (const ints of ['default', 'exact'] as const)
        entries.push({
            name: 'failedPrint-' + ints,
            source:
                compileTs(failedPrint, { debug: true, ints }).code.replace(
                    'export function main(',
                    'function programMain(',
                ) +
                '\nexport function main(){return programMain({stdout:()=>{throw new Error("offline");}});}',
            expected: { result: failedExpected },
            stdout: '',
        });
    const build = buildTs(entries);
    expect(build.tscInvocations).toBe(1);
    for (const run of build.runs) {
        const entry = entries.find((e) => e.name === run.name)!;
        expect({ name: run.name, result: canonical(run.result), stdout: run.stdout }).toEqual({
            name: run.name,
            result: entry.expected,
            stdout: entry.stdout,
        });
    }
    build.cleanup();
}, 120_000);
