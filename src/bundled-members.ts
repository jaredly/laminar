// The compiler-supplied bundled member definitions, checked ahead of time with the ordinary front
// end: `bun run bundled-members` writes the result to `src/frontend/bundled-snapshot.ts`, and this
// decodes it. Only the `compare` definitions of structural shapes are checked from source here.
//
// Bundled sources are not loaded through a module host. Each is checked under its stable identity
// (`laminar:list`, `laminar:char`, `laminar:number`, `laminar:walkers`, `laminar:vector`, `laminar:order`), its schemes become builtin
// member bindings for every unit, and its lowered definitions join a program only when a unit refers to one of them.
import { isElaboration, type AnalysisDefinition } from './frontend/elaborated.ts';
import { markCanonical } from './frontend/canonical-elaboration.ts';
import type { IRScheme } from './core/ir-scheme.ts';
import { publish, type CheckedInterface } from './frontend/check.ts';
import { decodeDefinition, decodeValue } from './cache/item-codec.ts';
import { bundledSnapshot } from './frontend/bundled-snapshot.ts';
import {
    BUNDLED_MEMBERS_KIND,
    floatDisplayLibrary,
    librarySources,
    renameSchemeEffects,
    type BundledLibrarySource,
} from './bundled-libraries.ts';
import { checkLibrary } from './bundled-library-check.ts';
import {
    orderShapeModuleId,
    orderShapeOfModule,
    orderShapeSource,
    type OrderShape,
} from './frontend/order-shapes.ts';
import { reserveEffects } from './core/semantic.ts';
import type { SourceUnit } from './sources.ts';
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

const stale = (id: string): Error =>
    new Error(
        `The snapshot of the bundled ${id} library is out of date: run \`bun run bundled-members\``,
    );

/**
 * One library of the snapshot, with its effect variables moved past `base`. Its definitions are
 * decoded when they are first read, so only a program that uses the library pays for them.
 */
function restoreLibrary(library: BundledLibrarySource, base: number): BundledLibraryMembers {
    const stored = bundledSnapshot.libraries.find((one) => one.moduleId === library.id);
    const decoded = stored && decodeValue(stored.members, BUNDLED_MEMBERS_KIND);
    if (!stored || !decoded) throw stale(library.id);
    const members = decoded.value as {
        bindings: Map<string, BundledMemberBinding>;
        imports: IRScheme[];
    };
    const bindings = new Map(
        [...members.bindings].map(([spelling, { scheme, definition }]) => {
            const moved = publish(renameSchemeEffects(scheme, (id) => base + id));
            return [spelling, { scheme: moved, definition }] as const;
        }),
    );
    let elaborations: readonly AnalysisDefinition[] | undefined;
    return {
        moduleId: library.id,
        source: { id: library.id, path: library.path, text: library.source },
        bindings,
        imports: members.imports,
        get elaborations() {
            return (elaborations ??= stored.definitions.map((text) => {
                const definition = decodeDefinition(text);
                if (!definition) throw stale(library.id);
                return isElaboration(definition) ? markCanonical(definition) : definition;
            }));
        },
    };
}

let cached: BundledMembers | undefined;

/** The checked bundled definitions. The same stable identities serve every program. */
export function bundledMembers(): BundledMembers {
    if (cached) return cached;
    const base = reserveEffects(bundledSnapshot.effects);
    const libraries = librarySources.map((library) => restoreLibrary(library, base));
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

let floatDisplay: BundledLibraryMembers | undefined;

/**
 * The checked definition of Float display. It is not one of `bundledMembers`, since no source may
 * name its functions: the specializer adds them to a program that shows a Float
 * (`src/specialize/float-display.ts`), and nothing decodes them before one does. Its bindings are for
 * the specializer, and are not spellings.
 */
export function floatDisplayMembers(): BundledLibraryMembers {
    return (floatDisplay ??= restoreLibrary(
        floatDisplayLibrary,
        reserveEffects(bundledSnapshot.effects),
    ));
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
    const source = {
        id: moduleId,
        path: `/laminar/${moduleId.slice('laminar:'.length)}.lm`,
        text: orderShapeSource(shape),
    };
    const library = {
        moduleId,
        source,
        ...checkLibrary({
            id: moduleId,
            path: source.path,
            source: source.text,
            spellings: ['compare'],
        }),
    };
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
