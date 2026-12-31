// Shared context discovery for a Laminar source file. This module is filesystem-injected and
// free of Node APIs so both the CLI and the language server resolve "which project owns this
// file" through the same rules. The compiler core still receives explicit sources and packages;
// only the adapters read files.
import type { BoundaryProfile } from './boundary/types.ts';
import type { CompileSession } from './cache-types.ts';
import { analyzeDefaultPlatformForEditor } from './default-platform.ts';
import { ModuleHostError, type ModuleHost, type ImportRequest } from './module-graph.ts';
import { importFilename, normalizeModulePath, toModulePath } from './module-path.ts';
import { parseSource, type Parse, type ParseReport } from './parse.ts';
import { linkApplication } from './platform/link.ts';
import {
    defaultPlatformId,
    loadPlatformConfig,
    platformEntryFile,
    selectPlatformAdapter,
} from './platform/manifest.ts';
import { analyzePlatformProjectForEditor } from './platform/prepare.ts';
import type { LoadPackage, PackageSource } from './platform/packages.ts';
import type { SourceUnit } from './sources.ts';

/** The small filesystem surface context discovery may touch. Paths are slash-separated. */
export type FileContextFilesystem = {
    exists(path: string): boolean;
    read(path: string): string;
    readdir(path: string): readonly string[];
    realpath(path: string): string;
};

const GENERATED_DIRECTORIES = new Set([
    'node_modules',
    'laminar_generated',
    'dist',
    'build',
    'target',
]);

function slash(path: string): string {
    return toModulePath(path);
}

function isDriveRoot(path: string): boolean {
    return /^[A-Za-z]:\/$/.test(path);
}

function normalizePath(path: string): string {
    const raw = slash(path);
    if (isDriveRoot(raw) || /^[A-Za-z]:$/.test(raw)) return `${raw.slice(0, 2)}/`;
    return normalizeModulePath(raw);
}

function isAbsolutePath(path: string): boolean {
    const raw = slash(path);
    return raw.startsWith('/') || /^[A-Za-z]:\//.test(raw) || /^[A-Za-z]:$/.test(raw);
}

function dirname(path: string): string {
    const normalized = normalizePath(path);
    if (normalized === '/' || isDriveRoot(normalized)) return normalized;
    const slashAt = normalized.lastIndexOf('/');
    if (slashAt < 0) return '.';
    if (slashAt === 0) return '/';
    const parent = normalized.slice(0, slashAt);
    return /^[A-Za-z]:$/.test(parent) ? `${parent}/` : parent;
}

function basename(path: string): string {
    const normalized = normalizePath(path);
    if (normalized === '/' || isDriveRoot(normalized)) return '';
    return normalized.slice(normalized.lastIndexOf('/') + 1);
}

function joinPath(base: string, child: string): string {
    const normalized = normalizePath(base);
    return normalizePath(
        normalized.endsWith('/') ? `${normalized}${child}` : `${normalized}/${child}`,
    );
}

function withoutTrailingSlash(path: string): string {
    const normalized = normalizePath(path);
    return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
}

function within(root: string, path: string): boolean {
    const canonicalRoot = withoutTrailingSlash(root);
    const target = normalizePath(path);
    if (canonicalRoot === '/') return target.startsWith('/');
    return target === canonicalRoot || target.startsWith(`${canonicalRoot}/`);
}

function relativePath(root: string, path: string): string {
    const canonicalRoot = withoutTrailingSlash(root);
    const target = normalizePath(path);
    if (target === canonicalRoot) return '';
    if (canonicalRoot === '/') return target.slice(1);
    return target.slice(canonicalRoot.length + 1);
}

function resolveRelative(base: string, path: string): string {
    return isAbsolutePath(path) ? normalizePath(path) : joinPath(base, path);
}

/** A platform package selected by a local `app` header, or a free module's owning apps. */
export type ApplicationContext = {
    kind: 'application';
    /** Canonical path of the application root. */
    path: string;
    /** The `app` header path as written, when the root has one. */
    platform?: string;
    /** Canonical directory of the local platform package selected by the header. */
    platformPackage?: string;
};

export type PlatformPackageRole = 'contract' | 'module' | 'entry';

export type PlatformPackageContext = {
    kind: 'platform-package';
    /** Canonical path of the requested file. */
    path: string;
    /** Canonical directory containing `platform.json` and `platform.lm`. */
    packageRoot: string;
    role: PlatformPackageRole;
    /** Package-relative module name without `.lm`, for `module` files (declared or candidate). */
    module?: string;
    /** Whether a module is listed in the package manifest's `modules` inventory. */
    listed?: boolean;
};

export type ModuleContext = {
    kind: 'module';
    /** Canonical path of the requested file. */
    path: string;
    /** Applications whose module graph loads this file, sorted deterministically. */
    applications: readonly string[];
};

export type FileContext = ApplicationContext | PlatformPackageContext | ModuleContext;

export type FileContextOptions = {
    filesystem: FileContextFilesystem;
    /** Open documents override disk for these canonical paths. */
    overlay?: ReadonlyMap<string, string>;
    /** Discovery does not read above this canonical directory. */
    workspaceRoot?: string;
    /** Explicit application root, relative to the workspace root unless absolute. */
    application?: string;
    sourceRoot?: string;
    profile?: BoundaryProfile;
    session?: CompileSession;
};

function appHeader(text: string, parse: Parse): { path: string; alias: string } | undefined {
    const report: ParseReport = parse(text);
    for (const item of report.items)
        if (item.kind === 'valid' && item.value.type === 'app-header')
            return { path: item.value.path, alias: item.value.alias.text };
    return undefined;
}

function hasApplicationHeader(text: string, parse: Parse): boolean {
    return appHeader(text, parse) !== undefined;
}

function pathComponents(path: string): { root: string; components: string[] } | undefined {
    const normalized = normalizePath(path);
    if (/^[A-Za-z]:\//.test(normalized))
        return { root: `${normalized.slice(0, 2)}/`, components: normalized.slice(3).split('/') };
    if (normalized.startsWith('//')) {
        // UNC paths: //server/share/...
        const parts = normalized.slice(2).split('/');
        if (parts.length >= 2)
            return {
                root: `//${parts[0]}/${parts[1]}/`,
                components: parts.slice(2),
            };
    }
    if (normalized.startsWith('/'))
        return { root: '/', components: normalized.slice(1).split('/') };
    return undefined;
}

function isSkippedDirectory(name: string): boolean {
    return name.startsWith('.') || GENERATED_DIRECTORIES.has(name.toLowerCase());
}

/**
 * Resolve the project context that owns a file. The resolver is synchronous and side-effect free;
 * its workspace application index and per-application ownership sets are cached until
 * `invalidate` or `setOverlay`.
 */
export class FileContextResolver {
    readonly filesystem: FileContextFilesystem;
    readonly workspaceRoot?: string;
    readonly sourceRoot?: string;
    readonly profile?: BoundaryProfile;
    readonly session?: CompileSession;
    private readonly parse: Parse;
    private readonly explicitApplication?: string;
    private overlay = new Map<string, string>();
    /** Immediate overlay children by canonical parent directory, including ancestor directories. */
    private overlayChildren = new Map<string, Set<string>>();
    private overlayDirectories = new Set<string>();
    private workspaceApps?: readonly string[];
    private readonly loadedByApp = new Map<string, ReadonlySet<string>>();
    private host?: ModuleHost;

    constructor(options: FileContextOptions) {
        this.filesystem = options.filesystem;
        this.session = options.session;
        this.parse = options.session?.parse ?? parseSource;
        this.profile = options.profile;
        this.overlay = new Map();
        this.workspaceRoot = options.workspaceRoot
            ? this.canonicalPath(this.resolveInput(options.workspaceRoot))
            : undefined;
        if (options.overlay) this.applyOverlay(options.overlay);
        this.sourceRoot = options.sourceRoot
            ? this.canonicalPath(
                  this.workspaceRoot
                      ? this.resolveInput(options.sourceRoot, this.workspaceRoot)
                      : this.resolveInput(options.sourceRoot),
              )
            : undefined;
        if (options.application !== undefined)
            this.explicitApplication = this.canonicalPath(
                this.workspaceRoot
                    ? this.resolveInput(options.application, this.workspaceRoot)
                    : this.resolveInput(options.application),
            );
    }

    /** Replace the open-document overlay and invalidate cached discovery. */
    setOverlay(overlay: ReadonlyMap<string, string>): void {
        this.overlay = new Map();
        this.overlayChildren = new Map();
        this.overlayDirectories = new Set();
        this.applyOverlay(overlay);
        this.invalidate();
    }

    /** Drop cached workspace apps and module ownership after disk or overlay changes. */
    invalidate(_path?: string): void {
        this.workspaceApps = undefined;
        this.loadedByApp.clear();
    }

    private applyOverlay(overlay: ReadonlyMap<string, string>): void {
        for (const [rawPath, text] of overlay) {
            const path = this.canonicalPath(this.resolveInput(rawPath));
            this.overlay.set(path, text);
            let child = path;
            for (;;) {
                const parent = dirname(child);
                if (parent === child) break;
                let entries = this.overlayChildren.get(parent);
                if (!entries) {
                    entries = new Set();
                    this.overlayChildren.set(parent, entries);
                }
                entries.add(basename(child));
                this.overlayDirectories.add(parent);
                child = parent;
            }
        }
    }

    private resolveInput(path: string, base?: string): string {
        if (isAbsolutePath(path)) return normalizePath(path);
        const root = base ?? this.workspaceRoot;
        return root ? resolveRelative(root, path) : normalizePath(path);
    }

    private canonicalPath(path: string): string {
        let current = normalizePath(path);
        const tail: string[] = [];
        for (;;) {
            try {
                if (this.filesystem.exists(current))
                    return normalizePath(
                        tail
                            .reverse()
                            .reduce(
                                (base, part) => joinPath(base, part),
                                this.filesystem.realpath(current),
                            ),
                    );
            } catch {
                // Fall through to the parent; a missing or overlay-only path still has a canonical
                // existing ancestor.
            }
            const parent = dirname(current);
            if (parent === current) return normalizePath(path);
            tail.push(basename(current));
            current = parent;
        }
    }

    private diskExists(path: string): boolean {
        try {
            return this.filesystem.exists(path);
        } catch {
            return false;
        }
    }

    private effectiveExists(path: string): boolean {
        const canonical = normalizePath(path);
        return (
            this.overlay.has(canonical) ||
            this.overlayDirectories.has(canonical) ||
            this.diskExists(canonical)
        );
    }

    private effectiveRead(path: string): string | undefined {
        const canonical = normalizePath(path);
        const overlay = this.overlay.get(canonical);
        if (overlay !== undefined) return overlay;
        if (!this.diskExists(canonical)) return undefined;
        try {
            return this.filesystem.read(canonical);
        } catch {
            return undefined;
        }
    }

    private effectiveReaddir(path: string): string[] {
        const canonical = normalizePath(path);
        const names = new Set<string>();
        if (this.diskExists(canonical)) {
            try {
                for (const entry of this.filesystem.readdir(canonical)) names.add(entry);
            } catch {
                // Not a directory or unreadable; overlay entries below still count.
            }
        }
        for (const entry of this.overlayChildren.get(canonical) ?? []) names.add(entry);
        return [...names].sort();
    }

    private isDirectory(path: string): boolean {
        const canonical = normalizePath(path);
        if (this.overlayDirectories.has(canonical)) return true;
        if (!this.diskExists(canonical)) return false;
        try {
            this.filesystem.readdir(canonical);
            return true;
        } catch {
            return false;
        }
    }

    private loadPackage: LoadPackage = (directory) => {
        const root = this.canonicalPath(directory);
        const contractText = this.effectiveRead(joinPath(root, 'platform.lm'));
        const configText = this.effectiveRead(joinPath(root, 'platform.json'));
        if (contractText === undefined || configText === undefined) return undefined;
        const contractPath = joinPath(root, 'platform.lm');
        const configPath = joinPath(root, 'platform.json');
        const packageSource: PackageSource = {
            contract: { id: contractPath, path: contractPath, text: contractText },
            config: { id: configPath, path: configPath, text: configText },
        };
        return packageSource;
    };

    private loadedSetOf(program: {
        graph: { sources: { list(): readonly SourceUnit[] } };
    }): Set<string> {
        const loaded = new Set<string>();
        for (const unit of program.graph.sources.list()) {
            loaded.add(normalizePath(unit.path));
            loaded.add(normalizePath(unit.id));
        }
        return loaded;
    }

    private analyzeLocalApplication(
        application: SourceUnit,
        header: { path: string; alias: string },
    ): { graph: { sources: { list(): readonly SourceUnit[] } } } | undefined {
        if (!header.path.startsWith('./') && !header.path.startsWith('../')) return undefined;
        const lexicalRoot = resolveRelative(dirname(application.path), header.path);
        if (!this.effectiveExists(lexicalRoot)) return undefined;
        const packageRoot = this.canonicalPath(lexicalRoot);
        const contractPath = joinPath(packageRoot, 'platform.lm');
        const configPath = joinPath(packageRoot, 'platform.json');
        const contractText = this.effectiveRead(contractPath);
        const configText = this.effectiveRead(configPath);
        if (contractText === undefined || configText === undefined) return undefined;
        const contract: SourceUnit = { id: contractPath, path: contractPath, text: contractText };
        const config: SourceUnit = { id: configPath, path: configPath, text: configText };
        const configured = loadPlatformConfig(config);
        const entryText = configured.entries?.length
            ? this.effectiveRead(joinPath(packageRoot, platformEntryFile))
            : '';
        if (entryText === undefined) return undefined;
        const entryPath = joinPath(packageRoot, platformEntryFile);
        const entrySource = configured.entries?.length
            ? { id: entryPath, path: entryPath, text: entryText }
            : undefined;
        const linked = linkApplication(
            application,
            configured,
            header.alias,
            entryText,
            this.parse,
            entrySource,
        );
        const [first] = configured.adapters;
        const profile =
            this.profile ??
            (first && configured.adapters.every(({ profile }) => profile !== 'c-native')
                ? first.profile
                : 'c-native');
        const adapter = selectPlatformAdapter(configured, config, profile);
        return analyzePlatformProjectForEditor({
            root: linked.root,
            contract,
            config,
            host: this.moduleHost(),
            loadPackage: this.loadPackage,
            sourceRoot: this.sourceRoot,
            session: this.session,
            profile: adapter.profile,
            linkedModules: configured.linkImports,
            linkStart: linked.linkStart,
            sourceOrigins: linked.sourceOrigins,
        });
    }

    private moduleHost(): ModuleHost {
        return (this.host ??= {
            load: (request: ImportRequest): SourceUnit => {
                const filename = normalizePath(
                    importFilename(request.path, request.importer.path, request.sourceRoot),
                );
                const parts = pathComponents(filename);
                if (parts) {
                    let directory = parts.root;
                    for (const component of parts.components) {
                        const entries = this.effectiveReaddir(directory);
                        if (!entries.includes(component)) {
                            const actual = entries.find(
                                (entry) => entry.toLowerCase() === component.toLowerCase(),
                            );
                            if (actual)
                                throw new ModuleHostError(
                                    'import-case',
                                    `Import component "${component}" has actual spelling "${actual}"`,
                                );
                            throw new ModuleHostError(
                                'import-not-found',
                                `Cannot find module ${filename}`,
                            );
                        }
                        directory = joinPath(directory, component);
                    }
                }
                const canonical = this.canonicalPath(filename);
                const text = this.effectiveRead(canonical);
                if (text === undefined)
                    throw new ModuleHostError('import-not-found', `Cannot find module ${filename}`);
                return { id: canonical, path: canonical, text };
            },
        });
    }

    /** Whether a candidate application's checked module graph contains `filePath`. */
    private applicationLoads(appPath: string): ReadonlySet<string> {
        const cached = this.loadedByApp.get(appPath);
        if (cached) return cached;
        const loaded = new Set<string>();
        try {
            const text = this.effectiveRead(appPath);
            const header = text === undefined ? undefined : appHeader(text, this.parse);
            if (text !== undefined && header) {
                const application: SourceUnit = { id: appPath, path: appPath, text };
                const program =
                    header.path === defaultPlatformId
                        ? analyzeDefaultPlatformForEditor(application, {
                              host: this.moduleHost(),
                              sourceRoot: this.sourceRoot,
                              session: this.session,
                              profile: this.profile,
                          })
                        : this.analyzeLocalApplication(application, header);
                if (program) for (const path of this.loadedSetOf(program)) loaded.add(path);
            }
        } catch {
            // A file that cannot be checked as an application does not own any module.
        }
        this.loadedByApp.set(appPath, loaded);
        return loaded;
    }

    private nearbyApplications(filePath: string): string[] {
        if (this.workspaceRoot && !within(this.workspaceRoot, filePath)) return [];
        const found = new Set<string>();
        let directory = dirname(filePath);
        for (;;) {
            if (this.workspaceRoot && !within(this.workspaceRoot, directory)) break;
            for (const name of this.effectiveReaddir(directory)) {
                if (!name.endsWith('.lm')) continue;
                const candidate = this.canonicalPath(joinPath(directory, name));
                if (candidate === filePath) continue;
                if (this.workspaceRoot && !within(this.workspaceRoot, candidate)) continue;
                const text = this.effectiveRead(candidate);
                if (text !== undefined && hasApplicationHeader(text, this.parse))
                    found.add(candidate);
            }
            if (this.workspaceRoot && directory === this.workspaceRoot) break;
            const parent = dirname(directory);
            if (parent === directory) break;
            directory = parent;
        }
        return [...found].sort();
    }

    private workspaceApplicationIndex(): readonly string[] {
        if (this.workspaceApps) return this.workspaceApps;
        const root = this.workspaceRoot;
        if (!root) return [];
        const apps = new Set<string>();
        const visited = new Set<string>();
        const visit = (directory: string): void => {
            const canonicalDir = this.canonicalPath(directory);
            if (visited.has(canonicalDir) || !within(root, canonicalDir)) return;
            visited.add(canonicalDir);
            for (const name of this.effectiveReaddir(canonicalDir)) {
                if (name.startsWith('.')) continue;
                const child = joinPath(canonicalDir, name);
                const canonicalChild = this.canonicalPath(child);
                if (!within(root, canonicalChild)) continue;
                if (this.isDirectory(canonicalChild)) {
                    if (!isSkippedDirectory(name)) visit(canonicalChild);
                } else if (name.endsWith('.lm')) {
                    const text = this.effectiveRead(canonicalChild);
                    if (text !== undefined && hasApplicationHeader(text, this.parse))
                        apps.add(canonicalChild);
                }
            }
        };
        visit(root);
        this.workspaceApps = [...apps].sort();
        return this.workspaceApps;
    }

    private enclosingPackage(filePath: string): string | undefined {
        let directory = dirname(filePath);
        for (;;) {
            if (this.workspaceRoot && !within(this.workspaceRoot, directory)) return undefined;
            if (
                this.effectiveExists(joinPath(directory, 'platform.json')) &&
                this.effectiveExists(joinPath(directory, 'platform.lm'))
            )
                return directory;
            if (this.workspaceRoot && directory === this.workspaceRoot) return undefined;
            const parent = dirname(directory);
            if (parent === directory) return undefined;
            directory = parent;
        }
    }

    private packageContext(filePath: string, root: string): PlatformPackageContext {
        const relative = relativePath(root, filePath);
        if (relative === 'platform.lm')
            return {
                kind: 'platform-package',
                path: filePath,
                packageRoot: root,
                role: 'contract',
            };
        if (relative === platformEntryFile)
            return { kind: 'platform-package', path: filePath, packageRoot: root, role: 'entry' };
        const module = relative.endsWith('.lm') ? relative.slice(0, -3) : relative;
        let modules: readonly string[] | undefined;
        const configText = this.effectiveRead(joinPath(root, 'platform.json'));
        if (configText !== undefined) {
            try {
                const parsed = JSON.parse(configText) as { modules?: unknown };
                if (
                    Array.isArray(parsed.modules) &&
                    parsed.modules.every((name): name is string => typeof name === 'string')
                )
                    modules = parsed.modules;
            } catch {
                // A malformed manifest still classifies the file for a package-level diagnostic.
            }
        }
        return {
            kind: 'platform-package',
            path: filePath,
            packageRoot: root,
            role: 'module',
            module,
            listed: modules?.includes(module) ?? false,
        };
    }

    private applicationContext(path: string): ApplicationContext {
        const text = this.effectiveRead(path);
        const header = text === undefined ? undefined : appHeader(text, this.parse);
        if (!header) return { kind: 'application', path };
        if (header.path === defaultPlatformId)
            return { kind: 'application', path, platform: header.path };
        if (header.path.startsWith('./') || header.path.startsWith('../')) {
            const packageRoot = this.canonicalPath(resolveRelative(dirname(path), header.path));
            return {
                kind: 'application',
                path,
                platform: header.path,
                platformPackage: packageRoot,
            };
        }
        return { kind: 'application', path, platform: header.path };
    }

    /**
     * Applications whose `app` header selects the local platform package at `packageRoot`, sorted
     * deterministically. Used as representatives for checking an entry fragment.
     */
    applicationsSelecting(packageRoot: string): string[] {
        const root = this.canonicalPath(this.resolveInput(packageRoot));
        const candidates = new Set<string>([
            ...this.nearbyApplications(joinPath(root, 'platform.lm')),
            ...this.workspaceApplicationIndex(),
        ]);
        const selecting: string[] = [];
        for (const candidate of [...candidates].sort()) {
            const text = this.effectiveRead(candidate);
            if (text === undefined) continue;
            const header = appHeader(text, this.parse);
            if (!header || (!header.path.startsWith('./') && !header.path.startsWith('../')))
                continue;
            const selected = this.canonicalPath(resolveRelative(dirname(candidate), header.path));
            if (selected === root) selecting.push(candidate);
        }
        return selecting;
    }

    /** Resolve `file` to its application, platform-package, or free-module context. */
    resolve(file: string, application?: string): FileContext {
        const path = this.canonicalPath(this.resolveInput(file));
        // 1. An explicit application override wins over everything, including package layout.
        const explicit = application ?? this.explicitApplication;
        if (explicit !== undefined) {
            const applicationPath = this.canonicalPath(
                this.workspaceRoot
                    ? this.resolveInput(explicit, this.workspaceRoot)
                    : this.resolveInput(explicit, dirname(path)),
            );
            return this.applicationContext(applicationPath);
        }
        // 2. The file itself has an `app` header.
        const text = this.effectiveRead(path);
        if (text !== undefined && hasApplicationHeader(text, this.parse))
            return this.applicationContext(path);
        // 3. Inside the nearest enclosing platform package.
        const packageRoot = this.enclosingPackage(path);
        if (packageRoot !== undefined) return this.packageContext(path, packageRoot);
        // 4. An application whose module graph loads the file: nearby first, then the cached index.
        const nearby = this.nearbyApplications(path);
        const nearbyOwners = nearby.filter((candidate) =>
            this.applicationLoads(candidate).has(path),
        );
        if (nearbyOwners.length)
            return { kind: 'module', path, applications: [...new Set(nearbyOwners)].sort() };
        const indexedOwners = this.workspaceApplicationIndex().filter((candidate) =>
            this.applicationLoads(candidate).has(path),
        );
        if (indexedOwners.length)
            return { kind: 'module', path, applications: [...new Set(indexedOwners)].sort() };
        // 5. Standalone fallback.
        return { kind: 'module', path, applications: [] };
    }
}

export function createFileContextResolver(options: FileContextOptions): FileContextResolver {
    return new FileContextResolver(options);
}

export function resolveFileContext(
    file: string,
    options: FileContextOptions,
    application?: string,
): FileContext {
    return new FileContextResolver(options).resolve(file, application);
}
