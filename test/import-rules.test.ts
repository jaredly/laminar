// Import rules for src/, cli/, web/ and examples/, and a check that the runtime import graph of
// src/, cli/, web/ and parser-generator/ has no cycles. Imports come from the syntax tree of the
// vite (oxc) parser, so comments and strings cannot trip a rule, and type-only imports are seen
// by the layer rule but not by the cycle check.
//
// Rules, from docs/done/architecture-review-steps-2-4.md (finding 11):
// - A layer may import the layers below it in ORDER, and the layers on its own line.
// - `src/*` (loose files) is importable by anything and may import anything in src/.
// - `parser-generator/` is a library importable by anything.
// - `boundary` keeps its own rule: no backends, concrete-ir, optimized-ir or specialize, and no
//   exceptions. See docs/done/boundary-target-registry.md.
// - Nothing in src/ imports cli, web, examples or test.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { parseSync } from 'vite';

const repoRoot = join(import.meta.dir, '..');

/** Lowest first. Layers on one line may import each other. */
const ORDER: string[][] = [
    ['core'],
    ['frontend', 'schema'],
    // Persistent item codec: it reads frontend types, so it sits above the frontend.
    ['cache'],
    ['typed-ir', 'lowering'],
    // Fingerprints and definition tables for values. The REPL and hot sessions use them.
    ['runtime'],
    ['optimized-ir'],
    ['specialize', 'representations'],
    ['concrete-ir', 'linear-ir'],
    ['backend'],
    ['boundary'],
    ['backends'],
    // Checks and assembles platform packages, which choose boundary targets.
    ['platform'],
    // Builds of a browser program for `laminar dev`.
    ['dev'],
    ['hot'],
    // Editor analysis of checked programs, and the protocol server over it.
    ['language-service'],
    ['lsp'],
    ['cli', 'web', 'examples'],
    // The steps of checking one module. Only the loose `module-check.ts` may import them, since
    // they are above every other layer.
    ['module-check'],
];

/** Top-level programs. Nothing under src/ may import them. */
const APPLICATIONS = ['cli', 'web', 'examples'];

/** The layer of a file: its directory under `src/`, `src/*` for loose files, else its top directory. */
const LOOSE = 'src/*';

/** Targets that every layer may import. */
const IMPORTABLE_BY_ANY = new Set([LOOSE, 'parser-generator']);

/** `boundary` keeps the rule it had before the table: it never imports these, with no exceptions. */
const BOUNDARY_FORBIDS = ['concrete-ir', 'optimized-ir', 'specialize'];

/** Known `file -> file` violations of the layer rule, in groups. The list may only shrink. */
const EXCEPTION_GROUPS: string[][] = [
    // `backend/target.ts` is imported for `BackendDiagnostic` and the target type. Review finding
    // 11 says they belong in core, after which these go.
    [
        'src/concrete-ir/concrete-ir.ts -> src/backend/target.ts',
        'src/concrete-ir/concrete-layouts.ts -> src/backend/target.ts',
        'src/concrete-ir/layout-definitions.ts -> src/backend/target.ts',
        'src/concrete-ir/layouts.ts -> src/backend/target.ts',
        'src/concrete-ir/lower-concrete.ts -> src/backend/target.ts',
        'src/concrete-ir/verify-concrete.ts -> src/backend/target.ts',
        'src/linear-ir/lower-linear.ts -> src/backend/target.ts',
        'src/linear-ir/verify-linear.ts -> src/backend/target.ts',
        'src/optimized-ir/simplify.ts -> src/backend/target.ts',
        'src/optimized-ir/verify.ts -> src/backend/target.ts',
        'src/representations/infer-representations.ts -> src/backend/target.ts',
        'src/representations/representations.ts -> src/backend/target.ts',
        'src/representations/verify-representations.ts -> src/backend/target.ts',
        'src/specialize/lower-needs.ts -> src/backend/target.ts',
        'src/specialize/method-evidence.ts -> src/backend/target.ts',
        'src/specialize/specialize.ts -> src/backend/target.ts',
        'src/typed-ir/lower-typed.ts -> src/backend/target.ts',
        'src/typed-ir/verify-ir.ts -> src/backend/target.ts',
    ],
    // `backend/boundary-*.ts` is boundary code kept in `backend/`. It imports boundary types, and
    // belongs with boundary.
    [
        'src/backend/boundary-assemble.ts -> src/boundary/assemble/artifact.ts',
        'src/backend/boundary-assemble.ts -> src/boundary/assemble/inputs.ts',
        'src/backend/boundary-assemble.ts -> src/boundary/assemble/toolchain.ts',
        'src/backend/boundary-assemble.ts -> src/boundary/emit/types.ts',
        'src/backend/boundary-assemble.ts -> src/boundary/types.ts',
        'src/backend/boundary-compile.ts -> src/boundary/emit/types.ts',
        'src/backend/boundary-compile.ts -> src/boundary/emit/wire-plan.ts',
        'src/backend/boundary-compile.ts -> src/boundary/types.ts',
        'src/backend/boundary-plan.ts -> src/boundary/types.ts',
        'src/backend/boundary-published.ts -> src/boundary/emit/wire-plan.ts',
        'src/backend/boundary-published.ts -> src/boundary/types.ts',
    ],
    // `representations/` reads layout definitions that live in `concrete-ir/`, which sits above it.
    [
        'src/representations/infer-representations.ts -> src/concrete-ir/layout-definitions.ts',
        'src/representations/infer-representations.ts -> src/concrete-ir/layouts.ts',
        'src/representations/representations.ts -> src/concrete-ir/layout-definitions.ts',
        'src/representations/representations.ts -> src/concrete-ir/layouts.ts',
        'src/representations/verify-representations.ts -> src/concrete-ir/layout-definitions.ts',
        'src/representations/verify-representations.ts -> src/concrete-ir/layouts.ts',
    ],
    // `frontend/check.ts` and `unit-check.ts` lower and verify typed IR.
    [
        'src/frontend/check.ts -> src/typed-ir/lower-typed.ts',
        'src/frontend/check.ts -> src/typed-ir/typed-ir.ts',
        'src/frontend/check.ts -> src/typed-ir/verify-ir.ts',
        'src/frontend/unit-check.ts -> src/typed-ir/typed-ir.ts',
    ],
    // The frontend keys checked items with the item codec in `cache/` and with the fingerprints in
    // `runtime/`.
    [
        'src/frontend/check-keyer.ts -> src/cache/item-codec.ts',
        'src/frontend/check-keyer.ts -> src/runtime/fingerprint.ts',
        'src/frontend/item-graph.ts -> src/cache/item-codec.ts',
    ],
    // Helpers in the wrong layer: a pattern-coverage module that the frontend uses, and a need
    // lowering that `erase-unions` uses.
    [
        'src/frontend/infer/nominal.ts -> src/lowering/pattern-coverage.ts',
        'src/lowering/erase-unions.ts -> src/specialize/lower-needs.ts',
    ],
    // The REPL's CLI runner loads two example hosts (review finding 11).
    [
        'src/hot/cli-runner.ts -> examples/platforms/demo-io/host/browser/host.ts',
        'src/hot/cli-runner.ts -> examples/platforms/text-game/host/browser/host.ts',
    ],
    // A measurement script borrows execution samples from `test/`.
    ['cli/measure-callables.ts -> test/backend/execution-samples.ts'],
];
const EXCEPTIONS = EXCEPTION_GROUPS.flat();

type Node = { type: string; [key: string]: any };
type Edge = { from: string; to: string; spec: string; runtime: boolean };

const isNode = (value: unknown): value is Node =>
    typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';

/** Layer name for a repository path, or the top directory if it is not under `src/`. */
function layerOf(path: string): string {
    const inSrc = /^src\/([^/]+)\//.exec(path);
    if (inSrc) return inSrc[1];
    if (path.startsWith('src/')) return LOOSE;
    return path.split('/')[0];
}

/** Every layer a layer may import, itself included. */
function mayImport(layer: string): Set<string> {
    const allowed = new Set<string>();
    const level = ORDER.findIndex((group) => group.includes(layer));
    if (level < 0) return allowed;
    ORDER.slice(0, level + 1).forEach((group) => group.forEach((name) => allowed.add(name)));
    if (layer === 'boundary') for (const name of BOUNDARY_FORBIDS) allowed.delete(name);
    return allowed;
}

/** Whether an edge breaks the layer rule. */
function breaksLayerRule(from: string, to: string): boolean {
    const source = layerOf(from);
    const target = layerOf(to);
    if (source === target || IMPORTABLE_BY_ANY.has(target)) return false;
    if (source === LOOSE) return APPLICATIONS.includes(target) || !ORDER.flat().includes(target);
    return !mayImport(source).has(target);
}

/** `file -> file` for each edge that breaks the layer rule, sorted and unique. */
function layerViolations(edges: Edge[]): string[] {
    const found = new Set<string>();
    for (const edge of edges)
        if (breaksLayerRule(edge.from, edge.to)) found.add(`${edge.from} -> ${edge.to}`);
    return [...found].sort();
}

/** Violations that are not listed, and listed exceptions that no longer occur. */
function compareExceptions(violations: string[], exceptions: string[]) {
    const found = new Set(violations);
    const listed = new Set(exceptions);
    return {
        unlisted: violations.filter((violation) => !listed.has(violation)),
        stale: exceptions.filter((exception) => !found.has(exception)),
    };
}

/** Every module reference in a file, with whether it can exist at run time. */
function moduleReferences(path: string, text: string): { spec: string; runtime: boolean }[] {
    const lang = path.endsWith('.tsx') ? 'tsx' : /\.m?js$/.test(path) ? 'js' : 'ts';
    const parsed = parseSync(path, text, { lang }) as unknown as {
        program: Node;
        errors: unknown[];
    };
    if (parsed.errors.length > 0) throw Error(`${path} does not parse`);
    const used = valueNames(parsed.program);
    const found: { spec: string; runtime: boolean }[] = [];
    const visit = (node: unknown): void => {
        if (Array.isArray(node)) {
            node.forEach(visit);
            return;
        }
        if (!isNode(node)) return;
        if (node.type === 'ImportDeclaration') {
            const typeOnly = node.importKind === 'type';
            const values = node.specifiers.filter((s: Node) => s.importKind !== 'type');
            // A side-effect import, or one with a value binding that is used as a value.
            const runtime =
                !typeOnly &&
                (node.specifiers.length === 0 || values.some((s: Node) => used.has(s.local.name)));
            found.push({ spec: node.source.value, runtime });
            return;
        }
        if (
            (node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') &&
            node.source
        ) {
            found.push({ spec: node.source.value, runtime: node.exportKind !== 'type' });
            return;
        }
        if (node.type === 'ImportExpression' && node.source?.type === 'Literal')
            found.push({ spec: node.source.value, runtime: true });
        if (
            node.type === 'CallExpression' &&
            node.callee.type === 'Identifier' &&
            node.callee.name === 'require' &&
            node.arguments[0]?.type === 'Literal'
        )
            found.push({ spec: node.arguments[0].value, runtime: true });
        if (node.type === 'TSImportType' && node.source?.value !== undefined)
            found.push({ spec: node.source.value, runtime: false });
        if (node.type === 'TSExternalModuleReference')
            found.push({ spec: node.expression.value, runtime: true });
        for (const value of Object.values(node)) visit(value);
    };
    visit(parsed.program);
    return found;
}

/** TypeScript nodes that still run code: `x as T`, `x!`, enums and namespaces. */
const VALUE_TS = new Set([
    'TSAsExpression',
    'TSSatisfiesExpression',
    'TSNonNullExpression',
    'TSTypeAssertion',
    'TSInstantiationExpression',
    'TSEnumDeclaration',
    'TSModuleDeclaration',
    'TSExportAssignment',
    'TSParameterProperty',
    'TSImportEqualsDeclaration',
]);
/** Keys that hold types only. */
const TYPE_KEYS = new Set([
    'typeAnnotation',
    'typeArguments',
    'typeParameters',
    'returnType',
    'superTypeArguments',
    'implements',
]);

/**
 * Every name that some value position refers to. It over-approximates on purpose: a name that is
 * shadowed elsewhere still counts, which can only add a run-time edge, never hide one.
 */
function valueNames(root: Node): Set<string> {
    const names = new Set<string>();
    const visit = (node: unknown, parent: Node | undefined, key: string): void => {
        if (Array.isArray(node)) {
            for (const child of node) visit(child, parent, key);
            return;
        }
        if (!isNode(node)) return;
        if (node.type.startsWith('TS') && !VALUE_TS.has(node.type)) return;
        if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration') return;
        if (node.type === 'Identifier' || node.type === 'JSXIdentifier') {
            const isKey =
                key === 'key' &&
                !!parent &&
                !parent.computed &&
                ['Property', 'PropertyDefinition', 'MethodDefinition'].includes(parent.type);
            const isMember =
                key === 'property' && parent?.type === 'MemberExpression' && !parent.computed;
            const isExported = key === 'exported' && parent?.type === 'ExportSpecifier';
            if (!isKey && !isMember && !isExported) names.add(node.name);
            return;
        }
        for (const [childKey, value] of Object.entries(node))
            if (!TYPE_KEYS.has(childKey)) visit(value, node, childKey);
    };
    visit(root, undefined, '');
    return names;
}

/** Resolve a `./` or `@/` specifier to a known file, or undefined. */
function resolveSpecifier(from: string, spec: string, known: ReadonlySet<string>) {
    const base = spec.startsWith('@/')
        ? spec.slice(2)
        : posix.normalize(posix.join(posix.dirname(from), spec));
    for (const candidate of [base, base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx')])
        if (known.has(candidate)) return candidate;
    return undefined;
}

/**
 * Resolved edges from the files in `files`. A specifier that resolves to nothing is reported as
 * missing, unless it names a `laminar_generated/` output, which is written by the emitters.
 */
function collectEdges(files: ReadonlyMap<string, string>, known: ReadonlySet<string>) {
    const edges: Edge[] = [];
    const missing: string[] = [];
    for (const [from, text] of files)
        for (const { spec, runtime } of moduleReferences(from, text)) {
            if (!spec.startsWith('.') && !spec.startsWith('@/')) continue;
            // `?raw` takes a file as text: it has to be there, but nothing of it is imported.
            const raw = spec.endsWith('?raw');
            const to = resolveSpecifier(from, raw ? spec.slice(0, -'?raw'.length) : spec, known);
            if (to === undefined) {
                const base = spec.startsWith('@/') ? spec.slice(2) : spec;
                if (!base.includes('laminar_generated/')) missing.push(`${from} <- ${spec}`);
                continue;
            }
            if (!raw && /\.(m?[jt]sx?|tsx?)$/.test(to)) edges.push({ from, to, spec, runtime });
        }
    return { edges, missing };
}

/** Each cycle in the runtime edges, as a closed path `a -> b -> a`. */
function findCycles(edges: Edge[]): string[] {
    const adjacency = new Map<string, Set<string>>();
    for (const edge of edges) {
        if (!edge.runtime) continue;
        if (!adjacency.has(edge.from)) adjacency.set(edge.from, new Set());
        adjacency.get(edge.from)!.add(edge.to);
    }
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    const components: string[][] = [];
    let counter = 0;
    const connect = (node: string): void => {
        index.set(node, counter);
        low.set(node, counter);
        counter++;
        stack.push(node);
        onStack.add(node);
        for (const next of adjacency.get(node) ?? []) {
            if (!index.has(next)) {
                connect(next);
                low.set(node, Math.min(low.get(node)!, low.get(next)!));
            } else if (onStack.has(next)) low.set(node, Math.min(low.get(node)!, index.get(next)!));
        }
        if (low.get(node) !== index.get(node)) return;
        const component: string[] = [];
        let member: string;
        do {
            member = stack.pop()!;
            onStack.delete(member);
            component.push(member);
        } while (member !== node);
        components.push(component);
    };
    for (const node of adjacency.keys()) if (!index.has(node)) connect(node);

    const cycles: string[] = [];
    for (const component of components) {
        const members = new Set(component);
        const start = [...component].sort()[0];
        if (component.length === 1 && !adjacency.get(start)?.has(start)) continue;
        // Shortest path from the start back to itself, inside the component.
        const previous = new Map<string, string>();
        const queue = [start];
        let closing: string | undefined;
        while (queue.length > 0 && closing === undefined) {
            const node = queue.shift()!;
            for (const next of adjacency.get(node) ?? []) {
                if (!members.has(next)) continue;
                if (next === start) {
                    closing = node;
                    break;
                }
                if (previous.has(next)) continue;
                previous.set(next, node);
                queue.push(next);
            }
        }
        if (closing === undefined) continue;
        const back: string[] = [];
        for (let step = closing; step !== start; step = previous.get(step)!) back.unshift(step);
        cycles.push([start, ...back, start].join(' -> '));
    }
    return cycles.sort();
}

const SCAN_LAYERS = /^(src|cli|web|examples)\//;
const CYCLE_ROOTS = /^(src|cli|web|parser-generator)\//;
const SOURCE = /\.(tsx?|mts|m?js)$/;
const isTest = (path: string) => /\.test\.(tsx?|m?js)$/.test(path);

function repositoryFiles(): { tracked: string[]; read: (path: string) => string } {
    const listed = spawnSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8' });
    if (listed.status !== 0) throw Error(listed.stderr || 'git ls-files failed');
    const tracked = listed.stdout.split('\n').filter(Boolean);
    return { tracked, read: (path) => readFileSync(join(repoRoot, path), 'utf8') };
}

function scanRepository() {
    const { tracked, read } = repositoryFiles();
    const known = new Set(tracked);
    const scope = tracked.filter(
        (path) =>
            SOURCE.test(path) &&
            !isTest(path) &&
            (SCAN_LAYERS.test(path) || CYCLE_ROOTS.test(path)),
    );
    const texts = new Map(scope.map((path) => [path, read(path)] as const));
    const { edges, missing } = collectEdges(texts, known);
    const layered = scope.filter((path) => SCAN_LAYERS.test(path));
    return { scope, layered, edges, missing };
}

const repo = scanRepository();

describe('src, cli, web and examples follow the import layers', () => {
    it('reads the files it checks', () => {
        expect(repo.layered.length).toBeGreaterThan(400);
        expect(repo.layered).toContain('src/boundary/emit/index.ts');
        expect(repo.layered).toContain('web/App.tsx');
    });

    it('resolves every module specifier that is not generated output', () => {
        expect(repo.missing).toEqual([]);
    });

    it('has a layer for every directory under src/', () => {
        const layers = new Set(repo.layered.map(layerOf));
        expect(
            [...layers].filter((layer) => layer !== LOOSE && !ORDER.flat().includes(layer)),
        ).toEqual([]);
    });

    it('has no violation that is not an exception, and no exception that is stale', () => {
        const violations = layerViolations(
            repo.edges.filter((edge) => SCAN_LAYERS.test(edge.from)),
        );
        const { unlisted, stale } = compareExceptions(violations, EXCEPTIONS);
        expect(unlisted).toEqual([]);
        expect(stale).toEqual([]);
    });

    it('keeps each exception group sorted, with no entry listed twice', () => {
        for (const group of EXCEPTION_GROUPS) expect(group).toEqual([...group].sort());
        expect(new Set(EXCEPTIONS).size).toBe(EXCEPTIONS.length);
    });

    it('gives boundary no exceptions', () => {
        expect(EXCEPTIONS.filter((entry) => entry.startsWith('src/boundary/'))).toEqual([]);
    });
});

describe('the runtime import graph has no cycles', () => {
    it('has no cycle through runtime imports in src, cli, web or parser-generator', () => {
        const edges = repo.edges.filter(
            (edge) => CYCLE_ROOTS.test(edge.from) && CYCLE_ROOTS.test(edge.to),
        );
        expect(findCycles(edges)).toEqual([]);
    });
});

describe('the checks fail when they should', () => {
    const graph = (files: Record<string, string>) => {
        const texts = new Map(Object.entries(files));
        return collectEdges(texts, new Set(texts.keys())).edges;
    };
    const boundary = 'src/boundary/emit/index.ts';

    it('reports the boundary forbidden imports, aliased, re-exported, dynamic and required', () => {
        const edges = graph({
            [boundary]: [
                "import { emitBoundary } from '@/src/boundary/index.ts';",
                "import { lowerC } from '@/src/backends/c/lower.ts';",
                "export type { X } from '@/src/specialize/resolve.ts';",
                "import lower from '@/src/backends/c/lower.ts';",
                "import * as ir from '@/src/concrete-ir/concrete-ir.ts';",
                "import '@/src/optimized-ir/optimize.ts';",
                "const d = import('../../optimized-ir/optimize.ts');",
                "const p = require('../../concrete-ir/lower-concrete.ts');",
            ].join('\n'),
            'src/backends/c/lower.ts': '',
            'src/specialize/resolve.ts': '',
            'src/concrete-ir/concrete-ir.ts': '',
            'src/optimized-ir/optimize.ts': '',
            'src/concrete-ir/lower-concrete.ts': '',
            'src/boundary/index.ts': '',
        });
        expect(layerViolations(edges)).toEqual([
            `${boundary} -> src/backends/c/lower.ts`,
            `${boundary} -> src/concrete-ir/concrete-ir.ts`,
            `${boundary} -> src/concrete-ir/lower-concrete.ts`,
            `${boundary} -> src/optimized-ir/optimize.ts`,
            `${boundary} -> src/specialize/resolve.ts`,
        ]);
    });

    it('ignores comments for every rule, and sees type-only imports for the layer rule only', () => {
        const edges = graph({
            [boundary]: [
                "// import x from '../backends/c/lower.ts';",
                "/* export * from '@/src/concrete-ir/ir.ts'; */",
                "import { y } from '../types.ts';",
                "type T = import('@/src/specialize/resolve.ts').Resolved;",
                "import type { Z } from '@/src/backends/c/lower.ts';",
            ].join('\n'),
            'src/boundary/types.ts': '',
            'src/specialize/resolve.ts': '',
            'src/backends/c/lower.ts': '',
            'src/concrete-ir/ir.ts': '',
        });
        expect(layerViolations(edges)).toEqual([
            `${boundary} -> src/backends/c/lower.ts`,
            `${boundary} -> src/specialize/resolve.ts`,
        ]);
        expect(findCycles(edges)).toEqual([]);
    });

    it('reports a lower layer that imports a higher one', () => {
        const edges = graph({
            'src/frontend/check.ts': "import { x } from '../typed-ir/lower.ts';",
            'src/typed-ir/lower.ts': "import { y } from '../frontend/check.ts';",
        });
        expect(layerViolations(edges)).toEqual(['src/frontend/check.ts -> src/typed-ir/lower.ts']);
    });

    it('reports a loose file that imports cli, and a layer that imports the test directory', () => {
        const edges = graph({
            'src/loose.ts': "import { z } from '../cli/main.ts';",
            'cli/main.ts': "import { t } from '../test/helper.ts';",
            'test/helper.ts': '',
        });
        expect(layerViolations(edges)).toEqual([
            'cli/main.ts -> test/helper.ts',
            'src/loose.ts -> cli/main.ts',
        ]);
    });

    it('allows loose files and parser-generator to be imported by any layer', () => {
        const edges = graph({
            'web/App.tsx':
                "import { a } from '../src/util.ts';\nimport { p } from '../parser-generator/lexer.ts';",
            'src/util.ts': '',
            'parser-generator/lexer.ts': '',
        });
        expect(layerViolations(edges)).toEqual([]);
    });

    it('reports a runtime cycle, prints its path, and ignores type-only cycles', () => {
        const runtime = graph({
            'src/a.ts': "import { b } from './b.ts';\nexport const a = () => b();",
            'src/b.ts': "import { a } from './a.ts';\nexport const b = () => a();",
        });
        expect(findCycles(runtime)).toEqual(['src/a.ts -> src/b.ts -> src/a.ts']);
        const typeOnly = graph({
            'src/a.ts': "import type { B } from './b.ts';\nexport type A = B;",
            'src/b.ts': "import { type A } from './a.ts';\nexport type B = A;",
        });
        expect(findCycles(typeOnly)).toEqual([]);
    });

    it('reports a cycle through a dynamic import and a self import', () => {
        const dynamic = graph({
            'src/a.ts': "export const load = () => import('./b.ts');",
            'src/b.ts': "import { load } from './a.ts';\nexport const again = load;",
        });
        expect(findCycles(dynamic)).toEqual(['src/a.ts -> src/b.ts -> src/a.ts']);
        const self = graph({ 'src/c.ts': "export * from './c.ts';" });
        expect(findCycles(self)).toEqual(['src/c.ts -> src/c.ts']);
    });

    it('counts a component that is used only in JSX as a run-time import', () => {
        const edges = graph({
            'web/View.tsx':
                "import { Panel } from './Panel.tsx';\nexport const v = () => <Panel />;",
            'web/Panel.tsx':
                "import { View } from './View.tsx';\nexport const Panel = () => <View />;",
        });
        expect(findCycles(edges)).toEqual(['web/Panel.tsx -> web/View.tsx -> web/Panel.tsx']);
    });

    it('reports an exception that is no longer violated, and a violation that is not listed', () => {
        expect(
            compareExceptions(
                ['src/a.ts -> src/b.ts'],
                ['src/a.ts -> src/b.ts', 'src/c.ts -> src/d.ts'],
            ),
        ).toEqual({ unlisted: [], stale: ['src/c.ts -> src/d.ts'] });
        expect(compareExceptions(['src/a.ts -> src/b.ts'], [])).toEqual({
            unlisted: ['src/a.ts -> src/b.ts'],
            stale: [],
        });
    });
});
