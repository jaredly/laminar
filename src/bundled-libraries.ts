// The bundled Laminar libraries: their identities, sources and published spellings, and what the
// generator and the loader of their checked snapshot have to agree on.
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
    walkerLibrarySource,
    walkerMemberSpellings,
    walkerModuleId,
    walkerModulePath,
} from './frontend/walker-library.ts';
import {
    vectorLibrarySource,
    vectorMemberSpellings,
    vectorModuleId,
    vectorModulePath,
} from './frontend/vector-library.ts';
import {
    floatDisplayLibrarySource,
    floatDisplayModuleId,
    floatDisplayModulePath,
} from './frontend/float-display-library.ts';
import {
    orderLibrarySource,
    orderMemberSpellings,
    orderModuleId,
    orderModulePath,
} from './frontend/order-library.ts';
import { mapEffects, type Scheme } from './frontend/types.ts';

export type BundledLibrarySource = {
    readonly id: string;
    readonly path: string;
    readonly source: string;
    readonly spellings: readonly string[];
};

export const librarySources: readonly BundledLibrarySource[] = [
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
        id: vectorModuleId,
        path: vectorModulePath,
        source: vectorLibrarySource,
        spellings: vectorMemberSpellings,
    },
    {
        id: orderModuleId,
        path: orderModulePath,
        source: orderLibrarySource,
        spellings: orderMemberSpellings,
    },
];

/** Float display. It is in the snapshot, but no source may name its functions: see `floatDisplayMembers`. */
export const floatDisplayLibrary: BundledLibrarySource = {
    id: floatDisplayModuleId,
    path: floatDisplayModulePath,
    source: floatDisplayLibrarySource,
    spellings: ['display', 'literal'],
};

/** The kind under which the codec writes a library's bindings and imports. */
export const BUNDLED_MEMBERS_KIND = 'bundled-library';

/** `scheme` with every effect variable it mentions renamed. */
export function renameSchemeEffects(scheme: Scheme, rename: (id: number) => number): Scheme {
    return {
        ...scheme,
        body: mapEffects(scheme.body, rename),
        ...(scheme.constraints && {
            constraints: scheme.constraints.map((constraint) => ({
                ...constraint,
                receiver: mapEffects(constraint.receiver, rename),
                type: mapEffects(constraint.type, rename),
            })),
        }),
        ...(scheme.effects && {
            effects: scheme.effects.map((entry) => ({
                ...entry,
                id: rename(entry.id),
                includes: entry.includes.map(rename),
                limits: entry.limits.map((limit) => ({ ...limit, vars: limit.vars.map(rename) })),
            })),
        }),
    };
}
