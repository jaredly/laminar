# Exploring declarative UI models for Laminar

Status: exploratory design research, 2026-11-29. Repository baseline: `4d013e3`. This document concerns Jared's Laminar language, not the Scala.js UI library of the same name. Framework observations reflect the primary sources checked during this research; linked moving documentation and repository branches can change.

**Laminar should explore a small message-driven view model and an owned incremental model before committing to UI syntax.** Elm gives the clearest baseline for ownership and testing; Svelte, Solid and Bonsai show ways to localize recomputation; React and SwiftUI show how stateful composition depends on stable identity; Remix 3 offers explicit invalidation as a simpler alternative to automatic tracking. These are different answers to where state lives, when code runs, and who owns resources. A markup grammar cannot choose those answers. Laminar's exclusive mutable access and closure ownership make the differences particularly consequential: a persistent event handler cannot simply capture a borrowed model lens. The promising direction is a shared semantic foundation for typed events, keyed scopes and resource disposal, with multiple update models tested against the same examples.

All APIs and code sketches below are **proposed pseudocode**, not executable Laminar programs or descriptions of existing UI features. “Implemented” refers only to the inspected language/runtime baseline. No performance claims here come from benchmarks.

See the [worked examples](declarative-ui-examples.md) and
[executable API experiments for all five models](../../examples/declarative-ui/README.md),
with exact typechecking failures and reference/native execution results.

A [working browser notebook](../../web/declarative-ui/README.md) now exercises
mounted state ownership and typed events together. Its findings favor C+A for
application code: the main friction was library/host-boundary verbosity, and
keyed DOM reconciliation provided localized updates at this scale. View
computation still runs once per batch; a tracked graph has not yet earned its
added complexity in this editor.

The follow-up [Language wishlist](language-wishlist.md) prioritizes host interfaces,
libraries, harness improvements and possible syntax/type-system additions based
on these experiments.

## Laminar's ownership model narrows the design space

Laminar already has useful ingredients for declarative descriptions: immutable plain values, exclusive `mut` values and lenses, structural records and unions, row polymorphism, named dependencies, and checked exceptions. Records and unions can express props, messages and resource states without requiring a declaration for every variant. Recursive node descriptions would need a nominal recursive wrapper rather than a recursive structural alias. The current rules are documented in [type inference](../type-inference.md), [dual-mode ownership](../mut-and-linear.md) and the [frontend type representation](../../src/frontend/types.ts).

The important distinction is between a value and exclusive access to its storage. Plain values can be read repeatedly; `~model` gives exclusive access rather than a shared read-only reference. Freezing a mutable value and then recovering an independently mutable copy has costs. A renderer cannot retain an immutable alias to storage that an update later mutates. An initial immutable reducer model is straightforward; an optimized exclusive-update model must specify ownership transfer or a new scoped inspection facility. It should not silently assume Rust-like shared borrows that Laminar does not provide. See [plain-mode lowering](../../src/frontend/desugar-plain.ts) and [implemented dual-mode behavior](../done/dual-wishlist-plan.md).

Closures impose a second constraint. Borrowed lenses cannot escape in captures. Owned lenses can move into closures, but carry restoration/cleanup obligations. Ordinary plain closures can be copied and invoked repeatedly, including at direct local call sites in this checkout; stateful or resource-owning closures have stricter once/linear behavior. The [callback reuse probe](../../examples/declarative-ui/callback-reuse.lm) checks this, correcting older documentation that calls every local closure affine. **An event callback that might never fire cannot own a mandatory cleanup obligation.** A mount scope must own the resource and its disposer, while an optional click callback carries an event description, stable ID, or another explicitly defined capability. Reusable callback code receiving a fresh model lens is already expressible, as the [instance experiment](../../examples/declarative-ui/c-instances.lm) demonstrates; a closure owning shared mutable state has different restrictions. See [owned-lens implementation status](../owned-lenses.md), [function ownership rules](../type-inference.md) and [stateful closure tests](../../test/stateful-closures.test.ts).

Named dependencies are useful for themes, locale and immutable services, but do not supply shared mutable context. Dependency entries must be copyable; they cannot contain mutable lenses or once/linear closures. A closure's needs are supplied at its call site unless the creation-time value is explicitly captured. A persistent UI context must choose whether it reads current context or retains the context at mount. The [implemented DI design](../done/dependency-injection-plan.md) supersedes the older general-effects proposal for the current baseline. Checked exceptions and needs rows also do not prove render purity: host operations exist without a general resumable effect system. A restricted rendering API or a future purity check would be additional work.

At the inspected baseline, the browser playground is a React host for the typed evaluator. The new notebook experiment adds a separate DOM adapter over that evaluator. [The playground](../../web/App.tsx), [program hook](../../web/useProgram.ts) and [runtime-import registry](../../src/runtime-imports.ts) provide a place to prototype a host protocol. They do not establish a DOM capability or a generated JavaScript UI backend. The [compiler guide](../compiler.md) documents C, C-to-Wasm and Go integration constraints. Likewise, the [concurrency prototype](../concurrency.md) does not provide the cancellation and task-lifetime semantics a UI resource system needs.

The practical consequence is that UI experiments should begin with an inspectable view/event protocol and an interpreter adapter. A later C/Wasm host ABI can use handles, event payloads and explicit disposal. Browser integration and language semantics can then evolve without making JavaScript closure behavior the language's accidental specification.

## Seven frameworks expose different choices beneath the syntax

### Elm makes application transitions explicit

Elm's architecture separates `Model`, `view`, and `update`; the browser contract adds command descriptions and subscriptions. `Html msg` carries the message space, and `Html.map` lets a parent adapt child events. This makes event handling testable as data transformation and keeps host effects under runtime control. Elm's own structuring guidance favors models for meaningful application regions rather than a stateful component for every visual fragment. ([Architecture](https://guide.elm-lang.org/architecture/), [Browser contract](https://raw.githubusercontent.com/elm/browser/master/src/Browser.elm), [HTML interface](https://raw.githubusercontent.com/elm/html/master/src/Html.elm), [application structure](https://guide.elm-lang.org/webapps/structure.html).)

For Laminar, the strongest lesson is to put copyable event data at the boundary and give one update operation ownership of the model. Parent-owned child state naturally avoids escaping mutable lenses. The liability is composition overhead: the parent must store child state, route child messages and map effects. A child editor reused in several contexts needs an explicit embedding story. Elm's keyed nodes and lazy views are useful optimizations, but do not remove the need to measure tree allocation and diffing on Laminar's backends. ([Keyed nodes](https://guide.elm-lang.org/optimization/keyed), [lazy nodes](https://guide.elm-lang.org/optimization/lazy).)

### React makes stateful functions convenient through identity

React describes a render as a snapshot: a state setter schedules another render rather than mutating the old handler's captured snapshot. State belongs to an instance's position, component type and key. Rendering is required to be pure, while effects synchronize external systems after commit and clean up before replacement or unmount. Hooks impose a stable call arrangement; those positional restrictions are a consequence of React's API, not an essential property of declarative UI. ([Snapshots](https://react.dev/learn/state-as-a-snapshot), [identity](https://react.dev/learn/preserving-and-resetting-state), [purity](https://react.dev/reference/rules/components-and-hooks-must-be-pure), [Hooks](https://react.dev/reference/rules/rules-of-hooks), [effects](https://react.dev/reference/react/useEffect).)

Laminar can borrow reusable stateful components, explicit render/commit separation, and deliberate reset through keys without copying positional Hooks or hand-maintained dependency arrays. It must define what handlers observe after later renders and how state slots survive value reconstruction. Modern React also includes compiler memoization; treating its model as necessarily recomputing every descendant would be misleading. The relevant comparison is the semantic burden and measured work of a specific implementation. ([React Compiler](https://react.dev/learn/react-compiler/introduction).)

### Svelte makes reactivity a compiler-visible language feature

Svelte's runes give variable-like state, tracked derivations, and effects, with compiler-defined behavior. Runes are special syntax rather than first-class callable values. Reactive arrays and plain objects use proxies; a destructured value can become a snapshot. Derived computations track reads, while effects run after DOM updates, batch, and support teardown. Even in a compiled framework, dependency discovery can involve runtime reads rather than entirely static analysis. ([Runes](https://svelte.dev/docs/svelte/what-are-runes), [state](https://svelte.dev/docs/svelte/$state), [derived values](https://svelte.dev/docs/svelte/$derived), [effects](https://svelte.dev/docs/svelte/$effect).)

This suggests pleasant local syntax and direct DOM lowering for Laminar, but proxy-like shared mutable objects clash with its ownership baseline. A better adaptation would start with explicit reactive cells and make snapshot reads distinguishable from tracked reads. Compiler sugar could follow. Hiding those differences too early makes helper functions, destructuring and asynchronous reads hard to reason about.

### Solid separates component setup from reactive execution

Solid components execute setup once; reactive expressions subscribe where they are evaluated. Signals and memos expose the dependency graph, and ownership scopes govern effect cleanup. A prop read during setup can capture a snapshot instead of staying reactive. The retrieved documentation describes **Solid 2**, whose execution model differs from Solid 1, including staged writes and a tracked computation/untracked effect split. The durable inspiration is fine-grained ownership and dependency tracking, rather than a particular `createEffect` signature. ([Reactivity](https://docs.solidjs.com/concepts/reactivity/), [components and JSX](https://docs.solidjs.com/concepts/components-and-jsx/), [migration](https://docs.solidjs.com/migration/from-solid-1/).)

For Laminar, a setup scope could allocate cells, derive values and register disposal once, while small subscriptions update text or attributes. The cost is a runtime dependency graph, equality decisions and scheduling rules. Graph ownership must remain valid when effects are created after setup or branches disappear. A signal API cannot just be a shared mutable box with ordinary closure getters under a new name.

### SwiftUI separates temporary view values from persistent identity

SwiftUI's view values are ephemeral descriptions; structural or explicit identity controls state storage and lifetime. Observation narrows invalidation to model properties a body actually reads. Result builders demonstrate that a typed UI DSL can use ordinary language constructs without XML syntax. ([Identity and lifetime](https://developer.apple.com/videos/play/wwdc2021/10022/), [model observation](https://developer.apple.com/documentation/swiftui/managing-model-data-in-your-app.md), [result builders](https://developer.apple.com/videos/play/wwdc2021/10253/).)

The attractive Laminar model is an immutable view description with explicit identity-backed state and typed bindings. The danger is assuming a binding is merely `~model.field`: an escaping binding needs separately designed ownership and validity rules. There is also a compiler cost to elaborate generic builders. Current Apple documentation describes changes to `State` and builder representation in Xcode 27, including overload/typechecking issues; historical property-wrapper syntax is not the lasting lesson. ([Current builder compatibility note](https://developer.apple.com/documentation/technotes/tn3211-resolving-swiftui-source-incompatibilities-for-state-and-contentbuilder).)

### Remix 3 offers explicit invalidation and scoped browser work

The Remix 3 inspected here is the new independent component runtime, not Remix v2 or React Router. Official sources announce the stable 3.0 release, and the retrieved docs display v3.3.0; this is a documentation snapshot, not a claim about the newest package patch or ecosystem maturity. Components run setup once, return a render function, and explicitly request rendering through `handle.update()`. Element mixins attach behavior without adding component wrappers. ([Release announcement](https://remix.run/newsletter/47), [introduction](https://docs.remix.run/), [interactivity](https://docs.remix.run/interactivity/).)

Explicit invalidation gives Laminar a compelling middle ground: long-lived component state with a small scheduler, without dynamic read tracking. Forgotten invalidation is the obvious failure mode. More transferable than the JavaScript closure API is Remix's separation of component-, render-, element- and handler-scoped cancellation. Frames also show that server-owned HTML regions and client components can be separate layers. Neither routing nor streaming needs to determine the local state model. ([Rendering and tasks](https://docs.remix.run/rendering-ui/), [interactivity and cancellation](https://docs.remix.run/interactivity/), [Frames](https://docs.remix.run/streaming-ui-with-frames/).)

### Bonsai makes incrementality a compositional computation model

Bonsai's value is not primarily markup: it composes incremental computations and state machines, then produces HTML at the edge. Its current supported interface is **Cont**; treating the historical `Value.t`/`Computation.t` split as its only present API would be inaccurate. Changing values, applicative derivations, keyed computations, action injection and lifecycle hooks are explicit. A local graph witness separates construction from execution and cannot escape into runtime computation. Jane Street explains why the earlier interfaces made some stage errors difficult to diagnose. ([Public interface](https://raw.githubusercontent.com/janestreet/bonsai/master/src/bonsai.mli), [Cont interface](https://raw.githubusercontent.com/janestreet/bonsai/master/src/cont.mli), [overview](https://github.com/janestreet/bonsai_web/blob/master/README.md), [phase separation](https://blog.janestreet.com/icfp-2024-index/).)

This is especially relevant to Laminar: a construction capability could prevent graph allocation during recomputation, while reducer islands own mutable state. It is also a larger commitment than a view library, involving changing-value types, stage restrictions and graph inspection tools. Bonsai's `scope_model` example retains keyed state across switches; that is a useful explicit policy, not evidence that every keyed operation retains removed state. ([Quick start](https://github.com/janestreet/bonsai_web/blob/master/docs/quick_start.md).)

## Five candidate models deserve comparable prototypes

The candidates below share a view vocabulary: typed elements, text, attributes, events, keyed children and opaque foreign-widget regions. They differ in state and execution. VDOM versus direct DOM is a separate axis: a signal graph can produce VDOM, and a compiler can specialize a pure view without changing its public state model.

### A. Immutable views and reducer-owned models

The smallest model is an Elm-shaped application whose view returns `Node(Message)` and whose update returns a new model plus command descriptions. A conceptual counter is:

```text
// Proposed API; pseudocode, not existing Laminar syntax.
Message = Increment | Reset
view(model) = button(onClick = Increment, text(model.count))
update(Increment, model) = ({ ...model, count = model.count + 1 }, NoCommands)
update(Reset, model) = ({ ...model, count = 0 }, NoCommands)
```

The event stores message data rather than a lens into `model`. The runtime serializes transitions, renders the next immutable model and commits the diff. An initial implementation should keep this ownership story literal. An alternative update accepting exclusive model ownership is worth measuring later, with a specified handoff between mutable update and immutable render.

For reusable children, `Node(childMessage)` can map into `Node(parentMessage)`. State remains in an explicit parent model or separately mounted reducer island. Errors and pending work are variants; effects are command values interpreted by the host. This yields deterministic transition tests, useful event logs and straightforward snapshot inspection. The price is tree allocation, broad view evaluation and message plumbing. It is the strongest reference semantics even if another model becomes the ergonomic default.

### B. Identity-backed stateful view descriptions

A component is a function of props and a mounted identity. State slots live in the identity store, not in the temporary call activation. The counter reads `state("count", 0)` and returns a button with a `Set` or `Increment` event targeting that slot. The state reference is a proposed runtime handle, never a borrowed model lens.

An explicit slot name or compiler-generated lexical site is more compatible with conditions and loops than an implicit positional Hook index. Instances still need keys: a lexical site alone cannot distinguish list rows or recursive calls. The runtime owns typed state storage, mount/reset rules, handler routing and commit effects. A specialized view representation can retain static types internally, but public boundaries should avoid enormous inferred generic types and fragile overload searches.

This combines React's composability with SwiftUI's value/identity distinction. Its failure modes are state moving to the wrong instance, surprising resets, and stale snapshot handlers. Diagnostics must show the scope path and key that own each slot. It also requires substantially more runtime support than candidate A.

### C. Owned components with explicit invalidation

A mounted component owns a model and exposes typed actions. Setup registers a render operation and cleanup; an event action mutates owned state and marks the instance dirty. A conceptual counter action is `Increment => count += 1; invalidate(instance)`, while render reads the current count. The runtime's reusable event entry point dispatches to the instance rather than storing a stateful Laminar closure directly.

This borrows Remix 3's setup/render separation while adapting state access to Laminar. An action dispatcher can always invalidate after a successful action, eliminating many forgotten updates at the cost of coarse work; explicit invalidation can remain available for external notifications. Rendering must execute under a restricted ownership phase so it cannot race with mutation or retain illegal aliases. Browser listeners carry instance/action IDs; disposal invalidates those IDs.

The model is attractive for an early usable library: no subscriber graph and no Hook arrangement. Its cost is component-level reevaluation and manual synchronization when changes originate outside the action API. It can coexist with reducer state; its distinguishing choice is explicit invalidation rather than automatic dependency reads.

### D. Owned reactive cells and incremental DOM regions

A mount scope allocates `Cell(T)` values, `derive` computations and tracked bindings. A conceptual counter binds its text to `read(count)` and attaches an increment action addressed to the cell's owner. Changing count schedules only dependent computations and DOM regions.

The first API should make `read` versus `snapshot` explicit. A tracked read subscribes only in an active computation; an ordinary helper does not become reactive merely because its argument once came from a cell. Derived computations cannot perform writes. Imperative effects run after commit and return cleanup registrations owned by the scope. A batch is a transaction boundary for observers, not permission for overlapping exclusive mutation.

This design needs a concrete capability model. One possibility is a unique mutable cell owned by a scope, plus copyable read/action identifiers validated by the runtime. Another is statically restricted nonescaping region handles. Neither is a language primitive today. The [signal experiment](../../examples/declarative-ui/d-signals.lm) implements the first as a library with runtime-checked IDs, showing it can fit current rules; stronger opaque or static capabilities remain an open question. Localized updates are plausible; graph memory, invalidation bookkeeping and disposal costs must be measured.

### E. Staged incremental graphs with reducer islands

A construction phase receives a graph capability and builds changing values, keyed child graphs and state machines. Runtime events feed those state machines; derivations produce a changing view or patch stream. The counter is a state machine receiving `Increment`, mapped to changing text. Unlike D's implicit tracking, dependencies can be explicit in graph composition, with compiler sugar reducing lifting boilerplate.

This borrows Bonsai's stage distinction and combines it with Elm transitions. A graph capability should not be capturable by runtime callbacks, so graph construction cannot accidentally happen on every event or recomputation. Existing DI is not automatically sufficient: enforcing nonescape and stage separation would require new restrictions or a carefully limited API.

This is the most ambitious candidate and the best fit if Laminar wants incrementality beyond UI—for example shared filtered data, validation and derived application state. It risks a second language of computations, awkward generic helpers, and difficult errors crossing stages. A small library-level experiment should demonstrate meaningful benefits before introducing type-system commitments.

| Candidate | State owner | Trigger | Main extra machinery | Principal risk |
| --- | --- | --- | --- | --- |
| A: reducer views | Explicit model/reducer island | Message transition | View tree, event decoding, diff | Plumbing and repeated view work |
| B: value components | Identity store | State action/observation | State slots, identity, reconciliation | Hidden identity and snapshot mistakes |
| C: explicit invalidation | Mounted component | Action or invalidate | Instance dispatcher, dirty queue | Missed invalidation/coarse rerender |
| D: reactive scopes | Owned cell scope | Tracked read dependency | Dependency graph, scheduler, disposers | Sharing/lifetime complexity |
| E: staged graphs | Keyed graph/state machine | Explicit changing-value edges | Graph types, phase restrictions | Abstraction and compiler complexity |

A typed builder, template syntax or JSX-like form can target any of these. Start with ordinary constructors so syntax experiments do not obscure execution differences. Direct DOM lowering should be an optimization with equivalent event and lifetime behavior, not a prerequisite for deciding the model.

## Identity, effects and the host protocol need common semantics

A counter alone does not expose the hard differences. The shared comparison application should have a counter, a search field, and keyed editable result rows. Each row has a draft and a request-driven validation indicator. Reorder the rows, replace records immutably, filter a row out, switch a retained tab, type a second query before the first resolves, and remove the panel while work is pending. Every candidate should explain the resulting state without relying on renderer accidents.

In A, drafts live in a map keyed by row ID; `Edit(id, value)` updates the model and the view emits keyed nodes. A validation completion carries row ID and generation. B puts draft slots under keyed row identities, with an explicit choice to lift drafts if filtering must preserve them. C owns a row model in each keyed mounted instance and invalidates that instance after actions. D assigns cells and subscriptions to each keyed scope. E uses keyed graph instances and row state machines. In all five, reordering should preserve identity, immutable record replacement should not reset it, and duplicate keys should fail clearly. Array indexes are unsuitable default identities for this application.

**DOM identity, state retention and resource lifetime should be separately controllable.** Ordinary branch removal can dispose/reset local state by default; an explicit retained-state scope can preserve drafts with eviction rules. Retaining a draft must not silently retain an active subscription or request. Key changes intentionally reset an instance. Compiler site IDs can help identify fixed positions, but source line numbers alone are unstable across builds; hydration and hot reload need their own policies.

Async search should use a resource state such as `Idle | Pending(previous) | Ready(value) | Failed(error)`. A query change increments a generation and requests cancellation of old work. Cancellation is cooperative; a completion must still check scope validity and generation before committing. The UI must explicitly choose whether pending work shows previous results or replaces them with a loading state. SwiftUI's task identity and Remix's scoped signals motivate this separation, while Solid's async model demonstrates that preserving consistent old content is a scheduler policy rather than an automatic property of signals. ([SwiftUI tasks](https://developer.apple.com/documentation/swiftui/view/task%28id%3Aname%3Apriority%3Afile%3Aline%3A_%3A%29), [Swift cancellation](https://developer.apple.com/documentation/swift/task/cancel%28%29), [Solid async reactivity](https://docs.solidjs.com/concepts/async-reactivity/).)

A common scheduler can define an event transaction, settle pure derivations, commit DOM changes, then run browser effects. Writes during render/derive should fail or be rejected by the API. Multiple writes in one event should expose one coherent committed view. Effects need specified ordering and cleanup before replacement; event decoding, pure derivation and external synchronization should use different entry points. Initial prototypes should reject dependency cycles and diagnose update loops rather than inventing an implicit fixed point. Equality also needs a policy: scalar equality, reference identity and structural equality have different costs and observable propagation behavior.

The mount scope must own listeners, subscriptions, timers and foreign widgets. It disposes children and prevents later writes through revoked handles. Event callbacks can dispatch an ordinary value; mandatory cleanup belongs in a separately guaranteed runtime path. If a prototype uses an unchecked host handle internally, that boundary and its checks should be visible in the design. It is not evidence that the language already permits safe shared mutable state.

JavaScript interop should begin with typed event payloads and an opaque widget region with create/update/dispose operations. Only one renderer owns the widget's interior. A host must never retain borrowed Laminar addresses across turns of the event loop. Elm's ports illustrate a deliberate communication boundary, though Laminar need not copy their exact serialization model. ([Ports](https://guide.elm-lang.org/interop/ports.html).)

Server rendering is a separate deliverable. Pure view descriptions can support HTML serialization, but hydration additionally needs escaped output, deterministic structure, stable IDs, serialized initial state and an event-before-hydration policy. Browser effects must not execute on the server, and state must be request-local. React and Solid document explicit hydration protocols; Svelte exposes a separate server renderer. These are useful references, not capabilities supplied by Laminar's current compiler. This research did not establish a first-party Bonsai hydration story or a SwiftUI browser renderer. ([React hydration](https://react.dev/reference/react-dom/client/hydrateRoot), [Solid rendering](https://docs.solidjs.com/concepts/rendering-and-ssr/), [Svelte server API](https://svelte.dev/docs/svelte/svelte-server).)

Remix-style server regions can be explored later as independently refreshed HTML boundaries, with any local model inside hydrated islands. They should not force remote data loading into every component or make the browser runtime depend on a particular server backend.

## Experiments should decide which complexity earns its place

The provisional recommendation is **A as reference semantics, C as a small stateful alternative, and D/E as focused incrementality experiments**. B remains a strong compositional option if explicit state identity makes common applications substantially easier. This is a sequence of investigations, not a commitment to an Elm-only API or a full reactive language.

The first experiment should specify a minimal nominal view tree, typed event descriptions, keyed diffing and deterministic disposal. Host it through the typed evaluator and a small browser adapter, with reducer-owned immutable state. Prove counter behavior, child-message mapping and the reordered search/editor scenario. Record any snapshot copying and view allocation rather than optimizing them away before their cost is understood.

The second experiment should implement explicit-invalidation instances over the same host operations. Compare parent-owned reducers with instance-local state, and test an action dispatcher that automatically invalidates. This isolates the value of stateful composition from the cost of a reactive graph. The third experiment should implement only enough cells or explicit graph edges to avoid unrelated validation/filter recomputation. Compare a runtime-checked scoped-handle design with any proposed static restriction. Only then investigate compiler lowering, builder syntax or inferred tracking.

| Question | Evidence to collect | Decision it informs |
| --- | --- | --- |
| Does state stay attached to the right row? | Reorder, insertion, immutable replacement and key-reset traces | Identity defaults and keyed API |
| Are lifetimes correct? | Listener/subscription counts return to baseline after repeated mount/remove; no commits after disposal | Scope and cancellation design |
| Is incrementality useful? | View/derive executions and DOM mutations per counter edit, row edit and query change | C versus D/E complexity |
| What does ownership cost? | Allocations, copied bytes, retained memory and update latency at increasing list sizes | Immutable snapshots versus scoped update/read APIs |
| Can users explain execution? | Small example reviews: predict what reruns, which state survives and what a handler reads | API clarity and defaults |
| Can the compiler support the DSL? | Typechecking time, diagnostic size, generated code size and specialization counts | Builder and generic representation choices |
| Can the model cross the host boundary? | Event serialization/dispatch and disposal through the evaluator, then a C/Wasm spike | ABI feasibility and backend portability |

Measurements should identify workload, backend and build configuration. No universal framework ranking follows from this research. Correct focus, selection and input-method composition also need real browser checks; headless transition tests alone cannot validate an editor.

Several questions remain deliberately open. Can read and action capabilities be copyable while their unique state owner remains safely revocable? Is scoped inspection worth adding, or are immutable snapshots affordable? Should local state be explicit in models, named slots or graph construction? How much dependency tracking should be visible in types? Can purity be checked without adopting the older general-effect proposal? Which state persists across hiding, removal and hot reload? How are host errors translated into typed resource failures without losing cleanup guarantees?

Answering those questions with the same small applications would produce a stronger foundation than choosing a familiar markup syntax first. The useful synthesis is explicit ownership of state and resources, precise keyed identity, and a readable account of when computation runs; Laminar can then choose how much automatic incrementality improves that foundation.
