import { describe, expect, it } from 'bun:test';
import { throwProvenancePaths } from './backend/checked-source.ts';
import { runsAsync } from './backend/backends.ts';
import { rootDefinition as definitionIn } from './root-identity.ts';
import { siteLabel } from '../web/throw-labels.ts';
import { inspectSource as inspectApplication } from '../web/inspect.ts';
import { checkPlaygroundSource } from '../web/platform.ts';
import { compileWebWasm } from '../web/wasm-program.ts';
import { backends, defaultBackend, replEngine } from '../web/backends.ts';
import type { ReplCellEngine } from '../web/repl-protocol.ts';
import { runWasm, runWasmValue } from '../src/backends/wasm/run.ts';
import {
    playgroundMainPath,
    playgroundSourcePath,
    registerPlaygroundFiles,
} from '../web/bundled-platforms.ts';
import { starterExamples } from '../web/starter-examples.ts';
import { bundledPlaygroundFiles } from '../web/bundled-platform-files.ts';
import { readFileSync } from 'node:fs';

// These compiler fixtures inspect raw result expressions, not application entry points.
const inspectSource = (source: string, backend: Parameters<typeof inspectApplication>[1]) =>
    inspectApplication(source, backend, false);

/** The identity of a definition in custom source, which has the playground's own path. */
const rootDefinition = (name: string) => definitionIn(name, playgroundMainPath);

const inspectPure = (source: string, backend: Parameters<typeof inspectApplication>[1]) =>
    inspectApplication(source, backend, false, undefined, { pure: true });

it('selects TypeScript by default and runs only the REPL-capable backends', () => {
    expect(defaultBackend).toBe('ts');
    expect(Object.keys(backends)).toEqual(['reference', 'c', 'ts', 'go', 'wasm']);
    const capable = (Object.keys(backends) as (keyof typeof backends)[]).filter(
        (backend): backend is ReplCellEngine => backends[backend].replCapable,
    );
    expect(capable).toEqual(['reference', 'ts', 'wasm']);
    expect(backends.reference).toMatchObject({ label: 'Reference interpreter' });
    for (const backend of capable) expect(replEngine(backend)).toBe(backend);
    for (const backend of ['c', 'go'] as const) expect(replEngine(backend)).toBeUndefined();
});

it('inspects on the reference backend without lowering or generated code', () => {
    const source = 'fn identity(x) {x}\n(identity(42), identity(true))';
    const result = inspectPure(source, 'reference');
    expect(result.error).toBeUndefined();
    expect(result.typed).toStartWith('typed-ir 1');
    expect(result.typed).toContain(`unit ${rootDefinition('identity')}`);
    expect(result.linear).toContain('identity');
    expect(result.linearError).toBeUndefined();
    // The evaluator runs the checked program directly: no optimized or concrete IR, no code.
    expect(result.optimized).toBe('');
    expect(result.concrete).toBe('');
    expect(result.code).toBe('');
});

it('inspects the same source across C and Go emission profiles', () => {
    const source = 'fn identity(x) {x}\n(identity(42), identity(true))';
    const c = inspectPure(source, 'c');
    const go = inspectPure(source, 'go');
    for (const result of [c, go]) {
        expect(result.error).toBeUndefined();
        expect(result.typed).toStartWith('typed-ir 1');
        expect(result.typed).toContain(`unit ${rootDefinition('identity')}`);
        expect(result.linear).toContain('identity');
        expect(result.linearError).toBeUndefined();
        expect(result.concrete).toContain('concrete-ir 1');
    }
    expect(c.code).toContain('#include');
    expect(go.code).toStartWith('package main');
    expect(c.concrete).toContain('64bit little c11 native');
    expect(c.typed).toBe(go.typed);
});

it('reports invalid source without retaining compiled output', () => {
    const result = inspectSource('1 +', 'c');
    expect(result.error).toContain('syntax');
    expect(result.code).toBe('');
    expect(result.typed).toBe('');
    expect(result.linear).toBe('');
});

it('retains checked IR when a backend has no entry to emit', () => {
    const result = inspectPure('fn identity(x) {x}', 'go');
    expect(result.error).toContain('No top-level expression');
    expect(result.typed).toContain(`unit ${rootDefinition('identity')}`);
    expect(result.linear).toContain('identity');
    expect(result.code).toBe('');
});

import { starterExamples as playgroundExamples } from '../web/starter-examples.ts';
for (const [name, sample] of Object.entries(playgroundExamples)) {
    it(`checks the ${name} playground example under every backend`, () => {
        for (const backend of ['reference', 'c', 'go', 'wasm', 'ts'] as const) {
            const result = inspectApplication(sample.source, backend);
            expect(result.error).toBeUndefined();
            expect(result.items.map((item) => item.name)).toEqual(
                name === 'hello'
                    ? ['greet', 'main']
                    : name === 'repl'
                      ? ['base', 'inc', 'main']
                      : ['identity', 'main'],
            );
            const main = result.items.find((item) => item.name === 'main')!;
            expect(main.effects).toEqual(['Console.Stdout']);
            expect(result.effectProvenance.definitions).toContainEqual(
                expect.objectContaining({ id: main.id, name: 'main' }),
            );
        }
    });
}

it('summarizes each top-level item with its inferred type and source position', () => {
    const source = 'fn identity(x) {x}\n(identity(42), identity(true))';
    const result = inspectSource(source, 'c');
    expect(result.items).toEqual([
        {
            name: 'identity',
            kind: 'function',
            type: '(a) ={![]}> a where Copyable(a)',
            loc: 0,
            id: rootDefinition('identity'),
        },
        {
            name: 'entry',
            kind: 'entry',
            type: '(Int, Bool)',
            loc: source.indexOf('(identity'),
        },
    ]);
    // A constant is for dual mode.
    const dual = 'const answer = 42\n{answer}';
    const constant = inspectSource(dual, 'c');
    expect(constant.items[0]).toEqual({
        name: 'answer',
        kind: 'constant',
        type: 'Int',
        loc: dual.indexOf('const'),
        id: rootDefinition('answer'),
    });
    const invalid = inspectSource('1 + true', 'c');
    expect(invalid.items).toEqual([]);
});

it('abbreviates a closed row of thrown errors and keeps its cases', () => {
    const result = inspectSource('fn fail() { throw Boom }\n{0}', 'c');
    const item = result.items[0]!;
    expect(item.type).toBe('() ={[1 Exception], ![]}> mut a');
    expect(item.throws).toEqual([{ name: 'Boom', type: 'Boom' }]);
    expect(item.type.slice(item.throwsSpan![0], item.throwsSpan![1])).toBe('[1 Exception]');
    const many = inspectSource('fn fail() { throw Boom }\nfn again() { fail() }\n{0}', 'c');
    expect(many.items[1]!.type).toBe('() ={[1 Exception], ![]}> mut a');
});

it('traces a directly thrown case to its throw line', () => {
    const result = inspectSource('fn fail() { throw Boom }\n{0}', 'c');
    const item = result.items[0]!;
    expect(item.id).toBe(rootDefinition('fail'));
    const paths = throwProvenancePaths(result.throwProvenance, item.id!, 'Boom');
    expect(paths).toHaveLength(1);
    expect(paths[0]!.end).toEqual({ kind: 'throw', definition: rootDefinition('fail') });
    expect(paths[0]!.steps).toMatchObject([
        { owner: rootDefinition('fail'), site: { kind: 'throw', line: 1, column: 13 } },
    ]);
});

it('follows a call edge to the definition that throws', () => {
    const source = 'fn f() { throw Boom }\nfn g() { f() }\n{0}';
    const result = inspectSource(source, 'c');
    const g = result.items[1]!;
    const paths = throwProvenancePaths(result.throwProvenance, g.id!, 'Boom');
    expect(paths).toHaveLength(1);
    expect(paths[0]!.steps.map((step) => step.site.kind)).toEqual(['call', 'throw']);
    expect(paths[0]!.steps[0]!.site).toMatchObject({
        kind: 'call',
        line: 2,
        callee: { kind: 'definition', id: rootDefinition('f'), name: 'f' },
    });
    expect(paths[0]!.end).toEqual({ kind: 'throw', definition: rootDefinition('f') });
});

it('ends a builtin call at the builtin and keeps its call line', () => {
    const result = inspectSource('fn f(x) { panic(x) }\n{0}', 'c');
    const item = result.items[0]!;
    expect(item.throws).toEqual([{ name: 'Panic', type: 'Panic(String)' }]);
    const paths = throwProvenancePaths(result.throwProvenance, item.id!, 'Panic');
    expect(paths).toHaveLength(1);
    expect(paths[0]!.steps[0]!.site).toMatchObject({ kind: 'call', line: 1 });
    expect(paths[0]!.end).toEqual({ kind: 'builtin', id: 'native/panic', name: 'panic' });
});

it('names an operator builtin by its spelling', () => {
    for (const [source, id, name] of [
        ['fn f(y) { 7 % y }\n{0}', 'native/%', '%'],
        ['fn f(x, y) { x / y }\n{0}', 'native//', '/'],
    ] as const) {
        const result = inspectSource(source, 'c');
        const item = result.items[0]!;
        expect(item.throws).toEqual([{ name: 'DivisionByZero', type: 'DivisionByZero' }]);
        const paths = throwProvenancePaths(result.throwProvenance, item.id!, 'DivisionByZero');
        expect(paths).toHaveLength(1);
        expect(paths[0]!.steps[0]!.site).toMatchObject({
            kind: 'call',
            callee: { kind: 'builtin', id, name },
        });
        expect(paths[0]!.end).toEqual({ kind: 'builtin', id, name });
    }
});

it('reports a declared case with no throw site', () => {
    const source =
        'fail :: (Bool) ={[Boom, Zap]}> Int\nfn fail(x) { if x { throw Boom } else { 1 } }\n{0}';
    const result = inspectSource(source, 'c');
    const item = result.items[0]!;
    expect(item.throws?.map((thrown) => thrown.name)).toEqual(['Boom', 'Zap']);
    const paths = throwProvenancePaths(result.throwProvenance, item.id!, 'Zap');
    expect(paths).toEqual([
        { case: 'Zap', steps: [], end: { kind: 'declared', definition: rootDefinition('fail') } },
    ]);
});

it('follows an uncaught `try` back to the original throw', () => {
    const source =
        'fn two(n) { if n < 1 { throw A } else { throw B } }\nfn f(n) {\n try { two(n) } catch {\n A -> 0\n }\n}\n{0}';
    const result = inspectSource(source, 'c');
    const f = result.items[1]!;
    expect(f.throws).toEqual([{ name: 'B', type: 'B' }]);
    const paths = throwProvenancePaths(result.throwProvenance, f.id!, 'B');
    expect(paths).toHaveLength(1);
    expect(paths[0]!.steps.map((step) => step.site.kind)).toEqual(['call', 'throw']);
    expect(paths[0]!.steps[0]!.site).toMatchObject({ kind: 'call', line: 3 });
    expect(paths[0]!.end).toEqual({ kind: 'throw', definition: rootDefinition('two') });
});

it('checks dual source by default', () => {
    const dual = '{let mut x = 1\nx := 2\nx}';
    const dualResult = inspectSource(dual, 'go');
    expect(dualResult.error).toBeUndefined();
    expect(dualResult.linear).toBe('');
    expect(dualResult.linearError).toBeUndefined();
    expect(dualResult.typed).toContain('typed-ir 1');
});

describe('thrown errors that arrive through a function a call is given', () => {
    const boom = 'fn boom() { throw Boom }\n';
    const apply = 'fn apply(f) { f() }\n';
    const log =
        'alias Log = {log: () ={[Boom]}> Int}\nwork :: () ={Log, [Boom]}> Int\nfn work() { #log() }\n';
    /** Each route of `h`'s Boom, as the panel words its steps, then how it ends. */
    const routes = (source: string) => {
        const result = inspectSource(`${source}\n{1}`, 'c');
        expect(result.error).toBeUndefined();
        const names = new Map(result.throwProvenance.definitions.map((d) => [d.id, d.name]));
        const h = result.items.find((item) => item.name === 'h')!;
        return throwProvenancePaths(result.throwProvenance, h.id!, 'Boom').map((path) => [
            ...path.steps.map((step) => siteLabel(names.get(step.owner)!, step.site, names)),
            path.end.kind,
        ]);
    };
    const thrown = ['`boom` throws here', 'throw'];

    it.each([
        [
            'a named callback',
            `${boom}${apply}fn h() { apply(boom) }`,
            [['`h` passes `boom` to `apply`', ...thrown]],
        ],
        [
            'an inline closure that calls',
            `${boom}${apply}fn h() { apply(fn () boom()) }`,
            [['`h` passes a closure to `apply`', '`h` calls `boom`', ...thrown]],
        ],
        [
            'an inline closure that throws',
            `${apply}fn h() { apply(fn () { throw Boom }) }`,
            [['`h` passes a closure to `apply`', '`h` throws here', 'throw']],
        ],
        [
            'a callback forwarded on',
            `${boom}${apply}fn again(g) { apply(g) }\nfn h() { again(boom) }`,
            [['`h` passes `boom` to `again`', ...thrown]],
        ],
        [
            'a callback caught partly and rethrown',
            `${boom}${apply}fn h() { try { apply(boom)\n throw Zap } catch { Zap -> 1 } }`,
            [['`h` passes `boom` to `apply`', ...thrown]],
        ],
        [
            'a callee that also takes a value it never calls',
            `${boom}fn pick(f, x) { f() }\nfn h() { pick(boom, boom) }`,
            [['`h` passes `boom` to `pick`', ...thrown]],
        ],
        [
            'a callee that throws it by itself',
            `${boom}fn keep(f) { f() + boom() }\nfn zero() 0\nfn h() { keep(zero) }`,
            [['`h` calls `keep`', '`keep` calls `boom`', ...thrown]],
        ],
        [
            'a callee that gives the callback to a function it is given',
            `${boom}${apply}fn go(k) { k(boom) }\nfn h() { go(apply) }`,
            [['`h` calls `go`', 'callback']],
        ],
        [
            'a local function, which is not followed',
            `${boom}${apply}fn h() { let mut g = boom\n apply(g) }`,
            [['`h` passes `g` to `apply`', 'unknown']],
        ],
        [
            'a dependency called directly',
            `${boom}fn h() { inject log = boom\n #log() }`,
            [['`h` calls dependency `log`, injected as `boom`', ...thrown]],
        ],
        [
            'a field of a dependency',
            `${boom}fn h() { inject r = {log: boom}\n #r.log() }`,
            [['`h` calls dependency `r`, injected as `boom`', ...thrown]],
        ],
        [
            'a dependency of the callee',
            `${boom}${log}fn h() { inject log = boom\n work() }`,
            [
                ['`h` calls `work`', '`work` calls `#log`', 'unknown'],
                ['`h` calls `work` with `boom` injected as `log`', ...thrown],
            ],
        ],
        [
            'an inline closure as a dependency',
            'fn h() { inject log = fn () { throw Boom }\n #log() }',
            [['`h` calls dependency `log`, injected as a closure', '`h` throws here', 'throw']],
        ],
    ])('%s', (_, source, expected) => expect(routes(source)).toEqual(expected));

    it('ends a builtin given as a callback at the builtin', () => {
        const result = inspectSource('fn app(f) { f("x") }\nfn h() { app(panic) }\n{0}', 'c');
        const paths = throwProvenancePaths(result.throwProvenance, result.items[1]!.id!, 'Panic');
        expect(paths.map((path) => path.end)).toEqual([
            { kind: 'builtin', id: 'native/panic', name: 'panic' },
        ]);
    });
});

describe('Direct Wasm inspection', () => {
    const hello = starterExamples.hello.source;

    it('keeps the Direct Wasm selector identity', () => {
        expect(backends.wasm).toMatchObject({ label: 'Direct Wasm', extension: 'wat' });
        expect(backends.wasm.target.abi).toBe('wasm');
        expect(backends.wasm.target.runtime).toBe('wasm-browser');
    });

    it('shows WAT over the checked IR', () => {
        const source = 'fn identity(x) {x}\n(identity(42), identity(true))';
        const wat = inspectSource(source, 'wasm');
        expect(wat.error).toBeUndefined();
        expect(wat.code).toStartWith('(module');
        expect(wat.code).toContain('(export "main"');
        expect(wat.code).not.toContain('#include');
        expect(wat.concrete).toContain('concrete-ir 1');
        expect(wat.concrete).toContain('32bit little wasm wasm-browser');
    });

    it('inspects the Hello starter as a status entry and emits valid bytes', () => {
        const result = inspectApplication(hello, 'wasm');
        expect(result.error).toBeUndefined();
        expect(result.items.map((item) => item.name)).toEqual(['greet', 'main']);
        // A status entry returns an i32 and never writes the result protocol.
        expect(result.code).toMatch(/\(func \$main[^\n]*\(result i32\)/);

        const checked = checkPlaygroundSource(hello);
        let wat = '';
        const compiled = compileWebWasm(checked, 'status', { onLowered: () => (wat = 'seen') });
        expect(wat).toBe('seen');
        expect(WebAssembly.validate(compiled.bytes)).toBe(true);
        const run = runWasm(compiled.bytes);
        expect(run.status).toBe(0);
        expect(run.text).toBe('Hello, world!\n');
    });

    it('inspects a raw expression as a value entry', () => {
        const result = inspectSource('1 + 2', 'wasm');
        expect(result.error).toBeUndefined();
        expect(result.code).not.toMatch(/\(func \$main[^\n]*\(result i32\)/);
        const checked = checkPlaygroundSource('1 + 2', {}, false);
        const compiled = compileWebWasm(checked, 'value');
        expect(WebAssembly.validate(compiled.bytes)).toBe(true);
        expect(runWasmValue(compiled.bytes).value).toBe(3n);
    });

    it('does not mistake a value for a status', () => {
        const checked = checkPlaygroundSource('"text"', {}, false);
        expect(() => compileWebWasm(checked, 'status')).toThrow();
        expect(WebAssembly.validate(compileWebWasm(checked, 'value').bytes)).toBe(true);
    });

    it('reports a missing entry and keeps the checked views', () => {
        const result = inspectPure('fn identity(x) {x}', 'wasm');
        expect(result.error).toContain('missing-entry');
        expect(result.typed).toContain(`unit ${rootDefinition('identity')}`);
        expect(result.linear).toContain('identity');
        expect(result.code).toBe('');
    });

    it('keeps checked and optimized IR when lowering rejects the entry', () => {
        const result = inspectPure('fn f(x) {x}\nf', 'wasm');
        expect(result.error).toContain('unsupported-representation');
        expect(result.typed).toContain(`unit ${rootDefinition('f')}`);
        expect(result.linear).toContain('f');
        expect(result.optimized).not.toBe('');
        expect(result.code).toBe('');
    });

    it('rejects a bundled platform before lowering and names it', () => {
        const source = readFileSync(
            new URL('../examples/programs/mandelbrot.lm', import.meta.url),
            'utf8',
        );
        const checked = checkPlaygroundSource(source, {
            path: playgroundSourcePath('examples/programs/mandelbrot.lm'),
        });
        expect(checked.hosted?.platform).toBe('local:demo-io');
        let lowered = false;
        expect(() =>
            compileWebWasm(checked, 'status', {
                onOptimized: () => (lowered = true),
            }),
        ).toThrow(/demo-io/);
        expect(lowered).toBe(false);
        const result = inspectApplication(
            source,
            'wasm',
            true,
            playgroundSourcePath('examples/programs/mandelbrot.lm'),
        );
        expect(result.error).toContain('demo-io');
        expect(result.typed).toContain('typed-ir 1');
        expect(result.code).toBe('');
    });

    it('shows WAT, optimized IR and concrete IR for the game-2d boundary program', () => {
        const file = 'examples/platforms/game-2d/apps/empty.lm';
        const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
        const result = inspectApplication(source, 'wasm', true, playgroundSourcePath(file));
        expect(result.error).toBeUndefined();
        expect(result.code).toStartWith('(module');
        expect(result.code).toContain('(export "entry_0"');
        expect(result.code).toContain('(export "entry_1"');
        expect(result.code).toContain('(export "entry_2"');
        expect(result.code).toContain('(memory 1 1024)');
        expect(result.code).not.toContain('cannot be shown');
        expect(result.optimized).toStartWith('optimized v3');
        expect(result.optimized).toContain('passes=enabled');
        expect(result.concrete).toContain('concrete-ir 1');
        expect(result.concrete).toContain('32bit little wasm wasm-direct-browser');
        expect(result.concrete).not.toBe('');
    });

    it('reports a boundary diagnostic for a game-2d State holding a function', () => {
        const file = 'examples/platforms/game-2d/apps/empty.lm';
        const original = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
        const source = original
            .replace(
                'type State = {ticks: Int}',
                'type State = {ticks: Int, bump: (Int) ={![]}> Int}',
            )
            .replace(
                'fn init(): State { State.{ticks: 0} }',
                'fn init(): State { State.{ticks: 0, bump: fn (n) { n + 1 }} }',
            );
        expect(source).not.toBe(original);
        const result = inspectApplication(source, 'wasm', true, playgroundSourcePath(file));
        expect(result.error).toContain('boundary/function-field');
        expect(result.error).toContain('function values cannot cross the foreign boundary');
        expect(result.error).not.toContain('wasm-direct adapter');
        expect(result.error).not.toContain('cannot be shown');
        expect(result.typed).toContain('typed-ir 1');
        expect(result.code).toBe('');
    });

    it('reports invalid source without compiled output', () => {
        const result = inspectSource('1 +', 'wasm');
        expect(result.error).toContain('syntax');
        expect(result.code).toBe('');
        expect(result.concrete).toBe('');
    });
});

describe('platform applications emit native source', () => {
    const path = playgroundSourcePath('examples/programs/mandelbrot.lm');
    const source = readFileSync(
        new URL('../examples/programs/mandelbrot.lm', import.meta.url),
        'utf8',
    );

    it('emits C with the adapter bindings instead of a stub', () => {
        const result = inspectApplication(source, 'c', true, path);
        expect(result.error).toBeUndefined();
        expect(result.code).not.toContain('playground assembles none');
        expect(result.code).toContain('laminar_generated/bindings.h');
        expect(result.code).toContain('laminar_generated/program.c');
        // The demo-io adapter's C symbols (derived from `File.writeBytes`) are what the program calls.
        expect(result.code).toContain('file_write_bytes');
        expect(result.code).toContain('#include');
        expect(result.optimized).not.toBe('');
        expect(result.concrete).toContain('concrete-ir 1');
    });

    it('emits Go with the adapter bindings', () => {
        const result = inspectApplication(source, 'go', true, path);
        expect(result.error).toBeUndefined();
        expect(result.code).toContain('laminar_generated/bindings/bindings.go');
        expect(result.code).toContain('package ');
        expect(result.code).not.toContain('playground assembles none');
    });

    it('emits C for a platform whose values cross unchanged (ABI 3)', () => {
        const file = 'examples/platforms/game-2d/apps/pong.lm';
        const pong = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
        const result = inspectApplication(pong, 'c', true, playgroundSourcePath(file));
        expect(result.error).toBeUndefined();
        expect(result.code).toContain(
            'lm_status platform_step(lm_instance *instance, lm_State *a0',
        );
    });

    it('still checks and emits TypeScript for the same program', () => {
        const result = inspectApplication(source, 'ts', true, path);
        expect(result.error).toBeUndefined();
        expect(result.code).not.toBe('');
    });

    it('keeps the explicit Direct Wasm refusal, naming the adapter and host limit', () => {
        const result = inspectApplication(source, 'wasm', true, path);
        expect(result.error).toContain('wasm-direct adapter');
        expect(result.error).toContain('--target wasm');
        expect(result.code).toBe('');
    });
});

describe('compile-only platform applications', () => {
    const path = playgroundSourcePath('examples/servers/server.lm');
    const server = readFileSync(new URL('../examples/servers/server.lm', import.meta.url), 'utf8');

    it('check and emit without a browser host, relative to the document path', () => {
        const ts = inspectApplication(server, 'ts', true, path);
        expect(ts.error).toBeUndefined();
        expect(ts.typed).toContain('typed-ir 1');
        expect(ts.code).not.toBe('');
        const conformance = readFileSync(
            new URL('../examples/platforms/demo-net/apps/conformance.lm', import.meta.url),
            'utf8',
        );
        const go = inspectApplication(
            conformance,
            'go',
            true,
            playgroundSourcePath('examples/platforms/demo-net/apps/conformance.lm'),
        );
        if (runsAsync('go')) {
            expect(go.error).toBeUndefined();
            expect(go.code).toContain('package ');
        } else expect(go.error).toContain('`async` starts a task');
    });

    it('reports a platform or import that is not in the project tree, not a host message', () => {
        const missing = inspectApplication('app { pf: platform "./nowhere" }\n1', 'ts');
        expect(missing.error).toContain('not part of the playground');
        expect(missing.error).not.toContain('needs a platform');
        const imported = inspectApplication('import Stack\n1', 'ts', false, undefined, {
            overlay: {},
        });
        expect(imported.error).toContain('imports `Stack`');
    });
});

describe('highlights', () => {
    /** Each highlight as the text it covers, its modifiers and its description. */
    const named = (source: string, result: ReturnType<typeof inspectApplication>) =>
        result.highlights!.map(({ span, modifiers, description }) => [
            source.slice(span.start, span.end),
            modifiers.join(' '),
            description,
        ]);
    const pureText = 'no effects or errors of its own';

    it('names every variable and function of a plain document', () => {
        const source = [
            'type T = [A, B(Int)]',
            'const answer = 42',
            'fn boom(x: Int) { if x == 0 { throw Bad } else { x } }',
            'fn main() {',
            '    let mut total = answer',
            '    let view = ~total',
            '    let held = boom',
            '    let made = T.B(held(view))',
            '    Console.print("😀 ${view}")',
            '}',
        ].join('\n');
        const result = inspectApplication(source, 'reference');
        expect(result.error).toBeUndefined();
        // Neither the type nor its constructors are listed.
        expect(named(source, result)).toEqual([
            ['answer', '', 'shared: Int'],
            ['boom', 'throwing', 'throws Bad'],
            ['x', '', 'shared: Int'],
            ['x', '', 'shared: Int'],
            ['x', '', 'shared: Int'],
            ['main', 'effectful throwing', 'performs Console.Stdout; throws Bad, IoError'],
            ['total', 'mutable', 'mut: Int'],
            ['answer', '', 'shared: Int'],
            ['view', 'lens mutable', 'mut lens: Int'],
            ['total', 'mutable', 'mut: Int'],
            ['held', 'throwing', 'throws Bad'],
            ['boom', 'throwing', 'throws Bad'],
            ['made', '', 'shared: T'],
            ['held', 'throwing', 'throws Bad'],
            ['view', 'lens mutable', 'mut lens: Int'],
            ['print', 'effectful throwing', 'performs Console.Stdout; throws IoError'],
            ['view', 'lens mutable', 'mut lens: Int'],
        ]);
        const kinds = new Map(
            result.highlights!.map(({ span, kind }) => [source.slice(span.start, span.end), kind]),
        );
        expect([kinds.get('held'), kinds.get('view')]).toEqual(['function', 'variable']);
    });

    it('keeps them in place for a bundled platform application', () => {
        const source = readFileSync(
            new URL('../examples/programs/mandelbrot.lm', import.meta.url),
            'utf8',
        );
        const result = inspectApplication(
            source,
            'wasm',
            true,
            playgroundSourcePath('examples/programs/mandelbrot.lm'),
        );
        // The backend refuses this platform, after the highlights are made.
        expect(result.error).toContain('demo-io');
        const found = named(source, result);
        expect(found).toContainEqual(['bytes', 'lens mutable', 'mut lens: Vector(Int)']);
        expect(found).toContainEqual([
            'print',
            'effectful throwing',
            'performs Console.Stdout; throws IoError',
        ]);
        // The linked entry is past the document, and every span is one written name.
        for (const { span } of result.highlights!)
            expect(source.slice(span.start, span.end)).toMatch(/^[A-Za-z_]\w*$/);
        const last = result.highlights!.at(-1)!;
        expect(last.span.end).toBeLessThanOrEqual(source.length);
    });

    it('does not mark `mut` in pure syntax', () => {
        const source = 'fn f(x) { x }\n{let a = 1\n let v = ~a\n v := v + 1\n f(v)}';
        const result = inspectPure(source, 'reference');
        expect(result.error).toBeUndefined();
        const found = named(source, result);
        expect(found).toContainEqual(['f', '', pureText]);
        expect(found).toContainEqual(['a', '', 'Int']);
        expect(found).toContainEqual(['v', 'lens', 'lens: Int']);
        expect(found.flatMap(([, modifiers]) => modifiers)).not.toContain('mutable');
    });

    it('keeps those of other definitions beside a type error', () => {
        const source = 'fn bad() { 1 + true }\nfn good(n: Int) { n }\nfn main() { () }';
        const result = inspectApplication(source, 'reference');
        expect(result.error).toContain('type-mismatch');
        expect(named(source, result)).toEqual([
            ['good', '', pureText],
            ['n', '', 'shared: Int'],
            ['n', '', 'shared: Int'],
            ['main', '', pureText],
        ]);
    });

    it('has none when the check fails outright', () => {
        expect(inspectApplication('fn main( {', 'ts').highlights).toBeUndefined();
    });

    it('follows the names when an edit moves checked definitions', () => {
        const source = 'fn f(mut x) { x := 1 }\nfn main() { let mut a = 0\n f(a)\n () }';
        const before = inspectApplication(source, 'reference').highlights!;
        const added = '// a comment\n';
        const after = inspectApplication(added + source, 'reference').highlights!;
        expect(after).toEqual(
            before.map((one) => ({
                ...one,
                span: {
                    start: one.span.start + added.length,
                    end: one.span.end + added.length,
                },
            })),
        );
    });
});

it('inspects an edited transitive peer with the entry root and retains clean checks', () => {
    const path = '/playground/overlay-inspect/main.lm';
    const peer = '/playground/overlay-inspect/OverlayValue.lm';
    const original = 'type OverlayValue = []\nimpl OverlayValue { fn value() { 13579 } }';
    registerPlaygroundFiles({
        '/playground/overlay-inspect/nested/OverlayHelper.lm':
            'import OverlayValue\ntype OverlayHelper = []\nimpl OverlayHelper { fn value() { OverlayValue.value() } }',
        [peer]: original,
    });
    const source =
        'import ./nested/OverlayHelper\nfn main() { Console.print("${OverlayHelper.value()}") }';
    const clean = inspectApplication(source, 'ts', true, path);
    expect(clean.error).toBeUndefined();
    expect(clean.code).toContain('13579');
    const changed = inspectApplication(source, 'ts', true, path, {
        overlay: { [peer]: original.replace('13579', '24680') },
    });
    expect(changed.error).toBeUndefined();
    expect(changed.code).toContain('24680');
    const broken = inspectApplication(source, 'ts', true, path, {
        overlay: { [peer]: original.replace('13579', 'nowhere()') },
    });
    expect(broken.error).toContain('nowhere');
    expect(broken.diagnosticLocations).toContainEqual(expect.objectContaining({ path: peer }));
    expect(inspectApplication(source, 'ts', true, path).code).toBe(clean.code);
});

it('reports diagnostics in the edited bundled contract and link files', () => {
    const file = 'examples/platforms/game-2d/apps/empty.lm';
    const path = playgroundSourcePath(file);
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const root = '/playground/platforms/game-2d/platform';
    const contract = `${root}/platform.lm`;
    const link = `${root}/entry.lm`;
    const brokenContract = inspectApplication(source, 'ts', true, path, {
        overlay: { [contract]: 'not a contract!' },
    });
    expect(brokenContract.diagnosticLocations).toContainEqual(
        expect.objectContaining({ path: contract }),
    );
    const brokenLink = inspectApplication(source, 'ts', true, path, {
        overlay: {
            [link]: bundledPlaygroundFiles[link]!.replace(
                'Driver.configureBrowser(platformConfig())',
                'missingLinkFunction()',
            ),
        },
    });
    expect(brokenLink.error).toContain('missingLinkFunction');
    expect(brokenLink.diagnosticLocations).toContainEqual(expect.objectContaining({ path: link }));
});
