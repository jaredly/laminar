import { readOnlyLenses } from '../../typed-ir/read-only.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { verifyIR } from '@/src/verification.ts';
import { cleanupPermissions } from '@/src/optimized-ir/permissions.ts';
import { borrowedCompletionOrder } from '@/src/typed-ir/place-semantics.ts';
import { reportingDescriptors, reportingDescriptor } from '@/src/reporting.ts';
import { matchStatements } from './control.ts';
import { patternLowering } from './patterns.ts';
import { tsTypes } from './types.ts';
import { decodeDeclarationIdentity } from '@/src/frontend/identity.ts';
import { TsNames, genericName, localNames } from './names.ts';
import { scalarLowering } from './scalars.ts';
import { focusBacking, type SymbolicView } from './views.ts';
import { analyzeVectorAccess, type AccessDecision } from './vector-access.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { verifyOptimizedProgram } from '@/src/optimized-ir/verify.ts';
import type { OptimizedProgram, OptimizationOptions } from '@/src/optimized-ir/optimized-ir.ts';
import {
    nestedBlocks,
    wrapperStep,
    focusViewType,
    mapSemantic,
    mapSemanticFlow,
    type TypedProgram,
    type IRUnit,
    type IRBlock,
    type IRFunction,
    type IRPattern,
    type FocusArm,
    type Instance,
    type Instruction,
    type SlotRef,
    type UnwindStep,
} from '@/src/typed-ir/typed-ir.ts';
import { UNWRAP, type SemanticType, type SemanticFlow } from '@/src/frontend/elaborated.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { requireImport } from '@/src/runtime-imports.ts';
import type { TsBoundaryOptions, WireValuePlan } from '@/src/backend/boundary-plan.ts';
import { tsWireType } from '@/src/backend/boundary-wire.ts';
import {
    WIRE_HELPERS,
    needsAdapter,
    recursiveRecordsIn,
    fromPublic,
    toPublic,
    unionAdapters,
    unionsIn,
} from './wire.ts';
import { countUses } from '@/src/optimized-ir/native.ts';
import { nativeNamesInCategory } from '@/src/native-semantics.ts';
import { definitionTableKey, unitSchemeFingerprint } from '@/src/runtime/fingerprint.ts';
import type { EmitCache, EmitKind } from '@/src/emit-cache.ts';
import type { OptimizationMemo } from '@/src/cache-types.ts';
import {
    identifier,
    printExpression,
    printStatements,
    simplifyValues,
    type Expression,
    type Statement,
} from './syntax.ts';
/** The name a definition was authored under, e.g. `f` or `G.make`, or undefined for a non-declaration. */
function authoredDefinitionName(definition: string): string | undefined {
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
    /** Force generator/scheduler lowering; tasks select it automatically. */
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
    /**
     * Platform products: boundary-only wire metadata. Hosted calls and exported wrappers whose
     * signatures carry structural unions convert them to and from the public discriminated form
     * (see `./wire.ts`); every other export and operation is unchanged.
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
         * Source of the instance's `values` object expression (see `./reference.ts`). It is placed
         * inside the program factory, so its runtime-bound helpers close over that instance's
         * runtime.
         */
        readonly values: string;
    };
    /**
     * Hot-reload emission (docs/plans/hot-reload.md): the caller supplies the runtime and the
     * definition table as the factory parameters `rt` and `__lm_defs`. Every program definition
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
export type TsLowered = { code: string; castCount: number; optimized: OptimizedProgram };

/** A lens anywhere in a type, including in a function it contains. */
function containsFlow(t: SemanticType): boolean {
    switch (t.tag) {
        case 'fn':
            return t.args.some(containsFlowValue) || containsFlowValue(t.result);
        case 'con':
            return t.args.some(containsFlow);
        case 'tuple':
            return t.items.some(containsFlow);
        case 'record':
            return t.fields.some((f) => containsFlow(f.type)) || (!!t.rest && containsFlow(t.rest));
        case 'union':
            return containsFlow(t.row);
        case 'needs':
            return (
                t.entries.some((e) => containsFlow(e.type)) || (!!t.rest && containsFlow(t.rest))
            );
        case 'variable':
            return false;
    }
}
const containsFlowValue = (f: SemanticFlow): boolean => f.tag === 'flow' || containsFlow(f.value);
/** What calling this, or a function it returns, can throw; undefined if nothing can. */
function throwsOf(t: SemanticType): string[] | undefined {
    switch (t.tag) {
        case 'fn': {
            if (t.throws)
                return t.throws.tag === 'record' ? t.throws.fields.map((f) => f.name) : [];
            return t.result.tag === 'plain' ? throwsOf(t.result.value) : undefined;
        }
        case 'tuple':
            return t.items.map(throwsOf).find((v) => v !== undefined);
        case 'record':
            return t.fields.map((f) => throwsOf(f.type)).find((v) => v !== undefined);
        default:
            return undefined;
    }
}
/** A returned closure whose call consumes it, which a host could drop instead. */
function holdsLinearClosure(t: SemanticType): boolean {
    switch (t.tag) {
        case 'fn':
            return t.capture === 'linear';
        case 'con':
            return t.args.some(holdsLinearClosure);
        case 'tuple':
            return t.items.some(holdsLinearClosure);
        case 'record':
            return (
                t.fields.some((f) => holdsLinearClosure(f.type)) ||
                (!!t.rest && holdsLinearClosure(t.rest))
            );
        case 'union':
            return holdsLinearClosure(t.row);
        case 'variable':
        case 'needs':
            return false;
    }
}
const q = JSON.stringify;
const fail = (message: string): never => {
    throw new BackendDiagnostic('ts-unsupported', message);
};
const arithmetic = new Set(nativeNamesInCategory('arithmetic'));
const needsNumeric = (n: string) =>
    arithmetic.has(n) || n.startsWith('bit') || ['toU8', 'toU32', 'toU64', 'toInt'].includes(n);
/** Compile verified generic IR, without specialization or evaluation. */
export function lowerTs(program: TypedProgram, options: TsOptions = {}): TsLowered {
    return lowerOptimizedTs(
        prepareProgram(program, options.optimization, options.optimizationMemo),
        options,
    );
}

/** Internal lowering consumes the explicit verified generic optimization stage. */
export function lowerOptimizedTs(optimized: OptimizedProgram, options: TsOptions = {}): TsLowered {
    const { emitCache, optimizationMemo, ...emitted } = options;
    if (!emitCache) return emitOptimizedTs(optimized, emitted);
    const text = emitCache.memo(
        tsKind,
        optimized,
        emitted,
        () => {
            const { code, castCount } = emitOptimizedTs(optimized, emitted);
            return { code, castCount };
        },
        optimizationMemo,
    );
    return { ...text, optimized };
}

const tsKind: EmitKind<{ code: string; castCount: number }> = {
    domain: 'ts',
    size: (text) => text.code.length,
};

function emitOptimizedTs(optimized: OptimizedProgram, options: TsOptions): TsLowered {
    if (verifyIR) verifyOptimizedProgram(optimized);
    const program = optimized.body;
    const instructionFacts = new Map(optimized.facts.instructions.map((f) => [f.instruction, f]));
    const checkedEdges = new Map(optimized.facts.checked.edges.map((e) => [e.instruction, e]));
    const effectiveUnwind = (i: Instruction): readonly UnwindStep[] =>
        options.debug || !optimized.passesEnabled
            ? 'unwind' in i
                ? (i.unwind ?? [])
                : []
            : (checkedEdges.get(i)?.release ?? ('unwind' in i ? (i.unwind ?? []) : []));
    const focusFacts = new Map(
        optimized.facts.instructions.flatMap((f) =>
            (f.focus ?? []).map((v) => [v.arm, v] as const),
        ),
    );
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
    let castCount = 0;
    const cast = (value: string, type: string, erased = false): string => {
        castCount += erased ? 2 : 1;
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
    /** The definition a spec names: its identity, or else the one definition authored as its name. */
    const byAuthoredName = new Map<string, IRUnit[]>();
    for (const unit of program.units) {
        const authored = unit.definition && authoredDefinitionName(unit.definition);
        if (authored !== undefined)
            byAuthoredName.set(authored, [...(byAuthoredName.get(authored) ?? []), unit]);
    }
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
    const walk = (b: IRBlock): typeof b.instructions =>
        b.instructions.flatMap((i) => [i, ...nestedBlocks(i).flatMap(walk)]);
    const taskNatives = new Set(nativeNamesInCategory('task'));
    const detectsTasks = program.units.some((u) =>
        [...walk(u.entry), ...u.functions.flatMap((f) => walk(f.body))].some(
            (i) =>
                (i.op === 'call' && i.detached) ||
                ((i.op === 'global' || i.op === 'native') &&
                    runtimeDefinition(program, i.instance.definition).startsWith('native/') &&
                    taskNatives.has(runtimeDefinition(program, i.instance.definition).slice(7))),
        ),
    );
    const suspending = options.suspending ?? detectsTasks;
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
    /** The definition table key of an emitted definition unit. */
    const tableKey = (unit: IRUnit): string =>
        definitionTableKey(unit.definition!, unitSchemeFingerprint(unit));
    const roots: IRUnit[] = [];
    if (library) {
        const seen = new Set<string>();
        for (const spec of exportSpecs) {
            const unit = exportedUnit(spec);
            if (!unit)
                throw new BackendDiagnostic(
                    'ts-export',
                    `No top-level definition ${spec.name} to export`,
                );
            if (seen.has(unit.definition!))
                throw new BackendDiagnostic(
                    'ts-export',
                    `Definition ${spec.name} is exported twice`,
                );
            seen.add(unit.definition!);
            roots.push(unit);
        }
    } else roots.push(...program.units.filter((u) => !u.definition));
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
    }
    for (const u of program.units)
        u.signature.quantified.forEach((_, k) => moduleNames.taken.add(genericName(k)));
    for (const spec of exportSpecs) moduleNames.taken.add(identifier(spec.name));
    for (const runtime of options.runtimeExports ?? []) moduleNames.taken.add(runtime);
    // The reference interface exports `values` from the program module, and imports the bindings
    // module under a namespace; neither name may be taken by a program-internal declaration.
    if (options.reference) {
        moduleNames.taken.add('values');
        moduleNames.taken.add('createProgram');
        moduleNames.taken.add('hostOperations');
        moduleNames.taken.add(options.reference.qualifier);
    }
    // The factory parameters and registration entry a hot module closes over.
    if (hot) {
        moduleNames.taken.add('__lm_defs');
        moduleNames.taken.add('__lm_register');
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
    // Diagnose unsupported services before rendering their channel/socket types.
    for (const i of reachable) {
        const task =
            (i.op === 'global' || i.op === 'native') &&
            runtimeDefinition(program, i.instance.definition).startsWith('native/') &&
            taskNatives.has(runtimeDefinition(program, i.instance.definition).slice(7));
        if ((i.op === 'call' && i.detached) || task) {
            if (!suspending)
                throw new BackendDiagnostic(
                    'unsupported-import',
                    'Tasks and channels require suspending mode',
                );
            if (i.op === 'call' && i.detached) continue;
        }
        if (
            (i.op === 'global' || i.op === 'native') &&
            runtimeDefinition(program, i.instance.definition).startsWith('native/')
        )
            requireImport(runtimeDefinition(program, i.instance.definition), 'ts');
    }
    const required = new Map<string, Set<string>>([...units].map(([id]) => [id, new Set()]));

    // Propagate only actual dictionary uses; a numeric bound alone adds no parameter.
    let changed = true;
    while (changed) {
        changed = false;
        for (const [id, u] of units)
            for (const i of [...walk(u.entry), ...u.functions.flatMap((f) => walk(f.body))]) {
                if (i.op !== 'global' && i.op !== 'native') continue;
                const instance = i.instance;
                const wanted = needsNumeric(instance.definition.slice(7))
                    ? instance.arguments.map((a) => a.parameter)
                    : [...(required.get(instance.definition) ?? [])];
                for (const p of wanted) {
                    const t = instance.arguments.find((a) => a.parameter === p)?.type;
                    if (t?.tag === 'variable' && !required.get(id)!.has(t.id)) {
                        required.get(id)!.add(t.id);
                        changed = true;
                    }
                }
            }
    }
    const dictionary = (t: SemanticType): string =>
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
    /** Canonical identity when `type` is a platform resource, otherwise undefined. */
    const resourceIdentity = (type: SemanticType): string | undefined =>
        type.tag === 'con' && program.nominalTypes?.some((n) => n.name === type.name && n.resource)
            ? type.name
            : undefined;
    // The export boundary is deliberately narrow: ordinary generic signatures over data,
    // with no lenses (but see below), thrown errors, dependencies, or returned linear closures.
    // An exact Int argument is wrapped to 64 bits; a default one must already be a safe integer.
    // The one lens a host may pass in is a call-scoped borrow of a resource (host-owned
    // lending): a bare handle at the public signature, a lens only inside the program.
    const borrowedHandle = (a: SemanticFlow): boolean =>
        a.tag === 'flow' && a.lensMode !== 'own' && resourceIdentity(a.read) !== undefined;
    // The reference interface (ABI 3) also lets a host lend a call-scoped place for `~T`: the
    // wrapper hands the host's lens to the program untouched and the host restores it afterwards.
    // An owned lens, a lens of another type and a lens result stay rejected below.
    const borrowedPlace = (a: SemanticFlow): boolean =>
        options.reference !== undefined &&
        a.tag === 'flow' &&
        a.lensMode !== 'own' &&
        a.replaceable !== false &&
        resourceIdentity(a.read) === undefined &&
        !containsFlow(a.read);
    const runtimeNames = library
        ? (options.runtimeExports ?? new Set<string>())
        : new Set<string>();
    const exportNames = new Set<string>();
    const wrappers: string[] = [];
    /**
     * The program imports its hosted operations from a module of the host. The first entry call
     * checks that they all exist. Importing the program is too early for that: a host module that
     * imports the program back has not run yet.
     */
    const checksHost =
        library &&
        !js &&
        !options.reference &&
        options.hostModule !== undefined &&
        !!options.hostOperations?.size;
    const factoryExports: string[] = [];
    for (const spec of exportSpecs) {
        const unit = exportedUnit(spec)!;
        const signature = unit.signature;
        const rootClosure = unit.entry.instructions.find((i) => i.op === 'closure');
        const rootFunction =
            rootClosure?.op === 'closure' &&
            unit.functions.find((f) => f.id === rootClosure.function);
        const publicParameters = rootFunction
            ? localNames(moduleNames, unit, rootFunction).parameters
            : [];
        const t = signature.type;
        const reject = (why: string): never => {
            throw new BackendDiagnostic('ts-export', `Cannot export ${spec.name}: ${why}`);
        };
        if (t.tag !== 'fn') reject('it is not a function');
        const fn = t as SemanticType & { tag: 'fn' };
        if (
            fn.args.some((a) => !borrowedHandle(a) && !borrowedPlace(a) && containsFlowValue(a)) ||
            containsFlowValue(fn.result)
        )
            reject(
                options.reference
                    ? 'an owned lens, a lens result or a nested lens crosses the module boundary'
                    : 'a lens crosses the module boundary',
            );
        if (
            [...fn.args.filter((a) => !borrowedHandle(a) && !borrowedPlace(a)), fn.result].some(
                (flow) =>
                    flow.tag === 'flow'
                        ? resourceIdentity(flow.read) !== undefined
                        : resourceIdentity(flow.value) !== undefined,
            )
        )
            reject('a resource crosses the module boundary');
        const thrown = throwsOf(fn);
        if (thrown)
            reject(`it can throw ${thrown.join(', ') || 'errors'}, which a host cannot catch yet`);
        if (fn.needs) {
            const names = fn.needs.tag === 'needs' ? fn.needs.entries.map((e) => e.name) : [];
            reject(
                `it needs ${names.join(', ') || 'dependencies'}, which a host cannot supply yet`,
            );
        }
        if (fn.result.tag === 'plain' && holdsLinearClosure(fn.result.value))
            reject('it returns a closure that must be called, which a host could drop instead');
        const quantified = signature.quantified;
        const chosen = spec.typeArguments;
        if (chosen && chosen.length !== quantified.length)
            reject(`it takes ${quantified.length} type argument(s), not ${chosen.length}`);
        const dictParams = [...required.get(unit.definition!)!];
        if (dictParams.length && !chosen)
            reject('it needs a numeric dictionary, so exporting it requires typeArguments');
        const publicName = identifier(spec.name);
        if (
            exportNames.has(publicName) ||
            publicName === 'main' ||
            publicName === 'disposalCount' ||
            publicName === 'startProgram' ||
            publicName === 'setHost' ||
            publicName === 'program' ||
            (options.reference !== undefined &&
                (publicName === 'values' || publicName === 'createProgram')) ||
            runtimeNames.has(publicName)
        )
            reject(`the public name ${publicName} is already taken`);
        exportNames.add(publicName);
        const substitution = new Map<string, SemanticType>();
        if (chosen) quantified.forEach((p, k) => substitution.set(p, chosen[k]!));
        const sub = (value: SemanticType) => mapSemantic(value, (id) => substitution.get(id));
        const subFlow = (value: SemanticFlow) =>
            mapSemanticFlow(value, (id) => substitution.get(id));
        const normalize = (expr: string, value: SemanticFlow): string => {
            if (value.tag === 'flow') return expr;
            const valueType = sub(value.value);
            return valueType.tag === 'con' && valueType.name === 'Int'
                ? exact
                    ? `BigInt.asIntN(64, ${expr})`
                    : `checkedInt(${expr})`
                : expr;
        };
        const variableType = (p: string): SemanticType => ({
            tag: 'variable',
            id: p,
            rigid: false,
        });
        const dictionaries = dictParams.map((p) => dictionary(sub(variableType(p))));
        const typeArguments = quantified.length
            ? `<${quantified.map((p) => (chosen ? type(sub(variableType(p))) : name(p))).join(', ')}>`
            : '';
        // A borrowed resource arrives as its bare handle; the program sees the ordinary lens over
        // the one-case resource wrapper, which only this call can reach.
        const wire = options.boundary?.exports.find(
            (entry) => entry.symbol === spec.name,
        )?.signature;
        const publicParameter = (k: number) =>
            wire?.parameters[k] && needsAdapter(wire.parameters[k]!)
                ? wire.parameters[k]
                : undefined;
        const publicResult = wire && needsAdapter(wire.result) ? wire.result : undefined;
        const referenceSignature = options.reference?.exports.get(spec.name);
        const argument = (a: SemanticFlow, k: number): string => {
            const plan = publicParameter(k);
            // The reference interface hands the program's runtime value over unchanged; the public
            // declaration and the internal type describe one layout, and the cast only bridges the
            // two spellings (a vector, an opaque nominal) without touching the value.
            if (referenceSignature && !borrowedHandle(a))
                return normalize(cast(publicParameters[k]!, flow(subFlow(a)), true), subFlow(a));
            return borrowedHandle(a)
                ? `rt.cell<unknown, unknown>({tag: ${q(resourceIdentity((a as SemanticFlow & { tag: 'flow' }).read)!)}, items: [${publicParameters[k]}]}) as any`
                : plan
                  ? fromPublic(plan, publicParameters[k]!, q(`${spec.name} parameter ${k}`))
                  : normalize(publicParameters[k]!, subFlow(a));
        };
        const call = `${name(unit.definition!)}${typeArguments}(${[
            ...dictionaries,
            ...fn.args.map(argument),
        ].join(',')})`;
        const clean = quantified.map(name);
        // In suspending mode the definition is a generator. The exported wrapper drives the
        // program's scheduler to completion, so a host gets an ordinary value and language
        // control flow, not a half-run generator. A host that needs to answer input requests
        // must call `setHost` first; that keeps the exported signature free of host plumbing.
        const result = flow(subFlow(fn.result));
        // A host is given a value of its own: a constant's is the program's, shared and frozen.
        const ran = suspending ? `rt.runProgram(${call}) as ${result}` : call;
        const internal = unit.constant ? `rt.copy(${ran})` : ran;
        const run = referenceSignature
            ? cast(`(${internal})`, referenceSignature.result, true)
            : publicResult
              ? toPublic(publicResult, `(${internal})`)
              : internal;
        const body = options.entryGuard
            ? `${checksHost ? '__lm_check_host(); ' : ''}if (entryActive) throw new LifecycleError('entry is not available'); entryActive = true; try { return ${run}; } finally { entryActive = false; }`
            : `${checksHost ? '__lm_check_host(); ' : ''}return ${run};`;
        // The reference interface (ABI 3) builds the program inside a factory: the wrapper is a
        // local function the factory returns, bound to that instance's runtime and entry guard.
        if (options.reference) factoryExports.push(`${q(spec.name)}: ${publicName}`);
        const wrapper = `${options.reference ? '' : 'export '}function ${publicName}${chosen || !quantified.length ? '' : `<${clean.join(', ')}>`}(${fn.args
            .map(
                (a, k) =>
                    `${publicParameters[k]}: ${referenceSignature ? referenceSignature.parameters[k]! : borrowedHandle(a) ? 'bigint' : publicParameter(k) ? tsWireType(publicParameter(k)!, true) : flow(subFlow(a))}`,
            )
            .join(
                ', ',
            )}): ${referenceSignature ? referenceSignature.result : publicResult ? tsWireType(publicResult) : result} { ${body} }`;
        wrappers.push(wrapper);
    }
    const { literal, native, nativeExpression } = scalarLowering(
        exact,
        flow,
        dictionary,
        cast,
        suspending,
        js,
    );
    /** Reference interface: each distinct hosted-call shim, hoisted into the program factory. */
    const hostShims = new Map<string, string>();
    /** Host operations see a bare handle, never the internal wrapper or a lens object. */
    const hostArgument = (expr: string, flow: SemanticFlow): string => {
        if (flow.tag === 'flow') {
            const id = resourceIdentity(flow.read);
            return id ? `((${expr}.peek()${js ? '' : ' as any'}).items[0])` : expr;
        }
        const id = resourceIdentity(flow.value);
        return id ? `((${expr}${js ? '' : ' as any'}).items[0])` : expr;
    };
    const hostResult = (expr: string, flow: SemanticFlow): string => {
        const value = flow.tag === 'flow' ? flow.read : flow.value;
        const id = resourceIdentity(value);
        return id ? `({tag: ${q(id)}, items: [${expr}]${asConst}})` : expr;
    };
    const global = (i: Instance): string => {
        const resolved = runtimeDefinition(program, i.definition);
        if (resolved.startsWith('native/')) return native({ ...i, definition: resolved });
        // A selected platform's hosted operation is an ordinary import from the host module;
        // it never becomes a runtime native or an executable Laminar body.
        const hostSymbol = options.hostOperations?.get(i.definition);
        if (hostSymbol) {
            // The reference interface reads the instance's operations once, when the program is
            // created (`__lm_ops`); the other interfaces call the static host module's export.
            const host = options.reference
                ? `__lm_ops[${q(hostSymbol)}]`
                : `(__laminar_host${js ? '' : ' as any'})[${q(hostSymbol)}]`;
            if (i.type.tag !== 'fn') return host;
            const t = i.type;
            const wire = options.boundary?.hosts.find((entry) => entry.definition === i.definition);
            const label = q(`hosted ${hostSymbol}`);
            const wireArguments = t.args.map((_, k) => {
                const plan = wire?.signature.parameters[k];
                return plan && needsAdapter(plan) ? plan : undefined;
            });
            const wireResult =
                wire && needsAdapter(wire.signature.result) ? wire.signature.result : undefined;
            const wireErrors = (wire?.signature.errors.cases ?? []).filter((entry) =>
                entry.payload.some(needsAdapter),
            );
            const args = t.args.map((argument, k) =>
                wireArguments[k]
                    ? toPublic(wireArguments[k]!, `a${k}`)
                    : hostArgument(`a${k}`, argument),
            );
            const result = wireResult
                ? fromPublic(wireResult, 'r', `${label} + " result"`)
                : hostResult('r', t.result);
            // The reference interface keeps the hosted error protocol: the host throws a
            // `LaminarThrow` of a declared case and the payload reaches the program's `catch` by
            // reference. A case the signature does not declare could only fall through every arm
            // of the program's `catch`, so it fails here, by name, as the other refused host
            // results do. An operation that declares no case has no `catch` to fall through:
            // its call stays a direct, unwrapped host call.
            const declaredErrors = options.reference?.hostErrors.get(i.definition)?.length
                ? options.reference.hostErrors.get(i.definition)
                : undefined;
            if (
                !declaredErrors &&
                args.every((argument, k) => argument === `a${k}`) &&
                result === 'r' &&
                !wireErrors.length
            )
                return host;
            const converters = wireErrors
                .map(
                    (entry) =>
                        `[${q(entry.name)}, [${entry.payload.length}, (items: any[], p: string): unknown[] => [${entry.payload
                            .map((plan, index) =>
                                needsAdapter(plan)
                                    ? fromPublic(
                                          plan,
                                          `__lm_prop(items, ${index}, p)`,
                                          `p + ${q(`.items[${index}]`)}`,
                                      )
                                    : `items[${index}]`,
                            )
                            .join(', ')}]] as const]`,
                )
                .join(', ');
            const call = declaredErrors
                ? `let r: any; try { r = f(${args.join(', ')}); } catch (error) { throw __lm_hosted_error(error, ${q(declaredErrors)}, ${label}); }`
                : wireErrors.length
                  ? `let r: any; try { r = f(${args.join(', ')}); } catch (error) { throw __lm_thrown(error, new Map([${converters}]), ${label} + " error"); }`
                  : `const r = f(${args.join(', ')});`;
            // The annotation keeps the shim's public shape identical to the internal
            // function type the caller sees, so the surrounding call needs no changes.
            const parameters = t.args
                .map((argument, k) => `a${k}${annotation(flow(argument))}`)
                .join(',');
            const shim = `((f${annotation('any')}) => (${parameters})${annotation(
                flow(t.result),
            )} => { ${call} return ${result}; })(${host})`;
            if (!options.reference) return shim;
            // Built once per program instance, not once per use or per entry.
            let hoisted = hostShims.get(shim);
            if (!hoisted) {
                hoisted = `__lm_host_${hostShims.size}`;
                hostShims.set(shim, hoisted);
            }
            return hoisted;
        }
        const u = units.get(i.definition);
        if (!u) return fail(`Unknown definition ${i.definition}`);
        if (i.type.tag !== 'fn') return fail('Definition is not callable');
        const t = i.type;
        const ds = [...required.get(i.definition)!].map((p) =>
            dictionary(i.arguments.find((a) => a.parameter === p)!.type),
        );
        const ts = u.signature.quantified.map((p) =>
            type(i.arguments.find((a) => a.parameter === p)!.type),
        );
        // Instantiation expressions retain the Instance even when contextual inference
        // would choose a different generic instantiation. JavaScript needs only the name.
        // Hot mode resolves the entry through the caller's definition table, so a call site
        // compiled in an earlier generation reaches the current body for its fingerprint.
        const entry = hot ? `__lm_defs[${q(tableKey(u))}]` : name(i.definition);
        if (!ds.length) return entry + typeArgs(ts);
        const captured = ds.map((_, k) => `dict${k}`);
        const reference = `((${t.args.map((a, k) => `a${k}${annotation(flow(a))}`).join(',')}) => ${entry}${typeArgs(ts)}(${[...captured, ...t.args.map((_, k) => `a${k}`)].join(',')}))`;
        return `((${[...required.get(i.definition)!].map((p, k) => `${captured[k]}${annotation(`Num<${type(i.arguments.find((a) => a.parameter === p)!.type)}>`)}`).join(',')})=>${reference})(${ds})`;
    };
    type FunctionPlan = {
        tail: boolean;
        pending: boolean;
        context: boolean;
        owned: boolean;
        continuations: Set<string>;
        cells: Set<string>;
    };
    // Mirror only the constructs that block() lowers in tail position. Ordinary
    // nested calls/injections restore themselves and do not require exit machinery.
    const functionPlan = (f: IRFunction, declaration?: string): FunctionPlan => {
        const instructions = walk(f.body);
        const owns = (steps: readonly UnwindStep[]) => steps.some((c) => c.kind === 'end');
        const owned =
            f.parameters.some((_, k) => {
                const t = f.type.args[k];
                return t?.tag === 'flow' && t.lensMode === 'own';
            }) ||
            f.captures.some((c) => c.lens) ||
            instructions.some(
                (i) =>
                    (i.op === 'give' && 'place' in i.from) ||
                    ('unwind' in i && owns(i.unwind ?? [])) ||
                    nestedBlocks(i).some((b) => owns(b.cleanup)) ||
                    ((i.op === 'case' || i.op === 'case-focus') &&
                        i.cases.some((c) => owns(c.setup ?? []) || owns(c.restored ?? []))),
            ) ||
            owns(f.body.cleanup);
        const plan: FunctionPlan = {
            tail: false,
            pending: false,
            context: false,
            owned,
            continuations: new Set(),
            cells: new Set(f.captures.map((c) => c.place)),
        };
        const storage = optimized.facts.storage.find((s) => s.root === f.body)!;
        (options.debug ? storage.debugCells : storage.releaseCells).forEach((p) =>
            plan.cells.add(p),
        );
        const active = (steps: IRBlock['cleanup']) =>
            cleanupPermissions(steps, new Map()).some(
                (c) => c.release === 'retain' || !!options.debug,
            );
        const instances = new Map(
            instructions.flatMap((i) =>
                i.op === 'global' ? [[i.out.id, i.instance] as const] : [],
            ),
        );
        const visitTail = (b: IRBlock, after: boolean): void => {
            const i = b.instructions.find((i) => 'out' in i && i.out.id === b.result);
            if (!i) return;
            const close = active(b.cleanup) || after;
            if (i.op === 'inject') {
                plan.context = plan.pending = true;
                visitTail(i.body, false);
            } else if (i.op === 'scope') visitTail(i.body, close);
            else if (i.op === 'case' || i.op === 'case-focus')
                i.cases.forEach((c) =>
                    visitTail(c.body, close || active(c.setup ?? []) || active(c.restored ?? [])),
                );
            else if (
                i.op === 'call' &&
                declaration &&
                instances.get(i.callee)?.definition === declaration
            ) {
                plan.tail = true;
                const t = instances.get(i.callee)!.type;
                if (
                    close ||
                    ((options.debug ||
                        instructionFacts.get(i)?.call?.checkedThrow.arguments !== 'empty') &&
                        t.tag === 'fn' &&
                        t.args.some((a) => a.tag === 'flow' && a.lensMode !== 'own')) ||
                    effectiveUnwind(i).some((c) => c.kind === 'discard' || active([c]))
                ) {
                    plan.pending = true;
                    plan.continuations.add(i.out.id);
                }
            }
        };
        if (declaration) visitTail(f.body, !!options.debug && owned);
        return plan;
    };
    const functionCode = (
        u: IRUnit,
        f: IRFunction,
        declaration?: string,
        entryName?: string,
    ): string => {
        const plan = functionPlan(f, declaration);
        const functionInstructions = walk(f.body);
        // What a read-only lens is of may be shared, or a frozen constant, so nothing is ever
        // replaced through one: not what it read, and not in the shape a callee would want.
        const reading = readOnlyLenses(u, f.body, f);
        const { names: localsNames, parameters: parameterNames } = localNames(moduleNames, u, f);
        const spelling = (id: string) =>
            typeNames.get(id) ?? moduleNames.names.get(id) ?? localsNames.get(id);
        const recipes = new Map<string, Expression>();
        const reference = (id: string): Expression =>
            recipes.get(id) ?? { kind: 'reference', id, spelling: spelling(id) };
        const name = (id: string): string => printExpression(reference(id));
        // Emit a proven reader's body from the definition's own (possibly generic) signature.
        // `decision.element` is the concrete seed type at the proven call sites, which would
        // disagree with the generic signature, so unwrap the definition parameter instead.
        const readerValueType = (value: SemanticFlow | undefined): SemanticType | undefined =>
            value?.tag === 'flow' ? value.read : value?.tag === 'plain' ? value.value : undefined;
        const fastReaderBody = (decision: AccessDecision): string | undefined => {
            const shape = decision.shape;
            const valueType = readerValueType(f.type.args[shape.valueParameter]);
            const lens = parameterNames[shape.valueParameter];
            if (!valueType || !lens) return undefined;
            if (shape.kind === 'vector-field') {
                const at = parameterNames[shape.indexParameter];
                const element =
                    valueType.tag === 'con' &&
                    valueType.name === 'Vector' &&
                    valueType.args.length === 1
                        ? valueType.args[0]
                        : undefined;
                const fieldType = element?.tag === 'tuple' ? element.items[shape.field] : undefined;
                if (!at || !element || !fieldType) return undefined;
                const guard =
                    shape.guard === 'nonnegative-index'
                        ? `if(${at}<0)return ${literal({ int: '0' })};`
                        : '';
                return `${guard}return rt.scalarRead${typeArgs([type(fieldType)])}(rt.readElement${typeArgs([type(element)])}(${at},${lens},${exact}),[${shape.field}]);`;
            }
            const fieldType = valueType.tag === 'tuple' ? valueType.items[shape.field] : undefined;
            if (!fieldType) return undefined;
            return `return rt.scalarRead${typeArgs([type(fieldType)])}(${lens}.peek(),[${shape.field}]);`;
        };
        // A fast body replaces everything the ordinary prologue would declare, so only an
        // unowned, non-tail, non-pending, context-free plan may use it.
        const reader = declaration ? vectorAccess?.fastReader(declaration) : undefined;
        const fast =
            reader && !plan.owned && !plan.tail && !plan.pending && !plan.context
                ? reader
                : undefined;
        const fastBody = fast ? fastReaderBody(fast) : undefined;
        const terminalMoves = new Set<Instruction>();
        if (!options.debug && !plan.tail && !plan.pending && !plan.owned) {
            const storage = optimized.facts.storage.find((s) => s.root === f.body)!;
            storage.releaseTerminalMoves.forEach((i) => terminalMoves.add(i));
            storage.releaseDirectPlaces.forEach((place) => plan.cells.delete(place));
        }
        const storageFacts = optimized.facts.storage.find((s) => s.root === f.body)!;
        const typedPlaces = new Map(
            !options.debug && !plan.tail && !plan.owned
                ? storageFacts.releaseTypedPlaces.map((p) => [p.place, p.type] as const)
                : [],
        );
        const directParameters = new Set<string>();
        f.parameters.forEach((p, k) => {
            if (
                !p.lensPlace &&
                p.pattern.kind === 'bind' &&
                // A fast body references parameters directly and has no `let` prologue.
                (fastBody !== undefined || (!plan.cells.has(p.pattern.slot.place) && !plan.tail))
            ) {
                const id = p.pattern.slot.place;
                directParameters.add(id);
                recipes.set(id, { kind: 'reference', id, spelling: parameterNames[k]! });
            }
        });
        const directLensParameters = new Set<string>();
        f.parameters.forEach((p, k) => {
            if (
                p.lensPlace &&
                (fastBody !== undefined || (!options.debug && !plan.tail && !plan.owned))
            ) {
                directLensParameters.add(p.lensPlace);
                recipes.set(p.lensPlace, {
                    kind: 'reference',
                    id: p.lensPlace,
                    spelling: parameterNames[k]!,
                });
            }
        });
        const lensPlaces = new Set(f.parameters.flatMap((p) => (p.lensPlace ? [p.lensPlace] : [])));
        const symbolicPlaces = new Map<string, SymbolicView>();
        const symbolicLoans = new Map<string, Extract<SymbolicView, { kind: 'focus' }>>();
        const symbolicValues = new Map<string, SymbolicView>();
        const locals = new Set<string>(f.captures.map((c) => c.place));
        f.captures.filter((c) => c.lens).forEach((c) => lensPlaces.add(c.place));
        const placeTypes = new Map<string, SemanticType>();
        f.parameters.forEach((p, k) => {
            if (p.lensPlace) {
                const t = f.type.args[k]!;
                if (t.tag === 'flow') placeTypes.set(p.lensPlace, t.read);
            }
        });
        f.captures.forEach((c) => placeTypes.set(c.place, c.type));
        const pathOf = (s: SlotRef): (string | number)[] => {
            let t = placeTypes.get(s.place);
            const path: (string | number)[] = [];
            for (const step of s.path) {
                const wrap = t && wrapperStep(program.imports, t, step);
                if (wrap) {
                    path.push('items', 0);
                    t = wrap.held;
                } else if (step === UNWRAP) {
                    // The verifier already proved this is a wrapper projection. A prior
                    // type-changing write may have changed its held type since binding.
                    path.push('items', 0);
                    t = undefined;
                } else {
                    path.push(step);
                    t =
                        t?.tag === 'tuple'
                            ? t.items[step as number]
                            : t?.tag === 'record'
                              ? t.fields.find((f) => f.name === step)?.type
                              : undefined;
                }
            }
            return path;
        };
        const slot = (s: SlotRef, t: SemanticType, w: SemanticType = t): string => {
            if (!directLensParameters.has(s.place) && !symbolicPlaces.has(s.place))
                locals.add(s.place);
            const symbolic = symbolicPlaces.get(s.place);
            if (symbolic?.kind === 'focus') {
                symbolic.adapter ??= {
                    name: spelling(`${s.place}/view-adapter`),
                    source: `rt.ref${typeArgs([type(symbolic.read)])}(()=>${name(s.place)},v=>{${name(s.place)}=v})`,
                };
                const root = symbolic.adapter.name;
                return s.path.length
                    ? `rt.project${typeArgs([type(t), type(w)])}(${root},${q(pathOf(s))})`
                    : root;
            }
            const storage = lensPlaces.has(s.place)
                ? directLensParameters.has(s.place)
                    ? name(s.place)
                    : `(${cast(name(s.place), 'Lens<unknown,unknown>')})`
                : undefined;
            if (!s.path.length && !s.permit) {
                if (storage) return `rt.borrow${typeArgs([type(t), type(w)])}(${storage},[])`;
                const typed = typedPlaces.get(s.place);
                return `rt.ref${typeArgs([type(t), type(w)])}(()=>${typed ? name(s.place) : cast(name(s.place), `(${type(t)}) | Empty`)},v=>{${name(s.place)}=v})`;
            }
            if (storage)
                return `rt.borrow${typeArgs([type(t), type(w)])}(${storage},${q(pathOf(s))})`;
            return `rt.project${typeArgs([type(t), type(w)])}(rt.ref${typeArgs(['unknown', 'unknown'])}(()=>${storage ? storage + '.peek()' : name(s.place)},v=>{${storage ? storage + '.replace(v)' : name(s.place) + '=v'}}),${q(pathOf(s))})`;
        };
        const { bind, test, view, rebuild } = patternLowering(
            literal,
            type,
            cast,
            name,
            (place, t) => {
                placeTypes.set(place, t);
                if (!plan.cells.has(place)) return 'const ';
                locals.add(place);
            },
            (t) => reportingDescriptor(t, descriptors),
            (e) => (options.debug || !optimized.passesEnabled ? `rt.dispose(${e});` : `${e};`),
        );
        const values = new Map<string, SemanticFlow>();
        for (const i of functionInstructions) {
            if ('out' in i) values.set(i.out.id, i.out.type);
            if (i.op === 'try') values.set(i.caught.id, i.caught.type);
        }
        const materialize = (v: string, t: SemanticType): string =>
            t.tag === 'tuple'
                ? t.items.length
                    ? `[${t.items.map((x, k) => materialize(`(${v})[${k}]`, x))}]`
                    : 'null'
                : t.tag === 'record'
                  ? `{...(${v}),${t.fields.map((f) => `[${q(f.name)}]:${materialize(`(${v})[${q(f.name)}]`, f.type)}`)}}`
                  : v;
        // Suspended work yields; direct code calls the synchronous form.
        const finishLens = (value: string) =>
            suspending ? `yield* rt.endLens(${value});` : `${value}.finish();`;
        const finishView = (id: string): string => {
            const v = symbolicValues.get(id);
            return v?.kind === 'aggregate'
                ? v.borrowed
                    ? ''
                    : v.items.map(finishView).join('')
                : finishLens(name(id));
        };
        const endOwned = (place: string) =>
            suspending
                ? `yield* rt.endOwned(ownedState,${q(place)});`
                : `ownedState.end(${q(place)});`;
        const wrap = (body: string) =>
            suspending ? `yield* (function*(){${body}})()` : `(()=>{${body}})()`;
        const closeFn = (body: string) => (suspending ? `function*(){${body}}` : `()=>{${body}}`);
        const pendingEntry = (
            ok: string,
            lens: string,
            prepare: string,
            raised: string,
            sameCompletion = false,
        ) =>
            symbolicViews && sameCompletion
                ? `{const complete=${closeFn(ok)};pending.push({ok:complete,lens:complete,prepare:${closeFn(prepare)},raised:${closeFn(raised)}});}`
                : suspending
                  ? `pending.push({ok:function*(){${ok}},lens:function*(){${lens}},prepare:function*(){${prepare}},raised:function*(){${raised}}});`
                  : `pending.push({ok:()=>{${ok}},lens:()=>{${lens}},prepare:()=>{${prepare}},raised:()=>{${raised}}});`;
        const actions = (steps: IRBlock['cleanup']) =>
            (options.debug
                ? steps
                : cleanupPermissions(steps, values)
                      .filter((c) => c.release === 'retain')
                      .map((c) => c.step as IRBlock['cleanup'][number])
            )
                .map((c) =>
                    c.kind === 'release'
                        ? (symbolicLoans.get(c.loan)?.close ??
                          `${options.debug ? `rt.read(${name(c.loan)});` : ''}${finishView(c.loan)}\n`)
                        : c.kind === 'restored'
                          ? options.debug
                              ? `rt.restored(${slot(c.slot, c.type)}.peek());`
                              : ''
                          : c.kind === 'drop-place'
                            ? options.debug
                                ? `rt.dispose(${slot(c.slot, { tag: 'tuple', items: [] })}.replace(EMPTY));`
                                : ''
                            : c.kind === 'end'
                              ? endOwned(c.slot.place)
                              : fail('Cleanup'),
                )
                .join('');
        const unwindActions = (steps: readonly UnwindStep[]) =>
            steps
                // A transparent argument is the caller's own lens handle, not a temporary
                // adapter: an intervening throw must not finish it. The adapter's discard was
                // already a no-op, so dropping the step preserves the original behavior.
                .filter((c) => !(c.kind === 'discard' && vectorAccess?.transparentAcquire(c.value)))
                .map((c) =>
                    c.kind === 'discard'
                        ? values.get(c.value)?.tag === 'flow'
                            ? finishLens(name(c.value))
                            : `rt.dispose(${name(c.value)});`
                        : actions([c]),
                )
                .join('');
        const cleanup = (b: IRBlock) => actions(b.cleanup);
        const instances = new Map(
            functionInstructions.flatMap((i) =>
                i.op === 'global' ? [[i.out.id, i.instance] as const] : [],
            ),
        );
        // Only dictionary-free named globals can bypass their value binding. Native
        // factories and dictionary snapshots keep their original evaluation point.
        const directGlobals = new Map(
            [...instances].filter(
                ([, i]) => units.has(i.definition) && !required.get(i.definition)!.size,
            ),
        );
        const firstClass = new Set<string>();
        const operands = (i: Instruction): string[] => {
            switch (i.op) {
                case 'string':
                    return i.parts.map((p) => p.value);
                case 'tuple':
                case 'construct':
                case 'variant':
                case 'lens-tuple':
                case 'lens-construct':
                case 'lens-variant':
                    return i.items;
                case 'record':
                    return i.parts.flatMap((p) =>
                        p.kind === 'field'
                            ? p.value
                                ? [p.value]
                                : []
                            : 'value' in p.source
                              ? [p.source.value]
                              : [],
                    );
                case 'inject':
                case 'supply':
                case 'widen':
                case 'bind':
                case 'case':
                case 'case-focus':
                case 'throw':
                    return [i.value];
                case 'aslens':
                    return [i.initial];
                case 'swap':
                    return [i.lens, i.value];
                case 'borrow':
                    return [i.lens];
                case 'call':
                    return i.args; // callee references are rendered directly
                case 'native':
                    return i.args;
                case 'closure':
                    return i.captures.map((c) => c.value);
                case 'constant':
                case 'trap':
                case 'need':
                case 'global':
                case 'copy-read':
                case 'scalar-read':
                case 'move':
                case 'acquire':
                case 'give':
                case 'try':
                case 'scope':
                    return [];
                default: {
                    const exhaustive: never = i;
                    return exhaustive;
                }
            }
        };
        const collectUses = (b: IRBlock): void => {
            firstClass.add(b.result);
            for (const i of b.instructions) {
                if (options.debug || i.op !== 'bind' || i.pattern.kind !== 'drop')
                    operands(i).forEach((v) => firstClass.add(v));
                if ('unwind' in i)
                    effectiveUnwind(i).forEach((c) => {
                        if (c.kind === 'discard') firstClass.add(c.value);
                    });
                nestedBlocks(i).forEach(collectUses);
            }
        };
        collectUses(f.body);
        const valueUses = new Map<string, number>();
        countUses(f.body, valueUses);
        const directSwaps = new Map<string, SlotRef>();
        const functionalPlaces = new Set(
            [...focusFacts.values()]
                .filter((f) => focusBacking(f, !symbolicViews) === 'functional')
                .map((f) => f.arm.place),
        );
        const swapUsers = new Map(
            functionInstructions.flatMap((i) => (i.op === 'swap' ? [[i.lens, i] as const] : [])),
        );
        if (!options.debug)
            for (const i of functionInstructions) {
                if (
                    i.op !== 'acquire' ||
                    ((i.slot.path.length || i.slot.permit) &&
                        !functionalPlaces.has(i.slot.place)) ||
                    valueUses.get(i.out.id) !== 1 ||
                    instructionFacts.get(i)?.completion !== 'empty'
                )
                    continue;
                const swap = swapUsers.get(i.out.id);
                if (
                    swap?.op === 'swap' &&
                    (!firstClass.has(swap.out.id) ||
                        (swap.out.type.tag === 'plain' &&
                            swap.out.type.value.tag === 'tuple' &&
                            !swap.out.type.value.items.length))
                )
                    directSwaps.set(i.out.id, i.slot);
            }
        const usedValues = new Set(firstClass);
        const focusedValues = new Set(
            functionInstructions.flatMap((i) =>
                i.op === 'case-focus' && i.cases.every((c) => functionalPlaces.has(c.place))
                    ? [i.value]
                    : [],
            ),
        );
        for (const i of functionInstructions) if (i.op === 'call') usedValues.add(i.callee);
        const callee = (id: string): string => {
            const instance = directGlobals.get(id);
            return instance ? global(instance) : name(id);
        };
        // Immutable backing requires reconstruction, but not a runtime cell or
        // scoped lens. Keep the typed payload and completion until an ABI escape.
        const readView = (id: string): string => {
            const v = symbolicValues.get(id);
            if (v?.kind === 'root' && symbolicPlaces.get(v.root)?.kind === 'focus')
                return cast(`rt.getPath(${name(v.root)},${q(v.path)})`, type(v.read));
            return v?.kind === 'aggregate'
                ? v.tag === undefined
                    ? v.items.length
                        ? `[${v.items.map(readView)}]`
                        : 'null'
                    : `{tag:${q(v.tag)},items:[${v.items.map(readView)}]}`
                : `rt.read(${name(id)})`;
        };
        const restoreView = (id: string, value: string, written: SemanticType): string => {
            const v = symbolicValues.get(id);
            if (reading.lenses.has(id))
                return v?.kind === 'root' && symbolicPlaces.get(v.root)?.kind === 'focus'
                    ? ''
                    : finishView(id);
            if (v?.kind === 'root') {
                const root = symbolicPlaces.get(v.root);
                if (root?.kind === 'focus')
                    return `${name(v.root)}=${cast(`rt.setPath(${name(v.root)},${q(v.path)},${value})`, `${type(root.read)} | Empty`)};`;
            }
            if (v?.kind !== 'aggregate')
                // Generic aggregate ABI types exclude Empty at each child. The
                // verified shape maps the complete rebuilt value to that ABI;
                // TS cannot reduce Exclude<T, Empty> for a quantified T.
                return `${name(id)}.replace(${cast(value, 'never', true)});${finishLens(name(id))}`;
            // The aggregate wrapper has no storage or host effects of its own.
            // Keep source-order writes and then source-order child completion.
            return `{const restored=${cast(value, type(written))};${v.items
                .map((item, k) => {
                    const child = values.get(item);
                    const projected =
                        v.tag === undefined ? `restored[${k}]` : `restored.items[${k}]`;
                    return `${name(item)}.replace(${child?.tag === 'flow' ? cast(projected, type(child.write), true) : projected});`;
                })
                .join('')}${v.borrowed ? '' : v.items.map(finishView).join('')}}`;
        };
        const armStart = (
            c: { pattern: IRPattern } | FocusArm,
            owner: string,
            ownerId: string,
        ): string => {
            if (!('place' in c)) return bind(c.pattern, 'matched');
            const fact = focusFacts.get(c as FocusArm);
            if (focusBacking(fact, !symbolicViews) === 'functional' && fact) {
                const read = focusViewType(c.pattern),
                    write = focusViewType(c.written);
                placeTypes.set(c.place, read);
                typedPlaces.set(c.place, read);
                const reconstruction = restoreView(
                    ownerId,
                    rebuild(c.written, `(${cast(name(c.place), type(write))})`),
                    c.written.type,
                );
                // Branches share one ordered update plan. This is real immutable
                // reconstruction, retained by an escaping selected view; it is
                // neither a payload cell nor a runtime scoped-lens adapter.
                const restore = fact.read.fields.length ? spelling(`${c.loan}/restore`) : undefined;
                const close = restore
                    ? `${suspending ? 'yield* ' : ''}${restore}();`
                    : reconstruction;
                const descriptor: Extract<SymbolicView, { kind: 'focus' }> = {
                    kind: 'focus',
                    place: c.place,
                    read,
                    write,
                    ownership: fact.view,
                    close,
                };
                symbolicPlaces.set(c.place, descriptor);
                symbolicLoans.set(c.loan, descriptor);
                const needsPayload =
                    fact.read.fields.length ||
                    walk(c.body).some(
                        (i) =>
                            ('slot' in i && i.slot.place === c.place) ||
                            (i.op === 'give' && 'loan' in i.from && i.from.loan === c.loan),
                    );
                return (
                    (needsPayload
                        ? `let ${name(c.place)}${annotation(`${type(read)} | Empty`)}=${cast(view(c.pattern, 'matched'), type(read))};`
                        : '') + (restore ? `const ${restore}=${closeFn(reconstruction)};` : '')
                );
            }
            lensPlaces.add(c.place);
            locals.add(c.place);
            placeTypes.set(c.place, focusViewType(c.pattern));
            const vt = type(focusViewType(c.pattern));
            const restored = reading.lenses.has(ownerId)
                ? ''
                : `${owner}.replace(${cast(rebuild(c.written, `(${cast('rt.read(held)', type(focusViewType(c.written)), true)})`), 'never', true)});`;
            const close = restored + finishLens(owner);
            return `const held=rt.cell${typeArgs([vt, 'unknown'])}(${cast(view(c.pattern, 'matched'), vt, true)});const ${name(c.loan)}=rt.scoped(held,${closeFn(close)});${name(c.place)}=${name(c.loan)};`;
        };
        // `plain` orders all continuation work; lens results run `prepare` now
        // (arm setup) and defer `lens` (restoration and crossed block cleanup).
        const blockTrees = new Map<IRBlock, Statement[]>();
        type Completion =
            | { kind: 'return' | 'delegate' | 'discard' }
            | { kind: 'assign'; target: string };
        type After = { plain: string; lens: string; prepare: string; sameCompletion?: boolean };
        const matchTree = (
            i: Extract<Instruction, { op: 'case' | 'case-focus' }>,
            tail: boolean,
            after: After,
            completion: Completion,
        ): Statement => {
            const matchedFlow = values.get(i.value)!;
            const semantic = matchedFlow.tag === 'flow' ? matchedFlow.read : matchedFlow.value;
            const matchedType = type(semantic);
            const matched: Statement = {
                kind: 'variable',
                name: 'matched',
                type: js ? undefined : matchedType,
                value: {
                    kind: 'opaque',
                    source: cast(
                        i.op === 'case-focus' ? readView(i.value) : name(i.value),
                        matchedType,
                    ),
                },
            };
            return {
                kind: 'block',
                body: [
                    matched,
                    ...matchStatements(
                        semantic,
                        program.imports,
                        i.cases.map((c) => {
                            const start = armStart(c, name(i.value), i.value);
                            const source = block(
                                c.body,
                                tail,
                                {
                                    plain:
                                        actions(c.setup ?? []) +
                                        actions(c.restored ?? []) +
                                        after.plain,
                                    lens: actions(c.restored ?? []) + after.lens,
                                    prepare: actions(c.setup ?? []) + after.prepare,
                                    sameCompletion:
                                        !c.setup?.length && after.sameCompletion !== false,
                                },
                                completion,
                            );
                            const view = 'place' in c ? symbolicPlaces.get(c.place) : undefined;
                            const adapter = view?.kind === 'focus' ? view.adapter : undefined;
                            const body: Statement[] = [];
                            if (start) body.push({ kind: 'opaque', source: start });
                            if (adapter)
                                body.push({
                                    kind: 'local',
                                    id: adapter.name,
                                    spelling: adapter.name,
                                    value: { kind: 'opaque', source: adapter.source },
                                });
                            body.push(
                                ...(blockTrees.get(c.body) ?? [
                                    { kind: 'opaque' as const, source },
                                ]),
                            );
                            return {
                                pattern: c.pattern,
                                condition: {
                                    kind: 'opaque' as const,
                                    source: test(c.pattern, 'matched'),
                                },
                                body,
                            };
                        }),
                        completion.kind !== 'assign' && completion.kind !== 'discard',
                    ),
                ],
            };
        };
        const block = (
            b: IRBlock,
            tail = false,
            after: { plain: string; lens: string; prepare: string; sameCompletion?: boolean } = {
                plain: '',
                lens: '',
                prepare: '',
                sameCompletion: true,
            },
            completion:
                | { kind: 'return' | 'delegate' | 'discard' }
                | { kind: 'assign'; target: string } = {
                kind: tail ? 'delegate' : 'return',
            },
        ): string => {
            // A cleanup block can be rendered again under a different completion.
            // Never reuse a tree from an earlier rendering of that same IR block.
            blockTrees.delete(b);
            const statements: Statement[] = [];
            const emit = (source: string) => {
                if (source) statements.push({ kind: 'opaque', source });
            };
            const code = () => {
                const tree = simplifyValues(statements, completion.kind === 'delegate');
                return printStatements(tree);
            };
            for (const i of b.instructions) {
                if (i.op === 'bind') {
                    if (!options.debug && i.pattern.kind === 'drop') continue;
                    if (i.pattern.kind === 'bind' && !plan.cells.has(i.pattern.slot.place)) {
                        placeTypes.set(i.pattern.slot.place, i.pattern.type);
                        recipes.set(i.pattern.slot.place, reference(i.value));
                    } else emit(bind(i.pattern, name(i.value)));
                    continue;
                }
                if (i.op === 'borrow') {
                    const loan = u.loans.find((l) => l.id === i.loan)!;
                    const symbolic = symbolicValues.get(i.lens);
                    if (symbolic?.kind === 'aggregate') {
                        symbolicValues.set(i.loan, symbolic);
                        recipes.set(i.loan, reference(i.lens));
                        if (loan.owners) {
                            symbolicPlaces.set(loan.place, symbolic);
                            lensPlaces.add(loan.place);
                            recipes.set(loan.place, reference(i.lens));
                            const t = values.get(i.lens);
                            if (t?.tag === 'flow') placeTypes.set(loan.place, t.read);
                        }
                        continue;
                    }
                    emit(`const ${name(i.loan)} = ${name(i.lens)};\n`);
                    if (loan.owners) {
                        lensPlaces.add(loan.place);
                        locals.add(loan.place);
                        const borrowedType = values.get(i.lens);
                        if (borrowedType?.tag === 'flow')
                            placeTypes.set(loan.place, borrowedType.read);
                        emit(`${name(loan.place)} = ${name(i.loan)};\n`);
                    }
                    continue;
                }
                values.set(i.out.id, i.out.type);
                if (i.op === 'call')
                    for (const a of i.args) {
                        if (symbolicValues.get(a)?.kind === 'aggregate' && recipes.has(a)) {
                            // Calls are an ABI boundary. Bind once before initialization,
                            // invocation and completion reuse this adapter.
                            emit(
                                `const ${spelling(a)}${annotation(flow(values.get(a)!))}=${name(a)};`,
                            );
                            recipes.delete(a);
                        }
                    }
                if (
                    completion.kind !== 'assign' &&
                    completion.kind !== 'discard' &&
                    b.result === i.out.id
                ) {
                    if (tail && i.op === 'inject' && declaration) {
                        // Keep the injected context across a loop iteration; its continuation
                        // restores/disposes only on normal return or a checked throw.
                        emit(
                            `{const closeNeed=rt.enterNeed(${q(i.name)},${name(i.value)});${pendingEntry(`closeNeed();${cleanup(b) + after.plain}`, `${cleanup(b) + after.lens}`, `closeNeed();${after.prepare}`, 'closeNeed();')}`,
                        );
                        return code() + block(i.body, true) + '}';
                    }
                    if (
                        i.op === 'try' &&
                        !plan.pending &&
                        !cleanup(b) &&
                        !after.plain &&
                        !after.lens &&
                        !after.prepare
                    ) {
                        const body = block(i.body, false, after, completion);
                        const handler = block(i.handler, false, after, completion);
                        statements.push({
                            kind: 'try',
                            body: blockTrees.get(i.body) ?? [{ kind: 'opaque', source: body }],
                            caught: 'error',
                            handler: [
                                {
                                    kind: 'local',
                                    id: i.caught.id,
                                    spelling: spelling(i.caught.id),
                                    type: js ? undefined : flow(i.caught.type),
                                    value: {
                                        kind: 'call',
                                        callee: { kind: 'verbatim-literal', source: 'caughtValue' },
                                        types: js ? undefined : [flow(i.caught.type)],
                                        args: [{ kind: 'verbatim-literal', source: 'error' }],
                                    },
                                },
                                ...(blockTrees.get(i.handler) ?? [
                                    { kind: 'opaque' as const, source: handler },
                                ]),
                            ],
                        });
                        return code();
                    }
                    if (i.op === 'scope') {
                        emit(
                            block(i.body, tail, {
                                plain: cleanup(b) + after.plain,
                                lens: cleanup(b) + after.lens,
                                prepare: after.prepare,
                                sameCompletion: after.sameCompletion,
                            }),
                        );
                        return code();
                    }
                    if (
                        i.op === 'case' &&
                        i.cases.length === 2 &&
                        values.get(i.value)?.tag === 'plain' &&
                        i.cases.every(
                            (c) =>
                                c.pattern.kind === 'literal' &&
                                typeof c.pattern.value === 'boolean' &&
                                !c.setup?.length &&
                                !c.restored?.length,
                        ) &&
                        i.cases[0]!.pattern.kind === 'literal' &&
                        i.cases[1]!.pattern.kind === 'literal' &&
                        i.cases[0]!.pattern.value !== i.cases[1]!.pattern.value &&
                        !cleanup(b) &&
                        !after.plain &&
                        !after.lens &&
                        !after.prepare
                    ) {
                        const bodies = i.cases.map((c) => {
                            const source = block(c.body, tail, after, completion);
                            return blockTrees.get(c.body) ?? [{ kind: 'opaque' as const, source }];
                        });
                        const positive = i.cases[0]!.pattern.value === true;
                        statements.push({
                            kind: 'if',
                            condition: reference(i.value),
                            then: bodies[positive ? 0 : 1]!,
                            otherwise: bodies[positive ? 1 : 0]!,
                        });
                        blockTrees.set(
                            b,
                            simplifyValues(statements, completion.kind === 'delegate'),
                        );
                        return code();
                    }
                    if (i.op === 'case' || i.op === 'case-focus') {
                        statements.push(
                            matchTree(
                                i,
                                tail,
                                {
                                    plain: cleanup(b) + after.plain,
                                    lens: cleanup(b) + after.lens,
                                    prepare: after.prepare,
                                    sameCompletion: after.sameCompletion,
                                },
                                completion,
                            ),
                        );
                        blockTrees.set(
                            b,
                            simplifyValues(statements, completion.kind === 'delegate'),
                        );
                        return code();
                    }
                    if (
                        tail &&
                        i.op === 'call' &&
                        declaration &&
                        instances.get(i.callee)?.definition === declaration
                    ) {
                        const inst = instances.get(i.callee)!;
                        // Phase 4: transparent arguments are staged before any parameter is
                        // rebound, so a permuted forwarding keeps the pre-rebinding handles.
                        const transparentArguments = new Set(
                            i.args.flatMap((_, k) =>
                                vectorAccess?.transparentArgument(i, k) ? [k] : [],
                            ),
                        );
                        const stagedName = (k: number) =>
                            spelling(`${i.out.id}/tail-argument/${k}`);
                        const borrowed = i.args.filter((a, k) => {
                            const t = inst.type.tag === 'fn' ? inst.type.args[k] : values.get(a);
                            return (
                                t?.tag === 'flow' &&
                                t.lensMode !== 'own' &&
                                !transparentArguments.has(k)
                            );
                        });
                        const finish =
                            !options.debug &&
                            instructionFacts.get(i)?.call?.checkedThrow.arguments === 'empty'
                                ? ''
                                : borrowedCompletionOrder(borrowed)
                                      .map(
                                          (a) =>
                                              `${options.debug ? `rt.read(${name(a)});` : ''}${finishLens(name(a))}`,
                                      )
                                      .join('');
                        const unwind = unwindActions(effectiveUnwind(i));
                        // The invocation is tail-positioned, but its borrowed arguments and
                        // crossed scopes still end after the eventual result. Keep those
                        // continuations in heap storage rather than on the JavaScript stack.
                        if (plan.continuations.has(i.out.id))
                            emit(
                                pendingEntry(
                                    `${finish}${cleanup(b) + after.plain}`,
                                    `${finish}${cleanup(b) + after.lens}`,
                                    after.prepare,
                                    `${finish}${unwind}`,
                                    after.sameCompletion !== false,
                                ),
                            );
                        emit(
                            i.args
                                .map((a, k) => {
                                    if (transparentArguments.has(k) || reading.lenses.has(a))
                                        return '';
                                    const t = values.get(a);
                                    return t?.tag === 'flow' &&
                                        (options.debug ||
                                            instructionFacts.get(i)?.call?.materialization[k] !==
                                                'scalar-identity')
                                        ? `${name(a)}.replace(${cast(materialize(`(${cast(name(a) + '.peek()', type(t.read))})`, t.read), type(t.write), true)});`
                                        : '';
                                })
                                .join(''),
                        );
                        // Stage every transparent handle before rebinding, then assign from the
                        // stage. Same-position rebinding is a no-op, and permutation is safe.
                        emit(
                            [...transparentArguments]
                                .map((k) => `const ${stagedName(k)} = ${name(i.args[k]!)};`)
                                .join(''),
                        );
                        emit(
                            i.args
                                .map((a, k) => {
                                    const source = transparentArguments.has(k)
                                        ? stagedName(k)
                                        : name(a);
                                    return `${parameterNames[k]} = ${cast(source, flow(f.type.args[k]!), true)};`;
                                })
                                .join(''),
                        );
                        const ds = [...required.get(declaration!)!];
                        if (ds.length)
                            emit(
                                `[${ds.map((p) => 'num_' + name(p))}] = [${ds.map((p) => `${cast(dictionary(inst.arguments.find((a) => a.parameter === p)!.type), `Num<${name(p)}>`, true)}`)}];`,
                            );
                        return code() + 'continue tail;';
                    }
                }
                let e: string;
                let structured: Expression | undefined;
                switch (i.op) {
                    case 'constant':
                        e = literal(i.value);
                        break;
                    case 'string':
                        e =
                            q(i.head) +
                            i.parts
                                .map((p) => ` + scalarDisplay(${name(p.value)}) + ${q(p.tail)}`)
                                .join('');
                        break;
                    case 'tuple': {
                        const t = i.out.type;
                        e =
                            t.tag === 'plain' && t.value.tag === 'record'
                                ? `{${t.value.fields.map((f, k) => `[${q(f.name)}]: ${name(i.items[k]!)}`)}}`
                                : i.items.length
                                  ? `[${i.items.map(name)}]`
                                  : 'null';
                        break;
                    }
                    case 'record': {
                        const parts = i.parts
                            .map((p) =>
                                p.kind === 'spread'
                                    ? `Object.assign(record,${'value' in p.source ? name(p.source.value) : `rt.move(${slot(p.source.slot, p.type)},true)`});`
                                    : p.op === 'remove'
                                      ? `delete record[${q(p.name)}];`
                                      : `record[${q(p.name)}]=${name(p.value!)};`,
                            )
                            .join('');
                        e = `(()=>{const record${annotation('Record<string,unknown>')}=Object.create(null);${parts}${options.debug ? 'rt.restored(record);' : ''}return ${cast('record', flow(i.out.type), true)};})()`;
                        break;
                    }
                    case 'global':
                        if (directGlobals.has(i.out.id) && !firstClass.has(i.out.id)) continue;
                        e = global(i.instance);
                        break;
                    case 'need':
                        e = `rt.need${typeArgs([flow(i.out.type)])}(${q(i.name)}${
                            i.out.type.tag === 'plain' && i.out.type.mode === 'shared'
                                ? ', true'
                                : ''
                        })`;
                        break;
                    case 'supply':
                        e = `rt.supply(${name(i.value)})`;
                        break;
                    case 'inject':
                        e = suspending
                            ? `yield* rt.inject(${q(i.name)},${name(i.value)},function*(){${block(i.body)}})`
                            : `rt.inject(${q(i.name)},${name(i.value)},()=>{${block(i.body)}})`;
                        break;
                    case 'trap':
                        statements.push({
                            kind: 'throw',
                            value: {
                                kind: 'opaque',
                                source: `new LaminarTrap(${q(i.diagnostic.code)},${q(i.diagnostic.message)}${i.diagnostic.source ? `,${q(i.diagnostic.source)}` : ''})`,
                            },
                        });
                        blockTrees.set(
                            b,
                            simplifyValues(statements, completion.kind === 'delegate'),
                        );
                        return code();
                    case 'throw':
                        emit(unwindActions(effectiveUnwind(i)));
                        statements.push({
                            kind: 'throw',
                            value: {
                                kind: 'new',
                                callee: {
                                    kind: 'verbatim-literal',
                                    source: i.uncaught ? 'LaminarUncaught' : 'LaminarThrow',
                                },
                                args: [reference(i.value)],
                            },
                        });
                        blockTrees.set(
                            b,
                            simplifyValues(statements, completion.kind === 'delegate'),
                        );
                        return code();
                    case 'widen':
                        e = name(i.value);
                        break;
                    case 'construct':
                    case 'variant':
                        e = `{tag:${q(i.name)},items:[${i.items.map(name)}]}`;
                        break;
                    case 'try': {
                        const needed = i.out.type.tag === 'flow' || usedValues.has(i.out.id);
                        const next = needed
                            ? { kind: 'assign' as const, target: spelling(i.out.id) }
                            : { kind: 'discard' as const };
                        if (needed)
                            statements.push({
                                kind: 'declare',
                                spelling: spelling(i.out.id),
                                type: js ? undefined : flow(i.out.type),
                            });
                        const body = block(i.body, false, undefined, next);
                        const handler = block(i.handler, false, undefined, next);
                        statements.push({
                            kind: 'try',
                            body: blockTrees.get(i.body) ?? [{ kind: 'opaque', source: body }],
                            caught: 'error',
                            handler: [
                                {
                                    kind: 'local',
                                    id: i.caught.id,
                                    spelling: spelling(i.caught.id),
                                    type: js ? undefined : flow(i.caught.type),
                                    value: {
                                        kind: 'call',
                                        callee: { kind: 'verbatim-literal', source: 'caughtValue' },
                                        types: js ? undefined : [flow(i.caught.type)],
                                        args: [{ kind: 'verbatim-literal', source: 'error' }],
                                    },
                                },
                                ...(blockTrees.get(i.handler) ?? [
                                    { kind: 'opaque' as const, source: handler },
                                ]),
                            ],
                        });
                        continue;
                    }
                    case 'move': {
                        if (terminalMoves.has(i)) {
                            // Injection lowers to a callback. TypeScript cannot carry an outer
                            // local's definite-value narrowing into that callback; the verified
                            // terminal move still guarantees that its slot is full.
                            recipes.set(
                                i.out.id,
                                !js &&
                                    typedPlaces.has(i.slot.place) &&
                                    functionInstructions.some(
                                        (instruction) => instruction.op === 'inject',
                                    )
                                    ? {
                                          kind: 'opaque',
                                          source: `(${cast(name(i.slot.place), flow(i.out.type))})`,
                                      }
                                    : reference(i.slot.place),
                            );
                            continue;
                        }
                        const t = i.out.type;
                        if (t.tag !== 'plain') return fail('Lens move');
                        const symbolic = symbolicPlaces.get(i.slot.place);
                        if (symbolic?.kind === 'focus') {
                            const root = name(i.slot.place),
                                path = q(pathOf(i.slot));
                            emit(
                                `const ${spelling(i.out.id)}${annotation(type(t.value))}=${cast(`rt.getPath(${root},${path})`, type(t.value))};${root}=${cast(`rt.setPath(${root},${path},EMPTY)`, `${type(symbolic.read)} | Empty`)};`,
                            );
                            continue;
                        }
                        if (
                            !directLensParameters.has(i.slot.place) &&
                            !symbolicPlaces.has(i.slot.place)
                        )
                            locals.add(i.slot.place);
                        e =
                            i.slot.path.length || lensPlaces.has(i.slot.place)
                                ? `rt.move(${!options.debug && !i.slot.path.length && directLensParameters.has(i.slot.place) ? name(i.slot.place) : slot(i.slot, t.value)})`
                                : `(()=>{const value=${cast(name(i.slot.place), type(t.value))};${options.debug ? `rt.restored(value);` : ''}${name(i.slot.place)}=EMPTY;return value;})()`;
                        if (
                            !options.debug &&
                            !i.slot.path.length &&
                            directLensParameters.has(i.slot.place)
                        )
                            structured = {
                                kind: 'call',
                                callee: { kind: 'verbatim-literal', source: 'rt.move' },
                                args: [reference(i.slot.place)],
                            };
                        break;
                    }
                    case 'copy-read':
                    case 'scalar-read': {
                        const t = i.out.type;
                        if (t.tag !== 'plain') return fail('Scalar read type');
                        if (i.op === 'copy-read' && lensPlaces.has(i.slot.place)) {
                            // An opaque incoming lens may observe replace even when the
                            // preparation is identity-shaped. Keep its ABI preparation;
                            // the borrowed adapter owns no parent completion.
                            const adapter = spelling(`${i.out.id}/copy-view`);
                            emit(`const ${adapter}=${slot(i.slot, t.value)};`);
                            if (!reading.places.has(i.slot.place))
                                emit(
                                    `${adapter}.replace(${cast(materialize(`(${cast(adapter + '.peek()', type(t.value))})`, t.value), type(t.value), true)});`,
                                );
                            e = `rt.copy(rt.read(${adapter}))`;
                            if (options.debug) {
                                emit(`const ${name(i.out.id)}=${e};rt.read(${adapter});`);
                                continue;
                            }
                            break;
                        }
                        if (
                            i.op === 'scalar-read' &&
                            !options.debug &&
                            !i.slot.path.length &&
                            !lensPlaces.has(i.slot.place) &&
                            !plan.cells.has(i.slot.place)
                        ) {
                            recipes.set(i.out.id, reference(i.slot.place));
                            continue;
                        }
                        if (
                            plan.cells.has(i.slot.place) &&
                            !directLensParameters.has(i.slot.place) &&
                            !symbolicPlaces.has(i.slot.place)
                        )
                            locals.add(i.slot.place);
                        const base = lensPlaces.has(i.slot.place)
                            ? `(${cast(name(i.slot.place), 'Lens<unknown,unknown>')}).peek()`
                            : name(i.slot.place);
                        e = `rt.scalarRead${typeArgs([type(t.value)])}(${base}${i.slot.path.length ? ',' + q(pathOf(i.slot)) : ''})`;
                        structured = {
                            kind: 'call',
                            callee: { kind: 'verbatim-literal', source: 'rt.scalarRead' },
                            types: js ? undefined : [type(t.value)],
                            args: [
                                lensPlaces.has(i.slot.place)
                                    ? { kind: 'opaque', source: base }
                                    : reference(i.slot.place),
                                ...(i.slot.path.length
                                    ? [
                                          {
                                              kind: 'array' as const,
                                              items: pathOf(i.slot).map((value) => ({
                                                  kind: 'literal' as const,
                                                  value,
                                              })),
                                          },
                                      ]
                                    : []),
                            ],
                        };
                        // A shared read of a plain value is an alias. The value is immutable and
                        // cannot be written through, so a copy is unobservable; only an owned
                        // read (an explicit `dup`/`!`) materializes independent storage.
                        if (i.op === 'copy-read' && t.mode !== 'shared') {
                            e = `rt.copy(${e})`;
                            structured = {
                                kind: 'call',
                                callee: { kind: 'verbatim-literal', source: 'rt.copy' },
                                args: [structured!],
                            };
                        }
                        break;
                    }
                    case 'acquire': {
                        const t = i.out.type;
                        if (t.tag !== 'flow') return fail('Acquire type');
                        // Phase 4: a proven call argument passes the caller's own lens handle
                        // directly. No adapter (and so no prepare or finish) is created.
                        if (vectorAccess?.transparentAcquire(i.out.id)) {
                            recipes.set(i.out.id, {
                                kind: 'opaque',
                                source: directLensParameters.has(i.slot.place)
                                    ? name(i.slot.place)
                                    : cast(name(i.slot.place), 'Lens<unknown,unknown>'),
                            });
                            continue;
                        }
                        const aggregate = symbolicPlaces.get(i.slot.place);
                        if (aggregate?.kind === 'aggregate' && !i.slot.path.length) {
                            symbolicValues.set(i.out.id, {
                                ...aggregate,
                                borrowed: true,
                                ownership: instructionFacts.get(i)?.ownership,
                            });
                            recipes.set(i.out.id, {
                                kind: 'opaque',
                                source: `rt.borrow${typeArgs([type(t.read), type(t.write)])}(${name(i.slot.place)},[])`,
                            });
                            continue;
                        }
                        symbolicValues.set(i.out.id, {
                            kind: 'root',
                            root: i.slot.place,
                            path: pathOf(i.slot),
                            read: t.read,
                            ownership: instructionFacts.get(i)?.ownership,
                        });
                        if (directSwaps.has(i.out.id)) continue;
                        e = slot(i.slot, t.read, t.write);
                        if (
                            symbolicPlaces.get(i.slot.place)?.kind === 'focus' &&
                            focusedValues.has(i.out.id) &&
                            valueUses.get(i.out.id) === 1 &&
                            instructionFacts.get(i)?.completion === 'empty'
                        ) {
                            recipes.set(i.out.id, {
                                kind: 'opaque',
                                source: `(${cast(e, flow(i.out.type))})`,
                            });
                            continue;
                        }
                        break;
                    }
                    case 'lens-construct':
                    case 'lens-variant':
                        e = `rt.constructorLens(${q(i.name)},[${i.items.map(name)}]${asConst},${q(reportingDescriptor(i.out.type.tag === 'flow' ? i.out.type.read : i.out.type.value, descriptors))})`;
                        if (symbolicViews) {
                            symbolicValues.set(i.out.id, {
                                kind: 'aggregate',
                                tag: i.name,
                                items: i.items,
                                children: i.items.map(
                                    (id) =>
                                        symbolicValues.get(id) ?? {
                                            kind: 'runtime',
                                            value: name(id),
                                            ownership: instructionFacts.get(i)?.ownership,
                                        },
                                ),
                                ownership: instructionFacts.get(i)?.ownership,
                            });
                            // Creating the aggregate adapter has no reads or effects. Its
                            // children are already evaluated immutable lens references;
                            // defer this public ABI wrapper until it is actually consumed.
                            recipes.set(i.out.id, {
                                kind: 'opaque',
                                source: `(${cast(e, flow(i.out.type))})`,
                            });
                            continue;
                        }
                        break;
                    case 'lens-tuple':
                        e = `rt.tupleLens([${i.items.map(name)}]${asConst})`;
                        if (symbolicViews) {
                            symbolicValues.set(i.out.id, {
                                kind: 'aggregate',
                                items: i.items,
                                children: i.items.map(
                                    (id) =>
                                        symbolicValues.get(id) ?? {
                                            kind: 'runtime',
                                            value: name(id),
                                        },
                                ),
                                ownership: instructionFacts.get(i)?.ownership,
                            });
                            recipes.set(i.out.id, { kind: 'opaque', source: e });
                            continue;
                        }
                        break;
                    case 'give':
                        if ('loan' in i.from && symbolicValues.has(i.from.loan))
                            symbolicValues.set(i.out.id, symbolicValues.get(i.from.loan)!);
                        if ('loan' in i.from && symbolicLoans.has(i.from.loan)) {
                            const v = symbolicLoans.get(i.from.loan)!;
                            e = `rt.scoped(${slot({ place: v.place, path: [] }, v.read, v.write)},${closeFn(v.close)})`;
                        } else
                            e =
                                'loan' in i.from
                                    ? name(i.from.loan)
                                    : cast(`ownedState.give(${q(i.from.place)})`, flow(i.out.type));
                        break;
                    case 'aslens': {
                        const t = i.out.type;
                        if (t.tag !== 'flow') return fail('aslens type');
                        locals.add(i.backing);
                        placeTypes.set(i.backing, t.read);
                        e = wrap(
                            `${name(i.backing)}=${name(i.initial)};return rt.scoped(${slot({ place: i.backing, path: [] }, t.read, t.write)},${closeFn(`${options.debug ? 'rt.dispose(' : ''}${suspending ? `yield* (function*(){${block(i.cleanup)}})()` : `(()=>{${block(i.cleanup)}})()`}${options.debug ? ')' : ''};`)});`,
                        );
                        break;
                    }
                    case 'swap': {
                        const direct = directSwaps.get(i.lens);
                        if (direct) {
                            const symbolic = symbolicPlaces.get(direct.place);
                            if (symbolic?.kind === 'focus') {
                                emit(
                                    `${name(direct.place)}=${cast(`rt.setPath(${name(direct.place)},${q(pathOf(direct))},${name(i.value)})`, `${type(symbolic.read)} | Empty`)};`,
                                );
                            } else if (lensPlaces.has(direct.place)) {
                                statements.push({
                                    kind: 'expression',
                                    value: {
                                        kind: 'call',
                                        callee: {
                                            kind: 'verbatim-literal',
                                            source: `${directLensParameters.has(direct.place) ? name(direct.place) : `(${cast(name(direct.place), 'Lens<unknown,unknown>')})`}.replace`,
                                        },
                                        args: [reference(i.value)],
                                    },
                                });
                            } else {
                                locals.add(direct.place);
                                statements.push({
                                    kind: 'expression',
                                    value: {
                                        kind: 'assign',
                                        target: reference(direct.place),
                                        value: reference(i.value),
                                    },
                                });
                            }
                            recipes.set(i.out.id, { kind: 'literal', value: null });
                            continue;
                        }
                        e = cast(
                            suspending
                                ? `(yield* rt.swapAsync(${name(i.lens)},${name(i.value)}))`
                                : `rt.swap(${name(i.lens)},${name(i.value)})`,
                            flow(i.out.type),
                        );
                        break;
                    }
                    case 'native':
                    case 'call': {
                        const callType =
                            i.op === 'native'
                                ? { tag: 'plain' as const, value: i.instance.type }
                                : values.get(i.callee);
                        const signature =
                            callType?.tag === 'plain' && callType.value.tag === 'fn'
                                ? callType.value
                                : undefined;
                        if (i.op === 'call' && i.detached) {
                            if (!suspending)
                                throw new BackendDiagnostic(
                                    'unsupported-import',
                                    'Detached calls require suspending mode',
                                );
                            const returns = signature?.result;
                            if (
                                returns &&
                                !(
                                    returns.tag === 'plain' &&
                                    (returns.value.tag === 'variable' ||
                                        (returns.value.tag === 'tuple' &&
                                            !returns.value.items.length))
                                )
                            )
                                throw new BackendDiagnostic(
                                    'ts-unsupported',
                                    'A spawned task must return ()',
                                );
                            // Read the task and its arguments here; the call runs on its own.
                            e = `rt.spawnTask(rt.call(${callee(i.callee)},[${i.args.map(name).join(',')}]))`;
                            break;
                        }
                        const callFacts = instructionFacts.get(i)?.call;
                        // Phase 4: these arguments pass the caller's own lens handle, so they
                        // need neither the identity preparation nor a caller-side finish.
                        const transparentArgumentAt = (k: number): boolean =>
                            i.op === 'call' && vectorAccess?.transparentArgument(i, k) === true;
                        const argument = (a: (typeof i.args)[number], k: number): string => {
                            const t = signature?.args[k];
                            return transparentArgumentAt(k) && t?.tag === 'flow'
                                ? cast(name(a), flow(t), true)
                                : name(a);
                        };
                        const initialize = i.args
                            .map((a, k) => {
                                if (transparentArgumentAt(k) || reading.lenses.has(a)) return '';
                                const t = signature?.args[k];
                                return t?.tag === 'flow' &&
                                    (options.debug ||
                                        callFacts?.materialization[k] !== 'scalar-identity')
                                    ? `${name(a)}.replace(${cast(materialize(`(${cast(name(a) + '.peek()', type(t.read))})`, t.read), type(t.write), true)});`
                                    : '';
                            })
                            .join('');
                        const invoke =
                            i.op === 'native'
                                ? printExpression(
                                      nativeExpression(i.instance, i.args.map(reference)),
                                  )
                                : suspending
                                  ? `yield* rt.call(${callee(i.callee)},[${i.args.map(argument).join(',')}])`
                                  : `${callee(i.callee)}(${i.args.map(argument)})`;
                        const borrowed = i.args.filter((_, k) => {
                            const t = signature?.args[k];
                            return (
                                t?.tag === 'flow' &&
                                t.lensMode !== 'own' &&
                                !transparentArgumentAt(k)
                            );
                        });
                        const finish =
                            !options.debug &&
                            instructionFacts.get(i)?.call?.checkedThrow.arguments === 'empty'
                                ? ''
                                : borrowedCompletionOrder(borrowed)
                                      .map(
                                          (a) =>
                                              `${options.debug ? `rt.read(${name(a)});` : ''}${finishLens(name(a))}`,
                                      )
                                      .join('');
                        // An uncaught call carries the callee's error past the unit boundary:
                        // rethrow it as the class no program `catch` accepts.
                        const throwOut = i.uncaught
                            ? 'throw new LaminarUncaught(error.value);'
                            : 'throw error;';
                        if (
                            !initialize &&
                            !finish &&
                            (i.op === 'native' || directGlobals.has(i.callee))
                        ) {
                            const invocation: Expression =
                                i.op === 'native'
                                    ? nativeExpression(i.instance, i.args.map(reference))
                                    : suspending
                                      ? {
                                            kind: 'delegate',
                                            value: {
                                                kind: 'call',
                                                callee: {
                                                    kind: 'verbatim-literal',
                                                    source: 'rt.call',
                                                },
                                                types: js ? undefined : [flow(i.out.type)],
                                                args: [
                                                    {
                                                        kind: 'verbatim-literal',
                                                        source: callee(i.callee),
                                                    },
                                                    {
                                                        kind: 'array',
                                                        items: i.args.map((a, k) =>
                                                            transparentArgumentAt(k)
                                                                ? {
                                                                      kind: 'opaque' as const,
                                                                      source: argument(a, k),
                                                                  }
                                                                : reference(a),
                                                        ),
                                                    },
                                                ],
                                            },
                                        }
                                      : {
                                            kind: 'call',
                                            callee: {
                                                kind: 'verbatim-literal',
                                                source: callee(i.callee),
                                            },
                                            args: i.args.map((a, k) =>
                                                transparentArgumentAt(k)
                                                    ? {
                                                          kind: 'opaque' as const,
                                                          source: argument(a, k),
                                                      }
                                                    : reference(a),
                                            ),
                                        };
                            if (!effectiveUnwind(i).length && !i.uncaught) structured = invocation;
                            else if (
                                i.out.type.tag === 'plain' &&
                                !reportingDescriptor(i.out.type.value, descriptors)
                            ) {
                                statements.push(
                                    {
                                        kind: 'declare',
                                        spelling: spelling(i.out.id),
                                        type: js ? undefined : flow(i.out.type),
                                    },
                                    {
                                        kind: 'try',
                                        body: [
                                            {
                                                kind: 'expression',
                                                value: {
                                                    kind: 'assign',
                                                    target: reference(i.out.id),
                                                    value: invocation,
                                                },
                                            },
                                        ],
                                        caught: 'error',
                                        handler: [
                                            {
                                                kind: 'opaque',
                                                source: `if(!(error instanceof LaminarThrow))throw error;${unwindActions(effectiveUnwind(i))}${throwOut}`,
                                            },
                                        ],
                                    },
                                );
                                continue;
                            }
                        }
                        if (
                            (effectiveUnwind(i).length || finish || i.uncaught) &&
                            i.out.type.tag === 'plain'
                        ) {
                            emit(initialize);
                            statements.push({
                                kind: 'declare',
                                spelling: spelling(i.out.id),
                                type: js ? undefined : flow(i.out.type),
                            });
                            statements.push({
                                kind: 'try',
                                caught: 'error',
                                body: [
                                    {
                                        kind: 'expression',
                                        value: {
                                            kind: 'assign',
                                            target: reference(i.out.id),
                                            value: { kind: 'opaque', source: invoke },
                                        },
                                    },
                                ],
                                handler: [
                                    {
                                        kind: 'opaque',
                                        source: `if(!(error instanceof LaminarThrow))throw error;${finish}${unwindActions(effectiveUnwind(i))}${throwOut}`,
                                    },
                                ],
                            });
                            emit(finish);
                            const descriptor = reportingDescriptor(i.out.type.value, descriptors);
                            if (descriptor)
                                emit(`markReported(${spelling(i.out.id)},${q(descriptor)});`);
                            continue;
                        }
                        if (effectiveUnwind(i).length || finish || i.uncaught) {
                            const unwind = unwindActions(effectiveUnwind(i));
                            const body = `${initialize}let result${annotation(flow(i.out.type))};try {result=${invoke};}catch(error){if(!(error instanceof LaminarThrow))throw error;${finish}${unwind}${throwOut}}${i.out.type.tag === 'flow' ? `return rt.scoped(result,${closeFn(finish)});` : finish + 'return result;'}`;
                            e = suspending
                                ? `yield* (function*(){${body}})()`
                                : `(()=>{${body}})()`;
                        } else {
                            e =
                                suspending && initialize
                                    ? `yield* (function*(){${initialize}return ${invoke};})()`
                                    : initialize
                                      ? `(()=>{${initialize}return ${invoke};})()`
                                      : invoke;
                        }
                        break;
                    }
                    case 'scope': {
                        const needed = i.out.type.tag === 'flow' || usedValues.has(i.out.id);
                        if (needed)
                            statements.push({
                                kind: 'declare',
                                spelling: spelling(i.out.id),
                                type: js ? undefined : flow(i.out.type),
                            });
                        const body = block(
                            i.body,
                            false,
                            undefined,
                            needed
                                ? { kind: 'assign', target: spelling(i.out.id) }
                                : { kind: 'discard' },
                        );
                        statements.push({
                            kind: 'block',
                            body: blockTrees.get(i.body) ?? [{ kind: 'opaque', source: body }],
                        });
                        continue;
                    }
                    case 'case':
                    case 'case-focus': {
                        const needed = i.out.type.tag === 'flow' || usedValues.has(i.out.id);
                        if (needed)
                            statements.push({
                                kind: 'declare',
                                spelling: spelling(i.out.id),
                                type: js ? undefined : flow(i.out.type),
                            });
                        statements.push(
                            matchTree(
                                i,
                                false,
                                { plain: '', lens: '', prepare: '', sameCompletion: true },
                                needed
                                    ? { kind: 'assign', target: spelling(i.out.id) }
                                    : { kind: 'discard' },
                            ),
                        );
                        const descriptor =
                            i.out.type.tag === 'plain'
                                ? reportingDescriptor(i.out.type.value, descriptors)
                                : undefined;
                        if (descriptor && needed)
                            emit(`markReported(${spelling(i.out.id)},${q(descriptor)});`);
                        continue;
                    }
                    case 'closure': {
                        const nested = u.functions.find((v) => v.id === i.function)!;
                        // A factory snapshots values, rather than closing over mutable places.
                        // Dictionaries can change during a self-tail loop, so snapshot them too.
                        // A closure with no state or linear capture is shared by the checker, so
                        // debug builds must not treat every holder as the same affine one.
                        const shareable = options.debug && nested.type.capture === undefined;
                        e = `rt.closure((${nested.captures.map((c, k) => `capture${k}${annotation(c.lens ? `Lens<${type(c.type)},${type(c.lens.write)}>` : type(c.type))}`).join(',')})=>${functionCode(u, nested)},[${i.captures.map((c) => name(c.value))}]${asConst},${nested.captures.some((c) => c.lens)}${shareable ? ',true' : ''})`;
                        const ds = [...(declaration ? required.get(declaration)! : [])];
                        if (ds.length)
                            e = `((${ds.map((p) => `num_${name(p)}${annotation(`Num<${name(p)}>`)}`).join(',')})=>${e})(${ds.map((p) => 'num_' + name(p))})`;
                        break;
                    }
                    default:
                        return fail('Unknown instruction');
                }
                const descriptor =
                    i.out.type.tag === 'plain'
                        ? reportingDescriptor(i.out.type.value, descriptors)
                        : undefined;
                if (descriptor) e = `markReported(${e},${q(descriptor)})`;
                // Recipes only contain immutable, non-observing values. Char construction,
                // numeric dictionaries, calls, reads and allocations stay at this instruction.
                if (
                    !descriptor &&
                    (i.op === 'widen' ||
                        (i.op === 'constant' &&
                            !(
                                typeof i.value === 'object' &&
                                i.value !== null &&
                                'char' in i.value
                            )) ||
                        (i.op === 'global' && directGlobals.has(i.out.id)))
                ) {
                    recipes.set(
                        i.out.id,
                        i.op === 'widen'
                            ? reference(i.value)
                            : { kind: 'verbatim-literal', source: e },
                    );
                    continue;
                }
                let value: Expression = descriptor
                    ? { kind: 'opaque', source: e }
                    : (structured ?? { kind: 'opaque', source: e });
                if (
                    i.op === 'tuple' &&
                    !descriptor &&
                    !(i.out.type.tag === 'plain' && i.out.type.value.tag === 'record')
                )
                    value = i.items.length
                        ? { kind: 'array', items: i.items.map(reference) }
                        : { kind: 'literal', value: null };
                const inferred =
                    !!structured &&
                    structured.kind !== 'opaque' &&
                    i.out.type.tag === 'plain' &&
                    i.out.type.value.tag === 'con' &&
                    ['Int', 'Float', 'Bool', 'U8', 'U32', 'U64', 'Char', 'String'].includes(
                        i.out.type.value.name,
                    );
                if (!usedValues.has(i.out.id) && i.out.type.tag === 'plain') {
                    statements.push({ kind: 'expression', value });
                    continue;
                }
                statements.push({
                    kind: 'local',
                    id: i.out.id,
                    spelling: spelling(i.out.id),
                    type: js || inferred ? undefined : flow(i.out.type),
                    value,
                });
            }
            const isLens = values.get(b.result)?.tag === 'flow';
            const close = cleanup(b) + (isLens ? after.lens : after.plain);
            const settling = tail && declaration && plan.pending;
            const result = settling
                ? `${suspending ? 'yield* ' : ''}settle(${name(b.result)})`
                : name(b.result);
            if (completion.kind === 'discard') {
                // Evaluation has already occurred at its original instruction. Completion
                // is still ordered even though the branch result has no consumer.
                emit((isLens ? after.prepare : '') + close);
                blockTrees.set(b, simplifyValues(statements, false));
                return code();
            }
            if (completion.kind === 'assign') {
                emit(
                    isLens && close
                        ? `${after.prepare}${completion.target}=rt.scoped(${name(b.result)},${closeFn(close)});`
                        : `${isLens ? after.prepare : ''}${close}${completion.target}=${result};`,
                );
                blockTrees.set(b, simplifyValues(statements, false));
                return code();
            }
            if (!close && !settling && !after.prepare) {
                const tree = simplifyValues(
                    [...statements, { kind: 'return', value: reference(b.result) }],
                    completion.kind === 'delegate',
                );
                blockTrees.set(b, tree);
                return printStatements(tree);
            }
            return (
                code() +
                (isLens && close
                    ? `${after.prepare}return ${settling ? `${suspending ? 'yield* ' : ''}settle(` : ''}rt.scoped(${name(b.result)},${closeFn(close)})${settling ? ')' : ''};\n`
                    : (isLens ? after.prepare : '') + close + `return ${result};\n`)
            );
        };
        const params = f.parameters
            .map((p, k) => {
                if (!p.lensPlace)
                    return p.pattern.kind === 'bind' && directParameters.has(p.pattern.slot.place)
                        ? ''
                        : bind(p.pattern, parameterNames[k]!);
                if (directLensParameters.has(p.lensPlace)) return '';
                locals.add(p.lensPlace);
                return `${name(p.lensPlace)} = ${parameterNames[k]};${f.type.args[k]?.tag === 'flow' && f.type.args[k].lensMode === 'own' ? `ownedState.hold(${q(p.lensPlace)},${parameterNames[k]});` : ''}\n`;
            })
            .join('');
        const body =
            fastBody ??
            block(
                f.body,
                !!declaration,
                {
                    plain: options.debug && plan.owned ? 'ownedState.checkExit();' : '',
                    lens: options.debug && plan.owned ? 'ownedState.checkExit();' : '',
                    prepare: '',
                },
                { kind: 'delegate' },
            );
        const captures = f.captures
            .map(
                (c, k) =>
                    `${name(c.place)}=capture${k};${c.lens ? `ownedState.hold(${q(c.place)},capture${k});` : ''}`,
            )
            .join('');
        const ds = declaration
            ? [...required.get(declaration)!].map(
                  (p) => `num_${name(p)}${annotation(`Num<${name(p)}>`)}`,
              )
            : [];
        const args = [
            ...ds,
            ...f.type.args.map((a, k) => `${parameterNames[k]}${annotation(flow(a))}`),
        ].join(',');
        const generic =
            declaration && u.signature.quantified.length
                ? typeArgs(u.signature.quantified.map(name))
                : '';
        const signature = suspending
            ? `${declaration ? `function* ${name(declaration)}${generic}` : entryName ? `function* ${entryName}` : 'function*'}(${args})${annotation(`Run<${flow(f.type.result)}>`)} {`
            : `${declaration ? `function ${name(declaration)}${generic}` : entryName ? `function ${entryName}` : ''}(${args})${annotation(flow(f.type.result))} ${declaration || entryName ? '' : '=>'}{`;
        const nonNull = js ? '' : '!';
        const continuation = !plan.pending
            ? ''
            : suspending
              ? `const pending${annotation('{ok:()=>Run<void>;lens:()=>Run<void>;prepare:()=>Run<void>;raised:()=>Run<void>}[]')}=[]; const drain=function* (raised${annotation('boolean')},lens=false){while(pending.length){const step=pending.pop()${nonNull};if(raised)yield* step.raised();else if(lens)yield* step.lens();else yield* step.ok();}};const settle=function* (result${annotation(flow(f.type.result))})${annotation(`Run<${flow(f.type.result)}>`)}{${f.type.result.tag === 'flow' ? `for(let k=pending.length-1;k>=0;k--)yield* pending[k]${nonNull}.prepare();return rt.scoped(result,function*(){yield* drain(false,true);});` : 'yield* drain(false);return result;'}};`
              : `const pending${annotation('{ok:()=>void;lens:()=>void;prepare:()=>void;raised:()=>void}[]')}=[]; const drain=(raised${annotation('boolean')},lens=false)=>{while(pending.length){const step=pending.pop()${nonNull};if(raised)step.raised();else if(lens)step.lens();else step.ok();}};const settle=(result${annotation(flow(f.type.result))})${annotation(flow(f.type.result))}=>{${f.type.result.tag === 'flow' ? `for(let k=pending.length-1;k>=0;k--)pending[k]${nonNull}.prepare();return rt.scoped(result,()=>drain(false,true));` : 'drain(false);return result;'}};`;
        const guarded = plan.pending || plan.context;
        // Hot mode keeps the self-tail loop, but a swap must reach the next iteration: when the
        // table entry for this definition no longer names this function, the loop delegates the
        // rest of the computation to the current body with the already-rebound parameters. An
        // unchanged entry loops as usual, so the optimization is unchanged when nothing swapped.
        const dispatch =
            hot && plan.tail && declaration
                ? (() => {
                      const key = q(tableKey(u));
                      const arguments_ = [
                          ...[...(required.get(declaration) ?? [])].map((p) => 'num_' + name(p)),
                          ...parameterNames,
                      ];
                      const invoke = suspending
                          ? `yield* rt.call(__lm_defs[${key}],[${arguments_.join(',')}])`
                          : `__lm_defs[${key}](${arguments_.join(',')})`;
                      const result = plan.pending
                          ? suspending
                              ? `yield* settle(${invoke})`
                              : `settle(${invoke})`
                          : invoke;
                      return `if(__lm_defs[${key}]!==${name(declaration)}){return ${result};}`;
                  })()
                : '';
        const prologue = `${plan.context ? 'const entryContext=rt.context();' : ''}${continuation}${guarded ? 'try {' : ''}${plan.tail ? 'tail: while(true) {' : ''}${dispatch}`;
        const epilogue = `${plan.tail ? '}' : ''}${guarded ? '}' : ''}${plan.pending ? `catch(error){if(error instanceof LaminarThrow)${suspending ? 'yield* ' : ''}drain(true);throw error;}` : ''}${plan.context ? 'finally{rt.restoreContext(entryContext);}' : ''}`;
        // Place cells live inside each loop iteration: deferred continuations must
        // retain that iteration's storage rather than observe the next parameters.
        // Only LaminarThrow drains raised continuations; traps bypass all cleanup.
        return `${signature}${prologue}${[...locals].map((p) => `let ${name(p)}${annotation(typedPlaces.has(p) ? `${type(typedPlaces.get(p)!)} | Empty` : 'unknown')};`).join('\n')}${plan.owned ? 'const ownedState=rt.ownedLenses();' : ''}${captures}${params}${body}${epilogue}}`;
    };
    /**
     * A constant's definition: its function is the builder of the value, which runs the first
     * time the constant is read, once for the loaded program. The value is kept (deeply frozen,
     * so nothing can change it through any alias) and every read is that same object.
     */
    const freezeName = moduleNames.get('constants/freeze', 'freezeConstant');
    const permanent = (u: IRUnit, f: IRFunction, code: string): string => {
        const id = name(u.definition!);
        const build = moduleNames.get(`${u.definition}/build`, `${id}_build`);
        const kept = moduleNames.get(`${u.definition}/kept`, `${id}_kept`);
        const ready = moduleNames.get(`${u.definition}/ready`, `${id}_ready`);
        const head = suspending ? 'function*' : 'function';
        if (!code.startsWith(`${head} ${id}`)) return fail('A constant is not a plain function');
        const generic = u.signature.quantified.length
            ? typeArgs(u.signature.quantified.map(name))
            : '';
        const result = flow(f.type.result);
        const made = suspending ? `yield* ${build}()` : `${build}()`;
        return `${head} ${build}${code.slice(`${head} ${id}`.length)}
let ${kept}${annotation('unknown')}; let ${ready}${annotation('boolean')} = false;
${head} ${id}${generic}()${annotation(suspending ? `Run<${result}>` : result)} { if (!${ready}) { ${kept} = ${freezeName}(${made}); ${ready} = true; } return ${cast(kept, result, true)}; }`;
    };
    // The helper that freezes what a constant holds, made only where the program has one.
    const freezing = [...units.values()].some((u) => u.constant)
        ? `function ${freezeName}${js ? '(value)' : '<T>(value: T): T'} {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.values(value${js ? '' : ' as object'}).forEach(${freezeName});
        Object.freeze(value);
    }
    return value;
}\n`
        : '';
    const definitions =
        freezing +
        [...units.values()]
            .map((u) => {
                const closure = u.entry.instructions.find((i) => i.op === 'closure');
                if (!closure || closure.op !== 'closure')
                    return fail('Definition entry is not a closure');
                const f = u.functions.find((f) => f.id === closure.function)!;
                const code = functionCode(u, f, u.definition);
                return u.constant ? permanent(u, f, code) : code;
            })
            .join('\n');
    const expressions = library ? [] : program.units.filter((u) => !u.definition);
    // A hot document may be definitions-only: the session registers them and stays idle, and a
    // register-only module never runs an entry even when one exists.
    if (!hot && !library && !expressions.length)
        throw new BackendDiagnostic('missing-entry', 'No top-level expression');
    const mains = expressions.map((u) =>
        functionCode(
            u,
            {
                id: u.id,
                origin: u.entry.origin,
                type: { tag: 'fn', args: [], result: { tag: 'plain', value: u.signature.type } },
                captures: [],
                parameters: [],
                body: u.entry,
            },
            undefined,
            expressions.length === 1 ? 'program' : undefined,
        ),
    );
    const steps = mains
        .map(
            (e, k) =>
                `${k === mains.length - 1 ? 'return ' : ''}${suspending ? 'yield* ' : ''}(${e})();`,
        )
        .join('\n');
    const hostType = annotation('TsHost');
    const entry =
        hot && (options.registerOnly || !expressions.length)
            ? ''
            : expressions.length > 0
              ? suspending
                  ? `${expressions.length === 1 ? mains[0] : `function* program() {${steps}}`}\n\n${js ? '' : 'export '}function disposalCount() {return rt.disposalCount();}\n${js ? '' : 'export '}function main(host${hostType}={}) {rt.setHost(host);return rt.runProgram(program());}\n${js ? '' : 'export '}function* startProgram(host${hostType}={}) {rt.setHost(host);return yield* rt.scheduleProgram(program());}`
                  : `${expressions.length === 1 ? mains[0] : `function program() {${steps}}`}\n\n${js ? '' : 'export '}function disposalCount() {return rt.disposalCount();}\n${js ? '' : 'export '}function main(host${hostType}={}) {rt.setHost(host);return program();}\n${js ? '' : 'export '}function* startProgram(host${hostType}={}) {rt.setHost(host);return program();}`
              : '';
    // Installs this module's definitions into the caller's table without running anything. A
    // module may be compiled just for this (registerOnly), or as a full hot module.
    const registration = hot
        ? `function __lm_register(only) {${[...units.values()]
              .map((u) => {
                  const key = q(tableKey(u));
                  return `if(!only||only.includes(${key}))__lm_defs[${key}]=${name(u.definition!)};`;
              })
              .join('')}}`
        : '';
    const declarationsPart = js
        ? ''
        : `${declarations()}\n${expressions
              .flatMap((u) =>
                  u.signature.quantified
                      .filter((p) => usedVariables.has(p))
                      .map((p) => `type ${name(p)} = unknown;`),
              )
              .join('\n')}\n`;
    const hostImport = checksHost
        ? `import * as __laminar_host from ${q(options.hostModule!)};\n`
        : '';
    // Every bound operation, by symbol, whether or not the program calls it: C and Go hosts must
    // supply them all too. `in` also sees an export its module has not initialized yet.
    const boundOperations = [...(options.hostOperations ?? [])].map(([id, symbol]) => [
        symbol,
        authoredDefinitionName(id) ?? id,
    ]);
    const hostCheck = checksHost
        ? `let __lm_host_checked = false;
function __lm_check_host(): void {
    if (__lm_host_checked) return;
    const missing = Object.entries(${q(Object.fromEntries(boundOperations))}).filter(([symbol]) => !(symbol in __laminar_host));
    if (missing.length) throw new TypeError(missing.map(([symbol, name]) => 'the host does not export \`' + symbol + '\` for \`' + name + '\`').join('; '));
    __lm_host_checked = true;
}
`
        : '';
    const unionPlans = options.boundary?.unions ?? [];
    const publicTypes = new Set<string>();
    const publicRecords = new Set<string>();
    for (const entry of options.boundary?.exports ?? []) {
        for (const plan of [...entry.signature.parameters, entry.signature.result])
            if (needsAdapter(plan)) {
                unionsIn(plan, publicTypes);
                recursiveRecordsIn(plan, publicRecords);
            }
    }
    const importedTypes = [
        ...unionPlans.filter((entry) => publicTypes.has(entry.fingerprint)).map((e) => e.name),
        ...(options.boundary?.records ?? [])
            .filter((entry) => publicRecords.has(entry.fingerprint))
            .map((entry) => entry.name),
    ];
    const typeImport = options.reference
        ? `import type * as ${options.reference.qualifier} from ${q(options.bindingsModule ?? './bindings.js')};\n`
        : importedTypes.length && options.bindingsModule
          ? `import type { ${importedTypes.join(', ')} } from ${q(options.bindingsModule)};\n`
          : '';
    // Every signature-position plan that crosses in public form; the adapters are generated from
    // these (not from the shared aggregates) because a list's container is a per-position fact.
    const adapted: WireValuePlan[] = [];
    for (const entry of options.boundary?.exports ?? [])
        adapted.push(
            ...[...entry.signature.parameters, entry.signature.result].filter(needsAdapter),
        );
    for (const entry of options.boundary?.hosts ?? [])
        adapted.push(
            ...[
                ...entry.signature.parameters,
                entry.signature.result,
                ...entry.signature.errors.cases.flatMap((errorCase) => errorCase.payload),
            ].filter(needsAdapter),
        );
    const adapters =
        library && !js && adapted.length
            ? `${WIRE_HELPERS}${unionAdapters(adapted, options.boundary?.aggregates ?? [])}\n`
            : '';
    // Library hosts configure input/output once, before invoking an exported wrapper. The host
    // stays module-local so exported signatures contain only application values.
    const libraryEntry = library
        ? `export function setHost(host${annotation('TsHost')}={}) { rt.setHost(host); }\nexport function disposalCount() { return rt.disposalCount(); }`
        : '';
    const guardState =
        options.entryGuard && wrappers.length
            ? `${js ? '' : 'export '}class LifecycleError extends Error { constructor(message${annotation('string')}) { super(message); this.name = 'LifecycleError'; } }\nlet entryActive${annotation('boolean')} = false;\n`
            : '';
    if (options.reference) {
        // ABI 3: nothing runs when the module is imported. `createProgram` allocates the runtime,
        // the definition closures, the entry guard and the helpers once per instance, and binds
        // that instance's hosted operations; the declared exports and `values` are its result.
        const operations = [...(options.hostOperations?.values() ?? [])];
        const hostRecord = `const __lm_ops${annotation('Record<string, any>')} = {};\nfor (const symbol of ${q(operations)}) { const operation = (hostOperations as any)[symbol]; if (typeof operation !== 'function') throw new TypeError('createProgram: the hosted operation ' + symbol + ' is not a function'); __lm_ops[symbol] = operation.bind(hostOperations); }\n`;
        const shims = [...hostShims].map(
            ([shim, id]) => `const ${id}${annotation('any')} = ${shim};\n`,
        );
        const factory = `export function createProgram(hostOperations: ${options.reference.qualifier}.LmHostOperations): ${options.reference.qualifier}.LmProgram {\nconst rt = createRuntime({debug:${options.debug ?? false}${suspending ? ',suspending:true' : ''}});\n${hostRecord}${shims.join('')}let entryActive${annotation('boolean')} = false;\n${definitions}\n${wrappers.join('\n')}\nconst values${annotation(`${options.reference.qualifier}.LmValues`)} = ${options.reference.values};\nreturn { ${[...factoryExports, 'values', 'setHost: (host: any) => rt.setHost(host)', 'disposalCount: () => rt.disposalCount()'].join(', ')} };\n}`;
        const lifecycle =
            options.entryGuard && wrappers.length
                ? `export class LifecycleError extends Error { constructor(message${annotation('string')}) { super(message); this.name = 'LifecycleError'; } }\n`
                : '';
        return {
            code: `${typeImport}${declarationsPart}${lifecycle}${factory}\n`,
            castCount,
            optimized,
        };
    }
    const code = hot
        ? `${definitions}\n${registration}\n${entry}`
        : `${typeImport}${hostImport}${declarationsPart}${adapters}const rt = createRuntime({debug:${options.debug ?? false}${suspending ? ',suspending:true' : ''}});\n${definitions}\n${hostCheck}${guardState}${wrappers.join('\n')}\n${entry}\n${libraryEntry}`;
    return { code, castCount, optimized };
}
