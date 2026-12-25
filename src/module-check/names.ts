// Rewriting a unit's names to identities. What a file declares is spelled `@source@Name` from here
// on, and each reference to it, or to what it imports, says the same. The items of a `rejects`
// block are rewritten separately, in the scope of the file they are in.
import type { Decl, FlatTopItem, Linear } from '../frontend/ast.ts';
import { isTypeDecl } from '../frontend/ast.ts';
import { builtinSourceNames } from '../frontend/builtin-modules.ts';
import { declarationIdentity } from '../frontend/identity.ts';
import {
    resolveConstraints,
    resolveDecl,
    resolveItem,
    resolveType,
    type Expansion,
    type ImplError,
    type Names,
    type Scope,
} from '../frontend/impls.ts';
import { isBuiltinTypeName, isPreludeTypeName } from '../frontend/type-names.ts';
import { TypeDiagnostic } from '../frontend/types.ts';
import type { ImportScope } from './imports.ts';

/**
 * What is rewritten: a whole file, or the items of a `rejects` block in it. A file may not declare
 * a built-in name. In a block such a name stays plain, so that the checker is what refuses it.
 */
type Region = 'file' | 'block';

/** What a file or block declares, each by the name it is written with, with its identity. */
type LocalNames = { types: ReadonlyMap<string, string>; values: ReadonlyMap<string, string> };

/** What the first expansion of a file declares. */
export type WrittenNames = {
    /** The declared names as they are written, before they became identities. */
    names: Names;
    /** The items of the expansion, rewritten. */
    items: readonly FlatTopItem[];
};

/**
 * The names of one unit. The checker expands the file and then calls `transform`, so this is where
 * what the file declares is recorded. Only the first expansion is: a later one, for a signature that
 * is not in the file (`elaborateSignature`), is rewritten and changes nothing here.
 */
export class UnitNames {
    readonly #imported: Pick<ImportScope, 'sourceId' | 'values' | 'types'>;
    readonly #defer: boolean;
    #first: { written: WrittenNames; scope: Scope } | undefined;

    constructor(imported: Pick<ImportScope, 'sourceId' | 'values' | 'types'>, defer: boolean) {
        this.#imported = imported;
        this.#defer = defer;
    }

    /** What the file declares. It is `undefined` until the file has been expanded. */
    get written(): WrittenNames | undefined {
        return this.#first?.written;
    }

    /** Rewrites an expansion of the file. A collision with a built-in throws, unless deferring. */
    transform(expanded: Expansion): Expansion {
        const { sourceId, values, types } = this.#imported;
        const collisions = findCollisions(expanded);
        const { expansion, scope } = rewrite(
            { ...expanded, errors: [...expanded.errors, ...collisions] },
            'file',
            sourceId,
            { values, types },
        );
        // Recorded before a collision is thrown, since reporting it shows the names as written.
        this.#first ??= { written: { names: expanded.names, items: expansion.items }, scope };
        if (collisions.length && !this.#defer) throw collisions[0]!.error;
        return expansion;
    }

    /** Read a signature in the file's completed scope, without attaching it to a function. */
    signature(declaration: Decl): Decl {
        const scope = this.#first!.scope;
        return {
            ...declaration,
            ann: resolveType(declaration.ann, scope.types),
            constraints: resolveConstraints(declaration, scope.types),
        };
    }

    /** What a `rejects` block sees of the file, and how its items are rewritten in that scope. */
    rejection(): { scope: Scope; transform: (expanded: Expansion) => Expansion } {
        if (!this.#first)
            throw Error('What a rejects block sees is known only once its file is expanded');
        const { scope } = this.#first;
        const { sourceId } = this.#imported;
        return {
            scope,
            transform: (expanded) => rewrite(expanded, 'block', sourceId, scope).expansion,
        };
    }
}

/** Rewrites `expanded`, whose items see `outer` and what they declare. `scope` is both together. */
function rewrite(
    expanded: Expansion,
    region: Region,
    sourceId: string,
    outer: Scope,
): { expansion: Expansion; scope: Scope } {
    const identity = (name: string) => declarationIdentity(sourceId, name.split('.'));
    const local = localNames(expanded.names, region, identity);
    const scope = localScope(outer, local);
    const expansion = {
        ...expanded,
        items: expanded.items.map((item) => resolveTopItem(item, local, scope)),
        errors: expanded.errors.map((error) => ({
            ...error,
            // A refused declaration is lost by identity, and by the name it was written
            // with: a use of what resolved to nothing still has that name.
            lost: {
                values: error.lost.values.flatMap((name) => [identity(name), name]),
                types: error.lost.types.flatMap((name) => [identity(name), name]),
            },
        })),
        names: remapNames(expanded.names, local, identity),
    };
    return { expansion, scope };
}

/** The declarations of a file that take a built-in's name, types first. */
function findCollisions(expanded: Expansion): ImplError[] {
    const builtins = builtinSourceNames();
    const source = expanded.sources.length;
    const collisions: ImplError[] = [];
    for (const [name, loc] of expanded.names.types)
        if (isBuiltinTypeName(name) || isPreludeTypeName(name))
            collisions.push({
                error: new TypeDiagnostic('duplicate-type', loc, `Type ${name} already exists`),
                source,
                lost: { values: [], types: [name] },
            });
    for (const [name, loc] of expanded.names.values)
        if (builtins.has(name))
            collisions.push({
                error: new TypeDiagnostic(
                    'duplicate-definition',
                    loc,
                    `Definition ${name} already exists`,
                ),
                source,
                lost: { values: [name], types: [] },
            });
    return collisions;
}

/** The identity of each name a file or block declares. In a block, a built-in's name stays plain. */
function localNames(names: Names, region: Region, identity: (name: string) => string): LocalNames {
    const builtins = builtinSourceNames();
    const localIdentity = (name: string) =>
        region === 'block' &&
        (isBuiltinTypeName(name) || isPreludeTypeName(name) || builtins.has(name))
            ? name
            : identity(name);
    return {
        types: new Map([...names.types.keys()].map((name) => [name, localIdentity(name)])),
        values: new Map(
            [...names.values.keys(), ...names.members.keys()].map((name) => [
                name,
                localIdentity(name),
            ]),
        ),
    };
}

/** What is in scope where `local` is declared: those names, over the ones of `outer`. */
function localScope(outer: Scope, local: LocalNames): Scope {
    // Only a dotted name is a member; a plain name is a top-level definition.
    const methods = [...local.values].filter(([name]) => name.includes('.'));
    return {
        values: new Map([...outer.values, ...local.values]),
        types: new Map([...outer.types, ...local.types]),
        methods: new Map([...(outer.methods ?? []), ...methods]),
    };
}

/** A copy of an item that names what it declares, and what it refers to, by identity. */
function resolveTopItem(item: FlatTopItem, local: LocalNames, scope: Scope): FlatTopItem {
    if (isTypeDecl(item))
        return resolveDecl(item, local.types.get(item.name.text) ?? item.name.text, scope.types);
    if (item.type === 'decl')
        return {
            ...item,
            name: { ...item.name, text: local.values.get(item.name.text) ?? item.name.text },
            ann: resolveType(item.ann, scope.types),
            constraints: resolveConstraints(item, scope.types),
        };
    if (item.type === 'rejects') return item;
    if (item.type === 'test') return { ...item, body: resolveItem(item.body, scope) };
    const resolved = resolveItem(item as Linear, scope);
    return resolved.type === 'fn' && resolved.name
        ? { ...resolved, name: local.values.get(resolved.name) ?? resolved.name }
        : resolved;
}

/** The declared names by identity, each with where it is. */
function remapNames(names: Names, local: LocalNames, identity: (name: string) => string): Names {
    const remap = (table: ReadonlyMap<string, number>, map: ReadonlyMap<string, string>) =>
        new Map([...table].map(([name, loc]) => [map.get(name) ?? name, loc]));
    return {
        types: remap(names.types, local.types),
        values: remap(names.values, local.values),
        members: remap(names.members, local.values),
        constants: new Set([...names.constants].map(identity)),
    };
}
