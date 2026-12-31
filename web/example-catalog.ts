import { checkedEntry } from '../src/entry-boundary.ts';
import { isHeader, isTypeDecl, type TopItem } from '../src/frontend/ast.ts';
import { isSuppliedImport } from '../src/module-graph.ts';
import { importFilename, ModuleHostError, moduleDirectory } from '../src/module-path.ts';
import { parseSource } from '../src/parse.ts';
import { platformEntryFile } from '../src/platform/manifest.ts';
import { starterExamples } from './starter-examples.ts';

export const exampleGroups = ['Getting started', 'Examples', 'Benchmarks'] as const;
export type PlaygroundExample = {
    name: string;
    source: string;
    filename: string;
    pure: boolean;
    path: string;
    group: (typeof exampleGroups)[number];
};

export type ExamplePlatformManifest = {
    modules?: readonly string[];
    entries?: readonly string[];
};

function isEntryItem(item: TopItem): boolean {
    if (isHeader(item)) return item.type === 'app-header';
    if (isTypeDecl(item)) return false;
    switch (item.type) {
        case 'fn':
            return item.name === 'main';
        case 'decl':
            return item.name.text === 'main';
        case 'impl':
        case 'const':
        case 'derive':
        case 'test':
        case 'rejects':
        case 'import':
            return false;
        default:
            return true; // A top-level expression, including a let.
    }
}

function pickerExamples(
    examples: Record<string, string>,
    manifests: Record<string, ExamplePlatformManifest>,
): Set<string> {
    // Some inventory modules have no imports, and link files can end with an expression.
    const packageParts = new Set<string>();
    for (const [path, { modules, entries }] of Object.entries(manifests)) {
        const directory = moduleDirectory(path);
        for (const name of modules ?? []) packageParts.add(`${directory}/${name}.lm`);
        if (entries?.length) packageParts.add(`${directory}/${platformEntryFile}`);
    }

    const parsed = new Map<string, { entry: boolean; imports: string[] }>();
    for (const [path, source] of Object.entries(examples)) {
        if (path.split('/').includes('hostile') || packageParts.has(path)) continue;
        const items = parseSource(source).items.flatMap((item) =>
            item.kind === 'valid' ? [item.value] : [],
        );
        if (items.some((item) => isHeader(item) && item.type !== 'app-header')) continue;
        parsed.set(path, {
            entry: items.some(isEntryItem),
            imports: items.flatMap((item) => (item.type === 'import' ? [item.path] : [])),
        });
    }

    // Find local dependencies that do not themselves import anything (e.g. a model type).
    // Bare import paths are relative to the entry directory, even in transitive modules.
    const imported = new Set<string>();
    const visited = new Set<string>();
    const visit = (path: string, sourceRoot: string) => {
        const key = `${sourceRoot}\0${path}`;
        if (visited.has(key)) return;
        visited.add(key);
        for (const specifier of parsed.get(path)!.imports) {
            let dependency: string;
            try {
                dependency = importFilename(specifier, path, sourceRoot);
            } catch (error) {
                // Qualified platform imports are covered by the package inventory above.
                if (error instanceof ModuleHostError) continue;
                throw error;
            }
            if (!parsed.has(dependency)) continue;
            imported.add(dependency);
            visit(dependency, sourceRoot);
        }
    };
    for (const path of parsed.keys()) visit(path, moduleDirectory(path));

    // The playground mounts an example together with the example files it reaches by imports (see
    // scripts/bundle-playground-platforms.ts). Any other local module, such as lib/state/Seq.lm, is not
    // mounted, so an example that reaches one cannot load and is not offered.
    const localImports = (path: string, sourceRoot: string): [string, string][] =>
        parseSource(examples[path]).items.flatMap((item) => {
            if (item.kind !== 'valid' || item.value.type !== 'import') return [];
            // Rng and Json come with the compiler, so there is no file to mount.
            if (isSuppliedImport(item.value.path)) return [];
            try {
                return [[importFilename(item.value.path, path, sourceRoot), sourceRoot]];
            } catch (error) {
                // Qualified platform imports are covered by the package inventory above.
                if (error instanceof ModuleHostError) return [];
                throw error;
            }
        });
    const mountable = (path: string, sourceRoot: string, seen: Set<string>): boolean => {
        if (seen.has(path)) return true;
        seen.add(path);
        return localImports(path, sourceRoot).every(
            ([dependency, root]) =>
                Object.hasOwn(examples, dependency) && mountable(dependency, root, seen),
        );
    };

    return new Set(
        [...parsed]
            .filter(
                ([path, { entry, imports }]) =>
                    mountable(path, moduleDirectory(path), new Set()) &&
                    (entry || (!imports.length && !imported.has(path))),
            )
            .map(([path]) => path),
    );
}

/** Paths form stable IDs, including subdirectories so duplicate basenames stay distinct. */
export function createExampleCatalog(
    examples: Record<string, string>,
    benchmarks: Record<string, string>,
    manifests: Record<string, ExamplePlatformManifest> = {},
): Record<string, PlaygroundExample> {
    const catalog: Record<string, PlaygroundExample> = {};
    const included = pickerExamples(examples, manifests);
    for (const [id, example] of Object.entries(starterExamples)) {
        catalog[id] = {
            ...example,
            filename: 'main.lm',
            pure: false,
            path: '/playground/main.lm',
            group: 'Getting started',
        };
    }
    const add = (files: Record<string, string>, root: string, group: 'Examples' | 'Benchmarks') => {
        for (const path of Object.keys(files).sort()) {
            if (group === 'Examples' ? !included.has(path) : path === `${root}io.lm`) continue;
            const filename = path.slice(root.length);
            const source =
                group === 'Benchmarks'
                    ? `// Benchmark: ${filename}\n// Input: length, batches (at least 1), then values; one integer per line.\n${checkedEntry(`${benchmarks[`${root}io.lm`]}\n${files[path]}`)}`
                    : files[path];
            catalog[`${group.toLowerCase()}/${filename}`] = {
                name: filename,
                filename,
                pure: group === 'Examples' && filename.startsWith('pure/'),
                path: `/playground/${group === 'Benchmarks' ? 'bench/algorithms/laminar/' : ''}${filename}`,
                source,
                group,
            };
        }
    };
    add(examples, '../examples/', 'Examples');
    add(benchmarks, '../bench/algorithms/laminar/', 'Benchmarks');
    return catalog;
}
