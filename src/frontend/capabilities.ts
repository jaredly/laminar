// What a checker knows of each nominal type in scope: whether its values can be compared, and what
// that asks of its parameters. It is worked out once for each group of types, from what the group
// holds and what is known already.
import { comparableUnions, type Nominal } from './constraints.ts';
import type { TypeEnvironment } from './infer/imports.ts';
import type { TypeDefinition, TypeHeader } from './infer/context.ts';
import { isBuiltinTypeName } from './type-names.ts';
import { constructorDefinitionForKey } from '../definition-names.ts';

/** Types, and the constructors of those whose representation is known, by type and tag. */
export type DeclaredTypes = {
    types?: ReadonlyMap<string, TypeDefinition | TypeHeader>;
    constructors?: TypeEnvironment;
};

/**
 * The capabilities of a set of types. They never change, so a checker and its forks share them;
 * `extended` makes those of a larger set, and solves for nothing it has already.
 *
 * A type refers only to earlier types and to its own group, so what is known of it is final. The
 * one exception is a type that refers to a name which is not in scope, and which counts against
 * it. A checked file has none, since what refers to a hidden or private type is hidden with it,
 * but whoever calls `Checker.fork` or `Checker.importInterface` can leave one. Those names are
 * kept in `missing`, since declaring one can change what is known already.
 *
 * Whether a type is linear is not here: the checker reads that from its definition.
 */
export class Capabilities {
    private constructor(
        private readonly known: ReadonlyMap<string, Nominal>,
        private readonly missing: ReadonlySet<string>,
    ) {}
    /** The capabilities of `declared`, which may be in any order. */
    static of(declared: DeclaredTypes): Capabilities {
        return new Capabilities(new Map(), new Set()).extend(declared);
    }
    get(name: string): Nominal | undefined {
        return this.known.get(name);
    }
    entries(): ReadonlyMap<string, Nominal> {
        return this.known;
    }
    /**
     * These, and those of `group`, none of whose types is here yet. `everything` is asked for
     * only if a type here was waiting for one of the group.
     */
    extended(group: DeclaredTypes, everything: () => DeclaredTypes): Capabilities {
        for (const name of group.types?.keys() ?? [])
            if (this.missing.has(name)) return Capabilities.of(everything());
        return this.extend(group);
    }
    private extend({ types = new Map(), constructors = new Map() }: DeclaredTypes): Capabilities {
        const missing = new Set(this.missing);
        const added = comparableUnions(
            // Each type is as it was made: its variables are compared only with each other.
            [...constructors].map(([key, { body }]) => ({
                definition: constructorDefinitionForKey(key),
                type: body,
            })),
            abstractCapabilities(types),
            [...types].flatMap(([name, definition]) =>
                definition.kind === 'alias' ? [] : [{ name, ...definition }],
            ),
            (name) => {
                const found = this.known.get(name);
                if (!found && !isBuiltinTypeName(name)) missing.add(name);
                return found;
            },
        );
        const known = new Map(this.known);
        for (const [name, summary] of added) known.set(name, summary);
        return new Capabilities(known, missing);
    }
}

/** An abstract type states the facts that its hidden constructors would have shown. */
function abstractCapabilities(
    types: ReadonlyMap<string, TypeDefinition | TypeHeader>,
): Map<string, Nominal> {
    return new Map(
        [...types].flatMap(([name, definition]) => {
            if (definition.kind !== 'abstract') return [];
            const { impossible, required, equalityImpossible, equalityRequired } =
                definition.capabilities;
            return [
                [
                    name,
                    {
                        impossible,
                        required: new Set(required),
                        equalityImpossible: equalityImpossible ?? true,
                        equalityRequired: equalityRequired && new Set(equalityRequired),
                    },
                ] as const,
            ];
        }),
    );
}
