// Identities shown as the source names their files were written with, and the chains of imports
// that lead to each unit. A diagnostic or a runtime report names declarations by identity; it is
// shown here in the spelling the file uses.
import type { Diagnostic } from '../diagnostics.ts';
import { isElaboration, type AnalysisDefinition } from '../frontend/elaborated.ts';
import type { CheckKeyer } from '../frontend/check-keyer.ts';
import { declarationIdentity, decodeDeclarationIdentity } from '../frontend/identity.ts';
import type { TypeDefinition } from '../frontend/infer.ts';
import type { loadModuleGraph, ModuleUnit } from '../module-graph.ts';
import type { ImportScope } from './imports.ts';
import type { WrittenNames } from './names.ts';

type Graph = ReturnType<typeof loadModuleGraph>;

/** Reports diagnostics with their identities shown as source names. */
export type Reporter = (found: readonly Diagnostic[]) => Diagnostic[];

/** Each identity a report shows, with the name it shows as, longest identity first. */
export type NameTable = readonly (readonly [identity: string, name: string])[];

/**
 * The reporter of one unit. `names` builds its table, and is called at most once, by the first
 * report that has something to show. The unit's file must have been expanded by then, if it is at
 * all, and the unit must not yet be in the program's metadata.
 */
export function reporter(names: () => NameTable): Reporter {
    let table: NameTable | undefined;
    return (found) => (found.length ? showNames((table ??= names()), found) : []);
}

/** The inputs a unit's names are read from, all of them fixed while the unit is reported. */
export type NameInputs = {
    unit: ModuleUnit;
    /** What the unit's imports bind, by the name each is written with. */
    imported: Pick<ImportScope, 'types' | 'values'>;
    /** What the file declares, or `undefined` when it was never expanded. */
    written: WrittenNames | undefined;
    /** The types of the modules before this one, by identity. */
    metadata: ReadonlyMap<string, TypeDefinition>;
};

/**
 * Builds the table from identity to source name. A name an import binds comes first, then one the
 * file declares, which overrides it, then a type of an earlier module, which only fills a gap.
 */
export function displayNames(graph: Graph, inputs: NameInputs): NameTable {
    const { unit, imported, written, metadata } = inputs;
    const identity = (name: string) => declarationIdentity(unit.source.id, name.split('.'));
    const display = new Map<string, string>();
    for (const [name, target] of [...imported.types, ...imported.values])
        if (!display.has(target)) display.set(target, name);
    const declared = written?.names;
    if (declared)
        for (const name of [
            ...declared.types.keys(),
            ...declared.values.keys(),
            ...declared.members.keys(),
        ])
            display.set(identity(name), name);
    for (const name of metadata.keys()) {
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
    // Sorted once, and stably, so that among equal identities the order above decides.
    return [...display].sort(([a], [b]) => b.length - a.length);
}

/** Shows each identity in `text` as its name. The longest go first, so none is a part of another. */
export function showNames(table: NameTable, found: readonly Diagnostic[]): Diagnostic[] {
    const show = (text: string) => table.reduce((s, [id, name]) => s.replaceAll(id, name), text);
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
}

/**
 * A definition with its trap diagnostics and bindings shown by source name, and its trap's path.
 * Its display names are a function of the definition, so the lowering cache is told of the copy.
 */
export function nameDefinition(
    definition: AnalysisDefinition,
    report: Reporter,
    sources: Graph['sources'],
    keyer: Pick<CheckKeyer, 'derive'>,
): AnalysisDefinition {
    const display = (): AnalysisDefinition => {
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
                                  ...(sourceId ? { trapPath: sources.get(sourceId).path } : {}),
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
            ...(sourceId ? { trapPath: sources.get(sourceId).path } : {}),
        };
    };
    const result = display();
    // Display names are a function of the definition, so what the lowering cache knows
    // of one it knows of the other.
    keyer.derive(definition, result);
    return result;
}

/** The import chain of each unit, from the root: the related marks a diagnostic in it gets. */
export function importChains(graph: Graph): Map<ModuleUnit, Diagnostic['related']> {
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
    visit(graph.root);
    return chains;
}
