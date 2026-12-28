# An umkehr-style state library for Laminar

Status: research note and proposal (not an implementation plan)
Plan: [undo library](../done/undo-library-plan.md) covers stage 1
Date: 2026-12-24
Base: Laminar `main` at `d03808b`; [umkehr](https://github.com/jaredly/umkehr) at `dfd1e3c`

## Summary

**The undo half of umkehr fits Laminar unusually well, and most of it works today.** umkehr has to
read the old value before each write so that a patch can be inverted. Laminar's `:=` already returns
the old value. So an edit can be an ordinary union value, and applying it returns its own inverse:

```laminar
fn apply(edit: Edit, mut ~item: mut ~Item): Edit {
    match edit {
        Edit.Title(v) -> Edit.Title(item.title := dup(v))
        Edit.Done(v) -> Edit.Done(item.done := dup(v))
    }
}
```

A generic `History` with commit, undo, redo and preview is about 70 lines on top of that. It knows
nothing about the application's state type. I wrote it, and its test passes on the reference
evaluator, native C and Go ([appendix](#appendix-the-prototype)).

**The recommended design has one central piece: a typed `Edit` union for each state type.** Undo,
preview, change notification, persistence and CRDT updates all use it.

- **What hurts without compiler help** is writing the `Edit` types by hand and spelling an edit as
  nested constructors. Two additions fix that: [`derive edit`](#1-derive-edit) and an
  [`edit` expression](#2-an-edit-expression), which lets you write
  `edit s: State { s.items.at(id).title := "oat milk" }`.
- **CRDTs belong in a second layer** that decides which edits win and then applies the winners
  through the same `apply`. A small last-writer-wins prototype converges in all 720 delivery orders
  of six operations. A real version is mostly library work, but it needs some missing basics first:
  a map type, string ordering, and schemas for generic types.
- **Build the undo library first.** It is useful alone, and it tests the `Edit` design before CRDTs
  depend on it.

The experiments also found [one compiler bug and one checker limitation](#what-the-experiments-found).

## What umkehr is

umkehr is a set of TypeScript packages in layers. The ones that matter here:

| Layer | What it does |
| --- | --- |
| [`core`](https://github.com/jaredly/umkehr/blob/dfd1e3c1d32548dc709d6e60fab93eec1341f325/packages/core/src) | A proxy, `$`, that records a path: `$.items[0].title('x')` builds a *draft* patch. Realizing a draft reads the state and adds what is needed to invert it (`previous`, or the removed value). |
| [`core/history`](https://github.com/jaredly/umkehr/blob/dfd1e3c1d32548dc709d6e60fab93eec1341f325/packages/core/src/history/history.ts) | A tree of realized patches with a current tip. Undo, redo and jump apply or invert patches along the tree, and return the paths that changed. |
| [`react`](https://github.com/jaredly/umkehr/blob/dfd1e3c1d32548dc709d6e60fab93eec1341f325/packages/react/src/react.tsx) | `ctx.$.path(value)` dispatches; `useValue(ctx.$.path)` subscribes to a path. A *preview* update shows a value without recording it, for things like dragging a colour picker. |
| [`crdt`](https://github.com/jaredly/umkehr/blob/dfd1e3c1d32548dc709d6e60fab93eec1341f325/packages/crdt/src) | Turns the same patches into operations that merge: last writer wins per field, stable ids and fractional ordering for array items, and pending updates when a parent has not arrived. Undo is per user and is itself a new operation. |
| [`crdt` leaf plugins](https://github.com/jaredly/umkehr/blob/dfd1e3c1d32548dc709d6e60fab93eec1341f325/docs/crdt/plugins.md) | Let one field use its own merge rules. Rich text and block documents are built this way. |
| [`migration`](https://github.com/jaredly/umkehr/blob/dfd1e3c1d32548dc709d6e60fab93eec1341f325/packages/migration/src/index.ts) | Schema versions with fingerprints; migrates states, patches and CRDT updates. |

There is much more on top: block editor, presence, branches, servers, peer-to-peer transports. The
layers above are what a Laminar version should learn from.

The most valuable idea is that **one patch language serves every feature**. The most expensive part
is making that patch language typed. `core` needs about 300 lines of conditional types to describe
`$`, the patches still carry `value: unknown`, and the CRDT layer interprets a JSON Schema at run
time to recover what the types knew.

## How it maps to Laminar

| umkehr | Laminar |
| --- | --- |
| `$.title('x')`, a proxy call | An `Edit` value; later, `edit s: State { s.title := "x" }` |
| Path plus `unknown` value | Nested union cases, so the value's type is known at every path |
| Draft, then realized patch | Not needed: `apply` returns the inverse |
| Clone the ancestors of a change | Write in place through a `mut ~` lens |
| "Don't mutate the state" | `update` gets a read-only `~State`, so the checker enforces it |
| `$variant('circle')` | An ordinary union case |
| typia JSON Schema and validators | `derive schema` |
| `useValue(ctx.$.path)` | [Harder](#rendering): Laminar has no component model to subscribe |
| `genId`, `Date.now()` | Dependencies (`#clock()`), so tests are deterministic |

Laminar's lenses do not replace umkehr's paths by themselves. **A lens is access, not data.** It
cannot be stored, compared, sent over a network or put in a history. A library needs a value that
*describes* a place, and the nested `Edit` union is that value.

## The core design

### Edits are values

Each state type gets an `Edit` type with one case per field. If the field's type has its own `Edit`,
the case carries that; otherwise it carries the new value.

```laminar
// excerpt from the appendix
type State = {title: String, items: Seq(Item)}
impl State {
    type Edit = [Title(String), Items(Seq.Edit(Item, Item.Edit))]
    impl Edit {
        fn apply(edit: Edit, mut ~state: mut ~State): Edit {
            match edit {
                Edit.Title(v) -> Edit.Title(state.title := dup(v))
                Edit.Items(inner) -> Edit.Items(Seq.apply(inner, ~state.items))
            }
        }
    }
}
```

This has several good properties:

- **No invalid patches.** `Title(3)` does not type check. umkehr's `$` checks a value as you write the
  patch, but the patch itself holds `unknown`, so stored and received patches need a validator.
- **No existential types needed.** A list of umkehr patches mixes values of many types, which is why
  they are `unknown`. Here they are all `State.Edit`.
- **It serializes already.** `derive schema` supports recursive unions with payloads. I round-tripped
  a nested, hand-written `Edit` through `Schema.encode` and `decode`.
- **Generic code can use it today**, through a `where` clause:

```laminar
// excerpt from the appendix
undo :: (mut ~s, mut ~History(e)) => Bool where [e.apply : (e, mut ~s) => e]
```

The edit has to be the receiver. `where [s.apply : (mut ~s, e) => e]` is rejected, because a clause's
receiver must be passed plainly.

### Lists use stable ids, not indices

umkehr's plain patches address array items by index, and its CRDT layer translates each index into a
stable id. That gives two addressing schemes, and an index in a saved patch only means something
against the exact array it was made for.

**Use one scheme: a library type `Seq(a)`, an ordered collection where every item has an id.** Its
edits are `Insert`, `Remove`, `Move` and `At(id, itemEdit)`. The same edit then works for undo and for
CRDTs, and view code gets stable keys. A plain `List` or `Vector` field still works, but as a single
value that is replaced whole.

### History and preview

In the prototype, a history entry is a list of inverse edits, so edits committed together undo
together. Undoing an entry produces the inverses that redo it.

This extends to umkehr's branching history. Each edge of the tree stores one list of edits, and
crossing the edge replaces it with its inverse. umkehr stores both `value` and `previous` for each
replacement. The cost is that an entry only makes sense against the state next to it, so a history
browser that shows "changed A to B" must record more.

Preview needs no second copy of the state. Apply the edits and keep their inverses; to cancel, apply
those. My version replaces the previous preview each time, while umkehr's accumulates until the next
commit. Replacing suits dragging and scrubbing, where each event gives a complete value.

### The application loop

This fits the existing [`tea-ui`](../../examples/platforms/tea-ui/Readme.md) platform with one change.
`update` stops returning a new model and returns what should happen:

```laminar
// proposed contract
type Change(e) = [Commit(List(e)), Preview(List(e)), Cancel, Undo, Redo]

update :: (~State, Msg) ={Ui.Error, ![]}> Change(State.Edit)
view   :: (~State) ={![]}> Node(Msg)
```

Only the library writes to the state, so every change is recorded. For simple controls the message
can *be* the change: `Node(Change(State.Edit))` lets a checkbox hold its edit directly, with no `Msg`
case and no `update` arm. That matches the directness of `ctx.$.done(true)` in umkehr.

The host can hold one mutable store. With TypeScript [ABI 3](../platform-author-guide.md#ownership-and-borrows)
an entry can take `mut ~Store`. I changed a copy of the `retained-values` example to lend its state
through `values.borrow`, ran two entries against it, and got it back updated with `values.finish`.

### Rendering

This is the least settled part. umkehr's `useValue` re-renders one component when its path changes.
Laminar can compute the changed paths, since an edit *is* its path, but has nothing to attach a
subscription to. In order of effort:

1. **Render everything and diff the view.** This is what `tea-ui` does. Its Readme reports a frame
   for 1,000 items at about 0.57 ms on Apple silicon, so this is enough to start with.
2. **Skip unchanged subtrees.** On the TypeScript backend, a write through a lens rebuilds only the
   path it touches. I checked that an untouched field keeps its JavaScript identity. A host could
   therefore reuse the old view for state that is `===` to last time. This relies on the
   representation, so it needs to be made a promise first.
   **Update, 2026-12-25:** this no longer works for state updated in place. Since
   [lenses became pointers](../done/ts-pointer-lenses-plan.md), a write changes the object itself, so changed
   state is still `===` to last time.
3. **Named regions.** The application splits its view into regions and says which one each edit
   affects. This works on every backend, but adds work for the author.

A view tree can hold functions for the host to call later under ABI 3, on
[TypeScript](../platform-author-guide.md#functions) and on
[C and Go](../platform-author-guide.md#passing-values-by-reference-on-c-and-go-abi-3), but not on Wasm.

## Adding CRDTs

### Keep umkehr's semantics

They are well worked out, so I would copy them rather than design new ones:

- Each field is a last-writer-wins register, stamped with a hybrid logical clock: wall time, counter,
  actor.
- List items have permanent ids. Position is a separate register, so moving an item and editing it do
  not conflict.
- A deleted item leaves a tombstone that keeps its position.
- An update names the *incarnation* of each parent, meaning the stamp at which that object was
  created. An edit meant for a replaced object is then not applied to its replacement.
- An update whose parent has not arrived waits and is retried.
- Undo creates new operations, affects only your own commands, and is refused if someone has since
  changed the same place.

umkehr's [`proof.test.ts`](https://github.com/jaredly/umkehr/blob/dfd1e3c1d32548dc709d6e60fab93eec1341f325/packages/crdt/src/proof.test.ts) and convergence tests are a ready
source of cases to port.

### Decide winners separately from applying edits

The cleanest structure is a small kernel that knows stamps but not state types:

```text
local edit ── apply ──> state in place
     └── encode, add stamp and parent incarnations ──> network

network ──> kernel compares stamps in its metadata tree
     ├── loses: update metadata only
     ├── parent missing: hold as pending
     └── wins: decode to a State.Edit ── apply ──> state in place
```

- **State and metadata are separate.** The application's state is a plain typed value with no
  `Register(...)` wrappers. The metadata is one ordinary tree type for all applications.
- **There is one way to change state.** Local, remote, undo and preview edits all go through
  `apply`, so change notification works for all of them.
- **The wire format is mostly free.** An edit's derived schema encoding is already a path of case
  names ending in a value, and decoding validates untrusted input.

The alternative is a `derive crdt` that generates typed metadata for each type. It would be faster
and catch more mistakes, but it is much more compiler work, and the merge rules would live in a code
generator where they are hard to test. Start with the kernel and measure.

The kernel must translate positions. `Insert` in a local edit gives a place in the list, but the
network form needs an order key. The kernel keeps the keys and turns a winning insert back into a
position.

### What the prototype shows, and what it does not

The CRDT prototype has per-field registers, item insertion, tombstones, and pending changes. It
checks that six operations, including a duplicate and two conflicting renames, give the same document
in all 720 orders. It passes on the reference evaluator, native and Go.

It hard-codes one document type. It does **not** cover moves, nested objects, incarnations, real
clocks, undo, or the generic kernel above. The kernel is a proposal that has not been built.

### Merging can break rules the types do not express

Per-field merging keeps every field well typed, but not rules *between* fields. If one user changes
`start` and another changes `end`, the merge can have `end < start`. An `opaque` type normally
protects such rules, and here it would not. So **an opaque type should merge as a single value**
unless its own module defines an `Edit`. The author then decides which changes may merge separately.

This also replaces leaf plugins. A collaborative `Text` is a type whose module supplies its own
`Edit` and merge function. There is no registry to fill in, and forgetting the plugin is impossible.
The format version still has to be in the document, because peers can run different builds.

## Alternatives I would not lead with

- **Tracked lenses.** A computed lens can log each write, giving `title(~doc) := "b"` with history,
  and this works today. But tracking stops at the lens you wrote it for: borrow `items`, change one
  title inside, and the log says all of `items` was replaced. It also copies the focus whenever the
  lens opens. It is still a good way to track a single important field.
- **Compare before and after.** Let code change the state freely, then compute the difference. This
  is the easiest to use, but costs time proportional to the state, and cannot tell a move from a
  delete and an insert. That loses information CRDTs need. It could be an extra tool for imports.
- **First-class paths**, like Swift's key paths: a value of type `Path(State, String)`. These suit
  subscriptions, but a history needs a list of paths with different target types, which Laminar
  cannot express. The `Edit` union avoids the problem.

## Language and library proposals

In priority order. The first two make the library pleasant; the third is needed for CRDTs.

| | Proposal | Needed for | Size |
| --- | --- | --- | --- |
| 1 | `derive edit` | Removing boilerplate | Medium; follows `derive schema` |
| 2 | `edit` expression | Readable edits | Medium; new syntax, removed early |
| 3 | `Map`, string ordering, schemas for generic types | CRDTs and `Seq` persistence | Several small to medium pieces |
| 4 | Lens receivers in `where` clauses | Convenience | Small to medium |
| 5 | Lens mode polymorphism | One accessor for reading and writing | [Already proposed](../tasks/lens-mode-polymorphism.md) |

### 1. `derive edit`

```laminar
// proposed
type Item = {title: String, done: Bool}
impl Item {
    derive edit
    derive schema
}
```

This generates `Item.Edit` and its `apply`, as shown above. `derive schema` already generates ordinary
Laminar source that is checked like handwritten code, and this should work the same way. Platform
contracts would accept `type State derives edit`, as they accept `derives schema`.

Decisions to make:

- **Whole-value replacement.** Every `Edit` needs a `Replace(T)` case. A field named `replace` would
  collide with it, and the derive should reject that.
- **Unions.** An edit inside `Circle(...)` only makes sense while the value is a `Circle`. So `apply`
  should return `Option(Edit)`, with `None` meaning "nothing there to change". My prototype uses a
  `Nothing` edit instead, which every type would have to carry.
- **Linear fields** cannot be edited this way, because an inverse keeps a copy. Reject them.

### 2. An `edit` expression

Without this, one change to one item is `State.Edit.Items(At(1, Title("oat milk")))`. Proposed:

```laminar
// proposed
edit s: State {
    s.items.at(id).title := "oat milk"
    s.title := "food"
}
```

The result is a `List(State.Edit)`. Nothing is read or written: `s` stands for a place, not a value.
Each line becomes nested constructors, so later compiler phases see nothing new. When the expected
type is known, `edit s { ... }` is enough.

It should stay a small, restricted form:

- Only `:=` and a collection's own edit operations (`insert`, `remove`, `move`) are allowed.
- The right side is ordinary code from the surrounding scope. It cannot read `s`, since there is no
  value there. To use the current value, read the real state: `s.count := !state.count + 1`.
- It is an error if a type along the path has no `Edit`.

It looks like the direct update `state.items ... := ...`, which is the point: the same code shape
either does the change or describes it.

### 3. Library basics

- **A map.** Metadata is keyed by field name and item id, and `Seq` lookups are linear without one.
  Laminar has no map type today. An ordered map written in Laminar would do.
- **String ordering.** `"a" < "b"` is rejected, since ordering needs a number or a `Char`. Order keys
  and actor ids need it. It must be code-point order on every backend: replicas that disagree about
  order do not converge.
- **Schemas for generic types.** `derive schema` rejects a parameterized type, so `Seq(Item)` cannot
  be saved or sent. A `schema` member that takes the item's schema as an argument would solve it.

### 4. Lens receivers in `where`

Allow `where [s.apply : (mut ~s, e) => e]`. Edits work without it by making the edit the receiver, but
other generic code over mutable containers will want it.

## What the experiments found

**A compiler bug.** A computed lens fails to compile if its cleanup writes to a *field* of a borrowed
parameter. The types are fine, but `check` and every target I tried (reference, JS, native,
TypeScript and Wasm) stop with the internal error `Temporary cleanup dependency protection mismatch`:

```laminar
fn title(mut ~doc: mut ~{title: Int, n: Int}) ~{
    lens final <- 0
    doc.title := final
    ()
}
{
    let mut d = {title: 1, n: 0}
    title(~d) := 2
    Console.print("${d.title}")
}
```

Writing to a whole parameter (`x := final`) works. So does calling a helper from the cleanup, such as
`setTitle(~doc, final)`. The design above does not depend on this, but tracked lenses do.

**A checker limitation.** With `Seq`, `Item` and `State` in one file, the program is rejected with
"must be `List((Int, 'a))`, but it is `List((Int, Item))`". A call like `edit.apply(...)` on a type
variable counts as depending on *every* member named `apply` in the file
([`dependencies.ts`](../../src/frontend/dependencies.ts)). That joins them into one recursive group,
where nothing is polymorphic. Moving `Seq` and `History` to their own modules fixes it, so a library
is not affected, but someone defining a generic collection beside their types would be. Letting a
written signature break the cycle would help.

## Suggested stages

1. **Undo library.** `Seq` and `History` as modules, with handwritten `Edit` types and a todo example.
   Add the history tree and `Move`. *Done when* a random sequence of edits, undos and redos always
   returns to the expected states on every backend.
   Done: the modules are in `lib/state/`, the guide is [state-library.md](../state-library.md), and the
   todo example is in `examples/state/`.
2. **`derive edit`.** *Done when* the todo example has no handwritten `apply`.
3. **Store platform.** A `tea-ui` variant with `Change`, preview and one lent store. *Done when* a
   browser example supports undo and a drag preview.
4. **`edit` expression.** Worth deciding after stage 3, when there is real code to judge it on.
5. **Library basics** from proposal 3.
6. **CRDT kernel.** *Done when* ported umkehr cases converge under reordering, duplication and delay.
7. **Undo for shared documents, then collaborative text.** Text is a project in its own right.

Stages 1 to 4 make a complete library without CRDTs.

## Open questions

- **Should it exchange data with umkehr?** Sharing its wire format would let a Laminar client join an
  existing document. It would also fix the clock's string format, JSON-shaped values and the encoding
  of unions. I would port the semantics and not the format, unless this is a goal.
- **Where does history live?** If the host holds it with the state, both survive
  [hot reload](../hot-reload.md), and time travel while editing code becomes possible. But saved edits
  break when `State` changes shape. umkehr migrates patches as well as states; a first version could
  drop history when the schema changes.
- **Is `Seq` a library type or a builtin?** A library is better if generic schemas land. The `edit`
  expression would then need a public way to recognize a collection's operations.
- **How big does metadata get?** umkehr does not collect tombstones, and neither would this. That is
  fine for documents, but not for data that changes constantly.

## Appendix: the prototype

Four files, checked with `--type-errors strict`. To run them, copy each block to the named file.

```sh
bun run laminar test main.lm --type-errors strict
bun run laminar test crdt.lm --type-errors strict
```

<details>
<summary><code>History.lm</code>: undo, redo and preview for any state</summary>

```laminar
// file: History.lm
// Knows nothing about the state. An entry is a list of inverses, latest first, so several edits
// undo together. `shown` holds the inverses of edits that are on screen but not committed.
type History(e) = {past: List(List(e)), future: List(List(e)), shown: List(e)}

impl History {
    fn empty() { History.{past: [], future: [], shown: []} }

    // Apply in order. The inverses come out latest first, ready to be applied in that order.
    run :: (mut ~s, List(e), List(e)) => List(e) where [e.apply : (e, mut ~s) => e]
    fn run(mut ~state, edits, back) {
        match edits {
            [] -> back
            [edit, ...rest] -> {
                let inverse = edit.apply(~state)
                run(~state, rest, [inverse, ...back])
            }
        }
    }

    cancel :: (mut ~s, mut ~History(e)) => () where [e.apply : (e, mut ~s) => e]
    fn cancel(mut ~state, mut ~history) {
        let _ = run(~state, history.shown := [], [])
        ()
    }

    preview :: (mut ~s, mut ~History(e), List(e)) => () where [e.apply : (e, mut ~s) => e]
    fn preview(mut ~state, mut ~history, edits) {
        cancel(~state, ~history)
        history.shown := dup(run(~state, edits, []))
        ()
    }

    commit :: (mut ~s, mut ~History(e), List(e)) => () where [e.apply : (e, mut ~s) => e]
    fn commit(mut ~state, mut ~history, edits) {
        cancel(~state, ~history)
        let back = run(~state, edits, [])
        history.past := [dup(back), ...history.past]
        history.future := []
        ()
    }

    // Move the latest entry of one stack to the other, applying it on the way.
    shift :: (mut ~s, mut ~List(List(e)), mut ~List(List(e))) => Bool where [e.apply : (e, mut ~s) => e]
    fn shift(mut ~state, mut ~from, mut ~to) {
        match from {
            [] -> {
                from := []
                false
            }
            mut [entry, ...rest] -> {
                from := rest
                let inverse = run(~state, entry, [])
                to := [dup(inverse), ...to]
                true
            }
        }
    }

    undo :: (mut ~s, mut ~History(e)) => Bool where [e.apply : (e, mut ~s) => e]
    fn undo(mut ~state, mut ~history) {
        cancel(~state, ~history)
        shift(~state, ~history.past, ~history.future)
    }

    redo :: (mut ~s, mut ~History(e)) => Bool where [e.apply : (e, mut ~s) => e]
    fn redo(mut ~state, mut ~history) {
        cancel(~state, ~history)
        shift(~state, ~history.future, ~history.past)
    }
}
```

</details>

<details>
<summary><code>Seq.lm</code>: an ordered collection edited by id</summary>

```laminar
// file: Seq.lm
type Seq(a) = List((Int, a))
impl Seq {
    type Edit(a, e) = [Insert(Int, Int, a), Remove(Int), At(Int, e), Nothing]

    fn insertAt(rows: List((Int, a)), index: Int, row: (Int, a)): List((Int, a)) {
        match rows {
            [] -> [row]
            [first, ...rest] -> if index == 0 { [row, first, ...rest] } else {
                [first, ...insertAt(rest, index - 1, row)]
            }
        }
    }
    // The rows without `id`, and where its row was.
    fn take(rows: List((Int, a)), id: Int, index: Int): (List((Int, a)), Option((Int, a))) {
        match rows {
            [] -> ([], None)
            [(key, value), ...rest] -> if key == id { (rest, Some((index, value))) } else {
                let (others, found) = take(rest, id, index + 1)
                ([(key, value), ...others], found)
            }
        }
    }
    at :: (mut ~List((Int, a)), Int, e) => Option(e) where [e.apply : (e, mut ~a) => e]
    fn at(mut ~rows, id, edit) {
        match ~rows {
            [] -> None
            [(key, value), ...rest] -> if !key == id { Some(edit.apply(~value)) } else {
                at(~rest, id, edit)
            }
        }
    }
    apply :: (Edit(a, e), mut ~Seq(a)) => Edit(a, e) where [e.apply : (e, mut ~a) => e]
    fn apply(edit, mut ~seq) {
        match edit {
            Edit.Insert(index, id, value) -> {
                let Seq.(rows) = !seq
                seq := dup(Seq.(insertAt(rows, index, (id, value))))
                Edit.Remove(id)
            }
            Edit.Remove(id) -> {
                let Seq.(rows) = !seq
                let (others, found) = take(rows, id, 0)
                seq := dup(Seq.(others))
                match found {
                    Some((index, value)) -> Edit.Insert(index, id, value)
                    None -> Edit.Nothing
                }
            }
            Edit.At(id, inner) -> {
                let Seq.(rows) = ~seq
                match at(~rows, id, inner) {
                    Some(back) -> Edit.At(id, back)
                    None -> Edit.Nothing
                }
            }
            Edit.Nothing -> Edit.Nothing
        }
    }
}
```

</details>

<details>
<summary><code>main.lm</code>: an application state and its test</summary>

```laminar
// file: main.lm
import Seq
import History

type Item = {title: String, done: Bool}
impl Item {
    type Edit = [Set(Item), Title(String), Done(Bool)]
    impl Edit {
        fn apply(edit: Edit, mut ~item: mut ~Item): Edit {
            match edit {
                Edit.Set(v) -> Edit.Set(item := dup(v))
                Edit.Title(v) -> Edit.Title(item.title := dup(v))
                Edit.Done(v) -> Edit.Done(item.done := dup(v))
            }
        }
    }
}

type State = {title: String, items: Seq(Item)}
impl State {
    type Edit = [Title(String), Items(Seq.Edit(Item, Item.Edit))]
    impl Edit {
        fn apply(edit: Edit, mut ~state: mut ~State): Edit {
            match edit {
                Edit.Title(v) -> Edit.Title(state.title := dup(v))
                Edit.Items(inner) -> Edit.Items(Seq.apply(inner, ~state.items))
            }
        }
    }
}

test "commit, preview, undo and redo" {
    let milk = Item.{title: "milk", done: false}
    let first = State.{title: "list", items: Seq.([(1, milk)])}
    let mut state = dup(first)
    let mut history = History.empty()

    History.commit(~state, ~history, [State.Edit.Items(At(1, Title("oat milk"))), Title("food")])
    let second = !state
    History.commit(~state, ~history, [State.Edit.Items(Remove(1))])
    let third = !state

    History.preview(~state, ~history, [State.Edit.Title("f")])
    History.preview(~state, ~history, [State.Edit.Title("fo")])
    assertEqual(!state.title, "fo")

    assert(History.undo(~state, ~history))
    assertEqual(!state, second)
    assert(History.undo(~state, ~history))
    assertEqual(!state, first)
    assert(not History.undo(~state, ~history))
    assert(History.redo(~state, ~history))
    assert(History.redo(~state, ~history))
    assertEqual(!state, third)
}
```

</details>

<details>
<summary><code>crdt.lm</code>: a replicated list that converges in every delivery order</summary>

```laminar
// file: crdt.lm
// A replicated list of todo items: one last-writer-wins register per field, a tombstone per item.
type Stamp = {time: Int, actor: Int}
impl Stamp {
    fn newer(a: Stamp, b: Stamp): Bool {
        if a.time == b.time { a.actor > b.actor } else { a.time > b.time }
    }
}
type Reg(a) = {value: a, at: Stamp}
impl Reg {
    fn write(mut ~reg: mut ~Reg(a), value: a, at: Stamp): Bool {
        if Stamp.newer(at, !reg.at) {
            reg.value := dup(value)
            reg.at := dup(at)
            true
        } else { false }
    }
}
type Item = {id: Stamp, title: Reg(String), done: Reg(Bool), gone: Reg(Bool)}
type Change = [Title(String), Done(Bool), Gone(Bool)]
type Op = [
    Insert(Stamp, String),
    Change(Stamp, Change, Stamp),
]
type Doc = {items: List(Item), pending: List(Op)}

fn insert(items: List(Item), item: Item): List(Item) {
    match items {
        [] -> [item]
        [first, ...rest] -> {
            if first.id == item.id { items } else {
                if Stamp.newer(first.id, item.id) { [item, ...items] } else {
                    [first, ...insert(rest, item)]
                }
            }
        }
    }
}
fn change(mut ~items: mut ~List(Item), id: Stamp, edit: Change, at: Stamp): Bool {
    match ~items {
        [] -> false
        [item, ...rest] -> {
            if !item.id == id {
                let _ = match edit {
                    Change.Title(v) -> Reg.write(~item.title, v, at)
                    Change.Done(v) -> Reg.write(~item.done, v, at)
                    Change.Gone(v) -> Reg.write(~item.gone, v, at)
                }
                true
            } else { change(~rest, id, edit, at) }
        }
    }
}
fn receive(mut ~doc: mut ~Doc, op: Op): () {
    match op {
        Op.Insert(id, title) -> {
            let fresh = Item.{
                id: id,
                title: Reg.{value: title, at: id},
                done: Reg.{value: false, at: id},
                gone: Reg.{value: false, at: id},
            }
            let items = !doc.items
            doc.items := dup(insert(items, fresh))
            let waiting = doc.pending := []
            receiveAll(~doc, waiting)
        }
        Op.Change(id, edit, at) -> {
            if change(~doc.items, id, edit, at) { () } else {
                let waiting = !doc.pending
                doc.pending := dup([op, ...waiting])
                ()
            }
        }
    }
}
fn receiveAll(mut ~doc: mut ~Doc, ops: List(Op)): () {
    match ops {
        [] -> ()
        [op, ...rest] -> {
            receive(~doc, op)
            receiveAll(~doc, rest)
        }
    }
}
fn replay(ops: List(Op)): Doc {
    let mut doc = Doc.{items: [], pending: []}
    receiveAll(~doc, ops)
    doc
}
fn append(a: List(t), b: List(t)): List(t) {
    match a {
        [] -> b
        [x, ...rest] -> [x, ...append(rest, b)]
    }
}
// Every order of the operations.
fn converges(before: List(Op), left: List(Op), skipped: List(Op), expected: Doc): Int {
    match left {
        [] -> match skipped {
            [] -> { assertEqual(replay(before), expected)
             1 }
            _ -> 0
        }
        [op, ...rest] -> {
            let here = converges([op, ...before], append(skipped, rest), [], expected)
            let later = match rest { [] -> 0
             _ -> converges(before, rest, [op, ...skipped], expected) }
            here + later
        }
    }
}
fn at(time, actor) { Stamp.{time: time, actor: actor} }
test "all orders converge" {
    let ops = [
        Op.Insert(at(1, 1), "milk"),
        Op.Insert(at(1, 2), "eggs"),
        Op.Change(at(1, 1), Change.Title("oat milk"), at(2, 1)),
        Op.Change(at(1, 1), Change.Title("soy milk"), at(2, 2)),
        Op.Change(at(1, 2), Change.Gone(true), at(3, 1)),
        Op.Insert(at(1, 1), "milk"),
    ]
    assertEqual(converges([], ops, [], replay(ops)), 720)
}
```

</details>
