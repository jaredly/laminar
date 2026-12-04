import { pruneDeadCode } from '../ir-unwind.ts';
import { canonicalizeCopyReads } from '../optimized-ir/copy-read.ts';
import { canonicalizeNativeCalls } from '../optimized-ir/native.ts';
import { prepareProgram } from '../optimized-ir/optimize.ts';
import { verifyOptimizedProgram } from '../optimized-ir/verify.ts';
import type { OptimizedProgram, OptimizationOptions } from '../optimized-ir/optimized-ir.ts';
import type { SemanticFlow } from '../frontend/elaborated.ts';
import { comparableUnions, linearUnions, requirements } from '../frontend/constraints.ts';
import { stableHash } from '../stable-hash.ts';
import { freezeTree, type SemanticType } from '../frontend/elaborated.ts';
import {
    BackendDiagnostic,
    targetConfig,
    tsTarget,
    targetKey,
    type TargetConfig,
} from '../backend/target.ts';
import {
    type IRBlock,
    nestedBlocks,
    eraseRecords,
    mapSemantic,
    typeKey,
    type Instance,
    type IRUnit,
    type TypedProgram,
} from '../typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../typed-ir/verify-ir.ts';
import { eraseRecordForms } from '../frontend/erase-records.ts';
import { UnionEraser } from '../frontend/erase-unions.ts';
import { lowerImportNeeds, lowerNeeds } from './lower-needs.ts';

/** Resolve method evidence before consumers that execute semantic IR directly. */
export function resolveMethodEvidence(program: TypedProgram): TypedProgram {
    if (!program.units.some((u) => u.signature.constraints?.length)) return program;
    const entries = program.units.filter((u) => !u.definition);
    if (!entries.length) return program;
    return specializeProgram(
        program,
        tsTarget('semantic'),
        entries.map((u) => ({ unit: u.id, arguments: [] })),
        { preserveForms: true },
    ).program;
}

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
function rewrite<T>(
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
 * With every row known, drop what only matters where something can be thrown: the unwinding
 * of calls that turn out to throw nothing, and a `try` whose body cannot reach its `catch`.
 */
function settleThrows(unit: IRUnit): void {
    const types = new Map<string, SemanticFlow>();
    const index = (b: IRBlock): void =>
        b.instructions.forEach((i) => {
            if ('out' in i) types.set(i.out.id, i.out.type);
            if (i.op === 'try') types.set(i.caught.id, i.caught.type);
            nestedBlocks(i).forEach(index);
        });
    const thrown = (b: IRBlock): boolean =>
        b.instructions.some((i) => i.op === 'throw' || nestedBlocks(i).some(thrown));
    let ends = false;
    const visit = (b: IRBlock): void => {
        b.instructions = b.instructions.map((i) => {
            if (i.op === 'call' && i.unwind) {
                const callee = types.get(i.callee);
                if (callee?.tag === 'plain' && callee.value.tag === 'fn' && !callee.value.throws)
                    delete i.unwind;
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

/**
 * The nominal types a `...rest` arm unwraps, all of whose constructors the arm is checked
 * against and converts with, whether or not the program builds or matches each.
 */
function unwrappedTypes(units: IRUnit[]): Set<string> {
    const found = new Set<string>();
    const visit = (value: unknown): void => {
        if (!value || typeof value !== 'object') return;
        const node = value as { kind?: unknown; type?: SemanticType };
        if (node.kind === 'others' && node.type?.tag === 'con') found.add(node.type.name);
        Object.values(value).forEach(visit);
    };
    units.forEach((u) => visit([u.entry, u.functions]));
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
        preserveForms?: boolean;
    } = {},
): SpecializedProgram {
    return specializeOptimizedProgram(
        prepareProgram(input, options.optimization),
        target,
        roots,
        options,
    );
}

export function specializeOptimizedProgram(
    optimized: OptimizedProgram,
    target: TargetConfig,
    roots: readonly SpecializationRoot[],
    options: { maxInstances?: number; preserveForms?: boolean } = {},
): SpecializedProgram {
    verifyOptimizedProgram(optimized);
    const input = optimized.body;
    const detached = structuredClone(input);
    // Layouts are derived from these, so they must say what the specialized program does.
    // That includes the unions a declared one holds; its units keep theirs, which may be open.
    const unions = new UnionEraser(input.imports);
    const declared = unions.types(lowerImportNeeds(detached.imports));
    verifyTypedProgram(input);
    const nominal = comparableUnions(input.imports, new Map(), input.nominalTypes);
    const linear = linearUnions(input.imports);
    const config = targetConfig(target),
        targetIdentity = targetKey(config);
    const limit = options.maxInstances ?? 256;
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
        evidence: Instance[] = [],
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
        if (evidence.length !== (scheme.constraints?.length ?? 0))
            throw new BackendDiagnostic(
                'invalid-specialization-arguments',
                `Wrong method evidence count for ${source}`,
            );
        args = args.map(concrete);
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
        const key = JSON.stringify([
            'semantic-specialization',
            targetIdentity,
            identity,
            args.map(typeKey),
            ...(evidence.length ? [evidence] : []),
        ]);
        const existing = cache.get(key);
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
            id: `spec_${stableHash(key)}`,
            key,
            source: identity,
            arguments: args,
            type: substitute(scheme.type),
            imported: !!imported,
            dependencies: [],
        };
        // Reserve before walking the body: recursive requests reuse this instance.
        cache.set(key, record);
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
        delete copy.signature.constraints;
        // Global binding schemes are provenance only, and remain in `generic`.
        copy.bindings = copy.bindings.filter((b) => b.kind !== 'global');
        const resolveEvidence = (i: Instance): Instance => {
            if (i.constraint !== undefined) {
                const selected = evidence[i.constraint];
                if (!selected)
                    throw new BackendDiagnostic(
                        'invalid-specialization',
                        'Missing method evidence',
                    );
                // The call may widen ownership or effects from the selected member.
                return { ...selected };
            }
            return {
                ...i,
                type: substitute(i.type),
                arguments: i.arguments.map((a) => ({ ...a, type: substitute(a.type) })),
                ...(i.evidence ? { evidence: i.evidence.map(resolveEvidence) } : {}),
            };
        };
        const specialized = rewrite(copy, substitute, (original) => {
            const i = resolveEvidence(original);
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
            const dependency = request(
                i.definition,
                schema.quantified.map((p) => byParameter.get(p)!),
                [...chain, identity],
                false,
                i.evidence ?? [],
            );
            record.dependencies.push(dependency.id);
            return dependency.imported
                ? applied
                : { definition: dependency.id, arguments: [], type: applied.type };
        });
        const adapt = (block: IRBlock): void => {
            block.instructions = block.instructions.flatMap((i) => {
                nestedBlocks(i).forEach(adapt);
                if (
                    i.op !== 'global' ||
                    i.out.type.tag !== 'plain' ||
                    i.out.type.value.tag !== 'fn' ||
                    i.instance.type.tag !== 'fn'
                )
                    return [i];
                const actual = i.instance.type,
                    required = i.out.type.value;
                if (
                    typeKey(actual.needs ?? unitType) === typeKey(required.needs ?? unitType) &&
                    typeKey(actual.throws ?? unitType) === typeKey(required.throws ?? unitType)
                )
                    return [i];
                const out = {
                    ...i.out,
                    id: `${i.out.id}/member`,
                    type: { ...i.out.type, value: actual },
                };
                return [
                    { ...i, out },
                    { op: 'widen' as const, origin: i.origin, out: i.out, value: out.id },
                ];
            });
        };
        adapt(specialized.entry);
        specialized.functions.forEach((f) => adapt(f.body));
        settleThrows(specialized);
        record.dependencies = [...new Set(record.dependencies)].sort();
        emitted.push(specialized);
        return record;
    };
    const rootIds = roots.map((r) => request(r.unit, r.arguments, [], true).id);
    // The reference evaluator consumes semantic forms, including named records and needs.
    // Resolve compile-time evidence here too, before any evaluation takes place.
    if (options.preserveForms) {
        const program = { ...structuredClone(input), units: emitted };
        verifyTypedProgram(program);
        return freezeTree({
            schemaVersion: 1,
            target: config,
            generic: input,
            program,
            roots: rootIds,
            instances: [...cache.values()],
        });
    }
    const unwrapped = [...unwrappedTypes(emitted)].map((name) => `constructor/${name}/`);
    // Opaque capability checks still need the complete nominal graph after specialization.
    // Keep its compiler-only constructors, including unused cases and hidden dependencies.
    const retainsOpaque = input.nominalTypes?.some((t) => t.opaque);
    const lowered = lowerNeeds(
        {
            schemaVersion: 1,
            ...(retainsOpaque ? { nominalTypes: structuredClone(input.nominalTypes) } : {}),
            imports: input.imports.filter(
                (i) =>
                    (retainsOpaque && i.definition.startsWith('constructor/')) ||
                    usedImports.has(i.definition) ||
                    unwrapped.some((prefix) => i.definition.startsWith(prefix)),
            ),
            units: emitted,
        },
        input.imports,
    );
    // Verified with its cases while they are there to be checked.
    verifyTypedProgram(lowered);
    // Unions first: erasing records would take the labels off a union's row.
    const program: TypedProgram = eraseRecordForms(unions.program(lowered));
    // Substitution can prove scalar copies that were unknown for generic T. Reuse
    // the semantic recognizers before deriving instance-local representations.
    if (optimized.passesEnabled) {
        canonicalizeCopyReads(program);
        canonicalizeNativeCalls(program);
    }
    // Self recursion is visible before verification of a unit; dependencies precede consumers.
    verifyTypedProgram(program);
    const instances = eraseRecords(
        unions.types(
            [...cache.values()]
                .sort((a, b) => a.id.localeCompare(b.id))
                .map((i) => ({
                    ...i,
                    type: lowerImportNeeds([{ definition: i.id, quantified: [], type: i.type }])[0]!
                        .type,
                })),
        ),
    );
    // Taken last, to hold every union the instances reach.
    const generic = freezeTree(
        eraseRecords({
            ...detached,
            imports: [...declared, ...unions.constructors()],
        }),
    );
    return freezeTree({
        schemaVersion: 1,
        target: config,
        generic,
        program,
        roots: rootIds,
        instances,
    });
}
