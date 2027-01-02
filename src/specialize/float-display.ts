// Which programs need the bundled definition of Float display, and that definition prepared for them.
//
// No source names `laminar:float-display`. A Float can reach display through a generic function, so
// what shows one is known only once a program is specialized, and the specializer adds the functions
// that are needed then. `ConcreteProgram.floatDisplay` says how a backend calls them.
import { floatDisplayMembers } from '../bundled-members.ts';
import { prepareProgram } from '../optimized-ir/optimize.ts';
import { lowerTypedProgram } from '../typed-ir/lower-typed.ts';
import { nestedBlocks, type Instance, type IRBlock, type IRUnit } from '../typed-ir/typed-ir.ts';
import type { OptimizedProgram } from '../optimized-ir/optimized-ir.ts';
import type { SemanticType } from '../frontend/elaborated.ts';
import { displaysFloat } from '../display-shape.ts';
import { nativeDefinition } from '../definition-names.ts';

/** `display` is what interpolation shows, and `literal` is a Float as source writes it. */
export const floatDisplayKinds = ['display', 'literal'] as const;
export type FloatDisplayKind = (typeof floatDisplayKinds)[number];
/** What stands for each of the two functions, if a program needs it. */
export type FloatDisplay = { readonly [K in FloatDisplayKind]?: string };

/** The result of `make` for each function that `from` has. */
export function mapFloatDisplay(
    from: FloatDisplay,
    make: (id: string, kind: FloatDisplayKind) => string,
): FloatDisplay {
    return Object.fromEntries(
        floatDisplayKinds.flatMap((kind) => {
            const id = from[kind];
            return id === undefined ? [] : [[kind, make(id, kind)]];
        }),
    );
}

const holdsFloat = (type: SemanticType): boolean =>
    type.tag === 'con'
        ? type.name === 'Float' || type.args.some(holdsFloat)
        : type.tag === 'tuple' && type.items.some(holdsFloat);

const append = nativeDefinition('stringBuilderAppend');

/** Whether an instance is a `StringBuilder.append` of a value that holds a Float. */
function appendsFloat({ definition, type }: Instance): boolean {
    const shown = definition === append && type.tag === 'fn' ? type.args[1] : undefined;
    return shown?.tag === 'plain' && holdsFloat(shown.value);
}

/**
 * The functions that the specialized `units` need: `display` for a Float in an interpolation or a
 * `StringBuilder.append`, also inside a tuple, and `literal` for one in what a failed `assertEqual` says. It reads what the units
 * hold, so a function that turns out never to be called counts.
 */
export function floatDemand(units: readonly IRUnit[]): Set<FloatDisplayKind> {
    const found = new Set<FloatDisplayKind>();
    for (const unit of units) {
        const floats = new Set<string>();
        const visit = (block: IRBlock): void => {
            for (const i of block.instructions) {
                nestedBlocks(i).forEach(visit);
                if (i.op === 'string' && i.parts.some((p) => floats.has(p.value)))
                    found.add('display');
                if (i.op === 'global' || i.op === 'native') {
                    if (appendsFloat(i.instance)) found.add('display');
                    const { display } = i.instance;
                    if (display && displaysFloat(display)) found.add('literal');
                }
                if ('out' in i && i.out.type.tag === 'plain' && holdsFloat(i.out.type.value))
                    floats.add(i.out.id);
                if (i.op === 'try' && i.caught.type.tag === 'plain')
                    if (holdsFloat(i.caught.type.value)) floats.add(i.caught.id);
            }
        };
        [unit.entry, ...unit.functions.map((f) => f.body)].forEach(visit);
    }
    return found;
}

type FloatDisplayLibrary = {
    readonly optimized: OptimizedProgram;
    /** The unit that defines each function. */
    readonly units: Required<FloatDisplay>;
};
const prepared = new Map<boolean, FloatDisplayLibrary>();

/**
 * The library after the same preparation as the program that needs it. It is prepared by
 * the first such program, and every later one in the process shares the result.
 */
export function floatDisplayLibrary(passes: boolean): FloatDisplayLibrary {
    const held = prepared.get(passes);
    if (held) return held;
    const { bindings, elaborations, imports } = floatDisplayMembers();
    // It has no `where` clause, send or constant, which are all that lowering a program settles besides.
    const lowered = lowerTypedProgram(elaborations, [...imports]);
    const optimized = prepareProgram(lowered, { optimize: passes });
    const defining = (kind: FloatDisplayKind): string => {
        const { definition } = bindings.get(kind)!;
        return optimized.body.units.find((u) => u.definition === definition)!.id;
    };
    const units = { display: defining('display'), literal: defining('literal') };
    const made = { optimized, units };
    prepared.set(passes, made);
    return made;
}
