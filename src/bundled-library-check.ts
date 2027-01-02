// Checks the bundled libraries with the ordinary front end and writes the result as the module
// `src/frontend/bundled-snapshot.ts`. Only the generator and its test use this: a compiler reads
// the snapshot (`src/bundled-members.ts`), and uses `checkLibrary` only for the definitions of
// structural shapes, which are generated on demand. Nothing here may import the snapshot, so that it can be
// regenerated from an empty or stale one.
import { isElaboration, type AnalysisDefinition } from './frontend/elaborated.ts';
import { canonicalElaboration } from './frontend/canonical-elaboration.ts';
import type { IRScheme } from './core/ir-scheme.ts';
import { decodeDeclarationIdentity, unitIdentity } from './frontend/identity.ts';
import { encodeDefinition, encodeValue } from './cache/item-codec.ts';
import {
    BUNDLED_MEMBERS_KIND,
    floatDisplayLibrary,
    librarySources,
    renameSchemeEffects,
    type BundledLibrarySource,
} from './bundled-libraries.ts';
import { parseSource } from './parse.ts';
import { SourceRegistry, type SourceUnit } from './sources.ts';
import { analyzeUnit } from './frontend/unit-check.ts';
import { UnitNames } from './module-check/names.ts';
import { isHeader } from './frontend/ast.ts';
import type { Scheme } from './frontend/types.ts';

type Binding = { scheme: Scheme; definition: string };

type CheckedLibrary = {
    readonly bindings: ReadonlyMap<string, Binding>;
    readonly elaborations: readonly AnalysisDefinition[];
    readonly imports: readonly IRScheme[];
};

export function checkLibrary(library: BundledLibrarySource): CheckedLibrary {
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
    const bindings = new Map<string, Binding>();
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
        bindings,
        // As a cached check gives them, so that a program is the same with and without a cache.
        elaborations: analysis.elaborations.map((definition) =>
            isElaboration(definition) ? canonicalElaboration(definition) : definition,
        ),
        imports: analysis.imports,
    };
}

/** A single-quoted literal of `text`, which is JSON and so has no line breaks of its own. */
const literal = (text: string): string => `'${text.replace(/[\\']/g, '\\$&')}'`;

/**
 * The text of `src/frontend/bundled-snapshot.ts`. It is the same on every machine and in every
 * process: effect variables, which the checker numbers from a process-wide counter, are
 * renumbered here in the order the schemes mention them.
 */
export function renderBundledSnapshot(): string {
    const effects = new Map<number, number>();
    const renumber = (id: number): number => {
        let found = effects.get(id);
        if (found === undefined) effects.set(id, (found = effects.size + 1));
        return found;
    };
    const libraries = [...librarySources, floatDisplayLibrary].flatMap((library) => {
        const { bindings, elaborations, imports } = checkLibrary(library);
        const renamed = [...bindings].map(([spelling, { scheme, definition }]) => {
            const binding = { scheme: renameSchemeEffects(scheme, renumber), definition };
            return [spelling, binding] as const;
        });
        const members = { bindings: new Map(renamed), imports };
        return [
            '        {',
            `            moduleId: ${literal(library.id)},`,
            `            members: ${literal(encodeValue(members, BUNDLED_MEMBERS_KIND))},`,
            '            definitions: [',
            ...elaborations.map((d) => `                ${literal(encodeDefinition(d))},`),
            '            ],',
            '        },',
        ];
    });
    return [
        '// Generated by `bun run bundled-members` from the bundled libraries. Do not edit.',
        'export const bundledSnapshot = {',
        '    /** The effect variables of the schemes below are numbered from 1 to this. */',
        `    effects: ${effects.size},`,
        '    libraries: [',
        ...libraries,
        '    ],',
        '};',
        '',
    ].join('\n');
}
