// What a unit's imports bind, refuse and poison. A name is bound to the identity its dependency
// exports. It is refused when it clashes with another binding, or is not exported, and the
// refusal is an import error. It is poisoned when its dependency could not define it, so that it
// means nothing here. `resolveImports` builds the scope, which is read-only once returned.
import type { Diagnostic } from '../diagnostics.ts';
import { isTypeDecl } from '../frontend/ast.ts';
import { builtinSourceNames } from '../frontend/builtin-modules.ts';
import { declarationIdentity } from '../frontend/identity.ts';
import type { Scheme } from '../frontend/types.ts';
import { isBuiltinTypeName, isPreludeTypeName } from '../frontend/type-names.ts';
import type { ModuleUnit } from '../module-graph.ts';
import type { ModuleExport, ModuleInterface } from '../module-interface.ts';

type ImportEdge = ModuleUnit['imports'][number];

/** A name whose import was refused, and the diagnostic that says why. */
type Refusal = { name: string; plain: boolean; cause: Diagnostic };

/** What the imports of one unit bind, refuse and poison. It is read-only. */
export type ImportScope = {
    /** The unit's source id, which its own declarations are identified by. */
    sourceId: string;
    /** The unit's own top-level declarations, by name, with where each is. */
    declarations: ReadonlyMap<string, number>;
    /** The names in scope, by identity. */
    values: ReadonlyMap<string, string>;
    types: ReadonlyMap<string, string>;
    /** The names an import has bound, with where each is. */
    bound: ReadonlyMap<string, number>;
    outer: {
        values: ReadonlyMap<string, number>;
        types: ReadonlyMap<string, number>;
        members: ReadonlyMap<string, number>;
        constants: ReadonlySet<string>;
    };
    /** Import errors, in the order they were found. */
    errors: readonly Diagnostic[];
    /** Names this file imports that mean nothing, by their identities. */
    poisoned: ReadonlyMap<string, Diagnostic>;
    /** Names whose import was refused, so that neither meaning is taken. */
    refused: readonly Refusal[];
    importedValues: ReadonlyMap<string, { scheme: Scheme; definition: string }>;
    /** Imported types whose owner published a schema, by identity, with its member. */
    schemaImports: ReadonlyMap<string, string>;
};

/** An import scope while it is being built. Only the functions of this file change one. */
type Building = {
    sourceId: string;
    declarations: ReadonlyMap<string, number>;
    values: Map<string, string>;
    types: Map<string, string>;
    bound: Map<string, number>;
    outer: {
        values: Map<string, number>;
        types: Map<string, number>;
        members: Map<string, number>;
        constants: Set<string>;
    };
    errors: Diagnostic[];
    poisoned: Map<string, Diagnostic>;
    refused: Refusal[];
    importedValues: Map<string, { scheme: Scheme; definition: string }>;
    schemaImports: Map<string, string>;
};

/**
 * The unit's imports, bound against the interfaces of its dependencies. It is `undefined` when a
 * dependency has no interface: the unit is then skipped, and its own import errors are dropped.
 */
export function resolveImports(
    unit: ModuleUnit,
    interfaces: ReadonlyMap<ModuleUnit, ModuleInterface>,
): ImportScope | undefined {
    // A failed dependency publishes no interface. Continue independent graph branches.
    if (unit.imports.some((edge) => !interfaces.has(edge.target))) return undefined;
    const scope = emptyScope(unit.source.id, declaredNames(unit));
    for (const edge of unit.imports) bindEdge(scope, edge, interfaces.get(edge.target)!);
    return scope;
}

/**
 * Poisons the names whose import was refused, so that neither of their meanings is taken. Only
 * deferral calls it, after the unit's import errors have been reported. It returns a changed
 * copy, since the scope it is given is read-only.
 */
export function poisonRefused(imported: ImportScope): ImportScope {
    const scope = thaw(imported);
    for (const { name, plain, cause } of imported.refused) {
        const doubted = [...scope.values.keys(), ...scope.types.keys()].filter((key) =>
            key.startsWith(`${name}.`),
        );
        for (const key of new Set([...(plain ? [name] : []), ...doubted])) {
            const local = scope.declarations.get(key);
            // A local declaration of the name resolves to its own identity.
            if (local !== undefined)
                scope.poisoned.set(declarationIdentity(scope.sourceId, key.split('.')), cause);
            else
                poison(
                    scope,
                    key,
                    declarationIdentity(scope.sourceId, ['$refused', ...key.split('.')]),
                    cause,
                    cause.primary!.span.start,
                );
        }
    }
    return scope;
}

/** The unit's own top-level declarations, by name, with where each is. */
function declaredNames(unit: ModuleUnit): Map<string, number> {
    const declarations = new Map<string, number>();
    for (const item of unit.items) {
        if (isTypeDecl(item)) declarations.set(item.name.text, item.name.loc);
        else if (item.type === 'const' || item.type === 'decl')
            declarations.set(item.name.text, item.name.loc);
        else if (item.type === 'fn' && item.name) declarations.set(item.name, item.loc);
    }
    return declarations;
}

function emptyScope(sourceId: string, declarations: ReadonlyMap<string, number>): Building {
    return {
        sourceId,
        declarations,
        values: new Map(),
        types: new Map(),
        bound: new Map(),
        outer: { values: new Map(), types: new Map(), members: new Map(), constants: new Set() },
        errors: [],
        poisoned: new Map(),
        refused: [],
        importedValues: new Map(),
        schemaImports: new Map(),
    };
}

/** A copy of a finished scope, to change. */
function thaw(scope: ImportScope): Building {
    return {
        sourceId: scope.sourceId,
        declarations: scope.declarations,
        values: new Map(scope.values),
        types: new Map(scope.types),
        bound: new Map(scope.bound),
        outer: {
            values: new Map(scope.outer.values),
            types: new Map(scope.outer.types),
            members: new Map(scope.outer.members),
            constants: new Set(scope.outer.constants),
        },
        errors: [...scope.errors],
        poisoned: new Map(scope.poisoned),
        refused: [...scope.refused],
        importedValues: new Map(scope.importedValues),
        schemaImports: new Map(scope.schemaImports),
    };
}

/** What one import edge brings: its module name, its public members, its poisons and its `exposing` list. */
function bindEdge(scope: Building, edge: ImportEdge, dependency: ModuleInterface): void {
    for (const [identity, member] of dependency.schemaMembers)
        scope.schemaImports.set(identity, member);
    const name = edge.item.alias?.text ?? edge.target.typeName!;
    const nameLoc = edge.item.alias?.loc ?? edge.item.loc;
    for (const [key, value] of dependency.checked.values) {
        scope.importedValues.set(key, value);
        scope.outer.members.set(key, edge.item.loc);
    }
    if (edge.item.implicit && (scope.bound.has(name) || scope.declarations.has(name))) return;
    const rootExport = dependency.exports.get('');
    if (rootExport) bind(scope, name, rootExport, nameLoc);
    for (const [path, exp] of dependency.exports) {
        if (path === '') continue;
        (exp.kind === 'type' ? scope.types : scope.values).set(`${name}.${path}`, exp.identity);
        if (exp.constant) scope.outer.constants.add(exp.identity);
    }
    for (const [path, cause] of dependency.poisoned)
        poison(scope, path ? `${name}.${path}` : name, identityOf(edge, path), cause, nameLoc);
    bindExposing(scope, edge, dependency);
}

/** Binds each name in an import's `exposing` list to its own meaning, or refuses it. */
function bindExposing(scope: Building, edge: ImportEdge, dependency: ModuleInterface): void {
    for (const exposed of edge.item.exposing ?? []) {
        const exp = dependency.exports.get(exposed.text);
        const cause = dependency.poisoned.get(exposed.text);
        if (cause && !exposed.text.includes('.'))
            poison(scope, exposed.text, identityOf(edge, exposed.text), cause, exposed.loc);
        else if (!exp || exposed.text.includes('.')) {
            const unknown = fail(
                'unknown-exposure',
                scope,
                `No direct public member \`${exposed.text}\``,
                exposed.loc,
            );
            scope.refused.push({ name: exposed.text, plain: true, cause: unknown });
        } else bind(scope, exposed.text, exp, exposed.loc);
    }
}

/** The identity of a name, at `path` below the module of an import edge, as its dependency has it. */
function identityOf(edge: ImportEdge, path: string): string {
    return declarationIdentity(edge.target.source.id, [
        edge.target.typeName!,
        ...(path ? path.split('.') : []),
    ]);
}

function bind(scope: Building, name: string, exp: ModuleExport, loc: number): void {
    const builtins = builtinSourceNames();
    const previous = scope.bound.get(name) ?? scope.declarations.get(name);
    if (
        previous !== undefined ||
        isBuiltinTypeName(name) ||
        isPreludeTypeName(name) ||
        builtins.has(name)
    ) {
        const cause = fail(
            'import-conflict',
            scope,
            `Imported name \`${name}\` conflicts with another file binding`,
            loc,
            previous,
        );
        // A built-in keeps its meaning; only the qualified imports are in doubt.
        const plain = !isBuiltinTypeName(name) && !isPreludeTypeName(name);
        scope.refused.push({ name, plain: plain && !builtins.has(name), cause });
        return;
    }
    scope.bound.set(name, loc);
    (exp.kind === 'type' ? scope.types : scope.values).set(name, exp.identity);
    (exp.kind === 'type' ? scope.outer.types : scope.outer.values).set(name, loc);
    if (exp.constant) scope.outer.constants.add(exp.identity);
}

function poison(
    scope: Building,
    name: string,
    identity: string,
    cause: Diagnostic,
    loc: number,
): void {
    scope.values.set(name, identity);
    scope.types.set(name, identity);
    scope.outer.values.set(name, loc);
    scope.outer.types.set(name, loc);
    scope.poisoned.set(identity, cause);
}

/**
 * Records an import error of the unit, and returns it. The code comes first, so that the
 * diagnostics-coverage test finds it by its `fail('code'` form.
 */
function fail(
    code: string,
    scope: Building,
    message: string,
    loc: number,
    previous?: number,
): Diagnostic {
    const diagnostic: Diagnostic = {
        stage: 'type',
        code,
        message,
        primary: { sourceId: scope.sourceId, span: { start: loc, end: loc + 1 } },
        related:
            previous === undefined
                ? []
                : [
                      {
                          sourceId: scope.sourceId,
                          span: { start: previous, end: previous + 1 },
                          label: 'the other binding is here',
                      },
                  ],
        help: [],
    };
    scope.errors.push(diagnostic);
    return diagnostic;
}
