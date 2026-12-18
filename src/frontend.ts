import { retainedTypeAliases } from './frontend/type-aliases.ts';
import {
    analyzeProgram,
    checkProgramTests,
    lowerCheckedProgram,
    type ModuleGraphOptions,
} from './modules.ts';
import { SourceRegistry, type SourceUnit } from './sources.ts';
import { unitIdentity, decodeDeclarationIdentity } from './frontend/identity.ts';
// The platform-neutral front end: this module and its imports must run in a browser.
import { parseSource } from './parse.ts';
import { descriptionAt, indexDocComments, type DocIndex } from './frontend/doc-comments.ts';
export { parseSource } from './parse.ts';
export type { ParseReport, ParsedItem, Recovery } from './parse.ts';
import {
    excerpt,
    locate,
    renderDiagnostic,
    renderSourceDiagnostic,
    shortForm,
    spanAt,
    type CompileStage,
    type Diagnostic,
    type SourceLocation,
} from './diagnostics.ts';
import { Failed } from './frontend/recovery.ts';
import { helpFor } from './frontend/help.ts';
import {
    isTypeDecl,
    type Decl,
    type FlatTopItem,
    type Linear,
    type RejectsItem,
    type TopItem,
    type HeaderItem,
    isHeader,
    type ImportItem,
} from './frontend/ast.ts';
import {
    Checker,
    type CheckedExpression,
    type CheckedInterface,
    type GroupDelta,
} from './frontend/check.ts';
import { buildItemGraph } from './frontend/item-graph.ts';
import { canonicalElaboration } from './frontend/canonical-elaboration.ts';
import { UnitItems, type ItemChecking } from './item-cache.ts';
import { PoisonedUse } from './frontend/infer.ts';
import {
    checkingOrder,
    hiddenFrom,
    outerScope,
    prepareFile,
    type Unit,
} from './frontend/dependencies.ts';
import type { Names, Scope, Expansion } from './frontend/impls.ts';
import { importScheme, lowerTypedProgram } from './typed-ir/lower-typed.ts';
import { printSemanticType } from './typed-ir/print-typed.ts';
import {
    isElaboration,
    type AnalysisDefinition,
    type DefinitionId,
    type Elaboration,
    type RecoveredDefinition,
    type TrappedExpression,
} from './frontend/elaborated.ts';
import {
    buildEffectProvenance,
    buildThrowProvenance,
    type ThrowProvenanceGraph,
} from './throw-provenance.ts';
import type { TypedProgram } from './typed-ir/typed-ir.ts';
import { BackendDiagnostic } from './backend/target.ts';
import { printSchemeSpans, printType, TypeDiagnostic, type Scheme } from './frontend/types.ts';
import {
    declaredInts,
    declaredMode,
    modes,
    policyFor,
    type Mode,
    type Policy,
} from './frontend/mode.ts';

export type { CompileStage, Diagnostic, SourceLocation } from './diagnostics.ts';
export type { RecoveredDefinition } from './frontend/elaborated.ts';
export type TypeErrorMode = 'strict' | 'defer';

/** Explicit source identity and loading services; omitting them preserves single-source APIs. */
export type SourceOptions = ModuleGraphOptions & {
    source?: Omit<SourceUnit, 'text'>;
    /**
     * The selected platform's compiler authority. Every source-compiling API takes one: the CLI
     * defaults it to the bundled platform and test helpers default it to the test platform.
     */
    platform?: import('./runtime-services.ts').ResolvedPlatformSelection;
};

/** The platform parameter of a source-compiling API, or a clear error when it is missing. */
export function requirePlatform(
    options: SourceOptions,
    what = 'checking',
): import('./runtime-services.ts').ResolvedPlatformSelection {
    const platform = options.platform ?? options.platformSelection;
    if (!platform)
        throw new CompileError(
            'usage',
            'missing-platform',
            `${what} requires a selected platform; pass \`platform\``,
        );
    return platform;
}

/** The options every module-graph/checker path sees, with the platform parameter resolved. */
export function withPlatform(
    options: SourceOptions,
    what?: string,
): SourceOptions & {
    platformSelection: import('./runtime-services.ts').ResolvedPlatformSelection;
} {
    const platform = requirePlatform(options, what);
    return { ...options, platformSelection: platform };
}
export const programSource = (text: string, options: SourceOptions): SourceUnit => ({
    id: options.source?.id ?? '<source>.lm',
    path: options.source?.path ?? '<source>.lm',
    text,
});
const hasProgramHost = (options: SourceOptions) =>
    !!(options.source || options.host || options.sourceRoot || options.ints);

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
        } = {},
    ) {
        super(message);
        this.name = 'CompileError';
        this.diagnostics = detail.diagnostics ?? [{ stage, code, message, related: [], help: [] }];
        this.source = detail.source;
        this.sources = detail.sources;
        this.omitted = detail.omitted ?? 0;
    }
    /** The error for `diagnostics`, which are about `source` and in its order. */
    static of(source: string, found: readonly Diagnostic[]): CompileError {
        const diagnostics = found.slice(0, mostErrors);
        if (found[mostErrors]?.code === 'diagnostic-limit') diagnostics.push(found[mostErrors]!);
        const first = diagnostics[0]!;
        return new CompileError(
            first.stage,
            first.code,
            first.message,
            first.primary && locate(source, first.primary.span.start),
            { diagnostics, source, omitted: found.length - diagnostics.length },
        );
    }
    /** Multi-source counterpart to `of`; every positioned mark must carry its source ID. */
    static inSources(sources: SourceRegistry, found: readonly Diagnostic[]): CompileError {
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
            { diagnostics, sources, omitted: found.length - diagnostics.length },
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
                ...this.diagnostics.map((d) => renderSourceDiagnostic(d, this.sources!, options)),
                ...this.more(),
            ].join('\n\n');
        if (this.source === undefined) return this.format(file);
        const shown = this.diagnostics.map((d) =>
            renderDiagnostic(d, this.source!, { file, ...options }),
        );
        return [...shown, ...this.more()].join('\n\n');
    }
}

/** A fault in the compiler, met while checking the item at `loc`. */
function internalDiagnostic(source: string, loc: number, error: unknown): Diagnostic {
    const { message, stack } = error as Error;
    const environment = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
    const span = spanAt(source, loc);
    return {
        stage: 'type',
        code: 'internal',
        message: `the compiler failed while checking this item. This is a bug in the compiler: ${message}`,
        ...(span ? { primary: { span } } : {}),
        related: [],
        help: [
            environment?.LAMINAR_DEBUG && stack
                ? stack
                : 'set `LAMINAR_DEBUG=1` to see where the compiler failed',
        ],
    };
}

/** What the checker found wrong, as it is reported. */
export function typeDiagnostic(source: string, error: TypeDiagnostic): Diagnostic {
    const span = spanAt(source, error.loc, error.end);
    // An item is better pointed at by what it is called than by its keyword alone.
    const named = /(fn|type|test|impl|const|derive)(\s+linear)?(\s+opaque)?\s+("[^"\n]*"|[\w']+)/y;
    named.lastIndex = span?.start ?? source.length;
    const item =
        span && /^(fn|type|test|impl|const|derive)$/.test(source.slice(span.start, span.end));
    const found = item ? named.exec(source) : null;
    if (span && found) span.end = span.start + found[0].length;
    return {
        stage: 'type',
        code: error.code,
        message: error.message,
        ...(span ? { primary: { span, ...(error.label ? { label: error.label } : {}) } } : {}),
        related: error.related.flatMap(({ loc, end, label, sourceId, hideSource }) => {
            const at = sourceId ? { start: loc, end: end ?? loc + 1 } : spanAt(source, loc, end);
            return at
                ? [
                      {
                          span: at,
                          label,
                          ...(sourceId ? { sourceId } : {}),
                          ...(hideSource ? { hideSource } : {}),
                      },
                  ]
                : [];
        }),
        help: error.help.length ? error.help : helpFor(error.code),
    };
}

/**
 * The mode a program is compiled in: the `// laminar: <mode>` pragma, else the requested mode,
 * else `pure`. A pragma that disagrees with the requested mode is an error, because the two
 * languages are never mixed.
 */
export function resolvePolicy(source: string, requested?: Mode): Policy {
    const declared = declaredMode(source);
    if (declared && typeof declared === 'object')
        throw new CompileError(
            'usage',
            'unknown-mode',
            `Unknown mode "${declared.invalid}"; expected ${modes.join(' or ')}`,
        );
    if (declared && requested && declared !== requested)
        throw new CompileError(
            'usage',
            'mode-mismatch',
            `The file declares ${declared} mode but ${requested} mode was requested`,
        );
    return policyFor(declared ?? requested ?? 'pure');
}

/** A test that checked, with the program that runs it alone. */
export type CheckedTest = {
    name: string;
    location: SourceLocation;
    source?: SourceUnit;
    sources?: SourceRegistry;
    /** The file's definitions, then the test's body as the entry. */
    program: TypedProgram;
};

/** Why a test or a `rejects` block failed. */
export type TestFailure = {
    source?: SourceUnit;
    code: string;
    message: string;
    /** Where it failed, when that is known. */
    location?: SourceLocation;
    /** The lines of source it is about, marked. */
    excerpt?: string[];
};
/** A `rejects` block, which is settled by checking it. */
export type CheckedRejection = {
    source?: SourceUnit;
    name: string;
    location: SourceLocation;
    failure?: TestFailure;
};

/** One case listed under an item's `[N Exceptions]` abbreviation. */
export type ThrownCase = {
    /** The row label. */
    name: string;
    /** The printed single-case type, e.g. `Panic(String)` or `Boom`. */
    type: string;
};

/** One top-level definition or expression, as the type checker inferred it. */
export type TopLevelItem = {
    /** The definition's name, or `entry` for the file's final expression. */
    name: string;
    kind: 'function' | 'constant' | 'entry';
    /** The `///` description attached to this item, when the source has one. */
    description?: string;
    /**
     * The inferred type, written as a diagnostic would write it. A closed row of thrown
     * errors is abbreviated to `[N Exceptions]`.
     */
    type: string;
    /** The offset of the item's first character in the source. */
    loc: number;
    /** Stable identity used to look the item up in the provenance graph. */
    id?: DefinitionId;
    /** The thrown cases, one per line, when the type's error row is closed. */
    throws?: ThrownCase[];
    /** The `[N Exceptions]` abbreviation's range in `type`, for a view to make clickable. */
    throwsSpan?: [number, number];
    /** The names of the effects a call may perform. */
    effects?: string[];
    /** The `[N Effects]` abbreviation's range in `type`. */
    effectsSpan?: [number, number];
};

/**
 * Parse and type check a source file, producing verified typed IR. Tests are left out, and so
 * are `rejects` blocks, which are parsed but not checked.
 */
export function checkSource(source: string, options: SourceOptions = {}): TypedProgram {
    return checkSourceWithItems(source, options).program;
}

/**
 * As {@link checkSource}, with a summary of each top-level item's inferred type and position.
 * Items are absent when a module host checks a whole program, whose interfaces span files.
 */
export function checkSourceWithItems(
    source: string,
    options: SourceOptions & {
        /** The file runtime reports name, for a caller that checks without a module host. */
        trapFile?: string;
    } = {},
): {
    program: TypedProgram;
    items: TopLevelItem[];
    throwProvenance: ThrowProvenanceGraph;
    /** The same kind of graph, with effect names as its cases. */
    effectProvenance: ThrowProvenanceGraph;
    diagnostics: readonly Diagnostic[];
} {
    const empty = { definitions: [] };
    const resolved = withPlatform(options, 'checking');
    if (hasProgramHost(resolved)) {
        const checked = analyzeProgram(programSource(source, resolved), resolved);
        return {
            program: lowerCheckedProgram(checked),
            items: [],
            throwProvenance: empty,
            effectProvenance: empty,
            diagnostics: checked.diagnostics,
        };
    }
    const checked = analyze(source, resolved);
    const {
        executable,
        runtimeAuthority,
        imports,
        nominalTypes,
        interface: iface,
        diagnostics,
    } = checked;

    if (diagnostics.length) options.onTypeErrors?.(CompileError.of(source, diagnostics));
    const trapFile = options.trapFile;
    const placed = !trapFile
        ? executable
        : executable.map((definition) =>
              isElaboration(definition)
                  ? {
                        ...definition,
                        ...(definition.traps
                            ? {
                                  traps: definition.traps.map((t) => ({
                                      ...t,
                                      trapPath: trapFile,
                                  })),
                              }
                            : {}),
                    }
                  : { ...definition, trapPath: trapFile },
          );
    try {
        const program = {
            ...lowerTypedProgram(placed, imports, nominalTypes, runtimeAuthority),
            typeAliases: retainedTypeAliases(iface),
        };
        const ints = declaredInts(source);
        if (typeof ints === 'object')
            throw new CompileError('usage', 'unknown-ints', `Unknown integer mode ${ints.invalid}`);
        const marks = resolvePolicy(source, options.mode).linearTypes;
        return {
            program: ints ? { ...program, ints } : program,
            ...describeSourceItems(source, checked, marks),
            diagnostics,
        };
    } catch (error) {
        throw backendError(error, source);
    }
}

/** Summarize the authored items in one checked file, excluding any appended link source. */
export function describeSourceItems(
    source: string,
    checked: ReturnType<typeof analyzeUnit>,
    marks: boolean,
) {
    const authored = (item: AnalysisDefinition) => item.source.loc < source.length;
    const input = {
        source,
        elaborations: checked.elaborations.filter(authored),
        values: checked.interface.values,
    };
    return {
        items: topLevelItems(
            checked.executable.filter(authored),
            checked.interface,
            marks,
            checked.docs,
        ),
        throwProvenance: buildThrowProvenance({ ...input, sightings: checked.throwSightings }),
        effectProvenance: buildEffectProvenance({ ...input, sightings: checked.effectSightings }),
    };
}

/** The checker's own schemes print names, rows and bounds; the entry has only a semantic type. */
function topLevelItems(
    definitions: readonly AnalysisDefinition[],
    iface: CheckedInterface,
    marks: boolean,
    docs?: DocIndex,
): TopLevelItem[] {
    // A trapped expression has no type to describe.
    const typed = definitions.filter(
        (definition): definition is Elaboration | RecoveredDefinition =>
            isElaboration(definition) || definition.kind === 'recovery',
    );
    return typed.map((elaboration) => {
        const ast = elaboration.source;
        const inferred =
            'kind' in elaboration && elaboration.kind === 'recovery'
                ? importScheme(elaboration.id, elaboration.scheme)
                : elaboration.signature;
        const loc = ast.loc;
        if (ast.type !== 'fn' || !ast.name)
            return {
                name: 'entry',
                kind: 'entry',
                type: printSemanticType(inferred.type, inferred.quantified),
                loc,
            };
        // Only named declarations are documentable, so an entry expression never has one.
        const description = docs ? descriptionAt(docs, loc) : undefined;
        const scheme = iface.values.get(ast.name)?.scheme;
        const constant = ast.constant === true;
        let shown: Abbreviated;
        if (!scheme)
            shown = {
                type: printSemanticType(inferred.type, inferred.quantified),
                throws: [],
            };
        else if (
            constant &&
            scheme.body.tag === 'fn' &&
            !scheme.body.throws &&
            scheme.body.args.length === 0 &&
            scheme.body.result.tag === 'plain'
        )
            // A constant is checked as a function of no arguments; its value is what it names.
            shown = {
                type: printType(scheme.body.result.value, scheme, marks),
                throws: [],
            };
        else shown = abbreviate(scheme, marks);
        return {
            name: decodeDeclarationIdentity(ast.name)?.path.join('.') ?? ast.name,
            kind: constant ? 'constant' : 'function',
            type: shown.type,
            loc,
            id: elaboration.id,
            ...(description !== undefined ? { description } : {}),
            ...(shown.throws.length ? { throws: shown.throws } : {}),
            ...(shown.throwsSpan ? { throwsSpan: shown.throwsSpan } : {}),
            ...(shown.effects ? { effects: shown.effects } : {}),
            ...(shown.effectsSpan ? { effectsSpan: shown.effectsSpan } : {}),
        };
    });
}

type Abbreviated = {
    type: string;
    throws: ThrownCase[];
    throwsSpan?: [number, number];
    effects?: string[];
    effectsSpan?: [number, number];
};

const counted = (count: number, what: string) => `[${count} ${what}${count === 1 ? '' : 's'}]`;

/**
 * A printed type with its own arrow's closed row of thrown errors and its effect names
 * abbreviated. Both are also returned, so a view can list them when one is opened.
 */
function abbreviate(scheme: Scheme, marks: boolean): Abbreviated {
    const printed = printSchemeSpans(scheme, marks);
    const body = scheme.body;
    const result: Abbreviated = { type: printed.type, throws: [] };
    /** How far what is already replaced has moved what follows it. */
    let moved = 0;
    const replace = ([start, end]: [number, number], label: string, rest = '') => {
        const at = start + moved;
        result.type = result.type.slice(0, at) + label + rest + result.type.slice(end + moved);
        moved += label.length + rest.length - (end - start);
        return [at, at + label.length] as [number, number];
    };
    // The errors are written before the effects.
    if (printed.throws && body.tag === 'fn' && body.throws?.tag === 'record' && !body.throws.rest) {
        // Print each case on its own: the scheme's bounds belong to the whole type, not one case.
        result.throws = body.throws.fields.map((field) => ({
            name: field.name,
            type: printType(
                { tag: 'union', row: { tag: 'record', fields: [field] } },
                undefined,
                marks,
            ).slice(1, -1),
        }));
        result.throwsSpan = replace(printed.throws, counted(result.throws.length, 'Exception'));
    }
    if (printed.effects) {
        const { span, terms } = printed.effects;
        const names = terms.filter((term) => !term.startsWith('...'));
        if (names.length) {
            result.effects = names;
            // Effect variables are not abbreviated.
            const variables = terms.filter((term) => term.startsWith('...'));
            result.effectsSpan = replace(
                span,
                counted(names.length, 'Effect'),
                variables.map((v) => `, !${v.slice(3)}`).join(''),
            );
        }
    }
    return result;
}

/**
 * Check a source file, build one program for each of its tests, and settle each of its
 * `rejects` blocks. The results are in the order of the file.
 */
export function checkTests(
    source: string,
    options: SourceOptions & { dependencies?: boolean } = {},
): (CheckedTest | CheckedRejection)[] {
    const resolved = withPlatform(options, 'test checking');
    if (hasProgramHost(resolved))
        return checkProgramTests(programSource(source, resolved), resolved);
    const { tests, diagnostics, runtimeAuthority } = analyze(source, resolved);
    if (diagnostics.length) options.onTypeErrors?.(CompileError.of(source, diagnostics));
    const ints = declaredInts(source);
    if (typeof ints === 'object')
        throw new CompileError('usage', 'unknown-ints', `Unknown integer mode ${ints.invalid}`);
    return tests.map((test) => {
        if ('rejects' in test)
            return settleRejection(
                source,
                test.rejects,
                test.checker,
                test.outer,
                test.scope,
                test.transform,
            );
        const { name, location, elaborations, imports, nominalTypes } = test;
        try {
            const program = lowerTypedProgram(
                elaborations,
                imports,
                nominalTypes,
                runtimeAuthority,
            );
            return { name, location, program: ints ? { ...program, ints } : program };
        } catch (error) {
            throw backendError(error, source);
        }
    });
}

/** Check a block's items on a copy of the checker that has the file's definitions. */
export function settleRejection(
    source: string,
    block: RejectsItem,
    checker: Checker,
    outer: Names,
    scope?: Scope,
    transform?: (expanded: Expansion) => Expansion,
): CheckedRejection {
    const location = locate(source, block.loc),
        name = `rejects ${block.code} (line ${location.line})`;
    const fail = (
        code: string,
        message: string,
        at = location,
        marked?: Diagnostic,
    ): CheckedRejection => ({
        name,
        location,
        failure: {
            code,
            message,
            location: at,
            ...(marked ? { excerpt: excerpt(source, marked) } : {}),
        },
    });
    const spellings = new Map<string, string>();
    for (const [name, identity] of [...(scope?.types ?? []), ...(scope?.values ?? [])])
        if (!spellings.has(identity)) spellings.set(identity, name);
    const show = (message: string) =>
        message.replace(
            /@[^@\s]+@[A-Za-z0-9_%'.-]+/g,
            (identity) =>
                spellings.get(identity) ??
                decodeDeclarationIdentity(identity)?.path.join('.') ??
                identity,
        );
    /** Do `work`, and say what it was refused for, if it was. */
    const refusal = (work: () => void): TypeDiagnostic | CheckedRejection | undefined => {
        try {
            work();
        } catch (error) {
            // Anything else is a fault in the compiler, which no block expects.
            if (!(error instanceof TypeDiagnostic))
                return fail('internal', (error as Error).message);
            return error;
        }
        return undefined;
    };
    const said = (error: TypeDiagnostic) => {
        error.message = show(error.message);
        error.related.forEach((mark) => {
            mark.label = show(mark.label);
        });
        error.help = error.help.map(show);
        return {
            at: error.loc < 0 ? location : locate(source, error.loc),
            diagnostic: typeDiagnostic(source, error),
            found: `${error.code}: ${error.message}`,
        };
    };
    const early = (error: TypeDiagnostic): CheckedRejection => {
        const { at, diagnostic, found } = said(error);
        return fail(
            'early-rejection',
            `Only the last item may be refused, but an earlier one was\n${found}`,
            at,
            diagnostic,
        );
    };
    const expected = (error: TypeDiagnostic): CheckedRejection => {
        const { at, diagnostic, found } = said(error);
        if (error.code !== block.code)
            return fail(
                'wrong-code',
                `Expected ${block.code}, but the checker said\n${found}`,
                at,
                diagnostic,
            );
        if (block.message !== undefined && !error.message.includes(block.message))
            return fail(
                'wrong-message',
                `Expected a message with "${block.message}", but the checker said\n${found}`,
                at,
                diagnostic,
            );
        return { name, location };
    };

    // The block has a graph of its own. A signature is one item with the function after it,
    // so the last logical item is the last one, whatever it is. An `impl` is one item as
    // written, however many it expands to, so any of those may be what is refused.
    const prepared = prepareFile(block.items, outer, scope, transform);
    checker.noteNames(prepared.names);
    const last = block.items.length - 1;
    const earlier = prepared.errors.find((e) => e.source < last);
    if (earlier) return early(earlier.error);
    // A signature that nothing implements is found at what interrupts it, or at the end.
    const interrupting = prepared.items.find(
        ({ item, pending }) => pending && (item.type === 'decl' || isTypeDecl(item)),
    );
    const orphan = interrupting?.pending ?? prepared.orphan;
    if (orphan) {
        const at = interrupting ? prepared.sources[interrupting.index]! : last;
        if (at < last) return early(orphaned(orphan));
    }
    /** What the rules of an `impl` refuse in the last item, before anything is checked. */
    const broken =
        prepared.errors[0]?.error ?? (orphan === undefined ? undefined : orphaned(orphan));

    const units = checkingOrder(prepared);
    const isFinal = (unit: Unit) => unit.indices.some((index) => prepared.sources[index] === last);
    /** What cannot be checked unless the last item's groups have been. */
    const after = new Set<number>(units.filter(isFinal).flatMap((unit) => unit.indices));
    const dependents = new Set<Unit>();
    // What uses something that a refusal left out depends on the last item too.
    const failed = new Failed();
    prepared.errors.forEach((e) => failed.lose(e.lost));
    for (const unit of units) {
        if (isFinal(unit)) continue;
        const members = unitItems(unit);
        const lost = members.some((m) => failed.usedBy(m.item, m.signature));
        if (lost) members.forEach((m) => failed.add(m.item));
        if (lost || unit.needs.some((index) => after.has(index))) {
            dependents.add(unit);
            unit.indices.forEach((index) => after.add(index));
        }
    }
    // Everything else has to check, what the last item needs first among it.
    for (const unit of units) {
        if (isFinal(unit) || dependents.has(unit)) continue;
        const refused = refusal(() => checkUnit(checker, unit));
        if (refused) return refused instanceof TypeDiagnostic ? early(refused) : refused;
    }
    if (broken) return expected(broken);
    // An `impl` can have a group that needs a dependent of another of its groups.
    const required = new Set<number>(units.filter(isFinal).flatMap((unit) => unit.needs));
    for (const unit of [...units].reverse())
        if (dependents.has(unit) && unit.indices.some((index) => required.has(index)))
            unit.needs.forEach((index) => required.add(index));
    const needed = (unit: Unit) =>
        isFinal(unit) || unit.indices.some((index) => required.has(index));
    for (const unit of [...units.filter(needed), ...units.filter((u) => !needed(u))]) {
        if (!isFinal(unit) && !dependents.has(unit)) continue;
        const refused = refusal(() => checkUnit(checker, unit));
        if (refused)
            return refused instanceof TypeDiagnostic
                ? isFinal(unit)
                    ? expected(refused)
                    : early(refused)
                : refused;
    }
    return fail('accepted', `Every item was accepted; expected the last to be ${block.code}`);
}

/** The items a step checks, each with its signature if it has one. */
const unitItems = (unit: Unit): { item: FlatTopItem; signature?: Decl }[] =>
    unit.kind === 'types'
        ? unit.types.map((t) => ({ item: t.item }))
        : unit.kind === 'functions'
          ? unit.functions.map((f) => ({ item: f.item, signature: f.declaration }))
          : [{ item: unit.entry.item, signature: unit.entry.pending }];

const orphaned = (declaration: Decl) =>
    new TypeDiagnostic('orphan-declaration', declaration.loc, 'Declaration has no implementation');

/**
 * Check one step of a program, and make what it declares visible to the steps after it.
 * Returns the elaboration of each of its items that has one. `keep` is given what the step
 * changed in the checker, once it has checked, if it changed anything a cache could restore.
 */
function checkUnit(
    checker: Checker,
    unit: Unit,
    keep?: (delta: GroupDelta) => void,
): [number, Elaboration][] {
    if (unit.kind === 'types') {
        const delta = checker.addTypes(unit.types.map((t) => t.item));
        // What was declared is the checker's own, so a copy is what is kept.
        keep?.(structuredClone(delta));
        return [];
    }
    if (unit.kind === 'functions') {
        if (unit.functions.some((f) => f.item.hosted)) {
            if (!unit.functions.every((f) => f.item.hosted && f.declaration))
                throw new TypeDiagnostic(
                    'platform/hosted-group',
                    unit.functions[0]!.item.loc,
                    'Hosted declarations cannot have recursive bodies',
                );
            for (const f of unit.functions) checker.declareHosted(f.item, f.declaration!);
            return [];
        }
        const members = checker.checkGroup(
            unit.functions.map((f) => ({ ast: f.item, declaration: f.declaration })),
        );
        checker.publishGroup(members);
        keep?.(checker.functionsDelta(members));
        return members.map((member, i) => [unit.indices[i]!, member.elaboration]);
    }
    const item = unit.entry.item as Linear;
    const checked = checker.check(item, unit.entry.pending);
    keep?.(checker.expressionDelta(checked));
    return [[unit.entry.index, checked.elaboration]];
}

/** Explicit, synchronous boundary for a future coordinator. It never resolves or loads a file.
 * Interfaces contain already-resolved bindings; choosing public paths belongs to the module layer.
 */
export function analyzeUnit(
    source: SourceUnit,
    options: {
        sources: SourceRegistry;
        policy: Policy;
        serviceBindings?: import('./runtime-services.ts').CompilerServiceBindings;
        platformSelection?: import('./runtime-services.ts').ResolvedPlatformSelection;
        effectAliases?: ReadonlyMap<string, string>;
        platformSelected?: boolean;
        unitId?: string;
        interfaces?: readonly CheckedInterface[];
        outer?: Names;
        scope?: Scope;
        transform?: (expanded: Expansion) => Expansion;
        rejectionScope?: Scope;
        rejectionTransform?: (expanded: Expansion) => Expansion;
        items?: readonly Exclude<TopItem, ImportItem | HeaderItem>[];
        typeErrors?: TypeErrorMode;
        poisoned?: ReadonlyMap<string, Diagnostic>;
        /** Imported type identities that publish a schema, with their `schema` member identity. */
        schemaImports?: ReadonlyMap<string, string>;
        /** The unit's documentation index, for descriptions in generated schemas. */
        docs?: DocIndex;
        /** Check the unit group by group against a cache of earlier checks. */
        itemChecking?: ItemChecking;
    },
) {
    options.sources.add(source);
    try {
        const result = analyze(source.text, {
            policy: options.policy,
            serviceBindings: options.serviceBindings,
            platformSelection: options.platformSelection,
            effectAliases: options.effectAliases,
            platformSelected: options.platformSelected,
            unitId: options.unitId ?? unitIdentity(source.id),
            interfaces: options.interfaces,
            outer: options.outer,
            scope: options.scope,
            transform: options.transform,
            rejectionScope: options.rejectionScope,
            rejectionTransform: options.rejectionTransform,
            items: options.items,
            typeErrors: options.typeErrors,
            poisoned: options.poisoned,
            schemaImports: options.schemaImports,
            docs: options.docs,
            itemChecking: options.itemChecking,
        });
        const units = options.itemChecking?.cache.units;
        const qualify = (e: Elaboration): Elaboration => {
            const result: Elaboration = {
                ...e,
                sourceId: source.id,
                ...(e.traps
                    ? {
                          traps: e.traps.map((t) => ({
                              ...t,
                              trapPath: source.path,
                              diagnostic: place(t.diagnostic),
                          })),
                      }
                    : {}),
            };
            // The same definition, said to be in this file: the unit cache's key stands for both.
            units?.derive(e, result);
            return result;
        };
        // A cause that came with an import already says which file it is in.
        const place = (d: Diagnostic): Diagnostic => ({
            ...d,
            ...(d.primary
                ? {
                      primary: {
                          ...d.primary,
                          sourceId: d.primary.sourceId ?? source.id,
                      },
                  }
                : {}),
            related: d.related.map((r) => ({
                ...r,
                sourceId: r.sourceId ?? source.id,
            })),
        });
        const qualifyRecovery = <R extends RecoveredDefinition | TrappedExpression>(
            recovered: R,
        ): R => ({
            ...recovered,
            sourceId: source.id,
            sourcePath: source.path,
            diagnostic: place(recovered.diagnostic),
        });
        const qualifyDefinition = (definition: AnalysisDefinition) =>
            isElaboration(definition) ? qualify(definition) : qualifyRecovery(definition);
        return {
            ...result,
            executable: result.executable.map(qualifyDefinition),
            recoveries: result.recoveries.map(qualifyRecovery),
            diagnostics: result.diagnostics.map(place),
            poisoned: new Map([...result.poisoned].map(([name, d]) => [name, place(d)])),
            elaborations: result.elaborations.map(qualify),
            tests: result.tests.map((test) =>
                'rejects' in test
                    ? test
                    : { ...test, elaborations: test.elaborations.map(qualifyDefinition) },
            ),
        };
    } catch (error) {
        if (error instanceof TypeDiagnostic)
            error = CompileError.of(source.text, [typeDiagnostic(source.text, error)]);
        if (!(error instanceof CompileError)) throw error;
        throw CompileError.inSources(
            options.sources,
            error.diagnostics.map((d) => ({
                ...d,
                ...(d.primary ? { primary: { ...d.primary, sourceId: source.id } } : {}),
                related: d.related.map((r) => ({
                    ...r,
                    sourceId: r.sourceId ?? source.id,
                })),
            })),
        );
    }
}

function analyze(
    source: string,
    options: {
        mode?: Mode;
        policy?: Policy;
        serviceBindings?: import('./runtime-services.ts').CompilerServiceBindings;
        platformSelection?: import('./runtime-services.ts').ResolvedPlatformSelection;
        effectAliases?: ReadonlyMap<string, string>;
        platformSelected?: boolean;
        unitId?: string;
        interfaces?: readonly CheckedInterface[];
        outer?: Names;
        scope?: Scope;
        transform?: (expanded: Expansion) => Expansion;
        rejectionScope?: Scope;
        rejectionTransform?: (expanded: Expansion) => Expansion;
        items?: readonly Exclude<TopItem, ImportItem | HeaderItem>[];
        typeErrors?: TypeErrorMode;
        /** Imported names that could not be defined, with why. */
        poisoned?: ReadonlyMap<string, Diagnostic>;
        /** Imported type identities that publish a schema, with their `schema` member identity. */
        schemaImports?: ReadonlyMap<string, string>;
        /** The file's documentation index, for descriptions in generated schemas. */
        docs?: DocIndex;
        itemChecking?: ItemChecking;
    },
) {
    const policy = options.policy ?? resolvePolicy(source, options.mode);
    let items = options.items;
    let docs = options.docs;
    if (!items) {
        const report = parseSource(source);
        if (report.diagnostics.length || !report.complete)
            throw CompileError.of(source, report.diagnostics);
        docs = docs ?? indexDocComments(source, report);
        const parsed = report.items.map((parsed) => {
            if (parsed.kind !== 'valid') throw new Error('invalid item passed the parse gate');
            return parsed.value;
        });
        const findHosted = (
            items: readonly TopItem[],
        ): { loc: number; effectDeclaration?: true } | undefined => {
            for (const item of items) {
                if (item.type === 'decl' && item.hosted) return item;
                if (item.type === 'type-alias' && item.effectDeclaration) return item;
                if (item.type === 'impl') {
                    const found = findHosted(item.items);
                    if (found) return found;
                }
            }
        };
        const unauthorized = findHosted(parsed);
        if (unauthorized)
            throw CompileError.of(source, [
                {
                    stage: 'usage',
                    code: unauthorized.effectDeclaration
                        ? 'platform/unauthorized-effect'
                        : 'platform/unauthorized-hosted',
                    message:
                        'Effect and hosted declarations require selected platform package authority',
                    primary: { span: { start: unauthorized.loc, end: unauthorized.loc + 1 } },
                    related: [],
                    help: [],
                },
            ]);
        const imported = parsed.find((item) => item.type === 'import' || isHeader(item));
        if (imported)
            throw CompileError.of(source, [
                {
                    stage: 'usage',
                    code: 'import-loader-required',
                    message: 'Imports require an explicit module host',
                    primary: { span: { start: imported.loc, end: imported.loc + 6 } },
                    related: [],
                    help: [],
                },
            ]);
        items = parsed.filter(
            (item): item is Exclude<TopItem, ImportItem | HeaderItem> =>
                item.type !== 'import' && !isHeader(item),
        );
    }
    const defer = options.typeErrors === 'defer';
    const checker = new Checker(
        undefined,
        options.unitId,
        policy,
        options.serviceBindings,
        options.platformSelection,
        defer,
        options.effectAliases,
        options.platformSelected,
    );
    for (const checked of options.interfaces ?? []) checker.importInterface(checked);
    const prepared = prepareFile(
        items,
        options.outer,
        options.scope,
        options.transform,
        options.schemaImports,
        options.schemaImports !== undefined,
        docs,
    );
    // A mistake in one item is no reason to say nothing about the others.
    const problems: Diagnostic[] = [],
        failed = new Failed();
    const unitId = options.unitId ?? 'unit';
    /** Set by a failure that has no executable recovery. */
    let blocking = false;
    checker.noteNames(prepared.names);
    for (const [name, cause] of options.poisoned ?? [])
        failed.lose({ values: [name], types: [name] }, cause);
    /** Report `error`; the result is what recoveries carry, unless this was no type error. */
    const reportProblem = (error: unknown, loc: number): Diagnostic => {
        if (
            !(error instanceof TypeDiagnostic) ||
            (error instanceof TypeDiagnostic &&
                (error.code.startsWith('platform/') || error.code === 'unknown-effect'))
        )
            blocking = true;
        const diagnostic =
            error instanceof TypeDiagnostic
                ? typeDiagnostic(source, error)
                : internalDiagnostic(source, loc, error);
        problems.push(diagnostic);
        return diagnostic;
    };
    /** Expressions that were left out before checking, each with where it belongs. */
    const dropped: { order: number; item: FlatTopItem; cause: Diagnostic }[] = [];
    for (const { error, lost, source: written, dropped: item } of prepared.errors) {
        const cause = reportProblem(error, error.loc);
        failed.lose(lost, cause);
        if (!item) continue;
        const next = prepared.sources.findIndex((at) => at > written);
        dropped.push({
            order: (next < 0 ? prepared.sources.length : next) - 0.5,
            item,
            cause,
        });
    }
    /** By the position of the item, whatever order they are checked in. */
    const checked = new Map<number, AnalysisDefinition>();
    /**
     * Go on without what `item` defines, though not without its signature if that holds: a
     * signed definition becomes one that traps with `cause`, and any other is poisoned.
     */
    const abandon = (
        index: number,
        item: FlatTopItem,
        signature: Decl | undefined,
        cause: Diagnostic,
    ) => {
        if (
            item.type === 'fn' &&
            item.name !== undefined &&
            signature?.name.text === item.name &&
            !failed.usedBy({ ...item, body: unitBody(item.loc) }, signature)
        )
            try {
                const recovered = checker.recoverSignature(item, signature);
                checked.set(index, {
                    kind: 'recovery',
                    id: recovered.id,
                    source: recovered.item,
                    declaration: recovered.declaration,
                    scheme: recovered.scheme,
                    diagnostic: cause,
                });
                return;
            } catch (error) {
                if (!(error instanceof TypeDiagnostic)) throw error;
            }
        failed.add(item, cause);
    };
    const poisonedNames = () =>
        new Map(
            [...failed.values].flatMap(([name, { cause }]) =>
                cause ? [[name, cause] as const] : [],
            ),
        );
    /** What stops `attempt` first, unless that is a use of a poisoned value. */
    const ownMistake = (attempt: () => unknown) => {
        try {
            checker.recovering({ regions: new Map(), poisoned: poisonedNames() }, attempt);
        } catch (error) {
            if (error instanceof TypeDiagnostic && !(error instanceof PoisonedUse)) return error;
        }
        return undefined;
    };
    /**
     * Check again with the expression that failed replaced by a trap, and so on for what
     * fails next, until `attempt` succeeds. Nothing a failed attempt did survives it. A new
     * failure around an expression already replaced widens it, keeping the first cause; one
     * elsewhere is a mistake of its own. Undefined, with nothing reported, if no expression
     * can be replaced to give a result that `accept` takes.
     */
    const salvage = <T>(
        first: TypeDiagnostic,
        attempt: () => T,
        accept: (result: T) => boolean = () => true,
    ): T | undefined => {
        const regions = new Map<string, Diagnostic>(),
            /** What each region is inside of, to tell a wider one from a separate one. */
            enclosing = new Map<string, readonly string[]>(),
            found: Diagnostic[] = [];
        const poisoned = poisonedNames();
        const run = () => checker.recovering({ regions, poisoned }, attempt);
        let error = first;
        // A retry holds results to their signature as it goes, which can find the mistake at
        // the arm that has it instead of at one that disagrees with it.
        try {
            run();
            return undefined;
        } catch (again) {
            if (!(again instanceof TypeDiagnostic)) throw again;
            if (again.site) error = again;
        }
        /** A mistake found away from any expression says more as it was first reported. */
        let original: TypeDiagnostic | undefined = first.site ? undefined : first;
        for (;;) {
            const chain = error.regions ?? [];
            const at = chain.findIndex((id) => !regions.has(id));
            if (at < 0) return undefined;
            const target = chain[at]!;
            const inside = [...enclosing].filter(([, around]) => around.includes(target));
            let cause: Diagnostic;
            if (error instanceof PoisonedUse) cause = error.origin;
            else if (inside.length) cause = regions.get(inside[0]![0])!;
            else if (error.dead && regions.size) cause = [...regions.values()][0]!;
            else {
                cause = typeDiagnostic(source, original ?? error);
                found.push(cause);
            }
            original = undefined;
            for (const [id] of inside) {
                regions.delete(id);
                enclosing.delete(id);
            }
            regions.set(target, cause);
            enclosing.set(target, chain.slice(at + 1));
            try {
                const result = run();
                if (!accept(result)) return undefined;
                problems.push(...found);
                return result;
            } catch (next) {
                if (!(next instanceof TypeDiagnostic)) throw next;
                error = next;
            }
        }
    };
    /**
     * Whether a definition without a signature has an interface that its valid code gave
     * it. One with traps must not return what nothing says the type of: a caller could
     * take that for anything.
     */
    const sound = ({ elaboration }: CheckedExpression, signed: boolean): boolean => {
        if (signed || !elaboration.traps) return true;
        const type = elaboration.signature.type;
        if (type.tag !== 'fn') return false;
        /** The variables of types in `value`; without `rows`, none that stands for a row. */
        const variables = (value: unknown, rows: boolean, into = new Set<string>()) => {
            if (!value || typeof value !== 'object') return into;
            const node = value as { tag?: string; id?: string };
            if (node.tag === 'variable') into.add(node.id!);
            for (const [key, child] of Object.entries(value))
                if (rows || !['row', 'rest', 'needs', 'throws', 'replaceability'].includes(key))
                    variables(child, rows, into);
            return into;
        };
        const given = variables(type.args, true);
        return [...variables(type.result, false)].every((v) => given.has(v));
    };
    const units = checkingOrder(prepared);
    /**
     * A name defined twice means neither definition. The later ones are reported here and
     * never checked; the first is checked for its errors alone.
     */
    const ambiguous = new Map<number, Diagnostic>(),
        repeated = new Set<number>();
    if (defer) {
        const first = new Map<string, { index: number; loc: number }>();
        for (const node of [...prepared.functions.values()].sort((a, b) => a.index - b.index)) {
            const loc = (node.item as { loc: number }).loc;
            const earlier = first.get(node.name);
            if (!earlier) {
                first.set(node.name, { index: node.index, loc });
                continue;
            }
            const error = new TypeDiagnostic(
                'duplicate-definition',
                loc,
                `Definition ${node.name} already exists`,
            );
            error.related.push({
                loc: earlier.loc,
                label: 'it is first defined here',
            });
            ambiguous.set(earlier.index, reportProblem(error, loc));
            repeated.add(node.index);
        }
    }
    /** Replace a group that failed to check with signed implementations, where it has them. */
    const recoverUnit = (unit: Unit & { kind: 'functions' }, error: TypeDiagnostic) => {
        let results: ReturnType<Checker['recoverGroup']> | undefined;
        if (unit.functions.every((member) => member.declaration))
            try {
                results = checker.recoverGroup(
                    unit.functions.map((member) => ({
                        ast: member.item,
                        declaration: member.declaration,
                    })),
                    error,
                );
            } catch (invalid) {
                // An invalid interface leaves its member to be poisoned below.
                if (!(invalid instanceof TypeDiagnostic)) {
                    reportProblem(invalid, unit.functions[0]!.item.loc);
                    return;
                }
            }
        if (!results) {
            const cause = reportProblem(error, unit.functions[0]!.item.loc);
            unit.functions.forEach((member, i) =>
                abandon(unit.indices[i]!, member.item, member.declaration, cause),
            );
            return;
        }
        // One report for each distinct mistake, the one that stopped the group among them.
        const reported = new Map<string, Diagnostic>();
        const report = (found: TypeDiagnostic) => {
            const diagnostic = typeDiagnostic(source, found);
            const key = JSON.stringify([diagnostic.code, diagnostic.primary?.span]);
            if (!reported.has(key)) reported.set(key, diagnostic);
            return reported.get(key)!;
        };
        report(error);
        results.forEach((result, i) => {
            const index = unit.indices[i]!;
            if ('checked' in result) checked.set(index, result.checked.elaboration);
            else
                checked.set(index, {
                    kind: 'recovery',
                    id: result.recovered.id,
                    source: result.recovered.item,
                    declaration: result.recovered.declaration,
                    scheme: result.recovered.scheme,
                    diagnostic: report(result.error),
                });
        });
        problems.push(...reported.values());
    };
    /**
     * A type that holds a poisoned one is poisoned too, even if it checked: an ambiguous
     * name can fail after the types that mention it have been published.
     */
    const poisonHolders = () => {
        for (let size = -1; size !== failed.types.size;) {
            size = failed.types.size;
            for (const unit of units) {
                if (unit.kind !== 'types') continue;
                const found = unit.types
                    .map((t) => failed.usedBy(t.item))
                    .find((poison) => poison !== undefined);
                if (found) unit.types.forEach((t) => failed.add(t.item, found.cause));
            }
        }
    };
    let typesDone = false;
    // A file with a mistake in an `impl` is not checked item by item: its items are not what
    // they were written as.
    const cached =
        options.itemChecking && !prepared.errors.length
            ? new UnitItems(options.itemChecking, buildItemGraph(prepared))
            : undefined;
    if (cached && cached.graph.groups.length !== units.length)
        throw new Error('The item graph and the checking order disagree');
    // Types and functions first, so that everything after may use any of them.
    for (const [position, unit] of units.entries()) {
        if (unit.kind === 'use') continue;
        cached?.begin(position);
        if (unit.kind === 'functions' && !typesDone) {
            typesDone = true;
            if (defer) poisonHolders();
        }
        if (unit.indices.some((index) => repeated.has(index))) continue;
        const members: { item: FlatTopItem; signature?: Decl }[] =
            unit.kind === 'types'
                ? unit.types.map((t) => ({ item: t.item }))
                : unit.functions.map((f) => ({
                      item: f.item,
                      signature: f.declaration,
                  }));
        const abandonAll = (cause: Diagnostic) =>
            members.forEach((m, i) => abandon(unit.indices[i]!, m.item, m.signature, cause));
        // A group that fails defines none of its members.
        const poisoned = members
            .map((m) => failed.usedBy(m.item, m.signature))
            .find((found) => found !== undefined);
        const twice = unit.indices.map((index) => ambiguous.get(index)).find((d) => d);
        if (twice && !poisoned && unit.kind === 'functions')
            try {
                checker.fork(unitId).checkGroup(
                    unit.functions.map((f) => ({
                        ast: f.item,
                        declaration: f.declaration,
                    })),
                );
            } catch (error) {
                reportProblem(error, (members[0]!.item as { loc: number }).loc);
            }
        if (twice)
            unit.indices.forEach((index, i) => {
                if (ambiguous.has(index)) failed.add(members[i]!.item, ambiguous.get(index));
            });
        // Deferring, a use of a poisoned value is found inside the body, and only it traps.
        // A type has no values to replace, so what mentions one is left out whole.
        const unusable =
            poisoned &&
            (!defer ||
                unit.kind !== 'functions' ||
                members.some((m) => failed.typeUsedBy(m.item, m.signature)));
        // Only strict checking of a `rejects` block records no cause.
        if (unusable || twice) {
            abandonAll(poisoned?.cause ?? twice!);
            continue;
        }
        try {
            // A group that something it uses could not define is not looked up: it is not
            // checked as it is written. A hosted declaration has no body to save checking.
            const cacheable =
                !poisoned &&
                !(unit.kind === 'functions' && unit.functions.some((f) => f.item.hosted));
            const restored = cacheable ? cached?.restore(position, checker) : undefined;
            if (restored)
                for (const [index, definition] of restored) checked.set(index, definition);
            else {
                let delta: GroupDelta | undefined;
                const made = checkUnit(checker, unit, (changed) => (delta = changed));
                // Checked for a cache, an elaboration says only what its definition does.
                const results = cached
                    ? made.map(([index, elaboration]): [number, Elaboration] => [
                          index,
                          canonicalElaboration(elaboration),
                      ])
                    : made;
                for (const [index, elaboration] of results) checked.set(index, elaboration);
                // Getting here means no diagnostic: a group that has one throws, or is recovered.
                if (delta && cacheable) cached?.store(position, delta, results);
            }
        } catch (error) {
            // Only a failed group is recovered, so a valid one checks exactly as in strict mode.
            if (defer && unit.kind === 'functions' && error instanceof TypeDiagnostic) {
                let salvaged: CheckedExpression[] | undefined;
                try {
                    salvaged = salvage(
                        error,
                        () =>
                            checker.checkGroup(
                                unit.functions.map((f) => ({
                                    ast: f.item,
                                    declaration: f.declaration,
                                })),
                            ),
                        (group) => group.every((m, i) => sound(m, !!members[i]!.signature)),
                    );
                } catch (internal) {
                    reportProblem(internal, (members[0]!.item as { loc: number }).loc);
                    continue;
                }
                if (salvaged) {
                    checker.publishGroup(salvaged);
                    salvaged.forEach((m, i) => checked.set(unit.indices[i]!, m.elaboration));
                } else if (poisoned) {
                    // Valid members cannot be checked against a name that has no value.
                    const own = ownMistake(() => checkUnit(checker, unit));
                    abandonAll(
                        own
                            ? reportProblem(own, (members[0]!.item as { loc: number }).loc)
                            : poisoned.cause!,
                    );
                } else recoverUnit(unit, error);
            } else abandonAll(reportProblem(error, (members[0]!.item as { loc: number }).loc));
        }
    }
    if (!typesDone && defer) poisonHolders();
    const inOrder = () =>
        [...checked].sort(([a], [b]) => a - b).map(([, elaboration]) => elaboration);
    const definitions = inOrder();
    const tests: (
        | (Omit<CheckedTest, 'program'> & {
              elaborations: AnalysisDefinition[];
              imports: Checker['imports'];
              nominalTypes: Checker['nominalTypes'];
          })
        | {
              rejects: RejectsItem;
              checker: Checker;
              outer: Names;
              scope?: Scope;
              transform?: (expanded: Expansion) => Expansion;
          }
    )[] = [];
    const names = new Map<string, number>();
    /** The whole of an expression or test is the recovery region of what is wrong in it. */
    const trap = (order: number, item: FlatTopItem, cause: Diagnostic) => {
        const loc = (item as { loc: number }).loc;
        const trapped: TrappedExpression = {
            kind: 'trapped',
            id: `${unitId}/trapped/${loc}`,
            source: { type: 'tuple', items: [], loc },
            diagnostic: cause,
        };
        if (item.type === 'test')
            tests.push({
                name: item.name,
                location: locate(source, loc),
                elaborations: [...definitions, trapped],
                imports: checker.imports,
                nominalTypes: checker.nominalTypes,
            });
        else checked.set(order, trapped);
    };
    if (defer) for (const { order, item, cause } of dropped) trap(order, item, cause);
    /** What each test restored from the cache reports, which is the same for all of them. */
    let shared: { imports: Checker['imports']; nominalTypes: Checker['nominalTypes'] } | undefined;
    for (const { item, pending, index } of prepared.items) {
        if (item.type === 'rejects') {
            const hidden = hiddenFrom(
                prepared,
                index,
                prepareFile(
                    item.items,
                    options.outer,
                    options.rejectionScope,
                    options.rejectionTransform,
                ),
            );
            tests.push({
                rejects: item,
                checker: checker.fork(`${options.unitId ?? 'unit'}/rejects/${item.loc}`, hidden, {
                    allowEntryThrows: false,
                }),
                outer: outerScope(
                    {
                        types: new Map([...(options.outer?.types ?? []), ...prepared.names.types]),
                        values: new Map([
                            ...(options.outer?.values ?? []),
                            ...prepared.names.values,
                        ]),
                        members: new Map([
                            ...(options.outer?.members ?? []),
                            ...prepared.names.members,
                        ]),
                        constants: new Set([
                            ...(options.outer?.constants ?? []),
                            ...prepared.names.constants,
                        ]),
                    },
                    hidden,
                ),
                scope: options.rejectionScope,
                transform: options.rejectionTransform,
            });
            continue;
        }
        if (!prepared.uses.has(index)) continue;
        const poisoned = failed.usedBy(item, pending);
        const position = units.findIndex((u) => u.kind === 'use' && u.entry.index === index);
        if (!poisoned) cached?.begin(position);
        const reusable = !!cached && !poisoned;
        if (poisoned && (!defer || failed.typeUsedBy(item, pending))) {
            if (defer) trap(index, item, poisoned.cause!);
            continue;
        }
        try {
            if (item.type === 'test') {
                if (pending) throw orphaned(pending);
                const first = names.get(item.name);
                if (first !== undefined) {
                    const error = new TypeDiagnostic(
                        'duplicate-test',
                        item.loc,
                        `There is already a test named "${item.name}"`,
                    );
                    error.related.push({ loc: first, label: 'the first one is here' });
                    throw error;
                }
                names.set(item.name, item.loc);
                const restored = reusable
                    ? cached?.restore(position, checker, { kind: 'test', loc: item.loc })
                    : undefined;
                if (restored) {
                    // Every test is checked on a copy of the same checker.
                    shared ??= {
                        imports: checker.fork(`${unitId}/test`).imports,
                        nominalTypes: checker.nominalTypes,
                    };
                    tests.push({
                        name: item.name,
                        location: locate(source, item.loc),
                        elaborations: [...definitions, restored[0]![1]],
                        ...shared,
                    });
                    continue;
                }
                let result: ReturnType<Checker['checkTest']> | undefined;
                let clean = true;
                try {
                    result = checker.checkTest(item);
                } catch (error) {
                    if (!defer || !(error instanceof TypeDiagnostic)) throw error;
                    clean = false;
                    result = salvage(error, () => checker.checkTest(item));
                    if (!result) throw error;
                }
                const { checked: test, imports } = result;
                const elaboration = cached
                    ? canonicalElaboration(test.elaboration)
                    : test.elaboration;
                if (clean && reusable)
                    cached?.store(position, { kind: 'test' }, [[index, elaboration]]);
                tests.push({
                    name: item.name,
                    location: locate(source, item.loc),
                    elaborations: [...definitions, elaboration],
                    imports,
                    nominalTypes: checker.nominalTypes,
                });
                continue;
            }
            const unit = units[position]!;
            const restored = reusable
                ? cached?.restore(position, checker, { kind: 'expression', loc: item.loc })
                : undefined;
            if (restored) {
                for (const [at, definition] of restored) checked.set(at, definition);
                continue;
            }
            let results: [number, Elaboration][] | undefined;
            let delta: GroupDelta | undefined;
            let clean = true;
            try {
                results = checkUnit(checker, unit, (changed) => (delta = changed));
            } catch (error) {
                if (!defer || !(error instanceof TypeDiagnostic)) throw error;
                clean = false;
                results = salvage(error, () => checkUnit(checker, unit));
                if (!results) throw error;
            }
            if (cached)
                results = results.map(([at, elaboration]) => [
                    at,
                    canonicalElaboration(elaboration),
                ]);
            for (const [at, elaboration] of results) checked.set(at, elaboration);
            if (clean && reusable && delta) cached?.store(position, delta, results);
        } catch (error) {
            if (error instanceof PoisonedUse) {
                trap(index, item, error.origin);
                continue;
            }
            const cause = reportProblem(error, (item as { loc: number }).loc);
            if (defer && error instanceof TypeDiagnostic) trap(index, item, cause);
        }
    }
    // Items are not checked in the order they are written.
    const at = (d: Diagnostic) => d.primary?.span.start ?? 0;
    const diagnostics = problems.sort((a, b) => at(a) - at(b));
    if (diagnostics.some((d) => d.code.startsWith('platform/') || d.code === 'unknown-effect'))
        blocking = true;
    if (diagnostics.length && (!defer || blocking)) throw CompileError.of(source, diagnostics);
    // A test that was left out before checking was trapped first, out of order.
    if (dropped.length) {
        const line = (test: (typeof tests)[number]) =>
            'rejects' in test ? locate(source, test.rejects.loc).line : test.location.line;
        tests.sort((a, b) => line(a) - line(b));
    }
    // Checked for a cache, every elaboration of the unit says only what its definition does,
    // whether it was restored or not.
    const settle = (definition: AnalysisDefinition): AnalysisDefinition =>
        cached && isElaboration(definition) ? canonicalElaboration(definition) : definition;
    const executable = inOrder().map(settle);
    if (cached)
        for (const test of tests)
            if (!('rejects' in test)) test.elaborations = test.elaborations.map(settle);
    return {
        executable,
        runtimeAuthority: checker.platformSelection?.authority,
        elaborations: executable.filter(isElaboration),
        recoveries: executable.filter(
            (definition): definition is RecoveredDefinition | TrappedExpression =>
                !isElaboration(definition),
        ),
        poisoned: new Map(
            [...failed.types, ...failed.values].flatMap(([name, { cause }]) =>
                cause ? [[name, cause] as const] : [],
            ),
        ),
        diagnostics,
        tests,
        imports: checker.imports,
        hostedDeclarations: checker.hostedImports,
        nominalTypes: checker.nominalTypes,
        interface: checker.checkedInterface,
        throwSightings: checker.throwSightingsSnapshot,
        effectSightings: checker.effectSightingsSnapshot,
        names: prepared.names,
        docs,
        ...(prepared.schemaShapes ? { schemaShapes: prepared.schemaShapes } : {}),
        /** What each definition publishes, by `refId`, when the file was checked group by group. */
        published: cached?.publishedInterfaces(),
    };
}

const unitBody = (loc: number): Linear => ({ type: 'tuple', items: [], loc });

/** Map a backend diagnostic to its source position through the typed IR origin table. */
export function backendError(
    error: unknown,
    source: string | SourceRegistry,
    program?: TypedProgram,
): CompileError {
    if (error instanceof CompileError) return error;
    if (!(error instanceof BackendDiagnostic))
        return new CompileError('backend', 'internal', (error as Error).message);
    const origin = error.node
        ? program?.units.flatMap((u) => u.origins).find((o) => o.id === error.node)
        : undefined;
    const text =
        typeof source === 'string'
            ? source
            : origin?.sourceId === undefined
              ? undefined
              : source.get(origin.sourceId).text;
    const span =
        origin?.loc === undefined || text === undefined ? undefined : spanAt(text, origin.loc);
    const diagnostics: Diagnostic[] = [
        {
            stage: 'backend',
            code: error.code,
            message: error.message,
            ...(span
                ? {
                      primary: {
                          span,
                          ...(origin?.sourceId ? { sourceId: origin.sourceId } : {}),
                      },
                  }
                : {}),
            related: [],
            help: [],
        },
    ];
    return typeof source === 'string'
        ? CompileError.of(source, diagnostics)
        : CompileError.inSources(source, diagnostics);
}
