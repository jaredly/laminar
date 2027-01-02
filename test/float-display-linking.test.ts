import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectTarget } from '@/src/backend/host.ts';
import { goTarget } from '@/src/backend/target.ts';
import { buildAndRun } from '@/src/backends/c/build.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { bundledMembers } from '@/src/bundled-members.ts';
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { printConcreteProgram } from '@/src/concrete-ir/print-concrete.ts';
import { verifyConcreteProgram } from '@/src/concrete-ir/verify-concrete.ts';
import { builtinInfos } from '@/src/frontend/builtin-docs.ts';
import { floatDisplayModuleId } from '@/src/frontend/float-display-library.ts';
import { ItemCache, sessionOf } from '@/src/item-cache.ts';
import { executionEnabled } from './backend/backends.ts';
import { checkedEntry, returned } from './backend/checked-entry.ts';
import {
    checkSource,
    compileLibrary,
    compileSource,
    compileWasmSource,
} from './backend/checked-source.ts';
import { cTestTarget } from './backend/test-target.ts';

// Which programs have the bundled definition of Float display, before any backend calls it. What the
// two functions give is for test/float-display.test.ts. Bun tests set LAMINAR_VERIFY_IR, so every
// program here is verified too.

type Options = { optimize?: boolean; cache?: ItemCache };
const backends = ['c', 'go', 'wasm'] as const;
type Backend = (typeof backends)[number];

function compile(backend: Backend, source: string, { optimize = true, cache }: Options = {}) {
    const options = {
        optimization: { optimize },
        ...(cache ? { session: sessionOf(cache) } : {}),
    };
    if (backend === 'wasm') {
        const { bytes, concrete } = compileWasmSource(source, options);
        return { output: Buffer.from(bytes).toString('base64'), concrete };
    }
    const target = backend === 'c' ? cTestTarget() : goTarget('test');
    const { code, concrete } = compileSource(source, { ...options, target });
    return { output: code, concrete };
}

/** What each specialized unit of the library was made from, by its ID. */
const fromLibrary = (program: ConcreteProgram) => {
    const module = `${encodeURIComponent(floatDisplayModuleId)}/`;
    return new Map(
        program.semantic.instances
            .filter((i) => i.source.includes(module))
            .map((i) => [i.id, i.source]),
    );
};
const kinds = (program: ConcreteProgram) => Object.keys(program.floatDisplay ?? {});

const assertion = (left: string, right: string) =>
    `try { assertEqual(${left}, ${right})\n "" } catch { AssertionFailed(text) -> text }`;

const showsBoth = `{ let text = ${assertion('1.5', '2.5')}\n"\${0.5} \${text}" }`;

const appended = (value: string) => `{ let mut out = StringBuilder.empty()
  StringBuilder.append(~out, ${value})
  StringBuilder.take(~out) }`;

const programs: { name: string; source: string; needs: string[] }[] = [
    { name: 'an interpolated Float', source: '"${1.5}"', needs: ['display'] },
    {
        name: 'a Float shown only by a generic function',
        source: 'fn show(x) { "<${x}>" }\n(show(1), show(1.5))',
        needs: ['display'],
    },
    {
        name: 'a Float in a nested tuple',
        source: '"${(1, (2.5, true))}"',
        needs: ['display'],
    },
    {
        name: 'a Float shown by a closure',
        source: '{ let show = fn (x) { "${x}" }\nshow(2.5) }',
        needs: ['display'],
    },
    {
        name: 'a caught Float',
        source: 'fn fail() { throw Bad(1.5) }\ntry { fail()\n "" } catch { Bad(x) -> "${x}" }',
        needs: ['display'],
    },
    {
        name: 'a Float appended to a string builder',
        source: appended('1.5'),
        needs: ['display'],
    },
    {
        name: 'a Float in a tuple appended by a generic function',
        source: `fn add(mut ~out, x) { StringBuilder.append(~out, x) }
{ let mut out = StringBuilder.empty()
  add(~out, ("a", 1.5))
  StringBuilder.take(~out) }`,
        needs: ['display'],
    },
    {
        name: 'other values appended to a string builder',
        source: appended('(1, true)'),
        needs: [],
    },
    {
        name: 'an assertion about Floats',
        source: assertion('1.5', '2.5'),
        needs: ['literal'],
    },
    {
        name: 'an assertion about a list that holds Floats',
        source: assertion('[(1, 1.5)]', '[(1, 2.5)]'),
        needs: ['literal'],
    },
    {
        name: 'both',
        source: showsBoth,
        needs: ['display', 'literal'],
    },
    {
        name: 'Ints, Bools, Chars and Strings',
        source: 'fn show(x) { "${x}" }\n(show(1), show(true), show("a"), "${(1, false)}")',
        needs: [],
    },
    { name: 'Float arithmetic', source: 'Float.sqrt(1.5 + 2.0) > 3.0', needs: [] },
    {
        name: 'a generic function that is given no Float',
        source: 'fn show(x) { "${x}" }\n{ let held = 1.5\nif held > 1.0 { show(1) } else { "" } }',
        needs: [],
    },
    { name: 'an assertion about Ints', source: assertion('[1]', '[2]'), needs: [] },
];

describe('which functions a program has', () => {
    for (const { name, source, needs } of programs)
        for (const optimize of [true, false])
            test(`${name}${optimize ? '' : ', without optimization'}`, () => {
                for (const backend of backends) {
                    const program = compile(backend, checkedEntry(source), { optimize }).concrete();
                    expect(kinds(program)).toEqual(needs);
                    const library = fromLibrary(program);
                    if (!needs.length) expect(library.size).toBe(0);
                    for (const [kind, id] of Object.entries(program.floatDisplay ?? {})) {
                        const code = program.code.find((c) => c.id === id)!;
                        expect(library.get(code.unit)).toEndWith(`%40${kind}`);
                        expect(code.parameters).toHaveLength(1);
                        expect(code.captures).toEqual([]);
                    }
                }
            });

    test('C and Go print the result of an entry, and the host of Wasm does', () => {
        for (const source of ['1.5 + 2.0', '(1, 2.5)']) {
            expect(kinds(compile('c', source).concrete())).toEqual(['display']);
            expect(kinds(compile('go', source).concrete())).toEqual(['display']);
            expect(kinds(compile('wasm', source).concrete())).toEqual([]);
        }
    });

    test('a library for C hosts has them for what its exports show', () => {
        for (const [source, needs] of [
            ['fn main(x: Float) { "${x}" }', ['display']],
            ['fn main(x: Float) { x + 1.0 }', []],
        ] as const) {
            const target = cTestTarget();
            const library = compileLibrary(source, { target, exports: [{ name: 'main' }] });
            expect(kinds(library.concrete)).toEqual([...needs]);
        }
    });
});

test('nothing in the source language names the functions', () => {
    expect(bundledMembers().libraries.some((l) => l.moduleId === floatDisplayModuleId)).toBe(false);
    expect(builtinInfos().map((i) => i.name)).not.toContain('display');
    for (const name of ['display', 'literal', 'Float.display'])
        expect(() => checkSource(`${name}(1.5)`)).toThrow();
});

test('a program may have functions of the same names', () => {
    const source = 'fn display(x: Int) { x + 1 }\nfn literal(x: Int) { x }\n"${display(1)} ${1.5}"';
    for (const backend of backends)
        expect(kinds(compile(backend, source).concrete())).toEqual(['display']);
});

test('the output is the same from a cache as without one', () => {
    for (const backend of backends)
        for (const source of ['fn show(x) { "${x}" }\nshow(1.5)', assertion('1.5', '2.5')]) {
            const entry = checkedEntry(source);
            const alone = compile(backend, entry);
            const cache = new ItemCache();
            for (let time = 0; time < 2; time++) {
                const cached = compile(backend, entry, { cache });
                expect(cached.output).toBe(alone.output);
                expect(cached.concrete().floatDisplay).toEqual(alone.concrete().floatDisplay);
            }
        }
});

test('the printed program names the functions', () => {
    const program = compile('c', '{ let _ = show("${1.5}")\n1 }\nfn show(x) { x }').concrete();
    const plain = compile('c', '1').concrete();
    expect(printConcreteProgram(program)).toMatch(/^\s*float-display display \S+$/m);
    expect(printConcreteProgram(plain)).not.toContain('float-display');
});

describe('the verifier', () => {
    const entry = checkedEntry(showsBoth);
    const changed = (change: (program: ConcreteProgram) => void) => {
        const program = structuredClone(compile('go', entry).concrete());
        change(program);
        return () => verifyConcreteProgram(program);
    };
    test('accepts the program as it is', () => {
        expect(changed(() => {})).not.toThrow();
    });
    test('rejects a program that does not record what it has', () => {
        expect(changed((p) => delete p.floatDisplay)).toThrow('Float display');
    });
    test('rejects one function in the place of the other', () => {
        const swap = (p: ConcreteProgram) => {
            const { display, literal } = p.floatDisplay!;
            p.floatDisplay = { display: literal!, literal: display! };
        };
        expect(changed(swap)).toThrow('Float display');
    });
    test('rejects a program that shows a Float and has nothing to show it', () => {
        for (const kind of ['display', 'literal'] as const)
            expect(
                changed((p) => {
                    for (const holder of [p, p.analysis, p.semantic]) {
                        const { [kind]: _, ...rest } = holder.floatDisplay!;
                        holder.floatDisplay = rest;
                    }
                }),
            ).toThrow();
    });
});

describe('a program that has the functions and calls neither runs as before', () => {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-float-linking-'));
    afterAll(() => rmSync(directory, { recursive: true, force: true }));
    const source = checkedEntry(showsBoth);
    const result = [returned('0.5 assertEqual failed\n  actual:   1.5\n  expected: 2.5')];

    test('Wasm', () => {
        expect(runWasm(compileWasmSource(source).bytes).results).toEqual(result);
    });
    (executionEnabled('native') ? test : test.skip)('C, with warnings as errors', async () => {
        const target = detectTarget('native');
        for (const optimize of [true, false]) {
            const { code } = compileSource(source, { target, optimization: { optimize } });
            const options = { compiler: 'clang', target, optimize: true } as const;
            expect(await buildAndRun(code, options)).toEqual(result);
        }
    });
    (executionEnabled('go') ? test : test.skip)('Go, and vet has nothing to say', async () => {
        const version = spawnSync('go', ['version'], { encoding: 'utf8' }).stdout.trim();
        const target = goTarget(version);
        for (const optimize of [true, false]) {
            const { code } = compileSource(source, { target, optimization: { optimize } });
            expect(await buildAndRunGo(code, { target })).toEqual(result);
            const file = join(directory, 'main.go');
            writeFileSync(file, code);
            const vet = spawnSync('go', ['vet', file], { encoding: 'utf8' });
            expect(vet.stderr + vet.stdout).toBe('');
        }
    });
});
