import { retainedTypeAliases } from './lowering/type-aliases.ts';
import {
    analyzeProgram,
    checkProgramTests,
    lowerCheckedProgram,
    type ModuleGraphOptions,
} from './modules.ts';
import type { SourceUnit } from './sources.ts';
import { decodeDeclarationIdentity } from './frontend/identity.ts';
import { reportingName } from './reporting.ts';
// The platform-neutral front end: this module and its imports must run in a browser.
export { parseSource } from './parse.ts';
export type { ParseReport, ParsedItem, Recovery } from './parse.ts';
import type { Diagnostic } from './diagnostics.ts';
import { CompileError } from './core/errors.ts';
import {
    analyze,
    analyzeUnit,
    backendError,
    settleRejection,
    type CheckedRejection,
    type CheckedTest,
} from './frontend/unit-check.ts';
import { resolvePolicy, unknownIntsError } from './frontend/policy.ts';
import { descriptionAt, type DocIndex } from './frontend/doc-comments.ts';
import type { CheckedInterface } from './frontend/check.ts';
import { importScheme } from './core/ir-scheme.ts';
import { lowerTypedProgram } from './typed-ir/lower-typed.ts';
import { printSemanticType } from './typed-ir/print-typed.ts';
import {
    isElaboration,
    type AnalysisDefinition,
    type DefinitionId,
    type Elaboration,
    type RecoveredDefinition,
} from './frontend/elaborated.ts';
import {
    buildEffectProvenance,
    buildThrowProvenance,
    type ThrowProvenanceGraph,
} from './throw-provenance.ts';
import type { TypedProgram } from './typed-ir/typed-ir.ts';
import { mapType, printSchemeSpans, printType, type Scheme, type Ty } from './frontend/types.ts';
import { declaredInts } from './frontend/mode.ts';

export type { CompileStage, Diagnostic, SourceLocation } from './diagnostics.ts';
export { CompileError } from './core/errors.ts';
export type { RecoveredDefinition } from './frontend/elaborated.ts';
// The checking helpers live in `unit-check.ts`, which neither this module nor the module
// layers import in a cycle; re-exported here so the public API is unchanged.
export {
    analyzeUnit,
    backendError,
    settleRejection,
    typeDiagnostic,
} from './frontend/unit-check.ts';
export { resolvePolicy } from './frontend/policy.ts';
export type { TypeErrorMode } from './frontend/policy.ts';
export type { CheckedRejection, CheckedTest, TestFailure } from './frontend/unit-check.ts';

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
 * The items are the root file's own; a module host's imports contribute none.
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
    const resolved = withPlatform(options, 'checking');
    if (hasProgramHost(resolved)) {
        const checked = analyzeProgram(programSource(source, resolved), resolved);
        // Only the root file's authored items are described; imported names are not items.
        return {
            program: lowerCheckedProgram(checked),
            ...describeSourceItems(source, checked.root, checked.graph.policy.linearTypes),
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
        if (typeof ints === 'object') throw unknownIntsError(source, ints.invalid);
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

/**
 * A module graph names a declared type by its canonical identity, `@<source>@Tree`. An item shows
 * the spelling a reader wrote, as a single file's checker does.
 */
const spelledNominals = (t: Ty): Ty =>
    mapType(t, (v) =>
        v.tag === 'con' && decodeDeclarationIdentity(v.name)
            ? { ...v, name: reportingName(v.name), args: v.args.map(spelledNominals) }
            : undefined,
    );
const spelledScheme = (scheme: Scheme): Scheme => ({
    ...scheme,
    body: spelledNominals(scheme.body),
});
const spelledText = (text: string) =>
    text.replace(/@[^@\s,()[\]{}|]+@[\w.%]+/g, (identity) => reportingName(identity));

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
                type: spelledText(printSemanticType(inferred.type, inferred.quantified)),
                loc,
            };
        // Only named declarations are documentable, so an entry expression never has one.
        const description = docs ? descriptionAt(docs, loc) : undefined;
        const written = iface.values.get(ast.name)?.scheme;
        const scheme = written && spelledScheme(written);
        const constant = ast.constant === true;
        let shown: Abbreviated;
        if (!scheme)
            shown = {
                type: spelledText(printSemanticType(inferred.type, inferred.quantified)),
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
    if (typeof ints === 'object') throw unknownIntsError(source, ints.invalid);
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
