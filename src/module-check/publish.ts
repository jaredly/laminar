// The published interface of one unit, and the names it binds. Each function reads its named inputs
// and returns a result; none of them changes what it is given. `module-check.ts` writes the results
// to the program state.
import type { Diagnostic } from '../diagnostics.ts';
import type { ModuleUnit } from '../module-graph.ts';
import type { ModuleExport, ModuleInterface, UnitBindings } from '../module-interface.ts';
import type { analyzeUnit } from '../frontend/unit-check.ts';
import { comparableUnions, type Nominal } from '../frontend/constraints.ts';
import { declarationIdentity, decodeDeclarationIdentity, typeOf } from '../frontend/identity.ts';
import type { Names } from '../frontend/impls.ts';
import type { TypeDefinition } from '../frontend/infer.ts';
import type { SchemaSummary } from '../frontend/schema-derive.ts';
import type { CheckedInterface } from '../frontend/check.ts';
import { resolveSchemaShape, type CheckedSchema } from '../schema-shapes.ts';
import { EFFECT_INTERFACE_VERSION } from '../effects.ts';
import type { ImportScope } from './imports.ts';

type UnitAnalysis = ReturnType<typeof analyzeUnit>;
type NominalDefinition = Extract<TypeDefinition, { kind: 'nominal' }>;

/** The names visible in a unit's file, each with the definition or the type identity it means. */
export type UnitScope = {
    values: ReadonlyMap<string, string>;
    types: ReadonlyMap<string, string>;
};

export type PublishInput = {
    unit: ModuleUnit;
    checked: UnitAnalysis;
    /** The exports after leaks are withdrawn. */
    exports: ReadonlyMap<string, ModuleExport>;
    /** The values exported before leaks are withdrawn, which stay in `checked.values`. */
    publicValues: ReadonlySet<string>;
    unpublished: ReadonlyMap<string, Diagnostic>;
    /** The interfaces of the units checked or supplied before this one. */
    dependencies: Iterable<ModuleInterface>;
};

/** The interface that `unit` publishes. It is not added to anything here. */
export function publishInterface(input: PublishInput): ModuleInterface {
    const { unit, checked, exports, publicValues, unpublished, dependencies } = input;
    const sourceId = unit.source.id;
    const capabilities = comparableUnions(checked.imports, new Map(), checked.nominalTypes);
    const types = sourceTypes({
        sourceId,
        types: checked.interface.types,
        exports,
        capabilities,
    });
    const published: CheckedInterface = {
        values: new Map([...checked.interface.values].filter(([name]) => publicValues.has(name))),
        types,
        constructors: sourceConstructors(checked.interface.constructors, types),
        implementation: {
            types: checked.interface.types,
            constructors: checked.interface.constructors,
        },
    };
    return {
        effectInterfaceVersion: EFFECT_INTERFACE_VERSION,
        source: unit.source,
        exports,
        poisoned: unpublished,
        checked: published,
        schemaMembers: schemaMembers(exports, types),
        schemaShapes: schemaShapes({
            sourceId,
            summaries: checked.schemaShapes ?? [],
            dependencies,
        }),
        // Declarations owned by this module, including private ones: a hosted
        // signature may name a private resource even though application source cannot.
        resourceTypes: resourceTypes({
            types: checked.interface.types,
            implementation: checked.interface.implementation?.types ?? [],
        }),
    };
}

/**
 * The types a unit publishes: the public ones, with an opaque one replaced by its abstract type.
 * Checked alias syntax keeps its canonical declaring-scope names. The checker resolves any
 * private alias dependencies through compiler-only metadata.
 */
export function sourceTypes(input: {
    sourceId: string;
    types: ReadonlyMap<string, TypeDefinition>;
    exports: ReadonlyMap<string, ModuleExport>;
    capabilities: ReadonlyMap<string, Nominal>;
}): Map<string, TypeDefinition> {
    const { sourceId, types, exports, capabilities } = input;
    const publicTypes = new Set(
        [...exports.values()].filter((e) => e.kind === 'type').map((e) => e.identity),
    );
    return new Map<string, TypeDefinition>(
        [...types].flatMap<[string, TypeDefinition]>(([name, definition]) => {
            if (!publicTypes.has(name)) return [];
            if (definition.kind !== 'nominal' || !definition.opaque)
                return [[name, definition] as const];
            return [
                [
                    name,
                    abstractType(sourceId, name, definition, exports, capabilities.get(name)),
                ] as const,
            ];
        }),
    );
}

/** The abstract type that stands for an opaque nominal type in a published interface. */
function abstractType(
    sourceId: string,
    name: string,
    definition: NominalDefinition,
    exports: ReadonlyMap<string, ModuleExport>,
    summary: Nominal | undefined,
): TypeDefinition {
    const entry = [...exports.values()].find((e) => e.kind === 'type' && e.identity === name)!;
    const publicName = decodeDeclarationIdentity(name)!.path.at(-1)!;
    return {
        kind: 'abstract' as const,
        declaration: {
            sourceId,
            loc: entry.loc,
            end: entry.loc + publicName.length,
        },
        params: definition.params,
        opaque: true as const,
        ...(definition.linear ? { linear: true } : {}),
        ...(definition.resource ? { resource: true } : {}),
        ...(definition.deriveEq ? { deriveEq: definition.deriveEq } : {}),
        ...(definition.deriveSchema ? { deriveSchema: definition.deriveSchema } : {}),
        capabilities: {
            impossible: summary?.impossible ?? false,
            required: [...(summary?.required ?? [])],
            equalityImpossible: summary?.equalityImpossible ?? true,
            equalityRequired: [...(summary?.equalityRequired ?? [])],
            schema: !!definition.deriveSchema,
        },
    };
}

/** The constructors of the published types that are nominal. */
function sourceConstructors<V>(
    constructors: ReadonlyMap<string, V>,
    types: ReadonlyMap<string, TypeDefinition>,
): Map<string, V> {
    return new Map([...constructors].filter(([key]) => types.get(typeOf(key))?.kind === 'nominal'));
}

/**
 * The `schema` member of each exported type that publishes one, by the type's identity.
 */
export function schemaMembers(
    exports: ReadonlyMap<string, ModuleExport>,
    types: ReadonlyMap<string, TypeDefinition>,
): Map<string, string> {
    const members = new Map<string, string>();
    for (const [path, exp] of exports) {
        if (exp.kind !== 'type') continue;
        const definition = types.get(exp.identity);
        if (!definition) continue;
        const member = memberOf(definition, path, new Set(), exports, types);
        if (member !== undefined) members.set(exp.identity, member);
    }
    return members;
}

/**
 * The `schema` member that a type publishes, by its identity, found from the path of the type
 * among `exports`. An alias is followed to its target, and `seen` records the aliases followed so
 * far. Aliases carry their target's capability, never a new grant.
 */
function memberOf(
    definition: TypeDefinition,
    path: string,
    seen: Set<string>,
    exports: ReadonlyMap<string, ModuleExport>,
    types: ReadonlyMap<string, TypeDefinition>,
): string | undefined {
    if (definition.kind === 'nominal')
        return definition.deriveSchema
            ? exports.get(path ? `${path}.schema` : 'schema')?.identity
            : undefined;
    if (definition.kind === 'abstract')
        return definition.capabilities.schema
            ? exports.get(path ? `${path}.schema` : 'schema')?.identity
            : undefined;
    const body = definition.body;
    const target =
        body.type === 'id'
            ? body.text
            : body.type === 'constr' && !(body.args ?? []).length
              ? body.name.text
              : undefined;
    if (target === undefined || seen.has(target)) return undefined;
    seen.add(target);
    const targetPath = [...exports].find(
        ([, exp]) => exp.kind === 'type' && exp.identity === target,
    )?.[0];
    const targetDefinition = types.get(target);
    return targetPath === undefined || !targetDefinition
        ? undefined
        : memberOf(targetDefinition, targetPath, seen, exports, types);
}

/**
 * The checked shapes of the schemas a unit generates, by the identity of the type each describes.
 * A placeholder names an imported capability by its `schema` member, and `dependencies` give the
 * type identity of each member.
 */
export function schemaShapes(input: {
    sourceId: string;
    summaries: Iterable<readonly [string, SchemaSummary]>;
    dependencies: Iterable<ModuleInterface>;
}): Map<string, CheckedSchema> {
    const { sourceId, summaries, dependencies } = input;
    // A generated shape refers to an imported capability by its `schema` member;
    // external artifacts need the type identity that member belongs to.
    const typeBySchemaMember = new Map<string, string>();
    for (const dependency of dependencies)
        for (const [typeIdentity, member] of dependency.schemaMembers)
            typeBySchemaMember.set(member, typeIdentity);
    const shapes = new Map<string, CheckedSchema>();
    for (const [local, summary] of summaries) {
        const localIdentity = (name: string) => declarationIdentity(sourceId, name.split('.'));
        const shape = resolveSchemaShape(summary.shape, localIdentity, (placeholder) => {
            const member = summary.placeholders.get(placeholder);
            return member === undefined ? undefined : typeBySchemaMember.get(member);
        });
        if (!shape) continue;
        shapes.set(localIdentity(local), {
            name: summary.name,
            ...(summary.description !== undefined ? { description: summary.description } : {}),
            shape,
        });
    }
    return shapes;
}

/**
 * The identities of the nominal resource types declared in a unit, including those that are
 * private.
 */
export function resourceTypes(input: {
    types: ReadonlyMap<string, TypeDefinition>;
    implementation: Iterable<readonly [string, TypeDefinition]>;
}): Set<string> {
    return new Set(
        [...input.types, ...input.implementation]
            .filter(([, definition]) => definition.kind === 'nominal' && definition.resource)
            .map(([name]) => name),
    );
}

/** The names a unit binds for its importers, by the identities it declares. */
export function unitBindings(input: {
    sourceId: string;
    names: Names;
    values: UnitAnalysis['interface']['values'];
    poisoned: UnitAnalysis['poisoned'];
}): UnitBindings {
    const { sourceId, names, values, poisoned } = input;
    const identity = (name: string) => declarationIdentity(sourceId, name.split('.'));
    return {
        // A poisoned name has no definition to export to a host.
        values: new Map(
            [...names.values.keys(), ...names.members.keys()].flatMap((name) => {
                const value = values.get(identity(name));
                return value && !poisoned.has(identity(name))
                    ? [[name, value.definition] as const]
                    : [];
            }),
        ),
        types: new Map([...names.types.keys()].map((name) => [name, identity(name)])),
        constants: new Set(names.constants),
    };
}

/**
 * The names a unit's file makes visible to the scope of its own importers: what it imports, and
 * what it binds itself. It reads `metadataTypes` as it was before the unit was added. A name from
 * a compiler-only import is left out.
 */
export function unitScope(input: {
    unit: ModuleUnit;
    values: ImportScope['values'];
    types: ImportScope['types'];
    importedValues: ImportScope['importedValues'];
    poisoned: UnitAnalysis['poisoned'];
    metadataTypes: ReadonlyMap<string, TypeDefinition>;
    bindings: UnitBindings;
}): UnitScope {
    const { unit, values, types, importedValues, poisoned, metadataTypes, bindings } = input;
    const compilerNames = unit.imports
        .filter((edge) => edge.item.compilerOnly)
        .map((edge) => edge.item.alias!.text);
    const sourceVisible = (name: string) =>
        !compilerNames.some((prefix) => name === prefix || name.startsWith(`${prefix}.`));
    return {
        values: new Map([
            ...[...values].flatMap(([name, identity]) => {
                const entry = importedValues.get(identity);
                return sourceVisible(name) && entry && !poisoned.has(identity)
                    ? [[name, entry.definition] as const]
                    : [];
            }),
            ...bindings.values,
        ]),
        types: new Map([
            ...[...types].filter(
                ([name, identity]) =>
                    sourceVisible(name) && metadataTypes.has(identity) && !poisoned.has(identity),
            ),
            ...bindings.types,
        ]),
    };
}
