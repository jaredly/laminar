# Undo library

Status: complete (2026-12-24). All five phases are done. This is stage 1 of the
[umkehr-style state library note](../spikes/umkehr-state-library.md).

## Outcome

Two library modules, usable by any Laminar program, with no compiler changes:

- **`Seq(k, a)`**: an ordered collection whose items have permanent ids and are edited by id.
- **`History(e)`**: commit, preview, undo, redo and jump over a branching history, for any state type
  whose edits can apply themselves.

A todo example shows how an application writes its `Edit` types. A randomized test checks both
modules on the reference evaluator, native C, Go, TypeScript and direct Wasm.

**Out of scope:** `derive edit`, the `edit` expression, a UI platform, saving history, and CRDTs. Those
are later stages in the note. The experimental `js` target is also out, because it does not support
shared reads yet.

## Evidence

A working prototype, kept in `spikes/undo-library/` until phase 5 deleted it, was run with its randomized
test, `random.lm`, on five targets:

| Target | Result |
| --- | --- |
| Reference, native, Go, TypeScript | Pass, with the same node counts (`31 26`) |
| Direct Wasm | Stopped with trap 5, a compiler bug that phase 4 has fixed. It now passes with the same counts, but only with `--optimize` or a larger memory limit. |

I also broke the prototype in two ways: a wrong inverse for `Move`, and siblings lost on undo. The test
catches both. Phases 1 to 3 are therefore mostly porting and finishing, not design.

## Design decisions

1. **The code lives in `lib/state/`.** Laminar has no package mechanism, but a relative import such as
   `import ../../lib/state/Seq` works. `examples/` is wrong for it, because examples are illustrations
   and are listed in the playground.

2. **An edit applies itself and returns its inverse, or `None`.** The contract is one member:

   ```text
   apply :: (Edit, mut ~State) => Option(Edit)
   ```

   `None` means there was nothing to change, such as an item that no longer exists. **An `apply` that
   returns `None` must leave the state untouched.** This replaces the `Nothing` edit in the note's
   first prototype, which every type would have had to carry. A clause's bare `=>` also guarantees
   that `apply` cannot throw or perform effects.

3. **A batch skips edits that return `None`.** The rest still apply and undo together. If none apply,
   `commit` returns `false` and adds nothing to the history. The alternative, all or nothing, would
   make one stale id discard a user's whole action.

4. **Positions are ids, not indices.** `Insert` and `Move` say which item to go after, where `None` means
   first. So `Seq` has one way to refer to an item, which a CRDT layer can reuse.

5. **The caller supplies ids, of any comparable type `k`.** The library has no source of randomness,
   and a CRDT layer will want its own ids. Inserting an id that is present returns `None`.

6. **The history is a tree stored from the current node outwards** (a zipper). Undo and redo then need
   no search, and no map type, which Laminar lacks. Each edge holds one list of edits, always leading
   away from the current node. Crossing the edge replaces it with its inverse.

7. **Redo goes to the child visited last.** umkehr keeps a separate redo trail and clears it on a jump,
   so redo does nothing afterwards. Here the children are kept in order of last visit, which gives the
   same result after a plain undo and a useful one after a jump.

8. **A preview replaces the one before it.** umkehr's previews accumulate. Replacing suits dragging,
   where each event carries the complete value. Every other operation cancels the preview first.

9. **Both types are `opaque`.** This protects unique ids and the tree's structure. `Seq` derives
   equality. I checked that this works for generic types.

10. **Changes to a `Seq`'s structure copy its list.** Editing an item with `At` happens in place. This
    is simple, and fine for lists a person edits. A faster structure can replace it later without
    changing the interface.

## Interfaces

Phases should keep these shapes. Every operation on `History` that applies edits carries
`where [e.apply : (e, mut ~s) => Option(e)]`.

```text
type opaque Seq(k, a) := List((k, a))
Seq.Edit(k, a, e) := [Insert(k, Option(k), a), Remove(k), Move(k, Option(k)), At(k, e)]

Seq.empty    :: () => Seq(k, a)
Seq.fromRows :: (List((k, a))) => Option(Seq(k, a))       // None if an id repeats
Seq.rows     :: (~Seq(k, a)) => List((k, a))
Seq.apply    :: (Edit(k, a, e), mut ~Seq(k, a)) => Option(Edit(k, a, e))
                where [e.apply : (e, mut ~a) => Option(e)]
```

```text
type opaque History(e) := {
    here: Int, above: List(History.Crumb(e)), below: List(History.Branch(e)),
    shown: List(e), next: Int,
}
History.Branch(e) := {id: Int, down: List(e), below: List(Branch(e))}
History.Crumb(e)  := {id: Int, up: List(e), others: List(Branch(e))}

History.empty    :: () => History(e)
History.commit   :: (mut ~s, mut ~History(e), List(e)) => Bool     // false if nothing applied
History.preview  :: (mut ~s, mut ~History(e), List(e)) => ()
History.cancel   :: (mut ~s, mut ~History(e)) => ()
History.undo     :: (mut ~s, mut ~History(e)) => Bool              // false at the root
History.redo     :: (mut ~s, mut ~History(e)) => Bool              // false at a leaf
History.jump     :: (mut ~s, mut ~History(e), Int) => Bool         // false for an unknown node
History.current  :: (~History(e)) => Int
History.canUndo  :: (~History(e)) => Bool
History.canRedo  :: (~History(e)) => Bool
```

The root is node 0, and each commit takes the next number.

**One rule for callers:** an edit computed from the current value, such as "add one to the count", must
be computed after `cancel`. Otherwise it is based on the previewed value, which `commit` then undoes.
Document this on `preview` and `commit`.

### Things that cost time in the prototype

- Keep `Seq`'s source out of any file that also has an `apply` that calls `Seq.apply`. Such a file is
  rejected with a misleading `type-mismatch` at `Seq.apply`. Phase 5 found that the other combinations
  check, including `Seq` beside an item's `apply`, `History` beside either, and all three together. See
  [the guide](../state-library.md#keeping-the-files-apart).
- Give each recursive generic function a separate `::` signature. Inline annotations are not enough.
- In a type's backing, write nested types in full: `List(History.Crumb(e))`.
- A field and a member cannot share a name, so there can be no `undo` field beside `History.undo`.
- A `match` on an owned place empties it. Refill it in every arm, including `[]`.
- Test on TypeScript with small numbers. Default integers trap above 2^53, which rules out the usual
  random number constants.

## Phases

Phases 1 to 5 are done. Phases 1 to 3 went in order, and phase 5 needed phase 2.

### Phase 1: `Seq` (simple) — complete

Done in `lib/state/Seq.lm`, with its tests in the module. The separate-files limitation did not arise: the
test item type `Item` and its `apply` sit in the same file, so no `test/state/` fixture was needed. The
prototype's `apply` already left the sequence unchanged on `None`, so only the `Bump` test type and the
not-`!` fix in `distinct` were needed.

Port the prototype's `Seq.lm` to `lib/state/Seq.lm`. Make it opaque with `derive eq`, and add
`fromRows` and `rows`. Give public members `///` comments.

Put unit tests in the module itself. For each kind of edit, check the result, that applying the inverse
restores the original, and that applying *its* inverse redoes the change. Also cover:

- every case that returns `None`: an unknown id, an unknown `after`, a repeated id, moving an item after
  itself, and an inner edit that returns `None`; the sequence must be unchanged each time;
- removing and moving the first, middle and last item, including a move that changes nothing.

**Done when** `bun run laminar test lib/state/Seq.lm --type-errors strict` passes on `reference`, `native`
and `go`.

### Phase 2: `History` (simple) — complete

Done, with 18 tests in the module. The separate-files limitation did not arise for its small test state.

Port the prototype's `History.lm` to `lib/state/History.lm`. Make it opaque, keep its helpers
(`run`, `rise`, `descend`, `pick`, `holds`, `travel`) documented as internal, and add `current`,
`canUndo` and `canRedo`.

Test it with a tiny state defined in the test file, so that a failure points at `History` and not `Seq`:

- a batch undoes and redoes as one step, in the right order when two edits touch the same field;
- a batch with some skipped edits, and one where all are skipped;
- commit after undo keeps the old branch reachable by `jump`;
- redo after a jump goes to the child visited last;
- jump to the current node, an ancestor, a descendant, a cousin and an unknown id;
- each operation cancels an active preview, and a preview never changes the tree.

**Done when** these pass on `reference`, `native` and `go`.

### Phase 3: Randomized test on every backend (simple) — complete

Done: the fixture is `test/state/random.lm` with `Item.lm` and `State.lm`. `test/state/random.test.ts` runs
reference and TypeScript, and native and Go behind `executionEnabled`. `test/wasm/state-random.test.ts` runs Wasm
with its memory limit raised, and all four temporary changes make the reference fail.

Turn the prototype's `random.lm` into a fixture under `test/state/`, with a Bun test that runs it. The
property is: **whenever a node is current and nothing is previewed, the state equals what it was when
that node was created.** Keep `jump`'s result asserted. Without that, the test misses lost branches.

- Print the node counts, and require identical output from every backend.
- Follow the existing lanes: `reference` and TypeScript in the ordinary test, native and Go behind
  `executionEnabled` in `test/backend/backends.ts`. Put Wasm in `test/wasm/`, within
  the memory limit described in phase 4.
- Keep it at about 120 steps for each of two seeds. Reference and TypeScript took about 4 seconds each
  and native and Go about 20, including compilation, with three or four running at once.
- Confirm that the test fails with each of these temporary changes, and record it in the commit message:
  `Move` returning the wrong position, undo dropping sibling branches, `run` returning inverses in the
  wrong order, and `cancel` doing nothing.

**Done when** the test passes on `reference`, `ts`, `native` and `go`, and all four changes are caught.

### Phase 4: Fix the direct Wasm trap (complex) — complete

**Cause:** the test for a constructor pattern set its result local only when the tag matched, and never
cleared it. A looped self tail call keeps its locals from one pass to the next, so an arm that matched on
one pass was taken again on a later pass, whatever the value was.

In the prototype's `wasm-trap.lm`, `walk` looped through its `Some(expected)`
arm. On the first later pass where `saved` returned `None`, it took that arm again and copied the payload
of `None`, which is the unit value, as a `State`. Hence trap 5. No memory was overwritten, and neither
`jump` nor the `try` in `roll` was at fault. Where the wrong arm does not touch the payload, the same bug
gave a wrong answer with no trap.

The fix is in `condition` in `src/backends/wasm/lower.ts`. The other backends were not affected.
`test/wasm/tail-calls.test.ts` has regression tests that do not use this library.

**Still open:**

- ~~Phase 3's fixture must pass on Wasm.~~ Done: `test/wasm/state-random.test.ts` passes, with the memory limit
  raised to 1024 pages.
- `random.lm` prints `31 26` with `--optimize`. Without it, the two seeds together need about 17.8 MB,
  and Wasm stops with trap 1 at its default limit of 16 MiB, because it frees nothing during a run. Each
  seed fits alone. The Wasm test should run one seed at a time or set `maxMemoryPages`.
- A separate bug, not fixed here: when a self tail call loops on Wasm, the cleanups of the blocks around
  the call are skipped. A lens with a cleanup, held across such a call, never runs it. See `tailSelfCall`
  in the same file.

### Phase 5: Todo example and documentation (simple) — complete

- Add `examples/state/` with `Item.lm`, `State.lm` and a `main.lm` that imports from `lib/state/`. It plays
  a short scripted session on the default platform: add, rename, reorder, preview, undo, branch and
  jump, printing the list after each step. A clickable version belongs to stage 3 of the note.
- Check that the playground handles it. It has no module loader, so the example should either be hidden
  by `web/example-catalog.ts` or fail with a clear message. Update `test/web-examples.test.ts`.
- Add `docs/state-library.md`: how to write an `Edit` type, the rule about `None`, the rule about previews,
  and the separate-files limitation. Link it from the language guide's modules section.
- Extend the formatter test in `test/web-format.test.ts` to cover `lib/`, and give `lib/**/*.lm` an owner in
  `test/changed.ts`, so an edit there does not select the full suite.
- Delete `spikes/undo-library/`, and update the links to it. Phase 4's regression tests do not need it.

**Done when** a test checks the example's output, and `bun run typecheck` and `bun run format:check` pass.

Done: `examples/state/` holds `Item.lm`, `State.lm` and `main.lm`. `main.lm` prints the list after each of
twelve steps: two adds, a list rename, an item rename, a refused rename, a move, a preview and its cancel,
an edit computed after the cancel, an undo, a commit on a new branch, and a jump back. `test/state/example.test.ts`
pins its output on the reference evaluator and on TypeScript. Native, Go and direct Wasm printed the same
lines when run by hand. The playground cannot load the example, because it imports `lib/`. So
`web/example-catalog.ts` no longer offers an example that reaches a local module outside `examples/`, and
`test/web-examples.test.ts` checks that every picker example loads. The guide is
[`docs/state-library.md`](../state-library.md), linked from the language guide and the umkehr note.
`test/web-format.test.ts` covers `lib/`, and `test/changed.ts` gives `lib/`, the state fixtures and
`examples/state/` their owners. `test/state/modules.test.ts` runs the `test` blocks of `Seq.lm` and
`History.lm`, which no test ran before. `spikes/undo-library/` is deleted.

## Risks

- **Writing `Edit` types by hand is tedious.** That is expected, and the example will show how much. It is
  the evidence for deciding on `derive edit`.
- **The design may change once CRDTs use it.** Ids, `None` and the single `apply` were chosen with that in
  mind, but nothing here proves they are enough.
