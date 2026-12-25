# A declarative UI library for today's Laminar

> **Research note, 2026-12-24, against `d03808b0`.** It revisits the study on the
> [`declarative-ui` branch](https://github.com/jaredly/laminar/tree/declarative-ui) (baseline `4d013e3`,
> 2026-11-29, about 1,060 commits earlier). Nothing here is implemented in the repository. The probes were
> throwaway programs; "checked" and "ran" below mean on the current compiler. The timings under
> "What in-place updates cost" were re-measured on 2026-12-25, after pointer lenses, and the TypeScript
> numbers and the conclusions drawn from them were updated to match.

**Recommendation: views whose handlers are in-place updates, `View(s)`, embedded in a parent through a
lens.** The old study favoured one owner for the state plus typed event messages. The single owner still
looks right, but the language has since gained what it takes to drop most of the message plumbing. The idea
type checks today, and a small version ran on the real `tea-ui` host.

**Performance on TypeScript was the main obstacle.** Before pointer lenses, updating a 1,000-item list in place
was about 30 times slower than rebuilding it on TypeScript, the backend a browser UI would use. On native it was
about 8 times faster. [Making lenses pointers](../plans/ts-pointer-lenses-plan.md) removed that gap: an in-place
update now costs about the same as a rebuild. The rollback copy is now the most expensive part of an in-place
update, on both backends (see [below](#what-in-place-updates-cost)).

## What the old study concluded

It compared Elm, React, Svelte, Solid, SwiftUI, Remix 3 and Bonsai, and prototyped five models:

| | Model | Closest to | Old verdict |
| --- | --- | --- | --- |
| A | Reducer, messages, immutable view | Elm | Reference semantics |
| B | State slots attached to component identity | React, SwiftUI | Possible, but hides an identity store |
| C | Mounted owner, handlers get a fresh lens | Remix 3 | Best for applications, combined with A |
| D | Tracked cells | Solid, Svelte | Must earn its complexity |
| E | Staged incremental graph | Bonsai | Must earn its complexity |

A working browser notebook used C+A. Its author's complaints were about the edges: a string protocol to the
host, hand-written JSON, copying the model to render it, and long constructor calls.

These conclusions still hold: keep mutable state in one explicit owner, give nodes stable keys, let the
owner (not an optional callback) hold cleanup, and measure before adding a dependency graph.

## What has changed in the language

| Then | Now | Effect on the design |
| --- | --- | --- |
| Rendering copied the model | `~A` is a read-only lens | `view :: (~Model)` borrows. Writing through it is rejected. |
| Purity could not be checked | Effect rows | `={![]}>` rejects a view or handler that performs I/O. |
| Handles could be forged | `type opaque` | Building a handle outside its module is `opaque-representation`. |
| A callback could build a graph node during recomputation | Platform-declared effects | If node creation needs `!Graph.Build` and callbacks are `![]`, that is `undeclared-effect`. This closes the hole the old graph probe recorded. |
| One file, no privacy | Modules and `impl` | The library can be a real library. |
| Terminal strings and JSON to the host | Platforms with contracts; TypeScript ABI 3 passes values by reference | `tea-ui` already runs model, message and view with no encoding. |

Still open from the old [language wishlist](https://github.com/jaredly/laminar/blob/declarative-ui/docs/plans/language-wishlist.md):

- `List` has no `map`, `filter` or `append`, and `String` has only `charList`. Every example rewrites them.
- [Cost accounting](../plans/allocation-counters-plan.md) has not started.
- `tea-ui` has no commands, subscriptions or cancellation.
- Its `Node` has five cases, with no keys, attributes or text input.

### The old code is easy to port

Models A to E and the notebook's logic pass all their language tests again (4, 3, 3, 3, 4 and 7) after small
edits: `~x` parameters that write become `mut ~x`, `charList` becomes `String.charList`, and function types
inside a nominal type state their effects. The notebook's host loop does not port, because `getInput` and
`print` are gone; a platform replaces it. The rejected callback adapter now checks once its callback
parameter is annotated, as in `invoke :: ((Int) ={![]}> Int, Int) ={![]}> Int`.

## The proposed model

A view is indexed by the state its handlers may change, not by a message type:

```laminar
type View(s) = [
    Text(String),
    Column(List(View(s))),
    Keyed(Int, View(s)),
    Button(String, (mut ~s) ={![]}> ()),
    Input(String, (mut ~s, String) ={![]}> ()),
]

alias Counter = {count: Int}

counter :: (~Counter, Int) ={![]}> View(Counter)
fn counter(~c, step) {
    View.Column([
        View.Text("Count: ${!c.count}"),
        View.Button("+", fn (mut ~c) {
            c.count := c.count + step
            ()
        }),
    ])
}
```

The handler does not capture the model, which Laminar forbids (`borrowed-capture`). It is reusable code that
receives a fresh lens when the event fires. It may capture shared values such as `step`.

### A child is embedded by a lens

`focus` turns a `View(child)` into a `View(parent)`, given a function from the parent to the child's place:

```text
focus :: (View(c), (mut ~p) ={![]}> mut ~c) ={![]}> View(p)

View.Column([
    focus(counter(~m.left, 1), fn (mut ~m) { ~m.left }),
    focus(counter(~m.right, 10), fn (mut ~m) { ~m.right }),
])
```

That is all the wiring there is. In Elm the parent also needs a message case, an `update` branch and an
`Html.map` for each child. This is where Laminar has something the other frameworks don't: a checked,
two-way path to a piece of state is an ordinary function.

A keyed row may have been deleted by the time its event arrives, so it needs a path that can fail.
`embed` covers that by lending the child to a callback, or doing nothing:

```text
embed :: (View(c), (mut ~p, (mut ~c) ={![]}> ()) ={![]}> ()) ={![]}> View(p)

embed(rowView(~row), fn (mut ~m, act) { updateRow(~m.rows, id, act) })
```

In the probe, a handler made before a reorder still edited the right row, and after a delete it did nothing.

### Compared with the other frameworks

- **Elm:** same single owner and pure view, without routing messages by hand.
- **React:** handlers never see a stale snapshot, because the state is passed in when they run. There are no
  hooks, but also no hidden local state: a component's state is a field its parent stores.
- **Redux:** a selector and its reducer become one lens.
- **Vue, Svelte, Solid:** plain assignment in handlers, without proxies or signals. The cost is that the view
  reruns after each event, as in Elm. Keyed diffing limits DOM work but not view work.

### Async work can be declared in the view

The old prototypes needed generation counters to ignore stale responses. If the view declares the requests
it wants, the current view already answers that question:

```text
Request(String, (mut ~s, String) ={![]}> ())   // key, and what to do with the result
```

The host starts requests that appear, cancels those that disappear, and delivers a result only if its key is
still in the view. In a probe with a simulated host, a late reply to `"s"` was dropped once the query was
`"so"`, with no counter in the model. No real request has been run this way. Retrying the same query, or
remounting, needs something extra in the key. One-shot actions such as "save" do not fit this shape and
probably still need commands.

## Reaching the host

On TypeScript the host receives the view as it is and calls its handlers directly. The by-reference interface
(ABI 3) has accepted function types since
[functions across the TypeScript boundary](../done/ts-boundary-functions-plan.md) landed:

```ts
const place = program.values.borrow(model);
handler(place);
model = program.values.finish(place);
```

This was tried on 2026-12-25 with a copy of `tea-ui` whose contract is only `init` and
`view :: (~Model) ={![]}> View(Model)`. Two embedded counters and a "swap" button ran correctly on the Node
host, in ordinary and optimized builds, and the host code used only the generated types.

The host loop is then: render the view, and on an event borrow the model, call the handler, finish the borrow
and ask for a new view. A handler from an older tree still works, because it receives the current model.

Two limits:

- **Programs that use tasks or channels** compile to generators on TypeScript, so their functions cannot be
  called this way yet.
- **C, Go and Wasm** have no equivalent. A native UI could send the host a number for each handler and run the
  pure `view` again to find it when an event arrives. That also ran on the `tea-ui` copy, but it costs an extra
  `view` per event, and a number is only valid for the tree it came from.

A smaller step also works now. Changing `tea-ui`'s contract to the following built and ran, and a rejected
message still left the model unchanged:

```text
update :: (mut ~Model, Msg) ={Ui.Error, ![]}> ()
view   :: (~Model) ={![]}> Node(Msg)
```

That guarantee is not free. A handler that throws halfway leaves the model half changed, so the driver has to
run it on a copy and keep the copy only on success.

## What in-place updates cost

One toggle in the middle of 1,000 items, optimized builds, on a 4-core Linux cloud container with Node 22.24.0,
Bun 1.4.5 and clang 18.1.3. These are quick runs to find large differences, not benchmarks.

Re-measured on 2026-12-25 with the compiler before pointer lenses (`e9340574`, "old") and after phase 6 of the
[plan](../plans/ts-pointer-lenses-plan.md) (`199b57a`, "now"). The programs behind the earlier table were throwaway
probes that were not kept, so every row here uses a rewritten program. The earlier figures are in
`git show f8e0902:docs/spikes/declarative-ui.md`.

The standalone programs, each with 1,000 items and 1,001 steps:

- **Rebuild** and **in place** are `rebuildMiddleSource` and `toggleMiddleSource` in `test/ts/pointer-lenses-programs.ts`.
- **Update and view, shared** rebuilds the list up to the middle, then counts the items that are on, through a shared parameter.
- **Update and view, borrowed** toggles the item in place, then counts through a read-only lens.
- **Copy** duplicates the list with `dup`, toggles the copy in place, counts it, and keeps the copy.

Every row prints the same result, 1. TypeScript is the optimized module, bundled to JavaScript with `bun build` and
run with Node. Native is the `laminar build --target native --optimize` binary, run with the result printed through
`Console.print`. The generated C is byte-identical before and after, so the native differences are run-to-run noise.
Each figure is a median of 5 fresh processes. Per step is the whole-process time divided by 1,001, so it includes
startup. An empty Node script took 36 ms. The zero-step program (1,000 items built, no steps) took 46 ms old and 42 ms
now, so every TypeScript row carries about 0.04 ms per step of startup.

| Per step, whole process | Native, old | Native, now | TypeScript, old | TypeScript, now |
| --- | ---: | ---: | ---: | ---: |
| Update only: rebuild the list | 19.7 µs | 20.2 µs | 0.078 ms | 0.080 ms |
| Update only: in place | 2.4 µs | 2.7 µs | 2.23 ms | 0.071 ms |
| Update and view: shared values | 39.1 µs | 50.3 µs | 0.102 ms | 0.105 ms |
| Update and view: in place, borrowed view | 4.4 µs | 4.5 µs | 6.23 ms | 0.130 ms |
| The same, updating a copy so it can roll back | 36.0 µs | 36.0 µs | 7.30 ms | 0.529 ms |

The same TypeScript runs, timed inside `main`, so without startup and loading the module:

| Per step, inside `main` | TypeScript, old | TypeScript, now |
| --- | ---: | ---: |
| Update only: rebuild the list | 0.044 ms | 0.046 ms |
| Update only: in place | 2.19 ms | 0.036 ms |
| Update and view: shared values | 0.067 ms | 0.069 ms |
| Update and view: in place, borrowed view | 6.18 ms | 0.093 ms |
| The same, updating a copy so it can roll back | 7.26 ms | 0.493 ms |

`platformStep` on the TypeScript host, with a 1,000-item model and 1,001 steps. The host is the `ts-node` driver of a
small test platform, optimized, and each step makes the host calls its row describes. The figure is the whole-process
time per step, a median of 5 fresh processes. The driver with no steps took 40.5 ms old and 39.6 ms now, so each row
carries about 0.04 ms of startup. These rows are rewritten too, so the earlier rows (1.1 to 11 ms) cannot be compared
with them.

| Variant | TypeScript, old | TypeScript, now |
| --- | ---: | ---: |
| Shipped `tea-ui` style: shared model in and out, shared `view` | 0.107 ms | 0.111 ms |
| In-place `update`, shared `view` | 2.67 ms | 0.143 ms |
| In-place `update`, borrowed `view`, with the rollback copy | 8.22 ms | 0.669 ms |
| The same, without the rollback copy | 7.52 ms | 0.177 ms |

The shipped row rebuilds the list up to the middle and passes the model in and out. The in-place rows lend the model
with `values.borrow`, toggle the item, and end the loan with `values.finish`. The copy row duplicates the model,
toggles the copy, puts it back whole, and counts it through a read-only lens.

- **Native: in place is still much cheaper than rebuilding.** An update took 2.7 µs in place, against 20 µs rebuilt.
  A borrowed view of the in-place list took 4.5 µs, against 39 to 50 µs for a rebuilt list with a shared view.
- **The rollback copy is now the most expensive part of an in-place update, on both backends.** On native it takes
  36 µs per step. That is most of the 39 to 50 µs a rebuild with a shared view costs, so most of the gain over
  rebuilding is lost. On TypeScript it takes about 0.5 ms per step: about five times the shared rebuild (0.105 ms)
  and four times the in-place borrowed view (0.130 ms). The platform rows agree: 0.67 ms with the copy and 0.18 ms
  without. The cause was not profiled.
- **On TypeScript an in-place update no longer costs more than a rebuild.** It took 2.23 ms before pointer lenses
  and 0.071 ms now, against 0.080 ms for the rebuild. Whole-process figures this small are close to the 0.04 ms
  startup, so the time inside `main` is the better guide. It shows the same order: 0.036 ms in place, against
  0.046 ms rebuilt.
- The earlier note gave 0.9 ms for 100 items. That was not re-measured, so it is not repeated here.
- **What this means for the design.** Handlers that update in place are cheap on both backends. The rollback copy
  is the expensive part, so a handler that cannot reject (see "Can a handler reject?" below) keeps the copy out of
  the loop.

## Choices to make

**Do we want messages?** This is the real decision. Handlers as functions remove plumbing, but messages can
be logged, replayed, sent over a network and named in tests. My recommendation is `View(s)` as the base. An
application that wants messages can still have them, with handlers of the form
`fn (mut ~m) { update(~m, Msg.Add) }`. The reverse is not possible. Tooling can log the action and
payload, though that is less readable than a message.

**Can a handler reject?** I suggest not at first (`={![]}>`, as above), which removes the rollback copy. That copy
cost about 0.5 ms per step on TypeScript in the measurements above, against 0.13 ms for the in-place update.
Validation errors can live in the model.

**Limits to design around**

- `view(~m, ~m.settings)` is `alias-conflict` even when both lenses are read-only, if `m` is mutable or
  itself a lens. Pass sibling fields, or a shared copy of the small part. Themes fit dependencies
  (`#theme`), which worked, but must be injected inside the root `view` because contract rows are closed.
- A `where` clause cannot name a method whose receiver is a lens (`invalid-where-clause`), so there is no
  generic "anything with a `view`". Pass the view function instead.

## Suggested next steps

1. ~~Make lenses pointers on TypeScript.~~ [Done](../plans/ts-pointer-lenses-plan.md). It helps any program that
   uses lenses, UI or not.
2. **Add list helpers** (simple): `map`, `filter`, `append`, and an "update the matching item" that lends a lens.
3. ~~Let functions cross the TypeScript boundary.~~ [Done](../done/ts-boundary-functions-plan.md).
4. **Build a `View(s)` platform next to `tea-ui`** (complex): keys, attributes, text input, `focus` and
   `embed`, with the host calling handlers directly. Leave out async and rejection.
5. **Port the notebook to it** (complex). Its old browser checks for focus, caret, composition and row
   identity are the acceptance test. None of them has been run against this design.
6. **Then try `Request`** with a real fetch, and decide what one-shot commands look like.

Step 1 has landed, so steps 2 to 5 can build on it. Signals or a staged graph should wait until step 5 shows a
real screen where rerunning the view is the bottleneck.
