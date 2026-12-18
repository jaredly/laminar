import { EFFECT_INTERFACE_VERSION } from './effects.ts';
import { retainedTypeAliases } from './lowering/type-aliases.ts';
// File scopes and linking, without filesystem access. Metadata is carried separately from
// source-visible names: a dependency's private implementation never enters an importer scope.
import { analyzeUnit, backendError, settleRejection } from './frontend/unit-check.ts';
import { CompileError } from './core/errors.ts';
import { loadModuleGraph, type ModuleUnit } from './module-graph.ts';
import { splitOptions, type SourceOptions } from './check-options.ts';
import type { SourceUnit } from './sources.ts';
import type { Diagnostic } from './diagnostics.ts';
import type { CheckedInterface } from './frontend/check.ts';
import { isTypeDecl, type Linear, type FlatTopItem } from './frontend/ast.ts';
import {
    resolveDecl,
    resolveItem,
    resolveType,
    type Expansion,
    type Names,
    type Scope,
} from './frontend/impls.ts';
import { declarationIdentity, decodeDeclarationIdentity } from './frontend/identity.ts';
import { preludeTypes } from './frontend/builtins.ts';
import { schemaModuleId } from './frontend/schema-library.ts';
import { builtinSourceNames } from './frontend/builtin-modules.ts';
import { isBuiltinTypeName, isPreludeTypeName } from './frontend/type-names.ts';
import { importScheme } from './core/ir-scheme.ts';
import { lowerTypedProgram } from './typed-ir/lower-typed.ts';
import { isElaboration, type AnalysisDefinition } from './frontend/elaborated.ts';
import { TypeDiagnostic, mapFlow, mapType, type Ty } from './frontend/types.ts';
import { Inferencer, type TypeDefinition } from './frontend/infer.ts';
import type { IRScheme } from './typed-ir/typed-ir.ts';
import { comparableUnions } from './frontend/constraints.ts';
import { typeOf } from './frontend/identity.ts';
import { inferredExports } from './published.ts';
import { optionsFingerprint, unitSalt, type ItemCache, type ItemChecking } from './item-cache.ts';
import { encodeValue } from './item-codec.ts';
import { interfaceFingerprint } from './runtime/fingerprint.ts';
import { stableHash } from './stable-hash.ts';
import type { ExternalInterfaces } from './frontend/item-graph.ts';
import { resolveSchemaShape, type CheckedSchema } from './schema-shapes.ts';

type Export = { identity: string; kind: 'type' | 'value'; constant: boolean; loc: number };
export type ModuleInterface = {
    effectInterfaceVersion: number;
    source: SourceUnit;
    exports: ReadonlyMap<string, Export>;
    /** Public paths that could not be published, with why. Only deferral leaves any. */
    poisoned: ReadonlyMap<string, Diagnostic>;
    checked: CheckedInterface;
    /** Type identities that publish a schema, with the identity of their `schema` member. */
    schemaMembers: ReadonlyMap<string, string>;
    /**
     * Each authorized type's checked shape, by canonical identity. This includes nested
     * private types, so an external artifact can inline the shape its owner published.
     */
    schemaShapes: ReadonlyMap<string, CheckedSchema>;
    /**
     * Canonical identities of the resources this module publishes. The package coordinator
     * authorizes these for the foreign boundary; no adapter symbol or path grants access.
     */
    resourceTypes: ReadonlySet<string>;
};

type UnitAnalysis = ReturnType<typeof analyzeUnit>;
type UnitBindings = {
    values: ReadonlyMap<string, string>;
    types: ReadonlyMap<string, string>;
    constants: ReadonlySet<string>;
};

/**
 * What checking a graph produces, and the one input to everything after it: lowering, test
 * lowering, and the item and provenance summary of the root unit.
 */
export type CheckedProgram = {
    runtimeAuthority: UnitAnalysis['runtimeAuthority'];
    diagnostics: Diagnostic[];
    graph: ReturnType<typeof loadModuleGraph>;
    interfaces: Map<ModuleUnit, ModuleInterface>;
    analyses: Map<ModuleUnit, UnitAnalysis>;
    bindings: Map<ModuleUnit, UnitBindings>;
    rootBindings: UnitBindings;
    rootScope: { values: ReadonlyMap<string, string>; types: ReadonlyMap<string, string> };
    elaborations: AnalysisDefinition[];
    itemCache: ItemCache | undefined;
    imports: IRScheme[];
    hostedDeclarations: UnitAnalysis['hostedDeclarations'];
    /** The root unit's analysis, from which its items and provenance are described. */
    root: UnitAnalysis;
};

/** Check each file in its own scope, publishing successful interfaces only. */
export function analyzeProgram(root: SourceUnit, options: SourceOptions = {}): CheckedProgram {
    const { graph: graphOptions, check, authority, itemCache } = splitOptions(options);
    const graph = loadModuleGraph(root, { ...graphOptions, mode: check.mode, ints: check.ints });
    const builtinNames = builtinSourceNames();
    const interfaces = new Map<ModuleUnit, ModuleInterface>();
    const analyses = new Map<ModuleUnit, UnitAnalysis>();
    const diagnostics: Diagnostic[] = [];
    let blocking = false;
    /** Diagnostics a unit's own report dropped for being past the limit. */
    let omitted = 0;
    const defer = check.typeErrors === 'defer';
    const bindings = new Map<ModuleUnit, UnitBindings>();
    const scopeBindings = new Map<
        ModuleUnit,
        { values: ReadonlyMap<string, string>; types: ReadonlyMap<string, string> }
    >();
    const elaborations: AnalysisDefinition[] = [];
    const imports = new Map<string, IRScheme>();
    // Resolved metadata is needed for transitive types, but gives no source spelling to them.
    const metadata: CheckedInterface = {
        values: new Map(),
        types: new Map(),
        constructors: new Map(),
        implementation: { types: new Map(), constructors: new Map() },
    };
    // What every unit checked so far publishes, by `refId` (`value:<identity>`, `type:<identity>`):
    // the hash of a definition's interface, or of a type's declaration. The keys of the items of a
    // unit that uses them are made from these, so an edit that leaves a definition's interface as
    // it was does not reach the units that use it.
    const publishedHashes = new Map<string, string>();
    const optionsKey = itemCache ? optionsFingerprint(check, authority, graph) : '';
    /** Units whose definitions publish no hash, and so those that use them cannot be keyed. */
    const unkeyed = new Set<ModuleUnit>();
    let unhashable = 0;
    for (const unit of graph.order) {
        const supplied = graphOptions.moduleInterfaces?.get(unit.source.id);
        if (supplied) {
            if (supplied.effectInterfaceVersion !== EFFECT_INTERFACE_VERSION)
                throw Error('Unsupported effect interface version');
            if (unit === graph.root || supplied.source.id !== unit.source.id)
                throw Error('A checked interface must belong to its dependency module');
            interfaces.set(unit, supplied);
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
            bindings.set(unit, { values, types, constants });
            for (const value of supplied.checked.values.values()) {
                const entry = importScheme(value.definition, value.scheme);
                imports.set(entry.definition, entry);
            }
            for (const [name, value] of supplied.checked.types)
                (metadata.types as Map<string, typeof value>).set(name, value);
            for (const [name, value] of supplied.checked.constructors)
                (metadata.constructors as Map<string, typeof value>).set(name, value);
            for (const [name, value] of supplied.checked.implementation?.types ?? [])
                (metadata.implementation!.types as Map<string, typeof value>).set(name, value);
            for (const [name, value] of supplied.checked.implementation?.constructors ?? [])
                (metadata.implementation!.constructors as Map<string, typeof value>).set(
                    name,
                    value,
                );
            if (itemCache) {
                // Only the interface is known, so what it publishes is a hash of that.
                const hashed = (value: unknown): string => {
                    try {
                        return stableHash(encodeValue(value));
                    } catch {
                        return stableHash(`unhashable ${unhashable++}`);
                    }
                };
                for (const [name, value] of supplied.checked.types)
                    publishedHashes.set(`type:${name}`, hashed(value));
                for (const [name, value] of supplied.checked.values)
                    publishedHashes.set(
                        `value:${name}`,
                        hashed([
                            interfaceFingerprint(
                                importScheme(value.definition, value.scheme),
                                (t) => publishedHashes.get(`type:${t}`),
                            ),
                            value.scheme.loopedErrors,
                            value.scheme.silenced,
                            value.scheme.heldAcrossThrow,
                        ]),
                    );
            }
            continue;
        }
        const errors: Diagnostic[] = [];
        const values = new Map<string, string>(),
            types = new Map<string, string>();
        const outer = {
            values: new Map<string, number>(),
            types: new Map<string, number>(),
            members: new Map<string, number>(),
            constants: new Set<string>(),
        };
        const bound = new Map<string, number>();
        const declarations = new Map<string, number>();
        for (const item of unit.items) {
            if (isTypeDecl(item)) declarations.set(item.name.text, item.name.loc);
            else if (item.type === 'const' || item.type === 'decl')
                declarations.set(item.name.text, item.name.loc);
            else if (item.type === 'fn' && item.name) declarations.set(item.name, item.loc);
        }
        const fail = (
            code: string,
            message: string,
            loc: number,
            previous?: number,
        ): Diagnostic => {
            const diagnostic: Diagnostic = {
                stage: 'type',
                code,
                message,
                primary: { sourceId: unit.source.id, span: { start: loc, end: loc + 1 } },
                related:
                    previous === undefined
                        ? []
                        : [
                              {
                                  sourceId: unit.source.id,
                                  span: { start: previous, end: previous + 1 },
                                  label: 'the other binding is here',
                              },
                          ],
                help: [],
            };
            errors.push(diagnostic);
            return diagnostic;
        };
        /** Names this file imports that mean nothing, by their identities. */
        const poisoned = new Map<string, Diagnostic>();
        /** Names whose import was refused, so that neither meaning is taken. */
        const refused: { name: string; plain: boolean; cause: Diagnostic }[] = [];
        const poison = (name: string, identity: string, cause: Diagnostic, loc: number) => {
            values.set(name, identity);
            types.set(name, identity);
            outer.values.set(name, loc);
            outer.types.set(name, loc);
            poisoned.set(identity, cause);
        };
        const bind = (name: string, exp: Export, loc: number) => {
            const previous = bound.get(name) ?? declarations.get(name);
            if (
                previous !== undefined ||
                isBuiltinTypeName(name) ||
                isPreludeTypeName(name) ||
                builtinNames.has(name)
            ) {
                const cause = fail(
                    'import-conflict',
                    `Imported name \`${name}\` conflicts with another file binding`,
                    loc,
                    previous,
                );
                // A built-in keeps its meaning; only the qualified imports are in doubt.
                const plain = !isBuiltinTypeName(name) && !isPreludeTypeName(name);
                refused.push({ name, plain: plain && !builtinNames.has(name), cause });
                return;
            }
            bound.set(name, loc);
            (exp.kind === 'type' ? types : values).set(name, exp.identity);
            (exp.kind === 'type' ? outer.types : outer.values).set(name, loc);
            if (exp.constant) outer.constants.add(exp.identity);
        };
        let unavailable = false;
        const importedValues = new Map<
            string,
            { scheme: import('./frontend/types.ts').Scheme; definition: string }
        >();
        /** Imported types whose owner published a schema, by identity, with its member. */
        const schemaImports = new Map<string, string>();
        for (const edge of unit.imports) {
            const dependency = interfaces.get(edge.target);
            if (!dependency) {
                unavailable = true;
                continue;
            }
            for (const [identity, member] of dependency.schemaMembers)
                schemaImports.set(identity, member);
            const name = edge.item.alias?.text ?? edge.target.typeName!;
            const nameLoc = edge.item.alias?.loc ?? edge.item.loc;
            const rootExport = dependency.exports.get('');
            if (rootExport) bind(name, rootExport, nameLoc);
            for (const [path, exp] of dependency.exports) {
                if (path === '') continue;
                (exp.kind === 'type' ? types : values).set(`${name}.${path}`, exp.identity);
                if (exp.constant) outer.constants.add(exp.identity);
            }
            const target = (path: string) =>
                declarationIdentity(edge.target.source.id, [
                    edge.target.typeName!,
                    ...(path ? path.split('.') : []),
                ]);
            for (const [path, cause] of dependency.poisoned)
                poison(path ? `${name}.${path}` : name, target(path), cause, nameLoc);
            for (const exposed of edge.item.exposing ?? []) {
                const exp = dependency.exports.get(exposed.text);
                const cause = dependency.poisoned.get(exposed.text);
                if (cause && !exposed.text.includes('.'))
                    poison(exposed.text, target(exposed.text), cause, exposed.loc);
                else if (!exp || exposed.text.includes('.')) {
                    const unknown = fail(
                        'unknown-exposure',
                        `No direct public member \`${exposed.text}\``,
                        exposed.loc,
                    );
                    refused.push({ name: exposed.text, plain: true, cause: unknown });
                } else bind(exposed.text, exp, exposed.loc);
            }
            for (const [key, value] of dependency.checked.values) {
                importedValues.set(key, value);
                outer.members.set(key, edge.item.loc);
            }
        }
        // A failed dependency publishes no interface. Continue independent graph branches.
        if (unavailable) {
            blocking = true;
            continue;
        }
        if (errors.length) {
            diagnostics.push(...errors);
            if (!defer) {
                blocking = true;
                continue;
            }
            for (const { name, plain, cause } of refused) {
                const doubted = [...values.keys(), ...types.keys()].filter((key) =>
                    key.startsWith(`${name}.`),
                );
                for (const key of new Set([...(plain ? [name] : []), ...doubted])) {
                    const local = declarations.get(key);
                    // A local declaration of the name resolves to its own identity.
                    if (local !== undefined)
                        poisoned.set(declarationIdentity(unit.source.id, key.split('.')), cause);
                    else
                        poison(
                            key,
                            declarationIdentity(unit.source.id, ['$refused', ...key.split('.')]),
                            cause,
                            cause.primary!.span.start,
                        );
                }
            }
        }
        const scope: Scope = { values, types };
        let originalNames: Names | undefined;
        let ownItems: readonly FlatTopItem[] = [];
        const identity = (name: string) => declarationIdentity(unit.source.id, name.split('.'));
        const rejectionScope: Scope = {
            values: new Map(values),
            types: new Map(types),
            methods: new Map(),
        };
        const transform = (expanded: Expansion, rejection = false): Expansion => {
            if (!rejection) originalNames = expanded.names;
            const collisions: Expansion['errors'] = [];
            const collide = (
                error: TypeDiagnostic,
                lost: Partial<Expansion['errors'][0]['lost']>,
            ) => {
                if (!defer) throw error;
                collisions.push({
                    error,
                    source: expanded.sources.length,
                    lost: { values: [], types: [], ...lost },
                });
            };
            for (const [name, loc] of expanded.names.types) {
                if (!rejection && (isBuiltinTypeName(name) || isPreludeTypeName(name)))
                    collide(
                        new TypeDiagnostic('duplicate-type', loc, `Type ${name} already exists`),
                        { types: [name] },
                    );
            }
            for (const [name, loc] of expanded.names.values) {
                if (!rejection && builtinNames.has(name))
                    collide(
                        new TypeDiagnostic(
                            'duplicate-definition',
                            loc,
                            `Definition ${name} already exists`,
                        ),
                        { values: [name] },
                    );
            }
            const localIdentity = (name: string) =>
                rejection &&
                (isBuiltinTypeName(name) || isPreludeTypeName(name) || builtinNames.has(name))
                    ? name
                    : identity(name);
            const localTypes = new Map(
                [...expanded.names.types.keys()].map((name) => [name, localIdentity(name)]),
            );
            const localValues = new Map(
                [...expanded.names.values.keys(), ...expanded.names.members.keys()].map((name) => [
                    name,
                    localIdentity(name),
                ]),
            );
            // Only a dotted name is a member; a plain name is a top-level definition.
            const localMethods = new Map([...localValues].filter(([name]) => name.includes('.')));
            if (!rejection) {
                localValues.forEach((v, k) =>
                    (rejectionScope.values as Map<string, string>).set(k, v),
                );
                localTypes.forEach((v, k) =>
                    (rejectionScope.types as Map<string, string>).set(k, v),
                );
                localMethods.forEach((v, k) =>
                    (rejectionScope.methods as Map<string, string>).set(k, v),
                );
            }
            const localScope = {
                values: new Map([...rejectionScope.values, ...localValues]),
                types: new Map([...rejectionScope.types, ...localTypes]),
                methods: new Map([...(rejectionScope.methods ?? []), ...localMethods]),
            };
            const item = (n: FlatTopItem): FlatTopItem => {
                if (isTypeDecl(n))
                    return resolveDecl(
                        n,
                        localTypes.get(n.name.text) ?? n.name.text,
                        localScope.types,
                    );
                if (n.type === 'decl')
                    return {
                        ...n,
                        name: { ...n.name, text: localValues.get(n.name.text) ?? n.name.text },
                        ann: resolveType(n.ann, localScope.types),
                    };
                if (n.type === 'rejects') return n;
                if (n.type === 'test') return { ...n, body: resolveItem(n.body, localScope) };
                const resolved = resolveItem(n as Linear, localScope);
                return resolved.type === 'fn' && resolved.name
                    ? { ...resolved, name: localValues.get(resolved.name) ?? resolved.name }
                    : resolved;
            };
            const remap = (table: ReadonlyMap<string, number>, map: ReadonlyMap<string, string>) =>
                new Map([...table].map(([name, loc]) => [map.get(name) ?? name, loc]));
            const items = expanded.items.map(item);
            if (!rejection) ownItems = items;
            return {
                ...expanded,
                items,
                errors: [...expanded.errors, ...collisions].map((error) => ({
                    ...error,
                    // A refused declaration is lost by identity, and by the name it was written
                    // with: a use of what resolved to nothing still has that name.
                    lost: {
                        values: error.lost.values.flatMap((name) => [identity(name), name]),
                        types: error.lost.types.flatMap((name) => [identity(name), name]),
                    },
                })),
                names: {
                    types: remap(expanded.names.types, localTypes),
                    values: remap(expanded.names.values, localValues),
                    members: remap(expanded.names.members, localValues),
                    constants: new Set([...expanded.names.constants].map(identity)),
                },
            };
        };
        const report = (found: readonly Diagnostic[]) => {
            const display = new Map<string, string>();
            for (const [name, target] of [...types, ...values])
                if (!display.has(target)) display.set(target, name);
            if (originalNames)
                for (const name of [
                    ...originalNames.types.keys(),
                    ...originalNames.values.keys(),
                    ...originalNames.members.keys(),
                ])
                    display.set(identity(name), name);
            for (const name of metadata.types.keys()) {
                if (display.has(name)) continue;
                const declaration = decodeDeclarationIdentity(name);
                if (!declaration) continue;
                const source = graph.sources.get(declaration.sourceId);
                const file = source.path.replace(`${graph.sourceRoot}/`, '').replace(/\.lm$/, '');
                const typeName = graph.units.get(source.id)?.typeName;
                const suffix =
                    declaration.path[0] === typeName ? declaration.path.slice(1) : declaration.path;
                display.set(name, [file, ...suffix].join('.'));
            }
            const show = (text: string) =>
                [...display]
                    .sort(([a], [b]) => b.length - a.length)
                    .reduce((s, [id, name]) => s.replaceAll(id, name), text);
            return found.map((d) => ({
                ...d,
                message: show(d.message),
                help: d.help.map(show),
                primary: d.primary && {
                    ...d.primary,
                    ...(d.primary.label ? { label: show(d.primary.label) } : {}),
                },
                related: d.related.map((mark) => ({ ...mark, label: show(mark.label) })),
            }));
        };
        // Check the unit group by group, when what it imports can be keyed, and nothing about
        // how it was imported is wrong.
        let itemChecking: ItemChecking | undefined;
        if (
            itemCache &&
            !errors.length &&
            !poisoned.size &&
            !unit.imports.some((edge) => unkeyed.has(edge.target))
        ) {
            /** What each member name of the imports means, by the name written after its dot. */
            let shorts: Map<string, string[]> | undefined;
            const hashes = new Map<string, string | undefined>();
            const members = (name: string): string | undefined => {
                if (!shorts) {
                    shorts = new Map();
                    for (const identity of importedValues.keys()) {
                        const path = decodeDeclarationIdentity(identity)?.path;
                        if (!path || path.length < 2) continue;
                        const short = path[path.length - 1]!;
                        shorts.set(short, [...(shorts.get(short) ?? []), identity]);
                    }
                }
                if (hashes.has(name)) return hashes.get(name);
                const found = (shorts.get(name) ?? []).sort();
                const hash = found.length
                    ? stableHash(
                          JSON.stringify(
                              found.map((id) => [id, publishedHashes.get(`value:${id}`)]),
                          ),
                      )
                    : undefined;
                hashes.set(name, hash);
                return hash;
            };
            const external: ExternalInterfaces = (kind, name) =>
                kind === 'method' ? members(name) : publishedHashes.get(`${kind}:${name}`);
            itemChecking = {
                cache: itemCache,
                external,
                salt: unitSalt({
                    version: itemCache.version,
                    options: optionsKey,
                    sourceId: unit.source.id,
                    typeName: unit.typeName,
                    values,
                    types,
                    constants: outer.constants,
                    schemaImports,
                }),
            };
        } else if (itemCache) unkeyed.add(unit);
        try {
            const checked = analyzeUnit(unit.source, {
                sources: graph.sources,
                policy: graph.policy,
                ...check,
                ...authority,
                items: unit.items,
                interfaces: [
                    metadata,
                    { values: importedValues, types: new Map(), constructors: new Map() },
                ],
                outer,
                scope,
                transform,
                rejectionScope,
                rejectionTransform: (expanded) => transform(expanded, true),
                poisoned,
                schemaImports,
                docs: unit.docs,
                itemChecking,
            });
            for (const [ref, hash] of checked.published ?? []) publishedHashes.set(ref, hash);
            diagnostics.push(...report(checked.diagnostics));
            /** The public path of an identity this file declares, if it has one. */
            const publicPath = (name: string): string | undefined => {
                const declaration = decodeDeclarationIdentity(name);
                if (declaration?.sourceId !== unit.source.id) return undefined;
                return declaration.path[0] === unit.typeName
                    ? declaration.path.slice(1).join('.')
                    : undefined;
            };
            const unpublished = new Map<string, Diagnostic>();
            for (const [name, cause] of checked.poisoned) {
                const path = publicPath(name);
                if (path !== undefined) unpublished.set(path, report([cause])[0]!);
            }
            const exports = new Map<string, Export>();
            if (unit.typeName) {
                const add = (name: string, kind: Export['kind'], loc: number) => {
                    if (name !== unit.typeName && !name.startsWith(`${unit.typeName}.`)) return;
                    const path =
                        name === unit.typeName ? '' : name.slice(unit.typeName!.length + 1);
                    exports.set(path, {
                        identity: identity(name),
                        kind,
                        loc,
                        constant: originalNames!.constants.has(name),
                    });
                };
                originalNames!.types.forEach((loc, name) => add(name, 'type', loc));
                originalNames!.members.forEach((loc, name) => add(name, 'value', loc));
            }
            unpublished.forEach((_, path) => exports.delete(path));
            const publicValues = new Set(
                [...exports.values()].filter((e) => e.kind === 'value').map((e) => e.identity),
            );
            // A public alias does not make its private target public. Only nominal declarations
            // reachable by their declaring module's exported paths may occur after expansion.
            const reachable = new Set([
                ...[...interfaces.values()].flatMap((iface) =>
                    [...iface.exports.values()]
                        .filter((exp) => exp.kind === 'type')
                        .map((exp) => exp.identity),
                ),
                ...[...exports.values()]
                    .filter((exp) => exp.kind === 'type')
                    .map((exp) => exp.identity),
            ]);
            const allTypes = new Map([
                ...preludeTypes(),
                ...metadata.types,
                ...checked.interface.types,
            ]);
            const aliases = new Inferencer(undefined, undefined, undefined, allTypes, {
                linearTypes: graph.policy.linearTypes,
                aliasDefinitions: metadata.implementation!.types,
            });
            const leaks: Diagnostic[] = [];
            /** The private types each public path exposes. */
            const exposes = (path: string, exp: Export) => {
                const hidden = new Set<string>();
                const inspect = (type: Ty) =>
                    mapType(type, (t) => {
                        if (
                            t.tag === 'con' &&
                            decodeDeclarationIdentity(t.name) &&
                            !reachable.has(t.name)
                        )
                            hidden.add(t.name);
                        return undefined;
                    });
                if (exp.kind === 'value')
                    inspect(checked.interface.values.get(exp.identity)!.scheme.body);
                else {
                    const definition = checked.interface.types.get(exp.identity)!;
                    if (definition.kind === 'nominal') {
                        if (!definition.opaque) inspect(definition.backing);
                    } else if (definition.kind === 'alias')
                        mapFlow(aliases.aliasBody(exp.identity), inspect);
                }
                return hidden;
            };
            const leaking = new Map<string, Diagnostic>();
            for (const [path, exp] of exports) {
                for (const name of exposes(path, exp)) {
                    const declaration = decodeDeclarationIdentity(name)!;
                    const privateName = declaration.path.join('.');
                    const loc = originalNames!.types.get(privateName);
                    const leak: Diagnostic = {
                        stage: 'type',
                        code: 'private-type-leak',
                        message: `Public \`${unit.typeName}${path ? '.' + path : ''}\` exposes private nominal type \`${privateName}\``,
                        primary: {
                            sourceId: unit.source.id,
                            span: { start: exp.loc, end: exp.loc + 1 },
                        },
                        related:
                            loc === undefined
                                ? []
                                : [
                                      {
                                          sourceId: declaration.sourceId,
                                          span: {
                                              start: loc,
                                              end: loc + privateName.split('.').at(-1)!.length,
                                          },
                                          label: 'private nominal type declared here',
                                      },
                                  ],
                        help: [
                            'Expose the nominal declaration through its declaring module’s impl, or use a public type in this interface',
                        ],
                    };
                    leaks.push(leak);
                    if (!leaking.has(path)) leaking.set(path, leak);
                }
            }
            if (leaks.length && !defer) throw CompileError.inSources(graph.sources, leaks);
            if (leaks.length) {
                diagnostics.push(...report(leaks));
                // Withdrawing a type can leave others exposing it, which are withdrawn too.
                while (leaking.size) {
                    for (const [path, leak] of leaking) {
                        const exp = exports.get(path)!;
                        if (exp.kind === 'type') reachable.delete(exp.identity);
                        exports.delete(path);
                        unpublished.set(path, report([leak])[0]!);
                    }
                    const [cause] = leaking.values();
                    leaking.clear();
                    for (const [path, exp] of exports)
                        if (exposes(path, exp).size) leaking.set(path, cause!);
                }
            }
            // The compiler-supplied Schema module is trusted; it is not a user library.
            if (check.published && unit.typeName && unit.source.id !== schemaModuleId) {
                const unspecified = inferredExports({
                    sourceId: unit.source.id,
                    items: ownItems,
                    exports,
                    publicName: (path) => (path ? `${unit.typeName}.${path}` : unit.typeName!),
                    values: checked.interface.values,
                    types: new Map([...metadata.implementation!.types, ...allTypes]),
                    marks: graph.policy.linearTypes,
                    named: new Set(types.values()),
                });
                if (unspecified.length && !defer)
                    throw CompileError.inSources(graph.sources, report(unspecified));
                diagnostics.push(...report(unspecified));
            }
            bindings.set(unit, {
                // A poisoned name has no definition to export to a host.
                values: new Map(
                    [...originalNames!.values.keys(), ...originalNames!.members.keys()].flatMap(
                        (name) => {
                            const value = checked.interface.values.get(identity(name));
                            return value && !checked.poisoned.has(identity(name))
                                ? [[name, value.definition] as const]
                                : [];
                        },
                    ),
                ),
                types: new Map(
                    [...originalNames!.types.keys()].map((name) => [name, identity(name)]),
                ),
                constants: new Set(originalNames!.constants),
            });
            const compilerNames = unit.imports
                .filter((edge) => edge.item.compilerOnly)
                .map((edge) => edge.item.alias!.text);
            const sourceVisible = (name: string) =>
                !compilerNames.some((prefix) => name === prefix || name.startsWith(`${prefix}.`));
            scopeBindings.set(unit, {
                values: new Map([
                    ...[...values].flatMap(([name, identity]) => {
                        const entry = importedValues.get(identity);
                        return sourceVisible(name) && entry && !checked.poisoned.has(identity)
                            ? [[name, entry.definition] as const]
                            : [];
                    }),
                    ...bindings.get(unit)!.values,
                ]),
                types: new Map([
                    ...[...types].filter(
                        ([name, identity]) =>
                            sourceVisible(name) &&
                            metadata.types.has(identity) &&
                            !checked.poisoned.has(identity),
                    ),
                    ...bindings.get(unit)!.types,
                ]),
            });
            const display = (definition: AnalysisDefinition): AnalysisDefinition => {
                if (isElaboration(definition))
                    return {
                        ...definition,
                        ...(definition.traps
                            ? {
                                  traps: definition.traps.map((trap) => {
                                      const sourceId = trap.diagnostic.primary?.sourceId;
                                      return {
                                          ...trap,
                                          diagnostic: report([trap.diagnostic])[0]!,
                                          ...(sourceId
                                              ? { trapPath: graph.sources.get(sourceId).path }
                                              : {}),
                                      };
                                  }),
                              }
                            : {}),
                        bindings: definition.bindings.map((binding) => {
                            const declaration = decodeDeclarationIdentity(binding.name);
                            return declaration
                                ? { ...binding, displayName: declaration.path.join('.') }
                                : binding;
                        }),
                    };
                // The runtime report of a trap uses the names diagnostics do, in the file
                // its cause is in.
                const sourceId = definition.diagnostic.primary?.sourceId;
                return {
                    ...definition,
                    diagnostic: report([definition.diagnostic])[0]!,
                    ...(sourceId ? { trapPath: graph.sources.get(sourceId).path } : {}),
                };
            };
            // Display names are a function of the definition, so what a unit cache knows of one
            // it knows of the other.
            const named = (definition: AnalysisDefinition): AnalysisDefinition => {
                const result = display(definition);
                itemCache?.units.derive(definition, result);
                return result;
            };
            const firstElaboration = elaborations.length;
            elaborations.push(...checked.executable.map(named));
            analyses.set(unit, {
                ...checked,
                tests: checked.tests.map((test) =>
                    'rejects' in test
                        ? test
                        : { ...test, elaborations: test.elaborations.map(named) },
                ),
            });
            for (const entry of checked.imports) {
                const previous = imports.get(entry.definition);
                if (entry.serviceTemplate && previous) continue;
                if (
                    previous &&
                    !previous.serviceTemplate &&
                    !entry.serviceTemplate &&
                    JSON.stringify(previous) !== JSON.stringify(entry)
                )
                    throw Error(`Inconsistent IR import ${entry.definition}`);
                imports.set(entry.definition, entry);
            }
            const capabilities = comparableUnions(checked.imports, new Map(), checked.nominalTypes);
            const publicTypes = new Set(
                [...exports.values()].filter((e) => e.kind === 'type').map((e) => e.identity),
            );
            // Checked alias syntax keeps its canonical declaring-scope names. The checker
            // resolves any private alias dependencies through compiler-only metadata.
            const sourceTypes = new Map<string, TypeDefinition>(
                [...checked.interface.types].flatMap<[string, TypeDefinition]>(
                    ([name, definition]) => {
                        if (!publicTypes.has(name)) return [];
                        if (definition.kind !== 'nominal' || !definition.opaque)
                            return [[name, definition] as const];
                        const summary = capabilities.get(name);
                        const entry = [...exports.values()].find(
                            (e) => e.kind === 'type' && e.identity === name,
                        )!;
                        const publicName = decodeDeclarationIdentity(name)!.path.at(-1)!;
                        return [
                            [
                                name,
                                {
                                    kind: 'abstract' as const,
                                    declaration: {
                                        sourceId: unit.source.id,
                                        loc: entry.loc,
                                        end: entry.loc + publicName.length,
                                    },
                                    params: definition.params,
                                    opaque: true as const,
                                    ...(definition.linear ? { linear: true } : {}),
                                    ...(definition.resource ? { resource: true } : {}),
                                    ...(definition.deriveEq
                                        ? { deriveEq: definition.deriveEq }
                                        : {}),
                                    ...(definition.deriveSchema
                                        ? { deriveSchema: definition.deriveSchema }
                                        : {}),
                                    capabilities: {
                                        impossible: summary?.impossible ?? false,
                                        required: [...(summary?.required ?? [])],
                                        equalityImpossible: summary?.equalityImpossible ?? true,
                                        equalityRequired: [...(summary?.equalityRequired ?? [])],
                                        schema: !!definition.deriveSchema,
                                    },
                                },
                            ] as const,
                        ];
                    },
                ),
            );
            const sourceConstructors = new Map(
                [...checked.interface.constructors].filter(
                    ([key]) => sourceTypes.get(typeOf(key))?.kind === 'nominal',
                ),
            );
            // An exported type's usable capability, by the canonical identity of its `schema`
            // member. Aliases carry their target's capability, never a new grant.
            const identityByPath = new Map(
                [...exports].flatMap(([path, exp]) =>
                    exp.kind === 'type' ? [[path, exp.identity] as const] : [],
                ),
            );
            const memberOf = (
                definition: TypeDefinition,
                path: string,
                seen: Set<string>,
            ): string | undefined => {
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
                const targetPath = [...identityByPath].find(([, id]) => id === target)?.[0];
                const targetDefinition = sourceTypes.get(target);
                return targetPath === undefined || !targetDefinition
                    ? undefined
                    : memberOf(targetDefinition, targetPath, seen);
            };
            const schemaMembers = new Map<string, string>();
            for (const [path, exp] of exports) {
                if (exp.kind !== 'type') continue;
                const definition = sourceTypes.get(exp.identity);
                if (!definition) continue;
                const member = memberOf(definition, path, new Set());
                if (member !== undefined) schemaMembers.set(exp.identity, member);
            }
            // A generated shape refers to an imported capability by its `schema` member;
            // external artifacts need the type identity that member belongs to.
            const typeBySchemaMember = new Map<string, string>();
            for (const dependency of interfaces.values())
                for (const [typeIdentity, member] of dependency.schemaMembers)
                    typeBySchemaMember.set(member, typeIdentity);
            const schemaShapes = new Map<string, CheckedSchema>();
            for (const [local, summary] of checked.schemaShapes ?? []) {
                const localIdentity = (name: string) =>
                    declarationIdentity(unit.source.id, name.split('.'));
                const shape = resolveSchemaShape(summary.shape, localIdentity, (placeholder) => {
                    const member = summary.placeholders.get(placeholder);
                    return member === undefined ? undefined : typeBySchemaMember.get(member);
                });
                if (!shape) continue;
                schemaShapes.set(localIdentity(local), {
                    name: summary.name,
                    ...(summary.description !== undefined
                        ? { description: summary.description }
                        : {}),
                    shape,
                });
            }
            const published: CheckedInterface = {
                values: new Map(
                    [...checked.interface.values].filter(([name]) => publicValues.has(name)),
                ),
                types: sourceTypes,
                constructors: sourceConstructors,
                implementation: {
                    types: checked.interface.types,
                    constructors: checked.interface.constructors,
                },
            };
            for (const [key, value] of sourceTypes)
                (metadata.types as Map<string, typeof value>).set(key, value);
            for (const [key, value] of sourceConstructors)
                (metadata.constructors as Map<string, typeof value>).set(key, value);
            for (const [key, value] of checked.interface.types)
                (metadata.implementation!.types as Map<string, typeof value>).set(key, value);
            for (const [key, value] of checked.interface.constructors)
                (metadata.implementation!.constructors as Map<string, typeof value>).set(
                    key,
                    value,
                );
            interfaces.set(unit, {
                effectInterfaceVersion: EFFECT_INTERFACE_VERSION,
                source: unit.source,
                exports,
                poisoned: unpublished,
                checked: published,
                schemaMembers,
                schemaShapes,
                // Declarations owned by this module, including private ones: a hosted
                // signature may name a private resource even though application source cannot.
                resourceTypes: new Set(
                    [...checked.interface.types, ...(checked.interface.implementation?.types ?? [])]
                        .filter(
                            ([, definition]) =>
                                definition.kind === 'nominal' && definition.resource,
                        )
                        .map(([name]) => name),
                ),
            });
        } catch (e) {
            if (!(e instanceof CompileError)) throw e;
            blocking = true;
            diagnostics.push(...report(e.diagnostics));
            omitted += e.omitted;
        }
    }
    const chains = new Map<ModuleUnit, Diagnostic['related']>([[graph.root, []]]);
    const visit = (unit: ModuleUnit) => {
        for (const edge of unit.imports) {
            if (chains.has(edge.target)) continue;
            chains.set(edge.target, [
                ...chains.get(unit)!,
                {
                    sourceId: unit.source.id,
                    span: { start: edge.item.loc, end: edge.item.loc + 6 },
                    label: 'imported here',
                },
            ]);
            visit(edge.target);
        }
    };
    if (diagnostics.length) visit(graph.root);
    const reported = diagnostics.map((d) => ({
        ...d,
        related: [...d.related, ...(chains.get(graph.units.get(d.primary?.sourceId ?? '')!) ?? [])],
    }));
    if (reported.some((d) => d.code === 'unknown-effect' || d.code.startsWith('platform/')))
        blocking = true;
    if (reported.length && (!defer || blocking))
        throw CompileError.inSources(graph.sources, reported, omitted);
    if (reported.length)
        check.onTypeErrors?.(CompileError.inSources(graph.sources, reported, omitted));
    return {
        runtimeAuthority: authority.selection?.authority,
        diagnostics: reported,
        graph,
        interfaces,
        analyses,
        bindings,
        rootBindings: bindings.get(graph.root)!,
        rootScope: scopeBindings.get(graph.root)!,
        elaborations,
        itemCache,
        imports: [...imports.values()],
        hostedDeclarations: [...analyses.values()].flatMap((a) => a.hostedDeclarations),
        root: analyses.get(graph.root)!,
    };
}

/** Whole-program checking and verified IR, with the root file supplying the execution entry. */
export function checkProgram(root: SourceUnit, options: SourceOptions = {}) {
    return lowerCheckedProgram(analyzeProgram(root, options));
}

/** Lower a previously analyzed graph once, preserving source and nominal metadata. */
export function lowerCheckedProgram(checked: CheckedProgram) {
    try {
        const nominalTypes = new Map(
            [...checked.analyses.values()].flatMap((a) =>
                a.nominalTypes.map((t) => [t.name, t] as const),
            ),
        );
        const program = lowerTypedProgram(
            checked.elaborations,
            checked.imports,
            [...nominalTypes.values()],
            checked.runtimeAuthority,
            checked.itemCache?.units,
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
    } catch (e) {
        throw backendError(e, checked.graph.sources);
    }
}

/** Run selection changes tests only: all reachable production definitions remain checked. */
export function checkProgramTests(
    root: SourceUnit,
    options: SourceOptions & { dependencies?: boolean } = {},
) {
    const checked = analyzeProgram(root, options);
    const units = options.dependencies ? checked.graph.order : [checked.graph.root];
    const nominalTypes = [
        ...new Map(
            [...checked.analyses.values()].flatMap((a) =>
                a.nominalTypes.map((t) => [t.name, t] as const),
            ),
        ).values(),
    ];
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
                for (const entry of [...checked.imports, ...test.imports]) {
                    const previous = imports.get(entry.definition);
                    if (entry.serviceTemplate && previous) continue;
                    if (
                        previous &&
                        !previous.serviceTemplate &&
                        !entry.serviceTemplate &&
                        JSON.stringify(previous) !== JSON.stringify(entry)
                    )
                        throw Error(`Inconsistent test IR import ${entry.definition}`);
                    imports.set(entry.definition, entry);
                }
                const program = lowerTypedProgram(
                    elaborations,
                    [...imports.values()],
                    nominalTypes,
                    checked.runtimeAuthority,
                );
                return {
                    name: test.name,
                    location: test.location,
                    source,
                    sources: checked.graph.sources,
                    program: {
                        ...program,
                        ...(checked.graph.declaredInts ? { ints: checked.graph.declaredInts } : {}),
                    },
                };
            } catch (e) {
                throw backendError(e, checked.graph.sources);
            }
        }),
    );
}
