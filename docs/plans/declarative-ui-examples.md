# Worked declarative UI examples

These examples accompany [the model comparison](declarative-ui.md). They explore
the application code each model would require, before choosing a default API.

**All five models now have executable Laminar experiments.** See the
[implementation results and typechecking failures](../../examples/declarative-ui/README.md)
and run `bun examples/declarative-ui/check.ts` to reproduce them. B–E work as
libraries over explicit owners and callback arguments, without compiler changes.
The full fluent APIs below remain **design sketches**, rather than literal code
from the implementations. In particular, the graph experiment enforces a nominal
builder/graph boundary but does not prohibit constructing an independent graph
inside a runtime callback. The initial probes use data/string views. The
[browser notebook](../../web/declarative-ui/README.md) now adds a keyed DOM host and simulated asynchronous search.

Run the checked baseline from the repository root:

```sh
bun cli/laminar.ts run examples/declarative-ui.lm --target reference
bun cli/laminar.ts test examples/declarative-ui.lm
bun cli/laminar.ts test examples/declarative-ui.lm --target native
```

## The comparison application

Each model has a counter and an editable search-results panel. Rows have stable
integer IDs. Editing a row changes its draft; reordering does not move that draft
to another row. Replacing server records preserves drafts for IDs still present.
New searches show the old rows while pending. Only the latest request may commit.
Removing the panel cancels its work and makes queued actions harmless.

For this first comparison, removing a row from successful search results drops
its draft. Filtering that only hides a row would be a separate visibility operation;
retaining removed drafts would require a separate cache. This keeps retention
policy independent from keyed rendering. Per-row async validation is a later
extension, described below rather than hidden in the search helper.

The scenarios use these conceptual types:

```text
type Row = {id: Int, draft: String}
type Status := [Idle, Pending, Ready, Error(String)]
type Message := [Increment, Reset, Edit(Int, String), Query(String),
    Loaded(Int, List(Row)), Failed(Int, String), Reverse, Close]
```

In the sketches, `map`, `reverse` and `mergeDrafts` are ordinary pure list helpers.
`mergeDrafts(previous, incoming)` uses incoming order and IDs, replacing incoming
drafts with previous drafts where their IDs match. Duplicate IDs are rejected at
the renderer's keyed boundary; the executable reducer assumes valid incoming IDs
and does not yet implement that host check.

An async resource helper must do all of the following, regardless of spelling:

1. Increment a generation when its request key changes, even if the query later
   returns to an earlier value.
2. Request cancellation of previous work.
3. Keep previous rows and mark status pending.
4. Commit a result only if its generation and mount incarnation still match.
5. Stop work and revoke completion capabilities at disposal.

Cancellation alone does not implement step 4. Every helper below names this
contract rather than assuming that an aborted request cannot finish.

## A. Reducer and immutable view descriptions

The executable version defines nominal recursive `Node` values and a closed
message type. There are no event closures. A button carries a message; an input
carries a row ID from which a future host can construct `Edit(id, newValue)`.

This excerpt is actual checked Laminar from the example:

```text
fn update(message: Message, model: Model) {
    if model.mounted { match message {
        Increment -> ({...model, count = model.count + 1}, [])
        Reset -> ({...model, count = 0}, [])
        Edit(id, value) -> ({...model, rows = editRows(model.rows, id, value)}, [])
        Reverse -> ({...model, rows = reverseInto(model.rows, [])}, [])
        Query(value) -> {
            let generation = model.generation + 1
            ({...model, query = value, generation = generation, status = Status.Pending},
                [Command.CancelSearch, Fetch(generation, value)])
        }
        Loaded(generation, rows) -> {
            if generation == model.generation {
                ({...model, rows = mergeRows(model.rows, rows), status = Status.Ready}, [])
            } else { (model, []) }
        }
        Failed(generation, error) -> {
            if generation == model.generation {
                ({...model, status = Status.Error(error)}, [])
            } else { (model, []) }
        }
        Close -> ({...model, mounted = false, generation = model.generation + 1},
            [Command.CancelSearch])
    } } else { (model, []) }
}
```

The host loop would own the current model, call `update`, render `view(next)`,
commit the keyed diff, and interpret the returned commands. `CancelSearch` and
`Fetch` belong to this mounted instance. A remount gets a fresh dispatch identity;
an old completion cannot be sent to a new model whose generation starts at zero.
The executable scenario exercises one incarnation and simulates completions as
messages, so the cross-mount identity rule remains a host requirement.

The view is also data:

```text
fn rowViews(rows) {
    match rows {
        [] -> []
        [row, ...rest] -> [Node.Keyed(row.id, Input(row.draft, row.id)), ...rowViews(rest)]
    }
}

fn view(model: Model) {
    if model.mounted then Node.Group([
        Text("Count: ${model.count}"), Button("+", Message.Increment),
        Button("Reset", Message.Reset), Search(model.query),
        Text(statusText(model.status)), Group(rowViews(model.rows))
    ]) else Node.Group([])
}
```

`Search` and `Input` are deliberately specific node cases for this experiment.
A general library needs a typed event-description vocabulary and child-message
mapping; this small closed protocol does not pretend to solve either.

What runs: one reducer transition and a new view computation per message. What
survives: data explicitly carried into the next model. What is new: only a future
host renderer and command interpreter; the model, view and transition code already
typecheck under Laminar's dual mode. Plain-value copying is real and unoptimized.

## B. Identity-backed component state

Here render values are rebuilt, while state lives under a mounted component
identity. Named slots replace positional Hooks. The following is proposed API:

```text
fn counter(ctx) {
    let count = ctx.slot("count", 0)
    column([
        text("Count: ${ctx.read(count)}"),
        button("+", ctx.action(Add(count, 1))),
        button("Reset", ctx.action(Set(count, 0)))
    ])
}

fn editorRow(ctx, row, editTarget) {
    // Drafts are owned by the panel. The row's identity owns DOM/local effects.
    input(row.draft, ctx.inputAction(editTarget, Edit(row.id, EventText)))
}

fn searchPanel(ctx) {
    let model = ctx.slot("model", initialSearchModel())
    let actions = ctx.reducer(model, searchUpdate)
    let snapshot = ctx.read(model)

    // Repeated render declarations reconcile one task slot, not a new task each time.
    ctx.task("search", snapshot.generation,
        requestFor(snapshot), actions.completion(Loaded, Failed))

    column([
        input(snapshot.query, ctx.inputAction(actions, Query(EventText))),
        button("Reverse", ctx.action(actions, Reverse)),
        text(statusText(snapshot.status)),
        keyed(snapshot.rows, fn(row) { row.id }, fn(childCtx, row) {
            editorRow(childCtx, row, actions)
        })
    ])
}
```

`searchUpdate` is A's search reducer without the counter and `Close` arms. Here
`Query` increments the generation and sets pending state; the task slot interprets
the request after commit. `Loaded` merges drafts and `Failed` checks generation.
Task replacement aborts previous work; its completion adapter checks both task
generation and mount validity before dispatching.

`requestFor` returns no task at generation zero, so initial mounting does not
search. At later generations it describes that generation's query. Re-declaring
the same task key after `Loaded` does not restart it, including after completion;
another `Query` creates the next generation even if its text is unchanged.

`EventText` is a proposed typed event hole filled by the host, not a string
constant or captured JavaScript event. `Add` updates the current slot value when
the action arrives. It does not close over the number read during render.

Calling `counter` twice uses two child identities, even though both use the slot
name `"count"`. Reordering keyed rows moves identities rather than slots. The
panel owns drafts in this version so ordinary rerenders and row reconstruction
preserve them. Moving drafts into `childCtx.slot("draft", row.draft)` would change
the retention contract: incoming props would no longer overwrite state, and
unmounting a row would reset its draft.

What runs: the affected component's render function after a slot update, followed
by reconciliation and task changes. What is new: typed persistent slots, action
descriptions, component identity, a commit phase and reconciled task declarations.
The central risk is that a concise `slot` call hides a substantial identity store.

## C. Mounted instances and explicit invalidation

Setup happens once. Runtime-owned state is accessed only inside a dispatched
action or a synchronous render phase. This adapts Remix-style setup/render
separation without introducing a reusable closure that captures `~model`.

```text
fn mountCounter(mount) {
    let owner = mount.own(0)
    let increment = mount.action(owner, fn(~count, event) {
        count := !count + 1
        ()
    })
    let reset = mount.action(owner, fn(~count, event) {
        count := 0
        ()
    })

    mount.render(owner, fn(count) {
        column([text("Count: ${count}"),
            button("+", increment), button("Reset", reset)])
    })
}

fn mountSearch(mount) {
    let owner = mount.own(initialSearchModel())
    let actions = mount.reducer(owner, searchUpdate)
    mount.commands(actions, searchCommandInterpreter)

    mount.render(owner, fn(model) {
        column([
            input(model.query, actions.input(Query(EventText))),
            button("Reverse", actions.event(Reverse)),
            text(statusText(model.status)),
            keyed(model.rows, fn(row) { row.id }, fn(row) {
                input(row.draft, actions.input(Edit(row.id, EventText)))
            })
        ])
    })
}
```

An action queues an exclusive update and automatically marks its owner dirty.
External notifications can call `mount.invalidate(owner)` when no action changes
model data. Multiple actions in one host event settle before one render. This is
an explicit invalidation design even though the action entry point supplies the
common invalidation automatically: no read subscriptions are collected.

The action definitions above are reusable code stored by the runtime. Each
invocation receives a fresh, nonescaping exclusive lens; their reuse is a
**proposed host registration rule**, not an existing Laminar closure behavior.
Likewise, render receives an immutable snapshot, initially by copying. Neither
callback is allowed to retain a lens. `owner` is a revocable identifier, not an
alias to the model. The mount owns disposal even if a button is never clicked.

The search interpreter starts commands after the view commit, cancels old work,
and routes generation-tagged completions through `actions`. Dispose revokes that
dispatcher and cancels requests. As in A, generation checks live in the reducer.

What runs: an action, then the owning render function; an unrelated component
does not need to rerender. What is new: scoped owners, registered reusable code,
dirty scheduling and command lifetime management. This is the smallest stateful
host proposal, but snapshot copying and missing external invalidations remain costs.

## D. Owned cells and tracked bindings

The same counter can update one text binding. Setup constructs the bindings;
tracked computations execute again when a cell they read changes.

```text
fn mountCounter(scope) {
    let count = scope.cell(0)
    let increment = scope.action(Add(count, 1))
    let reset = scope.action(Set(count, 0))
    scope.mount(column([
        textBinding(scope.derive(fn(read) { "Count: ${read(count)}" })),
        button("+", increment), button("Reset", reset)
    ]))
}

fn mountSearch(scope) {
    let query = scope.cell({text: "", generation: 0})
    let rows = scope.cell(initialRows())
    let status = scope.cell(Status.Idle)
    let queryText = scope.derive(fn(read) { read(query).text })
    let requestKey = scope.derive(fn(read) {
        let value = read(query)
        if value.generation == 0 then None
        else Some((value.generation, value.text))
    })

    // A resource owns generation, abort and completion validity, not just a promise.
    scope.resource(requestKey, searchRequest, {
        pending: Batch([Set(status, Status.Pending)]),
        ready: MergeRowsAndSetReady(rows, status),
        failed: SetResourceError(status)
    })

    let edit = scope.rowEditAction(rows)
    scope.mount(column([
        inputBinding(queryText, scope.inputAction(ChangeQuery(query, EventText))),
        button("Reverse", scope.action(ReverseRows(rows))),
        textBinding(scope.derive(fn(read) { statusText(read(status)) })),
        keyedBinding(scope.derive(fn(read) { read(rows) }),
            fn(row) { row.id }, fn(rowScope, rowValue) {
                inputBinding(
                    rowScope.derive(fn(read) { read(rowValue).draft }),
                    edit.forKey(rowScope.key))
            })
    ]))
}
```

`MergeRowsAndSetReady` is a typed atomic action: merge drafts against the **current**
rows, set status ready, and publish once. Otherwise an edit made while a request
is pending could be lost to the request's captured snapshot. `rowValue` changes
when the record for the same key changes; its keyed scope is retained. Reversing
the list moves the DOM regions, and dropping a key disposes its bindings.

`ChangeQuery` atomically sets text and increments the query generation. The
resource treats `None` as disabled, so setup does not start a request, and keys
requests by generation as well as text. Repeating an identical query is therefore
still an event, even if the text cell's equality test would otherwise suppress it.

In this spelling, cell identifiers are copyable and revocable, but cell storage
has exactly one scope owner. `read` is supplied only while a derivation runs;
that derivation cannot mutate cells or schedule effects. An input sends an action
rather than retaining a lens or setter closure. No user cleanup obligation is
owned by the optional input event.

This sketch keeps rows in one cell to match A–C; editing one row still invalidates
the rows computation. A keyed cell table could avoid even that work, but would add
another state representation and lifetime policy. It should be measured as a
separate optimization rather than credited to this example automatically.

What runs: subscribed derivations and keyed reconciliation after affected cell
writes. What is new: a dependency collector, scope-owned cells, revocation,
transaction scheduling and a resource API. The syntax is pleasant only if users
can tell which expressions track reads and which are snapshots.

## E. A staged graph with reducer islands

Here dependencies are explicit graph edges rather than dynamically discovered
reads. The construction capability is available only while wiring the graph.
Runtime mapping functions cannot allocate new state machines or child graphs.

```text
fn counterGraph(graph) {
    let counter = graph.machine(0, fn(message, count) {
        match message {
            Increment -> count + 1
            Reset -> 0
        }
    })
    graph.map(counter.value, fn(count) {
        column([text("Count: ${count}"),
            button("+", counter.send(Increment)),
            button("Reset", counter.send(Reset))])
    })
}

fn searchGraph(graph) {
    let search = graph.machineWithCommands(initialSearchModel(), searchUpdate)
    graph.interpret(search.commands, searchCommandInterpreter, search.dispatch)
    let rows = graph.map(search.value, fn(model) { model.rows })

    let editors = graph.assoc(rows, fn(row) { row.id }, fn(childGraph, rowValue) {
        // Runs once per keyed graph instance. The map below runs on value changes.
        let key = childGraph.key
        childGraph.map(rowValue, fn(row) {
            input(row.draft, search.input(Edit(key, EventText)))
        })
    })

    let header = graph.map(search.value, fn(model) {
        column([
            input(model.query, search.input(Query(EventText))),
            button("Reverse", search.send(Reverse)),
            text(statusText(model.status))
        ])
    })
    graph.map2(header, editors, fn(headerView, editorViews) {
        column([headerView, column(editorViews)])
    })
}
```

`counter.send` and `search.input` form copyable action descriptions, not graph
construction. `graph.map` callbacks can capture those action IDs and plain
values, but cannot capture `graph` or `childGraph`. The proposed checker must
enforce that restriction; ordinary DI does not provide it today.

`assoc` constructs a graph once for each present key, updates its input value
when that row changes, and disposes the graph when the key disappears. Retaining
removed state would require an explicit cache combinator. The panel reducer
still owns drafts, making the retention policy match the other examples.

The command interpreter is a resource owned by the graph, with the same cancellation,
generation and revocation rules as C. Mapping the model to rows should suppress
propagation when rows are unchanged under a specified equality policy; without
that cutoff, every counter/query/status transition could rebuild row views.
Incrementality here depends on graph placement and equality, not just the word
`graph` in the API.

What runs: a reducer transition and graph nodes reached by changed dependencies.
What is new: changing-value types, graph construction stages, keyed subgraphs,
cutoff semantics and lifecycle-owned interpreters. This model exposes more
structure than D and asks the compiler to reject more stage mistakes.

## A trace that every implementation should explain

| Step | Required state | Required resource behavior |
| --- | --- | --- |
| Increment | Count becomes 1 | No search request |
| Edit row 20 to `my draft` | Only row 20's draft changes | No search request |
| Reverse rows | Row 20 and its draft move together | No remount solely due to order |
| Query `s` | Generation 1, pending; old rows visible | Start request 1 |
| Query `so` | Generation 2, pending; old rows visible | Cancel request 1, start request 2 |
| Request 1 succeeds or fails | No model change | Discard stale completion |
| Request 2 returns IDs 20, 10 | Ready; row 20 keeps `my draft` | Commit current completion |
| Remove panel | No mounted UI | Cancel work and revoke dispatch |
| Queued click or completion arrives | No state change | Discard revoked dispatch |

The checked reducer covers these state transitions in four language-level tests.
The other implementations add tests of slots, callbacks, tracking and graphs;
their narrower coverage and rejected API variants are recorded in the
[results](../../examples/declarative-ui/README.md). None verifies DOM reuse,
focus/selection or actual abort signals. A browser prototype would add those
checks over the same trace.

To extend this to **per-row validation**, each row needs a validation generation
separate from the search generation. An edit starts validation with
`(mount incarnation, row ID, row incarnation, validation generation, draft)`;
completion commits only if all still match. Removing and reinserting the same ID
must not allow an old validation to update its replacement. A uses explicit
commands and model fields; B uses a keyed task slot; C a row-owned command
interpreter; D a row resource; E a resource inside `assoc`. None should overload
the search generation to stand in for row lifetime.

## What the examples suggest

A makes lifetime and updates easiest to inspect, but application plumbing is
visible. C removes some plumbing while keeping the execution model coarse and
explicit. B introduces identity-backed storage as an ergonomic abstraction, and
must explain slot lifetime well. D makes small updates concise while adding
implicit dependency discovery. E makes dependencies and stages inspectable while
adding the most abstraction to ordinary application code.

The concrete examples favor trying A and C over one shared host protocol first.
D and E should earn their complexity by reducing work in the search/editor trace.
Their current sketches centralize rows, so they have not yet demonstrated a
per-field performance advantage. That is a useful limitation to expose before
choosing syntax or changing Laminar's ownership rules.
