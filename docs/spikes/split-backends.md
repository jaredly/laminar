# Split backends: a Go server and a TypeScript frontend from one Laminar source tree

> **Design spike, 2026-12-25.** Thinking, not a plan. No compiler work was done and nothing here
> was prototyped; the constraints below are read from the current repo, and syntax is a sketch.

## Short answer

Yes, this fits the existing architecture, but it should be framed as **two programs and one
explicit protocol**, not one program with transparent remote calls.

- **Two ordinary applications in one project.** The backend is a `go-native` app with a Go shell
  (the `go-http`/`worker-queue` kind); the frontend is a `ts-browser` app with a browser shell
  (the `tea-ui` kind). Each keeps its own `app { pf: platform ... }` header, platform contract and
  artifact. "Split" is a project-level arrangement, not a second platform kind.
- **Placement is by whole module and is explicit**: each module is `shared`, `server` or
  `client`. Shared modules are pure and compiled into both bundles. The only cross-side surface
  is a protocol of data messages, also declared in shared modules and using the ABI 1 wire types.
- **No usage analysis decides placement or turns calls into RPCs.** A network call is not a local
  call: it can fail, is delayed, copies its arguments and must fit the wire subset. Let authors
  declare boundaries; use analysis only to lint conflicts and suggest splits.
- **"Channels" become host events and typed messages, not `Chan(a)` values.** Every hosted
  operation is synchronous and the host drives exported entries; the browser cannot block on a
  fetch anyway. Start with HTTP request/reply; add WebSocket frames when server push or streaming
  is needed. A real `Chan(a)` across machines would require a suspending boundary that the repo
  explicitly does not have yet.
- **ABI 1 is the type vocabulary for the wire, not a byte format.** ABI 1 defines which Laminar
  types are transferable and how they are validated and copied; a serializer/framing layer still
  has to be chosen. ABI 3 stays an in-process TypeScript optimisation and never goes on the wire.

## What exists today

These constraints come from the current platform model, not from guesses:

- An application selects **one platform** and a build selects **one target**. The platform
  boundary is a synchronous foreign-function boundary: the host calls an exported wrapper, the
  program calls `hosted` operations, and only wrappers cross the host ABI
  ([platform author guide](../platform-author-guide.md#the-first-boundary-what-declarations-and-adapters-can-do)).
- Source modules are files that declare a matching nominal type and its `impl`; relative imports
  work across directories. A nominal type used by two apps and compiled from the same source is
  therefore the same type in both builds. Under a lockfile, application source ids are already
  `app:<path below the project directory>` (`cli/distribution/resolve.ts:142-149`), so both sides
  can share stable identities.
- The **ABI 1 wire subset** (`src/boundary/transfer.ts`; summarised at
  [platform-author-guide.md:194-214](../platform-author-guide.md)) admits scalars, `String`,
  `Vector(U8)` bytes, `List(t)`, `Vector(t)` (folded to a list on the wire), closed records,
  structural unions, nominal sums, recursive types over unions/lists, and closed checked-error
  rows. It rejects functions, lenses, opaque values, open/empty unions, tuples, `Char` and
  `Chan`. `Option` crosses only on the TypeScript profiles (`src/boundary/validate.ts:380`), so
  it is not portable to a Go side. Resources need ABI 2 and only at the top level of a hosted
  signature. ABI 3 exists on `ts-node`/`ts-browser` only and passes runtime values by reference;
  it cannot represent a Go boundary.
- **Concurrency is host-driven.** A hosted operation is synchronous (`convention: 'sync'` is the
  only one). Only the TypeScript profiles own a scheduler, and their wrapper runs it to
  completion synchronously (`rt.runProgram`); main-task completion drops outstanding tasks. The
  concurrency contract's second decision is explicit: *"A Laminar task never waits for the host
  to wake it. Timers, queue messages and signals are host events"*
  ([concurrency contract](../done/platforms-phase6-concurrency-contract.md)). Laminar tasks and
  channels are useful **inside one entry**; they are not a cross-process or cross-entry channel.
- The closest existing pieces are `go-http` (one Go instance per HTTP request, fresh state,
  optional `-concurrency N`), `tea-ui` (browser host holds the model and calls `step`, ABI 3),
  `worker-queue` (host delivers events to a handler entry), and `async-cli`/`demo-net` (tasks,
  channels and sleep within a platform that provides them; `demo-net` is Go-only).
- The Go hosts are standard-library only (`net/http`, `context`, `flag` ...). WebSocket on Go
  would need a vendored library or hand-written framing. Server-sent events are available from
  `net/http` alone if push is one-way.
- **ABI 1 is not a serialization.** Today its generated bindings convert between a Laminar value
  and each host language's in-memory wire shape (C structs, Go structs/`LmU_...` unions,
  TypeScript tagged objects). Separately, `derive schema` has a canonical byte format
  (`platform-author-guide.md:1158-1181`) with a Laminar writer, a Laminar decoder and a generated
  TypeScript codec; it supports scalars, records, `Option`, nominal unions and lists, is capped
  at 1 MiB and 64 nesting levels, and has no Go codec today.

## Code organisation

### One project, two sides

```text
todo/
  shared/
    Api.lm          // protocol: request/reply types, failures, pure helpers
    Todo.lm         // domain type + pure operations, compiled into both sides
  server/
    Store.lm        // server-only module; imports the Go platform (db, files, ...)
    main.lm         // app { pf: platform "../../platforms/go-rpc" }  -> Go
  client/
    State.lm        // model, messages, update, view
    main.lm         // app { pf: platform "../../platforms/tea-rpc" } -> ts-browser
  platforms/
    go-rpc/         // a go-http-like shell (or a copy/extension of go-http)
    tea-rpc/        // a tea-ui-like shell with a fetch/WebSocket command loop
```

The two roots are ordinary apps. The project manifest only adds the side mapping, placement
rules and protocol entry; the platform headers stay where they are today:

```jsonc
// sketch
{
  "schemaVersion": 1,
  "sides": {
    "server": { "entry": "server/main.lm", "target": "go" },
    "client": { "entry": "client/main.lm", "target": "ts-browser" }
  },
  "placement": { "shared/": "shared", "server/": "server", "client/": "client" },
  "protocol": "shared/Api.lm"
}
```

A one-root program with both targets inside one `app` header was considered and rejected for the
first version: the two sides need different platform contracts, drivers, entry wrappers and
effects, and they deploy independently. Two roots reuse every existing check, build and adapter.

### Whole modules, three placements

| Placement | Compiled to | Imports allowed | Reaches the network? |
| --- | --- | --- | --- |
| `shared` | both Go and TS bundles | shared modules and builtins only; no `pf.*` and no hosted operations | only by being the protocol's data |
| `server` | Go only | shared, server, and its Go platform (`pf.*`) | only through the protocol |
| `client` | TS browser only | shared, client, and its browser platform (`pf.*`) | only through the protocol |

Rules that make this checkable from the import graph:

- A module reachable from both roots must be `shared`, and shared modules are pure: no platform
  import, no hosted op, no `Chan`/tasks, no resources. They may throw closed checked errors;
  those are ordinary Laminar behaviour on whichever side calls them.
- A `client` module cannot import a `server` module (and vice versa), and a `shared` module
  cannot import either. A violation is a clear `split/placement` error at the import, not a
  missing-symbol error.
- **Functions do not move across the boundary implicitly.** Either a function is compiled onto
  the side that calls it (shared code is duplicated and runs locally on both), or it is part of
  the protocol and its call becomes a message. A module that mixes both must be split: data and
  pure helpers go to a shared type module, database/UI code stays in a server/client one, and
  the protocol module names what crosses.

This matches Laminar's module shape: a module is a nominal type plus its `impl`. Splitting a
mixed module means giving the pure part its own nominal type (e.g. `Todo.lm`) and keeping
`Store.lm` as a server type that imports it.

### What usage analysis should and should not do

**Not decide placement.** The compiler could compute each definition's transitive effects and
pick a side ("uses `!Sql.Read` ⇒ server; uses `!Dom` ⇒ client; pure ⇒ shared"), but that is the
wrong kind of inference here:

- A pure module is not necessarily harmless in the browser bundle. Placement is also a security
  and bundle-size boundary; the compiler cannot know that a "pure" helper contains a secret or
  that a client should not carry code.
- Effects are declared by platforms, not a global taxonomy. `Log`/`Console` exist on both sides,
  and a module's effect set says what it may do, not where it should live. Two modules with the
  same effects can belong on opposite sides for latency or data-locality reasons.
- Turning a call remote changes its type contract: the wire subset rejects functions, lenses,
  resources and `Chan`; a network call can fail in ways the declared error row does not list;
  ownership and identity become copy semantics. A helper gaining one effect must not silently
  change a local call into an HTTP request and change callers' error types and latency.
- Source placement should be stable across edits and reviewable in the diff. Implicit movement
  makes build output and behaviour depend on transitive analysis.

**Do use it as a lens.** Useful optional checks and suggestions:

- Find pure modules reachable from both roots and suggest moving them to `shared`.
- Find a `client` module that needs a function currently implemented only in a server module and
  list the candidates to add to the protocol (migration assistance; still a manual design).
- Report unused shared modules and the client bundle's size by module.
- Validate the protocol's message types against the ABI 1 subset before generating anything.

So: explicit module placement for semantics; usage analysis only for advice/lint. Function-level
placement is reserved for the protocol, where each endpoint/message is deliberately chosen.

### The protocol as Laminar data

In this model the sides do not call each other's functions; they exchange values. A shared type
module is the whole contract:

```laminar
// shared/Api.lm (sketch)
type Api = []

impl Api {
    type Todo = {id: Int, title: String, done: Bool}

    type Failure = [NotFound(Int), Rejected(String), Failed(String)]

    // client -> server
    type Request = [List, Add(String), Toggle(Int), Remove(Int)]

    // server -> client; one reply shape per request shape
    type Reply = [Listed(List(Todo)), Changed(Todo), Removed, Failed(Failure)]

    fn titleIsValid(title) { ... }   // pure helper, runs on both sides
}
```

- `Request` and `Reply` are nominal sums, which are in the ABI 1 subset; `List(Todo)` and
  `List(String)` are wire lists; the record `Todo` is a closed record. No `Option`, tuples,
  functions, `Chan`, lenses or resources are in the protocol, so it crosses Go and TS the same
  way. (The server may use a richer internal model; only protocol values are constrained.)
- Message sums are the simplest surface because they need no new call syntax and match the
  host-driven execution model below. A later `remote`/interface declaration could generate these
  same sums and codecs; it would not change the wire contract.
- Failures that are part of the application contract are variants or a closed checked-error row
  carried in the ABI 1 outcome; transport failures are a separate, always-possible result (see
  Errors below).

## Who calls what: host-driven execution

The key design choice is that **the hosts own all waiting**. Laminar code stays synchronous, as
today; a request is a value the host sends, and the response is a future host event carrying a
value back in.

### HTTP request/reply (first transport)

Server (Go host, `go-http`-like):

1. The Go host accepts `POST /rpc` (one endpoint per protocol, or one per route if wanted),
   reads the body, and rejects a body outside the size limit.
2. It calls the server entry synchronously. With a Laminar-side codec (see Encoding) the entry
   receives the raw body bytes and returns response bytes; with host-side codecs the host decodes
   `Api.Request` into the generated Go wire value and passes it. In either case the handler runs
   in a **fresh Go instance** exactly as `go-http` does, so nothing survives the request.
3. The Laminar handler matches on the request case, performs its work through the server
   platform's operations (database, files, ...), and returns a reply or throws a declared error.
4. The host writes the encoded outcome. A trap/unexpected failure is the existing fatal outcome
   and becomes a 500; it cannot affect another request because another request has another
   instance.

Client (`tea-ui`-like browser host):

1. The host holds the model and calls the frontend's `update`/`step` on DOM events, as `tea-ui`
   already does. A step returns the model, the view and **commands** (e.g. `Send(Api.Request)`),
   or the frontend encodes them to bytes itself.
2. The host performs each command asynchronously (`fetch`/WebSocket), assigns a request id, and
   when a response or transport failure arrives calls the frontend entry again with a message
   like `Received(id, Outcome)`.
3. The frontend model records pending requests (`Loading(id)`, retry counters, offline state)
   and on `update` matches the reply to them. Nothing blocks and no exception crosses the async
   gap.

This is the Elm/`tea-ui` loop with a command port added; `worker-queue` is the same shape on the
server side (host events call a handler entry). The frontend's own host boundary can be **ABI
3** for speed as in `tea-ui`; the request/reply values on the wire remain ABI 1.

### WebSocket, streaming and "channels"

Unary HTTP covers request/reply. When the server needs to push events or a client needs a live
stream, use a WebSocket connection (or server-sent events for one-way push first):

- A connection is a **session** with a typed message stream, not a `Chan(a)` value. Define
  `ClientMsg` and `ServerMsg` nominal sums in the protocol (e.g. `Subscribe(String)`,
  `Unsubscribe(String)`, `Event(List(Todo))`, `Ping`). Each inbound frame is one synchronous
  server entry with the message and session identity; each outbound message is returned as data
  or enqueued by a non-blocking host operation.
- Ordering is per connection; retries need request/message ids and idempotency; reconnect is
  host owned and the frontend model re-subscribes. Put a bound on the host's outgoing queue and
  decide drop/close policy explicitly; this is standard stream protocol work, not something the
  compiler should hide.
- Server session state is explicit. The Go host makes a fresh instance per entry, and repeatable
  embedded Go instances are not supported today (`platform/entry-policy`), so state across
  frames is either passed in and returned as data per message (copied on each crossing) or kept
  in the host/database keyed by session id. A long-lived Laminar instance per connection would be
  separate work; a Go-owned resource lent to entries (`~R`) is not supported on Go either
  (`boundary/unsupported-lending`).
- A real `Chan(a)` cannot be the wire abstraction. `Chan` is not in the ABI 1 transfer subset
  (`src/boundary/transfer.ts:534-538`), the current concurrency contract forbids suspended
  operations and host wakeups, and local channels are unbuffered rendezvous with no reconnect,
  backpressure or serialization story. The network channel is a typed message stream with
  explicit semantics; inside a single Go entry, ordinary Laminar tasks/channels remain available
  where the server platform enables a scheduler.

### Errors, failures and copies

- ABI 1's outcome carries `Ok`, `DeclaredError`, `Fatal` and `LifecycleError`. Application
  errors stay data: a declared error row crosses as a typed value, not as an untyped HTTP status
  or a thrown JS exception. HTTP status codes are for transport/authentication/proxy concerns.
- Every network call can additionally fail in ways the server's error row cannot declare:
  offline, DNS/TLS, timeout, server restart, malformed or oversized body, protocol fingerprint
  mismatch. The generated/browser client turns these into data (`RpcFailure`) that the frontend
  model handles; nothing throws across the async boundary.
- Wire values are copies (ABI 1 `deep-copy-at-boundary`): two sides never share mutable state
  or nominal object identity. Optimistic UI and conflict resolution are application logic.
- Large payloads pay a program↔host copy plus serialization. `go-http` measures about 0.05 ms per
  request on loopback for tiny bodies (optimized, keep-alive); this ignores JSON/serialization,
  which should be measured before committing to a format. Streaming/chunking is a protocol
  decision later.

## Encoding and ABI details

### Types

The compiler already has the right validator: the protocol's message types and operation
signatures can be checked with the same transfer rules as ABI 1 (`src/boundary/transfer.ts`),
including closed-union case ordering (sorted by name, one-based), ordered record fields, nominal
identity, blocked shapes and field-qualified diagnostics. Notes for protocol authors:

- Avoid `Option` on anything shared with Go; use a nominal sum `[None, Some(t)]` or a record
  field if needed.
- `Vector(t)` and `List(t)` fold to one wire list on ABI 1; only `Vector(U8)` is bytes.
- Resources, sessions and subscriptions start as explicit ids/data (`Int`/`String` tokens) or
  host-maintained state. ABI 2 handles are a later feature and would need a network lifetime
  model, not just an ABI bump.

### Bytes

ABI 1 supplies in-memory wire shapes and validation, not a framing. Options:

| Option | What it reuses | Cost / limits |
| --- | --- | --- |
| **Laminar-generated codec** (recommended for the first version) | One pure Laminar module generated from the protocol types (or written by hand for a prototype), compiled into both Go and TS; hosts pass `Vector(U8)` | One implementation and one set of validation errors; hosts stay dumb byte pipes; encoding/decoding runs in Laminar, so measure it for large payloads |
| **Reuse schema transport bytes** (prototype shortcut) | `derive schema` + `Snapshot.lm` writer/decoder already in the repo; generated TS codec exists; add a Go codec only if the host needs one | Types must be schema-supported (records, lists, nominal sums, `Option`); 1 MiB / depth 64 cap; a Go codec does not exist yet unless codec lives in Laminar |
| **Host-native generated codecs** (later, if measured) | Extend existing Go/TS boundary generators to emit a JSON or binary serializer for the ABI 1 wire graph | Fast native Go/TS, but two implementations and parity tests; JSON needs explicit rules for 64-bit integers, floats and bytes |

Whatever the encoding, the rules should be explicit and tested across both sides: integers as
canonical decimal strings or fixed-width bytes (never JSON numbers for `Int`/`U64`), floats as
IEEE-754 bits (non-finite rejected, as ABI 1 does), bytes as length-prefixed or base64, unions as
case name plus positional payloads, records in field order. Decoders validate structure, UTF-8,
lengths and depth with paths and treat failures as protocol errors, never trusting the peer.
A protocol fingerprint (wire types, case names/arities, error rows, encoding version) is
generated for both sides and sent in a header/hello; a mismatch fails before dispatch. Both
sides being generated from the same source and built together makes mismatches a build/packaging
problem rather than a guess, but independent deployment still needs versioning; adding a union
case is breaking for old decoders unless unknown-case handling/version negotiation is designed.

## Suggested first prototype

The closest end-to-end proof needs no compiler change, only existing pieces and copies:

1. A tiny shared `Api.lm` (a request sum, a reply sum, a pure helper).
2. Server: use `go-http` as the shell; the handler reads `request.body` bytes, decodes with a
   shared Laminar codec (`derive schema`/`Snapshot`, or hand-written), dispatches to a handler
   module, encodes the reply/outcome into `response.body`. No Go codec generator.
3. Client: copy the `tea-ui` browser host and add a command port: when `update` returns
   commands, the host `fetch`es `/rpc`, assigns ids and feeds response bytes or transport
   failures back through a `Received` entry/message. Use `go-http`'s static files or a tiny
   proxy to serve the page.
4. Put a pure `Todo` module in `shared/` and import it from both roots to prove source sharing,
   placement and nominal identity.

That prototype answers the important unknowns (codec placement, command port, error/result
shape, copy cost) before any language or compiler design. Automation follows only what survives.

## Suggested order for the real feature

1. **Project/split manifest and placement check** (simple). Two side roots, directory/module
   placement, import rules, shared purity, stable project-relative source ids, a combined
   `check` command. No codegen.
2. **Protocol validation and fingerprint** (simple-to-complex). A declared protocol module of
   request/reply/message types; validate its types against the ABI 1 subset using the existing
   transfer policy; compute a cross-side fingerprint; clear diagnostics for blocked shapes.
3. **Codec generation** (complex). Generate one Laminar codec module per protocol from the wire
   graph (recommended), with canonical encoding, validation limits and tests on Go and TS. Keep
   the option of host-native codecs behind measurement.
4. **Transport shells** (complex). An HTTP command/send loop for the browser side and a request
   dispatch wrapper for the Go side (or minimal extensions to copies of `go-http`/`tea-ui`);
   end-to-end sample with shared types, outcome mapping and transport failures.
5. **Streaming sessions** (complex). WebSocket message sums, per-connection ordering,
   subscriptions, reconnect/resubscribe, bounded queues and backpressure; SSE first if only
   server push is needed.
6. **Later** (open): ABI 2 session/subscription handles; binary codec if measured; protocol
   evolution/version negotiation; `laminar dev` supervising both targets and restarting the Go
   server on change; a `remote` function declaration that compiles to these messages; direct
   suspending remote calls only if a future runtime contract makes them possible.

## Alternatives considered

| Option | Verdict |
| --- | --- |
| **Single checked program, compiler decides what is remote** | Reject for semantics. Useful only as a lint/migration suggestion; implicit RPC changes error rows, latency and wire constraints and is unsafe for secrets/bundle placement. |
| **One root with two targets / a split platform** | Reject initially. An app selects one platform and one target; the two sides need different contracts, entries, drivers and effects, and they deploy independently. Two roots reuse the existing checks; one root would only add compiler coupling. |
| **Transparent remote functions with promises/tasks** | Defer. Hosted ops are synchronous and TS scheduler runs to completion; would need a suspending boundary, TS async integration or generator coloring, plus transport failure in signatures. |
| **Cross-machine `Chan(a)` with `send`/`recv` blocking** | Reject. Local channel semantics are synchronous rendezvous inside one entry; ABI 1 rejects `Chan`; distributed channels need sessions, buffering, ordering, reconnect and backpressure as explicit protocol. |
| **gRPC/Protobuf/OpenAPI as the source of truth** | No for internal Laminar-to-Laminar. It duplicates types the compiler already has. Export a schema/OpenAPI view later for non-Laminar clients. |
| **Compile shared logic to Wasm once for both sides** | Unnecessary. Pure shared Laminar code already compiles to both targets; it still needs a network protocol for data, so this adds a runtime without removing the boundary. |

## Decisions and open questions

**Recommended decisions**

- Two ordinary app roots in one project; one Go platform, one `ts-browser` platform.
- Whole-module, explicit placement (`shared`/`server`/`client`); protocol messages are the only
  cross-side surface; no usage analysis deciding boundaries or generating RPCs.
- Host-driven async: HTTP request/reply first; WebSocket/SSE message streams for push later;
  Laminar code stays synchronous; "channels" are typed protocol messages, not `Chan` values.
- Protocol types live in shared Laminar modules and are validated against ABI 1's wire subset;
  failures are data; transport failures are explicit results.
- Start with a Laminar-side codec compiled to both targets; consider native Go/TS codecs only
  after measuring.
- Frontend host↔program boundary may use ABI 3 (`tea-ui` already does); the network contract
  remains ABI 1.

**Open**

- Message-sum protocol vs a `remote` function declaration that generates the same sums: start
  with sums; define per-operation error rows and correlation precisely when RPC stubs are added.
- Encoding: reuse schema bytes vs a new compact/binary ABI 1 format vs JSON; measure size, speed
  and debuggability. If JSON, settle integer/float/bytes rules before generating anything.
- Session state for long-lived sockets: pass a state value per frame, hold it in Go keyed by
  session, or add repeatable Go instances/lending.
- Error vocabulary: one protocol `Failure` union (one case per library, as in compound platforms)
  vs per-operation declared error rows; how transport errors appear in the frontend model.
- Protocol evolution across independently deployed client/server builds; handshake and
  unknown-case policy.
- Where the browser command port lives: a new RPC platform or extensions to `tea-ui`; likewise
  the Go dispatch shell versus `go-http`.
- Whether shared library packages may cross sides and how their placement is declared.

## Not done / limits of this spike

No codec, transport, compiler check or prototype was built or measured. The cost of Laminar-side
encoding, the right HTTP/JSON vs binary tradeoff, WebSocket framing on Go without dependencies,
and the ergonomics of the command port are all open until the prototype runs. The repository
facts cited are from the platform author guide, the boundary validator, and the existing
`go-http`, `tea-ui`, `worker-queue`, `async-cli` and distribution sources.
