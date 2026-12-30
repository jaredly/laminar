import { expect, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix, relative } from 'node:path';

// Dependency rules for src/frontend/infer/ (docs/done/inferencer-decomposition.md, Target):
//   context              <- explain <- everything else
//   annotations, nominal depend on context only, plus the outside modules they already use.
//                        nominal also takes the `AnnotationResolver` and `TypeScope` types from
//                        annotations (type-only; it has no runtime edge).
//   imports              depends on context only. It is what a group sees of the published
//                        schemes, which nominal and places look up.
//   lens-mode            depends on context only; annotations and places ask it too.
//   effects, places      depend on context and explain.
//   walkers              holds no state, and imports no other concern.
//   visit/*              may depend on any concern and on visit/context.
//   nothing in infer/ imports the coordinator (`../infer`, `Inferencer`).
// Keys are module paths relative to that directory without `.ts`; values are the sibling modules
// (same form) each one may import through a relative specifier. Non-relative imports are not
// checked. The entries are the allowed set, so a new edge is a deliberate change here.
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
        'lens-mode',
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
        'copies',
    ],
    nominal: [
        '../../lowering/pattern-coverage',
        '../../pattern-coverage',
        '../ast',
        '../capabilities',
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
        'imports',
    ],
    imports: ['../../definition-names', '../capabilities', '../types', 'context'],
    effects: [
        '../../effect-sightings',
        '../../effects',
        '../../keys',
        '../../runtime-errors',
        '../../runtime-imports',
        '../../structural-equal',
        '../../throws',
        '../../unwind',
        '../ast',
        '../linear',
        '../similar-name',
        '../types',
        'context',
        'explain',
        'copies',
    ],
    places: [
        '../../keys',
        '../ast',
        '../elaborated',
        '../mismatch',
        '../nominal',
        '../types',
        'context',
        'explain',
        'imports',
        'lens-mode',
        'copies',
    ],
    // What a read that is not yet a copy or a move has left behind; it holds no state.
    copies: ['../elaborated', '../types'],
    // What a lens may do, which every concern that sees one asks; it holds no state.
    'lens-mode': [
        '../../definition-names',
        '../ast',
        '../normalize-vectors',
        '../types',
        'context',
    ],
    literals: ['../../scalars', '../types', 'context'],
    explain: ['../../unwind', '../ast', '../identity', '../mismatch', '../types', 'context'],
    // The type of a loop's walker, and how to write it; it holds no state.
    walkers: [
        '../../effects',
        '../../throws',
        '../elaborated',
        '../mismatch',
        '../types',
        '../where-clauses',
    ],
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
        '../where-clauses',
        'annotations',
        'context',
        'effects',
        'explain',
        'literals',
        'nominal',
        'places',
        'walkers',
    ],
    'visit/let': [
        '../../effects',
        '../../unwind',
        '../ast',
        '../captures',
        '../hints',
        '../task-library',
        '../types',
        'context',
        'lens-mode',
        'visit/context',
    ],
    // The patterns of an arm that lists several, which `visit/case` checks through it.
    'visit/alternatives': ['../ast', '../hints', '../types', 'context', 'visit/context'],
    'visit/case': [
        '../../unwind',
        '../ast',
        '../elaborated',
        '../hints',
        '../identity',
        '../mismatch',
        '../types',
        'context',
        'lens-mode',
        'places',
        'visit/alternatives',
        'visit/context',
        'copies',
    ],
    'visit/for': [
        '../../effects',
        '../../structural-equal',
        '../../throws',
        '../../unwind',
        '../ast',
        '../elaborated',
        '../mismatch',
        '../types',
        '../where-clauses',
        'context',
        'lens-mode',
        'visit/context',
        'walkers',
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
        'lens-mode',
        'visit/context',
    ],
    'visit/call': [
        '../../effect-sightings',
        '../../effects',
        '../../runtime-imports',
        '../../throws',
        '../../unwind',
        '../ast',
        '../constraints',
        '../hints',
        '../methods',
        '../type-names',
        '../types',
        'context',
        'lens-mode',
        'visit/context',
    ],
    'visit/update': [
        '../../keys',
        '../ast',
        '../elaborated',
        '../types',
        'context',
        'visit/context',
        'copies',
    ],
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

it('no infer/ module imports the coordinator (src/frontend/infer.ts)', () => {
    const coordinator = join(inferDirectory, '../infer.ts');
    const importers: string[] = [];
    for (const file of sourceFiles(inferDirectory)) {
        for (const specifier of relativeImports(readFileSync(file, 'utf8'))) {
            if (
                join(dirname(file), specifier).replace(/\.ts$/, '') ===
                coordinator.replace(/\.ts$/, '')
            )
                importers.push(relative(inferDirectory, file));
        }
    }
    expect(importers).toEqual([]);
});
