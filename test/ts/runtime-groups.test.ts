// The parts of the TypeScript runtime a minimal build leaves out (`src/backends/ts/runtime-groups.ts`).
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import {
    buildTs,
    buildTsPackage,
    runtimeSource,
    tsCompilerOptions,
    writeSupportFiles,
    type TsSample,
} from '@/src/backends/ts/build.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import type { TsOptions } from '@/src/backends/ts/lower/module.ts';
import { exportNames, runtimeExportNames } from '@/src/backends/ts/runtimeExportNames.ts';
import {
    runtimeGroups,
    selectRuntimeGroups,
    withRuntimeGroups,
} from '@/src/backends/ts/runtime-groups.ts';
import { checkedEntry } from '@/src/entry-boundary.ts';

const groupsOf = (code: string) =>
    /^\/\/ Minimal Laminar runtime: core(?:, )?(.*)\n/.exec(code)?.[1]!.split(', ').filter(Boolean);

test('selection ignores order and repeats, and an unknown name selects everything', () => {
    expect(selectRuntimeGroups([])).toEqual([]);
    expect(selectRuntimeGroups(['wordBits', 'suspending', 'numU8'])).toEqual(['tasks', 'words']);
    expect(selectRuntimeGroups(['numU8', 'suspending'])).toEqual(['tasks', 'words']);
    expect(selectRuntimeGroups(['readBytes', 'somethingNew'])).toEqual(runtimeGroups);
});

test('a malformed region is an error', () => {
    for (const source of [
        '//#region files',
        '//#endregion',
        '//#region nothing\n//#endregion',
        '//#region files\n//#region debug\n//#endregion\n//#endregion',
    ])
        expect(() => withRuntimeGroups(source)).toThrow('Malformed TS runtime region');
});

test('every combination of groups is a complete module under strict tsc', () => {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-runtime-groups-'));
    try {
        const files = Array.from({ length: 2 ** runtimeGroups.length }, (_, bits) => {
            const file = `runtime${bits}.ts`;
            const kept = runtimeGroups.filter((_, k) => bits & (1 << k));
            writeFileSync(join(directory, file), runtimeSource('.ts', kept));
            return file;
        });
        writeSupportFiles(directory);
        writeFileSync(join(directory, 'package.json'), JSON.stringify({ type: 'module' }));
        writeFileSync(
            join(directory, 'tsconfig.json'),
            JSON.stringify({ compilerOptions: tsCompilerOptions, files }),
        );
        const tsc = join(import.meta.dir, '../../node_modules/typescript/bin/tsc');
        const checked = spawnSync('node', [tsc, '-p', directory], { encoding: 'utf8' });
        expect({ status: checked.status, stdout: checked.stdout }).toEqual({
            status: 0,
            stdout: '',
        });
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}, 60_000);

const channelProgram = `{let ch = chanNew()
spawn(fn () {sleep(5)
chanSend(ch, 42)})
(getInput("? "), chanRecv(ch))}`;
/** What each program uses, beyond the core. */
const programs: {
    name: string;
    source: string;
    groups: string[];
    options?: TsOptions;
    stdin?: string;
}[] = [
    {
        name: 'sync',
        source: `fn bump(mut ~x) { x := x + 1 }
{let mut v = [:1, 2, 3:]
bump(~v[1])
print(getInput("? "))
(dup(~v), try {dup(~v[7])} catch {IndexOutOfBounds(e) -> e.index})}`,
        stdin: 'line\n',
        groups: [],
    },
    {
        name: 'throws',
        source: 'fn fail(n: Int): Int {throw Boom((n, "x"))}\nfail(7)',
        groups: [],
    },
    {
        name: 'exact',
        source: 'fn add(mut x, mut y) {x + y}\n(add(9007199254740993, 1), add(U8.fromInteger(250), U8.fromInteger(10)))',
        options: { ints: 'exact' },
        groups: ['words'],
    },
    { name: 'bits', source: 'bitXor(U32.fromInteger(12), U32.fromInteger(10))', groups: ['words'] },
    {
        name: 'debug',
        source: '{let mut x = 3\nlet mut f = fn () x\n(f(), [1, 2])}',
        options: { debug: true },
        groups: ['debug'],
    },
    { name: 'tasks', source: channelProgram, stdin: 'line\n', groups: ['tasks'] },
    {
        name: 'tasks-debug',
        source: channelProgram,
        stdin: 'line\n',
        options: { debug: true },
        groups: ['tasks', 'debug'],
    },
];

test('minimal programs hold only what they use, and behave as full ones on Bun and Node', () => {
    const samples: TsSample[] = programs.flatMap(({ name, source, options, stdin, groups }) => {
        const program = checkSource(checkedEntry(source));
        const full = compileTs(program, options).code;
        const minimal = compileTs(program, { ...options, runtime: 'minimal' }).code;
        expect({ name, groups: groupsOf(minimal) }).toEqual({ name, groups });
        // The program itself is the same text; only the runtime above it differs.
        const own = lowerTs(program, { runtimeExports: runtimeExportNames(), ...options }).code;
        expect(full).toBe(`${runtimeSource()}\n${own}`);
        expect(minimal.endsWith(`\n${own}`)).toBe(true);
        return [
            { name: `${name}-full`, source: full, stdin },
            { name: `${name}-minimal`, source: minimal, stdin },
        ];
    });
    // A program reaches files through its platform, so no checked source lowers to the runtime's own
    // file services. Call them directly.
    const files = `const rt = createRuntime();
export function main(host: TsHost) {
    rt.setHost(host);
    const bytes = rt.readBytes('in');
    rt.writeBytes('out', bytes, true, false);
    try { rt.readBytes('none'); } catch (error) { return [bytes, caughtValue(error)]; }
    return bytes;
}`;
    for (const [mode, groups] of [
        ['full', undefined],
        ['minimal', selectRuntimeGroups(['readBytes', 'writeBytes'])],
    ] as const)
        samples.push({
            name: `files-${mode}`,
            source: `${runtimeSource('.ts', groups)}\n${files}`,
            files: { in: [1, 2, 255] },
        });
    const build = buildTs(samples);
    try {
        for (const name of [...programs.map((p) => p.name), 'files']) {
            const [first, ...others] = build.runs
                .filter((run) => run.name === `${name}-full` || run.name === `${name}-minimal`)
                .map(({ result, stdout, files }) => ({ result, stdout, files }));
            expect(others).toHaveLength(3);
            for (const other of others) expect({ name, ...other }).toEqual({ name, ...first! });
        }
        const result = (name: string) => build.runs.find((run) => run.name === name)!.result;
        expect(JSON.stringify(result('throws-minimal'))).toContain(
            '"tag":"Boom","items":[[7,"x"]]',
        );
        expect(JSON.stringify(result('tasks-minimal'))).toContain('["line",42]');
        expect(build.runs.find((run) => run.name === 'files-minimal')).toMatchObject({
            files: { in: [1, 2, 255], out: [1, 2, 255] },
            result: { result: [[1, 2, 255], { tag: 'IoError' }] },
        });
    } finally {
        build.cleanup();
    }
}, 180_000);

describe('the full runtime stays the default', () => {
    const program = checkSource('fn identity(mut x) {x}\nidentity(1)');

    test('a standalone module exports all of it', () => {
        const { code } = compileTs(program);
        expect(code).toBe(compileTs(program, { runtime: 'full' }).code);
        expect(code).not.toContain('//#');
        expect(code.startsWith(runtimeSource())).toBe(true);
        // `numU32` and `numU64` share a statement with another export, which `exportNames` misses.
        expect(runtimeExportNames().difference(exportNames(code))).toEqual(
            new Set(['numU32', 'numU64']),
        );
    });

    test('a module for a platform keeps it even when asked for a minimal one', () => {
        const { code } = compileTs(program, { hostModule: './host.ts', runtime: 'minimal' });
        expect(groupsOf(code)).toEqual([...runtimeGroups]);
    });
});

test('an exported library works with a minimal runtime, and its declarations leave out the rest', () => {
    for (const [name, groups, value, source] of [
        [
            'total',
            [],
            'total(new Vector([1, 2, 3]))',
            'fn total(v: Vector(Int)) { Vector.size(~v) }',
        ],
        [
            'run',
            ['tasks'],
            'run()',
            `fn run() {
    let ch = chanNew()
    spawn(fn () { chanSend(ch, 42) })
    chanRecv(ch)
}`,
        ],
    ] as const) {
        const { code } = compileTs(checkSource(source), {
            exports: [{ name }],
            runtime: 'minimal',
        });
        expect(groupsOf(code)).toEqual([...groups]);
        const build = buildTsPackage({
            packageName: 'minimal-library',
            moduleSource: code,
            consumerSource: `import { ${name}, Vector } from 'minimal-library';\nconsole.log(${value}, new Vector().complete);`,
        });
        try {
            expect(build.declaration.includes('class Channel')).toBe(name === 'run');
            for (const run of build.consumerRuns)
                expect(run.stdout).toBe(name === 'run' ? '42 true\n' : '3 true\n');
        } finally {
            build.cleanup();
        }
    }
}, 120_000);
