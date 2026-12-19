import { expect, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix, relative } from 'node:path';

// Import-scan guard for src/frontend/infer/ (docs/plans/inferencer-decomposition.md, Target).
// Keys are module paths relative to that directory without `.ts`; values are the sibling modules
// (same form) each one may import through a relative specifier. Non-relative imports are not
// checked. Phases add entries as modules land; `Inferencer` (`../infer`) is never allowed.
const inferDirectory = join(import.meta.dir, '../src/frontend/infer');

const allowedImports: Record<string, readonly string[]> = {
    // Outside-directory targets are listed by their normalized path, as the scan sees them.
    annotations: [
        '../../effects',
        '../ast',
        '../constraints',
        '../mismatch',
        '../type-names',
        '../types',
        'context',
    ],
    context: [
        '../../check-options',
        '../../diagnostics',
        '../../unwind',
        '../ast',
        '../elaborated',
        '../methods',
        '../mismatch',
        '../nominal',
        '../types',
    ],
    nominal: [
        '../../lowering/pattern-coverage',
        '../../pattern-coverage',
        '../ast',
        '../constraints',
        '../dependencies',
        '../hints',
        '../identity',
        '../linear',
        '../literal-data',
        '../mismatch',
        '../nominal',
        '../normalize-vectors',
        '../type-names',
        '../types',
        'annotations',
        'context',
    ],
    effects: [
        '../../effect-sightings',
        '../../effects',
        '../../throws',
        '../../unwind',
        '../ast',
        '../linear',
        '../similar-name',
        '../types',
        'context',
        'explain',
    ],
    places: [
        '../ast',
        '../elaborated',
        '../mismatch',
        '../nominal',
        '../types',
        'context',
        'explain',
    ],
    literals: ['../../scalars', '../types', 'context'],
    explain: ['../../unwind', '../ast', '../identity', '../mismatch', '../types', 'context'],
    // Visitors may use the concerns, but never `Inferencer`; `visit/context` is what they are given.
    'visit/context': [
        '../../effect-sightings',
        '../../throws',
        '../ast',
        '../constraints',
        '../elaborated',
        '../hints',
        '../mismatch',
        '../types',
        'annotations',
        'context',
        'effects',
        'explain',
        'literals',
        'nominal',
        'places',
    ],
    'visit/let': [
        '../../effects',
        '../../unwind',
        '../ast',
        '../hints',
        '../types',
        'context',
        'visit/context',
    ],
    'visit/case': [
        '../../unwind',
        '../ast',
        '../elaborated',
        '../hints',
        '../identity',
        '../mismatch',
        '../types',
        'context',
        'places',
        'visit/context',
    ],
    'visit/lambda': [
        '../../effects',
        '../../scalars',
        '../../throws',
        '../../unwind',
        '../ast',
        '../captures',
        '../constraints',
        '../elaborated',
        '../hints',
        '../linear',
        '../mismatch',
        '../types',
        'context',
        'visit/context',
    ],
    'visit/call': [
        '../../effect-sightings',
        '../../effects',
        '../../throws',
        '../../unwind',
        '../ast',
        '../constraints',
        '../hints',
        '../methods',
        '../type-names',
        '../types',
        'context',
        'visit/context',
    ],
    'visit/update': ['../ast', '../elaborated', '../types', 'context', 'visit/context'],
    'visit/try': [
        '../../throws',
        '../../unwind',
        '../ast',
        '../hints',
        '../types',
        'context',
        'visit/context',
    ],
};

function sourceFiles(directory: string): string[] {
    if (!existsSync(directory)) return [];
    return readdirSync(directory).flatMap((entry) => {
        const path = join(directory, entry);
        if (statSync(path).isDirectory()) return sourceFiles(path);
        return entry.endsWith('.ts') ? [path] : [];
    });
}

/** Relative import specifiers in a module, as written. */
function relativeImports(text: string): string[] {
    const pattern = /(?:\bfrom|\bimport)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g;
    return [...text.matchAll(pattern)].map((match) => match[1]!);
}

it('infer/ modules import only the concerns the dependency direction allows', () => {
    const violations: string[] = [];
    for (const file of sourceFiles(inferDirectory)) {
        const module = relative(inferDirectory, file).slice(0, -'.ts'.length).split('\\').join('/');
        const allowed = allowedImports[module] ?? [];
        const text = readFileSync(file, 'utf8');
        for (const specifier of relativeImports(text)) {
            const target = posix.normalize(join(dirname(module), specifier)).replace(/\.ts$/, '');
            if (!allowed.includes(target)) violations.push(`${module} imports ${specifier}`);
        }
    }
    expect(violations).toEqual([]);
});

it('every allow-list entry names a module that exists', () => {
    const modules = new Set(
        sourceFiles(inferDirectory).map((file) =>
            relative(inferDirectory, file).slice(0, -'.ts'.length).split('\\').join('/'),
        ),
    );
    const stale = Object.keys(allowedImports).filter((module) => !modules.has(module));
    expect(stale).toEqual([]);
});
