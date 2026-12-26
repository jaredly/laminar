import { expect } from 'bun:test';
import { runsAsync } from '../backend/backends.ts';
import { checkSource, compileTs, startsTasks } from '../backend/checked-source.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { buildTs } from '@/src/backends/ts/build.ts';
const canonical = (v: unknown): unknown => {
    if (typeof v === 'bigint')
        return Number.isSafeInteger(Number(v)) ? Number(v) : { bigint: String(v) };
    if (typeof v === 'number')
        return Number.isNaN(v)
            ? { number: 'NaN' }
            : !Number.isFinite(v)
              ? { number: String(v) }
              : Object.is(v, -0)
                ? { number: '-0' }
                : v;
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if ('bigint' in o) return canonical(BigInt(o.bigint as string));
        if (o.kind === 'variant') return { tag: o.name, items: canonical(o.items) };
        return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, canonical(x)]));
    }
    return v;
};
export type Sample = {
    name: string;
    source: string;
    oracleSource?: string;
    stdin?: string;
    files?: Record<string, number[]>;
};
export function gate(samples: Sample[], prefix: string, debugModes: boolean[] = [true]) {
    let serial = 0;
    // Until the TypeScript scheduler runs `async` (docs/plans/async-plan.md, phase 4).
    const runnable = samples.filter((s) => runsAsync('ts') || !startsTasks(s.source));
    const entries = runnable.flatMap((s) => {
        const p = checkSource(checkedEntry(s.source));
        let stdout = '',
            disposed = 0,
            offset = 0;
        const input = new TextEncoder().encode(s.stdin ?? '');
        const files: Record<string, number[]> = Object.assign(Object.create(null), s.files);
        const expected = canonical(
            executeTypedProgram(s.oracleSource ? checkSource(checkedEntry(s.oracleSource)) : p, {
                maxSteps: 20_000_000,
                seed: 7,
                stdout: (t) => {
                    stdout += t;
                },
                onDisposeClosure: () => {
                    disposed++;
                },
                stdin: () => {
                    let end = offset;
                    while (end < input.length && input[end] !== 10) end++;
                    const line = new TextDecoder().decode(input.slice(offset, end));
                    offset = Math.min(end + 1, input.length);
                    return line;
                },
                key: () => (offset < input.length ? String.fromCharCode(input[offset++]!) : ''),
                readFileSync: (path) => {
                    if (!Object.hasOwn(files, path)) throw Error('Missing file: ' + path);
                    return Uint8Array.from(files[path]!);
                },
                writeFileSync: (path, bytes) => {
                    files[path] = Array.from(bytes);
                },
            }),
        );
        return (['default', 'exact'] as const).flatMap((ints) =>
            debugModes.map((debug) => ({
                name: prefix + '_' + serial++,
                label: s.name,
                source:
                    compileTs(p, { ints, debug }).code.replace(
                        'export function main(host:',
                        'export function programMain(host:',
                    ) +
                    '\nexport function main(host:TsHost={}) {const value=programMain(host);return [value,disposalCount()] as const;}',
                stdin: s.stdin,
                files: s.files,
                expected: { result: [expected, debug ? disposed : 0] },
                stdout,
                written: files,
            })),
        );
    });
    const build = buildTs(entries);
    expect(build.tscInvocations).toBe(1);
    for (const run of build.runs) {
        const e = entries.find((e) => e.name === run.name)!;
        expect({
            label: e.label,
            result: canonical(run.result),
            stdout: run.stdout,
            files: run.files,
        }).toEqual({ label: e.label, result: e.expected, stdout: e.stdout, files: e.written });
    }
    build.cleanup();
}
