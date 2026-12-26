# `go-chat`: a chat server

A chatroom server written in Laminar: accounts with passwords, multiple rooms, message history in
SQLite, clients over WebSockets. The platform `local:go-chat` has one adapter, `go-native`.

| Part | Where | What it does |
| --- | --- | --- |
| Application | `apps/chat.lm` | The protocol, the schema and SQL, authorization, session state |
| Contract | `platform/*.lm` | `Socket`, `Rooms`, `Db`, `Password`, `Log` |
| Host | `platform/host/go` | HTTP and WebSocket, room fan-out, bcrypt, SQLite (`modernc.org/sqlite`, no cgo) |

## Running it

The build is offline and uses vendored modules, so fetch them once (about 140 MB, not checked in):

```sh
(cd examples/platforms/go-chat/platform/host/go && go mod vendor)
bun run laminar build examples/platforms/go-chat/apps/chat.lm --target go --type-errors strict -o /tmp/go-chat
/tmp/go-chat/bin/program -addr 127.0.0.1:8080 -db chat.db
```

Open `http://127.0.0.1:8080` in two tabs and type `/register ada secret`, then `/join lobby`. The
command list is at the top of [`apps/chat.lm`](apps/chat.lm).

`bun test ./test/platforms/go-chat.test.ts` builds the server and drives it with real clients.

## How it is put together

- **One program instance per connection.** `session` runs for as long as the socket is open, and
  `Socket.receive` blocks its goroutine.
- **Session state is a value**, `[Guest, Member(user), InRoom(user, room), Done]`, passed to the next
  turn of a self tail call. The Go backend turns that into a loop. A connection cannot post without
  having reached `InRoom`.
- **Shared state is in the host** (room membership) **or SQLite** (everything else), because
  instances share nothing.

## Limits

This is a basic server, not a hardened one.

- No TLS: passwords cross the wire in the clear unless a proxy in front adds it.
- No rate limiting, so password guessing and message floods are not slowed beyond bcrypt's cost.
- A message sent while someone joins can reach them twice (live and in the replay), and two messages
  sent at the same moment can arrive out of id order. Clients can sort and de-duplicate by id.
- Rooms are public to every account. Passwords are per account, not per room.
- A password over 72 bytes ends the connection with `error internal error`.
- SQLite runs on one connection, so database work is serialized.

## What was awkward or missing in Laminar

Roughly in order of how much it would help a program like this.

### Libraries

1. **String operations.** `String` has only `charList`: no length, split, join, prefix test, trim or
   slice. `chat.lm` writes `splitWord`, `join`, `joinWith` and `skipSpaces` by hand, building strings
   one interpolation at a time, which is quadratic. `go-http` writes its own versions of the same.
2. **JSON** (or any serialization). The protocol is ad hoc text lines because of this, and message
   bodies cannot be framed safely for a richer client.
3. **List functions.** No `List.map` or `filterMap`, so every query result gets its own recursive
   decoder (`roomNames`, `replay`).
4. **Typed row decoding.** Rows are `List(List(Db.Value))`, matched by shape with a `_` fallback that
   silently skips a row the program did not expect. Deriving a decoder for a record type would fix
   both.
5. **Character classes.** `validName` is a chain of range comparisons.

### Language

6. **No line breaks around binary operators.** An expression cannot continue after a trailing `||`,
   nor start a line with one.
7. **Effect rows are repeated.** `setup` and `session` list their effects in `platform.lm`, and the
   driver lists them again on the callback parameter and on itself. An `alias` for a row would leave
   one place to edit.
8. **Checked errors are caught case by case.** The driver spells out `Constraint` and `Failed` even
   though it treats them alike.
9. **Only self tail calls are loops** (on Go). Writing the session as `guestLoop` and `roomLoop` that
   call each other would be clearer and would grow the stack for as long as the connection lasts.
   Nothing says whether a given call was compiled to a jump, so checking meant reading the Go.

### Platforms and tooling

10. **`laminar test` cannot test this application.** It picks `c-native` even with `--target go`, and
    stops because the platform has no C adapter, so not even `splitWord` can have a `test` block.
    Testing handlers would also need a way to supply fake hosted operations.
11. **`check` needs `--target go`** for the same reason: a platform with one adapter could default
    to it.
12. **Nested unions have no Go name.** Readable aliases exist only when a union is a whole parameter
    or result. `Db.Value` appears only inside lists, so [`names.go`](platform/host/go/names.go) spells
    its content hash, which changes whenever the type does.
13. **No shared state between instances.** Fan-out had to be written in Go. A Laminar version would
    need one long-running entry that owns the rooms and talks to per-connection tasks over channels
    (`demo-net` has channel services); that was not tried here.
14. **Third-party Go modules** must be vendored by hand before the first build.
