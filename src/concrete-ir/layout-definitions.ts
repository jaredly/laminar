import { isScalarType } from '../scalars.ts';
import type { SemanticType } from '../frontend/elaborated.ts';
import { mapSemantic, typeKey } from '../typed-ir/typed-ir.ts';
import { child, key } from '../keys.ts';
import { BackendDiagnostic } from '../backend/target.ts';
import { decodeDeclarationIdentity } from '../frontend/identity.ts';
import type { ConcreteLayout } from './concrete-ir.ts';
import { constructorDefinition, isConstructor } from '../definition-names.ts';
export type NominalLayoutDefinition = {
    name: string;
    parameters: string[];
    /** Collection fields describe the types held in dynamically allocated storage. */
    kind: 'record' | 'union' | 'vector' | 'map' | 'set' | 'string_builder';
    fields: { name: string; type: SemanticType; indirect?: boolean }[];
};
export type ScatterVariant = { name: string; tuple: boolean; fields: SemanticType[] };
/**
 * Each constructor of a union with its payload field types (a tuple payload's items, one field
 * for any other payload, none for unit), or undefined unless `type` is a union whose variants
 * are all stored by value. A scattered lens points at each field of the selected constructor.
 */
export function scatterVariants(
    definitions: readonly NominalLayoutDefinition[],
    type: SemanticType,
): ScatterVariant[] | undefined {
    if (type.tag !== 'con') return undefined;
    const definition = definitions.find((d) => d.name === type.name);
    if (
        !definition ||
        definition.kind !== 'union' ||
        definition.parameters.length !== type.args.length ||
        definition.fields.some((f) => f.indirect)
    )
        return undefined;
    const substitution = new Map(definition.parameters.map((p, i) => [p, type.args[i]!]));
    return definition.fields.map((f) => {
        const payload = mapSemantic(f.type, (p) => substitution.get(p));
        return payload.tag === 'tuple'
            ? { name: f.name, tuple: true, fields: payload.items }
            : { name: f.name, tuple: false, fields: [payload] };
    });
}
/** A definition is `constructor/<type>/<tag>`, since two types may share a tag. */
const constructorName = (definition: string): string =>
    definition.slice(definition.lastIndexOf('/') + 1);
/** How a nominal type is spelled in names meant to be read. */
export const presentationName = (name: string): string => {
    if (!name.startsWith('$')) return decodeDeclarationIdentity(name)?.path.join('.') ?? name;
    const labels = name.slice(1).split('$').filter(Boolean);
    return ['Union', ...labels.map((l) => l.slice(0, l.lastIndexOf('.')))].join('_');
};
/**
 * A nominal type applied to arguments spelled `args`, as the parts of a name that identifies it.
 * An erased union lists what each case holds after its label, so that two unions with the same
 * labels and arguments, held by different cases, are spelled apart.
 */
export const spellNominal = (name: string, args: readonly string[]): string[] => {
    if (!name.startsWith('$')) return [name, ...args];
    let at = 0;
    const cases = name.slice(1).split('$').filter(Boolean);
    return [
        'Union',
        ...cases.flatMap((c) => {
            const dot = c.lastIndexOf('.');
            return [c.slice(0, dot), ...args.slice(at, (at += Number(c.slice(dot + 1))))];
        }),
    ];
};
/** The nominal type a layout holds, if it holds a constructor's type: the union's name. */
export const layoutTypeName = (layout: ConcreteLayout): string | undefined =>
    layout.origin.kind === 'data' && layout.origin.type.tag === 'con'
        ? layout.origin.type.name
        : undefined;
/** How many arguments the case `label` takes in the union `union`. */
export function constructorArity(
    imports: readonly { definition: string; type: SemanticType }[],
    union: string | undefined,
    label: string,
): number | undefined {
    if (union === undefined) return undefined;
    const found = imports.find((s) => s.definition === constructorDefinition(union, label));
    return found?.type.tag === 'fn' ? found.type.args.length : undefined;
}
/** Field name of a scattered lens's pointer to field `i` of variant `k`. */
export const scatterFieldName = (k: number, tuple: boolean, i: number): string =>
    tuple ? `v${k}_${i}` : `v${k}`;
/** The builtin `Vector<a>`: an owned, heap-allocated, runtime-length element array. */
export const vectorLayoutDefinition: NominalLayoutDefinition = {
    name: 'Vector',
    parameters: ['p0'],
    kind: 'vector',
    fields: [
        { name: 'elements', type: { tag: 'variable', id: 'p0', rigid: false }, indirect: true },
    ],
};
/** Map slots hold a key and an associated value. Set slots hold a key. */
export const mapLayoutDefinition: NominalLayoutDefinition = {
    name: 'Map',
    parameters: ['p0', 'p1'],
    kind: 'map',
    fields: [
        { name: 'key', type: { tag: 'variable', id: 'p0', rigid: false }, indirect: true },
        { name: 'value', type: { tag: 'variable', id: 'p1', rigid: false }, indirect: true },
    ],
};
export const setLayoutDefinition: NominalLayoutDefinition = {
    name: 'Set',
    parameters: ['p0'],
    kind: 'set',
    fields: [mapLayoutDefinition.fields[0]!],
};
/** The builtin `StringBuilder`: owned text that grows in place. Nothing typed is held in it. */
export const stringBuilderLayoutDefinition: NominalLayoutDefinition = {
    name: 'StringBuilder',
    parameters: [],
    kind: 'string_builder',
    fields: [],
};
/** Registry identity ignores generic parameter spelling; field order is ABI relevant. */
export function layoutDefinitionsKey(definitions: readonly NominalLayoutDefinition[]): string {
    const names = new Set<string>();
    const entries = definitions.map((d) => {
        if (
            names.has(d.name) ||
            !d.name ||
            !['record', 'union', 'vector', 'map', 'set', 'string_builder'].includes(d.kind) ||
            new Set(d.parameters).size !== d.parameters.length ||
            new Set(d.fields.map((f) => f.name)).size !== d.fields.length
        )
            throw new BackendDiagnostic(
                'invalid-layout-definition',
                `Invalid or duplicate layout definition ${d.name}`,
            );
        names.add(d.name);
        const fields = d.fields.map((f) =>
            child(
                key(
                    'field',
                    f.name,
                    !!f.indirect,
                    child(
                        typeKey(
                            mapSemantic(f.type, (id) => {
                                const i = d.parameters.indexOf(id);
                                if (i < 0)
                                    throw new BackendDiagnostic(
                                        'invalid-layout-definition',
                                        `Unbound layout parameter ${id}`,
                                    );
                                return { tag: 'variable', id: `parameter${i}`, rigid: false };
                            }),
                        ),
                    ),
                ),
            ),
        );
        return {
            name: d.name,
            key: key(
                'layout-definition',
                d.name,
                d.parameters.length,
                d.kind,
                child(key('fields', ...fields)),
            ),
        };
    });
    return key(
        'layout-definitions',
        ...entries
            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
            .map((entry) => child(entry.key)),
    );
}

/**
 * Derive union storage schemas from the program's constructor imports. Every
 * constructor of a union is imported, in declaration order, so grouping by result
 * type yields each union's complete, ordered variant list (the tag order).
 * A payload is one argument as-is, several as a tuple, none as unit.
 *
 * A variant is boxed (`indirect`) when its generic payload mentions any nominal
 * type. Every recursive cycle passes through such a payload, so by-value layouts
 * stay finite, and the policy depends only on the declaration, not on an instance.
 */
export function deriveNominalLayoutDefinitions(
    imports: readonly { definition: string; quantified: string[]; type: SemanticType }[],
): NominalLayoutDefinition[] {
    const unions = new Map<string, NominalLayoutDefinition>();
    const fail = (message: string): never => {
        throw new BackendDiagnostic('invalid-layout-definition', message);
    };
    const mentionsNominal = (t: SemanticType): boolean =>
        t.tag === 'con'
            ? !isScalarType(t.name) || t.args.some(mentionsNominal)
            : t.tag === 'tuple'
              ? t.items.some(mentionsNominal)
              : t.tag === 'fn'
                ? [...t.args, t.result].some((f) =>
                      f.tag === 'plain'
                          ? mentionsNominal(f.value)
                          : mentionsNominal(f.read) || mentionsNominal(f.write),
                  )
                : false;
    for (const scheme of imports) {
        if (!isConstructor(scheme.definition)) continue;
        const name = constructorName(scheme.definition);
        const t = scheme.type;
        if (t.tag !== 'fn' || t.result.tag !== 'plain' || t.result.value.tag !== 'con')
            return fail(`Constructor ${name} lacks a nominal result`);
        const result = t.result.value;
        const parameters = result.args.map((a) =>
            a.tag === 'variable' ? a.id : fail(`Constructor ${name} result is not generic`),
        );
        if (new Set(parameters).size !== parameters.length)
            return fail(`Constructor ${name} repeats a result parameter`);
        const rename = new Map(parameters.map((p, i) => [p, `p${i}`]));
        const args = t.args.map((a) =>
            a.tag === 'plain'
                ? mapSemantic(a.value, (id) =>
                      rename.has(id)
                          ? { tag: 'variable', id: rename.get(id)!, rigid: false }
                          : fail(`Constructor ${name} field has a free type variable`),
                  )
                : fail(`Constructor ${name} field is a lens`),
        );
        const payload: SemanticType = args.length === 1 ? args[0]! : { tag: 'tuple', items: args };
        let union = unions.get(result.name);
        if (!union) {
            union = {
                name: result.name,
                parameters: parameters.map((_, i) => `p${i}`),
                kind: 'union',
                fields: [],
            };
            unions.set(result.name, union);
        } else if (union.parameters.length !== parameters.length)
            return fail(`Constructors of ${result.name} disagree on its arity`);
        union.fields.push({
            name,
            type: payload,
            ...(mentionsNominal(payload) ? { indirect: true } : {}),
        });
    }
    return [
        ...unions.values(),
        vectorLayoutDefinition,
        mapLayoutDefinition,
        setLayoutDefinition,
        stringBuilderLayoutDefinition,
    ];
}

/** Definitions a set of types reaches, transitively through definition fields. */
export function relevantDefinitions(
    definitions: readonly NominalLayoutDefinition[],
    types: readonly SemanticType[],
): NominalLayoutDefinition[] {
    const byName = new Map(definitions.map((d) => [d.name, d]));
    const reached = new Set<string>();
    const visit = (t: SemanticType): void => {
        if (t.tag === 'con') {
            const d = byName.get(t.name);
            if (d && !reached.has(d.name)) {
                reached.add(d.name);
                d.fields.forEach((f) => visit(f.type));
            }
            t.args.forEach(visit);
        } else if (t.tag === 'tuple') t.items.forEach(visit);
        else if (t.tag === 'fn')
            [...t.args, t.result].forEach((f) =>
                f.tag === 'plain' ? visit(f.value) : (visit(f.read), visit(f.write)),
            );
    };
    types.forEach(visit);
    return definitions.filter((d) => reached.has(d.name));
}
/**
 * Schema identity of one type's layout: only the definitions it reaches, so adding
 * an unrelated union (or the always-derived builtins) leaves other layouts unchanged.
 */
export function layoutSchemaKey(
    definitions: readonly NominalLayoutDefinition[],
    type: SemanticType,
): string {
    const used = relevantDefinitions(definitions, [type]);
    return used.length ? layoutDefinitionsKey(used) : '';
}
