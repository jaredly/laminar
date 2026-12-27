# `go-chat`: a chat server

A chatroom server written in Laminar: accounts with passwords, multiple rooms, message history in
SQLite, clients over WebSockets. The platform `local:go-chat` has one adapter, `go-native`.

| Part | Where | What it does |
| --- | --- | --- |
| Application | `apps/chat.lm` | The schema and SQL, authorization, session state |
| Protocol | `apps/{Command,Event}.lm` | What a client may send and receive, as types with `derive schema` |
| Wire shape | `apps/Wire.lm` | Between `Json` and `Schema.Input`: a union case is `{"tag": ..., "items": [...]}` |
| Contract | `platform/*.lm` | `Json`, `Socket`, `Rooms`, `Db`, `Password`, `Log` |
| Host | `platform/host/go` | HTTP and WebSocket, JSON parsing and printing, room fan-out, bcrypt, SQLite (`modernc.org/sqlite`, no cgo) |

## Running it

The build is offline and uses vendored modules, so fetch them once (about 140 MB, not checked in).
`laminar deps` is the explicit network step: it downloads the module cache and runs `go mod vendor`,
and leaves the vendor tree alone when it is already current:

```sh
bun run laminar deps examples/platforms/go-chat/apps/chat.lm --target go
bun run laminar build examples/platforms/go-chat/apps/chat.lm --target go --type-errors strict -o /tmp/go-chat
/tmp/go-chat/bin/program -addr 127.0.0.1:8080 -db chat.db
```

`check` and pure test blocks need no Go toolchain or vendor tree:

```sh
bun run laminar check examples/platforms/go-chat/apps/chat.lm
bun run laminar test examples/platforms/go-chat/apps/chat.lm
```

Open `http://127.0.0.1:8080` in two tabs and type `/register ada secret`, then `/join lobby`. The
page turns what is typed into a [`Command`](apps/Command.lm). Over the socket that is, for example,
`{"tag": "Join", "items": ["lobby"]}`.

`bun test ./test/platforms/go-chat.test.ts` builds the server and drives it with real clients.

## The Laminar browser client

Build the client and start the Go executable with its `dist` directory. This serves the client and
`/ws` from the same origin.

```sh
bun run laminar build examples/platforms/go-chat/apps/browser.lm --target ts-browser --type-errors strict -o /tmp/go-chat-browser
/tmp/go-chat/bin/program -addr 127.0.0.1:8080 -db chat.db -client-dir /tmp/go-chat-browser/dist
```

Open [the chat client](http://127.0.0.1:8080/chat), click **Connect**, then use `/register name password`
or `/login name password`. Use `/join lobby` and type a message. Open a second tab with another account
to see messages arrive while the first client waits for input.

- [`apps/browser.lm`](apps/browser.lm) races the WebSocket handshake against an eight-second deadline.
  **Disconnect** cancels the handshake or both live session tasks. `/quit` sends `Quit` and cancels the
  read. A server close cancels the pending form input.
- [`BrowserInput.lm`](apps/BrowserInput.lm) parses slash commands. The browser app uses the server's
  [`Command`](apps/Command.lm), [`Event`](apps/Event.lm), and [`Wire`](apps/Wire.lm) modules to encode
  commands and validate incoming events. It enforces the server's UTF-8 frame limit before sending
  and formats messages, checked errors, and server rejections for the transcript.
- The [custom browser platform](client/platform/platform.lm) supplies raw WebSocket frames, generic
  JSON conversion, page events, and timers. Its waits use the scheduler's `AbortSignal` to remove
  listeners and clear timers.
- Click **Connect** again to start a fresh session. The original page is available at `/`.

`bun test ./test/platforms/go-chat-browser.test.ts` compiles the client and exercises the task races
with scripted WebSocket events.

## How it is put together

- **One program instance per connection.** `session` runs for as long as the socket is open.
  `Socket.receive` is `!Async`, so a program can start tasks beside it or cancel it.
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
- A password over 72 bytes ends the connection with no reply.
- SQLite runs on one connection, so database work is serialized.
- `Db.exec` and `Db.query` are `!Async`, so a command can be cancelled between its statements and
  left half done (joined to a room, say, with no history replayed). Nothing cancels a session today.

## What was awkward or missing in Laminar

### Serialization

`derive schema` does the typed half well: `Command` and `Event` are plain types, and decoding rejects
anything else with no parsing code here. The gap is between `Schema.Input` and a host:

1. **No text or JSON codec.** `Schema.decodeBytes` reads the binary form, but there is no
   `encodeBytes` (`tea-ui` carries its own writer) and nothing for JSON. This platform passes its own
   `Json` type across the boundary and converts it in `Wire.lm`, which any other platform would have
   to repeat.
2. **`Schema.Input` cannot cross a host boundary**, because its record case holds tuples
   (`boundary/unsupported-tuple`). If it could, the host could convert it directly.
3. **Database rows** are still matched by shape (`roomNames`, `replay`), with a `_` arm that silently
   skips a surprise. Decoding rows through a derived schema looks possible if `Db.query` also returned
   column names; not tried.

### Language and libraries

4. **No `List.map` or `filterMap`**, so each list conversion is its own recursive function (four in
   `Wire.lm` alone).
5. **Few string operations.** `String` has only `charList`: no length, split or join. The typed
   protocol removed most of the need here; `go-http` still writes its own.
6. **Character classes.** `validName` is a chain of range comparisons.
7. **No line breaks around binary operators.** An expression could not continue after a trailing
   `||`, nor start a line with one; now it can (`nameChars` uses leading `||` breaks and
   `test/operator-line-breaks.test.ts` covers the rule).
8. **Effect rows are repeated.** `setup` and `session` list their effects in `platform.lm`, and the
   driver lists them again on the callback parameter and on itself.
9. **Checked errors are caught case by case.** The driver spells out `Constraint` and `Failed` even
   though it treats them alike.
10. **Only self tail calls are loops** (on Go). Writing the session as `guestLoop` and `roomLoop` that
    call each other would grow the stack for as long as the connection lasts.

### Platforms and tooling

11. **`laminar test` cannot test this application.** It picked `c-native` even with `--target go`,
    and stopped because the platform has no C adapter, so not even a `Command` round trip could have
    a `test` block. It now infers the single Go adapter (or takes `--target reference`) and runs pure
    tests in-process. Testing handlers still needs a way to supply fake hosted operations.
12. **`check` needs `--target go`** for the same reason; it now infers the single adapter.
13. **Nested types have no Go name.** Readable aliases exist only when a union is a whole parameter or
    result, so [`names.go`](platform/host/go/names.go) spells content hashes for `Db.Value` and
    `Json.Member`.
14. **No shared state between instances.** Fan-out had to be written in Go. A Laminar version would
    need one long-running entry that owns the rooms and talks to per-connection tasks over channels
    (`demo-net` has channel services); that was not tried here.
15. **Third-party Go modules** had to be vendored by hand before the first build; `laminar deps`
    now prepares them (and `build` names that command when the vendor tree is missing).
