import type { CompileSession } from '../cache-types.ts';
import { splitOptions } from '../check-options.ts';
import { CompileError } from '../core/errors.ts';
import type { Diagnostic } from '../diagnostics.ts';
import { structureKey } from '../keys.ts';
import { freezeTree } from '../frontend/elaborated.ts';
import { analyzeEditorProgram, type CheckedProgram, type EditorProgram } from '../module-check.ts';
import type { ModuleHost } from '../module-graph.ts';
import { parseSource, type ParseReport } from '../parse.ts';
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
    check(): CheckedProgram;
    checkPartial(): EditorProgram;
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
    documentForSource?: (source: SourceUnit) => DocumentSnapshot | undefined;
    prepareProject?: (root: SourceUnit, parse: ParseReport) => ProjectCheck | undefined;
};

const diagnosticKey = (diagnostic: Diagnostic) =>
    structureKey([diagnostic.stage, diagnostic.code, diagnostic.primary, diagnostic.message]);

/** Inspect compiler results without making an executable program or exposing checker state. */
export function analyzeDocument(input: AnalysisInput): DocumentAnalysis {
    const source = { ...input.source, text: input.document.text };
    const root =
        input.application && input.application.id !== source.id ? input.application : source;
    const rootParse = parseSource(root.text);
    let checked: EditorProgram | undefined;
    let project: ProjectCheck | undefined;
    let units: SourceUnit[] = [root];
    let diagnostics: readonly Diagnostic[] = [];
    let omittedDiagnostics = 0;
    try {
        project = input.prepareProject?.(root, rootParse);
        if (project) {
            try {
                const valid = project.check();
                checked = { ...valid, omittedDiagnostics: 0 };
                diagnostics = valid.diagnostics;
            } catch (error) {
                if (!(error instanceof CompileError)) throw error;
                diagnostics = error.diagnostics;
                units = error.sources?.list() ?? units;
                omittedDiagnostics = error.omitted;
                checked = project.checkPartial();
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
        } else {
            checked = analyzeEditorProgram(
                root,
                splitOptions({
                    host: input.host,
                    sourceRoot: input.sourceRoot,
                    session: input.session,
                }),
            );
        }
        const existing = new Set(checked.graph.sources.list().map((unit) => unit.id));
        units = [
            ...checked.graph.sources.list(),
            ...units.filter((unit) => !existing.has(unit.id)),
        ];
        if (!project) {
            diagnostics = checked.diagnostics;
            omittedDiagnostics = checked.omittedDiagnostics;
        }
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        units = error.sources?.list() ?? units;
        // Platform validation can fail before a graph exists, with a registry of its own.
        if (!units.some((unit) => unit.id === root.id)) units = [root, ...units];
        diagnostics = error.diagnostics;
        omittedDiagnostics = error.omitted;
    }
    if (project?.generated)
        diagnostics = diagnostics.map((diagnostic) =>
            remapDiagnostic(diagnostic, root, project.insertion),
        );

    const loaded = new Set(units.map((unit) => unit.id));
    if (!loaded.has(source.id)) {
        const extra = parseSource(source.text);
        units.push(source);
        diagnostics = [
            ...diagnostics,
            ...extra.diagnostics.map((diagnostic) => ({
                ...diagnostic,
                primary: diagnostic.primary && { ...diagnostic.primary, sourceId: source.id },
                related: diagnostic.related.map((mark) => ({ ...mark, sourceId: source.id })),
            })),
        ];
    }
    const analyzed = units
        .filter((unit) => unit.id === source.id || unit.id === root.id || unit.path.endsWith('.lm'))
        .map((unit) => {
            const authored = unit.id === root.id ? root : unit.id === source.id ? source : unit;
            const document =
                authored.id === source.id ? input.document : input.documentForSource?.(authored);
            const parse = unit.id === root.id ? rootParse : parseSource(authored.text);
            const status: AnalysisUnit['status'] = parse.diagnostics.length
                ? 'syntax-error'
                : diagnostics.some(
                        (diagnostic) =>
                            diagnostic.stage === 'type' && diagnostic.primary?.sourceId === unit.id,
                    )
                  ? 'type-error'
                  : checked?.analyses.has(checked.graph.units.get(unit.id)!)
                    ? 'checked'
                    : 'unchecked';
            return {
                analyzed: {
                    id: authored.id,
                    path: authored.path,
                    text: authored.text,
                    document,
                    lines: document?.lines ?? new LineIndex(authored.text),
                    parse,
                    loaded: loaded.has(authored.id),
                    status,
                },
                source: authored,
                parse,
                insertion: unit.id === root.id ? project?.insertion : undefined,
                generated: unit.id === root.id ? project?.generated : undefined,
            };
        });
    const { declarations, occurrences, visible } = sourceIndex(analyzed, checked);
    return freezeTree({
        document: input.document,
        configurationRevision: input.configurationRevision ?? 0,
        rootId: root.id,
        units: analyzed.map((entry) => entry.analyzed),
        diagnostics: structuredClone(diagnostics),
        omittedDiagnostics,
        declarations,
        occurrences,
        visible,
    });
}
