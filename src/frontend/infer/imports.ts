import { mapType, type Scheme, type Solver, type Ty } from '../types.ts';
import type { Capabilities } from '../capabilities.ts';
import type { TypeDefinitions } from './context.ts';
import { nativeDefinition, constructorDefinitionForKey } from '../../definition-names.ts';

export type TypeEnvironment = ReadonlyMap<string, Scheme>;

/** What a checker has published, which every body of a group is checked against. */
export type Published = {
    values?: TypeEnvironment;
    /** Every case constructor of every nominal type in scope, by its type and tag. */
    constructors?: TypeEnvironment;
    /** The stable identity of each value; one without is a native of the same name. */
    definitions?: ReadonlyMap<string, string>;
    types?: TypeDefinitions;
    /** What is known of `types`, if it has been worked out. */
    capabilities?: Capabilities;
};

/** A published scheme in the variables of the solver that uses it. */
export type ImportedScheme = {
    scheme: Scheme;
    /** What each quantified variable is called wherever this scheme is instantiated. */
    parameters: { local: number; parameter: string }[];
};

/**
 * One table of published schemes, as one solver sees it. A scheme's variables mean something
 * only in the solver that made them, so each is renumbered, the first time it is looked up.
 * Whether a name is there, and which names are, can be asked without importing anything.
 */
export class ImportTable {
    private readonly imported = new Map<string, ImportedScheme>();
    constructor(
        private readonly solver: Solver,
        /** As published, in the variables of the solvers that made them. */
        readonly published: TypeEnvironment,
        /** The definition whose parameters the scheme named `name` has. */
        readonly definition: (name: string) => string,
    ) {}
    has(name: string): boolean {
        return this.published.has(name);
    }
    get(name: string): ImportedScheme | undefined {
        const known = this.imported.get(name);
        if (known) return known;
        const scheme = this.published.get(name);
        if (!scheme) return undefined;
        const made = this.renumber(scheme, this.definition(name));
        this.imported.set(name, made);
        return made;
    }
    /** A definition that no name is bound to, such as a generated one, as this solver sees it. */
    unnamed(definition: string, scheme: Scheme): ImportedScheme {
        // A definition identity is never a name, so the two cannot collide.
        const known = this.imported.get(definition);
        if (known) return known;
        const made = this.renumber(scheme, definition);
        this.imported.set(definition, made);
        return made;
    }
    /** Published schemes are closed: a `Checker` refuses any other when it takes it in. */
    private renumber(scheme: Scheme, definition: string): ImportedScheme {
        const variables = new Map(
            scheme.quantified.map((id) => [id, this.solver.fresh() as Ty & { tag: 'meta' }]),
        );
        const picked = new Map(
            scheme.constraints?.flatMap(({ each = [] }) =>
                each.map((id) => [id, this.solver.rigid()] as const),
            ),
        );
        const replace = (type: Ty) =>
            mapType(type, (t) =>
                t.tag === 'meta'
                    ? variables.get(t.id)
                    : t.tag === 'rigid'
                      ? picked.get(t.id)
                      : undefined,
            );
        const quantified = scheme.quantified.map((id) => variables.get(id)!.id);
        return {
            scheme: {
                ...scheme,
                body: replace(scheme.body),
                quantified,
                ...(scheme.constraints && {
                    constraints: scheme.constraints.map((c) => ({
                        ...c,
                        receiver: replace(c.receiver),
                        type: replace(c.type),
                        ...(c.each && { each: c.each.map((id) => picked.get(id)!.id) }),
                    })),
                }),
            },
            parameters: quantified.map((local, i) => ({
                local,
                parameter: `${definition}/q${i}`,
            })),
        };
    }
}

/** The published schemes that the bodies of one group use, renumbered once for all of them. */
export class SchemeImports {
    readonly values: ImportTable;
    readonly constructors: ImportTable;
    constructor(solver: Solver, { values, constructors, definitions }: Published) {
        this.values = new ImportTable(
            solver,
            values ?? new Map(),
            (name) => definitions?.get(name) ?? nativeDefinition(name),
        );
        this.constructors = new ImportTable(solver, constructors ?? new Map(), (key) =>
            constructorDefinitionForKey(key),
        );
    }
}
