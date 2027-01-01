import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { browserHost } from '@/src/backends/ts/hosts/browser.ts';
import { expect, test } from 'bun:test';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { buildTs, runtimeSource } from '@/src/backends/ts/build.ts';
import { vectorSamples, vectorFailures } from '../backend/vector-samples.ts';
import { phase5Coverage } from './phase5-coverage.ts';
import { runtimeImportSamples } from '../backend/runtime-import-samples.ts';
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
const extra = [
    {
        name: 'vector aggregate equality',
        source: 'assertEqual({a: ([:1,2:],[:3:])},{a: ([:1,2:],[:3:])})',
    },
    { name: 'vector assertion diagnostic', source: 'assertEqual([:(1, true):],[:(2, false):])' },
    { name: 'vector float diagnostic', source: 'assertEqual([:1.0:],[:2.0:])' },
    {
        name: 'slice writes and independent dup',
        source: '{let mut v = [:1,2,3,4:]\n {let s = ~Vector.slice(~v, 1, 3)\n let mut w = dup(~s)\n s[0] := 9\n w[1] := 8\n assertEqual(w,[:2,8:])}\n v}',
    },
    {
        name: 'nested slice and swap',
        source: '{let mut v = [:1,2,3,4:]\n {let s = ~Vector.slice(~v, 0, 4)\n let t = ~Vector.slice(~s, 1, 3)\n Vector.swapElements(~t, 0, 1)}\n v}',
    },
    { name: 'array resource limit', source: 'Vector.array(2147483647,0)' },
    { name: 'invalid slice', source: '{let mut v = [:1:]\n Vector.size(~Vector.slice(~v, 1, 0))}' },
    { name: 'invalid swap index', source: '{let mut v = [:1:]\n Vector.swapElements(~v, 0, 2)}' },
    ...vectorFailures.map(([name, source]) => ({ name, source })),
];
test('Phase 5 vectors, checked domain failures and host natives: strict batch, Bun/Node, both Int modes', () => {
    for (const [family, samples] of Object.entries({
        vectorSamples,
        vectorFailures: vectorFailures.map(([name]) => ({ name })),
        runtimeImportSamples,
    })) {
        const coverage = phase5Coverage[family as keyof typeof phase5Coverage];
        expect([...coverage.claimed, ...Object.keys(coverage.deferred)].sort()).toEqual(
            samples.map((s) => s.name).sort(),
        );
    }
    const entries = [];
    const samples = [...vectorSamples, ...runtimeImportSamples, ...extra];
    for (const sample of samples) {
        const s = sample as {
            name: string;
            source: string;
            stdin?: string;
            files?: Record<string, number[]>;
            output?: string;
            file?: { path: string; bytes: number[] };
        };
        let p;
        try {
            p = checkSource(checkedEntry(s.source));
        } catch (e) {
            throw new Error(s.name + ': ' + (e as Error).message);
        }
        let stdout = '',
            input = new TextEncoder().encode(s.stdin ?? '');
        let inputOffset = 0;
        const files: Record<string, number[]> = Object.assign(Object.create(null), s.files);
        const expected = canonical(
            executeTypedProgram(p, {
                maxSteps: 20_000_000,
                seed: 7,
                stdout: (t) => {
                    stdout += t;
                },
                stdin: () => {
                    let end = inputOffset;
                    while (end < input.length && input[end] !== 10) end++;
                    const line = new TextDecoder().decode(input.slice(inputOffset, end));
                    inputOffset = Math.min(end + 1, input.length);
                    return line;
                },
                key: () =>
                    inputOffset < input.length ? String.fromCharCode(input[inputOffset++]!) : '',
                readFileSync: (path) => {
                    if (!Object.hasOwn(files, path)) throw new Error('Missing file: ' + path);
                    return Uint8Array.from(files[path]!);
                },
                writeFileSync: (path, bytes) => {
                    files[path] = Array.from(bytes);
                },
            }),
        );
        if (s.output !== undefined) expect(stdout).toBe(s.output);
        if (s.file) expect(files[s.file.path]).toEqual(s.file.bytes);
        for (const ints of ['default', 'exact'] as const)
            for (const debug of [true, false])
                entries.push({
                    name: 'p5_' + entries.length,
                    label: s.name,
                    source: compileTs(p, { ints, debug }).code,
                    stdin: s.stdin,
                    files: s.files,
                    expected,
                    stdout,
                    written: files,
                });
    }
    const build = buildTs(entries);
    expect(build.tscInvocations).toBe(1);
    for (const run of build.runs) {
        const e = entries.find((x) => x.name === run.name)!;
        expect({
            label: e.label,
            result: canonical(run.result),
            stdout: run.stdout,
            files: run.files,
        }).toEqual({
            label: e.label,
            result: { result: e.expected },
            stdout: e.stdout,
            files: e.written,
        });
    }
    build.cleanup();
}, 180_000);

test('vector element pointers, in-place storage and slice integrity in debug and release', () => {
    const entries = [];
    for (const debug of [true, false])
        for (const [, body, expected] of [
            [
                'element-keeps-its-vector',
                'const parent=rt.cell(new Vector([1,2]));const a=rt.element(0,parent,false);parent.replace(new Vector([3,4]));a.replace(9);return [a.peek(),rt.read(parent)];',
                { result: [9, [3, 4]] },
            ],
            [
                'storage-identity',
                'const v=new Vector([1,2]);const parent=rt.cell(v);rt.element(0,parent,false).replace(3);return rt.read(parent)===v && rt.push(v,4)===v;',
                { result: true },
            ],
            [
                'replaced-slice',
                'const s=rt.slice(rt.cell(new Vector([1,2])),0,1,false);s.replace(new Vector([9]));s.finish();return null;',
                { trap: 'slice-integrity' },
            ],
            [
                'resized-slice',
                'const s=rt.slice(rt.cell(new Vector([1,2])),0,1,false);rt.push(rt.read(s),9);s.finish();return null;',
                { trap: 'slice-integrity' },
            ],
            [
                'nested-empty',
                'const v=new Vector([[1,2]]);const parent=rt.cell(v);const field=rt.part<number>(rt.element(0,parent,false),[0]);rt.move(field);rt.read(parent);return null;',
                debug ? { trap: 'empty-place' } : { result: null },
            ],
            [
                'nested-vector-empty',
                'const p=rt.cell(new Vector([new Vector([1])]));const e=rt.element(0,rt.element(0,p,false),false);rt.move(e);rt.read(p);return null;',
                debug ? { trap: 'empty-place' } : { result: null },
            ],
            [
                'nested-vector-restored',
                'const p=rt.cell(new Vector([new Vector([1])]));const e=rt.element(0,rt.element(0,p,false),false);rt.move(e);e.replace(2);return rt.read(p);',
                { result: [[2]] },
            ],
            ['missing-host', 'rt.write("x");return null;', { trap: 'missing-host' }],
        ] as const)
            entries.push({
                name: 'integrity' + entries.length,
                source:
                    runtimeSource() +
                    `\nconst rt=createRuntime({debug:${debug}});export function main(){${body}}`,
                expected,
            });
    const build = buildTs(entries);
    for (const run of build.runs)
        expect(run.result).toEqual(entries.find((e) => e.name === run.name)!.expected);
    build.cleanup();
}, 60_000);

test('separate Node/Bun host and browser virtual files preserve raw bytes and synchronous input', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ts-host-'));
    try {
        const path = join(directory, 'bytes.bin');
        const url = new URL('../../src/backends/ts/hosts/node.ts', import.meta.url).href;
        for (const runtime of ['node', 'bun']) {
            const script = `import {nodeHost} from ${JSON.stringify(url)};const h=nodeHost();h.stdout(h.stdin()+h.key(0));h.writeFileSync(${JSON.stringify(path)},Uint8Array.from([0,128,255]));h.stdout(JSON.stringify(Array.from(h.readFileSync(${JSON.stringify(path)}))));`;
            const run = spawnSync(runtime, ['--input-type=module', '-e', script], {
                input: 'é😀\nx',
                encoding: 'utf8',
                timeout: 10000,
            });
            expect({ status: run.status, stdout: run.stdout, stderr: run.stderr }).toEqual({
                status: 0,
                stdout: 'é😀x[0,128,255]',
                stderr: '',
            });
            expect(Array.from(readFileSync(path))).toEqual([0, 128, 255]);
        }
        const files = new Map([['in', Uint8Array.from([0, 128, 255])]]);
        const host = browserHost({ files });
        const bytes = host.readFileSync!('in');
        bytes[0] = 9;
        expect(Array.from(files.get('in')!)).toEqual([0, 128, 255]);
        host.writeFileSync!('out', bytes);
        bytes[1] = 0;
        expect(Array.from(files.get('out')!)).toEqual([9, 128, 255]);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test('host failures become the same checked IoError unions in both integer modes and debug modes', () => {
    const entries = [];
    for (const [source, service] of [
        ['print("x")', 'stdout'],
        ['write("x")', 'stdout'],
    ] as const) {
        const p = checkSource(checkedEntry(source));
        let stdout = '';
        const expected = canonical(
            executeTypedProgram(p, {
                ...({ stdout: (t: string) => (stdout += t) } as object),
                ...({
                    [service]: () => {
                        throw new Error('offline');
                    },
                } as object),
            }),
        );
        for (const ints of ['default', 'exact'] as const)
            for (const debug of [true, false]) {
                const code = compileTs(p, { ints, debug }).code.replace(
                    'export function main(',
                    'function programMain(',
                );
                entries.push({
                    name: 'host_failure_' + entries.length,
                    source:
                        code +
                        `\nexport function main(host:TsHost={}){return programMain({...host,${service}:()=>{throw new Error('offline');}});}`,
                    expected,
                    stdout,
                });
            }
    }
    const build = buildTs(entries);
    expect(build.tscInvocations).toBe(1);
    for (const run of build.runs) {
        const e = entries.find((e) => e.name === run.name)!;
        expect({ result: canonical(run.result), stdout: run.stdout }).toEqual({
            result: { result: e.expected },
            stdout: e.stdout,
        });
    }
    build.cleanup();
}, 60000);
