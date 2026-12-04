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
    type ImportItem,
} from './frontend/ast.ts';
import { Checker, type CheckedInterface } from './frontend/check.ts';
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
import type {
    AnalysisDefinition,
    DefinitionId,
    Elaboration,
    RecoveredDefinition,
} from './frontend/elaborated.ts';
import { buildThrowProvenance, type ThrowProvenanceGraph } from './throw-provenance.ts';
import type { TypedProgram } from './typed-ir/typed-ir.ts';
import { BackendDiagnostic } from './backend/target.ts';
import { printScheme, printType, TypeDiagnostic, type Scheme } from './frontend/types.ts';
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
export type SourceOptions = ModuleGraphOptions & { source?: Omit<SourceUnit, 'text'> };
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
    options: SourceOptions = {},
): {
    program: TypedProgram;
    items: TopLevelItem[];
    throwProvenance: ThrowProvenanceGraph;
    diagnostics: readonly Diagnostic[];
} {
    const empty = { definitions: [] };
    if (hasProgramHost(options)) {
        const checked = analyzeProgram(programSource(source, options), options);
        return {
            program: lowerCheckedProgram(checked),
            items: [],
            throwProvenance: empty,
            diagnostics: checked.diagnostics,
        };
    }
    const {
        executable,
        elaborations,
        imports,
        nominalTypes,
        interface: iface,
        throwSightings,
        diagnostics,
    } = analyze(source, options);
    try {
        const program = {
            ...lowerTypedProgram(executable, imports, nominalTypes),
            typeAliases: retainedTypeAliases(iface),
        };
        const ints = declaredInts(source);
        if (typeof ints === 'object')
            throw new CompileError('usage', 'unknown-ints', `Unknown integer mode ${ints.invalid}`);
        const marks = resolvePolicy(source, options.mode).linearTypes;
        return {
            program: ints ? { ...program, ints } : program,
            items: topLevelItems(executable, iface, marks),
            diagnostics,
            throwProvenance: buildThrowProvenance({
                source,
                elaborations,
                values: iface.values,
                sightings: throwSightings,
            }),
        };
    } catch (error) {
        throw backendError(error, source);
    }
}

/** The checker's own schemes print names, rows and bounds; the entry has only a semantic type. */
function topLevelItems(
    definitions: readonly AnalysisDefinition[],
    iface: CheckedInterface,
    marks: boolean,
): TopLevelItem[] {
    return definitions.map((elaboration) => {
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
        const scheme = iface.values.get(ast.name)?.scheme;
        const constant = ast.constant === true;
        let shown: { type: string; throws: ThrownCase[]; throwsSpan?: [number, number] };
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
            shown = { type: printType(scheme.body.result.value, scheme, marks), throws: [] };
        else shown = abbreviateThrows(scheme, marks);
        return {
            name: ast.name,
            kind: constant ? 'constant' : 'function',
            type: shown.type,
            loc,
            id: elaboration.id,
            ...(shown.throws.length ? { throws: shown.throws } : {}),
            ...(shown.throwsSpan ? { throwsSpan: shown.throwsSpan } : {}),
        };
    });
}

/**
 * A printed type with its closed row of thrown errors abbreviated. The cases are also
 * returned, so a view can list them when the abbreviation is opened.
 */
function abbreviateThrows(
    scheme: Scheme,
    marks: boolean,
): { type: string; throws: ThrownCase[]; throwsSpan?: [number, number] } {
    const type = printScheme(scheme, marks);
    const body = scheme.body;
    if (body.tag !== 'fn' || body.throws?.tag !== 'record' || body.throws.rest) {
        return { type, throws: [] };
    }
    const fields = body.throws.fields;
    const arrow = topLevelArrow(type);
    const list = arrow && lastBracket(type, arrow.start, arrow.end);
    if (!fields.length || !list) return { type, throws: [] };
    // Print each case on its own: the scheme's bounds belong to the whole type, not one case.
    const thrown = fields.map((field) => ({
        name: field.name,
        type: printType(
            { tag: 'union', row: { tag: 'record', fields: [field] } },
            undefined,
            marks,
        ).slice(1, -1),
    }));
    const label = `[${thrown.length} Exception${thrown.length === 1 ? '' : 's'}]`;
    return {
        type: type.slice(0, list.start) + label + type.slice(list.end),
        throws: thrown,
        throwsSpan: [list.start, list.start + label.length],
    };
}

/** The range of the top-level `={`…`}>` token of a printed function type. */
function topLevelArrow(type: string): { start: number; end: number } | undefined {
    let at = 0;
    for (const prefix of ['once ', 'linear ']) if (type.startsWith(prefix)) at = prefix.length;
    if (type[at] !== '(') return undefined;
    at = closing(type, at, '(', ')') + 1;
    if (at <= 0) return undefined;
    while (type[at] === ' ') at++;
    if (type[at] !== '=' || type[at + 1] !== '{') return undefined;
    const close = closing(type, at + 1, '{', '}');
    return close < 0 || type[close + 1] !== '>' ? undefined : { start: at, end: close + 2 };
}

/** The index of the bracket that closes the one at `start`, or -1. */
function closing(text: string, start: number, open: string, close: string): number {
    let depth = 0;
    for (let at = start; at < text.length; at++) {
        if (text[at] === open) depth++;
        else if (text[at] === close && --depth === 0) return at;
    }
    return -1;
}

/** The last top-level `[...]` in the arrow at `start`–`end`: the printed row of errors. */
function lastBracket(
    text: string,
    start: number,
    end: number,
): { start: number; end: number } | undefined {
    // `end - 2` is the arrow's `}`, so the row, when there is one, ends just before it.
    if (text[end - 3] !== ']') return undefined;
    let depth = 0;
    for (let at = end - 3; at > start + 1; at--) {
        if (text[at] === ']') depth++;
        else if (text[at] === '[' && --depth === 0) return { start: at, end: end - 2 };
    }
    return undefined;
}

/**
 * Check a source file, build one program for each of its tests, and settle each of its
 * `rejects` blocks. The results are in the order of the file.
 */
export function checkTests(
    source: string,
    options: SourceOptions & { dependencies?: boolean } = {},
): (CheckedTest | CheckedRejection)[] {
    if (hasProgramHost(options)) return checkProgramTests(programSource(source, options), options);
    const { tests } = analyze(source, options);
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
            const program = lowerTypedProgram(elaborations, imports, nominalTypes);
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
 * Returns the elaboration of each of its items that has one.
 */
function checkUnit(checker: Checker, unit: Unit): [number, Elaboration][] {
    if (unit.kind === 'types') {
        checker.addTypes(unit.types.map((t) => t.item));
        return [];
    }
    if (unit.kind === 'functions') {
        const members = checker.checkGroup(
            unit.functions.map((f) => ({ ast: f.item, declaration: f.declaration })),
        );
        checker.publishGroup(members);
        return members.map((member, i) => [unit.indices[i]!, member.elaboration]);
    }
    const item = unit.entry.item as Linear;
    return [[unit.entry.index, checker.check(item, unit.entry.pending).elaboration]];
}

/** Explicit, synchronous boundary for a future coordinator. It never resolves or loads a file.
 * Interfaces contain already-resolved bindings; choosing public paths belongs to the module layer.
 */
export function analyzeUnit(
    source: SourceUnit,
    options: {
        sources: SourceRegistry;
        policy: Policy;
        unitId?: string;
        interfaces?: readonly CheckedInterface[];
        outer?: Names;
        scope?: Scope;
        transform?: (expanded: Expansion) => Expansion;
        rejectionScope?: Scope;
        rejectionTransform?: (expanded: Expansion) => Expansion;
        items?: readonly Exclude<TopItem, ImportItem>[];
        typeErrors?: TypeErrorMode;
    },
) {
    options.sources.add(source);
    try {
        const result = analyze(source.text, {
            policy: options.policy,
            unitId: options.unitId ?? unitIdentity(source.id),
            interfaces: options.interfaces,
            outer: options.outer,
            scope: options.scope,
            transform: options.transform,
            rejectionScope: options.rejectionScope,
            rejectionTransform: options.rejectionTransform,
            items: options.items,
            typeErrors: options.typeErrors,
        });
        const qualify = (e: Elaboration): Elaboration => ({ ...e, sourceId: source.id });
        const qualifyRecovery = (recovered: RecoveredDefinition): RecoveredDefinition => ({
            ...recovered,
            sourceId: source.id,
            sourcePath: source.path,
            diagnostic: {
                ...recovered.diagnostic,
                primary: recovered.diagnostic.primary && {
                    ...recovered.diagnostic.primary,
                    sourceId: source.id,
                },
                related: recovered.diagnostic.related.map((r) => ({
                    ...r,
                    sourceId: r.sourceId ?? source.id,
                })),
            },
        });
        return {
            ...result,
            executable: result.executable.map((definition) =>
                'kind' in definition && definition.kind === 'recovery'
                    ? qualifyRecovery(definition)
                    : qualify(definition),
            ),
            recoveries: result.recoveries.map(qualifyRecovery),
            diagnostics: result.diagnostics.map((d) => ({
                ...d,
                ...(d.primary ? { primary: { ...d.primary, sourceId: source.id } } : {}),
                related: d.related.map((r) => ({ ...r, sourceId: r.sourceId ?? source.id })),
            })),
            elaborations: result.elaborations.map(qualify),
            tests: result.tests.map((test) =>
                'rejects' in test
                    ? test
                    : {
                          ...test,
                          elaborations: test.elaborations.map((definition) =>
                              'kind' in definition && definition.kind === 'recovery'
                                  ? qualifyRecovery(definition)
                                  : qualify(definition),
                          ),
                      },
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
                related: d.related.map((r) => ({ ...r, sourceId: r.sourceId ?? source.id })),
            })),
        );
    }
}

function analyze(
    source: string,
    options: {
        mode?: Mode;
        policy?: Policy;
        unitId?: string;
        interfaces?: readonly CheckedInterface[];
        outer?: Names;
        scope?: Scope;
        transform?: (expanded: Expansion) => Expansion;
        rejectionScope?: Scope;
        rejectionTransform?: (expanded: Expansion) => Expansion;
        items?: readonly Exclude<TopItem, ImportItem>[];
        typeErrors?: TypeErrorMode;
    },
) {
    const policy = options.policy ?? resolvePolicy(source, options.mode);
    let items = options.items;
    if (!items) {
        const report = parseSource(source);
        if (report.diagnostics.length || !report.complete)
            throw CompileError.of(source, report.diagnostics);
        const parsed = report.items.map((parsed) => {
            if (parsed.kind !== 'valid') throw new Error('invalid item passed the parse gate');
            return parsed.value;
        });
        const imported = parsed.find((item) => item.type === 'import');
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
            (item): item is Exclude<TopItem, ImportItem> => item.type !== 'import',
        );
    }
    const checker = new Checker(undefined, options.unitId, policy);
    for (const checked of options.interfaces ?? []) checker.importInterface(checked);
    const prepared = prepareFile(items, options.outer, options.scope, options.transform);
    // A mistake in one item is no reason to say nothing about the others.
    const problems: Diagnostic[] = [],
        failed = new Failed();
    let blocking = prepared.errors.length > 0;
    checker.noteNames(prepared.names);
    for (const { error, lost } of prepared.errors) {
        problems.push(typeDiagnostic(source, error));
        failed.lose(lost);
    }
    const reportProblem = (error: unknown, loc: number) =>
        problems.push(
            error instanceof TypeDiagnostic
                ? typeDiagnostic(source, error)
                : internalDiagnostic(source, loc, error),
        );
    /** Go on without what `item` defines, though not without its signature if that holds. */
    const abandon = (item: FlatTopItem, signature: Decl | undefined) => {
        if (
            item.type === 'fn' &&
            item.name !== undefined &&
            signature?.name.text === item.name &&
            !failed.usedBy({ ...item, body: unitBody(item.loc) }, signature)
        )
            try {
                checker.recoverSignature(item, signature);
                return;
            } catch (error) {
                if (!(error instanceof TypeDiagnostic)) throw error;
            }
        failed.add(item);
    };
    /** By the position of the item, whatever order they are checked in. */
    const checked = new Map<number, AnalysisDefinition>();
    const units = checkingOrder(prepared);
    /**
     * Replace a group that failed to check with signed implementations. False means it has
     * no executable recovery, and the failure blocks emission.
     */
    const recoverUnit = (unit: Unit & { kind: 'functions' }, cause: TypeDiagnostic): boolean => {
        if (options.typeErrors !== 'defer' || !unit.functions.every((member) => member.declaration))
            return false;
        let results: ReturnType<Checker['recoverGroup']>;
        try {
            results = checker.recoverGroup(
                unit.functions.map((member) => ({
                    ast: member.item,
                    declaration: member.declaration,
                })),
                cause,
            );
        } catch (error) {
            // An invalid interface: the ordinary path reports the original cause.
            if (error instanceof TypeDiagnostic) return false;
            reportProblem(error, unit.functions[0]!.item.loc);
            return false;
        }
        // One report for each distinct mistake, the one that stopped the group among them.
        const reported = new Map<string, Diagnostic>();
        const report = (error: TypeDiagnostic) => {
            const diagnostic = typeDiagnostic(source, error);
            const key = JSON.stringify([diagnostic.code, diagnostic.primary?.span]);
            if (!reported.has(key)) reported.set(key, diagnostic);
            return reported.get(key)!;
        };
        report(cause);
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
        return true;
    };
    // Types and functions first, so that everything after may use any of them.
    for (const unit of units) {
        if (unit.kind === 'use') continue;
        const members: { item: FlatTopItem; signature?: Decl }[] =
            unit.kind === 'types'
                ? unit.types.map((t) => ({ item: t.item }))
                : unit.functions.map((f) => ({ item: f.item, signature: f.declaration }));
        // A group that fails defines none of its members.
        if (members.some((m) => failed.usedBy(m.item, m.signature))) {
            members.forEach((m) => abandon(m.item, m.signature));
            continue;
        }
        try {
            for (const [index, elaboration] of checkUnit(checker, unit))
                checked.set(index, elaboration);
        } catch (error) {
            // Only a failed group is recovered, so a valid one checks exactly as in strict mode.
            if (
                unit.kind === 'functions' &&
                error instanceof TypeDiagnostic &&
                recoverUnit(unit, error)
            )
                continue;
            blocking = true;
            reportProblem(error, (members[0]!.item as { loc: number }).loc);
            members.forEach((m) => abandon(m.item, m.signature));
        }
    }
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
                checker: checker.fork(`${options.unitId ?? 'unit'}/rejects/${item.loc}`, hidden),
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
        if (failed.usedBy(item, pending)) continue;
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
                const { checked: test, imports } = checker.checkTest(item);
                tests.push({
                    name: item.name,
                    location: locate(source, item.loc),
                    elaborations: [...definitions, test.elaboration],
                    imports,
                    nominalTypes: checker.nominalTypes,
                });
                continue;
            }
            const unit = units.find((u) => u.kind === 'use' && u.entry.index === index)!;
            for (const [at, elaboration] of checkUnit(checker, unit)) checked.set(at, elaboration);
        } catch (error) {
            blocking = true;
            reportProblem(error, (item as { loc: number }).loc);
        }
    }
    // Items are not checked in the order they are written.
    const at = (d: Diagnostic) => d.primary?.span.start ?? 0;
    const diagnostics = problems.sort((a, b) => at(a) - at(b));
    if (diagnostics.length && (options.typeErrors !== 'defer' || blocking))
        throw CompileError.of(source, diagnostics);
    const executable = inOrder();
    return {
        executable,
        elaborations: executable.filter(
            (definition): definition is Elaboration =>
                !('kind' in definition) || definition.kind !== 'recovery',
        ),
        recoveries: executable.filter(
            (definition): definition is RecoveredDefinition =>
                'kind' in definition && definition.kind === 'recovery',
        ),
        diagnostics,
        tests,
        imports: checker.imports,
        nominalTypes: checker.nominalTypes,
        interface: checker.checkedInterface,
        throwSightings: checker.throwSightingsSnapshot,
        names: prepared.names,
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
                ? { primary: { span, ...(origin?.sourceId ? { sourceId: origin.sourceId } : {}) } }
                : {}),
            related: [],
            help: [],
        },
    ];
    return typeof source === 'string'
        ? CompileError.of(source, diagnostics)
        : CompileError.inSources(source, diagnostics);
}
