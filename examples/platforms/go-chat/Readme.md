# `go-chat`: a chat server

A chatroom server written in Laminar: accounts with passwords, multiple rooms, message history in
SQLite, clients over WebSockets. The platform `local:go-chat` has one adapter, `go-native`.

| Part        | Where                                                                                            | What it does                                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Application | `apps/chat.lm`                                                                                   | The schema and SQL, authorization, session state                                                                                   |
| Rows        | `apps/Rows.lm`                                                                                   | Named-row alias matching and decoding through derived row schemas                                                                  |
| Protocol    | `apps/{Command,Event}.lm`                                                                        | What a client may send and receive, as types with `derive schema`                                                                  |
| Wire shape  | built-in `Json` and `Schema.encodeJson` / `Schema.decodeJson` (server); `apps/Wire.lm` (browser) | JSON text; a union case is `{"items": [...], "tag": "..."}`                                                                        |
| Contract    | `platform/*.lm`                                                                                  | `Socket`, `Rooms`, `Db`, `Password`, `Log`                                                                                         |
| Host        | `platform/host/go`                                                                               | HTTP and WebSocket, text frames with UTF-8 validation and size limits, room fan-out, bcrypt, SQLite (`modernc.org/sqlite`, no cgo) |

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
- `Db.exec`, `Db.query` and `Db.queryNamed` are `!Async`, so a command can be cancelled between its
  statements and left half done (joined to a room, say, with no history replayed). Nothing cancels a
  session today.

## What was awkward or missing in Laminar

### Serialization

`derive schema` does the typed half well: `Command` and `Event` are plain types, and decoding rejects
anything else with no parsing code here.

1. **The JSON wire is built in.** The compiler-supplied `Json` module is imported explicitly and
   needs no file loader. `Schema.decodeJson` turns a received text frame into a `Command` through
   the same typed decoder, and `Schema.encodeJson` turns an `Event` into text once for a send or a
   broadcast. Syntax failures and schema failures are distinct (`Failed("not JSON")` versus
   `Failed("not a command")`). The server app has no `Wire.lm` and the server platform has no `Json`
   module; the host only carries text and keeps UTF-8 frame validation and the transport size limit
   at the WebSocket edge. The browser client keeps its separate platform JSON helper and `Wire.lm`.
2. **The binary codec is also available.** `Schema.encodeBytes` and `Schema.decodeBytes` share the
   canonical layout with the JavaScript codecs, and record entries are named `Schema.InputField`
   records, so ordered and duplicate keys survive in memory. This platform uses JSON text instead.
3. **Database rows decode through a derived schema when the query is named.** `Db.queryNamed`
   returns the column names once per result set (SQL aliases included) and every row in result
   order. `apps/Rows.lm` matches aliases to the fields of derived row records in any column order,
   checks that every row has one cell per column, maps SQL NULL to `None` for an optional field and
   to a validation failure for a required one, and decodes the rows with `List.tryMap` and
   `Schema.decode`. Failures carry the zero-based row index and the schema field path and are
   raised as `Failed`, so the driver treats a shape mismatch like any other database error. Replay
   decodes every row before sending any event, so a late failure sends no partial history. The
   positional `Db.query` stays where one fixed shape reads clearly (`storedHash`, `roomExists`,
   `say`).

### Language and libraries

4. **List operations** are built in (`List.map`, `filterMap`, `all`, `tryMap`), so list conversions
   no longer need their own recursive functions.
5. **String operations** are built in (`charCount`, `byteCount`, `split`, `join`, `stripPrefix`),
   replacing the hand-written scans and splits.
6. **Character classes** are built in (`Char.isAsciiAlpha`, `isAsciiDigit`, `Char.isAsciiAlnum`), so
   `validName` uses `String.charCount` and `List.all`.
7. **No line breaks around binary operators.** An expression could not continue after a trailing
   `||`, nor start a line with one; now it can (`test/operator-line-breaks.test.ts` covers the
   rule).
8. **Effect rows are repeated.** `setup` and `session` list their effects in `platform.lm`, and the
   driver lists them again on the callback parameter and on itself.
9. **Checked errors were caught case by case.** `Driver.start` treats `Constraint` and `Failed` alike
   but had to spell out an arm for each; now one arm takes both, as `Constraint(m) | Failed(m) -> ...`
   (`test/or-patterns.test.ts` covers the rules).
10. **Only self tail calls are loops** (on Go). Writing the session as `guestLoop` and `roomLoop` that
    call each other would grow the stack for as long as the connection lasts.

### Platforms and tooling

11. **`laminar test` cannot test this application.** It picked `c-native` even with `--target go`,
    and stopped because the platform has no C adapter, so not even a `Command` round trip could have
    a `test` block. It now infers the single Go adapter (or takes `--target reference`) and runs pure
    tests in-process. Testing handlers still needs a way to supply fake hosted operations.
12. **`check` needs `--target go`** for the same reason; it now infers the single adapter.
13. **Nested types had no Go name.** Readable aliases existed only when a union was a whole
    parameter or result, so the adapter spelled content hashes for `Db.Value` and `Db.NamedRows`.
    Declared types are now generated under their names (`DbValue`, `DbNamedRows`).
14. **No shared state between instances.** Fan-out had to be written in Go. A Laminar version would
    need one long-running entry that owns the rooms and talks to per-connection tasks over channels
    (`demo-net` has channel services); that was not tried here.
15. **Third-party Go modules** had to be vendored by hand before the first build; `laminar deps`
    now prepares them (and `build` names that command when the vendor tree is missing).
