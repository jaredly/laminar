// Compiler failures shared across every layer: the front end's `CompileError` and a backend's
// `BackendDiagnostic`. Only foundational modules (`diagnostics`, `sources`) are imported here.
import {
    locate,
    renderDiagnostic,
    renderSourceDiagnostic,
    shortForm,
    type CompileStage,
    type Diagnostic,
    type SourceLocation,
} from '../diagnostics.ts';
import type { SourceRegistry } from '../sources.ts';
import type { SourceOriginMap } from '../source-origin.ts';

/** The most errors one run reports. */
const mostErrors = 20;

/** Every compiler failure, with its stage, stable code and (when known) source position. */
export class CompileError extends Error {
    /** Everything that is wrong, in the order of the source. The first is this error. */
    readonly diagnostics: readonly Diagnostic[];
    /** The source they are about, when there is one to show. */
    readonly source?: string;
    /** How many more were found than are kept. */
    readonly omitted: number;
    readonly sources?: SourceRegistry;
    /** Origins of composed source text, when a presentation boundary may remap diagnostics. */
    readonly sourceOrigins?: SourceOriginMap;
    constructor(
        readonly stage: CompileStage,
        readonly code: string,
        message: string,
        readonly location?: SourceLocation,
        detail: {
            diagnostics?: readonly Diagnostic[];
            source?: string;
            sources?: SourceRegistry;
            omitted?: number;
            sourceOrigins?: SourceOriginMap;
            /** The error this one reports, such as a compiler fault or a `BackendDiagnostic`. */
            cause?: unknown;
        } = {},
    ) {
        super(message, detail.cause === undefined ? undefined : { cause: detail.cause });
        this.name = 'CompileError';
        this.diagnostics = detail.diagnostics ?? [{ stage, code, message, related: [], help: [] }];
        this.source = detail.source;
        this.sources = detail.sources;
        this.omitted = detail.omitted ?? 0;
        this.sourceOrigins = detail.sourceOrigins;
    }
    /** The error for `diagnostics`, which are about `source` and in its order. */
    static of(source: string, found: readonly Diagnostic[], cause?: unknown): CompileError {
        const diagnostics = found.slice(0, mostErrors);
        if (found[mostErrors]?.code === 'diagnostic-limit') diagnostics.push(found[mostErrors]!);
        const first = diagnostics[0]!;
        return new CompileError(
            first.stage,
            first.code,
            first.message,
            first.primary && locate(source, first.primary.span.start),
            { diagnostics, source, omitted: found.length - diagnostics.length, cause },
        );
    }
    /** Multi-source counterpart to `of`; every positioned mark must carry its source ID. */
    static inSources(
        sources: SourceRegistry,
        found: readonly Diagnostic[],
        /** Diagnostics already dropped from `found` by an earlier, narrower report. */
        alreadyOmitted = 0,
        cause?: unknown,
    ): CompileError {
        const diagnostics = found.slice(0, mostErrors);
        if (found[mostErrors]?.code === 'diagnostic-limit') diagnostics.push(found[mostErrors]!);
        const first = diagnostics[0]!;
        const primary = first.primary;
        const source =
            primary?.sourceId === undefined ? undefined : sources.get(primary.sourceId).text;
        return new CompileError(
            first.stage,
            first.code,
            first.message,
            primary && source !== undefined ? locate(source, primary.span.start) : undefined,
            {
                diagnostics,
                sources,
                omitted: found.length - diagnostics.length + alreadyOmitted,
                cause,
            },
        );
    }
    /**
     * `file:line:column: stage error [code]: message`, as compilers conventionally report,
     * with a line for each error.
     */
    format(file = '<source>'): string {
        if (this.sources)
            return [
                ...this.diagnostics.map((d) => {
                    const source =
                        d.primary?.sourceId === undefined
                            ? undefined
                            : this.sources!.get(d.primary.sourceId);
                    return shortForm(
                        d,
                        source?.path ?? file,
                        source && d.primary ? locate(source.text, d.primary.span.start) : undefined,
                    );
                }),
                ...this.more(),
            ].join('\n');
        if (this.diagnostics.length < 2 || this.source === undefined)
            return shortForm(this, file, this.location);
        const lines = this.diagnostics.map((d) =>
            shortForm(d, file, d.primary && locate(this.source!, d.primary.span.start)),
        );
        return [...lines, ...this.more()].join('\n');
    }
    private more(): string[] {
        const { omitted } = this;
        return omitted ? [`...and ${omitted} more error${omitted === 1 ? '' : 's'}`] : [];
    }
    /** The message with the source it is about, for a person to read. */
    render(file = '<source>', options: { color?: boolean } = {}): string {
        if (this.sources)
            return [
                ...this.diagnostics.map((d) =>
                    renderSourceDiagnostic(d, this.sources!, { file, ...options }),
                ),
                ...this.more(),
            ].join('\n\n');
        if (this.source === undefined) return this.format(file);
        const shown = this.diagnostics.map((d) =>
            renderDiagnostic(d, this.source!, { file, ...options }),
        );
        return [...shown, ...this.more()].join('\n\n');
    }
}

export class BackendDiagnostic extends Error {
    /** Other places that explain it, as origins of the program's units. */
    related?: { node: string; label: string }[];
    constructor(
        public code: string,
        message: string,
        public node?: string,
        public source?: { file: string; span: { start: number; end: number } },
    ) {
        super(message);
        this.name = 'BackendDiagnostic';
    }
}
