import type { ArmPat, Focus, Pat } from '../../ast.ts';
import type { InferVisitContext } from './context.ts';

/** An arm with one pattern. */
export type SingleArm<A> = Omit<A, 'pat' | 'focus'> & { pat: Pat; focus?: { written: Pat } };

/**
 * The arms of a `match` or a `catch`, refusing any that has alternatives, which nothing after the
 * parser checks or lowers yet (docs/plans/catch-or-patterns-plan.md, phase 2). The arms are the
 * same objects, since the checker keeps what it finds out by node.
 */
export function singlePatterns<A extends { pat: ArmPat; focus?: Focus }>(
    ctx: InferVisitContext,
    arms: readonly A[],
): SingleArm<A>[] {
    for (const { pat } of arms)
        if (pat.type === 'or')
            ctx.error(
                'unsupported-or-pattern',
                pat.loc,
                'An arm with several patterns, as in `A(x) | B(x) -> body`, is not supported yet; write an arm for each pattern',
            );
    return arms as unknown as SingleArm<A>[];
}
