import { describe, expect, test } from 'bun:test';
import { testPlatformDirectory } from '../platforms/test-platform.ts';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { buildTsPackage, tsCompilerOptions } from '@/src/backends/ts/build.ts';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import { gate } from './phase6-gate.ts';
import {
    simplifyValues,
    printStatements,
    type Expression,
    type Statement,
} from '@/src/backends/ts/syntax.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';

const root = join(import.meta.dir, '../..');
const genericSource = readFileSync(join(root, 'examples/language/generic.lm'), 'utf8');
const artifact = () => readFileSync(join(root, 'examples/emitted/generic.lm.ts'), 'utf8');
/** Program-only textual observations, never used to transform emitted code. Arrow
 * tokens include function types as well as expressions, making this a stable noise metric. */
function readability(source: string) {
    const count = (pattern: RegExp) => [...source.matchAll(pattern)].length;
    return {
        lines: source.trimEnd().split('\n').length,
        locals: count(/\b(?:const|let)\s+[A-Za-z_$]/g),
        iifes: count(/\}\)\(\)/g),
        casts: count(/\bas\s+/g),
        arrows: count(/=>/g),
        entryContext: count(/\bentryContext\b/g),
        restoreContext: count(/\brestoreContext\b/g),
        pending: count(/\bpending\b/g),
        drain: count(/\bdrain\b/g),
        settle: count(/\bsettle\b/g),
        ownedState: count(/\bownedState\b/g),
        tail: count(/\btail\s*:/g),
    };
}

function emitGeneric() {
    const emitted = spawnSync(
        process.execPath,
        [
            join(root, 'cli/laminar.ts'),
            'emit',
            join(root, 'examples/language/generic.lm'),
            '--platform',
            testPlatformDirectory,
            '--target',
            'ts',
            '--runtime',
            '../../src/backends/ts/',
        ],
        { encoding: 'utf8' },
    );
    expect({ status: emitted.status, stderr: emitted.stderr }).toEqual({ status: 0, stderr: '' });
    return emitted.stdout;
}

describe('TypeScript readability baseline', () => {
    test('the review artifact is fresh, deterministic no-runtime CLI output', () => {
        const emitted = emitGeneric();
        expect(emitted).toBe(artifact());
        expect(emitGeneric()).toBe(emitted);
        expect(emitted).not.toContain('export function createRuntime');
        // Starting observation: 130 program-only lines. Update observations as stages land;
        // completion is defined by the structural assertion below, not a general line budget.
        expect(readability(emitted)).toMatchInlineSnapshot(`
          {
            "arrows": 0,
            "casts": 0,
            "drain": 0,
            "entryContext": 0,
            "iifes": 0,
            "lines": 23,
            "locals": 1,
            "ownedState": 0,
            "pending": 0,
            "restoreContext": 0,
            "settle": 0,
            "tail": 0,
          }
        `);
    });

    test('the exact artifact assembles with the independent runtime and runs on Bun and Node', () => {
        const directory = mkdtempSync(join(tmpdir(), 'laminar-external-artifact-'));
        try {
            mkdirSync(join(directory, 'examples/emitted'), { recursive: true });
            mkdirSync(join(directory, 'src/backends/ts'), { recursive: true });
            mkdirSync(join(directory, 'src/runtime'), { recursive: true });
            // runtime.ts imports the shared throw vocabulary by its in-repo path.
            writeFileSync(
                join(directory, 'src/runtime/errors.ts'),
                readFileSync(join(root, 'src/runtime/errors.ts'), 'utf8'),
            );
            for (const file of [
                'open-table.ts',
                'resource-limits.ts',
                'scalars.ts',
                'structural-hash.ts',
            ])
                writeFileSync(join(directory, 'src', file), readFileSync(join(root, 'src', file)));
            // Keep the exact CLI module and its relative imports. Compile with tsc
            // before Node execution so unused type imports are correctly erased.
            writeFileSync(join(directory, 'examples/emitted/generic.lm.ts'), artifact());
            for (const file of ['runtime.ts', 'numeric.ts'])
                writeFileSync(
                    join(directory, 'src/backends/ts', file),
                    readFileSync(join(root, 'src/backends/ts', file), 'utf8'),
                );
            writeFileSync(
                join(directory, 'runner.ts'),
                `import { main } from './examples/emitted/generic.lm.ts';
console.log(JSON.stringify(main({})));`,
            );
            writeFileSync(join(directory, 'package.json'), JSON.stringify({ type: 'module' }));
            writeFileSync(
                join(directory, 'tsconfig.json'),
                JSON.stringify({
                    compilerOptions: {
                        ...tsCompilerOptions,
                        noEmit: false,
                        rewriteRelativeImportExtensions: true,
                        outDir: 'dist',
                    },
                    files: ['runner.ts'],
                }),
            );
            const checked = spawnSync(
                'node',
                [join(root, 'node_modules/typescript/bin/tsc'), '-p', directory],
                { encoding: 'utf8' },
            );
            expect({
                status: checked.status,
                stdout: checked.stdout,
                stderr: checked.stderr,
            }).toEqual({ status: 0, stdout: '', stderr: '' });
            for (const runtime of ['bun', 'node']) {
                const run = spawnSync(runtime, [join(directory, 'dist/runner.js')], {
                    encoding: 'utf8',
                });
                expect({ status: run.status, stdout: run.stdout, stderr: run.stderr }).toEqual({
                    status: 0,
                    stdout: '[42,true]\n',
                    stderr: '',
                });
            }
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    }, 120_000);

    // The example reaches the structural goal after shared naming and nominal reachability.
    test('generic reaches the source-shaped completion structure', () => {
        const source = artifact();
        expect(source).toMatch(/function identity<[^>]+>\(x: [^)]+\): [^{]+\{\s*return x;\s*\}/);
        expect(source).not.toMatch(/\btype\s+/);
        expect(source).not.toMatch(/\bl_unit_|\bN_List\b|\bN_Option\b/);
        expect(readability(source)).toMatchObject({
            iifes: 0,
            casts: 0,
            arrows: 0,
            entryContext: 0,
            restoreContext: 0,
            pending: 0,
            drain: 0,
            settle: 0,
            ownedState: 0,
            tail: 0,
        });
        expect(source).toMatch(/function program\(\): readonly \[number, boolean\]/);
        expect(source).toMatch(
            /return \[identity(?:<number>)?\(42\), identity(?:<boolean>)?\(true\)\];/,
        );
        expect([
            ...source.matchAll(
                /function\*? (?:main|startProgram)\(host: TsHost = \{\}\) \{\s*rt\.setHost\(host\);\s*return program\(\);\s*\}/g,
            ),
        ]).toHaveLength(2);
    });
});

test('readability witnesses preserve leaf, calls, recursion, lenses, dependencies, throws and tasks', () => {
    gate(
        [
            { name: 'leaf', source: 'fn leaf(mut x) {x}\nleaf(7)' },
            { name: 'direct generic calls', source: genericSource },
            {
                name: 'tail recursion',
                source: 'fn count(mut n, mut acc) {if !n == 0 { acc } else { count(n - 1, acc + 1) }}\ncount(100, 0)',
            },
            {
                name: 'borrowed lens',
                source: 'fn inc(mut ~x) {x = x + 1}\n{let mut x = 3\ninc(~x)\nx}',
            },
            {
                name: 'dependency restoration',
                source: 'fn read() {dup(#x)}\n{inject x = 1\nlet mut inner = {inject x = 2\nread()}\n(inner, read())}',
            },
            {
                name: 'checked throw',
                source: 'fn fail() {throw Boom(7)}\ntry {fail()} catch {mut Boom(n) -> n}',
            },
            {
                name: 'task channel',
                source: '{let ch = chanNew()\nTask.detach(~async chanSend(ch, 42))\nchanRecv(ch)}',
            },
        ],
        'readability',
        [false, true],
    );
}, 180_000);

for (const suspending of [false, true]) {
    test(`entry API remains usable in ${suspending ? 'suspending' : 'direct'} mode`, () => {
        const build = buildTsPackage({
            packageName: 'readable-entry',
            moduleSource: compileTs(checkSource(genericSource), { suspending }).code,
            consumerSource: `import {main, startProgram, disposalCount} from 'readable-entry';
const iterator = startProgram({});
const first = iterator.next();
console.log(JSON.stringify([main({}), first.done, first.value, disposalCount()]));`,
        });
        try {
            for (const run of build.consumerRuns)
                expect(JSON.parse(run.stdout)).toEqual([[42, true], true, [42, true], 0]);
        } finally {
            build.cleanup();
        }
    }, 120_000);
}

test('library API exposes a generic function through strict declarations', () => {
    const build = buildTsPackage({
        packageName: 'readable-library',
        moduleSource: compileTs(checkSource('fn identity(mut x) {x}'), {
            exports: [{ name: 'identity' }],
        }).code,
        consumerSource: `import {identity} from 'readable-library';
const n: number = identity(42); const b: boolean = identity(true);
console.log(JSON.stringify([n,b]));`,
    });
    try {
        expect(build.declaration).toContain('export declare function identity<');
        for (const run of build.consumerRuns) expect(JSON.parse(run.stdout)).toEqual([42, true]);
    } finally {
        build.cleanup();
    }
}, 120_000);

test('JavaScript API is type-free and startProgram remains lazy in both modes', () => {
    const source = 'try {print("started")} catch {IoError(_) -> ()}\n42';
    for (const suspending of [false, true]) {
        const compiled = compileTsJavaScript(checkSource(source), { suspending });
        // new Function inside compileTsJavaScript parses ordinary JavaScript itself.
        expect(compiled.code).not.toContain('export function');
        let output = '';
        const host = {
            stdout: (text: string) => {
                output += text;
            },
        };
        const iterator = compiled.program.startProgram(host);
        expect(output).toBe('');
        expect(iterator.next()).toEqual({ done: true, value: 42 });
        expect(output).toBe('started\n');
        expect(compiled.program.main(host)).toBe(42);
        expect(output).toBe('started\nstarted\n');
    }
});

// Scaffolding is selected from IR constructs, independently for each declaration.
test('Stage 1 independently selects tail, continuation, context and ownership machinery', () => {
    // Use the runtime boundary explicitly: these observations concern program code only.
    const programOnly = (source: string, debug = false) =>
        lowerTs(checkSource(source), { debug }).code;
    const leaf = programOnly('fn leaf(mut x) {x}\nleaf(7)', true);
    for (const token of ['tail:', 'pending', 'drain', 'settle', 'entryContext', 'ownedState'])
        expect(leaf).not.toContain(token);
    const recursive = programOnly(
        'fn loop(mut n) {if dup(~n) == 0 { 0 } else { loop(n - 1) }}\nloop(100000)',
    );
    expect(recursive).toContain('tail: while');
    for (const token of ['pending', 'drain', 'settle', 'entryContext', 'ownedState'])
        expect(recursive).not.toContain(token);
    const checked = programOnly('fn fail() {throw Boom(7)}\ntry {fail()} catch {mut Boom(n) -> n}');
    expect(checked).not.toContain('tail:');
    expect(checked).not.toContain('pending');
    const injected = programOnly('fn read() {inject x = 2\n#x}\nread()');
    expect(injected).toContain('entryContext');
    expect(injected).toContain('pending');
    expect(injected).not.toContain('tail:');
    const borrowed = programOnly('fn inc(mut ~x) {x = x + 1}\n{let mut x = 3\ninc(~x)\nx}');
    expect(borrowed).not.toContain('ownedState');
    const dropped = '{let mut x = (1,2)\n()}';
    expect(programOnly(dropped)).not.toContain('.replace(EMPTY)');
    expect(programOnly(dropped, true)).toContain('.replace(EMPTY)');
});

test('Stage 2 uses instantiated named globals and keeps dictionary and local closure factories', () => {
    const direct = lowerTs(checkSource(genericSource)).code;
    expect(direct).toContain('identity<number>(');
    expect(direct).toContain('identity<boolean>(');
    expect(direct).not.toMatch(/const tmp\b/);
    expect(direct).not.toContain('=> identity');
    const firstClass = lowerTs(
        checkSource('fn identity(mut x) {x}\n{let mut f = identity\nf(42)}'),
    ).code;
    expect(firstClass).toContain('identity<number>(42)');
    const numeric = lowerTs(
        checkSource('fn add(mut x, mut y) {x + y}\n{let mut f = add\nf(1,2)}'),
    ).code;
    expect(numeric).toContain('dict0');
    expect(numeric).toContain('numInt');
    for (const debug of [false, true]) {
        const closure = lowerTs(checkSource('{let mut x = 3\nlet mut f = fn () x\nf()}'), {
            debug,
        }).code;
        expect(closure).toContain('rt.closure(');
    }
    const suspended = lowerTs(checkSource(genericSource), { suspending: true }).code;
    expect(suspended).toContain('yield* rt.call<number>(identity<number>,');
});

test('Stage 2 first-class instantiations, indirect calls and dictionary captures agree with the evaluator', () => {
    gate(
        [
            {
                name: 'first-class generic values',
                source: 'fn identity(mut x) {x}\n{let mut f = identity\nlet mut g = identity\n(f(42), g(true))}',
            },
            {
                name: 'indirect named calls',
                source: 'fn identity(mut x) {x}\nfn apply(mut f,mut x) {f(x)}\n(apply(identity,42),apply(identity,true))',
            },
            {
                name: 'numeric dictionary capture',
                source: 'fn add(mut x, mut y) {x + y}\nfn twice(mut x) {let mut f = add\nf(dup(~x),x)}\n(twice(2),twice(1.5),twice(U8.fromInteger(200)))',
            },
            { name: 'native first-class reference', source: "{let mut f = Char.code\nf('a')}" },
            {
                name: 'local capture snapshot',
                source: '{let mut x = 3\nlet f = fn () x\nx = 9\n(f(),x)}',
            },
            {
                name: 'returned borrowed lens',
                source: 'fn first(mut ~x) ~{let (a,b) = ~x\na}\n{let mut x = (1,2)\nfirst(~x) := 9\nx}',
            },
        ],
        'readability_stage2',
        [false, true],
    );
}, 180_000);

test('Stage 3 simplifies immutable values, terminal moves and statement scopes', () => {
    const release = lowerTs(checkSource(genericSource)).code;
    expect(release).toContain('return x;');
    expect(release).not.toContain('=EMPTY');
    expect(release).not.toContain(' as ');
    expect(release).not.toContain('(()=>');
    expect(release).toContain('function program(): readonly [number,boolean]');
    const discarded = lowerTs(checkSource('fn tick() {()}\n{tick()\n42}')).code;
    expect(discarded).toContain('tick();');
    expect(discarded).not.toContain('= tick()');
    expect(discarded).not.toContain('rt.dispose(');
    const debug = lowerTs(checkSource(genericSource), { debug: true }).code;
    expect(debug).toContain('=EMPTY');
    expect(debug).toContain('rt.restored(value)');
    const branch = lowerTs(
        checkSource('fn choose(mut x) {if x { 1 } else { 2 }}\nchoose(true)'),
    ).code;
    expect(branch).toContain('if (x)');
    expect(branch).not.toContain('const matched');
    expect(branch).not.toContain('=>v)');
    const scope = lowerTs(checkSource('{let mut a = {let mut b = 1\nb}\n(a,2)}')).code;
    expect(scope).not.toContain('(()=>');
});

test('Stage 3 preserves effects, traps, snapshots, partial moves, restoration and yields', () => {
    gate(
        [
            {
                name: 'effectful direct arguments',
                source: 'fn tick(mut x) {try {print(x)} catch {IoError(_) -> ()}\n()}\n(tick("first"),tick("second"))',
            },
            {
                name: 'checked trap ordering',
                source: 'fn fail(mut x) {try {print(x)} catch {IoError(_) -> ()}\n1 / 0}\n(fail("first"),fail("second"))',
            },
            {
                name: 'mutable reads across writes and calls',
                source: 'fn inc(mut ~x) {x = x + 1}\n{let mut x = 3\nlet before = dup(~x)\ninc(~x)\nlet middle = dup(~x)\nx := 9\n(before,middle,x)}',
            },
            {
                name: 'constant tuple and record',
                source: '{let mut x = (1,true)\n{pair:x,empty:()}}',
            },
            {
                name: 'capture snapshot across write',
                source: '{let mut x = 3\nlet f = fn () x\nx = 9\n(f(),x)}',
            },
            {
                name: 'partial move and restore',
                source: '{let mut x = {a:1,b:2}\nlet mut a = x.a\nx.a = 9\n(a,x)}',
            },
            {
                name: 'swap rhs consumption',
                source: '{let mut x = {a:1,b:2}\nlet mut y = 9\nlet mut old = x.a := y\n(old,x)}',
            },
            {
                name: 'branch values',
                source: 'fn choose(mut x) {if x { (1,2) } else { (3,4) }}\n(choose(true),choose(false))',
            },
            {
                name: 'try keeps recursive catch destinations',
                source: 'fn loop(mut n) {try {if dup(~n) == 0 { 1 / 0 } else { loop(n - 1) }} catch {DivisionByZero -> 9}}\nloop(10)',
            },
            {
                name: 'deferred lens result',
                source: 'fn first(mut ~x) ~{let (a,b) = ~x\na}\n{let mut x = (1,2)\nfirst(~x) := 9\nx}',
            },
            {
                name: 'yielded argument ordering',
                source: '{let ch = chanNew()\nTask.detach(~async chanSend(ch,42))\n(chanRecv(ch),7)}',
            },
        ],
        'readability_stage3',
        [false, true],
    );
}, 180_000);

test('Stage 3 target fusion respects opaque reads and preceding effects in JavaScript too', () => {
    const ref = (id: string): Expression => ({ kind: 'reference', id, spelling: id });
    const local = (id: string, value: Expression): Statement => ({
        kind: 'local',
        id,
        spelling: id,
        value,
    });
    const call: Expression = {
        kind: 'call',
        callee: { kind: 'verbatim-literal', source: 'effect' },
        args: [],
    };
    const barrier: Statement[] = [
        local('x', call),
        local('y', { kind: 'opaque', source: 'native(x)' }),
        { kind: 'return', value: { kind: 'array', items: [ref('x'), ref('y')] } },
    ];
    const fused = printStatements(simplifyValues(barrier));
    expect(fused).toContain('const x = effect();');
    expect(fused).toContain('native(x)');
    // An earlier argument effect must not be evaluated before the initializer.
    const order: Statement[] = [
        local('x', call),
        { kind: 'return', value: { kind: 'array', items: [call, ref('x')] } },
    ];
    expect(simplifyValues(order)).toEqual(order);
    const immediate: Statement[] = [
        local('x', call),
        { kind: 'return', value: { kind: 'array', items: [ref('x'), call] } },
    ];
    expect(printStatements(simplifyValues(immediate))).toBe('return [effect(), effect()];\n');
});
