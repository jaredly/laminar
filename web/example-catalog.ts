import { checkedEntry } from '../src/entry-boundary.ts';
import { isHeader, isTypeDecl, type TopItem } from '../src/frontend/ast.ts';
import { moduleDirectory, normalizeModulePath } from '../src/module-path.ts';
import { parseSource } from '../src/parse.ts';
import { platformEntryFile } from '../src/platform/manifest.ts';
import { exampleImportClosure } from './example-imports.ts';
import { starterExamples } from './starter-examples.ts';

export const exampleGroups = ['Learn the basics', 'Complex applications', 'Benchmarks'] as const;
export type PlaygroundExample = {
    name: string;
    description: string;
    compileOnly: boolean;
    screenshot?: string;
    source: string;
    filename: string;
    pure: boolean;
    /** The entry's virtual path, also exposed as path for callers that only check the entry. */
    entryPath: string;
    path: string;
    appFiles: readonly string[];
    platform?: {
        name: string;
        root: string;
        files: readonly string[];
    };
    group: (typeof exampleGroups)[number];
};

export type ExamplePlatformManifest = {
    id?: string;
    modules?: readonly string[];
    entries?: readonly string[];
};

const exampleRoot = '../examples/';
const benchmarkRoot = '../bench/algorithms/laminar/';
const virtualPath = (path: string) => {
    if (path.startsWith('/playground/')) return path;
    const relative = path.startsWith(exampleRoot) ? path.slice(exampleRoot.length) : path.slice(3);
    return `/playground/${relative}`;
};

export function examplePlatformManifests(inventory: Readonly<Record<string, string>>) {
    return Object.fromEntries(
        Object.entries(inventory)
            .filter(([path]) => path.endsWith('/platform.json'))
            .map(([path, source]): [string, ExamplePlatformManifest] => [path, JSON.parse(source)]),
    );
}

export function readExampleFile(
    inventory: Readonly<Record<string, string>>,
    example: PlaygroundExample,
    path: string,
): string | undefined {
    if (path === example.entryPath) return example.source;
    if (example.appFiles.includes(path) || example.platform?.files.includes(path))
        return inventory[path];
    return undefined;
}

const featured: Partial<
    Record<string, Pick<PlaygroundExample, 'name' | 'description' | 'screenshot'>>
> = {
    'examples/platforms/game-2d/apps/asteroids.lm': {
        name: 'Asteroids',
        screenshot: '/example-images/asteroids.jpg',
        description:
            'Fly through an asteroid field, split rocks with your blaster, and dodge flocks of space boids.',
    },
    'examples/programs/mandelbrot.lm': {
        name: 'Mandelbrot',
        screenshot: '/example-images/mandelbrot.jpg',
        description: 'Render the Mandelbrot set and open the generated bitmap in the Files panel.',
    },
    'examples/platforms/tea-ui/apps/todo/main.lm': {
        name: 'Todo',
        description: 'Build a task list with a model, messages, and a declarative tea-ui view.',
    },
    'examples/platforms/game-2d/apps/pong.lm': {
        name: 'Pong',
        description: 'Play a two-paddle game built with the game-2d platform.',
    },
    'examples/pure/1-plain-fns.lm': {
        name: 'Plain functions',
        description: 'Evaluate simple function calls and see their resulting values.',
    },
    generic: {
        name: 'Generic functions',
        description: 'Call one function with different types of arguments.',
    },
    repl: {
        name: 'Using the REPL',
        description: 'Run the document, then call its functions and define new ones in the prompt.',
    },
};

function leadingDescription(source: string): string | undefined {
    for (const line of source.trimStart().split(/\r?\n/)) {
        const comment = /^\s*\/{2,}\s*(.*)$/.exec(line)?.[1].trim();
        if (comment === undefined) break;
        if (/\p{L}|\p{N}/u.test(comment)) return comment;
    }
    return undefined;
}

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

function describeSource(source: string) {
    const items = parseSource(source).items.flatMap((item) =>
        item.kind === 'valid' ? [item.value] : [],
    );
    return {
        entry: items.some(isEntryItem),
        platformHeader: items.find((item) => item.type === 'app-header')?.path,
        packageSource: items.some((item) => isHeader(item) && item.type !== 'app-header'),
        imports: items.flatMap((item) => (item.type === 'import' ? [item.path] : [])),
    };
}

function packageInventory(
    manifests: Record<string, ExamplePlatformManifest>,
    sources: Record<string, string>,
) {
    return new Map(
        Object.entries(manifests).map(([path, manifest]) => {
            const manifestPath = virtualPath(path);
            const root = moduleDirectory(manifestPath);
            const link = `${root}/${platformEntryFile}`;
            return [
                root,
                {
                    id: manifest.id,
                    name: manifest.id?.split(':').at(-1) ?? root.split('/').at(-1)!,
                    root,
                    files: [
                        `${root}/platform.lm`,
                        ...(Object.hasOwn(sources, link) ? [link] : []),
                        ...(manifest.modules ?? []).map((name) => `${root}/${name}.lm`).sort(),
                        manifestPath,
                    ],
                },
            ];
        }),
    );
}

function selectedPackageRoot(path: string, header: string | undefined): string | undefined {
    if (!header?.startsWith('./') && !header?.startsWith('../')) return undefined;
    return normalizeModulePath(`${moduleDirectory(path)}/${header}`);
}

/** Paths form stable IDs, including subdirectories so duplicate basenames stay distinct. */
export function createExampleCatalog(
    examples: Record<string, string>,
    benchmarks: Record<string, string>,
    manifests: Record<string, ExamplePlatformManifest> = {},
    runnablePlatforms: ReadonlySet<string> = new Set(),
): Record<string, PlaygroundExample> {
    const sources = Object.fromEntries(
        Object.entries({ ...examples, ...benchmarks }).map(([path, source]) => [
            virtualPath(path),
            source,
        ]),
    );
    const packages = packageInventory(manifests, sources);
    const packageParts = new Set([...packages.values()].flatMap(({ files }) => files));
    const parsed = new Map<string, ReturnType<typeof describeSource>>();
    const describe = (path: string) => {
        let info = parsed.get(path);
        if (!info && Object.hasOwn(sources, path)) {
            info = describeSource(sources[path]);
            parsed.set(path, info);
        }
        return info;
    };
    const closure = (path: string) => exampleImportClosure(path, (file) => describe(file)?.imports);

    // Find imported support files even when they have no import list of their own.
    const examplesByPath = Object.keys(examples).map(virtualPath);
    const candidates = examplesByPath.filter(
        (path) =>
            !path.split('/').includes('hostile') &&
            !packageParts.has(path) &&
            !describe(path)?.packageSource,
    );
    const closures = new Map(candidates.map((path) => [path, closure(path)]));
    const imported = new Set([...closures.values()].flatMap(({ peers }) => peers));
    const catalog: Record<string, PlaygroundExample> = {};
    for (const [id, example] of Object.entries(starterExamples)) {
        const entryPath = '/playground/main.lm';
        catalog[id] = {
            ...example,
            ...(featured[id] ?? {
                description: leadingDescription(example.source) ?? 'A Laminar starter example.',
            }),
            filename: 'main.lm',
            pure: false,
            path: entryPath,
            entryPath,
            appFiles: [entryPath],
            compileOnly: false,
            group: 'Learn the basics',
        };
    }
    const add = (
        filename: string,
        source: string,
        benchmark: boolean,
        platformHeader: string | undefined,
        peers: readonly string[],
    ) => {
        const id = `${benchmark ? 'benchmarks' : 'examples'}/${filename}`;
        const authored = benchmark ? benchmarks[benchmarkRoot + filename] : source;
        const entryPath = virtualPath((benchmark ? benchmarkRoot : exampleRoot) + filename);
        const packageRoot = selectedPackageRoot(entryPath, platformHeader);
        const platform = packageRoot === undefined ? undefined : packages.get(packageRoot);
        const group = benchmark
            ? 'Benchmarks'
            : platformHeader || /^(platforms|programs|servers)\//.test(filename)
              ? 'Complex applications'
              : 'Learn the basics';
        const card = featured[id];
        catalog[id] = {
            name: card?.name ?? filename,
            description:
                card?.description ??
                leadingDescription(authored) ??
                (benchmark ? 'A Laminar performance benchmark.' : 'An example Laminar program.'),
            ...(card?.screenshot && { screenshot: card.screenshot }),
            filename,
            pure: !benchmark && filename.startsWith('pure/'),
            path: entryPath,
            entryPath,
            source,
            appFiles: [entryPath, ...peers.filter((path) => !packageParts.has(path))],
            platform,
            compileOnly: platformHeader !== undefined && !runnablePlatforms.has(platform?.id ?? ''),
            group,
        };
    };
    for (const path of Object.keys(examples).sort()) {
        const entryPath = virtualPath(path);
        const imports = closures.get(entryPath);
        if (!imports || imports.missing.length) continue;
        const info = describe(entryPath)!;
        if (!info.entry && (info.imports.length || imported.has(entryPath))) continue;
        add(
            path.slice(exampleRoot.length),
            examples[path],
            false,
            info.platformHeader,
            imports.peers,
        );
    }
    for (const path of Object.keys(benchmarks).sort()) {
        if (path === `${benchmarkRoot}io.lm`) continue;
        const entryPath = virtualPath(path);
        const filename = path.slice(benchmarkRoot.length);
        const source = `// Benchmark: ${filename}\n// Input: length, batches (at least 1), then values; one integer per line.\n${checkedEntry(`${benchmarks[`${benchmarkRoot}io.lm`]}\n${benchmarks[path]}`)}`;
        const info = describeSource(source);
        const { peers } = exampleImportClosure(entryPath, (path) =>
            path === entryPath ? info.imports : describe(path)?.imports,
        );
        add(filename, source, true, info.platformHeader, peers);
    }
    // Keep starter and featured cards first within their own sections. The remaining cards follow
    // stable path order, with identical basenames still identified by their full paths.
    const ids = [
        ...new Set([
            ...Object.keys(starterExamples),
            ...Object.keys(featured),
            ...Object.keys(catalog),
        ]),
    ];
    return Object.fromEntries(
        ids.filter((id) => Object.hasOwn(catalog, id)).map((id) => [id, catalog[id]]),
    );
}
