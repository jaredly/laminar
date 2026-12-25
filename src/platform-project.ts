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
import { detectTarget, detectTsBrowserTarget, detectTsTarget } from './backend/host.ts';
import { wasmTarget, type TargetConfig } from './backend/target.ts';
import {
    assembleArtifact,
    canonicalJson,
    diskInputMaterializer,
    emitBoundary,
    localToolchainResolver,
    memoryInputMaterializer,
    runArtifact,
    validateAssemblyDeclaration,
    writeEmittedArtifact,
    type AssemblyFile,
    type AssemblyResult,
    isBrowserProfile,
    isDirectWasmProfile,
    isReferenceAbi,
    type BoundaryProfile,
    type CachePolicy,
    type EmittedBoundary,
    type ToolchainResolver,
    type ValidatedAssemblySection,
} from './boundary/index.ts';
import { collectFile, collectTree } from './boundary/assemble/index.ts';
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
import type { ModuleHost } from './modules.ts';
import { parseSource } from './parse.ts';
import { generatedSourceFiles, writeGeneratedSources } from './platform-generated.ts';
import { profileForTarget } from './platform-target.ts';
import {
    loadPlatformConfig,
    platformEntryFile,
    selectPlatformAdapter,
} from './platform/manifest.ts';
import { preparePlatformProject } from './platform/prepare.ts';
import { headerItems, linkApplication } from './platform/link.ts';
import { freezePlatformSelection, type ResolvedPlatformSelection } from './runtime-services.ts';
import { SourceRegistry, type SourceUnit } from './sources.ts';
import { stableHash } from './stable-hash.ts';
import { schemaEncodingVersion, schemaTransportVersion } from './schema-shapes.ts';

/** True when the source selects a platform with an `app` header; syntax errors are not this. */
export function isPlatformApplication(text: string): boolean {
    try {
        return parseSource(text).items.some(
            (item) => item.kind === 'valid' && item.value.type === 'app-header',
        );
    } catch {
        return false;
    }
}

export { contractCheckTarget, profileForTarget } from './platform-target.ts';

/**
 * The compiler platform parameter of a local platform package: its identity and empty compiler
 * authority, for compiler-only commands (`check --published`, `--export`, `--concrete`,
 * `--runtime`) on a source that is not an application. Applications select the package through
 * an `app` header and get the package's full contract and adapters.
 */
export function localPlatformSelection(directory: string): ResolvedPlatformSelection {
    const root = realpathSync(resolve(directory));
    const contractPath = join(root, 'platform.lm');
    const configPath = join(root, 'platform.json');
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
    };

const readText = (path: string, what: string, source?: SourceUnit): string => {
    try {
        return readFileSync(path, 'utf8');
    } catch {
        throw failure('package-path', `Cannot read platform ${what} ${path}`, source);
    }
};

/**
 * The fixed coordinator-assigned path of the generated bindings file, for every profile. It is
 * reserved (like the Go module's `laminar_generated/`), so an authored declaration can neither
 * name nor supply it; a collision with a derived host file fails the generic path policy.
 */
export const GENERATED_BINDINGS_PATH = 'laminar_generated/bindings.json';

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
 * sources, the complete trees under source/include roots or the Go module, and asset sources.
 * Symlinks and non-regular files fail the shared path policy.
 */
export function deriveAssemblyFiles(
    packageRoot: string,
    section: ValidatedAssemblySection,
    materializer = diskInputMaterializer(packageRoot),
): AssemblyFile[] {
    const files: AssemblyFile[] = [];
    const seen = new Set<string>();
    const problems: { code: string; message: string }[] = [];
    const addTree = (root: string, label: string): void => {
        const tree = collectTree(materializer, root, (path) => path, label);
        problems.push(...tree.problems);
        for (const file of tree.files) {
            // A previous build's in-source mirror is tool output, never a host input.
            const relativeToRoot =
                root === '.' || root === ''
                    ? file.inputPath
                    : file.inputPath.startsWith(`${root}/`)
                      ? file.inputPath.slice(root.length + 1)
                      : file.inputPath;
            if (
                relativeToRoot === 'laminar_generated' ||
                relativeToRoot.startsWith('laminar_generated/')
            )
                continue;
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
    if (section.profile === 'c-native') {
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
    /** Fingerprints of every package input not otherwise visible in the generated code. */
    fingerprints: readonly { id: string; fingerprint: string }[];
};

/**
 * Check a platform application and everything it needs to assemble. The adapter is
 * selected before the target is resolved, so an unsupported selection fails before any tool runs.
 */
export function prepareProject(request: PlatformProjectRequest): PreparedPlatformProject {
    // Canonical paths on both sides: module hosts report real paths, so symlinked checkouts or
    // temporary directories must not make the package look like it escapes its own root.
    const application: SourceUnit = {
        id: request.sourceId,
        path: realpathSync(resolve(request.file)),
        text: request.text,
    };
    const sourceRoot =
        request.sourceRoot && existsSync(request.sourceRoot)
            ? realpathSync(request.sourceRoot)
            : request.sourceRoot;
    if (usesDefaultPlatform(application.text, request.defaultPlatform)) {
        // In-process runners use the same runtime-service inventory as the TS node adapter,
        // but do not assemble its host. Direct Wasm and linear validate imports when lowering.
        const inProcess = ['reference', 'linear', 'js', 'wasm'].includes(request.target);
        const profile = inProcess ? 'ts-node' : profileForTarget(request.target);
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
        return attachAssembly(
            prepared,
            prepared.root,
            prepared.packageRoot,
            prepared.packageContents,
            undefined,
            memoryInputMaterializer({ files: defaultPlatformHostFiles }),
            prepared.linkStart,
        );
    }
    const app = headerItems(application).find((h) => h.type === 'app-header');
    if (!app)
        throw failure('application-header', 'Application has no platform header', application);
    if (!app.path.startsWith('./') && !app.path.startsWith('../'))
        throw failure(
            'package-path',
            'Only local platform paths and laminar:default are supported',
            application,
        );
    const lexicalRoot = resolve(dirname(application.path), app.path);
    if (!existsSync(lexicalRoot))
        throw failure('package-path', `Platform directory ${app.path} does not exist`, application);
    const packageRoot = realpathSync(lexicalRoot);
    const contractPath = join(packageRoot, 'platform.lm');
    const configPath = join(packageRoot, 'platform.json');
    const contract: SourceUnit = {
        id: contractPath,
        path: contractPath,
        text: readText(contractPath, 'contract', application),
    };
    const config: SourceUnit = {
        id: configPath,
        path: configPath,
        text: readText(configPath, 'manifest', application),
    };
    const configured = loadPlatformConfig(config);
    const profile = profileForTarget(request.target);
    // Adapter availability is decided here, before any target probing or tool invocation.
    selectPlatformAdapter(configured, config, profile);
    const link = configured.entries?.length
        ? readText(join(packageRoot, platformEntryFile), 'entry source', application)
        : '';
    const { root, linkStart } = linkApplication(application, configured, app.alias.text, link);
    const target = request.resolveTarget?.(profile) ?? resolveProfileTarget(profile);
    const prepared = preparePlatformProject({
        root,
        contract,
        config,
        host: request.moduleHost ?? createFilesystemModuleHost(),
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
    });

    const moduleSources = (configured.modules ?? []).map((name) => [
        name,
        readText(join(packageRoot, `${name}.lm`), `module ${name}`),
    ]);
    return attachAssembly(
        prepared,
        root,
        packageRoot,
        {
            contract: contract.text,
            // Canonical parsed config, not raw text: reformatting platform.json must not
            // invalidate the cache, but any recipe change must.
            config: JSON.parse(config.text),
            modules: moduleSources,
            link,
        },
        request.writeGeneratedSources === false ? undefined : packageRoot,
        undefined,
        linkStart,
    );
}

function resolveProfileTarget(profile: BoundaryProfile): TargetConfig {
    switch (profile) {
        case 'ts-node':
            return detectTsTarget();
        case 'ts-browser':
            return detectTsBrowserTarget();
        case 'c-native':
            return detectTarget('native');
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
 * The complete assembly declaration of an adapter: each field the manifest omits takes its
 * default from `platform.json` decision 4. A stated field keeps its value, so the defaults are
 * per field. The operations module defaults only when the platform has hosted operations and the
 * ABI has a static operations module (ABI 1 and 2); ABI 3 builds its program from the host.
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
    packageContents: object,
    generatedSourceRoot?: string,
    materializer?: ReturnType<typeof diskInputMaterializer>,
    linkStart: number = root.text.length,
): PreparedPlatformProject {
    const { adapter } = prepared;
    const { profile } = adapter;
    const inputs = materializer ?? diskInputMaterializer(packageRoot);
    // The adapter's assembly declaration decides the host files, with defaults for the fields it
    // omits; the coordinator assigns the generated bindings file a fixed path outside any
    // author-controlled tree.
    const declaration = defaultAssemblyDeclaration({
        profile,
        abiVersion: adapter.abiVersion,
        foreignOperations: prepared.spec.operations.length > 0,
        declaration: adapter.assembly,
    });
    const missing = missingDefaultInput(profile, adapter.assembly ?? {}, declaration, inputs);
    if (missing) throw missing;
    const section = validateAssemblyDeclaration(
        {
            root: packageRoot,
            profile,
            declaration,
            bindings: GENERATED_BINDINGS_PATH,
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
    // The bindings file is generated from the checked operation and entry IDs, never authored.
    const bindingFile = prepared.spec.bindings;
    if (bindingFile?.kind === 'parsed')
        files.push({
            path: GENERATED_BINDINGS_PATH,
            bytes: new TextEncoder().encode(JSON.stringify(bindingFile.file)),
        });
    prepared.spec.assembly = {
        root: packageRoot,
        profile,
        declaration,
        bindings: GENERATED_BINDINGS_PATH,
        files,
    };

    const fingerprints = [
        {
            id: 'platform-package',
            fingerprint: stableHash(canonicalJson(packageContents)),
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
        fingerprints,
    };
}

export function emitProject(
    project: PreparedPlatformProject,
    options: { optimize?: boolean } = {},
): EmittedBoundary {
    const validated = project.validate();
    if (!validated.ok)
        throw new CompileError(
            'build',
            'boundary',
            validated.diagnostics.map((d) => `${d.code}: ${d.message}`).join('\n'),
        );
    return emitBoundary(validated.value, defaultBoundaryTargets, {
        optimization: { optimize: options.optimize ?? false },
        optimizationMemo: project.moduleOptions.optimization,
        additionalFingerprints: project.fingerprints,
        product: project.product,
        schemaArtifacts: schemaArtifactFiles(project.profile, project.resolvedSchemas),
        hostInterpreterSource,
    });
}

/** Mirror the generated files a host imports into the authored package source tree. */
function writeInPlaceGeneratedSources(
    project: PreparedPlatformProject,
    emitted: EmittedBoundary,
): void {
    if (project.generatedSourceRoot === undefined) return;
    try {
        writeGeneratedSources(project.generatedSourceRoot, generatedSourceFiles(emitted));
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
    cache?: CachePolicy;
    resolver?: ToolchainResolver;
};

/** `emit`: stage the complete inventory. No foreign tool is invoked. */
export function emitArtifact(project: PreparedPlatformProject, options: PlatformArtifactOptions) {
    const emitted = emitProject(project, options);
    writeInPlaceGeneratedSources(project, emitted);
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

/** `build`: compile the foreign host and generated code, restoring complete cached artifacts. */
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
        },
        defaultAssemblyDrivers,
    );
    if (!result.ok) throw new CompileError('build', 'assembly', describe(result));
    return result.value;
}

/** `run`: products needing an embedding host are refused before anything is built. */
export function runProject(
    project: PreparedPlatformProject,
    options: Partial<PlatformArtifactOptions> & { args?: string[]; inheritStdio?: boolean } = {},
): { status: number; stdout: string; stderr: string } {
    if (project.product === 'embedded')
        throw failure(
            'embedding-host',
            `Platform ${project.platform.id} produces a library for an external embedding host; use build or emit`,
        );
    const { args, inheritStdio, ...artifactOptions } = options;
    const temporary = options.destination ? undefined : mkdtempSync(join(tmpdir(), 'laminar-run-'));
    try {
        const artifact = buildArtifact(project, {
            ...artifactOptions,
            destination: options.destination ?? join(temporary!, 'artifact'),
        });
        // Interactive products inherit the terminal so frames animate while the child runs;
        // the captured form (tests, pipes) keeps the child's output in the result.
        const run = runArtifact(artifact, { args: args ?? [], inheritStdio });
        if (!run.ok)
            throw new CompileError(
                'build',
                'artifact-run',
                run.diagnostics.map((d) => `${d.code}: ${d.message}`).join('\n'),
            );
        return { status: run.status ?? 70, stdout: run.stdout, stderr: run.stderr };
    } finally {
        if (temporary) rmSync(temporary, { recursive: true, force: true });
    }
}
