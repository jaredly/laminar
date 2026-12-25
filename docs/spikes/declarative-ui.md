# A declarative UI library for today's Laminar

> **Research note, 2026-12-24, against `d03808b0`.** It revisits the study on the
> [`declarative-ui` branch](https://github.com/jaredly/laminar/tree/declarative-ui) (baseline `4d013e3`,
> 2026-11-29, about 1,060 commits earlier). Nothing here is implemented in the repository. The probes were
> throwaway programs; "checked" and "ran" below mean on the current compiler.

**Recommendation: views whose handlers are in-place updates, `View(s)`, embedded in a parent through a
lens.** The old study favoured one owner for the state plus typed event messages. The single owner still
looks right, but the language has since gained what it takes to drop most of the message plumbing. The idea
type checks today, and a small version ran on the real `tea-ui` host.

**The main obstacle is performance on TypeScript.** Updating a 1,000-item list in place is about 33 times
faster than rebuilding it on native, and about 33 times slower on TypeScript, the backend a browser UI
would use. Fix that before building the library on it.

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

type Counter = {count: Int}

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

The view holds functions, and the platform boundary currently rejects function types
(`boundary/function-field`). On TypeScript that is a policy check, not a technical limit. JavaScript can call
a handler directly:

```ts
const place = program.values.borrow(model);
handler(place);
model = program.values.finish(place);
```

This ran correctly in ordinary and optimized builds, on a copy of `tea-ui` with two embedded counters and a
"swap" button. To get past the check, the test hid the view inside a `type opaque`, which the by-reference
interface (ABI 3) carries without looking inside. The
[plan for functions across the TypeScript boundary](../plans/ts-boundary-functions-plan.md) removes the need
for that trick by admitting function types and generating proper TypeScript types for them.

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

One toggle in the middle of 1,000 items, optimized builds, on a 4-core Linux cloud container with Node 22.24.
These are quick runs to find large differences, not benchmarks.

Standalone programs, time per step (total run time divided by steps, so it includes startup):

| Per step | Native | TypeScript |
| --- | ---: | ---: |
| Update only: rebuild the list | 76 µs | 0.09 ms |
| Update only: in place | **2.3 µs** | **2.9 ms** |
| Update and view: shared values | 198 µs | 0.28 ms |
| Update and view: in place, borrowed view | 145 µs | 7.3 ms |
| The same, updating a copy so it can roll back | 253 µs | about 10 ms |

`platformStep` on the TypeScript host, median ranges over the runs:

| Variant | 1,000 items |
| --- | ---: |
| Shipped `tea-ui` style: shared model in and out | 1.1 to 1.7 ms |
| In-place `update`, shared `view` | 4.7 ms |
| In-place `update`, borrowed `view` | 10.3 to 11.0 ms |
| The same, without the rollback copy | 7.9 to 8.9 ms |

- **On native the design pays off for updates.** With a view included the gain is smaller, and the rollback
  copy more than cancels it.
- **On TypeScript both halves are slow.** The generated `toggle` creates lens objects and reads and writes
  through paths for every list cell. That is from reading the output, not a profile. Cost grew roughly in
  line with list length, so small screens are fine: 100 items took about 0.9 ms.

## Choices to make

**Do we want messages?** This is the real decision. Handlers as functions remove plumbing, but messages can
be logged, replayed, sent over a network and named in tests. My recommendation is `View(s)` as the base. An
application that wants messages can still have them, with handlers of the form
`fn (mut ~m) { update(~m, Msg.Add) }`. The reverse is not possible. Tooling can log the action and
payload, though that is less readable than a message.

**Can a handler reject?** I suggest not at first (`={![]}>`, as above), which removes the rollback copy.
Validation errors can live in the model.

**Limits to design around**

- `view(~m, ~m.settings)` is `alias-conflict` even when both lenses are read-only, if `m` is mutable or
  itself a lens. Pass sibling fields, or a shared copy of the small part. Themes fit dependencies
  (`#theme`), which worked, but must be injected inside the root `view` because contract rows are closed.
- A `where` clause cannot name a method whose receiver is a lens (`invalid-where-clause`), so there is no
  generic "anything with a `view`". Pass the view function instead.

## Suggested next steps

1. **Profile and fix borrowed list traversal on TypeScript** (complex). Use the toggle above as the test
   case, and aim for in-place to be no slower than rebuilding. It would help any program that uses lenses
   this way, UI or not.
2. **Add list helpers** (simple): `map`, `filter`, `append`, and an "update the matching item" that lends a lens.
3. **Let functions cross the TypeScript boundary**, following
   [the plan](../plans/ts-boundary-functions-plan.md).
4. **Build a `View(s)` platform next to `tea-ui`** (complex): keys, attributes, text input, `focus` and
   `embed`, with the host calling handlers directly. Leave out async and rejection.
5. **Port the notebook to it** (complex). Its old browser checks for focus, caret, composition and row
   identity are the acceptance test. None of them has been run against this design.
6. **Then try `Request`** with a real fetch, and decide what one-shot commands look like.

Steps 2 to 5 can start before step 1 lands, since small screens are fast enough. Signals or a staged graph
should wait until step 5 shows a real screen where rerunning the view is the bottleneck.
