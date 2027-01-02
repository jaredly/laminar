// The bundled Laminar definitions of the walkers of `Range`, `Vector`, `List`, `Map` and `Set`
// (docs/done/for-loops-plan.md, Built-in sources).
//
// This is ordinary Laminar source checked under the stable identity `laminar:walkers`, like the
// bundled `List` library. A loop that names one of these types is lowered in place, in these
// functions too, so none of them calls another. They are what a `where` clause is given, and what a
// walker of a type that holds one of these calls. `resolveMethodEvidence` lowers a loop of a generic
// function that is given one as if it had named the type. A program has only the ones that it refers
// to, since not every backend compiles all of them.
import { builtInSource } from './infer/walkers.ts';
import { keyedWalkers, walkers, type WalkMode } from './where-clauses.ts';

/** The virtual source identity. Declarations use `@laminar:walkers@Vector.walkShared` and friends. */
export const walkerModuleId = 'laminar:walkers';
export const walkerModulePath = '/laminar/WalkerBuiltins.lm';

const parameters: Record<WalkMode, { source: string; loop: string; element: string }> = {
    shared: { source: 'c: $', loop: 'x in c', element: 'x' },
    owned: { source: 'mut c: $', loop: 'mut x in c', element: 'x' },
    read: { source: '~c: ~$', loop: '~x in ~c', element: '~x' },
    write: { source: 'mut ~c: mut ~$', loop: 'mut ~x in ~c', element: '~x' },
};

const ownerTypes = {
    Range: 'Range',
    Vector: 'Vector(a)',
    List: 'List(a)',
    Map: 'Map(k, a)',
    Set: 'Set(a)',
};

const owners = Object.entries(ownerTypes).map(([name, type]) => ({
    name,
    type,
    modes: builtInSource(name)!.modes,
    keyed: !!builtInSource(name)!.key,
}));

/** The members of an owner: its plain walkers, and its keyed ones where it has a key. */
const membersOf = (owner: (typeof owners)[number]) => [
    ...owner.modes.map((mode) => ({ mode, name: walkers[mode], keyed: false })),
    ...(owner.keyed
        ? owner.modes.map((mode) => ({ mode, name: keyedWalkers[mode], keyed: true }))
        : []),
];

/** The qualified spellings of the source-defined members this module publishes. */
export const walkerMemberSpellings: readonly string[] = owners.flatMap((owner) =>
    membersOf(owner).map(({ name }) => `${owner.name}.${name}`),
);

export const walkerLibrarySource = owners
    .map((owner) => {
        const members = membersOf(owner).map(({ mode, name, keyed }) => {
            const { source, loop, element } = parameters[mode];
            // A keyed loop binds its key as a shared value, and `visit` takes the key first.
            const header = keyed ? `k, ${loop}` : loop;
            const passed = keyed ? `k, ${element}` : element;
            return `    fn ${name}(${source.replace('$', owner.type)}, mut ~env, ~view, visit) {
        for ${header} { visit(${passed}, ~env, ~view) }
    }
`;
        });
        return `impl ${owner.name} {\n${members.join('\n')}}\n`;
    })
    .join('\n');
