# Stop the type rules of the grammar from overlapping

**Status:** done 2026-12-25. Recorded while fixing `laminar-choices.test.ts`, which failed on
`lib/state/History.lm`.

Implemented by giving effectful types their own recursive flat-type grammar (`EffectfulRun` and its
followers), which requires `!` and an effect set, and by splitting `TypePart` into single-reading
parts without `effect_set` or `type: Type`. `TypeTuple`, `TypeUnion` and `TypeRecord` are shared by
`Type` and the flat-type rules. The three priorities are removed, `laminarConflicts` matches
`--print-conflicts`, and 0 of 45,000 seed edits differ from a fresh parse.

## Problem

Several rules of `Type` in [`laminar.cst`](../../../src/frontend/laminar.cst) match the same text:

- `effectful_type` is `["" ...parts:**TypePart]`, a run of any parts. It is meant for a lens type with a `!`
  suffix, such as `~A!e`, but it also matches every type that `generic_type`, `dotted_type` and `lens_type` match.
  Only its action, `effected`, refuses a run that has no `!`.
- `TypePart` has the alternatives `args:TypeArgs`, `name:id` and `type:Type`. So the `(a)` in `Box(a)` is either
  arguments or a `tuple_type`, and `Box` is either a part's name or a whole type.

The strict parser takes the first alternative that matches, so it is not affected. The generated tree-sitter
grammar follows every reading at once, and picks between them with the scores in `laminarPriorities`
([`laminar-editor.ts`](../../../src/frontend/laminar-editor.ts)). It keeps only a few readings at a time, so it can
drop the right one before the scores are complete.

Three priorities exist only because of this: `Type#effectful_type` (-1000), `TypePart#type_identifier` (100) and
`Type#type_identifier` (-20). The last two depend on each other and on the position of the alternatives in
`TypePart`, so reordering that rule can break the editor grammar.

## Evidence

- `x :: (List(B(e))) => Int` was read with an `effectful_type` in place of the `generic_type`. `List<B<e>>` was
  not: angle brackets cannot be a tuple. The priorities now hide this.
- With `TypePart#type_identifier` alone, no value worked: 111 and up gave the failure above, 110 gave the wrong
  field name in `golden/types.txt` ("a lens type with an effect"), and 100 did so in a snippet.
- An edited tree can still differ from a fresh parse. With the current priorities it is 2 of 45,000 random edits
  (it was 7), with the same tokens. Both are in `examples/platforms/game-2d/platform/Driver.lm`: inserting `{` at
  411, and replacing one character at 850 with `{`. Whether these two come from the type rules is not established.

## What to do

1. Make `effectful_type` require its `!`: a run of parts, then an `effect_set`, then any `type_segment`s of a dotted
   effect name (`!G.E`). Take `effect_set` out of `TypePart`. If a repetition followed by fixed parts cannot be
   written in the CST notation, decide between extending the notation and listing the forms.
2. Let parentheses after a name be arguments only, so that `tuple_type` cannot follow a name inside a run of parts.
   A tuple is still needed at the start and after `/`, `~` and `=`.
3. Give a name in a run one reading, instead of both `name:id` and `type:Type`.
4. Remove the three priorities, and any set in `laminarConflicts` that is no longer needed.

`effected` and `partsType` in `laminar.cst` probably get simpler. A run without `!` would now fail to match instead
of reaching the fault in `effected`, so check that the diagnostics for malformed types are not worse.

After editing the grammar, run `bun run laminar-parser` and check in both generated files.

## Done when

- The three priorities are gone.
- The strict parser gives the same syntax trees as before over the corpus.
- These pass: `laminar-choices`, `laminar-parity`, `golden`, `queries` and `highlight-parity` in
  `parser-generator/editor/tree-sitter/`, `parser-generator/angle-types.test.ts`, and the type and diagnostic tests.
- The edit test in `laminar-parity.test.ts` has been measured again over 30 seeds. If no edit differs, it
  allows none.
