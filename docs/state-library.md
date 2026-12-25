# State library

The state library, in [`lib/state/`](../lib/state), gives a Laminar program undo, redo, previews and
branching history, without compiler support. It has two modules:

- **`Seq`** is an ordered collection whose items have permanent ids. Edits name items by id, so an edit
  still means the same item after others move.
- **`History`** keeps commits, previews, undo, redo and jumps for any state whose `Edit` type applies
  itself.

The [todo example](../examples/state/main.lm) puts both together. The
[undo library plan](done/undo-library-plan.md) records how it was built, and the
[umkehr note](spikes/umkehr-state-library.md) explains where it is going. The playground does not offer
the todo example, because it imports `lib/`, which the playground cannot load.

Snippets in this guide are files under `examples/state/`, so their imports are relative to that folder,
as in `import ../../lib/state/History`.

## An edit applies itself

An edit is a value of an `Edit` type that you write. Applying it changes the state, and returns the edit
that undoes the change. The library needs one function from each edit type:

```text
apply :: (Edit, mut ~State) => Option(Edit)
```

Return `None` when there is nothing to change, and leave the state as it was. The inverse usually comes
from a swap: `field := value` stores the new value and returns the old one. The snippet below is
[`examples/state/Item.lm`](../examples/state/Item.lm) without its comments.

```laminar
// file: Item.lm
type Item = {title: String, done: Bool}

impl Item {
    type Edit = [Title(String), Done(Bool)]

    impl Edit {
        fn apply(edit: Edit, mut ~item: mut ~Item): Option(Edit) {
            match edit {
                Edit.Title(v) -> if v == "" { None } else { Some(Edit.Title(item.title := dup(v))) }
                Edit.Done(v) -> Some(Edit.Done(item.done := dup(v)))
            }
        }
    }
}
```

A state built from parts nests their edits. A `Seq` edit wraps the edit of one item, and a state edit wraps
the `Seq` edit. [`examples/state/State.lm`](../examples/state/State.lm) does this:

```laminar
// file: State.lm
import ../../lib/state/Seq
import ./Item

type State = {title: String, items: Seq(Int, Item)}

impl State {
    type Edit = [Title(String), Items(Seq.Edit(Int, Item, Item.Edit))]

    impl Edit {
        fn apply(edit: Edit, mut ~state: mut ~State): Option(Edit) {
            match edit {
                Edit.Title(v) -> Some(Edit.Title(state.title := dup(v)))
                Edit.Items(inner) -> match Seq.apply(inner, ~state.items) {
                    Some(back) -> Some(Edit.Items(back))
                    None -> None
                }
            }
        }
    }
}
```

## Seq

`Seq.apply` takes a `Seq.Edit(k, a, e)` and returns its inverse. `Insert(id, after, value)` puts an item
after `after`, where `None` means first. `Remove(id)` and `Move(id, after)` do what their names say, and
`At(id, edit)` applies an edit to one item. An id that is already present, or an id or `after` that is
missing, makes the edit `None`.

```laminar
// file: seq-demo.lm
import ../../lib/state/Seq
import ./Item

// Applies one edit, and returns the edit that undoes it.
fn change(edit: Seq.Edit(Int, Item, Item.Edit), mut ~seq: mut ~Seq(Int, Item)): Option(Seq.Edit(Int, Item, Item.Edit)) {
    Seq.apply(edit, ~seq)
}

fn count(rows: List((Int, Item))): Int {
    match rows {
        [] -> 0
        [_, ...rest] -> 1 + count(rest)
    }
}

fn main() {
    let mut seq = Seq.empty()
    change(Seq.Edit.Insert(1, None, Item.{title: "milk", done: false}), ~seq)
    let undo = change(Seq.Edit.Insert(2, Some(1), Item.{title: "bread", done: false}), ~seq)
    Console.print("items: ${count(Seq.rows(~seq))}")
    match undo {
        Some(inverse) -> {
            change(inverse, ~seq)
            ()
        }
        None -> ()
    }
    Console.print("items: ${count(Seq.rows(~seq))}")
}
```

```text
items: 2
items: 1
```

## History

`History.commit` applies a batch of edits as a new node, and makes it current. `undo` and `redo` move
through the tree, and `jump` goes to any node by its number. The root is node `0`, and each commit takes
the next number.

```laminar
// file: history-demo.lm
import ../../lib/state/History
import ./Item

fn status(~item: ~Item): String {
    if dup(~item.done) { "done" } else { "open" }
}

fn main() {
    let mut item = Item.{title: "milk", done: false}
    let mut history = History.empty()
    History.commit(~item, ~history, [Item.Edit.Done(true)])
    Console.print("after commit: ${status(~item)}, node ${History.current(~history)}")
    History.undo(~item, ~history)
    Console.print("after undo: ${status(~item)}, node ${History.current(~history)}")
    History.redo(~item, ~history)
    Console.print("after redo: ${status(~item)}, node ${History.current(~history)}")
}
```

```text
after commit: done, node 1
after undo: open, node 0
after redo: done, node 1
```

## A refused edit leaves the state unchanged

A batch skips the edits that are refused, and applies the rest as one node. A batch in which every edit is
refused adds no node, and `commit` returns `false`.

```laminar
// file: refused-demo.lm
import ../../lib/state/History
import ./Item

fn status(~item: ~Item): String {
    if dup(~item.done) { "done" } else { "open" }
}

fn main() {
    let mut item = Item.{title: "milk", done: false}
    let mut history = History.empty()
    // The empty title is refused and skipped; the done flag still applies.
    let committed = History.commit(~item, ~history, [Item.Edit.Title(""), Item.Edit.Done(true)])
    Console.print("committed ${committed}: ${status(~item)}, node ${History.current(~history)}")
    let refused = History.commit(~item, ~history, [Item.Edit.Title("")])
    Console.print("refused ${refused}: node ${History.current(~history)}")
}
```

```text
committed true: done, node 1
refused false: node 1
```

## Previews

A preview shows a change without adding a node. A new preview replaces the one before it, and every other
operation first undoes an active preview.

**One rule for callers:** an edit computed from the current value must be computed after `History.cancel`.
During a preview, the value is the previewed one, so an edit computed then starts from the wrong place.

```laminar
// file: preview-demo.lm
import ../../lib/state/History
import ./Item

fn status(~item: ~Item): String {
    if dup(~item.done) { "done" } else { "open" }
}

fn wrong() {
    let mut item = Item.{title: "milk", done: false}
    let mut history = History.empty()
    History.preview(~item, ~history, [Item.Edit.Done(true)])
    // Computed during the preview, so `done` is already true here.
    let next = not dup(~item.done)
    History.commit(~item, ~history, [Item.Edit.Done(next)])
    Console.print("wrong: ${status(~item)}, node ${History.current(~history)}")
}

fn right() {
    let mut item = Item.{title: "milk", done: false}
    let mut history = History.empty()
    History.preview(~item, ~history, [Item.Edit.Done(true)])
    History.cancel(~item, ~history)
    let next = not dup(~item.done)
    History.commit(~item, ~history, [Item.Edit.Done(next)])
    Console.print("right: ${status(~item)}, node ${History.current(~history)}")
}

fn main() {
    wrong()
    right()
}
```

```text
wrong: open, node 1
right: done, node 1
```

## Redo goes to the child visited last

After an undo, the branch you left stays in the history. `redo` goes to the child you visited last, which
is the branch you most recently committed or jumped to. `jump` reaches any node.

```laminar
// file: redo-demo.lm
import ../../lib/state/History
import ./Item

fn main() {
    let mut item = Item.{title: "milk", done: false}
    let mut history = History.empty()
    History.commit(~item, ~history, [Item.Edit.Done(true)])
    History.undo(~item, ~history)
    History.commit(~item, ~history, [Item.Edit.Title("oat milk")])
    History.undo(~item, ~history)
    History.redo(~item, ~history)
    Console.print("redo: ${dup(~item.title)}, node ${History.current(~history)}")
}
```

```text
redo: oat milk, node 2
```

## Keeping the files apart

Keep `Seq`'s source out of any file that also has an `apply` calling `Seq.apply`, as a state's `apply` does
in `State.lm`. Import `Seq` from its own file, as the examples do. This was checked by copying the whole of
`lib/state/Seq.lm` into one file, with `Item` and an `apply` that calls `Seq.apply`. It fails `check` with a `type-mismatch` at the
parameter of `Seq.apply`, even though the calls themselves are correct.

These combinations checked: `Seq`'s source with `Item`'s `apply` only; `Seq`'s source with a plain function
that calls `Seq.apply`; and `Seq`, `History` and `Item` together. The todo example keeps `Seq`, `History`,
`Item` and `State` in separate files, and it checks and runs.

## Limits

- **Lists.** `Seq` is a list of pairs, so an insert, remove or move copies the list. An edit to one item
  with `At` changes it in place. This suits lists a person edits; a faster structure can replace it later
  without changing the interface.
- **History grows.** Every commit adds a node, and nothing is discarded, so a long session keeps all its
  branches in memory.
- **Linear values are unsupported.** The modules copy values with `dup`, and a linear value cannot be
  copied. Keep the state and the items shared.
- **Hand-written edits.** Each state type writes its own `Edit` type and `apply`. This is tedious, and it
  is the evidence for a later `derive edit`.
- **Direct Wasm does not free memory during a run.** A long program can need more memory than the default
  limit of 256 pages (16 MiB). The limit is the `maxMemoryPages` option of the Wasm compiler, and the
  command-line tools do not set it. The randomized Wasm test raises it to 1024 pages.

## Tests

```sh
bun run laminar test lib/state/Seq.lm --type-errors strict
bun run laminar test lib/state/History.lm --type-errors strict
bun test ./test/state/
```

The `test` blocks inside the library modules run on the reference evaluator, and natively and in Go when
those backends are enabled. The randomized walk in `test/state/random.lm` checks the history on every
backend, and `test/state/example.test.ts` checks the todo example's output.
