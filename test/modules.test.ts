import { describe, expect, it } from 'bun:test';
import { checkSource, CompileError } from './backend/checked-source.ts';
import { parseSource } from '../src/frontend.ts';
import { loadModuleGraph, MemoryModuleHost, type ModuleGraphOptions } from '../src/modules.ts';
import { createFilesystemModuleHost } from '../src/module-filesystem.ts';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = { id: '/app/main.lm', path: '/app/main.lm', text: '' };
const module = (name: string) => `type ${name} := Int`;
function graph(text: string, files: Record<string, string> = {}, options: ModuleGraphOptions = {}) {
    return loadModuleGraph(
        { ...root, text },
        { host: new MemoryModuleHost(files), sourceRoot: '/app', ...options },
    );
}
function code(action: () => unknown, expected: string) {
    try {
        action();
        throw new Error('expected error');
    } catch (e) {
        expect(e).toBeInstanceOf(CompileError);
        expect((e as CompileError).code).toBe(expected);
        return e as CompileError;
    }
}

describe('import grammar and graph', () => {
    it('parses qualified, aliased and exposed imports, including apostrophes', () => {
        for (const text of [
            'import collections/Stack',
            'import ./Stack as S',
            "import ../collections/Stack' as S' exposing [push', Expr]",
        ]) {
            const parsed = parseSource(text);
            expect(parsed.diagnostics).toEqual([]);
            expect(parsed.items[0]).toMatchObject({ kind: 'valid', value: { type: 'import' } });
        }
        expect(parseSource('import Stack exposing [push, Expr]').items[0]).toMatchObject({
            value: { path: 'Stack', exposing: [{ text: 'push' }, { text: 'Expr' }] },
        });
    });
    it('rejects nested imports', () => {
        for (const text of [
            'impl Stack { import Other }',
            'fn f() { import Other }',
            'test "x" { import Other }',
            'rejects "x" { import Other }',
        ])
            expect(parseSource(text).diagnostics.length).toBeGreaterThan(0);
    });
    it('requires a loader and enforces import ordering', () => {
        code(() => checkSource('import Stack'), 'import-loader-required');
        code(
            () => graph('1\nimport Stack', { '/app/Stack.lm': module('Stack') }),
            'import-position',
        );
    });
    it('validates path components and capitalized aliases', () => {
        for (const path of [
            '/Stack',
            'https://Stack',
            'Upper/Stack',
            'foo/stack',
            'Stack.lm',
            'foo//Stack',
            'foo\\Stack',
            '"Stack"',
        ])
            expect(() => graph(`import ${path}`)).toThrow();
        code(() => graph('import Stack as s'), 'import-path');
        graph("import ./sub/../Stack'", { "/app/Stack'.lm": module("Stack'") });
    });
    it('resolves relative paths and bare paths against the explicit source root', () => {
        const result = graph('import lib/Stack\nimport ../shared/Other', {
            '/app/lib/Stack.lm': module('Stack'),
            '/shared/Other.lm': module('Other'),
        });
        expect(result.order.map((u) => u.source.path)).toEqual([
            '/app/lib/Stack.lm',
            '/shared/Other.lm',
            '/app/main.lm',
        ]);
        expect(result.root.items).toEqual([]);
    });
    it('reports missing and exact-case errors for every component', () => {
        code(() => graph('import Stack'), 'import-not-found');
        code(
            () => graph('import lib/Stack', { '/app/Lib/Stack.lm': module('Stack') }),
            'import-case',
        );
        code(() => graph('import Stack', { '/app/STACK.lm': module('Stack') }), 'import-case');
    });
    it('rejects imported program identities even through a virtual alias', () => {
        const host = new MemoryModuleHost(
            { '/app/program.lm': '1' },
            { '/app/Stack.lm': '/app/program.lm' },
        );
        code(
            () => loadModuleGraph({ ...root, text: 'import Stack' }, { host, sourceRoot: '/app' }),
            'import-program',
        );
    });
    it('requires matching top-level nominal declarations and forbids module expressions', () => {
        for (const text of [
            'type Other := Int',
            'type Stack = Int',
            'impl Stack { type Stack := Int }',
        ])
            code(() => graph('import Stack', { '/app/Stack.lm': text }), 'module-type');
        for (const text of ['1', 'fn () { 1 }'])
            code(
                () => graph('import Stack', { '/app/Stack.lm': `${module('Stack')}\n${text}` }),
                'module-expression',
            );
        graph('import Stack', {
            '/app/Stack.lm': `${module('Stack')}\nfn helper(x) { x }\nconst value = 1`,
        });
    });
    it('reports direct and indirect cycles with the import locations', () => {
        code(
            () => graph('import Stack', { '/app/Stack.lm': `import Stack\n${module('Stack')}` }),
            'import-cycle',
        );
        const e = code(
            () =>
                graph('import A', {
                    '/app/A.lm': `import B\n${module('A')}`,
                    '/app/B.lm': `import A\n${module('B')}`,
                }),
            'import-cycle',
        );
        expect(e.diagnostics[0]!.related.length).toBeGreaterThan(0);
        expect(e.render()).toContain('/app/A.lm');
        expect(e.render()).toContain('/app/B.lm');
    });
    it('loads diamond dependencies once and follows source order deterministically', () => {
        const host = new MemoryModuleHost({
            '/app/A.lm': `import Shared\n${module('A')}`,
            '/app/B.lm': `import Shared\n${module('B')}`,
            '/app/Shared.lm': module('Shared'),
        });
        let loads = 0;
        const result = graph(
            'import A\nimport B',
            {},
            {
                host: {
                    load(request) {
                        loads++;
                        return host.load(request);
                    },
                },
            },
        );
        expect(loads).toBe(3);
        expect(result.order.map((u) => u.source.path)).toEqual([
            '/app/Shared.lm',
            '/app/A.lm',
            '/app/B.lm',
            '/app/main.lm',
        ]);
        expect(result.root.imports[0]!.target.imports[0]!.target).toBe(
            result.root.imports[1]!.target.imports[0]!.target,
        );
    });
    it('uses canonical virtual identities to deduplicate aliases and detect cycles', () => {
        const files = { '/app/Stack.lm': module('Stack') };
        const host = new MemoryModuleHost(files, { '/app/link/Stack.lm': '/app/Stack.lm' });
        expect(
            loadModuleGraph(
                { ...root, text: 'import Stack\nimport link/Stack' },
                { host, sourceRoot: '/app' },
            ).order,
        ).toHaveLength(2);
        const cyclic = new MemoryModuleHost(
            { '/app/Stack.lm': `import link/Stack\n${module('Stack')}` },
            { '/app/link/Stack.lm': '/app/Stack.lm' },
        );
        code(
            () =>
                loadModuleGraph(
                    { ...root, text: 'import Stack' },
                    { host: cyclic, sourceRoot: '/app' },
                ),
            'import-cycle',
        );
    });
    it('selects root policy once and diagnoses conflicting dependency pragmas at imports', () => {
        expect(
            graph('// laminar: dual\nimport Stack', { '/app/Stack.lm': module('Stack') }).policy
                .mode,
        ).toBe('dual');
        const e = code(
            () =>
                graph('import Stack', { '/app/Stack.lm': `// laminar: dual\n${module('Stack')}` }),
            'mode-mismatch',
        );
        expect(e.diagnostics[0]!.primary?.sourceId).toBe(root.id);
        expect(e.diagnostics[0]!.related[0]!.sourceId).toBe('/app/Stack.lm');
        code(
            () =>
                graph('import Stack', {
                    '/app/Stack.lm': `// laminar: ints exact\n${module('Stack')}`,
                }),
            'integer-policy-mismatch',
        );
        expect(
            graph('// laminar: ints exact\nimport Stack', { '/app/Stack.lm': module('Stack') })
                .ints,
        ).toBe('exact');
        code(() => graph('// laminar: dual', {}, { mode: 'pure' }), 'mode-mismatch');
    });
});

it('checks filesystem spelling before realpath and canonicalizes symlink routes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'laminar-modules-'));
    try {
        mkdirSync(join(dir, 'lib'));
        writeFileSync(join(dir, 'lib', 'Stack.lm'), module('Stack'));
        symlinkSync(join(dir, 'lib'), join(dir, 'alias'));
        const host = createFilesystemModuleHost();
        const source = {
            id: join(dir, 'main.lm'),
            path: join(dir, 'main.lm'),
            text: 'import lib/Stack\nimport alias/Stack',
        };
        const result = loadModuleGraph(source, { host, sourceRoot: dir });
        expect(result.order).toHaveLength(2);
        code(
            () =>
                loadModuleGraph({ ...source, text: 'import lib/STACK' }, { host, sourceRoot: dir }),
            'import-case',
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

it('tests every filesystem component against injected directory entries before canonicalization', () => {
    const host = createFilesystemModuleHost({
        readdir(path) {
            return (
                (
                    {
                        '/': ['project'],
                        '/project': ['library'],
                        '/project/library': ['Stack.lm'],
                    } as Record<string, string[]>
                )[path] ?? []
            );
        },
        realpath() {
            throw new Error('case mismatch must fail before realpath');
        },
        readFile() {
            throw new Error('case mismatch must fail before reading');
        },
    });
    code(
        () =>
            loadModuleGraph(
                { ...root, text: 'import library/Stack' },
                { host, sourceRoot: '/Project' },
            ),
        'import-case',
    );
    code(
        () =>
            loadModuleGraph(
                { ...root, text: 'import library/STACK' },
                { host, sourceRoot: '/project' },
            ),
        'import-case',
    );
});

it('collects independent missing imports and preserves dependency syntax errors', () => {
    const error = code(() => graph('import A\nimport B'), 'import-not-found');
    expect(error.diagnostics).toHaveLength(2);
    const syntax = code(
        () => graph('import Stack', { '/app/Stack.lm': 'type Stack :=' }),
        'syntax',
    );
    expect(syntax.diagnostics[0]!.primary?.sourceId).toBe('/app/Stack.lm');
});

it('validates capitalized roots and requires hosts on the graph API too', () => {
    code(() => loadModuleGraph({ id: 'root', path: '/app/Stack.lm', text: '1' }), 'module-type');
    code(() => loadModuleGraph({ ...root, text: 'import Stack' }), 'import-loader-required');
    expect(loadModuleGraph({ id: 'main', path: 'main.lm', text: '1' }).sourceRoot).toBe('.');
});

it('reports invalid policy pragmas and locates a dependency pragma after blanks', () => {
    code(() => graph('// laminar: bogus'), 'unknown-mode');
    code(() => graph('// laminar: ints bogus'), 'unknown-ints');
    code(
        () => graph('import Stack', { '/app/Stack.lm': '// laminar: bogus\ntype Stack := Int' }),
        'unknown-mode',
    );
    code(
        () =>
            graph('import Stack', { '/app/Stack.lm': '// laminar: ints bogus\ntype Stack := Int' }),
        'unknown-ints',
    );
    const error = code(
        () =>
            graph('import Stack', { '/app/Stack.lm': '\n\n//   laminar: dual\ntype Stack := Int' }),
        'mode-mismatch',
    );
    expect(error.diagnostics[0]!.related[0]!.span.start).toBe(2);
});

it('detects filesystem symlink cycles by canonical identity', () => {
    const dir = mkdtempSync(join(tmpdir(), 'laminar-module-cycle-'));
    try {
        mkdirSync(join(dir, 'lib'));
        writeFileSync(join(dir, 'lib', 'Stack.lm'), 'import alias/Stack\ntype Stack := Int');
        symlinkSync(join(dir, 'lib'), join(dir, 'alias'));
        code(
            () =>
                loadModuleGraph(
                    {
                        id: join(dir, 'main.lm'),
                        path: join(dir, 'main.lm'),
                        text: 'import lib/Stack',
                    },
                    { host: createFilesystemModuleHost(), sourceRoot: dir },
                ),
            'import-cycle',
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
