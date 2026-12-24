# Language wishlist

Status: wishes informed by the declarative UI experiments, 2026-11-30.
Baseline: `4d013e3`, plus the example and browser-editor work in this worktree.
This is a prioritized design note, not an implementation plan or a list of
features proven impossible today. Desired APIs below are illustrative and have
not been parsed or typechecked.

**My first priorities are a typed embedding interface, practical text/collection
libraries, and reusable modules.** The editor strengthened my preference for
explicit component ownership and typed events. That model already works; most
of the friction was getting values across the host boundary, assembling views,
and explaining ownership at higher-order function boundaries.

Evidence comes from the [API experiments](../../examples/declarative-ui/README.md),
[working notebook](../../web/declarative-ui/README.md), and
[editor source](../../examples/declarative-ui/editor.lm). Passing programs matter
as much as rejected ones: ordinary reusable callbacks, mutable state handed to
handlers as fresh lenses, typed event unions, nominal view trees and keyed
incremental computations are already expressible.

## Order of preference

“Now” means a useful next slice. “Next” needs some infrastructure or a more
focused experiment. “Explore” means there is a plausible benefit but the
semantics or cost have not earned a commitment.

| Priority | Wish | Primary home | Concrete payoff |
| --- | --- | --- | --- |
| Now | Typed persistent host sessions | Embedding API and host ABI | Remove the editor's terminal-shaped event protocol and manual JSON bridge |
| Now | Text operations and buffered encoding | Standard library, selected primitives | Replace character-list plumbing and make long drafts practical |
| Now | Modules, privacy and module-local recursion | Existing module work | Extract the UI library and stop duplicating helpers |
| Now | Source-level performance accounting | Evaluator/compiler tooling | Separate copying, computation, encoding and DOM cost |
| Next | Callback ownership explanations and reusable signatures | Checker diagnostics and library conventions | Make generic adapters predictable without rediscovering mode rules |
| Next | Collections and targeted update helpers | Standard library | Make an editor's handlers mostly application logic |
| Next | Scoped tasks, cancellation and resource states | Library plus host contracts | Reuse the search lifecycle instead of rebuilding it for every app |
| Next | Unified scenario and rejection testing | CLI and test harness | Run the same interaction trace across runtimes and the DOM |
| Next | Typed view builders and event decoders | Library first; possible syntax later | Replace long attribute tuples and positional element calls |
| Explore | Cheaper inspection of owned state | Library/runtime first; possibly type system | Avoid unnecessary whole-model render snapshots |
| Explore | Stronger scope and graph-stage capabilities | Opaque APIs; possibly types/effects | Enforce guarantees beyond integer IDs and builder conventions |

## 1. A typed host/session boundary

The editor currently uses `getInput` to receive a sequence of string fields and
`print` to emit JSON. [The adapter](../../web/declarative-ui/runtime.ts) translates
between those fields and a TypeScript event union. Laminar separately implements
event decoding, integer parsing, string escaping and view encoding. This works
with existing APIs, but it makes a GUI look like an interactive terminal program.

I want a supported embedding surface with operations conceptually like:

```text
program = compile(source)
session = mount(program, entry, services)
session.dispatch(Event.Title(noteId, newTitle))
frame = session.flush()
session.dispose()
```

The spelling is secondary. The important contract is that one checked Laminar
instance owns its model across calls, the host passes typed event data, and the
program returns typed view/command data. Dispatch is serialized and external
effects start after the frame is committed. Borrowed lenses never escape into
JavaScript. Disposing a session revokes its event entry point.

This should begin as an **embedding API**, not a DOM builtin or a universal
reflection system. Start with closed exported schemas for scalars, strings,
records, lists and tagged unions. Generate codecs or validate an explicit codec
description on both sides. Report the exact field/tag path when decoding fails.
Define 64-bit `Int` representation explicitly; JavaScript numbers cannot preserve
every Laminar integer. Linear values, closures and lenses require separate handle
contracts and should not silently enter the ordinary data codec.

The existing [C host exports](../compiler.md#host-exports) are useful prior work:
opaque owned handles and disposal already exist there. The missing piece for this
application is a convenient persistent browser/session contract and a consistent
data boundary across the evaluator and compiled backends.

**A useful first result:** rewrite `EditorSession` without terminal tokens,
`readIds`, numeric string parsing or application-written JSON encoding. Keep the
same batching, Unicode, stale-result and disposal tests. A backend lacking an
interactive host capability should reject it explicitly, as the import registry
already does for other host operations.

## 2. Text primitives and an efficient encoder path

The notebook implements `blank`, word counting, numeric parsing, JSON escaping
and string joining itself. `charList` is useful and already exists, but allocating
a list of characters should not be the only convenient route to routine text
processing. The current [runtime import registry](../../src/runtime-imports.ts)
provides a good place to audit any genuinely primitive additions.

I would like a small text library with:

- Validated integer parsing with overflow detection and an explicit failure
  value, replacing the example's trusted decimal-field decoder.
- Joining, trimming, prefix/substring search and character iteration/folding.
- A builder or writer that appends strings/chars and produces a final string or
  byte buffer, avoiding a chain of interpolated intermediate strings.
- JSON string escaping and explicit composable codecs. A full `encode(anything)`
  facility can wait for a decision about derivation; an efficient escaped-string
  operation is independently useful.

The initial implementations can be ordinary library code. Primitives are justified
where they expose the runtime's existing string representation or eliminate an
otherwise unavoidable allocation pattern. Every primitive needs the same semantics
on the reference, C/Wasm and Go paths, with explicit capability limits where needed.

Names must state what is counted: bytes, Unicode scalar values, UTF-16 code units,
and grapheme clusters are different. I would avoid an unexplained `String.length`
while the browser and native representations differ. Likewise, trimming and search
need a documented whitespace/case policy. Locale-aware search can remain a host
service until there is a deliberate Unicode-library choice.

**Evidence, with limits:** the 4,000-character bridge test took about 3.7 seconds
before we stopped serializing the search catalog on every edit, and about 2 seconds
afterwards. Those were individual runs, not controlled benchmarks. They include
evaluation, snapshots and encoding, so they do not isolate a string primitive's
cost. They do show that optimizing only DOM updates misses a substantial expense.

**A useful first result:** replace the handwritten encoder and parser with library
operations, test control characters, emoji, empty input, malformed numbers and
overflow, and compare time/allocation across increasing draft sizes.

## 3. Deliver modules, opacity and module-local mutual recursion

The examples are standalone files. The browser notebook combines model code,
collection helpers, UI constructors, a serializer and its event loop because there
is no implemented module boundary to put them behind. The tree encoder also uses
one recursive forest function where mutually recursive node/children helpers would
be a natural decomposition.

There is already substantial design work here: [module-system options](../module-system-options.md)
and [nominal types/type modules](../nominal-types-and-type-modules.md). The latter
records decisions about `impl`, opaque types, module-local mutual recursion and
acyclic imports. This wish is to deliver a usable slice of that work, not reopen
the whole module design for the sake of a UI example. Those documents contain
historical statements too; their status sections and the current checker should
decide what is actually available.

I would split the notebook into `Notebook`, `Ui`, `Collections`, `Codec` and a
platform entry point. Only the entry point would start the event loop. Imported
libraries should not start an application merely because their file is loaded.

Privacy is especially valuable. A caller should be able to retain a `Cell`, task
or component handle without constructing arbitrary IDs or dismantling its owner.
Today the signal prototype's nominal wrappers distinguish types, but callers can
still construct their backing values. Opaque modules would let a library enforce
more of its contract without adding a new ownership category.

**A useful first result:** extract the real UI/codec code with no concatenation
prelude, keep each imported diagnostic attached to its own source file, distinguish
same-named types from different modules, and reject a forged handle outside its
defining module. Method-call syntax need not block file reuse.

## 4. Performance accounting at source boundaries

Before adding sophisticated reactive syntax, I want to know where this application
spends time. The editor's diagnostics already separate an event batch from its DOM
commit; the evaluator also has step tracing. Native sanitizers and allocation
checks already catch important correctness problems. These are starting points,
not missing features to reinvent.

The next useful layer is source-attributed accounting for:

- Explicit `dup` and copies introduced by plain reads/conversions, including
  estimated bytes and aggregate kinds.
- Handler execution, view evaluation, encoding, host decoding and DOM commit.
- Evaluator steps or function invocations by source definition.
- Retained model/view/closure memory and live resource counts after disposal.

A benchmark harness should record backend, build settings, workload and sizes,
warm up where relevant, and report distributions rather than one favorable run.
The notebook's existing 4,000-character test is a correctness test and should
remain one. A separate benchmark can compare 100, 1,000 and 4,000 characters,
different note counts, and snapshots with/without catalog generation.

**A useful first result:** explain an edit's cost with numbers before deciding
whether to change the string path, representation, snapshot strategy or dependency
graph. `heapsize` is currently documented as returning zero for the checked subset;
it is not sufficient allocation telemetry for these decisions.

## 5. Make higher-order ownership easier to author and explain

The [callback-result probe](../../examples/declarative-ui/fail/callback-result-mode.lm)
still rejects a generic `invoke` adapter because the inferred and written callback
result modes differ. Calling the unpacked callback directly works. In the notebook,
concrete `Model`/`Instance` and callback signatures also make the intended contract
clear enough for the checker.

This is not a request to add callback reuse or function conversions: both already
exist. The implemented [function ownership plan](function-ownership-plan.md) and
[current rules](../type-inference.md#ownership-in-function-types) explain the
distinction: known expected function types can convert in allowed directions,
while an undecided inferred parameter keeps exact modes. An unannotated adapter
may therefore require a different contract from the one its author intended.

I would like diagnostics that answer:

1. Which parameter/result position differs, including nested callback positions?
2. Which mode was written, which was inferred, and which use fixed the inference?
3. Would an explicit shared-result signature solve this case?
4. Would a conversion freeze data, copy it, or be rejected because the value is
   linear? A suggested fix should preserve that distinction.

An editor command showing a binding's inferred scheme and ownership requirements
would help more than another paragraph of compiler terminology. A command-line
equivalent would also make the API experiments easier to inspect. Ownership
polymorphism is worth exploring only after we have a small collection of adapter
patterns that genuinely need it.

A smaller diagnostic wish from writing the examples: `!flag` is a copy/lens-related
form, while boolean `not` already exists. A `plain-lens` error in that situation
could mention `not(flag)` when the expected/actual types make that intent likely.
I am not proposing that `!` acquire a second meaning.

**A useful first result:** teach the failing probe to explain the exact result-mode
inference and provide a checked annotation example beside it. The rejected form
can remain rejected if its contract is correctly explained.

## 6. Collections and focused mutation helpers

The editor handwrites append, reverse, lookup, filtering and recursive keyed
updates. Other examples duplicate variations of those helpers. The signal and
graph prototypes scan lists for every ID; this is a convenient experiment format,
not a desirable default library for larger applications.

I want documented list/vector operations plus maps and sets with explicit equality
and key semantics. In particular, a focused update helper should be able to find an
entry and lend it to ordinary reusable code for one synchronous call:

```text
// Desired library shape; sketch, not checked Laminar.
updateEntry(~notes, id, fn (~note) {
    note.title := dup(newTitle)
})
```

The callback receives fresh access rather than capturing `~notes`. Absence should
be explicit, for example an `Option`/boolean result. A helper that may skip its
callback must not accept a callback carrying mandatory cleanup obligations.
Replacement versus insertion, traversal order, and copying versus owned updates
need deliberate contracts rather than one ambiguous `map` overload.

**A useful first result:** the notebook's event handlers read mainly as edits to
notes, and collection tests cover empty/missing entries, key preservation, nested
borrows and backend agreement. Typed view conveniences can then build on these
operations instead of supplying their own collection implementation.

## 7. Reusable scoped tasks and resources

Search required a generation, cancellation, stale-completion checks, retained
previous results, a pending/error state and mount revocation. Laminar owns part of
that protocol and the TypeScript host owns the rest. It is easy for the next
application to get one of those pieces wrong.

I want a library resource abstraction whose owner is a mounted scope, with typed
success/failure events and an explicit policy for retaining old content. The host
should supply a task service, not access to arbitrary mutable application state.
Unmounting revokes completion entry points even if cancellation is ignored. A
retry gets a fresh generation, including when its query text is unchanged.

The cleanup belongs to the scope, not the optional callback. Existing typed errors,
needs, channels and owned lenses provide useful ingredients, but none should be
mistaken for a complete browser cancellation protocol. It is reasonable to keep
the first version as a host/library convention, with observable lifecycle tests,
before introducing a general effect system or `async` syntax.

**A useful first result:** express notebook search and per-note validation with the
same resource helper. Independent row and search lifetimes must have independent
generations. Removing/recreating the same logical row must not admit its old work.

## 8. One harness for state, hosts and the browser

There are currently language tests, TypeScript bridge tests and a browser test
page, plus an example runner with its own accepted/rejected file lists. All are
useful, but the author has to coordinate their setup and results manually.

I want a reusable scenario runner with a virtual clock, controllable host services,
batched events, explicit mount/unmount and assertions over typed frames. The same
trace should run against the reference session and supported compiled sessions;
the DOM adapter adds identity, focus, selection and listener assertions. Unsupported
capabilities should be reported distinctly from language/behavior failures.

The current [language test runner](../../src/test-runner.ts) deliberately supplies
end-of-input and empty key input, and its host options do not expose arbitrary
scripted sessions. The bridge tests therefore build their own scheduler and
deferred search service. Making this setup reusable would remove test plumbing
and timer-dependent waits.

Expected failures deserve the same attention. `test` and `rejects` blocks already
exist; the [testing design](../done/testing-plan.md) describes their scope. The
separate `fail/*.lm` programs here exercise whole-file declarations and contracts.
An official file-level fixture format could record stage, diagnostic code and
source span, and reject an accidental parser failure or a different earlier error.
That extends the harness without requiring another source-language test syntax.

**A useful first result:** one command reports all notebook state/bridge/browser
checks and the five expected rejections in a structured summary. Keep real-browser
IME checks separate from synthetic composition-event checks; they establish
different things.

## 9. Typed view builders, then small syntax helpers

`el(tag, key, attrs, events, children)` proves the representation works, but long
lists of string attributes and positional arguments make the UI harder to scan
than its behavior. The browser also maintains a tag/attribute/event allowlist;
an author should catch common mismatches before reaching that boundary.

My first wish is an ordinary typed library: constructors for text, inputs, buttons,
keyed lists and optional children; attribute helpers; and typed event decoders.
Capture only immutable IDs when adapting events:

```text
// Desired library shape; sketch, not checked Laminar.
let id = note.id
Ui.textInput(
    [Ui.label("Note title"), Ui.value(note.title)],
    fn (value) { Event.Title(id, value) }
)
```

The library must define ownership of decoder closures, how child message spaces
map into parent events, and how props stay current when a keyed element is reused.
Markup-like spelling does not answer those questions.

After extracting that library, I would consider named arguments for long
constructors, record-field punning, concise optional/spliced children, and a
trailing-block form for builders. Each should lower to existing calls/values,
preserve evaluation order and ownership, and produce diagnostics in the original
source. These are independent candidates, not a request to ship all four.
Associated functions/method notation should follow the existing module/type-module
design rather than introduce a separate UI name-resolution rule.

**A useful first result:** rewrite `editorView` and `rowView` with ordinary helpers
and compare readability, diagnostics and typechecking cost. Only persistent
awkwardness after that rewrite is evidence for new syntax. JSX is not a prerequisite.

## 10. Cheaper inspection without weakening exclusive ownership

`flush` currently duplicates the model before calling the view. Various prototypes
also copy stores, callback values, dependency lists and graphs. A copy is sometimes
the right boundary, but the source gives little help deciding which copies are
necessary and how much they cost.

I would first try smaller immutable projections and library functions that borrow
the owner synchronously, copy only selected data, then return ordinary values.
Representation optimizations may make some of those copies cheaper without
changing source semantics. These should precede a new read-only borrow category.

If they are insufficient, a nonescaping inspection callback is worth exploring.
It would need clear rules for returning views, retaining references, calling
effectful code and preventing updates during inspection. “Read-only” alone does
not establish that the owner cannot later mutate aliased storage. Laminar's current
exclusive-lens model should remain the starting invariant.

**A useful first result:** a measured reduction in copied data or frame time, with
tests proving that a later update cannot mutate an earlier published view. This
is research, not a claim that a safe zero-copy render API is already specified.

## 11. Scope identity and graph-stage enforcement

The slot/cell prototypes expose a genuine gap between a library convention and
a statically enforced guarantee. IDs can be forged, IDs from different owners can
be mixed, and reused identities can revive old handles unless the runtime carries
an incarnation. The graph prototype's linear builder prevents reusing its outer
construction token, but a runtime callback can still create an independent graph.
There is a passing test demonstrating that limit.

Opacity plus generation-checked handles is my preferred first implementation.
Branding handles by owner, or providing a generative scope parameter, may be useful
later. A typed `Cell(Int)` distinguishes its element type; it does not by
itself distinguish two owners. Likewise, an inferred needs row is not proof that
view/graph code has no other observable effects.

A stronger stage/purity capability should be pursued only if a second application
needs it. It must prevent construction at the wrong stage through helpers, not
merely prohibit capturing one particular borrowed variable. Precisely describe
whether the goal is outer-graph safety, no allocation during recomputation, or
render purity: those are different guarantees.

**A useful first result:** externally opaque handles, clear errors for stale/foreign
IDs, and tests for remove/reinsert and cross-owner use. Keep the independent-graph
allocation test as a record of what current types do permit.

## What I would preserve, and the next few slices

The successful ownership pattern is worth keeping: a mounted owner holds state,
events carry ordinary values, reusable code receives fresh lenses, and the scope
owns cleanup. Borrowed captures, shared mutable state-owning closures and a
language-wide reactive variable feature are not requirements established by this
editor. A general effect system may eventually help, but would be a much larger
commitment than the host/library improvements above.

I would start with three reviewable slices:

1. Specify the typed session boundary and implement one evaluator adapter with
   the existing notebook scenarios. Record its schema and lifecycle contract.
2. Extract reusable libraries through the module work; add the smallest text,
   codec and collection facilities needed to remove duplicated application code.
3. Add source-attributed cost measurements and rewrite the view with typed helpers.
   Use those results to choose between faster encoding/embedding, snapshot work,
   syntax conveniences and a genuinely useful incremental graph.

That order gives the language better evidence from a simpler application surface,
while retaining the ownership rules that already made the prototype workable.
