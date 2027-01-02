// Normal command integration for explicit platforms (`app { pf: platform "./dir" }`).
//
// This is the node-side driver around the toolchain-free coordinator in `src/platform/`: it reads
// the package as immutable snapshots, selects the adapter before any target or tool probing,
// links the application to the platform's entry wrappers, and feeds the validated boundary into
// the existing emit, assemble, cache and artifact-runner APIs. No foreign code is compiled by
// `check`, `emit` or `test`; host files are explicit content snapshots, never injected snippets.
import { mkdtempSync, readFileSync, realpathSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { HotVersion } from './backend/hot.ts';
import {
    detectAndroidTarget,
    detectTarget,
    detectTsBrowserTarget,
    detectTsTarget,
} from './backend/host.ts';
import { androidTarget, wasmTarget, type TargetConfig } from './backend/target.ts';
import {
    ANDROID_ABI_TRIPLES,
    androidIconStagePath,
    androidRecipeMetadata,
    type ResolvedAndroidApp,
} from './backends/c/android-config.ts';
import { loadAndroidAppConfig } from './backends/c/android-config-load.ts';
import {
    assembleArtifact,
    canonicalJson,
    diskInputMaterializer,
    emitBoundary,
    localToolchainResolver,
    memoryInputMaterializer,
    runArtifact,
    validateAssemblyDeclaration,
    validateBoundary,
    writeEmittedArtifact,
    type AssemblyFile,
    type AssemblyResult,
    isBrowserProfile,
    isCAssemblySection,
    isDirectWasmProfile,
    isReferenceAbi,
    type BoundaryProfile,
    type CachePolicy,
    type EmittedBoundary,
    type EmittedFile,
    type ToolchainResolver,
    type ValidatedAssemblySection,
    type ValidatedBoundary,
} from './boundary/index.ts';
import { collectFile, collectTree, type InputMaterializer } from './boundary/assemble/index.ts';
import { isGeneratedPath, joinRelative, parentDir } from './boundary/assemble/path.ts';
import { binaryFile, textFile } from './boundary/emit/files.ts';
import type { AssemblyRecipe, ReusedTsOperations } from './boundary/emit/types.ts';
import {
    defaultAssemblyDrivers,
    defaultBoundaryTargets,
    hostInterpreterSource,
} from './boundary-targets.ts';
import { defaultPlatformHostFiles } from './default-platform-hosts.ts';
import { prepareDefaultPlatform, usesDefaultPlatform } from './default-platform.ts';
import { EFFECT_INTERFACE_VERSION } from './effects.ts';
import { CompileError } from './frontend.ts';
import type { CheckOptions, GraphOptions } from './check-options.ts';
import type { CompileSession } from './cache-types.ts';
import { createFilesystemModuleHost } from './module-filesystem.ts';
import { toModulePath } from './module-path.ts';
import type { ModuleHost } from './modules.ts';
import { parseSource, type Parse } from './parse.ts';
import {
    generatedSourceFiles,
    pruneReusedSources,
    writeGeneratedSources,
} from './platform-generated.ts';
import { profileForTarget } from './platform-target.ts';
import {
    loadPlatformConfig,
    platformEntryFile,
    selectPlatformAdapter,
} from './platform/manifest.ts';
import {
    attempt,
    outcomeValue,
    preparePlatformAdapters,
    preparePlatformProject,
    type Outcome,
    type PlatformProjectInput,
} from './platform/prepare.ts';
import type { LoadPackage } from './platform/packages.ts';
import { headerItems, linkApplication } from './platform/link.ts';
import { freezePlatformSelection, type ResolvedPlatformSelection } from './runtime-services.ts';
import { SourceRegistry, type SourceUnit } from './sources.ts';
import { stableHash } from './stable-hash.ts';
import { schemaEncodingVersion, schemaTransportVersion } from './schema-shapes.ts';

/** True when the source selects a platform with an `app` header; syntax errors are not this. */
export function isPlatformApplication(text: string, parse: Parse = parseSource): boolean {
    try {
        return parse(text).items.some(
            (item) => item.kind === 'valid' && item.value.type === 'app-header',
        );
    } catch {
        return false;
    }
}

export { contractCheckTarget, profileForTarget, targetForProfile } from './platform-target.ts';

/**
 * The compiler platform parameter of a local platform package: its identity and empty compiler
 * authority, for compiler-only commands (`check --published`, `--export`, `--concrete`,
 * `--runtime`) on a source that is not an application. Applications select the package through
 * an `app` header and get the package's full contract and adapters.
 */
export function localPlatformSelection(directory: string): ResolvedPlatformSelection {
    const root = toModulePath(realpathSync(resolve(directory)));
    const contractPath = toModulePath(join(root, 'platform.lm'));
    const configPath = toModulePath(join(root, 'platform.json'));
    const contract = readText(contractPath, 'contract');
    const config = readText(configPath, 'manifest');
    const configured = loadPlatformConfig({ id: configPath, path: configPath, text: config });
    const headers = headerItems({ id: contractPath, path: contractPath, text: contract });
    const declaration = headers.find((header) => header.type === 'platform-header');
    if (!declaration || declaration.name !== configured.id)
        throw failure('contract-identity', 'Manifest identity must match the source contract', {
            id: contractPath,
            path: contractPath,
            text: contract,
        });
    const ownerId = configured.id;
    return freezePlatformSelection({
        ownerId,
        authority: {
            schemaVersion: 1,
            ownerId,
            bindings: [],
            operations: [],
            slots: {},
        },
        bindings: new Map(),
    });
}

function failure(code: string, message: string, source?: SourceUnit): CompileError {
    if (!source) return new CompileError('usage', `platform/${code}`, message);
    return CompileError.inSources(new SourceRegistry([source]), [
        {
            stage: 'usage',
            code: `platform/${code}`,
            message,
            primary: { sourceId: source.id, span: { start: 0, end: 1 } },
            related: [],
            help: [],
        },
    ]);
}

/** Told of a path just before it is read, so that a caller can rebuild when it changes. */
export interface ReadObserver {
    file(path: string): void;
    /** Every file under `directory` is read, except those that `ignores` accepts. */
    tree(directory: string): void;
    /** Whether an entry of a tree, by name, is not the author's (an editor's swap file). */
    ignores(name: string): boolean;
}

export type PlatformProjectRequest = Pick<GraphOptions, 'sourceRoot' | 'pure'> &
    Required<Pick<CheckOptions, 'typeErrors'>> &
    Pick<CheckOptions, 'ints' | 'onTypeErrors'> & {
        /** The application root as the user named it. */
        file: string;
        text: string;
        /** Canonical identity of the application root. */
        sourceId: string;
        /** A CLI target name (`native`, `go`, `ts`, etc.). */
        target: string;
        defaultPlatform?: boolean;
        optimize?: boolean;
        /** Supply a target without probing a foreign toolchain (tool-free emission). */
        resolveTarget?: (profile: BoundaryProfile) => TargetConfig;
        /**
         * The module host used to load application and library sources. Defaults to the filesystem
         * host. A caller that mounts content-addressed packages (`cli/distribution`) supplies a host
         * that assigns every source a path-independent id; the platform package itself is always
         * loaded from the directory the application header names.
         */
        moduleHost?: ModuleHost;
        /** The host's cache for this project; see `CompileSession`. */
        session?: CompileSession;
        /**
         * Also mirror emitted `laminar_generated/` files into the authored platform package source
         * tree so host imports resolve while developing. Defaults to `true` for local packages;
         * bundled and locked immutable packages must pass `false`.
         */
        writeGeneratedSources?: boolean;
        /**
         * Observes what is read of the platform package. The caller already has the application,
         * and imports go through `moduleHost`.
         */
        reads?: ReadObserver;
        /** Overrides the package entry source text when checking an entry fragment. */
        entryText?: string;
    };

const readText = (path: string, what: string, source?: SourceUnit): string => {
    try {
        return readFileSync(path, 'utf8');
    } catch {
        throw failure('package-path', `Cannot read platform ${what} ${path}`, source);
    }
};

/** Coordinator-assigned directory of generated configuration/schema modules. */
export const GENERATED_SCHEMA_DIRECTORY = 'laminar_generated/schema';

/**
 * The module flavor a profile's host consumes. Native inventories carry no JavaScript artifact;
 * TypeScript hosts consume the `.ts` module, while the direct Wasm profiles consume `.js`.
 */
function schemaModuleExtension(profile: BoundaryProfile): 'ts' | 'js' | undefined {
    if (profile === 'ts-node' || profile === 'ts-browser') return 'ts';
    if (isDirectWasmProfile(profile)) return 'js';
    return undefined;
}

const schemaFileBase = (written: string): string =>
    written.replace(/[^A-Za-z0-9_$]/gu, '_').toLowerCase() || 'schema';

/** The generated schema modules staged into an artifact for the profile's host. */
export function schemaArtifactFiles(
    profile: BoundaryProfile,
    schemas: readonly {
        readonly written: string;
        readonly artifact: { readonly module: string; readonly jsModule: string };
    }[],
): { path: string; text: string }[] {
    const extension = schemaModuleExtension(profile);
    if (extension === undefined) return [];
    const seen = new Set<string>();
    return schemas.map((schema, index) => {
        let base = schemaFileBase(schema.written);
        if (seen.has(base)) base = `${base}-${index}`;
        seen.add(base);
        return {
            path: `${GENERATED_SCHEMA_DIRECTORY}/${base}.${extension}`,
            text: extension === 'ts' ? schema.artifact.module : schema.artifact.jsModule,
        };
    });
}

/**
 * One fingerprint for every resolved schema, keyed by canonical identity, the published shape
 * fingerprint, the transport and encoding versions, and the generated artifact text. Native
 * inventories stage no module but still key their build by this value.
 */
export function schemaFingerprints(
    schemas: readonly {
        readonly written: string;
        readonly identity: string;
        readonly fingerprint: string;
        readonly artifact: { readonly module: string };
    }[],
): { id: string; fingerprint: string }[] {
    if (schemas.length === 0) return [];
    return [
        {
            id: 'platform-schema',
            fingerprint: stableHash(
                canonicalJson(
                    schemas.map((schema) => ({
                        written: schema.written,
                        identity: schema.identity,
                        schema: schema.fingerprint,
                        transportVersion: schemaTransportVersion,
                        encodingVersion: schemaEncodingVersion,
                        artifact: stableHash(schema.artifact.module),
                    })),
                ),
            ),
        },
    ];
}

/**
 * Read the host bytes an assembly declaration sees, as immutable snapshots: the listed C
 * sources, the trees under source/include roots or a host module, and asset sources.
 * Symlinks and non-regular files fail the shared path policy.
 */
export function deriveAssemblyFiles(
    packageRoot: string,
    section: ValidatedAssemblySection,
    materializer = diskInputMaterializer(packageRoot, isGeneratedPath),
): AssemblyFile[] {
    const files: AssemblyFile[] = [];
    const seen = new Set<string>();
    const problems: { code: string; message: string }[] = [];
    // A previous build's in-source mirrors are tool output. Filter the tree before reading files
    // even when the caller supplies a materializer with its own directory traversal.
    const authored: InputMaterializer = {
        kind: (path) => materializer.kind(path),
        read: (path) => materializer.read(path),
        tree: (root) => materializer.tree(root).filter((path) => !isGeneratedPath(path)),
    };
    const addTree = (root: string, label: string): void => {
        const tree = collectTree(authored, root, (path) => path, label);
        problems.push(...tree.problems);
        for (const file of tree.files) {
            if (seen.has(file.inputPath)) continue;
            seen.add(file.inputPath);
            files.push({ path: file.inputPath, bytes: file.bytes });
        }
    };
    const addFile = (path: string, label: string): void => {
        if (seen.has(path)) return;
        const file = collectFile(materializer, path, path, label);
        problems.push(...file.problems);
        if (file.file) {
            seen.add(path);
            files.push({ path, bytes: file.file.bytes });
        }
    };
    if (isCAssemblySection(section)) {
        const c = section.section;
        for (const root of c.sourceRoots) addTree(root, `source root ${JSON.stringify(root)}`);
        for (const root of c.includeRoots) addTree(root, `include root ${JSON.stringify(root)}`);
        for (const source of c.sources) addFile(source, `source ${JSON.stringify(source)}`);
    } else if (section.profile === 'go-native') {
        addTree(section.section.module, `Go module ${JSON.stringify(section.section.module)}`);
    } else {
        addTree(
            section.section.module,
            `TypeScript host module ${JSON.stringify(section.section.module)}`,
        );
    }
    for (const asset of section.section.assets)
        addFile(asset.source, `asset ${JSON.stringify(asset.source)}`);
    if (problems.length)
        throw new CompileError(
            'build',
            'assembly/invalid-input',
            problems.map((problem) => `${problem.code}: ${problem.message}`).join('\n'),
        );
    return files;
}

export type PreparedPlatformProject = ReturnType<typeof preparePlatformProject> & {
    root: SourceUnit;
    /** Offset in `root.text` where platform-appended text (link source, prompt) begins. */
    linkStart: number;
    packageRoot: string;
    /** Package directory that receives generated source files; unset when writing is disabled. */
    generatedSourceRoot?: string;
    profile: BoundaryProfile;
    product: 'executable' | 'embedded';
    files: readonly AssemblyFile[];
    reusedTsOperations: readonly ReusedTsOperations[];
    /** Fingerprints of every package input not otherwise visible in the generated code. */
    fingerprints: readonly { id: string; fingerprint: string }[];
    /** Resolved `android.json` metadata for `c-android` applications. */
    androidApp?: ResolvedAndroidApp;
};

/** A checked platform application with no assembly host files read or derived. */
export type CheckedPlatformProject = ReturnType<typeof preparePlatformProject> & {
    root: SourceUnit;
    /** Offset in `root.text` where platform-appended text (link source, prompt) begins. */
    linkStart: number;
    packageRoot: string;
    profile: BoundaryProfile;
    product: 'executable' | 'embedded';
};

function requiredStringArgument(
    request: PlatformProjectRequest,
    field: 'file' | 'sourceId' | 'target' | 'text',
): string {
    const value = (request as unknown as Partial<Record<string, unknown>>)[field];
    if (typeof value !== 'string')
        throw new TypeError(
            `prepareProject: request.${field} must be a string (received ${
                value === null ? 'null' : typeof value
            })`,
        );
    return value;
}

type PreparedPlatformSource = {
    prepared: ReturnType<typeof preparePlatformProject>;
    root: SourceUnit;
    linkStart: number;
    packageRoot: string;
    /** Derive and capture the assembly host files and cache inputs for a full preparation. */
    assemble: () => PreparedPlatformProject;
};

/** An application that selects an explicit platform, read and linked but not checked. */
type SelectedPlatformSource = {
    input: PlatformProjectInput;
    /** The source, given what its `input` was checked and lowered to. */
    finish: (prepared: ReturnType<typeof preparePlatformProject>) => PreparedPlatformSource;
};

/** Select, check and lower a platform application, without touching its assembly host files. */
function preparePlatformSource(request: PlatformProjectRequest): PreparedPlatformSource {
    const source = selectPlatformSource(request);
    return 'finish' in source ? source.finish(preparePlatformProject(source.input)) : source;
}

/** Read a platform application and select its adapter; the bundled platform is also checked. */
function selectPlatformSource(
    request: PlatformProjectRequest,
): PreparedPlatformSource | SelectedPlatformSource {
    const input: unknown = request;
    if (input === null || typeof input !== 'object')
        throw new TypeError('prepareProject: request must be an object');
    const file = requiredStringArgument(request, 'file');
    const text = requiredStringArgument(request, 'text');
    const sourceId = requiredStringArgument(request, 'sourceId');
    const targetName = requiredStringArgument(request, 'target');
    // Canonical paths on both sides: module hosts report real paths, so symlinked checkouts or
    // temporary directories must not make the package look like it escapes its own root.
    const application: SourceUnit = {
        id: sourceId,
        path: toModulePath(realpathSync(resolve(file))),
        text,
    };
    const sourceRoot =
        request.sourceRoot && existsSync(request.sourceRoot)
            ? toModulePath(realpathSync(request.sourceRoot))
            : request.sourceRoot && toModulePath(request.sourceRoot);
    if (usesDefaultPlatform(application.text, request.defaultPlatform, request.session?.parse)) {
        // In-process runners use the same runtime-service inventory as the TS node adapter,
        // but do not assemble its host. Direct Wasm and linear validate imports when lowering.
        const inProcess = ['reference', 'linear', 'js', 'wasm'].includes(targetName);
        const profile = inProcess ? 'ts-node' : profileForTarget(targetName);
        const prepared = prepareDefaultPlatform(application, {
            profile,
            resolveTarget: request.resolveTarget ?? (inProcess ? undefined : resolveProfileTarget),
            host: request.moduleHost ?? createFilesystemModuleHost(),
            sourceRoot,
            ints: request.ints,
            pure: request.pure,
            typeErrors: request.typeErrors,
            onTypeErrors: request.onTypeErrors,
            session: request.session,
        });
        return {
            prepared,
            root: prepared.root,
            linkStart: prepared.linkStart,
            packageRoot: prepared.packageRoot,
            assemble: () =>
                attachAssembly(
                    prepared,
                    prepared.root,
                    prepared.packageRoot,
                    prepared.packageContents,
                    undefined,
                    memoryInputMaterializer({ files: defaultPlatformHostFiles }),
                    prepared.linkStart,
                ),
        };
    }
    const { reads } = request;
    const { packageRoot, contract, config, configured, linkSource } = readLocalPlatformApplication(
        application,
        reads && observedFiles(reads),
        request.session?.parse,
        request.entryText,
    );
    const profile = profileForTarget(targetName);
    // Adapter availability is decided here, before any target probing or tool invocation.
    const adapter = selectPlatformAdapter(configured, config, profile);
    const entries = adapter.entries ?? configured.entries;
    const { link, root, linkStart, sourceOrigins } = linkSource(entries);
    // Packaging metadata is read before target selection so an explicit ABI selects its triple.
    const androidApp = profile === 'c-android' ? loadAndroidAppConfig(application.path) : undefined;
    const requestedTarget =
        request.resolveTarget?.(profile) ?? resolveProfileTarget(profile, androidApp);
    const target =
        androidApp &&
        requestedTarget.runtime === 'android' &&
        requestedTarget.triple !== androidApp.triple
            ? androidTarget(requestedTarget.toolchain.version, { triple: androidApp.triple })
            : requestedTarget;
    const selected: PlatformProjectInput = {
        root,
        contract,
        config,
        host: request.moduleHost ?? createFilesystemModuleHost(),
        loadPackage: packageLoader(reads && observedFiles(reads)),
        profile,
        target,
        sourceRoot,
        ints: request.ints,
        pure: request.pure,
        typeErrors: request.typeErrors,
        onTypeErrors: request.onTypeErrors,
        session: request.session,
        linkedModules: configured.linkImports,
        linkStart,
        sourceOrigins,
    };
    const finish = (prepared: ReturnType<typeof preparePlatformProject>) => ({
        prepared,
        root,
        linkStart,
        packageRoot,
        assemble: () => {
            // Another package counts in full, including the modules nothing lists. Reused host
            // modules are captured separately by attachAssembly.
            const dependencies = prepared.packages.all
                .filter((one) => one !== prepared.packages.selected)
                .map((one) =>
                    packageContents(one.root, one.contract!, one.config!, one.modules, reads),
                );
            return attachAssembly(
                prepared,
                root,
                packageRoot,
                {
                    ...packageContents(
                        packageRoot,
                        contract,
                        config,
                        configured.modules ?? [],
                        reads,
                    ),
                    link,
                    ...(dependencies.length ? { dependencies } : {}),
                },
                request.writeGeneratedSources === false ? undefined : packageRoot,
                reads && observedMaterializer(packageRoot, reads),
                linkStart,
                reads,
                androidApp,
            );
        },
    });
    return { input: selected, finish };
}

/**
 * Check a platform application, its contract, adapter selection and profile-dependent source and
 * boundary rules without reading or deriving assembly host files.
 *
 * @returns A `CheckedPlatformProject` with the checked/lowered project, the linked `root` and
 *   `linkStart`, the platform `packageRoot`, the resolved `profile` and `product`. There is no
 *   `.ok` flag: a failure throws instead.
 * @throws {TypeError} When `request` is not an object or a required string field (`file`,
 *   `text`, `sourceId`, `target`) is missing or not a string.
 * @throws {CompileError} For platform usage errors (missing package files, an invalid manifest,
 *   contract, header or adapter; `stage: 'usage'` with `platform/*` codes) or check errors (the
 *   first diagnostic's stage and code).
 * @throws {BackendDiagnostic} When a target that probes a toolchain (`native`, `go`) is not
 *   available and no `resolveTarget` is supplied. A filesystem error (for example `ENOENT`)
 *   escapes when `file` cannot be resolved.
 */
export function checkProject(request: PlatformProjectRequest): CheckedPlatformProject {
    return checkedProject(preparePlatformSource(request));
}

/**
 * `checkProject` for several `targets` of one application. What the targets' adapters have in
 * common, which is usually the whole program, is checked and lowered once. Each target has its own
 * outcome, in order, and `error` is what `checkProject` would throw for it.
 */
export function checkProjectTargets(
    request: Omit<PlatformProjectRequest, 'target'>,
    targets: readonly string[],
): Outcome<CheckedPlatformProject>[] {
    const sources = targets.map((target) =>
        attempt(() => selectPlatformSource({ ...request, target })),
    );
    const selected = sources.flatMap((source) =>
        'value' in source && 'finish' in source.value ? [source.value] : [],
    );
    const projects = preparePlatformAdapters(selected.map(({ input }) => input));
    return sources.map((source) =>
        attempt(() => {
            const found = outcomeValue(source);
            if (!('finish' in found)) return checkedProject(found);
            const project = outcomeValue(projects[selected.indexOf(found)]!);
            return checkedProject(found.finish(project));
        }),
    );
}

function checkedProject(source: PreparedPlatformSource): CheckedPlatformProject {
    const { adapter } = source.prepared;
    return {
        ...source.prepared,
        root: source.root,
        linkStart: source.linkStart,
        packageRoot: source.packageRoot,
        profile: adapter.profile,
        product: adapter.product ?? defaultProduct(adapter.profile),
    };
}

/**
 * Check a platform application and everything it needs to assemble. The adapter is
 * selected before the target is resolved, so an unsupported selection fails before any tool runs.
 *
 * Preparation writes nothing. When `writeGeneratedSources` is not `false`, the returned project
 * records `generatedSourceRoot`, the package directory that `emitArtifact` and `buildArtifact`
 * mirror generated host files into.
 *
 * @returns A `PreparedPlatformProject` with the checked/lowered project, the linked `root` and
 *   `linkStart`, the platform `packageRoot`, the resolved `profile` and `product`, assembly
 *   `files`, and cache `fingerprints`. There is no `.ok` flag: a failure throws instead.
 * @throws {TypeError} When `request` is not an object or a required string field (`file`,
 *   `text`, `sourceId`, `target`) is missing or not a string.
 * @throws {CompileError} For platform usage errors (missing package files, an invalid manifest,
 *   contract, header or adapter; `stage: 'usage'` with `platform/*` codes), check errors
 *   (the first diagnostic's stage and code), or an invalid assembly declaration
 *   (`stage: 'build'`, code `assembly/invalid-declaration`).
 * @throws {BackendDiagnostic} When a target that probes a toolchain (`native`, `go`) is not
 *   available and no `resolveTarget` is supplied. A filesystem error (for example `ENOENT`)
 *   escapes when `file` cannot be resolved.
 */
export function prepareProject(request: PlatformProjectRequest): PreparedPlatformProject {
    return preparePlatformSource(request).assemble();
}

/** What a package contributes to the build key. */
const packageContents = (
    root: string,
    contract: SourceUnit,
    config: SourceUnit,
    modules: readonly string[],
    reads?: ReadObserver,
) => ({
    contract: contract.text,
    // Canonical parsed config, not raw text: reformatting platform.json must not
    // invalidate the cache, but any recipe change must.
    config: JSON.parse(config.text) as unknown,
    modules: modules.map((name) => {
        const path = join(root, `${name}.lm`);
        reads?.file(path);
        return [name, readText(path, `module ${name}`, config)];
    }),
});

/** Filesystem-facing inputs shared by the CLI and editor platform check. */
export type PlatformFiles = {
    exists(path: string): boolean;
    realpath(path: string): string;
    read(path: string): string;
};
const platformFiles: PlatformFiles = {
    exists: existsSync,
    realpath: realpathSync,
    read: (path) => readFileSync(path, 'utf8'),
};

const observedFiles = (reads: ReadObserver): PlatformFiles => ({
    exists: (path) => (reads.file(path), platformFiles.exists(path)),
    // A package's directory, which may be missing.
    realpath: (path) => (reads.file(path), platformFiles.realpath(path)),
    read: (path) => (reads.file(path), platformFiles.read(path)),
});

/** `deriveAssemblyFiles` asks for a tree, or for the kind of a file that it then reads. */
function observedMaterializer(root: string, reads: ReadObserver): InputMaterializer {
    const disk = diskInputMaterializer(
        root,
        (name) => isGeneratedPath(name) || reads.ignores(name),
    );
    return {
        ...disk,
        kind: (path) => (reads.file(resolve(root, path)), disk.kind(path)),
        tree: (directory) => (reads.tree(resolve(root, directory)), disk.tree(directory)),
    };
}

/** Reads the packages a contract's `uses` names, under their real paths. */
export function packageLoader(host: PlatformFiles = platformFiles): LoadPackage {
    return (directory) => {
        try {
            const root = toModulePath(host.realpath(directory));
            const read = (name: string): SourceUnit => {
                const path = toModulePath(join(root, name));
                return { id: path, path, text: host.read(path) };
            };
            return { contract: read('platform.lm'), config: read('platform.json') };
        } catch {
            return undefined;
        }
    };
}

export function readLocalPlatformApplication(
    application: SourceUnit,
    host: PlatformFiles = platformFiles,
    parse: Parse = parseSource,
    entryText?: string,
) {
    const read = (path: string, what: string): string => {
        try {
            return host.read(path);
        } catch {
            throw failure('package-path', `Cannot read platform ${what} ${path}`, application);
        }
    };
    const app = headerItems(application, parse).find((h) => h.type === 'app-header');
    if (!app)
        throw failure('application-header', 'Application has no platform header', application);
    if (!app.path.startsWith('./') && !app.path.startsWith('../'))
        throw failure(
            'package-path',
            'Only local platform paths and laminar:default are supported',
            application,
        );
    const lexicalRoot = resolve(dirname(application.path), app.path);
    if (!host.exists(lexicalRoot))
        throw failure('package-path', `Platform directory ${app.path} does not exist`, application);
    const packageRoot = toModulePath(host.realpath(lexicalRoot));
    const contractPath = toModulePath(join(packageRoot, 'platform.lm'));
    const configPath = toModulePath(join(packageRoot, 'platform.json'));
    const contract: SourceUnit = {
        id: contractPath,
        path: contractPath,
        text: read(contractPath, 'contract'),
    };
    const config: SourceUnit = {
        id: configPath,
        path: configPath,
        text: read(configPath, 'manifest'),
    };
    const configured = loadPlatformConfig(config);
    const linkSource = (entries: readonly string[] | undefined = configured.entries) => {
        const entryPath = toModulePath(join(packageRoot, platformEntryFile));
        const link = entries?.length ? (entryText ?? read(entryPath, 'entry source')) : '';
        const entrySource = entries?.length
            ? { id: entryPath, path: entryPath, text: link }
            : undefined;
        return {
            link,
            ...linkApplication(application, configured, app.alias.text, link, parse, entrySource),
        };
    };
    return { packageRoot, contract, config, configured, linkSource };
}

/**
 * The adapter profiles an explicit platform application declares, before any target or
 * toolchain probing. `undefined` when the source uses the bundled platform or its manifest
 * cannot be read; callers then let project preparation report the platform error.
 */
export function platformApplicationAdapters(
    file: string,
    text: string,
    parse: Parse = parseSource,
): { id: string; profiles: BoundaryProfile[] } | undefined {
    try {
        const canonical = toModulePath(realpathSync(resolve(file)));
        if (usesDefaultPlatform(text, false, parse)) return undefined;
        const application: SourceUnit = {
            id: canonical,
            path: canonical,
            text,
        };
        const { configured } = readLocalPlatformApplication(application, undefined, parse);
        return {
            id: configured.id,
            profiles: configured.adapters.map((adapter) => adapter.profile),
        };
    } catch {
        return undefined;
    }
}

function resolveProfileTarget(
    profile: BoundaryProfile,
    androidApp?: ResolvedAndroidApp,
): TargetConfig {
    switch (profile) {
        case 'ts-node':
            return detectTsTarget();
        case 'ts-browser':
            return detectTsBrowserTarget();
        case 'c-native':
            return detectTarget('native');
        case 'c-android':
            return detectAndroidTarget(androidApp?.triple);
        case 'go-native':
            return detectTarget('go');
        case 'wasm-direct-node':
            // The direct Wasm profile resolves to the fixed Wasm target; it never probes a host
            // toolchain.
            return wasmTarget();
        case 'wasm-direct-browser':
            // Its own runtime identity: it keys the cache apart from wasm-node.
            return wasmTarget({ runtime: 'wasm-direct-browser' });
        default:
            throw Error(`Profile ${profile} has no tool-probing target`);
    }
}

/** The product a manifest's adapter gets when it does not state one (`embedded` for browsers). */
export const defaultProduct = (profile: BoundaryProfile): 'executable' | 'embedded' =>
    isBrowserProfile(profile) ? 'embedded' : 'executable';

/**
 * The complete assembly declaration of an adapter: each field the manifest omits takes the
 * conventional path of its profile. A stated field keeps its value, so the defaults are per field.
 * The operations module defaults only when the platform has hosted operations and the ABI has a
 * static operations module (ABI 1 and 2); ABI 3 builds its program from the host. Fields with no
 * default, such as a browser adapter's `page`, stay as stated.
 */
export function defaultAssemblyDeclaration(input: {
    profile: BoundaryProfile;
    abiVersion: number;
    /** Whether the platform has hosted operations that the host must implement. */
    foreignOperations: boolean;
    /** The declaration as the manifest states it, if it states one. */
    declaration?: Readonly<Record<string, unknown>>;
}): Record<string, unknown> {
    const { profile, abiVersion, foreignOperations, declaration = {} } = input;
    const defaults: Record<string, unknown> = {};
    switch (profile) {
        case 'c-native':
            defaults.sources = ['host/c/main.c'];
            break;
        case 'c-android':
            defaults.sources = ['host/android/main.c'];
            break;
        case 'go-native':
            defaults.module = 'host/go';
            break;
        case 'ts-node':
            Object.assign(defaults, { module: 'host/ts', entry: 'driver.ts' });
            if (foreignOperations && !isReferenceAbi(abiVersion)) defaults.operations = 'host.ts';
            break;
        case 'ts-browser':
            Object.assign(defaults, { module: 'host/ts-browser', entry: 'index.ts' });
            if (foreignOperations && !isReferenceAbi(abiVersion)) defaults.operations = 'host.ts';
            break;
        case 'wasm-direct-node':
        case 'wasm-direct-browser':
            Object.assign(defaults, { module: 'host/wasm', entry: 'driver.mjs' });
            if (foreignOperations && !isReferenceAbi(abiVersion)) defaults.operations = 'host.mjs';
            break;
    }
    return { ...defaults, ...declaration };
}

/**
 * A defaulted file or directory that is not in the package. The message names the path and the
 * field that overrides it; a stated field is checked by the declaration validator instead.
 */
function missingDefaultInput(
    profile: BoundaryProfile,
    stated: Readonly<Record<string, unknown>>,
    declaration: Record<string, unknown>,
    inputs: ReturnType<typeof diskInputMaterializer>,
): CompileError | undefined {
    const isMissing = (path: string): boolean => {
        try {
            return inputs.kind(path) === 'missing';
        } catch {
            // A malformed path is reported by the declaration validator or the file collector.
            return false;
        }
    };
    const module = typeof declaration.module === 'string' ? declaration.module : undefined;
    const checks: { field: string; path: string }[] = [];
    if (!('module' in stated) && module !== undefined)
        checks.push({ field: 'module', path: module });
    for (const field of ['entry', 'operations'] as const) {
        const file = declaration[field];
        if (!(field in stated) && typeof file === 'string' && module !== undefined)
            checks.push({ field, path: `${module}/${file}` });
    }
    if (!('sources' in stated) && Array.isArray(declaration.sources))
        for (const source of declaration.sources)
            if (typeof source === 'string') checks.push({ field: 'sources', path: source });
    for (const { field, path } of checks)
        if (isMissing(path))
            return new CompileError(
                'build',
                'assembly/missing-default',
                `${path} not found; set "${field}" in the ${profile} adapter's "assembly"`,
            );
    return undefined;
}

function attachAssembly(
    prepared: ReturnType<typeof preparePlatformProject>,
    root: SourceUnit,
    packageRoot: string,
    contents: object,
    generatedSourceRoot?: string,
    materializer?: ReturnType<typeof diskInputMaterializer>,
    linkStart: number = root.text.length,
    reads?: ReadObserver,
    androidApp?: ResolvedAndroidApp,
): PreparedPlatformProject {
    const { adapter } = prepared;
    const { profile } = adapter;
    const inputs = materializer ?? diskInputMaterializer(packageRoot, isGeneratedPath);
    const reused = prepared.reusedOperations;
    // The adapter's assembly declaration decides the host files, with defaults for the fields it
    // omits. Boundary emission creates the canonical bindings alongside the generated program.
    const declaration = defaultAssemblyDeclaration({
        profile,
        abiVersion: adapter.abiVersion,
        foreignOperations:
            prepared.spec.operations.length >
            reused.reduce((count, one) => count + one.operations.length, 0),
        declaration: adapter.assembly,
    });
    // An otherwise optional conventional local host module still participates in duplicate
    // checking when all operations are supplied by providers.
    if (
        reused.length &&
        declaration.operations === undefined &&
        typeof declaration.module === 'string'
    ) {
        const path = joinRelative(declaration.module, 'host.ts');
        try {
            if (inputs.kind(path) !== 'missing') declaration.operations = 'host.ts';
        } catch {
            // A malformed path is reported by the declaration validator.
        }
    }
    const missing = missingDefaultInput(profile, adapter.assembly ?? {}, declaration, inputs);
    if (missing) throw missing;
    const section = validateAssemblyDeclaration(
        {
            root: packageRoot,
            profile,
            declaration,
        },
        profile,
    );
    if (!section.ok)
        throw new CompileError(
            'build',
            'assembly/invalid-declaration',
            section.diagnostics.map((d) => `${d.code}: ${d.message}`).join('\n'),
        );
    const files = deriveAssemblyFiles(packageRoot, section.value, inputs);
    const reusedTsOperations = reused.map((one) =>
        captureReusedOperations(one, adapter.abiVersion, reads),
    );
    prepared.spec.assembly = {
        root: packageRoot,
        profile,
        declaration,
        files,
    };

    const fingerprints = [
        {
            id: 'platform-package',
            fingerprint: stableHash(canonicalJson(contents)),
        },
        {
            id: 'platform-runtime-services',
            fingerprint: stableHash(canonicalJson(adapter.runtimeServices ?? null)),
        },
        {
            id: 'platform-compiler',
            fingerprint: stableHash(canonicalJson({ effectInterface: EFFECT_INTERFACE_VERSION })),
        },
        ...schemaFingerprints(prepared.resolvedSchemas),
    ];
    return {
        ...prepared,
        root,
        linkStart,
        packageRoot,
        generatedSourceRoot,
        profile,
        product: adapter.product ?? defaultProduct(profile),
        files,
        reusedTsOperations,
        fingerprints,
        ...(androidApp ? { androidApp } : {}),
    };
}

/** Capture the provider's authored module using the same input and path rules as the local host. */
function captureReusedOperations(
    provider: PreparedPlatformProject['reusedOperations'][number],
    abiVersion: number,
    reads?: ReadObserver,
): ReusedTsOperations {
    const { alias, ownerId, root, operations } = provider;
    const label = `Platform ${ownerId} (uses alias ${alias})`;
    const declaration = defaultAssemblyDeclaration({
        profile: 'ts-node',
        abiVersion,
        foreignOperations: operations.length > 0,
        declaration: provider.declaration,
    });
    const validated = validateAssemblyDeclaration(
        { root, profile: 'ts-node', declaration },
        'ts-node',
    );
    if (!validated.ok || validated.value.profile !== 'ts-node')
        throw new CompileError(
            'build',
            'assembly/invalid-declaration',
            `${label}: ${validated.ok ? 'expected a ts-node assembly' : validated.diagnostics.map((d) => d.message).join('\n')}`,
        );
    const { module, entry, operations: operationsModule } = validated.value.section;
    const entryPath = joinRelative(module, entry);
    const inputs = reads
        ? observedMaterializer(root, reads)
        : diskInputMaterializer(root, isGeneratedPath);
    const tree = collectTree(
        {
            ...inputs,
            tree: (directory) =>
                inputs
                    .tree(directory)
                    .filter((path) => path !== entryPath && !isGeneratedPath(path)),
        },
        module,
        (path) => path,
        `${label} TypeScript host module ${JSON.stringify(module)}`,
    );
    if (tree.problems.length)
        throw new CompileError(
            'build',
            'assembly/invalid-input',
            tree.problems.map(({ code, message }) => `${code}: ${message}`).join('\n'),
        );
    if (
        operationsModule === undefined ||
        !tree.files.some((file) => file.inputPath === joinRelative(module, operationsModule))
    )
        throw new CompileError(
            'build',
            'assembly/ts-missing-module',
            operationsModule === undefined
                ? `${label} must declare an assembly operations module`
                : `${label} operations module ${JSON.stringify(joinRelative(module, operationsModule))} is unavailable for reuse`,
        );
    return {
        alias,
        ownerId,
        module,
        operationsModule,
        operations,
        files: tree.files.map(({ inputPath: path, bytes }) => ({ path, bytes })),
    };
}

/** The project's boundary, or a `CompileError` saying why it has none. */
export function validateProject(
    project: Pick<PreparedPlatformProject, 'validate'>,
): ValidatedBoundary {
    const validated = project.validate();
    if (!validated.ok)
        throw new CompileError(
            'build',
            'boundary',
            validated.diagnostics.map((d) => `${d.code}: ${d.message}`).join('\n'),
        );
    return validated.value;
}

function validateProjectForTarget(
    project: PreparedPlatformProject,
    target: TargetConfig,
): ValidatedBoundary {
    const validated = validateBoundary(project.program, { ...project.spec, target });
    if (!validated.ok)
        throw new CompileError(
            'build',
            'boundary',
            validated.diagnostics.map((d) => `${d.code}: ${d.message}`).join('\n'),
        );
    return validated.value;
}

/** Rebuild an emission after adding metadata-only files or combining ABI emissions. */
function rebuildEmission(
    emitted: EmittedBoundary,
    filesWithoutRecipe: readonly EmittedFile[],
    recipe: AssemblyRecipe,
): EmittedBoundary {
    const generated = filesWithoutRecipe
        .filter((file) => file.role !== 'recipe' && file.role !== 'asset')
        .map((file) => ({ path: file.path, role: file.role, sha256: file.sha256 }));
    const nextRecipe = { ...recipe, generated } as AssemblyRecipe;
    const files: EmittedFile[] = [
        ...filesWithoutRecipe.filter((file) => file.path !== 'build/recipe.json'),
        textFile('build/recipe.json', 'recipe', JSON.stringify(nextRecipe, null, 2) + '\n'),
    ];
    const inventory = files.map((file) => ({
        path: file.path,
        role: file.role,
        sha256: file.sha256,
        bytes: file.bytes.length,
    }));
    return { ...emitted, files, inventory, recipe: nextRecipe };
}

function androidIconEmissionFile(project: PreparedPlatformProject): EmittedFile | undefined {
    const icon = project.androidApp?.icon;
    if (icon === undefined) return undefined;
    const path = join(dirname(project.root.path), ...icon.replaceAll('\\', '/').split('/'));
    return binaryFile(androidIconStagePath(icon), 'source', readFileSync(path));
}

function emitProjectWithOptions(
    project: PreparedPlatformProject,
    options: { optimize?: boolean; debug?: boolean; hot?: HotVersion } = {},
): EmittedBoundary {
    const emitOptions = {
        optimization: { optimize: options.optimize ?? false },
        ...(options.debug ? { debug: true } : {}),
        optimizationMemo: project.moduleOptions.optimization,
        additionalFingerprints: project.fingerprints,
        product: project.product,
        ...(options.hot ? { hot: options.hot } : {}),
        schemaArtifacts: schemaArtifactFiles(project.profile, project.resolvedSchemas),
        reusedTsOperations: project.reusedTsOperations,
        hostInterpreterSource,
        ...(project.androidApp
            ? {
                  androidAppName: project.androidApp.name,
                  androidApp: androidRecipeMetadata(project.androidApp),
              }
            : {}),
    };
    if (
        project.profile === 'c-android' &&
        project.androidApp &&
        project.androidApp.abis.length > 1
    ) {
        const app = project.androidApp;
        const primary = validateProject(project);
        const appMeta = androidRecipeMetadata(app);
        const variants = app.abis.map((abi) => {
            const triple = ANDROID_ABI_TRIPLES[abi];
            const target =
                abi === app.abi
                    ? primary.target
                    : androidTarget(primary.target.toolchain.version, { triple });
            const validated = abi === app.abi ? primary : validateProjectForTarget(project, target);
            const emitted = emitBoundary(validated, defaultBoundaryTargets, {
                ...emitOptions,
                androidAppName: app.name,
                androidApp: appMeta,
                androidGeneratedSubdirectory: abi,
            });
            if (emitted.recipe.profile !== 'c-android')
                throw Error('expected a c-android recipe for a multi-ABI Android build');
            return { abi, emitted, recipe: emitted.recipe };
        });
        const primaryVariant = variants[0]!;
        const abiTargets = variants.map(({ abi, emitted, recipe }) => ({
            abi,
            triple: emitted.target.triple,
            targetKey: emitted.targetKey,
            abiFingerprint: emitted.abiFingerprint,
            loweringFingerprint: emitted.loweringFingerprint,
            bindings: recipe.bindings,
            generatedDirectory: parentDir(recipe.bindings),
            sources: [...recipe.sources],
            sourceRoots: [...recipe.sourceRoots],
            includeRoots: [...recipe.includeRoots],
        }));
        const files: EmittedFile[] = [];
        for (const { emitted } of variants)
            for (const file of emitted.files)
                if (file.path !== 'build/recipe.json') files.push(file);
        const icon = androidIconEmissionFile(project);
        if (icon) files.push(icon);
        return rebuildEmission(primaryVariant.emitted, files, {
            ...primaryVariant.recipe,
            abiTargets,
        });
    }
    const emitted = emitBoundary(validateProject(project), defaultBoundaryTargets, emitOptions);
    if (project.profile !== 'c-android') return emitted;
    const icon = androidIconEmissionFile(project);
    if (!icon) return emitted;
    const files = [...emitted.files.filter((file) => file.path !== 'build/recipe.json'), icon];
    return rebuildEmission(emitted, files, emitted.recipe);
}

export function emitProject(
    project: PreparedPlatformProject,
    options: { optimize?: boolean; debug?: boolean; hot?: HotVersion } = {},
): EmittedBoundary {
    return emitProjectWithOptions(project, options);
}

/** Mirror the generated files a host imports into the authored package source tree. */
export function writeInPlaceGeneratedSources(
    project: PreparedPlatformProject,
    emitted: EmittedBoundary,
): void {
    if (project.generatedSourceRoot === undefined) return;
    try {
        const files = generatedSourceFiles(emitted);
        writeGeneratedSources(project.generatedSourceRoot, files);
        pruneReusedSources(project.generatedSourceRoot, emitted, files);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new CompileError('build', 'generated-source', message);
    }
}

/** A resolver that attests the probed toolchain identity is complete enough to key the cache. */
export const cachingToolchainResolver: ToolchainResolver = (request) => ({
    ...localToolchainResolver(request),
    cacheable: true,
});

export function assemblyCachePolicy(env: NodeJS.ProcessEnv = process.env): CachePolicy {
    if (env.LAMINAR_BUILD_CACHE === '0') return { mode: 'disabled' };
    return {
        mode: 'enabled',
        directory: resolve(
            env.LAMINAR_ASSEMBLY_CACHE_DIR ?? join(tmpdir(), 'laminar-assembly-cache-v1'),
        ),
        salt: env.LAMINAR_BUILD_CACHE_SALT ?? '',
    };
}

const describe = (result: Extract<AssemblyResult, { ok: false }>): string =>
    result.diagnostics.map((d) => `${d.code}: ${d.message}`).join('\n');

export type PlatformArtifactOptions = {
    destination: string;
    optimize?: boolean;
    /** Emit the TypeScript backend's debug checks into the generated program. */
    debug?: boolean;
    /** One version of a program whose running host loads new ones. */
    hot?: HotVersion;
    cache?: CachePolicy;
    resolver?: ToolchainResolver;
    /** Explicit environment for toolchain probing and foreign tools (defaults to process.env). */
    environment?: NodeJS.ProcessEnv;
    /** Command that prepares missing dependencies for this application, for diagnostics. */
    prepareCommand?: string;
};

/** `emit`: stage the complete inventory. No foreign tool is invoked. */
export function emitArtifact(project: PreparedPlatformProject, options: PlatformArtifactOptions) {
    const emitted = emitProject(project, options);
    writeInPlaceGeneratedSources(project, emitted);
    return stageEmission(project, emitted, options);
}

/** Write an emission of the project, and the host files that it needs, to a directory. */
export function stageEmission(
    project: PreparedPlatformProject,
    emitted: EmittedBoundary,
    options: Pick<PlatformArtifactOptions, 'destination' | 'cache'>,
) {
    const target = project.spec.target;
    const result = writeEmittedArtifact(
        emitted,
        {
            destination: resolve(options.destination),
            inputs: memoryInputMaterializer({ files: project.files }),
            knownToolchain: { id: target.toolchain.compiler, fingerprint: null },
            cache: options.cache,
        },
        defaultAssemblyDrivers,
    );
    if (!result.ok) throw new CompileError('build', 'assembly', describe(result));
    return result.value;
}

/**
 * `build`: compile the foreign host and generated code, restoring complete cached artifacts.
 * Emits the project, mirrors generated host files when `project.generatedSourceRoot` is set,
 * then publishes into `options.destination`. Failure is reported by throwing, not by an `.ok`
 * flag.
 *
 * @returns The published `CompletedArtifact`: absolute `root`, parsed `description`, output
 *   `files`, deterministic `assemblyFingerprint`, and `cacheStatus` (`'hit'`, `'miss'`,
 *   `'disabled'`, or `'bypassed'` when the build is not cache-eligible).
 * @throws {CompileError} `stage: 'build'` with code `boundary` for a boundary validation failure,
 *   `generated-source` when mirroring generated sources fails, or `assembly` when toolchain
 *   resolution, staging, compilation, verification, or publishing fails (toolchain
 *   unavailability is reported as `assembly`; the message joins all diagnostics).
 * @throws {Error} For an unexpected internal driver failure, or an error other than a
 *   `ToolchainError` thrown by a caller-supplied `options.resolver`. Default target probing
 *   happens earlier in `prepareProject`, not here.
 */
export function buildArtifact(project: PreparedPlatformProject, options: PlatformArtifactOptions) {
    const emitted = emitProject(project, options);
    writeInPlaceGeneratedSources(project, emitted);
    const result = assembleArtifact(
        emitted,
        {
            destination: resolve(options.destination),
            inputs: memoryInputMaterializer({ files: project.files }),
            resolver: options.resolver ?? cachingToolchainResolver,
            optimization: options.optimize ? 2 : 0,
            cache: options.cache ?? assemblyCachePolicy(),
            ...(options.environment ? { environment: options.environment } : {}),
            ...(options.prepareCommand ? { prepareCommand: options.prepareCommand } : {}),
        },
        defaultAssemblyDrivers,
    );
    if (!result.ok) throw new CompileError('build', 'assembly', describe(result));
    return result.value;
}

/** Refuse a product that needs an embedding host, which nothing here can run. */
export function requireExecutable(project: PreparedPlatformProject): void {
    if (project.product === 'embedded')
        throw failure(
            'embedding-host',
            `Platform ${project.platform.id} produces a library for an external embedding host; use build or emit`,
        );
}

/**
 * `run`: products needing an embedding host are refused before anything is built. Builds into
 * `options.destination` when given, otherwise into a temporary directory removed on return.
 *
 * @returns `{ status, stdout, stderr }`. `status` is the child's numeric exit code, or `70`
 *   when a signal ended it, and then `signal` names it. With `inheritStdio: true` (a
 *   terminal run) the child owns the terminal and `stdout`/`stderr` are empty strings; in the
 *   captured default they hold UTF-8 output. `stdin` is delivered as captured input,
 *   `inheritStdin` gives the child this process's stdin while its output is captured, and
 *   `environment` replaces the child's environment when set.
 * @throws {CompileError} `stage: 'usage'`, code `platform/embedding-host` for an embedded
 *   product; any `buildArtifact` failure; and `stage: 'build'`, code `artifact-run` when
 *   `runArtifact` returns `ok: false` (its diagnostics are joined into the message).
 */
export function runProject(
    project: PreparedPlatformProject,
    options: Partial<PlatformArtifactOptions> & {
        args?: string[];
        inheritStdio?: boolean;
        inheritStdin?: boolean;
        stdin?: string;
        environment?: NodeJS.ProcessEnv;
        timeout?: number;
    } = {},
): { status: number; signal?: NodeJS.Signals; stdout: string; stderr: string } {
    requireExecutable(project);
    const { args, inheritStdio, inheritStdin, stdin, environment, timeout, ...artifactOptions } =
        options;
    const temporary = options.destination ? undefined : mkdtempSync(join(tmpdir(), 'laminar-run-'));
    try {
        const artifact = buildArtifact(project, {
            ...artifactOptions,
            destination: options.destination ?? join(temporary!, 'artifact'),
        });
        // Interactive products inherit the terminal so frames animate while the child runs;
        // the captured form (tests, pipes) keeps the child's output in the result.
        const run = runArtifact(artifact, {
            args: args ?? [],
            inheritStdio,
            inheritStdin,
            ...(stdin === undefined ? {} : { stdin }),
            ...(environment === undefined ? {} : { environment }),
            ...(timeout === undefined ? {} : { timeout }),
        });
        if (!run.ok)
            throw new CompileError(
                'build',
                'artifact-run',
                run.diagnostics.map((d) => `${d.code}: ${d.message}`).join('\n'),
            );
        return {
            status: run.status ?? 70,
            ...(run.signal ? { signal: run.signal } : {}),
            stdout: run.stdout,
            stderr: run.stderr,
        };
    } finally {
        if (temporary) rmSync(temporary, { recursive: true, force: true });
    }
}
