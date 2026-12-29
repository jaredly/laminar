// The bundled Laminar definitions of the walkers of `Range`, `Vector` and `List`
// (docs/plans/for-loops-plan.md, Built-in sources).
//
// This is ordinary Laminar source checked under the stable identity `laminar:walkers`, like the
// bundled `List` library. A loop that names one of these types is lowered in place, in these
// functions too, so none of them calls another. They are what a `where` clause is given, and what a
// walker of a type that holds one of these calls. `resolveMethodEvidence` lowers a loop of a generic
// function that is given one as if it had named the type.
import { builtInSource } from './infer/walkers.ts';
import { walkers, type WalkMode } from './where-clauses.ts';

/** The virtual source identity. Declarations use `@laminar:walkers@Vector.walkShared` and friends. */
export const walkerModuleId = 'laminar:walkers';
export const walkerModulePath = '/laminar/WalkerBuiltins.lm';

const parameters: Record<WalkMode, { source: string; loop: string; element: string }> = {
    shared: { source: 'c: $', loop: 'x in c', element: 'x' },
    owned: { source: 'mut c: $', loop: 'mut x in c', element: 'x' },
    read: { source: '~c: ~$', loop: '~x in ~c', element: '~x' },
    write: { source: 'mut ~c: mut ~$', loop: 'mut ~x in ~c', element: '~x' },
};

const owners = ['Range', 'Vector', 'List'].map((name) => ({
    name,
    type: name === 'Range' ? name : `${name}(a)`,
    modes: builtInSource(name)!.modes,
}));

/** The qualified spellings of the source-defined members this module publishes. */
export const walkerMemberSpellings: readonly string[] = owners.flatMap(({ name, modes }) =>
    modes.map((mode) => `${name}.${walkers[mode]}`),
);

export const walkerLibrarySource = owners
    .map(({ name, type, modes }) => {
        const members = modes.map((mode) => {
            const { source, loop, element } = parameters[mode];
            return `    fn ${walkers[mode]}(${source.replace('$', type)}, mut ~env, ~view, visit) {
        for ${loop} { visit(${element}, ~env, ~view) }
    }
`;
        });
        return `impl ${name} {\n${members.join('\n')}}\n`;
    })
    .join('\n');
