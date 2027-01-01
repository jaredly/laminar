# Shared state across connections: one long-running instance

Status: open. From the [go-chat README](../../examples/platforms/go-chat/Readme.md#what-was-awkward-or-missing-in-laminar)
(item 16); listed in the [standard-library plan](../done/standard-library-from-go-chat.md).

## Problem

go-chat runs one program instance per WebSocket connection: `serveSocket` in
[`platform/host/go/main.go`](../../examples/platforms/go-chat/platform/host/go/main.go) calls
`bindings.New(c)` for each accepted socket, and `platformSession` is the whole conversation.
Instances share no memory, so room membership and fan-out live in Go (`hub.go`), not in Laminar.

The language and runtime already show a pattern for shared mutable state without locks:
[`examples/servers/server-workers.lm`](../../examples/servers/server-workers.lm) and
[`examples/servers/server.lm`](../../examples/servers/server.lm) use one long-running program instance, detached
per-connection tasks, channels for handoff, and one task that owns the counter state; the
`demo-net` platform enables the Go scheduler and channel runtime services. That pattern was not
tried for go-chat, whose per-connection lifecycle and direct hosted `Socket`/`Rooms` operations
were chosen instead.

## Goal

Establish and demonstrate a supported way to keep shared application state across connections in
Laminar: one long-running program instance per process owns the state (or a task owns it and
others speak to it over channels), while each connection is served by its own task. Port go-chat's
room hub to this model, removing the need for host-side room bookkeeping, and document the
platform shape and any compiler support it needs.

## Work

1. **Spike the single-instance shape.** On a copy of go-chat (or a small fixture layered on
   `demo-net`'s runtime services), change the platform contract to a long-running entry with
   connection-level operations, for example `Socket.accept` returning a connection handle,
   `Socket.receive(conn)`, `Socket.send(conn, json)` and `Socket.close(conn)`, with the Go adapter
   using `"scheduler": true` and channel runtime services. Run one instance, accept connections
   in a loop, start a detached task per connection, and send/receive concurrently from those
   tasks. Record which parts already work (tasks, channels, hosted `!Async` operations, resource
   or linear connection handles) and where the compiler or lifecycle gets in the way.
2. **Settle the model.**
   - How a connection is represented across tasks (resource handle, `type linear Conn`, or a
     numeric handle with lens cleanup like `examples/servers/server.lm`) and how it is closed when a task
     ends or a client disconnects.
   - Simultaneous calls into one instance's hosted operations from several Go tasks: confirm the
     Go adapter's scheduler/concurrency rules, locking in the host, and cancellation of
     `receive`/`accept` on shutdown.
   - How the host starts the single instance, serves HTTP/upgrades to WebSocket, and shuts down
     (entry return, cancellation, waiting for detached tasks, instance destruction). If the
     current single-entry lifecycle cannot express this, write down the smallest compiler/host
     change needed and include it.
   - Whether room state is a value owned by one hub task, communicated over typed channels
     (join/leave/say requests carrying reply channels and broadcast events), or another
     channel-based arrangement. No shared mutable data across tasks.
3. **Move fan-out into Laminar.** Replace `Rooms.*` host operations and `hub.go` with Laminar
   room state in the single instance; keep the WebSocket transport, JSON parsing/printing and
   connection table in Go. Preserve the client protocol, history replay, who/join/leave/say
   behavior and the connection-closing rules; handle sends to departed clients silently.
4. **Tests and documentation.** Run the existing real-client integration test
   ([`test/platforms/go-chat.test.ts`](../../test/platforms/go-chat.test.ts)), add a concurrent
   multi-client test (simultaneous joins, leaves, messages, disconnects, replay), verify clean
   shutdown and bounded memory for long sessions, and document the pattern in the platform-author
   guide with a link to the server examples and go-chat.

## Design decisions to settle

- One instance + tasks + channels (recommended if the spike confirms it) versus a different
  multi-entry/host-owned-state model. A host-side mutex-protected room table is the status quo we
  are trying to remove, not the target.
- Whether the long-running entry is a new entry shape (`entryPolicy` or a `run`-forever entry) or
  an ordinary `single` entry that simply does not return; define shutdown semantics either way.
- Where the hub task lives: a detached task created in `main` with channels, or a state value
  threaded through a recursive accept loop with per-connection tasks sending messages to it.
- If compiler work is uncovered (for example resource placement on task boundaries, channel
  ownership of closures, effect rows for detached tasks, or task cleanup), split it into its own
  task rather than hiding it in the example refactor.

## Done when

- go-chat serves every connection from one program instance per process, and room membership and
  broadcast are implemented in Laminar with no host `hub` map.
- The existing real-client suite and a new concurrent-client test pass; shutdown leaves no leaked
  connection tasks or handles.
- The platform-author guide documents the single-instance shared-state pattern, and any compiler
  changes found are recorded or linked as follow-up tasks.
