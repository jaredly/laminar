import type { CompileSession } from '../cache-types.ts';
import { splitOptions } from '../check-options.ts';
import { CompileError } from '../core/errors.ts';
import type { Diagnostic } from '../diagnostics.ts';
import { structureKey } from '../keys.ts';
import { freezeChecked } from '../frontend/elaborated.ts';
import { analyzeEditorProgram, type CheckedProgram, type EditorProgram } from '../module-check.ts';
import type { ModuleHost } from '../module-graph.ts';
import { parseSource, type ParseReport } from '../parse.ts';
import {
    remapDiagnostic as remapOriginDiagnostic,
    type SourceOriginMap,
} from '../source-origin.ts';
import type { ResolvedPlatformSelection } from '../runtime-services.ts';
import type { SourceUnit } from '../sources.ts';
import { type DocumentSnapshot, LineIndex } from './documents.ts';
import type { Insertion } from './provenance.ts';
import {
    remapDiagnostic,
    sourceIndex,
    type Declaration,
    type Occurrence,
    type VisibleName,
} from './source-index.ts';

type Immutable<T> = T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T;

export type AnalysisUnit = Readonly<{
    id: string;
    path: string;
    text: string;
    document?: DocumentSnapshot;
    lines: LineIndex;
    parse: Immutable<ParseReport>;
    /** Whether the compiler loaded this unit as part of the selected project. */
    loaded: boolean;
    status: 'checked' | 'syntax-error' | 'type-error' | 'unchecked';
}>;

export type DocumentAnalysis = Readonly<{
    document: DocumentSnapshot;
    configurationRevision: number;
    rootId: string;
    /** Authored Laminar snapshots from the check, including the requested editor document. */
    units: readonly AnalysisUnit[];
    diagnostics: readonly Immutable<Diagnostic>[];
    omittedDiagnostics: number;
    declarations: readonly Declaration[];
    occurrences: readonly Occurrence[];
    visible: readonly VisibleName[];
}>;

export type ProjectCheck = {
    /** Where the checked root gained generated imports, if applicable. */
    insertion?: Insertion;
    /** Whether checking also appends generated source. */
    generated?: true;
    /** Origins of linked entry text and injected imports in the checker root. */
    sourceOrigins?: SourceOriginMap;
    /** The checker's graph unit id when it differs from the authored root source id. */
    checkerId?: string;
    /** Validate a package contract without producing an executable program. */
    validate?: () => void;
    check?: () => CheckedProgram & { sourceOrigins?: SourceOriginMap };
    checkPartial?: () => EditorProgram & { sourceOrigins?: SourceOriginMap };
};

export type AnalysisInput = {
    document: DocumentSnapshot;
    /** Host identity and path of the document, which need not be the application's root. */
    source: Omit<SourceUnit, 'text'>;
    application?: SourceUnit;
    configurationRevision?: number;
    sourceRoot?: string;
    session?: CompileSession;
    host?: ModuleHost;
    /** Read the root as single-file teaching syntax, when no project check says otherwise. */
    pure?: boolean;
    /** The platform a file without a project is checked against. */
    platform?: ResolvedPlatformSelection;
    documentForSource?: (source: SourceUnit) => DocumentSnapshot | undefined;
    /** Maps a checker source unit to the editor-facing identity for the same authored file. */
    displaySourceId?: (source: SourceUnit) => string;
    prepareProject?: (root: SourceUnit, parse: ParseReport) => ProjectCheck | undefined;
    /** Build declarations, occurrences and visible names; diagnostics-only callers may skip it. */
    includeIndex?: boolean;
};

const diagnosticKey = (diagnostic: Diagnostic) =>
    structureKey([diagnostic.stage, diagnostic.code, diagnostic.primary, diagnostic.message]);

function remapDiagnosticSourceIds(
    diagnostic: Diagnostic,
    ids: ReadonlyMap<string, string>,
): Diagnostic {
    const mapId = (sourceId: string | undefined): string | undefined =>
        sourceId === undefined ? undefined : (ids.get(sourceId) ?? sourceId);
    const mapMark = <T extends { sourceId?: string }>(mark: T): T => {
        const sourceId = mapId(mark.sourceId);
        return sourceId === mark.sourceId ? mark : { ...mark, sourceId };
    };
    const primary = diagnostic.primary && mapMark(diagnostic.primary);
    const related = diagnostic.related.map(mapMark);
    const fixes = diagnostic.fixes?.map((fix) => ({
        ...fix,
        edits: fix.edits.map((edit) => mapMark(edit)),
    }));
    return {
        ...diagnostic,
        ...(primary ? { primary } : {}),
        related,
        ...(fixes ? { fixes } : {}),
    };
}

type AuthoredUnit = {
    source: SourceUnit;
    checkerId: string;
    origins?: SourceOriginMap;
    insertion?: Insertion;
    generated?: true;
    loaded: boolean;
};

/** Inspect compiler results without making an executable program or exposing checker state. */
export function analyzeDocument(input: AnalysisInput): DocumentAnalysis {
    const parse = input.session?.parse ?? parseSource;
    const source = { ...input.source, text: input.document.text };
    const root =
        input.application && input.application.id !== source.id ? input.application : source;
    const rootParse = parse(root.text);
    let checked: EditorProgram | undefined;
    let project: ProjectCheck | undefined;
    let origins: SourceOriginMap | undefined;
    let validated = false;
    let units: SourceUnit[] = [root];
    let diagnostics: readonly Diagnostic[] = [];
    let omittedDiagnostics = 0;
    try {
        project = input.prepareProject?.(root, rootParse);
        origins = project?.sourceOrigins;
        if (project) {
            if (project.validate) {
                project.validate();
                validated = true;
            } else if (project.check) {
                try {
                    const valid = project.check();
                    checked = { ...valid, omittedDiagnostics: 0 };
                    origins = valid.sourceOrigins ?? project.sourceOrigins ?? origins;
                    diagnostics = valid.diagnostics;
                } catch (error) {
                    if (!(error instanceof CompileError)) throw error;
                    origins = error.sourceOrigins ?? project.sourceOrigins ?? origins;
                    diagnostics = error.diagnostics;
                    units = error.sources?.list() ?? units;
                    omittedDiagnostics = error.omitted;
                    if (project.checkPartial) {
                        checked = project.checkPartial();
                        origins =
                            (checked as { sourceOrigins?: SourceOriginMap }).sourceOrigins ??
                            origins;
                        if (error.diagnostics.some(({ stage }) => stage === 'parse')) {
                            const seen = new Set(error.diagnostics.map(diagnosticKey));
                            diagnostics = [
                                ...error.diagnostics,
                                ...checked.diagnostics.filter(
                                    (diagnostic) => !seen.has(diagnosticKey(diagnostic)),
                                ),
                            ];
                            omittedDiagnostics += checked.omittedDiagnostics;
                        }
                    }
                }
            }
            if (checked) {
                const existing = new Set(checked.graph.sources.list().map((unit) => unit.id));
                units = [
                    ...checked.graph.sources.list(),
                    ...units.filter((unit) => !existing.has(unit.id)),
                ];
            }
        } else {
            checked = analyzeEditorProgram(
                root,
                splitOptions({
                    host: input.host,
                    sourceRoot: input.sourceRoot,
                    session: input.session,
                    pure: input.pure,
                    platform: input.platform,
                }),
            );
            diagnostics = checked.diagnostics;
            omittedDiagnostics = checked.omittedDiagnostics;
            units = [
                ...checked.graph.sources.list(),
                ...units.filter(
                    (unit) =>
                        !checked!.graph.sources.list().some((loaded) => loaded.id === unit.id),
                ),
            ];
        }
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        origins = error.sourceOrigins ?? project?.sourceOrigins ?? origins;
        units = error.sources?.list() ?? units;
        // Platform validation can fail before a graph exists, with a registry of its own.
        if (!units.some((unit) => unit.id === root.id)) units = [root, ...units];
        diagnostics = error.diagnostics;
        omittedDiagnostics = error.omitted;
    }
    const checkerId = project?.checkerId ?? origins?.hostId ?? root.id;
    if (origins) {
        diagnostics = diagnostics.map((diagnostic) => remapOriginDiagnostic(diagnostic, origins));
    } else if (project?.generated) {
        diagnostics = diagnostics.map((diagnostic) =>
            remapDiagnostic(diagnostic, root, project.insertion),
        );
    }
    const graphUnits = checked?.graph.sources.list() ?? [];
    const display = input.displaySourceId ?? ((unit: SourceUnit) => unit.id);
    const sourceIds = new Map<string, string>();
    sourceIds.set(root.id, display(root));
    sourceIds.set(source.id, source.id);
    for (const unit of graphUnits) sourceIds.set(unit.id, display(unit));
    if (origins) {
        for (const region of origins.regions) {
            if (region.kind !== 'source') continue;
            sourceIds.set(
                region.source.id,
                region.source.id === source.id ? source.id : display(region.source),
            );
        }
    }
    for (const unit of units) {
        if (!sourceIds.has(unit.id))
            sourceIds.set(
                unit.id,
                unit.id === source.id
                    ? source.id
                    : unit.id === root.id
                      ? display(root)
                      : display(unit),
            );
    }
    diagnostics = diagnostics.map((diagnostic) => remapDiagnosticSourceIds(diagnostic, sourceIds));
    const sourceInProject =
        graphUnits.some((unit) => unit.id === source.id) ||
        units.some((unit) => unit.id === source.id) ||
        (origins?.regions.some(
            (region) => region.kind === 'source' && region.source.id === source.id,
        ) ??
            false);
    if (!sourceInProject) {
        const extra = parse(source.text);
        diagnostics = [
            ...diagnostics,
            ...extra.diagnostics.map((diagnostic) => ({
                ...diagnostic,
                primary: diagnostic.primary && { ...diagnostic.primary, sourceId: source.id },
                related: diagnostic.related.map((mark) => ({ ...mark, sourceId: source.id })),
            })),
        ];
    }

    const displayed = (unit: SourceUnit): SourceUnit => {
        const id = display(unit);
        return id === unit.id ? unit : { ...unit, id };
    };
    const displayedRoot = displayed(root);
    const authored = new Map<string, AuthoredUnit>();
    const addUnit = (unit: AuthoredUnit): void => {
        if (!authored.has(unit.source.id)) authored.set(unit.source.id, unit);
    };
    for (const unit of graphUnits) {
        if (unit.id === checkerId) {
            addUnit({
                source: displayedRoot,
                checkerId,
                origins,
                insertion: origins ? undefined : project?.insertion,
                generated: project?.generated,
                loaded: true,
            });
        } else {
            addUnit({ source: displayed(unit), checkerId: unit.id, loaded: true });
        }
    }
    if (origins) {
        for (const region of origins.regions) {
            if (region.kind !== 'source') continue;
            const authoredSource =
                region.source.id === source.id
                    ? { ...source, path: region.source.path }
                    : displayed(region.source);
            addUnit({
                source: authoredSource,
                checkerId: origins.hostId,
                origins,
                loaded: true,
            });
        }
    }
    addUnit({
        source: displayedRoot,
        checkerId,
        origins: origins && origins.hostId === checkerId ? origins : undefined,
        insertion: origins ? undefined : project?.insertion,
        generated: project?.generated,
        loaded: validated || project !== undefined,
    });
    for (const unit of units) {
        const authoredUnit =
            unit.id === source.id ? source : unit.id === root.id ? displayedRoot : displayed(unit);
        if (authored.has(authoredUnit.id)) continue;
        addUnit({
            source: authoredUnit,
            checkerId: unit.id,
            loaded: false,
        });
    }
    if (!authored.has(source.id)) {
        addUnit({
            source,
            checkerId: source.id,
            loaded: false,
        });
    }
    // An origin source in the active document's place may carry the linked text; keep the live
    // document text as the authored source and its overlay identity.
    const active = authored.get(source.id);
    if (active) active.source = source;
    const referenced = new Set<string>();
    for (const diagnostic of diagnostics) {
        if (diagnostic.primary?.sourceId) referenced.add(diagnostic.primary.sourceId);
        for (const mark of diagnostic.related) if (mark.sourceId) referenced.add(mark.sourceId);
        for (const fix of diagnostic.fixes ?? [])
            for (const edit of fix.edits) if (edit.sourceId) referenced.add(edit.sourceId);
    }
    const kept = [...authored.values()].filter(
        (unit) =>
            unit.source.id === source.id ||
            unit.source.id === displayedRoot.id ||
            unit.source.path.endsWith('.lm') ||
            referenced.has(unit.source.id),
    );
    const loaded = new Set(kept.filter((unit) => unit.loaded).map((unit) => unit.source.id));
    const analyzed = kept.map((unit) => {
        const { source: authoredSource } = unit;
        const document =
            authoredSource.id === source.id
                ? input.document
                : input.documentForSource?.(authoredSource);
        const unitParse =
            authoredSource.id === displayedRoot.id ? rootParse : parse(authoredSource.text);
        const module = checked?.graph.units.get(unit.checkerId);
        const status: AnalysisUnit['status'] = unitParse.diagnostics.length
            ? 'syntax-error'
            : diagnostics.some(
                    (diagnostic) =>
                        diagnostic.stage === 'type' &&
                        diagnostic.primary?.sourceId === authoredSource.id,
                )
              ? 'type-error'
              : unit.loaded &&
                  (validated ||
                      (checked !== undefined &&
                          module !== undefined &&
                          checked.analyses.has(module)))
                ? 'checked'
                : 'unchecked';
        return {
            analyzed: {
                id: authoredSource.id,
                path: authoredSource.path,
                text: authoredSource.text,
                document,
                lines: document?.lines ?? new LineIndex(authoredSource.text),
                parse: unitParse,
                loaded: loaded.has(authoredSource.id) && unit.loaded,
                status,
            },
            source: authoredSource,
            parse: unitParse,
            insertion: unit.insertion,
            generated: unit.generated,
            checkerId: unit.checkerId,
            origins: unit.origins,
        };
    });
    const { declarations, occurrences, visible } =
        input.includeIndex === false
            ? { declarations: [], occurrences: [], visible: [] }
            : sourceIndex(analyzed, checked);
    return freezeChecked({
        document: input.document,
        configurationRevision: input.configurationRevision ?? 0,
        rootId: displayedRoot.id,
        units: analyzed.map((entry) => entry.analyzed),
        diagnostics: structuredClone(diagnostics),
        omittedDiagnostics,
        declarations,
        occurrences,
        visible,
    });
}
