import { displayShape } from '@/src/display-shape.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { reportingDescriptors } from '@/src/reporting.ts';
import { decodeDeclarationIdentity } from '@/src/frontend/identity.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { requireImport } from '@/src/runtime-imports.ts';
import { nativeNamesInCategory } from '@/src/native-semantics.ts';
import { definitionTableKey, unitSchemeFingerprint } from '@/src/runtime/fingerprint.ts';
import type {
    OptimizedProgram,
    OptimizationOptions,
    ProgramIndex,
} from '@/src/optimized-ir/optimized-ir.ts';
import { factsOf } from '@/src/optimized-ir/facts.ts';
import {
    mapSemanticFlow,
    nestedBlocks,
    type IRBlock,
    type IRUnit,
    type Instruction,
} from '@/src/typed-ir/typed-ir.ts';
import type { SemanticType } from '@/src/frontend/elaborated.ts';
import type { TsBoundaryOptions } from '@/src/backend/boundary-plan.ts';
import type { EmitCache } from '@/src/emit-cache.ts';
import type { OptimizationMemo } from '@/src/cache-types.ts';
import { TsNames, genericName } from '../names.ts';
import { createTsCopiers } from '../copiers.ts';
import { createsHashTable, createTsHashers, hashKeyType } from '../hashers.ts';
import { scalarLowering } from '../scalars.ts';
import { tsTypes } from '../types.ts';
import { analyzeVectorAccess } from '../vector-access.ts';
import { identifier, type Expression } from '../syntax.ts';
import { isNative, nativeName, withoutNativePrefix } from '@/src/definition-names.ts';
import { namesWait, usesTasks } from '@/src/execution-behavior.ts';

export const fail = (message: string): never => {
    throw new BackendDiagnostic('ts-unsupported', message);
};
const arithmetic = new Set(nativeNamesInCategory('arithmetic'));
const needsNumeric = (n: string) =>
    arithmetic.has(n) || n.startsWith('bit') || ['toU8', 'toU32', 'toU64', 'toInt'].includes(n);

/** One public definition. A generic definition that needs numeric dictionaries chooses
 * their types with `typeArguments`, in the definition's quantified order. */
export type TsExport = {
    /** Public export name. */
    name: string;
    /**
     * Checked definition identity to export. When absent, the program's one definition
     * authored as `name` is exported; package programs pass their canonical definition identity.
     */
    definition?: string;
    typeArguments?: readonly SemanticType[];
};

export type TsOptions = {
    optimization?: OptimizationOptions;
    ints?: 'default' | 'exact';
    debug?: boolean;
    /** Emit a library module exporting these definitions instead of only a program entry. */
    exports?: readonly TsExport[];
    /** Force generator/scheduler lowering; tasks and what waits select it automatically. */
    suspending?: boolean;
    /**
     * Library mode: module specifier for platform-hosted operations. Each selected operation
     * becomes a direct call to its exported symbol, so no foreign ABI is involved.
     */
    hostModule?: string;
    /** Hosted operation definition identity -> exported name in `hostModule`. */
    hostOperations?: ReadonlyMap<string, string>;
    /** Emit type-free JavaScript for an embedding host; the runtime is imported separately. */
    javascript?: boolean;
    /** Names the inlined runtime already exports, so a public definition may not reuse them. */
    runtimeExports?: ReadonlySet<string>;
    /**
     * Platform products: one entry at a time. An exported wrapper entered while another is still
     * running (a hosted operation re-entering the program) throws `LifecycleError`, as the
     * native profiles return a lifecycle status for the same overlap.
     */
    entryGuard?: boolean;
    /** On the copy ABI, the runtime module supplies the entry guard's error class. */
    sharedLifecycleError?: boolean;
    /**
     * Platform products: boundary-only wire metadata. Hosted calls and exported wrappers whose
     * signatures carry structural unions convert them to and from the public discriminated form
     * (see `../wire.ts`); every other export and operation is unchanged.
     */
    boundary?: TsBoundaryOptions;
    /** Specifier of the generated public bindings module (type-only import). */
    bindingsModule?: string;
    /**
     * Platform products on the reference interface (ABI 3): exported wrappers take and return the
     * program's own runtime values unchanged, with no wire adapter, and are typed by the public
     * declarations in the bindings module. `exports` maps each wrapper's foreign symbol to the
     * printed (`qualifier`-prefixed) TypeScript type of every parameter and of the result. The
     * program imports the bindings module as `import type * as <qualifier>`, so no public name can
     * collide with a program-internal one. The module's only runtime entry is
     * `createProgram(hostOperations)`: the runtime, definitions, entry guard, `values` and the
     * hosted-call shims are allocated inside it, once per instance, and `hostOperations` is read
     * once (see `hostOperations` above for the symbol each operation binds to; no `hostModule`).
     */
    reference?: {
        readonly qualifier: string;
        readonly exports: ReadonlyMap<
            string,
            { readonly parameters: readonly string[]; readonly result: string }
        >;
        /**
         * The checked-error case names each hosted operation declares, by operation id. A host
         * that throws a `LaminarThrow` of any other case traps with `invalid-value` instead of
         * falling through every `catch` arm (the existing hosted error protocol is otherwise
         * unchanged and payloads are not inspected).
         */
        readonly hostErrors: ReadonlyMap<string, readonly string[]>;
        /**
         * Debug builds only: the declared shape (a JSON literal, see `referenceShape` in
         * `../../backend/boundary-reference.ts`) of each export's result and of each hosted
         * operation's parameters. A shared value handed to a host is frozen by it, so a host write
         * to a shared value fails at once. Absent in ordinary builds, which freeze nothing.
         */
        readonly freeze?: {
            readonly results: ReadonlyMap<string, string>;
            /** Per operation, per parameter: the shape to freeze, or undefined when it is not shared. */
            readonly hostParameters: ReadonlyMap<string, readonly (string | undefined)[]>;
        };
        /**
         * Source of the instance's `values` object expression (see `../reference.ts`). It is placed
         * inside the program factory, so its runtime-bound helpers close over that instance's
         * runtime.
         */
        readonly values: string;
        /**
         * One of several builds of a program that share values (`src/dev/facade.ts`). The factory
         * takes the instance's runtime as a second argument instead of creating it, and the module
         * exports `runtimeOptions`, what that runtime must be created with. `LifecycleError` is
         * imported with the runtime, so that it is one class for every build, and there is no
         * `hot`, which the facade exports.
         */
        readonly sharedRuntime?: boolean;
    };
    /**
     * Hot-reload emission (docs/plans/hot-reload.md): the caller supplies the runtime and the
     * definition table as the factory parameters `rt` and `__lm_defs`, and `__lm_step`, which every
     * function call and turn of a loop calls. Every program definition
     * resolves through that table by definition + scheme fingerprint, and the module also emits
     * `__lm_register(only)` to install its definitions without running the entry.
     */
    hot?: true;
    /** Hot mode: emit definitions and `__lm_register` only, with no program entry. */
    registerOnly?: true;
    /**
     * Keep the emitted text by the optimized program and the options above, so emitting the same
     * program again costs a lookup (`src/emit-cache.ts`). Never changes the text.
     */
    emitCache?: EmitCache;
    /**
     * The memo optimizing the program and keying its units for `emitCache`, passed explicitly by
     * a caller that holds one. Never part of the emitted options or the cache key.
     */
    optimizationMemo?: OptimizationMemo;
};

export type TsLowered = {
    code: string;
    castCount: number;
    /** Whether every function returns a run for a scheduler, as `TsOptions.suspending` says. */
    suspending: boolean;
    optimized: OptimizedProgram;
};

/** An export that the module publishes, with the definition it wraps. */
export type ExportedUnit = { readonly spec: TsExport; readonly unit: IRUnit };

/** The concrete type arguments selected by an export wrapper. */
export function exportSubstitution(spec: TsExport, unit: IRUnit): Map<string, SemanticType> {
    const substitution = new Map<string, SemanticType>();
    const chosen = spec.typeArguments;
    if (chosen?.length === unit.signature.quantified.length)
        unit.signature.quantified.forEach((p, k) => substitution.set(p, chosen[k]!));
    return substitution;
}

type Typing = ReturnType<typeof tsTypes>;
type Scalars = ReturnType<typeof scalarLowering>;
type DictionaryKind = 'number' | 'hash';
export type DictionaryRequirement = { kind: DictionaryKind; parameter: string };
export const dictionaryType = (kind: DictionaryKind, type: string): string =>
    kind === 'number' ? `Num<${type}>` : 'HashKey';

/**
 * What lowering reads and grows for one module. The helpers that work on it are top-level
 * functions, or the closures made once by `prepareModule` where the helper needs the naming and
 * casting state they close over. Only `casts`, `moduleNames`, `typeNames` and `hostShims` change
 * after preparation.
 */
export type TsModule = {
    readonly optimized: OptimizedProgram;
    readonly program: OptimizedProgram['body'];
    readonly options: TsOptions;
    readonly exact: boolean;
    readonly js: boolean;
    readonly hot: boolean;
    /** Emit a library module exporting `exported`, rather than a program entry. */
    readonly library: boolean;
    readonly suspending: boolean;
    readonly symbolicViews: boolean;
    readonly descriptors: ReturnType<typeof reportingDescriptors>;
    /** Asked for once: those of a program the optimizer did not make are computed again for each call. */
    readonly facts: ProgramIndex;
    readonly instructionFacts: ReturnType<typeof indexFacts>['instructionFacts'];
    readonly checkedEdges: ReturnType<typeof indexFacts>['checkedEdges'];
    readonly focusFacts: ReturnType<typeof indexFacts>['focusFacts'];
    readonly moduleNames: TsNames;
    readonly typeNames: Map<string, string>;
    /** The number of `cast`s so far. Each erased cast counts twice. */
    readonly casts: { count: number };
    readonly cast: (value: string, type: string, erased?: boolean) => string;
    readonly annotation: (type: string) => string;
    readonly typeArgs: (types: readonly string[]) => string;
    readonly asConst: string;
    readonly name: (id: string) => string;
    readonly dictionary: (kind: DictionaryKind, t: SemanticType) => string;
    readonly dictionaryName: (kind: DictionaryKind, id: string) => string;
    readonly type: Typing['type'];
    readonly flow: Typing['flow'];
    readonly declarations: Typing['declarations'];
    readonly copy: (type: SemanticType, value: Expression) => Expression;
    readonly copierDeclarations: () => string;
    readonly hasherDeclarations: () => string;
    readonly usedVariables: Typing['usedVariables'];
    readonly literal: Scalars['literal'];
    readonly native: Scalars['native'];
    readonly nativeExpression: Scalars['nativeExpression'];
    readonly exported: readonly ExportedUnit[];
    /** Every definition the module emits, by identity, after pruning. */
    readonly units: Map<string, IRUnit>;
    /** The dictionaries each definition takes, by capability and type parameter. */
    readonly required: Map<string, readonly DictionaryRequirement[]>;
    readonly vectorAccess: ReturnType<typeof analyzeVectorAccess> | undefined;
    /** Reference interface: each distinct hosted-call shim, hoisted into the program factory. */
    readonly hostShims: Map<string, string>;
};

/**
 * Whether the module imports its hosted operations from a module of the host. The first entry call
 * then checks that they all exist. Importing the program is too early for that: a host module that
 * imports the program back has not run yet.
 */
export const checksHost = ({ library, js, options }: TsModule): boolean =>
    library &&
    !js &&
    !options.reference &&
    options.hostModule !== undefined &&
    !!options.hostOperations?.size;

/** The name a definition was authored under, e.g. `f` or `G.make`, or undefined for a non-declaration. */
export function authoredDefinitionName(definition: string): string | undefined {
    const marker = '/definition/';
    const at = definition.lastIndexOf(marker);
    if (at < 0) return undefined;
    try {
        return decodeDeclarationIdentity(
            decodeURIComponent(definition.slice(at + marker.length)),
        )?.path.join('.');
    } catch {
        return undefined;
    }
}

export function walk(b: IRBlock): IRBlock['instructions'] {
    return b.instructions.flatMap((i) => [i, ...nestedBlocks(i).flatMap(walk)]);
}

/** The definition table key of an emitted definition unit. */
export function tableKey(unit: IRUnit): string {
    return definitionTableKey(unit.definition!, unitSchemeFingerprint(unit));
}

/** Canonical identity when `type` is a platform resource, otherwise undefined. */
export function resourceIdentity(
    program: TsModule['program'],
    type: SemanticType,
): string | undefined {
    return type.tag === 'con' &&
        program.nominalTypes?.some((n) => n.name === type.name && n.resource)
        ? type.name
        : undefined;
}

function indexFacts(facts: ProgramIndex) {
    return {
        facts,
        instructionFacts: new Map(facts.instructions.map((f) => [f.instruction, f])),
        checkedEdges: new Map(facts.checked.edges.map((e) => [e.instruction, e])),
        focusFacts: new Map(
            facts.instructions.flatMap((f) => (f.focus ?? []).map((v) => [v.arm, v] as const)),
        ),
    };
}

/** The export roots, each with its definition. Only a library module exports. */
function exportedUnits(
    program: TsModule['program'],
    units: ReadonlyMap<string, IRUnit>,
    specs: readonly TsExport[],
): ExportedUnit[] {
    const byAuthoredName = new Map<string, IRUnit[]>();
    for (const unit of program.units) {
        const authored = unit.definition && authoredDefinitionName(unit.definition);
        if (authored !== undefined)
            byAuthoredName.set(authored, [...(byAuthoredName.get(authored) ?? []), unit]);
    }
    /** The definition a spec names: its identity, or else the one definition authored as its name. */
    const exportedUnit = (spec: TsExport): IRUnit | undefined => {
        if (spec.definition !== undefined) return units.get(spec.definition);
        const named = byAuthoredName.get(spec.name) ?? [];
        if (named.length > 1)
            throw new BackendDiagnostic(
                'ts-export',
                `Definition ${spec.name} is ambiguous; export it by its definition identity`,
            );
        return named[0];
    };
    const seen = new Set<string>();
    const exported: ExportedUnit[] = [];
    for (const spec of specs) {
        const unit = exportedUnit(spec);
        if (!unit)
            throw new BackendDiagnostic(
                'ts-export',
                `No top-level definition ${spec.name} to export`,
            );
        if (seen.has(unit.definition!))
            throw new BackendDiagnostic('ts-export', `Definition ${spec.name} is exported twice`);
        seen.add(unit.definition!);
        exported.push({ spec, unit });
    }
    return exported;
}

/** Drops every definition outside the cones of the roots. A hot module keeps them all. */
function pruneUnits(units: Map<string, IRUnit>, roots: readonly IRUnit[], hot: boolean): void {
    const reached = new Set<string>(roots.flatMap((u) => (u.definition ? [u.definition] : [])));
    const visit = (u: IRUnit): void => {
        for (const i of [...walk(u.entry), ...u.functions.flatMap((f) => walk(f.body))])
            if (
                i.op === 'global' &&
                units.has(i.instance.definition) &&
                !reached.has(i.instance.definition)
            ) {
                reached.add(i.instance.definition);
                visit(units.get(i.instance.definition)!);
            }
    };
    roots.forEach(visit);
    // A hot session registers every definition so a REPL cell may call any of them, even one the
    // document's entry does not reach. The non-hot emitters keep pruning to the entry's cones.
    if (!hot) for (const id of units.keys()) if (!reached.has(id)) units.delete(id);
}

/** Diagnoses unsupported services before rendering their channel/socket types. */
function checkReachable(
    program: TsModule['program'],
    reachable: readonly Instruction[],
    suspending: boolean,
): void {
    const names = namesWait(program);
    for (const i of reachable) {
        if (!suspending && names(i))
            throw new BackendDiagnostic(
                'unsupported-import',
                'Tasks, channels and operations that wait require suspending mode',
            );
        if (
            (i.op === 'global' || i.op === 'native') &&
            isNative(runtimeDefinition(program, i.instance.definition))
        )
            requireImport(runtimeDefinition(program, i.instance.definition), 'ts');
    }
}

/** Propagate actual dictionary uses. A bound alone adds no parameter. */
function requiredDictionaries(
    program: TsModule['program'],
    units: Map<string, IRUnit>,
    hashParameters: (type: SemanticType) => readonly string[],
): TsModule['required'] {
    const required = new Map<string, Map<string, DictionaryRequirement>>(
        [...units].map(([id]) => [id, new Map()]),
    );
    let changed = true;
    while (changed) {
        changed = false;
        for (const [id, u] of units) {
            const add = (kind: DictionaryKind, type: SemanticType) => {
                const parameters =
                    kind === 'hash'
                        ? hashParameters(type)
                        : type.tag === 'variable'
                          ? [type.id]
                          : [];
                const needs = required.get(id)!;
                for (const parameter of parameters) {
                    const key = `${kind}/${parameter}`;
                    if (!needs.has(key)) {
                        needs.set(key, { kind, parameter });
                        changed = true;
                    }
                }
            };
            for (const i of [...walk(u.entry), ...u.functions.flatMap((f) => walk(f.body))]) {
                if (i.op !== 'global' && i.op !== 'native') continue;
                const instance = i.instance;
                const native = withoutNativePrefix(runtimeDefinition(program, instance.definition));
                if (needsNumeric(native))
                    for (const arg of instance.arguments) add('number', arg.type);
                else if (createsHashTable(native)) add('hash', hashKeyType(instance.type));
                else
                    for (const { kind, parameter } of required.get(instance.definition)?.values() ??
                        [])
                        add(kind, instance.arguments.find((a) => a.parameter === parameter)!.type);
            }
        }
    }
    return new Map([...required].map(([id, needs]) => [id, [...needs.values()]]));
}

/** Gives every name the module will use its place before any text is printed. */
function nameModule(
    program: TsModule['program'],
    options: TsOptions,
    units: ReadonlyMap<string, IRUnit>,
    roots: readonly IRUnit[],
    library: boolean,
    moduleNames: TsNames,
    typeNames: Map<string, string>,
): void {
    const exportSpecs = options.exports ?? [];
    const helperCount = Math.max(
        0,
        ...program.imports.map((i) => i.quantified.length),
        ...program.units.flatMap((u) => [
            u.signature.quantified.length,
            ...u.functions.map((f) => f.captures.length),
        ]),
    );
    for (let k = 0; k < helperCount; k++) {
        moduleNames.taken.add(`dict${k}`);
        moduleNames.taken.add(`capture${k}`);
        moduleNames.taken.add(`num_${genericName(k)}`);
        moduleNames.taken.add(`hash_${genericName(k)}`);
    }
    for (const u of program.units)
        u.signature.quantified.forEach((_, k) => moduleNames.taken.add(genericName(k)));
    for (const spec of exportSpecs) moduleNames.taken.add(identifier(spec.name));
    for (const runtime of options.runtimeExports ?? []) moduleNames.taken.add(runtime);
    // The reference interface exports `createProgram` and `hot`, builds `values`, and imports the
    // bindings module under a namespace; a program-internal declaration may take none of these.
    if (options.reference) {
        moduleNames.taken.add('values');
        moduleNames.taken.add('createProgram');
        moduleNames.taken.add('hot');
        moduleNames.taken.add('hostOperations');
        moduleNames.taken.add(options.reference.qualifier);
    }
    // The factory parameters and registration entry a hot module closes over.
    if (options.hot === true) {
        moduleNames.taken.add('__lm_defs');
        moduleNames.taken.add('__lm_register');
        moduleNames.taken.add('__lm_step');
    }
    for (const u of [...units.values(), ...(library ? [] : roots)]) {
        if (u.definition) {
            const binding = u.bindings.find(
                (b) => b.kind === 'global' && b.definition === u.definition,
            );
            // Module identities distinguish declarations; display names keep output source-shaped.
            moduleNames.get(u.definition, binding?.displayName ?? binding?.name ?? 'function');
        }
        u.signature.quantified.forEach((p, k) =>
            typeNames.set(p, u.definition ? genericName(k) : moduleNames.get(p, 'T')),
        );
    }
}

/**
 * Decides what can be known before any text is printed: the reachable definitions, names, types
 * and numeric dictionaries. The checks that reject a program at this stage run here, in their
 * original order.
 */
export function prepareModule(optimized: OptimizedProgram, options: TsOptions): TsModule {
    const program = optimized.body;
    const indexes = indexFacts(factsOf(optimized));
    const symbolicViews = optimized.passesEnabled && !options.debug;
    if (program.ints && options.ints && program.ints !== options.ints)
        throw new BackendDiagnostic(
            'ints-mismatch',
            'The file integer pragma disagrees with compileTs options',
        );
    const descriptors = reportingDescriptors(program.nominalTypes);
    const exact = (program.ints ?? options.ints) === 'exact';
    const js = options.javascript ?? false;
    const hot = options.hot === true;
    if (options.registerOnly && !hot)
        throw new BackendDiagnostic('ts-hot', 'registerOnly requires hot emission');
    const casts = { count: 0 };
    const cast = (value: string, type: string, erased = false): string => {
        casts.count += erased ? 2 : 1;
        return js ? value : `${value} as ${erased ? 'unknown as ' : ''}${type}`;
    };
    const annotation = (type: string): string => (js ? '' : `: ${type}`);
    const typeArgs = (types: readonly string[]): string =>
        js || !types.length ? '' : `<${types.join(',')}>`;
    const asConst = js ? '' : ' as const';
    const moduleNames = new TsNames();
    const typeNames = new Map<string, string>();
    const name = (id: string) => typeNames.get(id) ?? moduleNames.get(id);
    const exportSpecs = options.exports ?? [];
    const library = exportSpecs.length > 0;
    const suspending = options.suspending ?? usesTasks(program);
    // Phase 3: a reader proven eligible by the TypeScript-specific analysis emits a direct
    // checked read instead of an element lens, tuple reconstruction and generic scalar copy.
    // Library/reference/host-module builds, exported definitions, debug, optimization-disabled
    // and suspending programs keep the generic body. The analysis never mutates the program.
    const vectorAccess =
        optimized.passesEnabled &&
        !options.debug &&
        !suspending &&
        !library &&
        !options.reference &&
        !options.hostModule
            ? analyzeVectorAccess(optimized, {
                  exported: new Set(
                      exportSpecs.flatMap((spec) => (spec.definition ? [spec.definition] : [])),
                  ),
              })
            : undefined;
    const units = new Map(program.units.filter((u) => u.definition).map((u) => [u.definition!, u]));
    if (hot && (library || options.reference))
        throw new BackendDiagnostic(
            'ts-hot',
            'Hot emission supports neither library exports nor the reference interface',
        );
    const exported = library ? exportedUnits(program, units, exportSpecs) : [];
    const roots = library
        ? exported.map((e) => e.unit)
        : program.units.filter((u) => !u.definition);
    pruneUnits(units, roots, hot);
    nameModule(program, options, units, roots, library, moduleNames, typeNames);
    // Every callable value returns a run in suspending mode, including function fields.
    const { type, flow, declarations, usedVariables } = tsTypes(
        exact,
        program.imports,
        new Set([
            ...program.units.flatMap((u) => u.signature.quantified),
            ...program.imports.flatMap((i) => i.quantified),
        ]),
        {
            exportDeclarations: library,
            suspending,
            names: moduleNames,
            typeNames,
            typeAliases: program.typeAliases,
        },
    );
    const reachable = [...units.values(), ...(library ? [] : roots)].flatMap((u) => [
        ...walk(u.entry),
        ...u.functions.flatMap((f) => walk(f.body)),
    ]);
    if (library && js)
        throw new BackendDiagnostic('ts-export', 'A library module cannot use JavaScript emission');
    checkReachable(program, reachable, suspending);
    // Closed Laminar types have exact shapes. Exports, hosted operations and hot code can
    // receive raw TypeScript objects, whose structural types also admit wider records.
    const closedValues =
        !library &&
        !hot &&
        !options.reference &&
        !options.hostModule &&
        !options.hostOperations?.size;
    const copiers = createTsCopiers(
        program.imports,
        (key, hint) => moduleNames.get(`copy/${key}`, hint),
        { javascript: js, closedValues },
    );
    for (const i of reachable) {
        if (i.op === 'copy-read' && i.out.type.tag === 'plain') copiers.reserve(i.out.type.value);
        if ((i.op === 'global' || i.op === 'native') && i.instance.type.tag === 'fn') {
            const native = nativeName(runtimeDefinition(program, i.instance.definition));
            const type = i.instance.type;
            if (native === 'dup' && type.result.tag === 'plain') copiers.reserve(type.result.value);
            if (native === 'array' && type.args[1]?.tag === 'plain')
                copiers.reserve(type.args[1].value);
        }
    }
    for (const { spec, unit } of exported) {
        const signature = unit.signature.type;
        if (unit.constant && signature.tag === 'fn' && signature.result.tag === 'plain') {
            const substitution = exportSubstitution(spec, unit);
            const result = mapSemanticFlow(signature.result, (id) => substitution.get(id));
            if (result.tag === 'plain') copiers.reserve(result.value);
        }
    }
    const copy = (type: SemanticType, value: Expression): Expression => {
        const callee = copiers.copier(type);
        return callee
            ? { kind: 'call', callee: { kind: 'verbatim-literal', source: callee }, args: [value] }
            : value;
    };
    const dictionaryName = (kind: DictionaryKind, id: string): string =>
        (kind === 'number' ? 'num_' : 'hash_') + name(id);
    const hashers = createTsHashers(
        program.imports,
        (key) => moduleNames.get(`hash/${key}`, 'hashShape'),
        (id) => dictionaryName('hash', id),
        js,
    );
    const required = requiredDictionaries(program, units, hashers.parameters);
    const numeric = (t: SemanticType): string =>
        t.tag === 'variable'
            ? 'num_' + name(t.id)
            : t.tag === 'con'
              ? ({
                    Int: exact ? 'numExact' : 'numInt',
                    Float: 'numFloat',
                    U8: 'numU8',
                    U32: 'numU32',
                    U64: 'numU64',
                }[t.name] ?? fail(`No dictionary for ${t.name}`))
              : fail('Non-numeric dictionary');
    const dictionary = (kind: DictionaryKind, t: SemanticType): string =>
        kind === 'number' ? numeric(t) : hashers.expression(t);
    const shape = (t: SemanticType) => displayShape(t, program.imports, descriptors);
    const scalars = scalarLowering(
        exact,
        flow,
        numeric,
        hashers.expression,
        cast,
        suspending,
        js,
        shape,
        copy,
        copiers.copier,
    );
    return {
        optimized,
        program,
        options,
        exact,
        js,
        hot,
        library,
        suspending,
        symbolicViews,
        descriptors,
        ...indexes,
        moduleNames,
        typeNames,
        casts,
        cast,
        annotation,
        typeArgs,
        asConst,
        name,
        dictionary,
        dictionaryName,
        type,
        flow,
        declarations,
        copy,
        copierDeclarations: copiers.declarations,
        hasherDeclarations: hashers.declarations,
        usedVariables,
        literal: scalars.literal,
        native: scalars.native,
        nativeExpression: scalars.nativeExpression,
        exported,
        units,
        required,
        vectorAccess,
        hostShims: new Map(),
    };
}
