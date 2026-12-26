/**
 * Hosted operations declared `!Async` (docs/plans/async-plan.md, phase 6). A cancelled task is not
 * let into one, and one that it is in is told to stop, so what it was given may be thrown away. As
 * for a send on a channel (`src/specialize/held-sends.ts`), that would lose a value that is not
 * `Droppable`, such as a connection to close. An operation that is given one is never interrupted:
 * it is performed even by a cancelled task, which is told at its next wait. Its type still says
 * that it may be cancelled, so the checker is as strict around it as around any other.
 */
import type { SemanticType } from '../core/semantic.ts';
import { linearUnions, requirements } from '../frontend/constraints.ts';
import { cancelledIn } from './cancellation.ts';
import type { TypedProgram } from './typed-ir.ts';

/** Whether a call of a function of this type may be cancelled as it waits, whatever it is given. */
export const waits = (type: SemanticType): boolean =>
    type.tag === 'fn' && cancelledIn(type.throws)?.tag === 'con';

/** Gives the variables that have to be `Droppable` for a type to be, or undefined if it never is. */
export function droppability({
    imports,
    nominalTypes = [],
}: Pick<TypedProgram, 'imports' | 'nominalTypes'>): (type: SemanticType) => string[] | undefined {
    const linear = linearUnions(imports);
    for (const type of nominalTypes) if (type.linear || type.resource) linear.add(type.name);
    return (type) => requirements('Droppable', type, new Map(), (name) => linear.has(name));
}

/** Whether a hosted operation of this type is given something that being interrupted would lose. */
export function keepsArgument(
    program: Pick<TypedProgram, 'imports' | 'nominalTypes'>,
    type: SemanticType,
): boolean {
    if (type.tag !== 'fn') return false;
    const needed = droppability(program);
    return type.args.some((a) => a.tag === 'plain' && !needed(a.value));
}
