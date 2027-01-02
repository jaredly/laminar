import { reachableArms } from '../typed-ir/cancellation.ts';
import { verifyIR } from '../verification.ts';
import { pruneDeadCode } from '../ir-unwind.ts';
import { moveLastUses } from '../optimized-ir/last-use.ts';
import { borrowProgramMatches, borrowSharedParameters } from '../optimized-ir/borrow.ts';
import { handParameters } from '../optimized-ir/handed.ts';
import { freeBeforeTailCalls } from '../optimized-ir/tail-ownership.ts';
import { canonicalizeCopyReads } from '../optimized-ir/copy-read.ts';
import { canonicalizeNativeCalls } from '../optimized-ir/native.ts';
import { prepareProgram } from '../optimized-ir/optimize.ts';
import { verifyOptimizedProgram } from '../optimized-ir/verify.ts';
import type { OptimizedProgram, OptimizationOptions } from '../optimized-ir/optimized-ir.ts';
import type { OptimizationMemo } from '../cache-types.ts';
import type { SemanticFlow } from '../frontend/elaborated.ts';
import { comparableUnions, linearUnions, requirements } from '../frontend/constraints.ts';
import { stableHash } from '../stable-hash.ts';
import { freezeChecked, type SemanticType } from '../frontend/elaborated.ts';
import {
    BackendDiagnostic,
    targetConfig,
    targetKey,
    type TargetConfig,
} from '../backend/target.ts';
import { child, key as encodeKey } from '../keys.ts';
import {
    type IRBlock,
    nestedBlocks,
    eraseRecords,
    mapSemantic,
    typeKey,
    eraseEffects,
    type Instance,
    type Instruction,
    type IRScheme,
    type IRUnit,
    type TypedProgram,
} from '../typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../typed-ir/verify-ir.ts';
import { eraseRecordForms } from '../lowering/erase-records.ts';
import { UnionEraser } from '../lowering/erase-unions.ts';
import { specializeWalkers } from './walkers.ts';
import { lowerImportNeeds, lowerNeeds } from './lower-needs.ts';
import { constructorDefinition, isConstructor, nativeDefinition } from '../definition-names.ts';
import { displaysFloat, displayShape } from '../display-shape.ts';
import { reportingDescriptors } from '../reporting.ts';
import {
    floatDemand,
    floatDisplayKinds,
    floatDisplayLibrary,
    type FloatDisplay,
    type FloatDisplayKind,
} from './float-display.ts';

export type SpecializationRoot = { unit: string; arguments: SemanticType[] };
export type SemanticSpecialization = {
    id: string;
    key: string;
    source: string;
    arguments: SemanticType[];
    type: SemanticType;
    imported: boolean;
    dependencies: string[];
};
export type SpecializedProgram = {
    schemaVersion: 1;
    target: TargetConfig;
    generic: TypedProgram;
    program: TypedProgram;
    roots: string[];
    instances: SemanticSpecialization[];
    /** The types asked for by `published`, in its order, as the program's own types are. */
    published?: SemanticType[];
    /**
     * The units of the functions that show a Float, if the program shows one. They are not among
     * `roots`, which are only what the caller asked for. Nothing in the program calls them.
     */
    floatDisplay?: FloatDisplay;
};

function concrete(type: SemanticType): SemanticType {
    return mapSemantic(type, (id) => {
        throw new BackendDiagnostic(
            'unsolved-specialization',
            `Reachable semantic type contains ${id}`,
        );
    });
}

const unitType: SemanticType = { tag: 'tuple', items: [] };
/**
 * A body variable still unsolved after substituting the instance's arguments is
 * unconstrained by every use, e.g. the parameter of a closure that is never called.
 * No value of that type is ever produced, so any closed type is sound; choose unit
 * uniformly so every occurrence (and every dependent instance) agrees.
 */
function defaulted(type: SemanticType): SemanticType {
    return mapSemantic(type, () => unitType);
}

/** Rewrite semantic annotations and explicit instances, without inference or source ASTs. */
export function rewrite<T>(
    input: T,
    type: (t: SemanticType) => SemanticType,
    instance?: (i: Instance) => Instance,
): T {
    const visit = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(visit);
        if (!value || typeof value !== 'object') return value;
        const object = value as Record<string, unknown>;
        if (object.tag === 'flow') {
            const mapped = Object.fromEntries(
                Object.entries(object).map(([k, v]) => [k, visit(v)]),
            );
            const permission = mapped.replaceability as SemanticType | undefined;
            if (permission?.tag === 'con' && ['$fixed', '$replaceable'].includes(permission.name)) {
                delete mapped.replaceability;
                if (permission.name === '$fixed') mapped.replaceable = false;
            }
            return mapped;
        }
        // A union goes whole, so that a row left unsolved becomes the union with no cases.
        if (['variable', 'con', 'tuple', 'record', 'union', 'fn'].includes(String(object.tag)))
            return type(value as SemanticType);
        if (instance && 'definition' in object && 'arguments' in object && 'type' in object)
            return instance(value as Instance);
        return Object.fromEntries(Object.entries(object).map(([k, v]) => [k, visit(v)]));
    };
    return visit(input) as T;
}

/** The quantified variables of a scheme that stand for rows of dependencies. */
export function needsParameters(scheme: { type: SemanticType }): Set<string> {
    const found = new Set<string>();
    const row = (t: SemanticType | undefined) => {
        const rest = t?.tag === 'needs' ? t.rest : t;
        if (rest?.tag === 'variable') found.add(rest.id);
    };
    const visit = (value: unknown): void => {
        if (!value || typeof value !== 'object') return;
        const t = value as SemanticType;
        if (t.tag === 'fn') row(t.needs);
        Object.values(value).forEach(visit);
    };
    visit(scheme.type);
    return found;
}

/**
 * Type arguments for a root, which may leave out those that are rows of dependencies: nothing
 * outside the program can supply any, so they are empty.
 */
export function withEmptyNeeds(
    scheme: { quantified: string[]; type: SemanticType },
    args: SemanticType[],
): SemanticType[] {
    const rows = needsParameters(scheme);
    if (args.length !== scheme.quantified.length - rows.size) return args;
    const given = [...args];
    return scheme.quantified.map((p) => (rows.has(p) ? unitType : given.shift()!));
}

/**
 * With every row known, drop what only matters where something can be thrown: the arm for a
 * reserved case that turns out not to be there, the unwinding of calls that turn out to throw
 * nothing, and a `try` whose body cannot reach its `catch`.
 */
export function settleThrows(unit: IRUnit): void {
    const types = new Map<string, SemanticFlow>();
    const index = (b: IRBlock): void =>
        b.instructions.forEach((i) => {
            if ('out' in i) types.set(i.out.id, i.out.type);
            if (i.op === 'try') types.set(i.caught.id, i.caught.type);
            nestedBlocks(i).forEach(index);
        });
    const thrown = (b: IRBlock): boolean =>
        b.instructions.some((i) => i.op === 'throw' || nestedBlocks(i).some(thrown));
    /** Whether something turned out never to give control back. */
    let ends = false;
    const visit = (b: IRBlock): void => {
        b.instructions = b.instructions.map((i) => {
            if (i.op === 'call' && i.unwind) {
                const callee = types.get(i.callee);
                if (callee?.tag === 'plain' && callee.value.tag === 'fn' && !callee.value.throws)
                    delete i.unwind;
            }
            if (i.op === 'case') {
                const goesOn = !i.cases.every((c) => c.body.diverges);
                i.cases = reachableArms(i.cases);
                ends ||= goesOn && i.cases.every((c) => c.body.diverges);
            }
            nestedBlocks(i).forEach(visit);
            if (i.op !== 'try' || i.caught.type.tag !== 'plain') return i;
            const union = i.caught.type.value;
            const row = union.tag === 'union' ? union.row : undefined;
            if (row?.tag !== 'record' || row.fields.length || row.rest || thrown(i.body)) return i;
            // Without its handler, a body that traps leaves nothing to follow it.
            ends ||= !!i.body.diverges;
            return { op: 'scope', origin: i.origin, out: i.out, body: i.body };
        });
    };
    const blocks = [unit.entry, ...unit.functions.map((f) => f.body)];
    blocks.forEach(index);
    blocks.forEach(visit);
    if (ends) blocks.forEach(pruneDeadCode);
}

/** Constructor metadata used without an explicit constructor instance in the IR. */
function implicitConstructors(units: readonly IRUnit[], imports: readonly IRScheme[]): Set<string> {
    const byType = new Map<string, IRScheme[]>();
    for (const i of imports) {
        const t = i.type;
        if (
            !isConstructor(i.definition) ||
            t.tag !== 'fn' ||
            t.result.tag !== 'plain' ||
            t.result.value.tag !== 'con'
        )
            continue;
        const name = t.result.value.name;
        const cases = byType.get(name);
        if (cases) cases.push(i);
        else byType.set(name, [i]);
    }
    const found = new Set<string>();
    const seen = new Set<string>();
    const visit = (value: unknown): void => {
        if (!value || typeof value !== 'object') return;
        const node = value as { kind?: unknown; type?: SemanticType; tag?: unknown; name?: string };
        // A `...rest` arm converts every remaining case, whether or not it is built or matched.
        if (node.kind === 'others' && node.type?.tag === 'con')
            byType.get(node.type.name)?.forEach((i) => found.add(i.definition));
        if (node.tag === 'con' && node.name && !seen.has(node.name)) {
            const name = node.name;
            seen.add(name);
            const cases = byType.get(name);
            const wrapper = cases?.[0];
            if (
                cases?.length === 1 &&
                wrapper?.definition === constructorDefinition(name, name) &&
                wrapper.type.tag === 'fn' &&
                wrapper.type.args.length === 1
            ) {
                // Slot paths name steps, not constructor instances. A nested path can cross
                // a wrapper whose type appears only inside another wrapper's payload.
                found.add(wrapper.definition);
                visit(wrapper.type.args);
            }
        }
        Object.values(value).forEach(visit);
    };
    units.forEach(visit);
    return found;
}

/** Reachable semantic specialization. Representation arguments and concrete ABIs are a later pass. */
export function specializeProgram(
    input: TypedProgram,
    target: TargetConfig,
    roots: readonly SpecializationRoot[],
    options: {
        maxInstances?: number;
        optimization?: OptimizationOptions;
        optimizationMemo?: OptimizationMemo;
    } = {},
): SpecializedProgram {
    return specializeOptimizedProgram(
        prepareProgram(input, options.optimization, options.optimizationMemo),
        target,
        roots,
        options,
    );
}

export function specializeOptimizedProgram(
    optimized: OptimizedProgram,
    target: TargetConfig,
    roots: readonly SpecializationRoot[],
    options: {
        maxInstances?: number;
        /** Every function borrows its shared parameters, whatever its body does with them. */
        lendsAlways?: boolean;
        /** Closed types that a host sees the layouts of, whether or not the program uses them. */
        published?: readonly SemanticType[];
    } = {},
): SpecializedProgram {
    if (verifyIR) verifyOptimizedProgram(optimized);
    if (verifyIR) verifyTypedProgram(optimized.body);
    // Effects change nothing about a compiled program, so instances never differ by them.
    const input = structuredClone(optimized.body);
    const runtimeAuthority = structuredClone(input.runtimeAuthority);
    if (eraseEffects(input)) input.effectsErased = true;
    if (runtimeAuthority) input.runtimeAuthority = runtimeAuthority;
    const detached = structuredClone(input);
    // Layouts are derived from these, so they must say what the specialized program does.
    // That includes the unions a declared one holds; its units keep theirs, which may be open.
    const unions = new UnionEraser(input.imports);
    const declared = unions.types(lowerImportNeeds(detached.imports));
    const nominal = comparableUnions(input.imports, new Map(), input.nominalTypes);
    const linear = linearUnions(input.imports);
    const config = targetConfig(target),
        targetIdentity = targetKey(config);
    // A schema-bearing program reaches the whole compiler-supplied `Schema` and `Json` libraries
    // plus the generated codec. That graph is larger than the original 256-instance default,
    // while ordinary recursion still reuses one instance. The budget remains a
    // loop/nonconvergence guard, not a reachability limit.
    const descriptors = reportingDescriptors(input.nominalTypes);
    const assertEqual = nativeDefinition('assertEqual');
    const limit = options.maxInstances ?? 2048;
    if (!Number.isSafeInteger(limit) || limit < 1)
        throw new BackendDiagnostic(
            'invalid-specialization-budget',
            'Specialization budget must be a positive integer',
        );
    if (!roots.length)
        throw new BackendDiagnostic(
            'invalid-specialization-root',
            'Explicit entry roots are required',
        );
    // Records stay until a unit's rows are substituted, so each instance has its own layout.
    const units = new Map(input.units.map((u) => [u.id, u]));
    const definitions = new Map(
        input.units.filter((u) => u.definition).map((u) => [u.definition!, u]),
    );
    const imports = new Map(input.imports.map((s) => [s.definition, s]));
    const cache = new Map<string, SemanticSpecialization>();
    const emitted: IRUnit[] = [],
        usedImports = new Set<string>();
    const request = (
        source: string,
        args: SemanticType[],
        chain: string[],
        root = false,
    ): SemanticSpecialization => {
        const unit = root ? units.get(source) : definitions.get(source);
        const imported = root ? undefined : imports.get(source);
        const scheme = unit?.signature ?? imported;
        if (!scheme)
            throw new BackendDiagnostic(
                'invalid-specialization-root',
                `Unknown entry or definition ${source}`,
            );
        // An entry expression generic in a type nothing constrains (for example a
        // result of `[]`) holds no value of that type; instantiate it at unit, as
        // unsolved body variables are. Definition roots still need explicit arguments.
        if (root && unit && !unit.definition && !args.length)
            args = scheme.quantified.map(() => unitType);
        // An entry stands alone: a row of dependencies it is generic in is empty.
        if (root) args = withEmptyNeeds(scheme, args);
        if (scheme.quantified.length !== args.length)
            throw new BackendDiagnostic(
                'invalid-specialization-arguments',
                `Wrong type argument count for ${source}`,
            );
        args = args.map(concrete);
        // A root's arguments come from the caller, whose program may still say them.
        args = structuredClone(args);
        eraseEffects(args);
        for (const b of scheme.bounds ?? []) {
            if (!requirements(b.predicate, args[b.parameter]!, nominal, (name) => linear.has(name)))
                throw new BackendDiagnostic(
                    'unsatisfied-constraint',
                    `Parameter ${b.parameter + 1} of ${source} requires ${b.predicate}`,
                );
        }
        for (const r of scheme.rows ?? []) {
            const row = args[r.parameter]!;
            const empty = row.tag === 'tuple' && !row.items.length;
            if (
                !empty &&
                (row.tag !== 'record' || row.fields.some((f) => r.lacks.includes(f.name)))
            )
                throw new BackendDiagnostic(
                    'unsatisfied-constraint',
                    `Parameter ${r.parameter + 1} of ${source} must be a ${r.kind === 'union' ? 'row of cases' : 'record'} without ${r.lacks.join(', ') || 'other constraints'}`,
                );
        }
        const identity = unit?.definition ?? unit?.id ?? source;
        const specializationKey = encodeKey(
            'semantic-specialization',
            targetIdentity,
            identity,
            child(encodeKey('arguments', ...args.map((arg) => child(typeKey(arg))))),
        );
        const existing = cache.get(specializationKey);
        if (existing) return existing;
        if (!imported && chain.includes(identity))
            throw new BackendDiagnostic(
                'changing-specialization-recursion',
                `Changing-specialization recursion is unsupported: ${[...chain, identity].join(' -> ')}`,
            );
        if (cache.size >= limit)
            throw new BackendDiagnostic(
                'specialization-budget',
                `Specialization budget ${limit} exceeded: ${[...chain, source].join(' -> ')}`,
            );
        const substitutions = new Map(scheme.quantified.map((p, i) => [p, args[i]!]));
        const substitute = (t: SemanticType) =>
            defaulted(mapSemantic(t, (id) => substitutions.get(id)));
        const record: SemanticSpecialization = {
            id: `spec_${stableHash(specializationKey)}`,
            key: specializationKey,
            source: identity,
            arguments: args,
            type: substitute(scheme.type),
            imported: !!imported,
            dependencies: [],
        };
        // Reserve before walking the body: recursive requests reuse this instance.
        cache.set(specializationKey, record);
        if (imported) {
            usedImports.add(source);
            return record;
        }
        const copy = structuredClone(unit!);
        // Canonical operations survive cloning and substitution. Identity-bound generic
        // facts do not: representation inference derives new instance-local annotations.
        copy.id = record.id;
        if (copy.definition) copy.definition = record.id;
        copy.signature.quantified = [];
        delete copy.signature.bounds;
        delete copy.signature.rows;
        // Global binding schemes are provenance only, and remain in `generic`.
        copy.bindings = copy.bindings.filter((b) => b.kind !== 'global');
        const specialized = rewrite(copy, substitute, (i) => {
            const applied: Instance = {
                ...i,
                type: substitute(i.type),
                arguments: i.arguments.map((a) => ({ ...a, type: substitute(a.type) })),
            };
            const schema = definitions.get(i.definition)?.signature ?? imports.get(i.definition);
            if (!schema)
                throw new BackendDiagnostic(
                    'invalid-specialization',
                    `Unknown definition ${i.definition}`,
                );
            const byParameter = new Map(applied.arguments.map((a) => [a.parameter, a.type]));
            // Named here, while the type still says what the fields are called.
            if (i.definition === assertEqual) {
                const operand = (applied.type as SemanticType & { tag: 'fn' }).args[0]!;
                if (operand.tag !== 'plain')
                    throw new BackendDiagnostic(
                        'invalid-specialization',
                        'assertEqual takes a value',
                    );
                applied.display = displayShape(operand.value, input.imports, descriptors);
            }
            const dependency = request(
                i.definition,
                schema.quantified.map((p) => byParameter.get(p)!),
                [...chain, identity],
            );
            record.dependencies.push(dependency.id);
            return dependency.imported
                ? applied
                : { definition: dependency.id, arguments: [], type: applied.type };
        });
        settleThrows(specialized);
        record.dependencies = [...new Set(record.dependencies)].sort();
        emitted.push(specialized);
        return record;
    };
    const requested = roots.map((r) => request(r.unit, r.arguments, [], true));
    const rootIds = requested.map((r) => r.id);
    const demanded = floatDemand(emitted);
    // C and Go print the result of each entry themselves, and direct Wasm has its host do it. A
    // function is called by a host and not printed.
    if (config.abi !== 'wasm')
        for (const { type } of requested)
            if (type.tag !== 'fn' && displaysFloat(displayShape(type, input.imports, descriptors)))
                demanded.add('display');
    const implicitImports = implicitConstructors(emitted, input.imports);
    // Opaque capability checks still need the complete nominal graph after specialization.
    // Keep its compiler-only constructors, including unused cases and hidden dependencies.
    const retainsOpaque = input.nominalTypes?.some((t) => t.opaque);
    const lowered = lowerNeeds(
        {
            schemaVersion: 1,
            phase: 'specialized',
            ...(input.runtimeAuthority ? { runtimeAuthority: input.runtimeAuthority } : {}),
            ...(input.effectsErased ? { effectsErased: true as const } : {}),
            ...(retainsOpaque ? { nominalTypes: structuredClone(input.nominalTypes) } : {}),
            imports: input.imports.filter(
                (i) =>
                    (retainsOpaque && isConstructor(i.definition)) ||
                    usedImports.has(i.definition) ||
                    implicitImports.has(i.definition),
            ),
            units: emitted,
        },
        input.imports,
    );
    // Verified with its cases while they are there to be checked.
    if (verifyIR) verifyTypedProgram(lowered);
    // Unions first: erasing records would take the labels off a union's row.
    const program: TypedProgram = eraseRecordForms(unions.program(lowered));
    // Substitution can prove scalar copies that were unknown for generic T. Reuse
    // the semantic recognizers before deriving instance-local representations.
    const loops = program.units.some((u) => u.functions.some((f) => f.loop));
    if (optimized.passesEnabled || loops) {
        canonicalizeCopyReads(program);
        canonicalizeNativeCalls(program);
    }
    const made = new Map([...cache.values()].map((i) => [i.id, i]));
    // Not an optimization: without it a long walk overflows the stack.
    const walkers = specializeWalkers(program, new Set(rootIds), made);
    const apart = new Set<Instruction>(
        optimized.passesEnabled && !options.lendsAlways
            ? handParameters(program, new Set(rootIds))
            : [],
    );
    freeBeforeTailCalls(program, walkers).forEach((match) => apart.add(match));
    // Not an optimization: this is how functions are called from here on.
    borrowSharedParameters(program);
    const settled = optimized.passesEnabled
        ? program
        : { ...program, units: program.units.filter((u) => walkers.has(u.id)) };
    borrowProgramMatches(settled, apart);
    moveLastUses(settled);
    // Self recursion is visible before verification of a unit; dependencies precede consumers.
    if (verifyIR) verifyTypedProgram(program);
    const instances = eraseRecords(
        unions.types(
            [...made.values()]
                .sort((a, b) => a.id.localeCompare(b.id))
                .map((i) => ({
                    ...i,
                    type: lowerImportNeeds([{ definition: i.id, quantified: [], type: i.type }])[0]!
                        .type,
                })),
        ),
    );
    const published = options.published && structuredClone([...options.published]);
    if (published) eraseEffects(published);
    const publishedTypes = published && eraseRecords(unions.types(published));
    // Taken last, to hold every union the instances and the published types reach.
    const generic = freezeChecked(
        eraseRecords({
            ...detached,
            imports: [...declared, ...unions.constructors()],
        }),
    );
    const specialized: SpecializedProgram = freezeChecked({
        schemaVersion: 1,
        target: config,
        generic,
        program,
        roots: rootIds,
        instances,
        ...(publishedTypes ? { published: publishedTypes } : {}),
    });
    if (!demanded.size) return specialized;
    return withFloatDisplay(specialized, demanded, optimized.passesEnabled, !!options.lendsAlways);
}

/** The library's functions as programs of their own, for each way that a program can need them. */
const libraries = new Map<string, SpecializedProgram>();

/**
 * `input` with the functions that show a Float. They and the program do not call one another, so
 * they are specialized apart from it, once in the process for each target and policy, and then added
 * as they are. Nothing that is done to the program can drop them or change how they are called.
 */
function withFloatDisplay(
    input: SpecializedProgram,
    demanded: ReadonlySet<FloatDisplayKind>,
    passes: boolean,
    lendsAlways: boolean,
): SpecializedProgram {
    const kinds = floatDisplayKinds.filter((kind) => demanded.has(kind));
    const identity = encodeKey(
        'float-display',
        targetKey(input.target),
        passes,
        lendsAlways,
        ...kinds,
    );
    let library = libraries.get(identity);
    if (!library) {
        const { optimized, units } = floatDisplayLibrary(passes);
        const roots = kinds.map((kind) => ({ unit: units[kind], arguments: [] }));
        library = specializeOptimizedProgram(optimized, input.target, roots, { lendsAlways });
        libraries.set(identity, library);
    }
    /** Both may use one import, or a union of the same cases, which is then the same in each. */
    const merged = <T>(ours: readonly T[], theirs: readonly T[], id: (x: T) => string): T[] => {
        const held = new Set(ours.map(id));
        return [...ours, ...theirs.filter((x) => !held.has(id(x)))];
    };
    const linked = (ours: TypedProgram, theirs: TypedProgram): TypedProgram => ({
        ...ours,
        ...(theirs.effectsErased ? { effectsErased: true as const } : {}),
        imports: merged(ours.imports, theirs.imports, (i) => i.definition),
        units: [...ours.units, ...theirs.units],
    });
    return freezeChecked({
        ...input,
        generic: linked(input.generic, library.generic),
        program: linked(input.program, library.program),
        instances: merged(input.instances, library.instances, (i) => i.id).sort((a, b) =>
            a.id.localeCompare(b.id),
        ),
        floatDisplay: Object.fromEntries(kinds.map((kind, n) => [kind, library.roots[n]!])),
    });
}
