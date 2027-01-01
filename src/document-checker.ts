/**
 * Checks a document and the prompt cells typed on top of it, in the virtual tree of
 * `project-files.ts`. The playground and the CLI each make one with `createDocumentChecker`.
 */
import { defaultPlatformId } from './platform/manifest.ts';
import {
    assemblePromptRoot,
    defaultPlatformSelection,
    prepareDefaultPlatform,
    usesDefaultPlatform,
    type PromptLayout,
    type PromptSource,
} from './default-platform.ts';
import { checkSourceWithGraph, summarize, type TopLevelItem } from './frontend.ts';
import type { IndexedProgram, IndexedSource } from './language-service/source-index.ts';
import { CompileError } from './frontend.ts';
import { analyzeProgram, lowerCheckedProgram, type CheckedProgram } from './modules.ts';
import { splitOptions, type CheckOptions } from './check-options.ts';
import { ItemCache, sessionOf } from './item-cache.ts';
import type { CompileSession } from './cache-types.ts';
import { mapSourceSpan, remapCompileError, type SourceOriginMap } from './source-origin.ts';
import { SourceRegistry, type SourceUnit } from './sources.ts';
import { locate, spanAt, type Diagnostic, type Span } from './diagnostics.ts';
import { parseSource } from './parse.ts';
import { splitDocumentCells, type DocumentCell } from './document-cells.ts';
import type { TypedProgram } from './typed-ir/typed-ir.ts';
import type {
    ReplChecker,
    ReplCheckedResult,
    ReplDiagnostic,
    ReplHosted,
    ReplSegment,
    ReplSpan,
} from './repl.ts';
import { type PlatformSchema } from './browser-platform.ts';
import {
    assembleBundledPrompt,
    bundledPlatformId,
    createPlaygroundFileReader,
    type ProjectOverlay,
    playgroundMainPath,
    playgroundCheckSession,
    prepareBundledPlatform,
    requireBundledBoundary,
    selectedBundledPlatform,
} from './project-files.ts';

/** Bind each hosted definition to the symbol the selected adapter resolved for it. */
function playgroundHosted(project: ReturnType<typeof prepareBundledPlatform>) {
    const { bindings } = project.spec;
    const hostOperations = new Map(
        bindings?.kind === 'parsed'
            ? bindings.file.hosted.map((entry) => [entry.operation, entry.symbol])
            : [],
    );
    return {
        platform: project.platform.id,
        operations: project.operations,
        resources: project.authorizedResources,
        hostOperations,
        usesStdio: project.platform.usesStdio ?? false,
    };
}

/** The schema descriptors a checked platform project exposes to the main-thread view. */
function platformSchemas(
    resolved: readonly {
        written: string;
        artifact: { descriptor: unknown; runtime: string };
    }[],
): PlatformSchema[] {
    return resolved.map((one) => ({
        name: one.written,
        descriptor: one.artifact.descriptor,
        runtime: one.artifact.runtime,
    }));
}

/**
 * Check options. `path` is the document's authored virtual path, against which a relative
 * platform header resolves; custom source is `/playground/main.lm`. `args` is the opaque input
 * the initiating view supplied for this run; a check without any (an editor check or a proposal)
 * asks the platform's browser host for its harmless default entry call.
 */
export type DocumentCheckOptions = Pick<CheckOptions, 'typeErrors' | 'onTypeErrors'> & {
    pure?: boolean;
    /** The session to check against instead of the worker's: tests and the precompile script. */
    session?: CompileSession;
    path?: string;
    args?: unknown;
    overlay?: ProjectOverlay;
    /**
     * Run a main-less default-platform document's top-level expressions as REPL cells. The
     * checked program then holds only the declarations, and `cells` carries the expressions.
     * Without it the expressions are folded into the platform entry, as compiled targets do.
     */
    cells?: boolean;
};

/** What a host knows about running a platform. */
export type DocumentPlatformHost = {
    /** The entry call a run makes with the view's input, when the host supplies one. */
    entryCall?(args: unknown): string | undefined;
};

export type DocumentCheckerOptions = {
    /** The compiler version that checked items are kept under. */
    version?: string;
    /**
     * The host's module files never change, as in the playground's mounted tree, so that the
     * session may hand the last checked project to another consumer (`CompileSession.projects`).
     */
    fixedModules?: boolean;
    /** The host of a platform by manifest id; undefined when there is none. */
    platformHost?: (platform: string) => DocumentPlatformHost | undefined;
};

/** One definition or import a checked playground document exposes to a prompt. */
export type DocumentItem = {
    name: string;
    kind: 'function' | 'constant' | 'type' | 'entry';
    type: string;
};

/** The document's prompt-visible scope, and whether it has something to run. */
export type DocumentSummary = {
    /** Canonical browser platform ID; omitted by callers without platform metadata. */
    platform?: string;
    /**
     * Whether the platform has a browser host, as the worker's registry decides. Omitted by
     * callers without that registry, which means runnable.
     */
    runnable?: boolean;
    items: DocumentItem[];
    entry: boolean;
    /**
     * The platform's `derives schema` descriptors and encoders, so a main-thread view can build
     * a form and encode its value into the bytes a run's `entryCall` carries.
     */
    schemas?: readonly PlatformSchema[];
};

/** Authored type declarations, which the executable item list does not describe. */
function parseTypeItems(source: string): DocumentItem[] {
    const items: DocumentItem[] = [];
    for (const item of parseSource(source).items) {
        if (item.kind !== 'valid') continue;
        const value = item.value;
        if (value.type === 'type-alias' || value.type === 'nominal')
            items.push({ name: value.name.text, kind: 'type', type: value.name.text });
    }
    return items;
}

/** A document has something to run when it authored an expression or a `main`. */
const documentHasEntry = (items: readonly DocumentItem[]) =>
    items.some(
        (item) => item.kind === 'entry' || (item.kind === 'function' && item.name === 'main'),
    );

/** Render a checked source's diagnostics when it reports them instead of throwing. */
function renderDiagnostics(source: string, checked: CheckedDocument): string {
    try {
        const sources = checked.sources;
        const error =
            typeof sources === 'string'
                ? CompileError.of(source, checked.diagnostics)
                : CompileError.inSources(sources, checked.diagnostics);
        return error.render();
    } catch {
        return checked.diagnostics.map((one) => one.message).join('\n');
    }
}

/** The strict check returned diagnostics instead of throwing. */
class FoldedCheckFailed extends Error {
    constructor(readonly checked: CheckedDocument) {
        super('the document did not check');
    }
}

const emptyProgram: TypedProgram = {
    schemaVersion: 1,
    phase: 'checked',
    imports: [],
    units: [],
};

type PromptImport = {
    /** Range within the concatenated prompt imports. */
    preparedStart: number;
    preparedEnd: number;
    /** The same text's range in the joined prompt source. */
    sourceStart: number;
    sourceEnd: number;
};

type PromptMapping = {
    sourceOrigins?: SourceOriginMap;
    rootId: string;
    document: SourceUnit;
    /** The prepared root text, without the platform link. */
    rootText: string;
    layout: PromptLayout;
    imports: readonly PromptImport[];
    segments: readonly ReplSegment[];
    sources: SourceRegistry;
};

/** Prompt imports, hoisted out of the body; the body keeps their offsets so cells still map. */
function splitImports(source: string): {
    body: string;
    importsText: string;
    imports: PromptImport[];
} {
    const items: Span[] = [];
    for (const item of parseSource(source).items)
        if (item.kind === 'valid' && item.value.type === 'import') items.push(item.span);
    items.sort((a, b) => a.start - b.start);
    let body = source;
    let importsText = '';
    const imports: PromptImport[] = [];
    for (const span of items) {
        const text = source.slice(span.start, span.end);
        // Blank the import in the body, keeping its length and every line break.
        body = body.slice(0, span.start) + text.replace(/[^\n]/g, ' ') + body.slice(span.end);
        const preparedStart = importsText.length;
        importsText += text.endsWith('\n') ? text : `${text}\n`;
        imports.push({
            preparedStart,
            preparedEnd: preparedStart + text.length,
            sourceStart: span.start,
            sourceEnd: span.end,
        });
    }
    return { body, importsText, imports };
}

type PromptProject = {
    sourceOrigins?: SourceOriginMap;
    application: SourceUnit;
    layout: PromptLayout;
    rootText: string;
    checked?: CheckedProgram;
    program?: TypedProgram;
    sources?: SourceRegistry;
    /** The bundled platform whose hosted operations the program links, when it has one. */
    hosted?: ReplHosted;
    error?: CompileError;
};

/** Prepare the same document with a prompt before its platform link. */
function preparePromptProject(
    document: string,
    bundled: string | undefined,
    prompt: PromptSource,
    options: DocumentCheckOptions,
    defaultPlatform: boolean,
    path: string,
): PromptProject {
    const application: SourceUnit = { id: path, path, text: document };
    const reader = createPlaygroundFileReader(options.overlay);
    const assembled =
        bundled !== undefined
            ? assembleBundledPrompt(application, bundled, prompt, options.session?.parse, reader)
            : assemblePromptRoot(application, prompt, '', options.session?.parse);
    const rootText = assembled.text;
    try {
        if (bundled !== undefined) {
            const project = prepareBundledPlatform(application, bundled, {
                ...options,
                prompt,
            });
            return {
                application,
                layout: assembled.layout,
                rootText,
                checked: project.checked,
                program: project.program,
                sources: project.checked.graph.sources,
                hosted: playgroundHosted(project),
                sourceOrigins: project.sourceOrigins,
            };
        }
        if (usesDefaultPlatform(document, defaultPlatform, options.session?.parse)) {
            const project = prepareDefaultPlatform(application, {
                ...options,
                profile: 'ts-browser',
                host: reader.host,
                prompt,
            });
            return {
                application,
                layout: assembled.layout,
                rootText,
                checked: project.checked,
                program: project.program,
                sources: project.checked.graph.sources,
            };
        }
        // No platform: the same single-file analysis the standalone checker uses, but with a
        // module host if one was supplied, and with the prompt before no link at all.
        const root: SourceUnit = { ...application, text: rootText };
        const checked = analyzeProgram(
            root,
            splitOptions({ ...options, host: reader.host, platform: defaultPlatformSelection() }),
        );
        const program = checked.diagnostics.length ? undefined : lowerCheckedProgram(checked);
        return {
            application,
            layout: assembled.layout,
            rootText,
            checked,
            program,
            sources: checked.graph.sources,
        };
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        return { application, layout: assembled.layout, rootText, error };
    }
}

/** The prepared root position as a cell, the editor document, or an imported module. */
function mapRootSpan(mapping: PromptMapping, start: number, end: number): ReplSpan | undefined {
    const {
        insertionAt,
        insertionLength,
        importOffset,
        importLength,
        bodyStart,
        bodyEnd,
        documentLength,
    } = mapping.layout;
    const textEnd = documentLength + insertionLength;
    /** Where one prepared-root offset points, before it is placed. */
    const point = (
        loc: number,
    ): { kind: 'cell'; offset: number } | { kind: 'document'; offset: number } | undefined => {
        if (loc >= insertionAt && loc < insertionAt + insertionLength) {
            const within = loc - insertionAt;
            if (within < importOffset || within >= importOffset + importLength) return undefined;
            const at = within - importOffset;
            const placement =
                mapping.imports.find((one) => at >= one.preparedStart && at < one.preparedEnd) ??
                mapping.imports.find((one) => at === one.preparedEnd);
            if (!placement) return undefined;
            return {
                kind: 'cell',
                offset: placement.sourceStart + (at - placement.preparedStart),
            };
        }
        if (loc < insertionAt) return { kind: 'document', offset: loc };
        if (loc < textEnd) return { kind: 'document', offset: loc - insertionLength };
        if (loc >= bodyStart && loc < bodyEnd) return { kind: 'cell', offset: loc - bodyStart };
        return undefined;
    };
    const from = point(start);
    if (!from) return undefined;
    const to = end > start ? point(end) : undefined;
    const same = to?.kind === from.kind;
    if (from.kind === 'cell') {
        const segment = mapping.segments.find(
            (one) => from.offset >= one.start && from.offset < one.end,
        );
        if (!segment) return undefined;
        const local = from.offset - segment.start;
        const limit = same ? to.offset - segment.start : local + 1;
        // A span running into the next fragment ends where this one does.
        const end = Math.max(local, Math.min(limit, segment.text.length));
        return {
            cell: segment.id,
            span: { start: local, end },
            ...locate(segment.text, local),
        };
    }
    const offset = from.offset;
    const span = spanAt(mapping.document.text, offset, same ? to.offset : undefined) ?? {
        start: offset,
        end: offset + 1,
    };
    return {
        span,
        ...locate(mapping.document.text, span.start),
        source: {
            kind: 'document',
            id: mapping.document.id,
            path: mapping.document.path,
            text: mapping.document.text,
        },
    };
}

function mapPromptSpan(mapping: PromptMapping, span: Span): ReplSpan | undefined {
    const authored = mapping.sourceOrigins && mapSourceSpan(mapping.sourceOrigins, span);
    if (!authored || authored.source.id === mapping.rootId)
        return mapRootSpan(mapping, span.start, span.end);
    const { source } = authored;
    return {
        span: authored.span,
        ...locate(source.text, authored.span.start),
        source: { kind: 'module', id: source.id, path: source.path, text: source.text },
    };
}

/** Place a raw diagnostic in its cell, editor document, or imported module. */
function mapDiagnostic(mapping: PromptMapping, diagnostic: Diagnostic): ReplDiagnostic {
    const place = (mark: {
        span: Span;
        sourceId?: string;
        label?: string;
    }): ReplSpan | undefined => {
        if (mark.sourceId === undefined || mark.sourceId === mapping.rootId)
            return mapPromptSpan(mapping, mark.span);
        let source;
        try {
            source = mapping.sources.get(mark.sourceId);
        } catch {
            return undefined;
        }
        const span = spanAt(source.text, mark.span.start, mark.span.end) ?? {
            start: mark.span.start,
            end: mark.span.start + 1,
        };
        return {
            span,
            ...locate(source.text, span.start),
            source: {
                kind: 'module',
                id: source.id,
                path: source.path,
                text: source.text,
            },
        };
    };
    const primary = diagnostic.primary && place(diagnostic.primary);
    return {
        stage: diagnostic.stage,
        code: diagnostic.code,
        message: diagnostic.message,
        ...(primary ? { primary: { ...primary, label: diagnostic.primary?.label } } : {}),
        related: diagnostic.related.flatMap((related) => {
            const where = place(related);
            return where ? [{ ...where, label: related.label }] : [];
        }),
        help: [...diagnostic.help],
    };
}

/** The program whose only executable roots are the prompt's expressions. */
function promptProgram(project: PromptProject): TypedProgram {
    const checked = project.checked!;
    const program = project.program!;
    const { bodyStart, bodyEnd } = project.layout;
    const roots = new Set(
        checked.elaborations
            .filter(
                (definition) =>
                    definition.sourceId === project.application.id &&
                    definition.source.loc >= bodyStart &&
                    definition.source.loc < bodyEnd,
            )
            .map((definition) => definition.id),
    );
    // Every definition stays: the evaluator only turns them into closures. Dropping the
    // document's expression roots and the link's entry call leaves the prompt expression alone.
    return {
        ...program,
        units: program.units.filter((unit) => unit.definition !== undefined || roots.has(unit.id)),
    };
}

/** Prompt items, with offsets in the joined prompt source rather than the prepared root. */
function promptItems(project: PromptProject): ReplCheckedResult['items'] {
    const checked = project.checked!;
    const { bodyStart, bodyEnd } = project.layout;
    const described = summarize(checked, project.rootText);
    return described.items
        .filter((item) => item.loc >= bodyStart && item.loc < bodyEnd)
        .map((item: TopLevelItem) => ({
            name: item.name,
            kind: item.kind,
            type: item.type,
            loc: item.loc - bodyStart,
        }));
}

/** What one checker's checks share. */
type CheckContext = {
    shared: CompileSession;
    platformHost: (platform: string) => DocumentPlatformHost | undefined;
};

/** A check as `sourceIndex` reads it, for editor queries about the document. */
export type DocumentIndexInput = { graph: IndexedProgram; unit: IndexedSource };

/** The browser mounts the same bundled contract as the CLI; no filesystem is required. */
function checkDocumentSource(
    { shared, platformHost }: CheckContext,
    source: string,
    {
        path = playgroundMainPath,
        args,
        cells: wantCells,
        session: given,
        ...options
    }: DocumentCheckOptions = {},
    defaultPlatform = true,
) {
    const session = playgroundCheckSession(given ?? shared, options.overlay)!;
    const reader = createPlaygroundFileReader(options.overlay);
    /** `text` is what was checked as the document; a platform root has imports inserted in it. */
    const indexInput = (
        graph: IndexedProgram,
        text: string,
        layout?: PromptLayout,
    ): DocumentIndexInput => ({
        graph,
        unit: {
            source: { id: path, path, text },
            parse: (session.parse ?? parseSource)(text),
            ...(layout && {
                insertion: { at: layout.insertionAt, length: layout.insertionLength },
            }),
        },
    });
    const bundled = selectedBundledPlatform(source, path, session.parse);
    if (bundled !== undefined) {
        // A platform's browser host decides the entry call: the view's input for a run, or its
        // harmless empty call for an editor check and a proposal.
        const id = bundledPlatformId(bundled);
        const project = prepareBundledPlatform({ id: path, path, text: source }, bundled, {
            ...options,
            entryCall: platformHost(id)?.entryCall?.(args),
            session,
        });
        if (
            options.overlay &&
            Object.keys(options.overlay).some(
                (file) =>
                    file === `${project.platform.root}/platform.lm` ||
                    file === `${project.platform.root}/entry.lm`,
            )
        )
            requireBundledBoundary(project);
        return {
            program: project.program,
            platform: true,
            sources: project.checked.graph.sources,
            diagnostics: project.checked.diagnostics,
            // Authored items only: the injected link and entry are past the document's end.
            ...summarize(project.checked, source),
            /** An application with no authored `main` still runs the platform's entry call. */
            linkedEntry: project.entry,
            /** What a host needs to run the program's hosted operations. */
            hosted: playgroundHosted(project),
            /** Descriptors and encoders for the schemas the contract requires. */
            schemas: platformSchemas(project.resolvedSchemas),
            cells: [] as DocumentCell[],
            checkSource: source,
            index: indexInput(project.checked, source, project.promptLayout),
        };
    }
    if (!usesDefaultPlatform(source, defaultPlatform, session.parse)) {
        const { checked, ...result } = checkSourceWithGraph(source, {
            ...options,
            platform: defaultPlatformSelection(),
            host: reader.host,
            session,
            source: { id: path, path },
        });
        return {
            ...result,
            platform: false,
            sources: checked.graph.sources,
            linkedEntry: false,
            hosted: undefined,
            schemas: [],
            cells: [] as DocumentCell[],
            checkSource: source,
            index: indexInput(checked, source),
        };
    }

    // Expressions are blanked out of the checked text, not removed: offsets and lines still
    // match the authored document, and one failing expression cannot fail the declarations.
    const split = wantCells ? splitDocumentCells(source) : undefined;
    const checkSource = split?.declarations ?? source;
    const project = prepareDefaultPlatform(
        { id: path, path, text: checkSource },
        { ...options, host: reader.host, profile: 'ts-browser', session },
    );
    return {
        program: project.program,
        platform: true,
        sources: project.checked.graph.sources,
        diagnostics: project.checked.diagnostics,
        ...summarize(project.checked, checkSource),
        // The document's cells are its entry; they run after the (empty) platform `main`.
        linkedEntry: split !== undefined,
        hosted: undefined,
        schemas: platformSchemas(project.resolvedSchemas),
        /** The document's expressions as cells, when it ran them as such. */
        cells: split?.cells ?? ([] as DocumentCell[]),
        /** What a cell is checked on top of: the declarations at their authored offsets. */
        checkSource,
        index: indexInput(project.checked, checkSource, project.promptLayout),
    };
}

/** A checked document: what `checkSource` returns. */
export type CheckedDocument = ReturnType<typeof checkDocumentSource>;

/**
 * Build a checked document's prompt-visible scope and platform metadata. `runnable` reports
 * whether the browser has a host for the document's platform, so a client can disable Run.
 */
function documentSummary(
    { platformHost }: CheckContext,
    source: string,
    checked: CheckedDocument,
): DocumentSummary {
    // The `entry` kind and the implicit `main` are executable; everything else is scope.
    const items: DocumentItem[] = checked.items.map((item) => ({
        name: item.name,
        kind: item.kind,
        type: item.type,
    }));
    // Executable items do not describe type aliases, so read those from the source.
    const known = new Set(items.map((item) => `${item.kind}:${item.name}`));
    for (const item of parseTypeItems(source))
        if (!known.has(`${item.kind}:${item.name}`)) items.push(item);
    const platform = checked.hosted?.platform ?? defaultPlatformId;
    return {
        items,
        // A bundled platform's link appends its entry call, so its applications need no `main`.
        entry: documentHasEntry(items) || checked.linkedEntry === true,
        platform,
        runnable: platformHost(platform) !== undefined,
        schemas: checked.schemas,
    };
}

/**
 * Check a candidate playground document strictly on its own, without running anything. A host or
 * platform mismatch is a rejection, not a proposal: the caller keeps its previous document.
 */
function checkDocument(
    context: CheckContext,
    source: string,
    path: string | undefined,
    /** The checker to use; the checker worker passes its caching one. */
    check: SourceCheck,
    /** The view's input for a run. It reaches the entry call, so it is part of what is checked. */
    args?: unknown,
    pure = false,
    overlay?: ProjectOverlay,
):
    | {
          ok: true;
          document: DocumentSummary;
          /** The check itself, for a caller that hands the checked program on. */
          checked: CheckedDocument;
      }
    | { ok: false; message: string } {
    try {
        const strict = {
            typeErrors: 'strict',
            pure,
            path,
            overlay,
            ...(args !== undefined ? { args } : {}),
        } as const;
        let checked: CheckedDocument;
        try {
            checked = check(source, strict);
            if (checked.diagnostics.length) throw new FoldedCheckFailed(checked);
        } catch (error) {
            // A main-less document's expressions fold into the platform entry, which a value-typed
            // or broken expression fails. The hot sessions run them as cells instead, each checked
            // on its own, so such a document is held only to its declarations here.
            let asCells: CheckedDocument | undefined;
            try {
                if (splitDocumentCells(source)) asCells = check(source, { ...strict, cells: true });
            } catch {
                // The declarations fail too (or the document is not eligible): the first error stands.
            }
            if (!asCells || asCells.cells.length === 0) {
                if (error instanceof FoldedCheckFailed) {
                    return { ok: false, message: renderDiagnostics(source, error.checked) };
                }
                throw error;
            }
            checked = asCells;
        }
        if (checked.diagnostics.length)
            return { ok: false, message: renderDiagnostics(source, checked) };
        return { ok: true, document: documentSummary(context, source, checked), checked };
    } catch (error) {
        const message =
            error instanceof CompileError
                ? remapCompileError(error).render()
                : error instanceof Error
                  ? error.message
                  : String(error);
        return { ok: false, message };
    }
}

/**
 * A checker that owns a playground document's settings: the same module resolver, mode, integer
 * policy, platform link and hosted operation definitions as document execution. The prompt is
 * checked on top of the authored document, but the returned program runs only its expression, so
 * the document entry is never invoked. Editor checks do not see prompt declarations: they never
 * call this.
 */
function promptChecker(
    { shared }: CheckContext,
    document: string,
    { path = playgroundMainPath, session: given, ...options }: DocumentCheckOptions = {},
    defaultPlatform = true,
): ReplChecker {
    const session = playgroundCheckSession(given ?? shared, options.overlay)!;
    const bundled = selectedBundledPlatform(document, path, session.parse);
    return (request) => {
        const { body, importsText, imports } = splitImports(request.source);
        let project: PromptProject;
        try {
            project = preparePromptProject(
                document,
                bundled,
                { imports: importsText, body },
                { ...options, session },
                defaultPlatform,
                path,
            );
        } catch (error) {
            if (!(error instanceof CompileError)) throw error;
            // A malformed document may fail before its layout is known; the prompt has not been
            // joined yet, so its diagnostics point straight into the editor source.
            const source: SourceUnit = {
                id: path,
                path,
                text: document,
            };
            const mapping: PromptMapping = {
                rootId: source.id,
                document: source,
                rootText: document,
                layout: {
                    bodyStart: document.length,
                    bodyEnd: document.length,
                    insertionAt: document.length,
                    insertionLength: 0,
                    importOffset: 0,
                    importLength: 0,
                    documentLength: document.length,
                },
                imports: [],
                segments: request.segments,
                sources: error.sources ?? new SourceRegistry([source]),
                sourceOrigins: error.sourceOrigins,
            };
            return {
                program: emptyProgram,
                items: [],
                diagnostics: error.diagnostics.map((one) => mapDiagnostic(mapping, one)),
            };
        }
        const sources =
            project.sources ?? project.error?.sources ?? new SourceRegistry([project.application]);
        const mapping: PromptMapping = {
            rootId: project.application.id,
            document: project.application,
            rootText: project.rootText,
            layout: project.layout,
            imports,
            segments: request.segments,
            sources,
            sourceOrigins: project.sourceOrigins ?? project.error?.sourceOrigins,
        };
        const raw = project.error
            ? [...project.error.diagnostics]
            : project.checked
              ? [...project.checked.diagnostics]
              : [];
        if (raw.length)
            return {
                program: emptyProgram,
                items: [],
                diagnostics: raw.map((one) => mapDiagnostic(mapping, one)),
            };
        const program = promptProgram(project);
        const placeRuntime: ReplCheckedResult['placeRuntime'] = (origin) => {
            if (origin.loc === undefined) return undefined;
            if (origin.sourceId !== undefined && origin.sourceId !== mapping.rootId) {
                let source;
                try {
                    source = mapping.sources.get(origin.sourceId);
                } catch {
                    return undefined;
                }
                const span = spanAt(source.text, origin.loc);
                return span
                    ? {
                          span,
                          ...locate(source.text, span.start),
                          source: {
                              kind: 'module',
                              id: source.id,
                              path: source.path,
                              text: source.text,
                          },
                      }
                    : undefined;
            }
            const span = spanAt(mapping.rootText, origin.loc);
            return span && mapPromptSpan(mapping, span);
        };
        return {
            program,
            items: promptItems(project),
            diagnostics: [],
            placeRuntime,
            // The prepared registry locates origins in linked definitions, which the joined
            // prompt text cannot.
            sources,
            ...(project.hosted ? { hosted: project.hosted } : {}),
        };
    };
}

/** `checkSource` as one checker has it. */
type SourceCheck = (
    source: string,
    options?: DocumentCheckOptions,
    defaultPlatform?: boolean,
) => CheckedDocument;

export type DocumentChecker = ReturnType<typeof createDocumentChecker>;

export function createDocumentChecker({
    version = '',
    platformHost = () => undefined,
    fixedModules = false,
}: DocumentCheckerOptions = {}) {
    /**
     * Checked items (of the document, the platform and the bundled libraries) kept for this
     * checker. A check re-analyzes only the groups of definitions whose text, or whatever they
     * use, has changed.
     */
    const itemCache = new ItemCache({ version });
    /** The cache as the session it checks, lowers, optimizes and emits with. */
    const session: CompileSession = {
        ...sessionOf(itemCache),
        ...(fixedModules && { projects: itemCache.projects }),
    };
    const context: CheckContext = { shared: session, platformHost };
    const checkSource: SourceCheck = (source, options, defaultPlatform) =>
        checkDocumentSource(context, source, options, defaultPlatform);
    return {
        itemCache,
        session,
        checkSource,
        documentSummary: (source: string, checked: CheckedDocument) =>
            documentSummary(context, source, checked),
        checkDocument: (
            source: string,
            path?: string,
            check: SourceCheck = checkSource,
            args?: unknown,
            pure?: boolean,
            overlay?: ProjectOverlay,
        ) => checkDocument(context, source, path, check, args, pure, overlay),
        promptChecker: (
            document: string,
            options?: DocumentCheckOptions,
            defaultPlatform?: boolean,
        ) => promptChecker(context, document, options, defaultPlatform),
    };
}

/**
 * Why a document cannot be checked, when the compiler reported `import-loader-required`:
 * it imports a module, or names a platform, that the playground's virtual project does not
 * contain. Platforms that are bundled but have no browser host are not this case; they check and
 * compile, and the REPL reports them as not runnable.
 *
 * This module must stay free of React and evaluator imports: the checker worker uses it. (The
 * REPL types it uses are type-only; the evaluator lives in `src/repl.ts`.)
 */
export function missingImportMessage(
    source: string,
    path = playgroundMainPath,
): string | undefined {
    if (usesDefaultPlatform(source) || selectedBundledPlatform(source, path) !== undefined)
        return undefined;
    let imported: string | undefined;
    for (const item of parseSource(source).items) {
        if (item.kind !== 'valid') continue;
        const value = item.value;
        if (value.type === 'app-header')
            return `The platform \`${value.path}\` is not part of the playground's project tree; only laminar:default and bundled example platforms can be used here.`;
        if (value.type === 'import') imported ??= value.path;
    }
    return imported === undefined
        ? undefined
        : `This source imports \`${imported}\`, which is not part of the playground's project tree.`;
}
