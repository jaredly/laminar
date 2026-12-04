import { retainedTypeAliases } from './frontend/type-aliases.ts';
// File scopes and linking, without filesystem access. Metadata is carried separately from
// source-visible names: a dependency's private implementation never enters an importer scope.
import { analyzeUnit, backendError, CompileError, settleRejection } from './frontend.ts';
import { loadModuleGraph, type ModuleGraphOptions, type ModuleUnit } from './modules.ts';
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
import { builtinSourceBindings } from './frontend/builtin-modules.ts';
import { isBuiltinTypeName, isPreludeTypeName } from './frontend/type-names.ts';
import { lowerTypedProgram } from './typed-ir/lower-typed.ts';
import type { AnalysisDefinition } from './frontend/elaborated.ts';
import { TypeDiagnostic, mapFlow, mapType, type Ty } from './frontend/types.ts';
import { Inferencer, type TypeDefinition } from './frontend/infer.ts';
import type { IRScheme } from './typed-ir/typed-ir.ts';
import { comparableUnions } from './frontend/constraints.ts';
import { typeOf } from './frontend/identity.ts';

type Export = { identity: string; kind: 'type' | 'value'; constant: boolean; loc: number };
export type ModuleInterface = {
    source: SourceUnit;
    exports: ReadonlyMap<string, Export>;
    checked: CheckedInterface;
};

/** Check each file in its own scope, publishing successful interfaces only. */
export function analyzeProgram(root: SourceUnit, options: ModuleGraphOptions = {}) {
    const graph = loadModuleGraph(root, options);
    const builtinNames = new Set(builtinSourceBindings(graph.policy.linearTypes).keys());
    const interfaces = new Map<ModuleUnit, ModuleInterface>();
    const analyses = new Map<ModuleUnit, ReturnType<typeof analyzeUnit>>();
    const diagnostics: Diagnostic[] = [];
    let blocking = false;
    const bindings = new Map<
        ModuleUnit,
        {
            values: ReadonlyMap<string, string>;
            types: ReadonlyMap<string, string>;
            constants: ReadonlySet<string>;
        }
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
    for (const unit of graph.order) {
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
        const fail = (code: string, message: string, loc: number, previous?: number) =>
            errors.push({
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
            });
        const bind = (name: string, exp: Export, loc: number) => {
            const previous = bound.get(name) ?? declarations.get(name);
            if (
                previous !== undefined ||
                isBuiltinTypeName(name) ||
                isPreludeTypeName(name) ||
                builtinNames.has(name)
            ) {
                fail(
                    'import-conflict',
                    `Imported name \`${name}\` conflicts with another file binding`,
                    loc,
                    previous,
                );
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
        for (const edge of unit.imports) {
            const dependency = interfaces.get(edge.target);
            if (!dependency) {
                unavailable = true;
                continue;
            }
            const name = edge.item.alias?.text ?? edge.target.typeName!;
            const rootExport = dependency.exports.get('')!;
            bind(name, rootExport, edge.item.alias?.loc ?? edge.item.loc);
            for (const [path, exp] of dependency.exports) {
                if (path === '') continue;
                (exp.kind === 'type' ? types : values).set(`${name}.${path}`, exp.identity);
                if (exp.constant) outer.constants.add(exp.identity);
            }
            for (const exposed of edge.item.exposing ?? []) {
                const exp = dependency.exports.get(exposed.text);
                if (!exp || exposed.text.includes('.'))
                    fail(
                        'unknown-exposure',
                        `No direct public member \`${exposed.text}\``,
                        exposed.loc,
                    );
                else bind(exposed.text, exp, exposed.loc);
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
            blocking = true;
            diagnostics.push(...errors);
            continue;
        }
        const scope: Scope = { values, types };
        let originalNames: Names | undefined;
        const identity = (name: string) => declarationIdentity(unit.source.id, name.split('.'));
        const rejectionScope: Scope = {
            values: new Map(values),
            types: new Map(types),
            methods: new Map(),
        };
        const transform = (expanded: Expansion, rejection = false): Expansion => {
            if (!rejection) originalNames = expanded.names;
            for (const [name, loc] of expanded.names.types) {
                if (!rejection && (isBuiltinTypeName(name) || isPreludeTypeName(name)))
                    throw new TypeDiagnostic('duplicate-type', loc, `Type ${name} already exists`);
            }
            for (const [name, loc] of expanded.names.values) {
                if (!rejection && builtinNames.has(name))
                    throw new TypeDiagnostic(
                        'duplicate-definition',
                        loc,
                        `Definition ${name} already exists`,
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
            return {
                ...expanded,
                items: expanded.items.map(item),
                errors: expanded.errors.map((error) => ({
                    ...error,
                    lost: {
                        values: error.lost.values.map(identity),
                        types: error.lost.types.map(identity),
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
        try {
            const checked = analyzeUnit(unit.source, {
                sources: graph.sources,
                policy: graph.policy,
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
                typeErrors: options.typeErrors,
            });
            diagnostics.push(...report(checked.diagnostics));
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
            for (const [path, exp] of exports) {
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
                for (const name of hidden) {
                    const declaration = decodeDeclarationIdentity(name)!;
                    const privateName = declaration.path.join('.');
                    const loc = originalNames!.types.get(privateName);
                    leaks.push({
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
                    });
                }
            }
            if (leaks.length) throw CompileError.inSources(graph.sources, leaks);
            analyses.set(unit, checked);
            bindings.set(unit, {
                values: new Map(
                    [...originalNames!.values.keys(), ...originalNames!.members.keys()].map(
                        (name) => [name, checked.interface.values.get(identity(name))!.definition],
                    ),
                ),
                types: new Map(
                    [...originalNames!.types.keys()].map((name) => [name, identity(name)]),
                ),
                constants: new Set(originalNames!.constants),
            });
            elaborations.push(
                ...checked.executable.map((elaboration) =>
                    'kind' in elaboration && elaboration.kind === 'recovery'
                        ? // The runtime report of a trap uses the names diagnostics do.
                          { ...elaboration, diagnostic: report([elaboration.diagnostic])[0]! }
                        : {
                              ...elaboration,
                              bindings: elaboration.bindings.map((binding) => {
                                  const declaration = decodeDeclarationIdentity(binding.name);
                                  return declaration
                                      ? { ...binding, displayName: declaration.path.join('.') }
                                      : binding;
                              }),
                          },
                ),
            );
            for (const entry of checked.imports) {
                const previous = imports.get(entry.definition);
                if (previous && JSON.stringify(previous) !== JSON.stringify(entry))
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
                                    ...(definition.deriveEq
                                        ? { deriveEq: definition.deriveEq }
                                        : {}),
                                    capabilities: {
                                        impossible: summary?.impossible ?? false,
                                        required: [...(summary?.required ?? [])],
                                        equalityImpossible: summary?.equalityImpossible ?? true,
                                        equalityRequired: [...(summary?.equalityRequired ?? [])],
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
            interfaces.set(unit, { source: unit.source, exports, checked: published });
        } catch (e) {
            if (!(e instanceof CompileError)) throw e;
            blocking = true;
            diagnostics.push(...report(e.diagnostics));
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
        related: [
            ...d.related,
            ...(chains.get(graph.units.get(d.primary?.sourceId ?? '')!) ?? []),
        ],
    }));
    if (reported.length && (options.typeErrors !== 'defer' || blocking))
        throw CompileError.inSources(graph.sources, reported);
    return {
        diagnostics: reported,
        graph,
        interfaces,
        analyses,
        bindings,
        rootBindings: bindings.get(graph.root)!,
        elaborations,
        imports: [...imports.values()],
        root: analyses.get(graph.root)!,
    };
}

/** Whole-program checking and verified IR, with the root file supplying the execution entry. */
export function checkProgram(root: SourceUnit, options: ModuleGraphOptions = {}) {
    return lowerCheckedProgram(analyzeProgram(root, options));
}

/** Lower a previously analyzed graph once, preserving source and nominal metadata. */
export function lowerCheckedProgram(checked: ReturnType<typeof analyzeProgram>) {
    try {
        const nominalTypes = new Map(
            [...checked.analyses.values()].flatMap((a) =>
                a.nominalTypes.map((t) => [t.name, t] as const),
            ),
        );
        const program = lowerTypedProgram(checked.elaborations, checked.imports, [
            ...nominalTypes.values(),
        ]);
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
            ints: checked.graph.ints,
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
    options: ModuleGraphOptions & { dependencies?: boolean } = {},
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
                    if (previous && JSON.stringify(previous) !== JSON.stringify(entry))
                        throw Error(`Inconsistent test IR import ${entry.definition}`);
                    imports.set(entry.definition, entry);
                }
                const program = lowerTypedProgram(
                    elaborations,
                    [...imports.values()],
                    nominalTypes,
                );
                return {
                    name: test.name,
                    location: test.location,
                    source,
                    sources: checked.graph.sources,
                    program: { ...program, ints: checked.graph.ints },
                };
            } catch (e) {
                throw backendError(e, checked.graph.sources);
            }
        }),
    );
}
