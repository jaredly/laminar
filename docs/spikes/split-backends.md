# Split backends: seamless Go/TypeScript calls from one Laminar program

> **Design spike, 2026-12-25 (revised).** Thinking, not a plan. Nothing here was built or
> measured. An earlier draft used hand-written `Request`/`Response` sum types and host-driven
> command loops; this version rejects that. Because the compiler owns both sides and both
> targets, the **function call itself is the protocol**. The previous approach survives only as a
> rejected alternative.

## Short answer

Write one Laminar program. Ordinary function calls cross between the Go server and the
TypeScript client without a hand-written message type, stub, handler table, codec or schema:

```laminar
// TodoStore.lm — goes in the Go artifact because it uses the server's Db effect
type TodoStore = []
impl TodoStore {
    fn todosFor(user: Int) ={Db.Error, !Db.Read}> List(Todo) { ... }
}

// Ui.lm — goes in the TypeScript artifact because it uses the browser platform
type Ui = []
impl Ui {
    fn refresh(state: State) {
        let list = TodoStore.todosFor(state.user)   // an RPC call; suspends while waiting
        {...state, todos: list}
    }
}
```

The compiler does the work that would otherwise be manual:

- **Capability placement.** Each definition is placed by its platform authority: a function
  that directly uses client effects runs in the browser, one that directly uses server
  effects runs in Go, and a pure function is compiled locally wherever it is called (both
  sides if both call it). No module needs to be declared "shared", "server" or "client", and
  a module can contain functions that end up on different sides. Explicit pins override the
  default for secrets, bundle size or architecture.
- **Calls become endpoints only where they have to.** A call whose caller and callee are on
  the same side stays an ordinary direct call. A call from client code to a server-placed
  function is lowered to an RPC: the compiler generates a typed client stub, a Go dispatcher
  entry, a per-signature encoder/decoder, and an endpoint id. There is no global
  `Request`/`Response` sum and no schema written by hand; each function's checked signature
  supplies the wire shape.
- **Source code sees the same call.** The callee's **server-only effects are erased** on the
  client side (the client needs no `!Db.Read`; it gets the client platform's suspending RPC
  effect instead), its **declared errors still cross as checked errors**, and the compiler
  adds a built-in transport error to the client-side row. Every network failure is a normal
  Laminar checked error; no call site needs a `Result` or a promise type.
- **The runtime suspends, not the author.** Client functions that can reach an RPC are
  compiled in the TypeScript backend's existing generator/suspension mode. The browser host
  drives an async program runner that yields to the JS event loop on `fetch`/WebSocket. Server
  code stays synchronous Go; a server function runs directly, with one fresh instance per
  request as `go-http` does today.
- **Data is copied, values only.** Cross-side arguments and results must be transferable data
  (the ABI 1 wire subset, generated for both targets). Lenses, resources, functions, opaque
  values and `Chan` cannot cross a call; the call still looks normal until the compiler
  explains the restriction. A function that opens a database inside its own body is fine; one
  that takes a `~Db` lens from a client call is not.
- **Streams, channels and reverse calls are a later layer.** Once calls can suspend, a
  WebSocket-backed remote channel or callback is an extension of the same machinery, not a
  separate message protocol. It is out of scope for the first version (see below).

"Seamless" here means **seamless call syntax and a compiler-generated boundary**, not a hidden
heuristic. Placement follows declared platform effects and the whole-program call graph, is
deterministic, and is reported by the compiler (which functions are on which side and which
calls became RPCs). Authors can pin placement; the compiler never guesses that a pure function
should be remote just because it is called from somewhere.

## What the repo already gives us

- The platform boundary and effect system already separate authority: `hosted` operations are
  declared by a platform, effects are explicit in rows, and the checker propagates both. A
  function's direct use of a hosted operation is a concrete, checkable capability fact.
- The TypeScript backend already has a **suspension mode** for task programs: affected
  functions compile to generators, and the runtime scheduler drives them, yielding
  `HostRequest` values for host operations
  (`src/backends/ts/runtime.ts:862-1002`, `scheduleProgram`/`runProgram`). Today the driver is
  synchronous (`driveHost`), so a host call cannot wait on `fetch`; the scheduler is otherwise
  the right machinery for "pause a call until the browser replies".
- The Go backend and `go-http` already provide a per-request synchronous entry pattern with
  fresh instances and optional concurrency; a generated dispatcher can slot into that shell.
- The boundary validator (`src/boundary/transfer.ts`) already defines the ABI 1 data subset,
  structural validation, nominal identities and union/case conventions. For generated
  program-to-program calls we can reuse its type rules and codec conventions while generating
  both ends from the same checked signatures.
- Compiler-generated host bindings prove codecs can be emitted per signature in Go and
  TypeScript (`src/backends/{go,ts}/boundary*`). This spike moves that generation up a level:
  instead of a host hand-writing calls to hosted operations, the compiler emits calls between
  two compiled Laminar targets.

## Placement: capability analysis, not module tags

This answers the earlier "whole module or usage analysis?" question: **per definition, from
platform authority**, with optional explicit pins.

### The rule

1. Every hosted operation and effect belongs to the platform that declared it; a split project
   has a server platform and a client platform, so each authority is side-tagged.
2. A definition that directly uses a **client-only** effect/operation is placed **client**.
3. Otherwise, a definition that directly uses a **server-only** effect/operation is placed
   **server**.
4. A definition with **no host authority** (pure Laminar) is **free**: it is compiled locally
   on every side that calls it (both, if both call it). Pure code never needs RPC.
5. A definition that directly uses both client and server authority is ambiguous; reject with
   a diagnostic asking for a split or an explicit pin (it can still call a server wrapper; it
   just cannot call both hosts directly). The fix is usually to move the server part into its
   own function, which then crosses seamlessly.
6. Explicit placement pins (`server fn ...`, a module-level pin, or a manifest entry) override
   rules 2-4. Pinning a pure function server is how a secret or server-only algorithm stays out
   of the client bundle; pinning it client asserts the opposite. A pinned conflict is reported.

This is usage analysis, but not heuristic usage analysis. It observes only where the
program's declared authority can execute. A call is remote exactly when a client-placed caller
invokes a server-placed callee (or a pinned server definition); pure functions, client
functions and server functions called from server code are all direct calls. Every decision is
visible in a build report (`laminar check --split` lists each side's functions and each
generated endpoint), and pins make policy explicit where the default is not what the author
wants.

Consequences worth noting:

- **Modules do not need to be split by side.** A `Todo.lm` type module may hold a pure `title`
  helper, a server-placed `load`, and a client-placed `view`; the pure helper compiles into
  both artifacts, `load` only to Go, `view` only to TS. Data types used by both are compiled
  into both and get the same project-relative identity.
- **No client secret leaks by default**: a definition with server authority never compiles to
  TS. A pure definition with embedded sensitive data could be shipped if client code names it,
  so security-sensitive pure code should be pinned server; the build report flags functions
  that cross into the client bundle.
- **No automatic reverse calls initially.** A server-placed function calling a client-placed
  function (or a client-only hosted operation) is a compile error for now; the client is not a
  server and may not be connected. Server→client push, events and callback handles are later
  features built on WebSocket sessions.
- **Endpoints exist only for actual calls.** The generated server surface is the set of
  server-placed definitions (and data-only server hosted operations, if allowed) reachable
  from client-placed definitions in the source call graph. A client cannot request an arbitrary
  function id; the compiler emits only those endpoints. As with any public API, authorizing
  the caller is still the server's job (see Security).

### Project shape

The source stays ordinary Laminar. The sketch adds two side declarations and a combined
platform namespace so a module can call both sides' hosted operations; the exact header syntax
is open:

```text
todo/
  main.lm          // frontend entry, plus the server root/entry if any
  Domain.lm        // pure types and helpers; compiled wherever used
  TodoStore.lm     // server-placed functions (uses the server platform's Db/File/...)
  Ui.lm            // client-placed functions (uses the client platform's DOM/Event/...)
  platform/        // the chosen server and client platform packages
```

```laminar
// sketch of a split app header; names and module qualification are loose
app {
    server: platform "../platforms/go-http"
    client: platform "../platforms/tea-ui"
}
```

The project build runs the checker once over the whole program with both platforms' modules
available, computes placement, and emits two artifacts (Go server, TS browser bundle) from one
checked graph. The two platforms' `pf.*` modules need a namespace rule if their names collide;
a server module and a client module in the same program is the natural place for that rule.

## What a cross-side call looks like

Suppose the server module is:

```laminar
// TodoStore.lm
import pf.Db

type TodoStore = []
impl TodoStore {
    fn todosFor(user: Int) ={Db.Error, !Db.Read}> List(Todo) {
        Db.with(path, fn (mut ~db) { ... })
    }
}
```

and client code calls `TodoStore.todosFor(7)`. The source stays one call. The compiler lowers
it as follows:

| Side | Generated result |
| --- | --- |
| Client type | `todosFor :: (Int) ={Db.Error, Rpc.Error, !Rpc.Call}> List(Todo)` — server effects (`!Db.Read`) erased; declared `Db.Error` preserved; `Rpc.Error` and `!Rpc.Call` added |
| Client code | a stub that encodes argument 0 into a call frame (`endpoint id`, `signature fingerprint`, payload), performs a host `rpc` request (suspend), decodes the reply outcome into `List(Todo)` or throws the declared/RPC error |
| Wire | per-signature codec generated from `Int -> List(Todo)` and the declared error row; one endpoint for this function, no shared `Request` sum |
| Server code | the original function compiled to Go unchanged; a generated dispatcher entry decodes a call frame, calls it with checked arguments, encodes `Ok`/declared error/fatal outcome |
| Transport | HTTP `POST` to the generated endpoint (or a multiplexed call id) handled by the Go shell; a malformed frame is rejected before the Laminar function runs |

The same treatment applies to a server hosted operation called from a client-placed function
(e.g. a data-only `Http`/`Db` operation with no resource or lens parameters) if we choose to
auto-expose hosted operations. For the first version it may be simpler to require that client
code call a server **function** wrapper, so all resources, context and validation live in
Laminar code; either way the call site needs no protocol boilerplate.

### Errors and effects

- **Declared errors stay typed.** If `todosFor` throws `Db.NotFound(id)`, the client catches
  `Db.NotFound` (or lets it propagate), exactly as if it were local. The generator serializes
  the error case by the same one-based case ordering and payload rules as ABI 1.
- **Transport errors are ordinary checked errors.** Every RPC can additionally fail before the
  callee returns: no network, DNS/TLS, timeout, server process down, malformed/oversized reply,
  protocol fingerprint mismatch, server fatal/panic. The compiler adds one built-in error row
  (working name `Rpc.Error`: `[Unreachable(String), Timeout, BadResponse(String),
  VersionMismatch(String), Internal(String), Cancelled]`) to the client-side signature of any
  function that can reach an RPC. Because Laminar propagates checked errors through callers,
  the row appears automatically and `try`/`catch` works without changing call syntax. A client
  function whose declared signature has a closed error row must include `Rpc.Error` (or catch
  it) so the type remains sound.
- **Effects are erased at the boundary.** The client must not acquire server authority from
  calling a server function. The callee's server effects are hidden, just as an application
  does not inherit a host's effects from a hosted operation, and replaced by the client
  platform's `!Rpc.Call` suspending effect. Server-internal state (database handles, file
  handles, host resources) stays server-side; only signature data crosses.
- **Lenses, resources and copies.** Cross calls pass values by copy, as ABI 1 does. A lens
  parameter (`mut ~T`), resource (`type resource`), function, `Chan`, or opaque value in the
  signature is rejected at the call with a diagnostic naming the parameter. Inside a server
  function, ordinary lenses/resources work normally. A client or server function may hold a
  local lens while calling across if the runtime can suspend with that place live; this needs
  verification. If a live borrow cannot survive suspension, remote calls inside that scope
  become a compile error rather than corrupting the place.
- **Generics/functions.** Cross calls must have concrete argument/result types at the call
  site; the compiler emits a codec for each concrete signature/monomorphization it crosses.
  Passing a function as a value (including a closure or callback) is not transferable at
  first; a generated callback handle over WebSocket is a later feature, not a silent
  serialization.

### One call, no protocol object

The compiler's internal protocol is per definition: `(definition identity + signature
fingerprint) -> endpoint`, plus the generated per-type codec graph. There is no shared JSON
envelope schema to version separately; changing a function's signature changes its
fingerprint and regenerates both the client stub and the server dispatcher. Both artifacts are
normally built together, so mismatch is a build error; independent deployment adds a handshake
carrying the accepted signature fingerprints and the generator version.

## The async runtime is the enabling piece

Seamless source syntax hides suspension, so the runtime must provide it:

### Frontend (TypeScript)

- **Generator mode already exists.** The TypeScript backend emits a task/suspending program as
  generators and the runtime scheduler yields `HostRequest`s for host interaction
  (`src/backends/ts/runtime.ts:907-1002`). First version: compile any client program that
  reaches an RPC entirely in this mode (the existing behavior for task programs); per-function
  coloring is an optimization for later.
- **New host request: `rpc`.** A remote call lowers to a runtime scheduler request carrying the
  endpoint/signature id and encoded arguments. The scheduler blocks the calling task just like
  `receive`/`sleep` and runs other ready tasks if present.
- **Async driver and entry.** Add an async sibling of `runProgram`/`driveHost` that awaits the
  browser transport (`fetch` or WebSocket send/response) and resumes the scheduler when the
  reply arrives. The `ts-browser` host calls this async entry and waits for the returned
  promise before handing the new model/view to rendering; the JS event loop stays free during
  the wait. The server's `ts-node` host does not need this unless a TS side calls out.
- **UI event semantics must be explicit.** While a frontend entry is suspended on a server
  call, the host must not start a second entry on the same instance (the reentry guard is
  `LifecycleError`). The simple first rule is a host mailbox: the existing view stays painted,
  DOM events queue, and the next entry runs when the pending one finishes. That is seamless
  but can feel laggy on slow responses. For responsive loading states, either:
  - the host can render a **read-only view snapshot** while the entry is suspended (safe if
    the model is left valid before the call), or
  - the author uses an explicit Laminar task/channel: spawn a background task that calls the
    server and sends the result to the model actor, so `update` returns a loading view
    immediately. This needs task/channel integration with host events, which the current
    concurrency contract defers.

  Deciding which of these is the built-in UX (and how a mid-suspension model is snapshotted)
  is a core runtime design question, not a detail.

- **Cancellation/timeouts.** The runtime owns a call handle; `fetch` abort or a timer rejects
  the host request and resumes the task by throwing `Rpc.Error`. Cancellation when an entry
  is abandoned or a better request supersedes an older one can be layered on the same handle.

### Backend (Go)

- Incoming RPCs are ordinary server entries in the `go-http` shape: one request, one fresh Go
  instance, synchronous function execution, optional worker pool for concurrency. No
  suspension or continuation machinery is required to serve a call.
- A server function can call other server functions and server hosted operations directly. It
  cannot call client-placed code in the first version; reverse calls and callbacks will need a
  live client session.
- Server-side Laminar tasks/channels remain available where the chosen Go platform enables a
  scheduler (`demo-net`); they are local to the server process and unrelated to network calls.

### Channels and streaming later

Because the frontend already suspends, a future extension can make certain stream/channel
operations network-backed:

- A WebSocket session multiplexes calls and server-pushed events by call/session id; the
  compiler can generate a bidirectional stream endpoint from a function that takes or returns a
  channel/stream type.
- A remote `Chan(a)` cannot have the unchanged semantics of a local unbuffered rendezvous:
  it needs a bounded network buffer, ordering per connection, backpressure, reconnect and
  failure rules. Define those semantics in a `RemoteChan`/stream type (or document the
  differences clearly), lower sends/receives to host requests, and let the compiler reject
  cross-side `Chan` use until that exists.
- Server-to-client calls and callbacks can then be lifted the same way: a function value
  passed to a server-side function becomes a compiler-generated callback handle over the
  session, with the client running it when invoked and returning a result.

## Security, authority and auditing

- **Placement is authority-based, not a sandbox bypass.** Client code can only name functions
  visible through its imports and definitions; any server-placed function it calls becomes an
  endpoint by construction. The compiler should emit an endpoint list and warn when a pinned
  or server-only definition is called from client code, so the public RPC surface is a review
  artifact.
- **Authentication stays server-side.** The Go host keeps its middleware/session handling;
  server functions can use server platform context operations (current user, request id) that
  the client never gains. A generated dispatcher should make the caller identity/context
  available to server code as a server resource/context, not trust any client-supplied token
  beyond what the host verifies.
- **Validate everything from the network.** Even though the client is generated, the wire is
  untrusted: decoders check structure, scalar ranges, UTF-8, union tags, lengths and depth with
  paths and size caps, using the same rules as the ABI boundary. Malformed input is a protocol
  error and must not poison a shared server; the fresh-instance-per-request shell contains
  traps.
- **Bundle and secrets.** Build output should list definitions included in the TS client
  bundle. Pure functions with no host authority run locally on both sides by design; keep
  secrets behind server authority or an explicit server pin.

## Suggested build order

1. **Async host request in the TypeScript runtime** (complex). Extend the scheduler with an
   `rpc` host request, add `runProgramAsync`/async driver and an async host entry; test with a
   synthetic suspending host operation that resolves from a promise. No split compiler yet.
   This proves generator stack + suspension + host event-loop integration and surfaces the
   UI/event-queue questions early.
2. **Split project check and capability placement** (complex). Let a project declare one
   server platform and one client platform; side-tag hosted operations/effects; compute each
   definition's placement (`client`/`server`/`free`) from direct authority; support explicit
   pins; report placement and endpoint candidates; reject reverse calls and mixed-authority
   definitions. No wire code yet.
3. **Generated call lowering and codecs** (complex). Mark client→server call sites; erase
   server effects, inject the RPC effect and transport error row; emit client stubs and Go
   dispatcher entries keyed by definition identity/signature fingerprint; generate per-type
   encoders/decoders and validation for both targets; add tests for declared errors, transport
   errors, lens/resource/function diagnostics, generics and malformed frames.
4. **End-to-end transport shells** (complex, partly simple). A Go HTTP platform shell with the
   generated dispatcher and a browser `fetch` host with the async entry and event mailbox;
   `laminar build` emits both artifacts from one project; a small example (pure shared
   module, server DB function, client call) runs in a browser. Add endpoint/bundle audit
   output and explicit placement pins.
5. **UX and runtime refinements** (complex). Decide and implement mid-suspension view
   snapshots or task/channel integration, timeouts/abort, cancellation, and lens restoration
   across suspension; add per-function coloring if measurements justify it.
6. **Streaming, callbacks and remote channels** (complex, later). WebSocket sessions,
   server-pushed events, callback handles, remote channel/stream semantics, and protocol
   evolution/version negotiation for independently deployed sides.

## Alternatives

| Option | Verdict |
| --- | --- |
| **Hand-written `Request`/`Response` sums and dispatch loops** (the first draft) | Rejected. Duplicates every API as data, forces authors to maintain codecs/routes/handlers, and throws away the compiler's knowledge of both sides. |
| **Explicit `remote fn` interface declarations with generated stubs** | Closer, but still asks authors to declare an interface that is already a set of functions. Capability placement plus per-signature generation can do it with no new declaration surface; a `remote` annotation could remain as an explicit pin/allowlist if needed. |
| **Module-level placement only** | Simpler to explain, but forces refactors when a module mixes pure, UI and DB functions. Per-definition placement gives the same predictability with fewer artificial modules; pins cover deliberate grouping. |
| **Heuristic usage analysis chooses RPCs silently** | Rejected. Placement must come from declared platform authority and be visible; pure functions run locally, and pins control secrets/bundle size. |
| **External IDL (Protobuf/gRPC/OpenAPI)** | Rejected internally. The compiler already has checked types and emits both ends. An exported schema/OpenAPI view for non-Laminar clients can be a later byproduct. |
| **Promise/Result types exposed to Laminar authors** | Rejected. Checked errors plus the checked RPC effect keep call syntax identical; transport failures are ordinary catchable errors. |
| **Awaited task/channel API instead of transparent calls** | Useful as an explicit escape hatch for concurrent work (load two things in parallel, background refresh), not as the default call model. |

## Decisions and open questions

**Recommended decisions**

- One program, one check, two emitted artifacts; cross-side function calls are generated RPCs
  from the checked signatures, with no hand-written protocol objects.
- Placement per definition from platform authority (client effects → client, server effects →
  server, pure → local everywhere), with explicit pins and a placement/endpoint report.
- Client→server calls first; reverse calls, streaming and callbacks later.
- Same call syntax; declared errors stay typed; transport failures are an injected checked
  error row; server effects are erased across the boundary; `!Rpc.Call` makes suspension part
  of the client's effect row.
- Client program compiled in generator/suspending mode; async browser driver and event queue;
  server stays synchronous fresh-instance Go.
- Wire codecs generated per concrete signature/type from the ABI 1 transfer rules; both ends
  built together with signature fingerprints.

**Open**

- Project header and namespace syntax for two platforms (`pf.*` collisions, server/client
  module qualification); whether the server needs its own root/entry in addition to the
  generated dispatcher.
- Runtime UI semantics while a remote call suspends: queue events behind the entry, snapshot a
  view mid-call, or make background tasks/channels the recommended path; how model ownership
  survives suspension.
- Exact `Rpc.Error` cases and propagation rules; whether an error row from a remote call is
  inferred or must be listed in explicit signatures; retry/idempotency/timeout policy.
- Lens/borrow state across a suspension (`mut ~` while calling across); verify the runtime or
  reject.
- Handling of functions with both client and server direct authority; generics and
  higher-order calls; endpoint exposure of raw server hosted operations versus wrappers.
- Codec format (binary canonical vs JSON) and supported type set for generated calls
  (`Option`, tuples, `Vector(t)`); size/depth limits; protocol versioning/handshake.
- Authentication/context injection into server functions; audit/allowlist policy for endpoints.
- Remote channel/stream/callback semantics and session lifecycle; reverse RPC over WebSocket.

## Not done / limits of this spike

No compiler, runtime or prototype changes were made. The critical unknowns are the async
frontend execution model (especially UI events and loading states while a call is suspended),
the split-target compiler pipeline and capability coloring, the generated codec lowerings in
both backends, and the security/audit surface of auto-generated endpoints. The piece that makes
this direction plausible is already in the repo: the TypeScript suspension scheduler and the
per-signature boundary generators exist separately and can be joined by the compiler.
