# A declarative UI library for today's Laminar

> **Research note, 2026-12-24, against `d03808b0`.** It revisits the study on the
> [`declarative-ui` branch](https://github.com/jaredly/laminar/tree/declarative-ui) (baseline `4d013e3`,
> 2026-11-29, about 1,060 commits earlier). Nothing here is implemented in the repository. The probes were
> throwaway programs; "checked" and "ran" below mean on the compiler of the day.
>
> **Revised 2026-12-25 against `b588775`**, after [pointer lenses](../done/ts-pointer-lenses-plan.md) and
> [functions across the TypeScript boundary](../done/ts-boundary-functions-plan.md) landed. The proposed platform
> was rebuilt and run on that compiler, and the costs that were left were traced to their causes. New since the
> first version: [what a view costs](#what-a-view-costs) and
> [what the host boundary still gets in the way of](#where-the-host-boundary-is-limited-or-wasteful).

**Recommendation: views whose handlers are in-place updates, `View(s)`, embedded in a parent through a
lens.** The old study favoured one owner for the state plus typed event messages. The single owner still
looks right, but the language has since gained what it takes to drop most of the message plumbing. The idea
type checks today, and a small version ran on the real `tea-ui` host.

**Nothing in the compiler blocks a browser version now.** Two things did: a handler could not cross to the host,
and updating a 1,000-item list in place was about 30 times slower than rebuilding it on TypeScript. Both are
fixed. The platform described here builds and runs with ordinary generated types.

**Building the view is now the largest cost we measured**, not running the handler. For 1,000 rows on TypeScript a
handler takes about 0.03 ms and the view 0.5 ms or more. Embedding components with `focus` adds to that, because
each layer copies the child's whole view. Much of the time goes to bookkeeping the compiler could skip. The
rollback copy is similar: it takes about 0.5 ms, where a copy written for the model's type takes 0.04 ms.

**C is further behind.** Its boundary copies everything, cannot lend the model, and
[leaks memory on every entry](#c-leaks-on-every-entry-and-on-hosted-calls).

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
- [Cost accounting](../done/allocation-counters-plan.md) has not started.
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
    focus(counter(~m.left, 1), fn (mut ~m: mut ~Model) { ~m.left }),
    focus(counter(~m.right, 10), fn (mut ~m: mut ~Model) { ~m.right }),
])
```

The annotation is needed when `Model` is a nominal type, as a platform's required `Model` is. Without it `m` is
inferred as an open record with a `left` field, and the list of views is a `type-mismatch`.

That is all the wiring there is. In Elm the parent also needs a message case, an `update` branch and an
`Html.map` for each child. This is where Laminar has something the other frameworks don't: a checked,
two-way path to a piece of state is an ordinary function.

A keyed row may have been deleted by the time its event arrives, so it needs a path that can fail.
`embed` covers that by lending the child to a callback, or doing nothing:

```text
embed :: (View(c), (mut ~p, (mut ~c) ={![]}> ()) ={![]}> ()) ={![]}> View(p)

embed(rowView(~row), fn (mut ~m: mut ~Model, act) { updateRow(~m.rows, id, act) })
```

In the probe, a handler made before a reorder still edited the right row, and after a delete it did nothing.

### Or hand the path to the child

`focus` and `embed` must rebuild the child's whole view to wrap its handlers, so a node nested under four
components is copied four times. A component can instead take the path as an argument and build its handlers for
the root state directly:

```text
rowAt :: (~Row, (mut ~p, (mut ~Row) ={![]}> ()) ={![]}> ()) ={![]}> View(p)

rowAt(~row, fn (mut ~m: mut ~Model, act) { updateRow(~m.rows, id, act) })
```

This also ran. For one layer over 1,000 rows it took 1.3 to 1.7 ms, against 1.5 to 2.8 ms for `embed`, and more
layers should add only longer paths instead of more copies of the tree. The cost is a noisier signature for each
component. I would offer both: `focus` and `embed` for a few large components, and a path argument for rows and
other small, repeated ones.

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

This was run on 2026-12-25 with a platform whose contract is only `init` and
`view :: (~Model) ={![]}> View(Model)`. Two embedded counters and a "swap" button ran correctly on the Node
host, in ordinary and optimized builds, and the host code used only the generated types. The entries are:

```text
platformStart :: () ={![]}> mut Model
platformView  :: (mut ~Model) ={![]}> View(Model)
fn platformView(mut ~model) { view(~model) }
```

Both signatures matter, because handlers write into the model object itself:

- **`init` and `platformStart` return `mut Model`.** The host may lend only a value it owns.
- **`platformView` borrows the model.** It should be `~Model`, but the boundary rejects a read-only lens
  (`boundary/lens`), so the entry has to ask for a writable one and the host has to `borrow` and `finish` around a
  pure read. Passing a plain `Model` compiles, and is a trap: the view may keep parts of a shared model, for
  example in a handler's captures, and the next in-place update would change them.

The host loop is then: render the view, and on an event borrow the model, call the handler, finish the borrow
and ask for a new view. A handler from an older tree still works, because it receives the current model.

Two limits:

- **Programs that use tasks or channels** compile to generators on TypeScript, so their functions cannot be
  called this way yet.
- **C, Go and Wasm** have no equivalent: functions and data lenses are rejected there, and the model is copied in
  and out of every entry. A native UI could send the host a number for each handler and run the
  pure `view` again to find it when an event arrives. That also ran on the `tea-ui` copy, but it costs an extra
  `view` per event, and a number is only valid for the tree it came from.

A smaller step also works now. Changing `tea-ui`'s contract to the following built and ran, and a rejected
message still left the model unchanged:

```text
update :: (mut ~Model, Msg) ={Ui.Error, ![]}> ()
view   :: (~Model) ={![]}> Node(Msg)
```

That guarantee is not free. A handler that throws halfway leaves the model half changed, so the driver has to
run it on a copy and keep the copy only on success. [That copy](#why-the-rollback-copy-is-slow) is slower than it
needs to be.

## What in-place updates cost

One toggle in the middle of 1,000 items, optimized builds, on a 4-core Linux cloud container with Node 22.24.0,
Bun 1.4.5 and clang 18.1.3. These are quick runs to find large differences, not benchmarks.

Re-measured on 2026-12-25 with the compiler before pointer lenses (`e9340574`, "old") and after phase 6 of the
[plan](../done/ts-pointer-lenses-plan.md) (`199b57a`, "now"). The programs behind the earlier table were throwaway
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
- **The rollback copy is now the most expensive part of an in-place update, on both backends.** On native a step
  with the copy takes 36 µs, close to the 39 to 50 µs of a rebuild with a shared view, so most of the gain over
  rebuilding is lost. On TypeScript a step with the copy takes 0.53 ms: about five times the shared rebuild (0.105 ms)
  and four times the in-place borrowed view (0.130 ms). The platform rows agree: 0.67 ms with the copy and 0.18 ms
  without. The TypeScript cause is [below](#why-the-rollback-copy-is-slow).
- **On TypeScript an in-place update no longer costs more than a rebuild.** It took 2.23 ms before pointer lenses
  and 0.071 ms now, against 0.080 ms for the rebuild. Whole-process figures this small are close to the 0.04 ms
  startup, so the time inside `main` is the better guide. It shows the same order: 0.036 ms in place, against
  0.046 ms rebuilt.
- **What this means for the design.** Handlers that update in place are cheap on both backends. The rollback copy
  is the expensive part, so a handler that cannot reject (see "Can a handler reject?" below) keeps the copy out of
  the loop.

### Why the rollback copy is slow

On TypeScript `dup` calls one `copy` function for every type (`src/backends/ts/runtime.ts`). It finds out what each
value is at run time, and copies a record through `Object.entries` and `Object.fromEntries`. A copy written by
hand for this model's type, giving the same objects, is over ten times faster:

| Copy a model of 1,000 `{id, title, on}` rows | Per copy |
| --- | ---: |
| `dup`, as compiled | 0.42 to 0.73 ms |
| `structuredClone` | 0.62 to 0.99 ms |
| Written for the type | 0.03 to 0.04 ms |

The compiler knows the type at every `dup`, so it could emit that copy. It would help every program that uses `dup`,
and would make rollback cheap enough to stop driving the design.

## What a view costs

The same 1,000 rows, each a keyed column holding a text and a button. The platform is the proposed one, optimized,
on Node 22.24 in the same container. Each figure is the range of the medians of 2 to 7 processes, timed around the
entry, after warm-up. The machine was noisy, so read these as ratios.

| | As compiled | Without closure records |
| --- | ---: | ---: |
| View, buttons hold messages (no functions) | 0.19 to 0.26 ms | 0.24 to 0.27 ms |
| View, handlers written for the root model | 0.49 to 0.68 ms | 0.26 to 0.35 ms |
| View, one path argument per row (`rowAt`) | 1.3 to 1.7 ms | not measured |
| View, one `embed` per row | 1.5 to 2.8 ms | 0.71 to 0.86 ms |
| View, four `embed`s around the whole tree | 5.5 to 9.7 ms | 2.0 to 3.2 ms |
| Run one handler, on the middle row | 0.02 to 0.04 ms | 0.02 to 0.04 ms |

- **Creating a function costs more than it should.** Every closure gets a second wrapper function, a state record
  and an entry in a `WeakMap`. Debug builds use them to catch a second call to a `once` function. In a release build
  only `dup` reads them, to give a copied closure its own captures. The last column comes from editing the generated
  program so that release builds create the function and nothing else. Every handler tried still ran. That edit is not correct for every program: a closure that owns mutable captures still needs its
  record. A closure whose captures are all shared does not, and view handlers are of that kind.
- **Embedding is a full copy per layer**, as described [above](#or-hand-the-path-to-the-child).
- **Running a handler is cheap** in every variant. Most of its time is the walk to row 500.

DOM work was not measured. `tea-ui`'s browser host replaces every element after each message, so a real library
needs keyed diffing before these numbers matter to a user.

## Where the host boundary is limited or wasteful

Found while rebuilding the platform and reading the boundary emitters. The TypeScript items affect this design
directly. The C items matter for a native UI, and already affect `game-2d` and `sqlite-repl`.

### C leaks on every entry and on hosted calls

These are bugs, and they come first. Task: [free entry results and hosted-call arguments](../done/tasks/c-boundary-leaks.md).

- **An entry's result is not freed when the entry ends.** The generated entry copies the result out for the host and then drops its
  arguments, but not the result (`addBoundaryExport` in `src/backends/c/boundary-marshal.ts`). It stays allocated
  until the instance is destroyed, and so do the arguments below. That was harmless when a program ran one entry, and a comment in
  `test/boundary/c-recursive.test.ts` calls it intended. A `repeatable` platform calls an entry per frame or per
  request: an entry returning 1,000 rows leaked 73 KB per call.
- **An argument to a hosted operation is not freed either.** Hosted operations own their arguments, but the generated
  wrapper (`addHostWrapper`) does not release them. Passing a string built at run time leaked the whole string:
  1,120 bytes per call for 1 KB, 65,632 for 64 KB. Passing one string repeatedly does not add up, since only a
  reference count is lost.

Adding the missing release to the generated C brought growth to zero in both cases. That was a hand edit checked by
measuring the heap, not a compiler fix, and it was not run under a sanitizer.

### Work that could be skipped

| Where | What happens now | Measured | Instead |
| --- | --- | --- | --- |
| C, string to host | Checks UTF-8 again, allocates, copies, frees | 64 KB: 18 to 24 µs per call | Lend the program's own bytes for the call. 5 ns when tried by hand |
| C, any aggregate to host | One `malloc` per string, list and nested pointer, into an "arena" that is a linked list of separate blocks | Not separated out | A real bump arena; lend strings and `Vector(U8)` inside it |
| C, model held by the host | Copied and checked in both directions on every entry | 1,000 rows: 69 µs per entry that does nothing (38 µs with the leak fixed) | An opaque handle to the program's value, as TypeScript has with ABI 3 |
| `game-2d` driver | Copies `State` in, `dup`s it, `dup`s it again for `draw` and for `done`, copies it out | Not measured | Make `draw` and `done` take `~State`, which needs no compiler change, then hold the state by handle |
| TypeScript, `dup` | Copies are now emitted per type, with reflection for unknown shapes | The [per-type copy plan](../done/ts-per-type-copy-plan.md) records the copy-and-toggle and tea-ui measurements. The original reflective-copy experiment took 0.42 to 0.73 ms, against 0.04 ms without the copy | Closure bookkeeping remains a separate cost |
| TypeScript, closures | Bookkeeping needed only for debug builds and mutable captures | About half of a view's time | Skip it when every capture is shared |
| TypeScript, ABI 1 and 2 | Convert and check every compound value, both ways | [0.09 ms for a 1,000-item model, 0.44 ms for its view](../done/platform-retained-value-bindings-stage6.md) | Make ABI 3 the only TypeScript ABI. ABI 1 is still the default, and most example platforms use it |

The strings are the clearest waste: a Laminar string should already be valid UTF-8, and the host only borrows its
arguments for the call, so neither the check nor the copy should be needed. Without the check alone, 64 KB
took 1.5 µs.

### Signatures the boundary rejects

**Update, 2026-12-28:** C and Go have [ABI 3](../done/c-go-abi3-plan.md) now, which lends data as `mut ~T` and passes
functions, `Option` and tuples. `game-2d` uses it. What is said below about them holds for ABI 1 and 2, and for Wasm.

Tasks: [read-only lens parameters](../tasks/readonly-lens-parameters.md),
[functions in programs that use tasks](../done/tasks/functions-in-task-programs.md), and
[data lenses and functions on C, Go and Wasm](../done/tasks/native-boundary-lending.md).

- **A read-only lens (`~T`), on every backend.** The natural type of `view`, `draw` and `save`. On TypeScript it only
  needs `values.borrow` and the lens the program already uses, and it would let the host pass a model without giving
  up ownership.
- **Any data lens on C, Go and Wasm.** `(mut ~State)` is `boundary/lens`, so `step` cannot update a model that the
  host holds. A handle to the value would allow it.
- **Functions in a program that uses tasks or channels**, on TypeScript (`boundary/async-function`). The test looks at
  the whole program, so one timer anywhere stops a UI from having handlers. That will matter if `Request`
  is ever built out of Laminar tasks instead of host requests.
- **Functions on C, Go and Wasm.** The [callback plan](../done/boundary-function-values-plan.md) covers C and Go with
  tokens, a registry and call counts. TypeScript shipped without any of that by trusting the host. That plan should be
  reconsidered in the same light: a function pointer, its captures and a release call may be enough.
- **Tuples everywhere but ABI 3.** `Option(t)` now crosses on every profile as an ordinary nominal sum
  ([platform unions 07](../done/platform-unions-07-boundary-option.md)).
- **A handler that throws a checked error** (`boundary/function-throws`). This design doesn't need it, but another
  platform would have to wrap each handler to return its failure as data.

## Decided: a new view each time, and a tree diff

Decided 2026-12-25. After each event the library runs `view` again and the host compares the new tree with the
previous one. The alternative was to keep one owned tree and update it in place. Those writes would be cheap, but
something would have to know which nodes depend on the changed state: hand-written update code, or dependency
tracking as in Solid and Svelte. The host would also need a list of changes, because the old tree would be gone.

What follows for the platform:

- The host keeps the previous tree until it has compared it, so a view must not be changed after it is returned.
- Children match by key where they have one, and otherwise by position.
- Handlers are new functions each time and cannot be compared. The host should keep one listener per element and
  replace the handler it calls, without counting that as a change to the DOM.

## Choices to make

**Do we want messages?** This is the real decision. Handlers as functions remove plumbing, but messages can
be logged, replayed, sent over a network and named in tests. My recommendation is `View(s)` as the base. An
application that wants messages can still have them, with handlers of the form
`fn (mut ~m) { update(~m, Msg.Add) }`. The reverse is not possible. Tooling can log the action and
payload, though that is less readable than a message.

**Can a handler reject?** I suggest not at first (`={![]}>`, as above), which removes the rollback copy. With that
copy a step took 0.53 ms on TypeScript in the measurements above, against 0.13 ms without it. A copy emitted for the
type would close most of that gap, so this is a choice about simplicity, not one that performance forces.
Validation errors can live in the model.

**Limits to design around**

- `view(~m, ~m.settings)` is `alias-conflict` even when both lenses are read-only, if `m` is mutable or
  itself a lens. Pass sibling fields, or a shared copy of the small part. Themes fit dependencies
  (`#theme`), which worked, but must be injected inside the root `view` because contract rows are closed.
- A `where` clause cannot name a method whose receiver is a lens (`invalid-where-clause`), so there is no
  generic "anything with a `view`". Pass the view function instead.

## Suggested next steps

Done since the first version: [pointer lenses](../done/ts-pointer-lenses-plan.md) and
[functions across the TypeScript boundary](../done/ts-boundary-functions-plan.md).

For the UI library:

1. **[Accept `~T` parameters on ABI 3](../tasks/readonly-lens-parameters.md)** (probably simple). It settles the shape of the `view` entry, so do it before
   the platform.
2. **Add list helpers** (simple): `map`, `filter`, `append`, and an "update the matching item" that lends a lens.
3. **Build a `View(s)` platform next to `tea-ui`** (complex): keys, attributes, text input, `focus`, `embed` and
   path arguments, with keyed diffing and the host calling handlers directly. Leave out async and rejection.
4. **Skip closure records and emit a copy per type** on TypeScript (complex). Independent of the platform, and
   useful to other programs.
5. **Port the notebook to it** (complex). Its old browser checks for focus, caret, composition and row
   identity are the acceptance test. None of them has been run against this design.
6. **Then try `Request`** with a real fetch, and decide what one-shot commands look like.

For the host boundary, whether or not the UI goes ahead:

1. **[Fix the two C leaks](../done/tasks/c-boundary-leaks.md)** (simple), with a test that calls an entry many times and checks that the heap stays flat.
2. **Lend strings and bytes to C hosts** (simple) instead of checking and copying them.
3. **[Let a C host hold a value by handle](../done/tasks/native-boundary-lending.md)** (complex). This is the roadmap's "retained values" item for C. It removes
   the model copies and makes `mut ~State` possible.
4. **Move the remaining TypeScript adapters to ABI 3 and delete ABI 1 and 2 there** (simple, but long).

Signals or a staged graph should wait until the ported notebook shows a real screen where rerunning the view is the
bottleneck, and until the closure and copy costs above are gone.
