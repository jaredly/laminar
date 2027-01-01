// The compiler-supplied bundled member definitions, checked once with the ordinary front end.
//
// Bundled sources are not loaded through a module host. Each is checked under its stable identity
// (`laminar:list`, `laminar:char`, `laminar:number`, `laminar:walkers`), its schemes become builtin
// member bindings for every unit, and its lowered definitions join a program only when a unit refers to one of them.
import { isElaboration, type AnalysisDefinition } from './frontend/elaborated.ts';
import { canonicalElaboration } from './frontend/canonical-elaboration.ts';
import type { IRScheme } from './core/ir-scheme.ts';
import type { CheckedInterface } from './frontend/check.ts';
import { decodeDeclarationIdentity, unitIdentity } from './frontend/identity.ts';
import {
    listLibrarySource,
    listMemberSpellings,
    listModuleId,
    listModulePath,
} from './frontend/list-library.ts';
import {
    mapLibrarySource,
    mapMemberSpellings,
    mapModuleId,
    mapModulePath,
} from './frontend/map-library.ts';
import {
    setLibrarySource,
    setMemberSpellings,
    setModuleId,
    setModulePath,
} from './frontend/set-library.ts';
import {
    charLibrarySource,
    charMemberSpellings,
    charModuleId,
    charModulePath,
} from './frontend/char-library.ts';
import {
    numberLibrarySource,
    numberMemberSpellings,
    numberModuleId,
    numberModulePath,
} from './frontend/number-library.ts';
import {
    orderLibrarySource,
    orderMemberSpellings,
    orderModuleId,
    orderModulePath,
} from './frontend/order-library.ts';
import {
    walkerLibrarySource,
    walkerMemberSpellings,
    walkerModuleId,
    walkerModulePath,
} from './frontend/walker-library.ts';
import {
    orderShapeModuleId,
    orderShapeOfModule,
    orderShapeSource,
    type OrderShape,
} from './frontend/order-shapes.ts';
import { parseSource } from './parse.ts';
import { SourceRegistry, type SourceUnit } from './sources.ts';
import { analyzeUnit } from './frontend/unit-check.ts';
import { UnitNames } from './module-check/names.ts';
import { isHeader } from './frontend/ast.ts';
import type { Scheme } from './frontend/types.ts';

export type BundledMemberBinding = { scheme: Scheme; definition: string };

/** One bundled library's checked definitions and the spellings it publishes. */
export type BundledLibraryMembers = {
    readonly moduleId: string;
    readonly source: SourceUnit;
    readonly bindings: ReadonlyMap<string, BundledMemberBinding>;
    readonly elaborations: readonly AnalysisDefinition[];
    readonly imports: readonly IRScheme[];
};

export type BundledMembers = {
    /** The source-visible spellings, such as `List.map`, with their checked schemes. */
    readonly bindings: ReadonlyMap<string, BundledMemberBinding>;
    /** Each bundled library separately, so a program includes only the ones it uses. */
    readonly libraries: readonly BundledLibraryMembers[];
};

type BundledLibrarySource = {
    readonly id: string;
    readonly path: string;
    readonly source: string;
    readonly spellings: readonly string[];
};

const librarySources: readonly BundledLibrarySource[] = [
    {
        id: mapModuleId,
        path: mapModulePath,
        source: mapLibrarySource,
        spellings: mapMemberSpellings,
    },
    {
        id: setModuleId,
        path: setModulePath,
        source: setLibrarySource,
        spellings: setMemberSpellings,
    },
    {
        id: listModuleId,
        path: listModulePath,
        source: listLibrarySource,
        spellings: listMemberSpellings,
    },
    {
        id: charModuleId,
        path: charModulePath,
        source: charLibrarySource,
        spellings: charMemberSpellings,
    },
    {
        id: numberModuleId,
        path: numberModulePath,
        source: numberLibrarySource,
        spellings: numberMemberSpellings,
    },
    {
        id: walkerModuleId,
        path: walkerModulePath,
        source: walkerLibrarySource,
        spellings: walkerMemberSpellings,
    },
    {
        id: orderModuleId,
        path: orderModulePath,
        source: orderLibrarySource,
        spellings: orderMemberSpellings,
    },
];

function checkLibrary(library: BundledLibrarySource): BundledLibraryMembers {
    const source: SourceUnit = {
        id: library.id,
        path: library.path,
        text: library.source,
    };
    const parsed = parseSource(library.source);
    if (parsed.diagnostics.length)
        throw new Error(
            `The bundled ${library.id} library failed to parse: ${parsed.diagnostics[0]!.message}`,
        );
    const items = parsed.items.flatMap((item) =>
        item.kind === 'valid' && item.value.type !== 'import' && !isHeader(item.value)
            ? [item.value]
            : [],
    );
    const names = new UnitNames(
        { sourceId: library.id, values: new Map(), types: new Map() },
        false,
    );
    const analysis = analyzeUnit(source, {
        sources: new SourceRegistry([source]),
        items,
        unitId: unitIdentity(library.id),
        transform: (expanded) => names.transform(expanded),
        rejection: () => names.rejection(),
        preludeImpl: true,
    });
    if (analysis.diagnostics.length)
        throw new Error(
            `The bundled ${library.id} library failed to check: ${analysis.diagnostics[0]!.message}`,
        );
    const bindings = new Map<string, BundledMemberBinding>();
    const spellings = new Set(library.spellings);
    for (const [identity, value] of analysis.interface.values) {
        const declaration = decodeDeclarationIdentity(identity);
        if (!declaration || declaration.sourceId !== library.id) continue;
        const spelling = declaration.path.join('.');
        if (spellings.has(spelling)) bindings.set(spelling, value);
    }
    for (const spelling of library.spellings)
        if (!bindings.has(spelling))
            throw new Error(`The bundled ${library.id} library did not define ${spelling}`);
    return {
        moduleId: library.id,
        source,
        bindings,
        // As a cached check gives them, so that a program is the same with and without a cache.
        elaborations: analysis.elaborations.map((definition) =>
            isElaboration(definition) ? canonicalElaboration(definition) : definition,
        ),
        imports: analysis.imports,
    };
}

let cached: BundledMembers | undefined;

/** The checked bundled definitions. The same stable identities serve every program. */
export function bundledMembers(): BundledMembers {
    if (cached) return cached;
    const libraries = librarySources.map(checkLibrary);
    const bindings = new Map<string, BundledMemberBinding>();
    for (const library of libraries)
        for (const [spelling, binding] of library.bindings) {
            if (bindings.has(spelling))
                throw new Error(`Duplicate bundled member definition: ${spelling}`);
            bindings.set(spelling, binding);
        }
    cached = { bindings, libraries };
    return cached;
}

const shapeLibraries = new Map<string, BundledLibraryMembers>();

/**
 * The library of one structural shape, if `moduleId` spells a shape (see `order-shapes.ts`). It is
 * checked when a shape is first used, and the same definitions serve every program after that.
 */
export function shapeLibrary(moduleId: string): BundledLibraryMembers | undefined {
    const known = shapeLibraries.get(moduleId);
    if (known) return known;
    const shape = orderShapeOfModule(moduleId);
    if (!shape) return undefined;
    const library = checkLibrary({
        id: moduleId,
        path: `/laminar/${moduleId.slice('laminar:'.length)}.lm`,
        source: orderShapeSource(shape),
        spellings: ['compare'],
    });
    shapeLibraries.set(moduleId, library);
    return library;
}

/** The `compare` of the structural types of one shape. */
export function structuralCompare(shape: OrderShape): BundledMemberBinding {
    return shapeLibrary(orderShapeModuleId(shape))!.bindings.get('compare')!;
}

/** The checker interface that installs the bundled members under their source spellings. */
export function bundledMemberInterface(): CheckedInterface {
    const values = new Map<string, BundledMemberBinding>();
    for (const [spelling, binding] of bundledMembers().bindings) values.set(spelling, binding);
    return { values, types: new Map(), constructors: new Map() };
}
