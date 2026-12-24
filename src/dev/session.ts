/**
 * The compile session of `laminar dev` (docs/plans/browser-dev-server.md): builds a `ts-browser`
 * application into the files a page loads, again and again. It knows about neither HTTP nor the
 * browser; `watch.ts` calls it when something it read has changed.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { missingHostModules } from '../backends/ts/assembly.ts';
import { tsHostAdapterFiles, tsProgramFiles } from '../backends/ts/boundary.ts';
import { joinRelative } from '../boundary/assemble/path.ts';
import { canonicalJson, type ValidatedBoundary } from '../boundary/index.ts';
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
import { BuildInputs, type Input } from './inputs.ts';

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
    /** `program` if nothing but Laminar code differs from the last good build. */
    readonly scope: 'program' | 'all';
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
    adapterId?: string;
    /** An HTML file to serve in place of the platform's page, and at the same path. */
    page?: string;
    /** Carries work from build to build; without one the session has its own, in memory. */
    session?: CompileSession;
    /** How to prepare the application: `prepareApplication` of cli/distribution mounts a lockfile. */
    prepare?: (request: PlatformProjectRequest) => PreparedPlatformProject;
};

type SourceFile = { readonly path: string; readonly text: string };

/**
 * The generated program, with the modules it and its host import. The page's program is the
 * product's for now, so a new build needs a new page.
 */
function programFiles(
    boundary: ValidatedBoundary,
    project: PreparedPlatformProject,
): readonly SourceFile[] {
    return tsProgramFiles(boundary, {
        // As `build` without `--optimize`.
        optimization: { optimize: false },
        optimizationMemo: project.moduleOptions.optimization,
    });
}

const decoder = new TextDecoder();
const isScript = (path: string) => /\.[mc]?tsx?$/.test(path) && !/\.d\.[mc]?ts$/.test(path);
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

export class DevSession {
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
        const { file, adapterId, prepare = prepareProject } = this.#options;
        reads.file(file);
        const text = readInput(file, 'application');
        const sourceId = realpathSync(file);
        const project = prepare({
            file,
            text,
            sourceId,
            target: 'ts-browser',
            adapterId,
            // A module named like a type is part of a program, as the CLI has it.
            defaultPlatform: !typeIdentifier.test(basename(sourceId, '.lm')),
            typeErrors: 'strict',
            writeGeneratedSources: false,
            moduleHost: reads.observe(createFilesystemModuleHost()),
            session: this.#session,
            reads,
        });
        const boundary = validateProject(project);
        const host = this.#hostFiles(project, boundary, reads);
        const files = new Map(host.files);
        for (const source of [
            ...programFiles(boundary, project),
            ...schemaArtifactFiles(project.profile, project.resolvedSchemas),
            ...tsHostAdapterFiles(boundary, hostInterpreterSource),
        ])
            files.set(compiledPath(source.path), this.#script(source));

        const { page, entry, surroundings } = host;
        const scope = this.#last && surroundings === this.#surroundings ? 'program' : 'all';
        this.#surroundings = surroundings;
        const generation = (this.#last?.generation ?? 0) + 1;
        return (this.#last = { generation, files, page, entry, scope, project, boundary });
    }

    /** The files that are not made from Laminar code, and a hash of all that they depend on. */
    #hostFiles(project: PreparedPlatformProject, boundary: ValidatedBoundary, reads: BuildInputs) {
        const assembly = boundary.assemblySection;
        if (assembly?.profile !== 'ts-browser')
            throw new Error('A ts-browser project has no ts-browser assembly');
        const { section } = assembly;
        const inHost = (path: string) => joinRelative(section.module, path);
        const entry = inHost(section.entry);
        const given = this.#options.page;
        const page = given
            ? inHost(section.page ?? basename(given))
            : section.page && inHost(section.page);

        const sources = new Map<string, Uint8Array>();
        for (const { path, bytes } of project.files)
            // The boundary's own `laminar_generated/bindings.json` is among them.
            if (bytes && !path.startsWith('laminar_generated/')) sources.set(path, bytes);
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
        return { files, page, entry: compiledPath(entry), surroundings };
    }

    #script(source: SourceFile): ServedFile {
        let stripped = this.#stripped.get(source.path);
        if (stripped?.text !== source.text) {
            stripped = { text: source.text, code: stripTypes(source) };
            this.#stripped.set(source.path, stripped);
        }
        return { type: 'text/javascript;charset=utf-8', body: stripped.code };
    }
}
