// Dependency rule from docs/plans/boundary-target-registry.md: `src/boundary/` is target-neutral.
// No file under it may import or export from `src/backends/`, `src/concrete-ir/`,
// `src/optimized-ir/` or `src/specialize/`; target code reaches those layers through a
// `BoundaryTarget` passed to `emitBoundary`, and the shared lowered-program compile lives in
// `src/backend/boundary-compile.ts`.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'bun:test';

const repoRoot = resolve(import.meta.dir, '../..');
const boundaryRoot = join(repoRoot, 'src/boundary');

/**
 * Files allowed to keep reaching past the neutral boundary. This is the `assemble/` assembly
 * driver, which still switches on recipe kind and resolves toolchains; phase 7 of the plan gives
 * each backend an `AssemblyDriver` and this allowlist should then become empty.
 */
const ALLOWED = new Set<string>([
    join(boundaryRoot, 'assemble/assemble.ts'),
    join(boundaryRoot, 'assemble/manifest.ts'),
    join(boundaryRoot, 'assemble/toolchain.ts'),
]);

const srcRoot = join(repoRoot, 'src');

const FORBIDDEN = ['backends', 'concrete-ir', 'optimized-ir', 'specialize'] as const;

/** Strip `//` line comments and `/* ... *\/` block comments so prose cannot trip the rule. */
const stripComments = (text: string): string =>
    text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

/** Resolve a module specifier to a path under `src/`, or `undefined` if it is not one. */
function resolveSpecifier(specifier: string, fromFile: string): string | undefined {
    if (specifier.startsWith('@/src/')) return resolve(repoRoot, specifier.slice('@/'.length));
    if (specifier.startsWith('./') || specifier.startsWith('../'))
        return resolve(dirname(fromFile), specifier);
    return undefined;
}

/** Forbid the forbidden layers, returning one `file <- specifier` string per violation. */
export function forbiddenImports(source: string, file: string): string[] {
    const code = stripComments(source);
    const specifiers = new Set<string>();
    // Static `import`/`export` ... from '...', dynamic `import('...')`, and `require('...')`.
    const pattern =
        /(?:\bimport\s*(?:type\s*)?\{[^}]*\}\s*from|\bexport\s*(?:type\s*)?\{[^}]*\}\s*from|\bimport\s*\(|\brequire\s*\()\s*['"]([^'"]+)['"]/g;
    for (const match of code.matchAll(pattern)) {
        const specifier = match[1];
        const resolved = resolveSpecifier(specifier, file);
        if (resolved === undefined || !resolved.startsWith(srcRoot)) continue;
        const relative = resolved.slice(srcRoot.length + 1).split('/');
        if (!FORBIDDEN.includes(relative[0] as (typeof FORBIDDEN)[number])) continue;
        specifiers.add(specifier);
    }
    return [...specifiers].map((specifier) => `${file} <- ${specifier}`);
}

function sourceFiles(root: string): string[] {
    const files: string[] = [];
    for (const entry of readdirSync(root)) {
        const path = join(root, entry);
        if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
        else if (entry.endsWith('.ts')) files.push(path);
    }
    return files;
}

describe('src/boundary imports no backend layer', () => {
    const files = sourceFiles(boundaryRoot).sort();

    it('scans the whole boundary directory', () => {
        expect(files.length).toBeGreaterThan(10);
        expect(files.some((file) => file.endsWith('emit/index.ts'))).toBe(true);
    });

    it('has no import from backends, concrete-ir, optimized-ir or specialize', () => {
        const violations = files
            .filter((file) => !ALLOWED.has(file))
            .flatMap((file) => forbiddenImports(readFileSync(file, 'utf8'), file));
        expect(violations).toEqual([]);
    });

    it('catches aliased, relative, dynamic and re-exported specifiers in comments-safe code', () => {
        const file = join(boundaryRoot, 'emit/index.ts');
        const violation = (text: string) => forbiddenImports(text, file);
        expect(
            violation(
                "import { emitBoundary } from '@/src/boundary/index.ts';\nimport { lowerC } from '@/src/backends/c/lower.ts';",
            ),
        ).toEqual([`${file} <- @/src/backends/c/lower.ts`]);
        expect(violation("export type { X } from '@/src/specialize/resolve.ts';")).toEqual([
            `${file} <- @/src/specialize/resolve.ts`,
        ]);
        expect(violation("import('../../optimized-ir/optimize.ts');")).toEqual([
            `${file} <- ../../optimized-ir/optimize.ts`,
        ]);
        expect(violation("const p = require('../../concrete-ir/lower-concrete');")).toEqual([
            `${file} <- ../../concrete-ir/lower-concrete`,
        ]);
        expect(
            violation(
                "// imports the backends\nimport { x } from '../backend/boundary-compile.ts';",
            ),
        ).toEqual([]);
        expect(
            violation(
                "/* mentions '@/src/backends/ts/boundary.ts' */\nimport { y } from '../types.ts';\n// export { z } from '@/src/concrete-ir/ir.ts';\n",
            ),
        ).toEqual([]);
    });
});
