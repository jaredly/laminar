import { EFFECT_INTERFACE_VERSION } from './effects.ts';
import { retainedTypeAliases } from './lowering/type-aliases.ts';
// File scopes and linking, without filesystem access. Metadata is carried separately from
// source-visible names: a dependency's private implementation never enters an importer scope.
import { analyzeUnit, backendError, settleRejection } from './frontend/unit-check.ts';
import { CompileError } from './core/errors.ts';
import { loadModuleGraph, type ModuleUnit } from './module-graph.ts';
import type { SplitOptions } from './check-options.ts';
import type { SourceUnit } from './sources.ts';
import type { Diagnostic } from './diagnostics.ts';
import type { ModuleInterface, UnitBindings } from './module-interface.ts';
import {
    addInterface,
    mergeImports,
    type KnownMetadata,
    type ProgramMetadata,
} from './module-check/metadata.ts';
import { poisonRefused, resolveImports, type ImportScope } from './module-check/imports.ts';
import {
    publishInterface,
    unitBindings,
    unitScope,
    type UnitScope,
} from './module-check/publish.ts';
import { UnitNames, type WrittenNames } from './module-check/names.ts';
import { checkPublished, knownTypes, leakScope, settleExports } from './module-check/exports.ts';
import {
    displayNames,
    importChains,
    nameDefinition,
    reporter,
    type Reporter,
} from './module-check/report.ts';
import {
    declarationIdentity,
    decodeDeclarationIdentity,
    decodeDefinitionIdentity,
    unitIdentity,
} from './frontend/identity.ts';
import {
    bundledMemberInterface,
    bundledMembers,
    shapeLibrary,
    structuralCompare,
    type BundledLibraryMembers,
} from './bundled-members.ts';
import { importScheme } from './core/ir-scheme.ts';
import { lowerTypedProgram, lowerTypedUnit } from './typed-ir/lower-typed.ts';
import { finalizeConstants } from './finalize-constants.ts';
import type { TypedProgram } from './typed-ir/typed-ir.ts';
import { walkerModuleId } from './frontend/walker-library.ts';
import { resolveMethodEvidence, type Relower } from './specialize/method-evidence.ts';
import { settleSends } from './specialize/held-sends.ts';
import { constantPool, type ConstantPool } from './constants.ts';
import {
    isElaboration,
    type AnalysisDefinition,
    type MethodEvidence,
    type SemanticType,
} from './frontend/elaborated.ts';
import type { IRScheme } from './typed-ir/typed-ir.ts';
import type { ItemChecking } from './frontend/item-graph.ts';
import type { LoweringMemo, OptimizationMemo } from './cache-types.ts';
import { CheckKeyer } from './frontend/check-keyer.ts';
import { isUnrecoverable } from './frontend/policy.ts';

type UnitAnalysis = ReturnType<typeof analyzeUnit>;
type Graph = ReturnType<typeof loadModuleGraph>;

/**
 * What checking a graph produces, and the one input to everything after it: lowering, test
 * lowering, and the item and provenance summary of the root unit.
 */
export type CheckedProgram = {
    runtimeAuthority: UnitAnalysis['runtimeAuthority'];
    diagnostics: Diagnostic[];
    graph: Graph;
    interfaces: Map<ModuleUnit, ModuleInterface>;
    analyses: Map<ModuleUnit, UnitAnalysis>;
    bindings: Map<ModuleUnit, UnitBindings>;
    rootBindings: UnitBindings;
    rootScope: UnitScope;
    scopes: ReadonlyMap<ModuleUnit, UnitScope>;
    elaborations: AnalysisDefinition[];
    /** Lowered units to reuse and keep when lowering this program, from the host's cache. */
    lowering: LoweringMemo | undefined;
    /** The memo optimizing and emitting this program may use, from the host's cache. */
    optimization: OptimizationMemo | undefined;
    imports: IRScheme[];
    hostedDeclarations: UnitAnalysis['hostedDeclarations'];
    /** The root unit's analysis, from which its items and provenance are described. */
    root: UnitAnalysis;
};

/**
 * What checking a graph has found so far. Only `addSupplied` and `addOutcome` change it, once for
 * each unit.
 */
type ProgramState = {
    readonly graph: Graph;
    readonly split: SplitOptions;
    readonly defer: boolean;
    readonly editor: boolean;
    readonly keyer: CheckKeyer;
    readonly interfaces: Map<ModuleUnit, ModuleInterface>;
    /** Resolved metadata is needed for transitive types, but gives no source spelling to them. */
    readonly metadata: ProgramMetadata;
    readonly analyses: Map<ModuleUnit, UnitAnalysis>;
    readonly bindings: Map<ModuleUnit, UnitBindings>;
    readonly scopes: Map<ModuleUnit, UnitScope>;
    readonly elaborations: AnalysisDefinition[];
    readonly imports: Map<string, IRScheme>;
    readonly diagnostics: Diagnostic[];
    /** Diagnostics a unit's own report dropped for being past the limit. */
    omitted: number;
    /** Whether a unit has no interface, so that there is no program even when deferring. */
    blocking: boolean;
};

/** What checking a unit reads of the program state, none of which it can change. */
type KnownProgram = {
    readonly graph: Graph;
    readonly split: Readonly<SplitOptions>;
    readonly defer: boolean;
    readonly editor: boolean;
    /** It keys a unit, and tells the host's cache of copies. Neither changes what it remembers. */
    readonly keyer: Pick<CheckKeyer, 'keyUnit' | 'derive'>;
    readonly interfaces: ReadonlyMap<ModuleUnit, ModuleInterface>;
    readonly metadata: KnownMetadata;
};

/** What checking one unit came to. Its diagnostics are in the order they are reported. */
type ModuleOutcome =
    /** A dependency has no interface. Nothing is reported, as the dependency already was. */
    | { kind: 'skipped' }
    /** `omitted` counts the errors that the unit's own report dropped for being past the limit. */
    | { kind: 'failed'; diagnostics: readonly Diagnostic[]; omitted: number }
    | {
          kind: 'checked';
          /** The deferred ones, if any. */
          diagnostics: readonly Diagnostic[];
          analysis: UnitAnalysis;
          elaborations: readonly AnalysisDefinition[];
          bindings: UnitBindings;
          scope: UnitScope;
          interface: ModuleInterface;
          /** Whether the unit was checked with a keying context. */
          keyed: boolean;
      };

/** Check each file in its own scope, publishing successful interfaces only. */
export function analyzeProgram(root: SourceUnit, split: SplitOptions): CheckedProgram {
    return finishProgram(checkGraph(root, split, false));
}

/** The checker's trustworthy results for editor queries, without a lowering entry point. */
export type EditorProgram = Pick<CheckedProgram, 'graph' | 'analyses' | 'diagnostics'> & {
    scopes: ReadonlyMap<ModuleUnit, UnitScope>;
    omittedDiagnostics: number;
};

export function analyzeEditorProgram(root: SourceUnit, split: SplitOptions): EditorProgram {
    const program = checkGraph(root, split, true);
    return {
        graph: program.graph,
        analyses: program.analyses,
        scopes: program.scopes,
        diagnostics: programDiagnostics(program),
        omittedDiagnostics: program.omitted,
    };
}

/**
 * Checks the modules `sourceIds` names and what those import, and not the rest of the program of
 * `root`. A module with an error in it has no analysis; nothing is reported.
 */
export function analyzeModules(
    root: SourceUnit,
    split: SplitOptions,
    sourceIds: ReadonlySet<string>,
): Pick<CheckedProgram, 'graph' | 'analyses'> {
    return checkGraph(root, split, false, sourceIds);
}

/** Checks the program of `root`, or only the modules `only` names and what those import. */
function checkGraph(
    root: SourceUnit,
    split: SplitOptions,
    editor: boolean,
    only?: ReadonlySet<string>,
): ProgramState {
    const program = startProgram(root, split, editor);
    const { order } = program.graph;
    for (const unit of only ? withImports(order, only) : order) {
        const supplied = split.graph.moduleInterfaces?.get(unit.source.id);
        if (supplied) addSupplied(program, unit, supplied);
        else if (program.graph.unavailable.has(unit.source.id)) continue;
        else addOutcome(program, unit, checkModule(program, unit));
    }
    addBundledMembers(program);
    return program;
}

/** The units of `order` that `sourceIds` names, and those they import, in the same order. */
function withImports(order: readonly ModuleUnit[], sourceIds: ReadonlySet<string>): ModuleUnit[] {
    const wanted = new Set<ModuleUnit>();
    const want = (unit: ModuleUnit): void => {
        if (wanted.has(unit)) return;
        wanted.add(unit);
        for (const { target } of unit.imports) want(target);
    };
    for (const unit of order) if (sourceIds.has(unit.source.id)) want(unit);
    return order.filter((unit) => wanted.has(unit));
}

/**
 * Adds the compiler-supplied bundled definitions to a program that refers to one. A program that
 * never uses them keeps its existing units and imports.
 */
function addBundledMembers(program: ProgramState): void {
    const bundled = bundledMembers();
    const libraries = bundled.libraries.map((library) => ({
        library,
        prefix: `${unitIdentity(library.moduleId)}/definition/`,
    }));
    const used = new Set<BundledLibraryMembers>();
    const referred = new Set<string>();
    /** The libraries of the structural shapes that are used, by their module ids. */
    const shapes = new Map<string, BundledLibraryMembers>();
    const note = (definition: string | undefined): void => {
        if (definition === undefined) return;
        for (const { library, prefix } of libraries)
            if (definition.startsWith(prefix)) {
                used.add(library);
                referred.add(definition);
            }
        const source = decodeDefinitionIdentity(definition)?.sourceId;
        const shape = source === undefined ? undefined : shapeLibrary(source);
        if (shape) shapes.set(shape.moduleId, shape);
    };
    const evidence = (entries: readonly MethodEvidence<SemanticType>[] | undefined): void => {
        if (!entries) return;
        for (const entry of entries) {
            note(entry.definition);
            evidence(entry.evidence);
        }
    };
    const usesBundled = (definition: AnalysisDefinition): void => {
        if (!isElaboration(definition)) return;
        for (const binding of definition.bindings) note(binding.definition);
        for (const instance of definition.instantiations) {
            note(instance.definition);
            evidence(instance.evidence);
        }
        for (const loop of definition.loops ?? []) evidence(loop.evidence && [loop.evidence]);
    };
    for (const analysis of program.analyses.values()) {
        for (const executable of analysis.executable) usesBundled(executable);
        for (const test of analysis.tests) {
            if ('rejects' in test) continue;
            for (const elaboration of test.elaborations) usesBundled(elaboration);
        }
    }
    if (!used.size && !shapes.size) return;
    // By id, so that the order of the program does not depend on the order of first use.
    const included = [
        ...bundled.libraries.filter((library) => used.has(library)),
        ...[...shapes.keys()].sort().map((id) => shapes.get(id)!),
    ];
    // A cache lowers and optimizes only the definitions it has a key for, and without one a
    // program that uses many of these has no key for its emitted artifact either.
    const memo = program.split.groupMemo;
    if (memo)
        for (const library of included)
            library.elaborations.forEach((definition, at) =>
                memo.identify(definition, `bundled:${memo.version}:${library.moduleId}:${at}`),
            );
    for (const library of included) program.graph.sources.add(library.source);
    // No walker calls another, so only those referred to are needed. The rest would have every
    // backend lower them, and some cannot yet walk a table.
    program.elaborations.unshift(
        ...included.flatMap((library) =>
            library.moduleId === walkerModuleId
                ? library.elaborations.filter((e) => isElaboration(e) && referred.has(e.id))
                : library.elaborations,
        ),
    );
    for (const library of included) mergeImports(program.imports, library.imports, 'IR');
}

/** Loads the graph of `root`, with nothing in it checked yet. */
function startProgram(root: SourceUnit, split: SplitOptions, editor: boolean): ProgramState {
    const { check, authority, groupMemo, parse } = split;
    const graph = loadModuleGraph(root, { ...split.graph, ints: check.ints }, parse, editor);
    return {
        graph,
        split,
        defer: !editor && check.typeErrors === 'defer',
        editor,
        keyer: new CheckKeyer({ groupMemo, check, authority, ints: graph.ints }),
        interfaces: new Map(),
        metadata: {
            values: new Map(),
            types: new Map(),
            constructors: new Map(),
            implementation: { types: new Map(), constructors: new Map() },
        },
        analyses: new Map(),
        bindings: new Map(),
        scopes: new Map(),
        elaborations: [],
        imports: new Map(),
        diagnostics: [...graph.diagnostics],
        omitted: 0,
        blocking: false,
    };
}

/**
 * Adds a unit whose checked interface was supplied, without checking it. Its IR imports and
 * metadata overwrite any earlier entry of the same identity; they are not merged.
 */
function addSupplied(program: ProgramState, unit: ModuleUnit, supplied: ModuleInterface): void {
    if (supplied.effectInterfaceVersion !== EFFECT_INTERFACE_VERSION)
        throw Error('Unsupported effect interface version');
    if (unit === program.graph.root || supplied.source.id !== unit.source.id)
        throw Error('A checked interface must belong to its dependency module');
    program.interfaces.set(unit, supplied);
    const values = new Map<string, string>(),
        types = new Map<string, string>();
    const constants = new Set<string>();
    for (const entry of supplied.exports.values()) {
        const declaration = decodeDeclarationIdentity(entry.identity);
        if (!declaration) throw Error('Checked interface has no declaration identity');
        const name = declaration.path.join('.');
        (entry.kind === 'value' ? values : types).set(name, entry.identity);
        if (entry.constant) constants.add(name);
    }
    program.bindings.set(unit, { values, types, constants });
    for (const value of supplied.checked.values.values()) {
        const entry = importScheme(value.definition, value.scheme);
        program.imports.set(entry.definition, entry);
    }
    addInterface(program.metadata, supplied.checked);
    program.keyer.publishSupplied(unit, supplied);
}

/** Adds what checking a unit came to. Only a unit that checked is seen by the units after it. */
function addOutcome(program: ProgramState, unit: ModuleUnit, outcome: ModuleOutcome): void {
    if (outcome.kind === 'skipped') {
        program.blocking = true;
        return;
    }
    program.diagnostics.push(...outcome.diagnostics);
    if (outcome.kind === 'failed') {
        program.blocking = true;
        program.omitted += outcome.omitted;
        return;
    }
    const { analysis } = outcome;
    program.keyer.publishChecked(unit, outcome.keyed, analysis.published);
    program.bindings.set(unit, outcome.bindings);
    program.scopes.set(unit, outcome.scope);
    program.elaborations.push(...outcome.elaborations);
    program.analyses.set(unit, analysis);
    mergeImports(program.imports, analysis.imports, 'IR');
    addInterface(program.metadata, outcome.interface.checked);
    program.interfaces.set(unit, outcome.interface);
}

/** Checks one unit against the interfaces of the units before it. */
function checkModule(program: KnownProgram, unit: ModuleUnit): ModuleOutcome {
    const imported = resolveImports(unit, program.interfaces);
    if (!imported) return { kind: 'skipped' };
    if (imported.errors.length && !program.defer && !program.editor) return failed(imported.errors);
    const imports = imported.errors.length ? poisonRefused(imported) : imported;
    const damaged = unit.damaged;
    const omit = (table: ReadonlyMap<string, string>, failed: Map<string, Diagnostic>) =>
        new Map(
            [...table].filter(([name]) => !failed.has(name) && !failed.has(name.split('.')[0]!)),
        );
    const visible = damaged
        ? {
              ...imports,
              values: omit(imports.values, damaged.values),
              types: omit(imports.types, damaged.types),
          }
        : imports;
    const names = new UnitNames(visible, program.defer || program.editor);
    // Every report comes after the file is expanded, if it is at all, and before this unit is
    // added to the metadata, so the one table is the one each report would build.
    const report = reporter(() =>
        displayNames(program.graph, {
            unit,
            imported: imports,
            written: names.written,
            metadata: program.metadata.types,
        }),
    );
    // Check the unit group by group, when what it imports can be keyed, and nothing about
    // how it was imported is wrong.
    const itemChecking = program.keyer.keyUnit(unit, {
        errors: imports.errors,
        poisoned: imports.poisoned,
        values: imports.values,
        types: imports.types,
        constants: imports.outer.constants,
        schemaImports: imports.schemaImports,
        importedValues: imports.importedValues,
    });
    let analysis: UnitAnalysis;
    try {
        analysis = analyzeFile(program, unit, visible, names, damaged ? undefined : itemChecking);
    } catch (e) {
        if (!(e instanceof CompileError)) throw e;
        return failed([...imports.errors, ...report(e.diagnostics)], e.omitted);
    }
    const written = names.written!;
    const keyed = !damaged && itemChecking !== undefined;
    return publishModule(program, { unit, imports: visible, written, analysis, keyed, report });
}

function failed(diagnostics: readonly Diagnostic[], omitted = 0): ModuleOutcome {
    return { kind: 'failed', diagnostics, omitted };
}

/** Checks the unit's file. This is the one step of `checkModule` that throws a `CompileError`. */
function analyzeFile(
    program: KnownProgram,
    unit: ModuleUnit,
    imports: ImportScope,
    names: UnitNames,
    itemChecking: ItemChecking | undefined,
): UnitAnalysis {
    const { check, authority, groupMemo, parse } = program.split;
    const { values, types, outer, poisoned, importedValues, schemaImports } = imports;
    return analyzeUnit(unit.source, {
        sources: program.graph.sources,
        parse,
        structuralCompare,
        ...check,
        ...authority,
        ...(program.editor && { editor: true, typeErrors: 'strict' as const }),
        ...(unit.interruptedSignatures && {
            interruptedSignatures: () =>
                unit.interruptedSignatures!.map((signature) => names.signature(signature)),
        }),
        items: unit.items,
        interfaces: [
            program.metadata,
            { values: importedValues, types: new Map(), constructors: new Map() },
            bundledMemberInterface(),
        ],
        outer,
        scope: { values, types },
        transform: (expanded) => names.transform(expanded),
        rejection: () => names.rejection(),
        poisoned: unit.damaged
            ? new Map([
                  ...poisoned,
                  ...[...unit.damaged.values, ...unit.damaged.types].flatMap(([name, reason]) => [
                      [name, reason] as const,
                      [declarationIdentity(unit.source.id, [name]), reason] as const,
                  ]),
              ])
            : poisoned,
        schemaImports,
        docs: unit.docs,
        itemChecking,
        groupMemo,
    });
}

/** A unit whose file has been checked, and what is needed to publish it. */
type AnalyzedModule = {
    unit: ModuleUnit;
    imports: ImportScope;
    written: WrittenNames;
    analysis: UnitAnalysis;
    keyed: boolean;
    report: Reporter;
};

/**
 * Settles what a checked unit exports, and what it publishes. A leaked private type, or an export
 * that a published library leaves to inference, fails the unit unless deferring.
 */
function publishModule(program: KnownProgram, module: AnalyzedModule): ModuleOutcome {
    const { metadata, defer } = program;
    const { unit, imports, written, analysis, keyed, report } = module;
    const { values, types, importedValues } = imports;
    const { poisoned, interface: own } = analysis;
    const diagnostics = [...imports.errors, ...report(analysis.diagnostics)];
    const known = knownTypes(metadata, own);
    const { exports, publicValues, unpublished, leaks } = settleExports({
        unit,
        names: written.names,
        poisoned,
        dependencies: program.interfaces.values(),
        scope: leakScope(metadata, own, known),
        defer: defer || program.editor,
        report,
    });
    diagnostics.push(...report(leaks));
    if (leaks.length && !defer && !program.editor) return failed(diagnostics);
    if (program.split.check.published) {
        const unspecified = checkPublished(unit, {
            items: written.items,
            exports,
            values: own.values,
            types: new Map([...metadata.implementation.types, ...known]),
            named: new Set(types.values()),
        });
        diagnostics.push(...report(unspecified));
        if (unspecified.length && !defer) return failed(diagnostics);
    }
    const bindings = unitBindings({
        sourceId: unit.source.id,
        names: written.names,
        values: own.values,
        poisoned,
    });
    return {
        kind: 'checked',
        diagnostics,
        ...nameDefinitions(program, analysis, report),
        bindings,
        scope: unitScope({
            unit,
            values,
            types,
            importedValues,
            poisoned,
            metadataTypes: metadata.types,
            bindings,
        }),
        interface: publishInterface({
            unit,
            checked: analysis,
            exports,
            publicValues,
            unpublished,
            dependencies: program.interfaces.values(),
        }),
        keyed,
    };
}

/** The unit's definitions, and those of its tests, shown by source name. */
function nameDefinitions(
    program: KnownProgram,
    analysis: UnitAnalysis,
    report: Reporter,
): { elaborations: AnalysisDefinition[]; analysis: UnitAnalysis } {
    // Everything a name depends on is fixed for this analysis: its reporter, the sources and the
    // keyer. So a definition that several tests share is named once, and the copy is shared.
    const shown = new WeakMap<AnalysisDefinition, AnalysisDefinition>();
    const named = (definition: AnalysisDefinition): AnalysisDefinition => {
        let result = shown.get(definition);
        if (!result) {
            result = nameDefinition(definition, report, program.graph.sources, program.keyer);
            shown.set(definition, result);
        }
        return result;
    };
    return {
        elaborations: analysis.executable.map(named),
        analysis: {
            ...analysis,
            tests: analysis.tests.map((test) =>
                'rejects' in test ? test : { ...test, elaborations: test.elaborations.map(named) },
            ),
        },
    };
}

/**
 * The checked program, or the error for everything that is wrong with it. When deferring, errors
 * that a trap can stand in for are given to `onTypeErrors` in place of being thrown.
 */
function programDiagnostics({ graph, diagnostics }: ProgramState): Diagnostic[] {
    // The chains are needed only when there are diagnostics to add them to.
    const chains = diagnostics.length ? importChains(graph) : undefined;
    return diagnostics.map((d) => ({
        ...d,
        related: [
            ...d.related,
            ...(chains?.get(graph.units.get(d.primary?.sourceId ?? '')!) ?? []),
        ],
    }));
}

function finishProgram(program: ProgramState): CheckedProgram {
    const { graph, split, analyses, bindings } = program;
    const { check, authority, lowering, optimization } = split;
    const reported = programDiagnostics(program);
    if (reported.length) {
        const error = CompileError.inSources(graph.sources, reported, program.omitted);
        const blocking = program.blocking || reported.some((d) => isUnrecoverable(d.code));
        if (!program.defer || blocking) throw error;
        check.onTypeErrors?.(error);
    }
    return {
        runtimeAuthority: authority.selection?.authority,
        diagnostics: reported,
        graph,
        interfaces: program.interfaces,
        analyses,
        bindings,
        rootBindings: bindings.get(graph.root)!,
        rootScope: program.scopes.get(graph.root)!,
        scopes: program.scopes,
        elaborations: program.elaborations,
        lowering,
        optimization,
        imports: [...program.imports.values()],
        hostedDeclarations: [...analyses.values()].flatMap((a) => a.hostedDeclarations),
        root: analyses.get(graph.root)!,
    };
}

/** Whole-program checking and verified IR, with the root file supplying the execution entry. */
export function checkProgram(root: SourceUnit, split: SplitOptions) {
    return lowerCheckedProgram(analyzeProgram(root, split));
}

/**
 * Lower a previously analyzed graph once, preserving source and nominal metadata, resolve its
 * `where` clauses (`resolveMethodEvidence`), settle which sends a cancel may interrupt
 * (`settleSends`) and evaluate its constants (`finalizeConstants`): this is what every compilation
 * path and run is given.
 */
export function lowerCheckedProgram(checked: CheckedProgram) {
    const lowered = lowerCheckedUnits(checked);
    try {
        const resolved = resolveMethodEvidence(
            lowered,
            checked.lowering,
            relowering(lowered, checked.elaborations),
        );
        const settled = settleSends(resolved, checked.lowering);
        return finalizeConstants(settled, { lowering: checked.lowering });
    } catch (e) {
        throw backendError(e, checked.graph.sources, lowered);
    }
}

/**
 * Lowers the definition of a unit of `program` again, for `resolveMethodEvidence`, when it is given
 * a built-in type to loop over. `program` was lowered from `elaborations`, in their order.
 */
function relowering(program: TypedProgram, elaborations: readonly AnalysisDefinition[]): Relower {
    return (unit, builtIns) => {
        const elaboration = elaborations[program.units.indexOf(unit)]!;
        const loops = isElaboration(elaboration) ? (elaboration.loops ?? []) : [];
        const named = new Map(
            loops.flatMap(({ node, evidence }) => {
                const type = evidence && builtIns(evidence);
                return type ? [[node, type] as const] : [];
            }),
        );
        return named.size ? lowerTypedUnit(elaboration, program.imports, named) : unit;
    };
}

/**
 * The lowered units of a checked graph as they are, the initializer of each constant in its
 * unit and nothing evaluated, and `where` clauses unresolved. It is `lowerCheckedProgram` before
 * either, for what inspects them (`evaluateConstants`); it is not a program to run or compile.
 */
export function lowerCheckedUnits(checked: CheckedProgram) {
    try {
        return lowerUnits(checked, checked.elaborations, checked.imports, checked.lowering);
    } catch (e) {
        throw backendError(e, checked.graph.sources);
    }
}

/**
 * The lowered program of `elaborations` against `imports`, with the metadata every program of
 * this graph carries: nominal types, hosted declarations, declared ints and retained aliases. The
 * last three come from the graph's analyses, so a test program has the same ones as the production
 * program. `lowering` is the memo of production units; a test passes none, since its elaborations
 * and imports are not the production ones that memo was built for.
 */
function lowerUnits(
    checked: CheckedProgram,
    elaborations: AnalysisDefinition[],
    imports: IRScheme[],
    lowering: LoweringMemo | undefined,
) {
    const nominalTypes = new Map(
        [...checked.analyses.values()].flatMap((a) =>
            a.nominalTypes.map((t) => [t.name, t] as const),
        ),
    );
    const program = lowerTypedProgram(
        elaborations,
        imports,
        [...nominalTypes.values()],
        checked.runtimeAuthority,
        lowering,
    );
    // Retained aliases may reference canonical types from transitive imports.
    // Public abstract definitions override private backing definitions.
    const aliasTypes = new Map([
        ...[...checked.analyses.values()].flatMap((a) => [
            ...(a.interface.implementation?.types ?? []),
        ]),
        ...[...checked.analyses.values()].flatMap((a) => [...a.interface.types]),
    ]);
    return {
        ...program,
        hostedDeclarations: checked.hostedDeclarations,
        ...(checked.graph.declaredInts ? { ints: checked.graph.declaredInts } : {}),
        typeAliases: [...checked.analyses.values()].flatMap((a) =>
            retainedTypeAliases(a.interface, aliasTypes),
        ),
    };
}

/** Run selection changes tests only: all reachable production definitions remain checked. */
export function checkProgramTests(root: SourceUnit, split: SplitOptions, dependencies = false) {
    const checked = analyzeProgram(root, split);
    const units = dependencies ? checked.graph.order : [checked.graph.root];
    // The tests of a program share its constants: one that an earlier test's program evaluated
    // is not evaluated again for the next.
    let constants: ConstantPool | undefined;
    return units.flatMap((unit) =>
        checked.analyses.get(unit)!.tests.map((test) => {
            const source = unit.source;
            if ('rejects' in test)
                return {
                    ...settleRejection(
                        source.text,
                        test.rejects,
                        test.checker,
                        test.outer,
                        test.scope,
                        test.transform,
                    ),
                    source,
                };
            try {
                const elaborations = [
                    ...checked.elaborations.filter(
                        (e) => e.sourceId !== source.id && e.source.type === 'fn' && e.source.name,
                    ),
                    ...test.elaborations,
                ];
                // Test imports can introduce natives absent from production; merge by definition identity.
                const imports = new Map<string, IRScheme>();
                mergeImports(imports, [...checked.imports, ...test.imports], 'test IR');
                // Test lowering takes no memo: its imports and elaborations are not production's.
                const lowered = lowerUnits(checked, elaborations, [...imports.values()], undefined);
                let finished: typeof lowered;
                try {
                    const relower = relowering(lowered, elaborations);
                    finished = finalizeConstants(
                        settleSends(resolveMethodEvidence(lowered, undefined, relower)),
                        { known: constants },
                    );
                } catch (e) {
                    throw backendError(e, checked.graph.sources, lowered);
                }
                if (finished.constants) constants = constantPool(finished.constants);
                return {
                    name: test.name,
                    location: test.location,
                    source,
                    sources: checked.graph.sources,
                    program: finished,
                };
            } catch (e) {
                throw backendError(e, checked.graph.sources);
            }
        }),
    );
}
