// Compatibility shims for the consumers that have not moved off projected nodes yet
// (docs/plans/direct-layout-matching-inventory.md, "Stage 4 record").
//
// The direct matcher in grammar-lexer.ts never builds or reads a projection, and traces are
// plain evidence over source ranges (trace-evidence.ts). What remains here is the item
// partitioning of `src/parse.ts`, `src/entry-boundary.ts` and the fixtures (stage 5), and the
// conversion between the fragments they hold and the ranges the matcher reads.
import {
    ProjectionSession,
    sourceFragment,
    type CompiledLayout,
    type Projection,
    type SourceFragment,
} from './layout.ts';
import { inputOf, isItems, itemsRange, sequenceRange, type MatchInput } from './layout-cursor.ts';
import type { Node } from './lexer.ts';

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
