import type { Id, OrPat, Pat } from '../../ast.ts';
import { valueOf } from '../../hints.ts';
import { plain, type Ty } from '../../types.ts';
import type { Env } from '../context.ts';
import type { InferVisitContext } from './context.ts';

/** The binders of `pat`, in the order it writes them. */
function binders(pat: Pat): Id[] {
    switch (pat.type) {
        case 'id':
            return [pat];
        case 'tuple':
            return pat.items.flatMap(binders);
        case 'constructor':
            return pat.args.flatMap(binders);
        case 'record':
            return [...pat.fields.map((f) => f.pat), ...(pat.rest ? [pat.rest] : [])].flatMap(
                binders,
            );
        case 'lens':
        case 'others':
            return binders(pat.inner);
        default:
            return [];
    }
}

/** A name that every pattern of an arm binds: where the first does, and where each other does. */
export type SharedName = { name: string; first: Id; later: Id[] };

/** The names that the patterns of an arm bind, which must be the same ones, each once. */
function sharedNames(ctx: InferVisitContext, pat: OrPat): SharedName[] {
    const [first, ...others] = pat.alternatives.map((p) => {
        const bound = new Map<string, Id>();
        for (const id of binders(p)) {
            if (bound.has(id.text))
                ctx.error(
                    'duplicate-pattern',
                    id.loc,
                    `Duplicate pattern name ${id.text}`,
                    ctx.labelled(bound.get(id.text), 'it is first here'),
                );
            bound.set(id.text, id);
        }
        return bound;
    });
    others.forEach((bound, i) => {
        for (const [name, id] of bound)
            if (!first!.has(name))
                ctx.error(
                    'or-pattern-names',
                    id.loc,
                    `This pattern binds \`${name}\`, but the first pattern of the arm does not. The patterns of an arm must all bind the same names`,
                    ctx.labelled(pat.alternatives[0], 'this is the first pattern'),
                );
        for (const [name, id] of first!)
            if (!bound.has(name))
                ctx.error(
                    'or-pattern-names',
                    pat.alternatives[i + 1]!.loc,
                    `This pattern does not bind \`${name}\`, but the first pattern of the arm does. The patterns of an arm must all bind the same names`,
                    ctx.labelled(id, `\`${name}\` is bound here`),
                );
    });
    return [...first!].map(([name, id]) => ({
        name,
        first: id,
        later: others.map((bound) => bound.get(name)!),
    }));
}

/**
 * Check each pattern of an arm against the same `scrutinee`, with `match`, and that they give each
 * name the same type. Only what `match` does with the first of them may bind names: those are the
 * arm's, and `bindLater` has the binders of the others stand for them.
 */
export function matchAlternatives(
    ctx: InferVisitContext,
    pat: OrPat,
    scrutinee: Ty,
    match: (pat: Pat) => void,
): SharedName[] {
    const shared = sharedNames(ctx, pat);
    ctx.record(pat, plain(scrutinee));
    const [first, ...others] = pat.alternatives;
    match(first);
    const was = ctx.matchingLater;
    ctx.matchingLater = true;
    try {
        others.forEach(match);
    } finally {
        ctx.matchingLater = was;
    }
    const typeOf = (id: Id) => valueOf(ctx.types.get(id)!)!;
    for (const { name, first, later } of shared)
        for (const id of later)
            ctx.expect(typeOf(first), typeOf(id), id.loc, () => ({
                subject: `\`${name}\` in this pattern`,
                expected: 0,
                sentence: (expected, found) =>
                    `\`${name}\` is \`${found}\` in this pattern, but \`${expected}\` in the first pattern of the arm`,
                related: [{ at: first, label: `\`${name}\` is first bound here` }],
            }));
    return shared;
}

/** Have what the later patterns of an arm bind be what the first one bound in `env`. */
export function bindLater(ctx: InferVisitContext, shared: SharedName[], env: Env): void {
    for (const { name, later } of shared) {
        const binding = env.get(name)!;
        for (const id of later) ctx.ownership.declareAgain(binding, id);
    }
}

/** Check the patterns of an arm that takes what it matches, binding their names in `env`. */
export function alternativePatterns(
    ctx: InferVisitContext,
    pat: OrPat,
    scrutinee: Ty,
    env: Env,
): void {
    const shared = matchAlternatives(ctx, pat, scrutinee, (p) => ctx.pattern(p, scrutinee, env));
    bindLater(ctx, shared, env);
}
