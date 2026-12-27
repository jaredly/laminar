// The compiler-supplied List member definitions, checked once with the ordinary front end.
//
// The bundled source is not loaded through a module host. It is checked under the stable
// identity `laminar:list`, its schemes become builtin member bindings for every unit, and its
// lowered definitions join a program only when a unit refers to one of them.
import type { AnalysisDefinition } from './frontend/elaborated.ts';
import type { IRScheme } from './core/ir-scheme.ts';
import type { CheckedInterface } from './frontend/check.ts';
import { decodeDeclarationIdentity, unitIdentity } from './frontend/identity.ts';
import {
    listLibrarySource,
    listMemberSpellings,
    listModuleId,
    listModulePath,
} from './frontend/list-library.ts';
import { parseSource } from './parse.ts';
import { SourceRegistry, type SourceUnit } from './sources.ts';
import { analyzeUnit } from './frontend/unit-check.ts';
import { UnitNames } from './module-check/names.ts';
import { isHeader } from './frontend/ast.ts';
import type { Scheme } from './frontend/types.ts';

export type BundledMemberBinding = { scheme: Scheme; definition: string };

export type BundledMembers = {
    /** The source-visible spellings, such as `List.map`, with their checked schemes. */
    readonly bindings: ReadonlyMap<string, BundledMemberBinding>;
    /** The lowered definitions of the bundled module; include only when one is used. */
    readonly elaborations: readonly AnalysisDefinition[];
    readonly imports: readonly IRScheme[];
    readonly source: SourceUnit;
};

let cached: BundledMembers | undefined;

/** The checked bundled List definitions. The same stable identities serve every program. */
export function bundledMembers(): BundledMembers {
    if (cached) return cached;
    const source: SourceUnit = {
        id: listModuleId,
        path: listModulePath,
        text: listLibrarySource,
    };
    const parsed = parseSource(listLibrarySource);
    if (parsed.diagnostics.length)
        throw new Error(
            `The bundled List library failed to parse: ${parsed.diagnostics[0]!.message}`,
        );
    const items = parsed.items.flatMap((item) =>
        item.kind === 'valid' && item.value.type !== 'import' && !isHeader(item.value)
            ? [item.value]
            : [],
    );
    const names = new UnitNames(
        { sourceId: listModuleId, values: new Map(), types: new Map() },
        false,
    );
    const analysis = analyzeUnit(source, {
        sources: new SourceRegistry([source]),
        items,
        unitId: unitIdentity(listModuleId),
        transform: (expanded) => names.transform(expanded),
        rejection: () => names.rejection(),
        preludeImpl: true,
    });
    if (analysis.diagnostics.length)
        throw new Error(
            `The bundled List library failed to check: ${analysis.diagnostics[0]!.message}`,
        );
    const bindings = new Map<string, BundledMemberBinding>();
    for (const [identity, value] of analysis.interface.values) {
        const declaration = decodeDeclarationIdentity(identity);
        if (!declaration || declaration.sourceId !== listModuleId) continue;
        const spelling = declaration.path.join('.');
        if ((listMemberSpellings as readonly string[]).includes(spelling))
            bindings.set(spelling, value);
    }
    for (const spelling of listMemberSpellings)
        if (!bindings.has(spelling))
            throw new Error(`The bundled List library did not define ${spelling}`);
    cached = {
        bindings,
        elaborations: analysis.elaborations,
        imports: analysis.imports,
        source,
    };
    return cached;
}

/** The checker interface that installs the bundled members under their source spellings. */
export function bundledMemberInterface(): CheckedInterface {
    const values = new Map<string, BundledMemberBinding>();
    for (const [spelling, binding] of bundledMembers().bindings) values.set(spelling, binding);
    return { values, types: new Map(), constructors: new Map() };
}
