// Compatibility shims for the tree consumers that have not moved off projected nodes yet
// (docs/plans/direct-layout-matching-inventory.md, "Stage 3 record").
//
// The direct matcher in grammar-lexer.ts never builds or reads a projection. Two public entry
// points still hand out projected structure to consumers that are migrated in stages 4 and 5:
// `Grammar.projectSource` (item partitioning in src/parse.ts and fixtures) and the
// `Trace` sets of `Grammar.trace*` (src/frontend/syntax-errors.ts identifies culprits by
// projected node identity). Both live here, away from the matching code, and run only for
// diagnostics, never while matching.
import {
    ProjectionSession,
    sequenceFragment,
    sourceFragment,
    type CompiledLayout,
    type Projection,
    type SourceFragment,
} from './layout.ts';
import { inputOf, isItems, itemsRange, sequenceRange, type MatchInput } from './layout-cursor.ts';
import type { Node } from './lexer.ts';
import type { Trace } from './grammar-lexer.ts';

/** One thing the direct matcher learned about an input, recorded only while tracing. */
export type Evidence = {
    kind: 'matched' | 'shaped' | 'rejected' | 'refused';
    input: MatchInput;
    layout: CompiledLayout;
    rule?: string;
};

/** The original fragment an input stands for, when it is one that a projection can show. */
export function fragmentOfInput(input: MatchInput): SourceFragment | undefined {
    if ('owner' in input)
        return input.boundary === undefined && input.start < input.end
            ? sequenceFragment(input.owner, input.start, input.end)
            : undefined;
    if (isItems(input)) return undefined;
    return input.type === 'list' && input.kind !== '"'
        ? { type: 'contents-fragment', contents: input }
        : undefined;
}

/** The input a (possibly caller-made) fragment stands for. */
export function inputOfFragment(fragment: SourceFragment): MatchInput {
    switch (fragment.type) {
        case 'sequence-fragment':
            return sequenceRange(fragment.sequence, fragment.start, fragment.end);
        case 'contents-fragment':
            return inputOf(fragment.contents);
        case 'children-fragment':
            return itemsRange(
                fragment.kind,
                fragment.children.map((child) => {
                    const input = inputOfFragment(child);
                    if (isItems(input)) throw new TypeError('nested children fragments');
                    return input;
                }),
                0,
                fragment.children.length,
                fragment.loc,
                fragment.end,
            );
    }
}

/** Project the complete original contents with the entry rule's layout (consumer partitioning). */
export function projectContents(
    contents: Node,
    layout: CompiledLayout,
    work?: (depth: number) => void,
): Projection {
    return new ProjectionSession(work).project(sourceFragment(contents), layout);
}

/** A fresh projection session for one diagnostic trace, charged to the operation's budget. */
export const traceProjections = (work?: (depth: number) => void) => new ProjectionSession(work);

/**
 * Turn recorded evidence into the node sets `Trace` has always exposed: each input is looked
 * up, under the layout it was matched with, in the same session that projected the trace root.
 * Inputs a projection cannot show (repeated-prefix chunks, string text) are not in any tree a
 * consumer walks, so they are left out.
 */
export function projectEvidence(
    trace: Trace,
    projections: ProjectionSession,
    evidence: readonly Evidence[],
) {
    for (const item of evidence) {
        const fragment = fragmentOfInput(item.input);
        if (!fragment) continue;
        const node = projections.project(fragment, item.layout).node;
        if (!node) continue;
        trace.fragments?.set(node, fragment);
        if (item.kind === 'matched') trace.matched.add(node);
        else if (item.kind === 'shaped') trace.shaped.add(node);
        else if (item.kind === 'rejected') trace.rejected.add(node);
        else {
            let rules = trace.refused.get(node);
            if (!rules) trace.refused.set(node, (rules = new Set()));
            rules.add(item.rule!);
        }
    }
}
