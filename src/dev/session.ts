/**
 * The compile session of `laminar dev` (docs/done/browser-dev-server.md): builds a `ts-browser`
 * application into the files a page loads, again and again. It knows about neither HTTP nor the
 * browser; `watch.ts` calls it when something it read has changed.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { missingHostModules } from '../backends/ts/assembly.ts';
import { tsHostAdapterFiles, tsProgramFiles } from '../backends/ts/boundary.ts';
import { runtimeSupportFiles } from '../backends/ts/build.ts';
import { GENERATED_DIRECTORY, isGeneratedPath, joinRelative } from '../boundary/assemble/path.ts';
import { canonicalJson, isReferenceAbi, type ValidatedBoundary } from '../boundary/index.ts';
import type { AssemblyTSSection } from '../boundary/types.ts';
import { hostInterpreterSource } from '../boundary-targets.ts';
import type { CompileSession } from '../cache-types.ts';
import { COMPILER_VERSION } from '../compiler-version.ts';
import { describeError } from '../describe-error.ts';
import { CompileError, type Diagnostic } from '../frontend.ts';
import { ItemCache, sessionOf } from '../item-cache.ts';
import { createFilesystemModuleHost } from '../module-filesystem.ts';
import { typeIdentifier } from '../module-path.ts';
import {
    prepareProject,
    schemaArtifactFiles,
    validateProject,
    type PlatformProjectRequest,
    type PreparedPlatformProject,
} from '../platform-project.ts';
import { SourceRegistry } from '../sources.ts';
import { stableHash, stableHashBytes } from '../stable-hash.ts';
import { emitGeneration, facadeFiles, generationPath, sessionFile } from './facade.ts';
import { BuildInputs, type Input } from './inputs.ts';
import { swapKey } from './swap-key.ts';

export type ServedFile = { readonly type: string; readonly body: string | Uint8Array };

export type DevBuild = {
    /** 1 for the first successful build, and one more for each that follows. */
    readonly generation: number;
    /**
     * By path without a leading slash. The paths are those of a product's `dist/`, so that the
     * relative imports of the host resolve, and its declared assets are where it finds them.
     */
    readonly files: ReadonlyMap<string, ServedFile>;
    /** The page's path in `files`. Absent if the platform has no page and none was given. */
    readonly page?: string;
    /** The path in `files` of the host module that a page imports. */
    readonly entry: string;
    /** The path in `files` of the module that manages a page's generations, if supported. */
    readonly sessionPath?: string;
    /** `program` if nothing but Laminar code differs from the last good build. */
    readonly scope: 'program' | 'all';
    /**
     * A page of one build can swap to another if the two have the same key, however many builds lie
     * between them. It covers the values a host can hold (`swap-key.ts`) and also everything that
     * is not Laminar code, which a swap does not replace. Absent if the program has no generations
     * (ABI 1 and 2), so that a page must reload for each build.
     */
    readonly swapKey?: string;
    /** Why no other build has this `swapKey`, if the program is one the key does not understand. */
    readonly unswappable?: string;
    /**
     * The TypeScript that the host and its generated declarations are made of, by path in the
     * platform package. `laminar dev` checks it with `tsc` and mirrors the host's
     * `laminar_generated/` files into the package. It holds no generation and no session
     * module, which change with every build.
     */
    readonly sources: readonly SourceFile[];
    readonly project: PreparedPlatformProject;
    readonly boundary: ValidatedBoundary;
};

export type DevResult =
    | { readonly ok: true; readonly build: DevBuild }
    /** Text as the CLI prints it, without colours. */
    | { readonly ok: false; readonly diagnostics: string };

export type DevSessionOptions = {
    /** The application, as the user named it. */
    file: string;
    /** An HTML file to serve in place of the platform's page, and at the same path. */
    page?: string;
    /** Carries work from build to build; without one the session has its own, in memory. */
    session?: CompileSession;
    /** How to prepare the application: `prepareApplication` of cli/distribution mounts a lockfile. */
    prepare?: (request: PlatformProjectRequest) => PreparedPlatformProject;
};

export type SourceFile = { readonly path: string; readonly text: string };

const decoder = new TextDecoder();
const isScript = (path: string) => /\.[mc]?tsx?$/.test(path) && !/\.d\.[mc]?ts$/.test(path);
/** The TypeScript that `tsc` reads, declarations included. */
const isTypeSource = (path: string) => /\.[mc]?tsx?$/.test(path);
const compiledPath = (path: string) => path.replace(/\.([mc]?)tsx?$/, '.$1js');

function readInput(path: string, what: string): string {
    try {
        return readFileSync(path, 'utf8');
    } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        throw new CompileError('usage', 'dev/input', `Cannot read ${what} ${path} (${code})`);
    }
}

/** Removes the types of one module. Checking them is not its job. */
function stripTypes({ path, text }: SourceFile): string {
    try {
        const loader = path.endsWith('x') ? 'tsx' : 'ts';
        return new Bun.Transpiler({ loader }).transformSync(text);
    } catch (error) {
        const messages = (error instanceof AggregateError ? error.errors : [error]) as {
            message: string;
            position?: { offset: number; length: number } | null;
        }[];
        const bytes = Buffer.from(text);
        const at = (offset: number) => bytes.subarray(0, offset).toString().length;
        const diagnostics = messages.map(({ message, position }): Diagnostic => {
            const span = position
                ? { start: at(position.offset), end: at(position.offset + position.length) }
                : { start: 0, end: 1 };
            return {
                stage: 'build',
                code: 'host-syntax',
                message,
                primary: { sourceId: path, span },
                related: [],
                help: [],
            };
        });
        throw CompileError.inSources(new SourceRegistry([{ id: path, path, text }]), diagnostics);
    }
}

const script = (body: string): ServedFile => ({ type: 'text/javascript;charset=utf-8', body });

let facadeSources: readonly SourceFile[] | undefined;
/** The facade's TypeScript, which is the same for every build. */
const facadeOf = (): readonly SourceFile[] => (facadeSources ??= facadeFiles());

let facade: ReadonlyMap<string, ServedFile> | undefined;
/** The modules that are the same for every page with generations, made once. */
const servedFacade = () =>
    (facade ??= new Map(
        facadeOf()
            .filter(({ path }) => isScript(path))
            .map((source) => [compiledPath(source.path), script(stripTypes(source))]),
    ));

export class DevSession {
    /** Tells this session's generations from those of another, which count from 1 as well. */
    readonly id: string = randomUUID();
    /**
     * The `sessionStorage` key that a reload of this application's pages keeps its state under. A
     * hash of the application's path, so that two applications on one port do not share it, and the
     * path itself is not put in the page.
     */
    readonly stateKey: string;
    readonly #options: DevSessionOptions;
    readonly #session: CompileSession;
    #inputs = new BuildInputs();
    #attempted = false;
    #last: DevBuild | undefined;
    /** Of the last good build: everything that is not Laminar code. */
    #surroundings = '';
    /** What `stripTypes` last made of each path. */
    readonly #stripped = new Map<string, { text: string; code: string }>();

    constructor(options: DevSessionOptions) {
        this.#options = options;
        this.stateKey = `laminar-dev-state-${stableHash(resolve(options.file))}`;
        this.#session = options.session ?? sessionOf(new ItemCache({ version: COMPILER_VERSION }));
    }

    /** The last good build. */
    get last(): DevBuild | undefined {
        return this.#last;
    }

    /**
     * What the last build read, along with what it looked for and did not find. A build that
     * fails may not have got as far as reading everything, so it only adds to these.
     */
    get inputs(): readonly Input[] {
        return this.#inputs.list();
    }

    /** Whether a build now could differ from the last one, by the contents of its inputs. */
    stale(): boolean {
        return !this.#attempted || this.#inputs.changed();
    }

    rebuild(): DevResult {
        this.#attempted = true;
        const before = this.#inputs.refreshed();
        const reads = new BuildInputs();
        try {
            const build = this.#build(reads);
            this.#inputs = reads;
            return { ok: true, build };
        } catch (error) {
            this.#inputs = before.with(reads);
            return { ok: false, diagnostics: describeError(error, this.#options.file) };
        }
    }

    #build(reads: BuildInputs): DevBuild {
        const { file, prepare = prepareProject } = this.#options;
        reads.file(file);
        const text = readInput(file, 'application');
        const sourceId = realpathSync(file);
        const project = prepare({
            file,
            text,
            sourceId,
            target: 'ts-browser',
            // A module named like a type is part of a program, as the CLI has it.
            defaultPlatform: !typeIdentifier.test(basename(sourceId, '.lm')),
            typeErrors: 'strict',
            moduleHost: reads.observe(createFilesystemModuleHost()),
            session: this.#session,
            reads,
        });
        const boundary = validateProject(project);
        const assembly = boundary.assemblySection;
        if (assembly?.profile !== 'ts-browser')
            throw new Error('A ts-browser project has no ts-browser assembly');
        const host = this.#hostFiles(project, assembly.section, reads);
        const { page, entry, surroundings } = host;
        const generation = (this.#last?.generation ?? 0) + 1;
        const program = this.#programFiles(
            project,
            boundary,
            assembly.section.module,
            generation,
            surroundings,
        );
        const files = new Map([...host.files, ...program.files]);
        const { swapKey, unswappable, sessionPath } = program;
        const sources = [...host.sources, ...program.sources];

        const scope = this.#last && surroundings === this.#surroundings ? 'program' : 'all';
        this.#surroundings = surroundings;
        return (this.#last = {
            generation,
            files,
            page,
            entry,
            sessionPath,
            scope,
            swapKey,
            unswappable,
            sources,
            project,
            boundary,
        });
    }

    /** The generated program, with the modules it and its host import. */
    #programFiles(
        project: PreparedPlatformProject,
        boundary: ValidatedBoundary,
        module: string,
        generation: number,
        surroundings: string,
    ): Pick<DevBuild, 'files' | 'sessionPath' | 'swapKey' | 'unswappable' | 'sources'> {
        const options = {
            // As `build` without `--optimize`.
            optimization: { optimize: false },
            optimizationMemo: project.moduleOptions.optimization,
        };
        const inModule = (path: string) => joinRelative(module, path);
        const inModuleSource = (file: SourceFile): SourceFile => ({
            ...file,
            path: inModule(file.path),
        });
        const schemas = schemaArtifactFiles(project.profile, project.resolvedSchemas).map(
            inModuleSource,
        );
        const served = (sources: readonly SourceFile[]) =>
            sources.map((source) => [compiledPath(source.path), this.#script(source)] as const);
        if (!isReferenceAbi(boundary.abiVersion)) {
            const generated = [...tsProgramFiles(boundary, options, module), ...schemas];
            return { files: new Map(served(generated)), sources: generated };
        }

        const { program, bindings, suspending } = emitGeneration(boundary, options);
        const generatedPath = (file: string) => inModule(`${GENERATED_DIRECTORY}/${file}`);
        const perBuild: SourceFile[] = [
            { path: generatedPath('bindings.ts'), text: bindings! },
            ...schemas,
            ...tsHostAdapterFiles(boundary, hostInterpreterSource, module),
        ];
        // What a page's host imports: the facade and its runtime, and the declarations of the session.
        const declared = [...facadeOf().map(inModuleSource), ...perBuild];
        const support = Object.entries(runtimeSupportFiles()).map(([name, text]) => ({
            path: generatedPath(name),
            text,
        }));
        let key: string;
        let unswappable: string | undefined;
        try {
            const values = swapKey({ boundary, suspending, files: [...support, ...perBuild] });
            key = stableHash(canonicalJson({ values, surroundings }));
        } catch (error) {
            unswappable = error instanceof Error ? error.message : String(error);
            key = `generation-${generation}`;
        }
        const session = sessionFile(module, {
            server: this.id,
            generation,
            swapKey: key,
            stateKey: this.stateKey,
        });
        const sessionPath = compiledPath(session.path);
        const files = new Map([
            ...Array.from(servedFacade(), ([path, file]) => [inModule(path), file] as const),
            ...served(perBuild),
            // By one name for all generations, so that only the last one's text is remembered.
            [
                compiledPath(generationPath(generation)),
                this.#script({ path: generatedPath('program.ts'), text: program }),
            ] as const,
            // Plain JavaScript as it is.
            [sessionPath, script(session.text)] as const,
        ]);
        return { files, sessionPath, swapKey: key, unswappable, sources: declared };
    }

    /** The files that are not made from Laminar code, and a hash of all that they depend on. */
    #hostFiles(
        project: PreparedPlatformProject,
        section: AssemblyTSSection,
        reads: BuildInputs,
    ): {
        files: Map<string, ServedFile>;
        sources: SourceFile[];
        page?: string;
        entry: string;
        surroundings: string;
    } {
        const inHost = (path: string) => joinRelative(section.module, path);
        const entry = inHost(section.entry);
        const given = this.#options.page;
        const page = given
            ? inHost(section.page ?? basename(given))
            : section.page && inHost(section.page);

        const sources = new Map<string, Uint8Array>();
        for (const { path, bytes } of project.files)
            if (bytes && !isGeneratedPath(path)) sources.set(path, bytes);
        if (given) {
            reads.file(given);
            sources.set(page!, new TextEncoder().encode(readInput(resolve(given), 'page')));
        }
        const missing = missingHostModules({ entry, page }, [...sources.keys()]);
        if (missing.length)
            throw new CompileError(
                'build',
                'assembly',
                missing.map((d) => `${d.code}: ${d.message}`).join('\n'),
            );

        const files = new Map<string, ServedFile>();
        for (const [path, bytes] of sources)
            if (isScript(path))
                files.set(compiledPath(path), this.#script({ path, text: decoder.decode(bytes) }));
        for (const { source, destination } of section.assets)
            files.set(destination, {
                type: Bun.file(destination).type,
                body: sources.get(source)!,
            });
        if (page) files.set(page, { type: 'text/html;charset=utf-8', body: sources.get(page)! });

        const { exposes: _exposes, requirements: _requirements, ...manifest } = project.platform;
        const surroundings = stableHash(
            canonicalJson({
                manifest,
                adapter: project.adapter.id,
                page: page ?? null,
                // Where the module is the whole package, its Laminar files are in the tree.
                files: [...sources]
                    .filter(([path]) => !path.endsWith('.lm'))
                    .map(([path, bytes]) => [path, stableHashBytes(bytes)]),
            }),
        );
        const sourcesOf = [...sources]
            .filter(([path]) => isTypeSource(path))
            .map(([path, bytes]) => ({ path, text: decoder.decode(bytes) }));
        return { files, sources: sourcesOf, page, entry: compiledPath(entry), surroundings };
    }

    #script(source: SourceFile): ServedFile {
        let stripped = this.#stripped.get(source.path);
        if (stripped?.text !== source.text) {
            stripped = { text: source.text, code: stripTypes(source) };
            this.#stripped.set(source.path, stripped);
        }
        return script(stripped.code);
    }
}
