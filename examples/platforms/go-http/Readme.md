# `go-http`: a Go-only request handler

Platforms phase 6, stage 5 ([plan](../../../docs/done/platforms-plan-phase6.md),
[concurrency contract](../../../docs/done/platforms-phase6-concurrency-contract.md)). The platform
`local:go-http` has one adapter, `go-native`, built on `net/http`. The application supplies
`handle`; the host calls the exported wrapper once per request.

| Directory   | Contents                                                                                                                   |
| ----------- | -------------------------------------------------------------------------------------------------------------------------- |
| `platform/` | The package: `Http` (request, response, checked errors, text helpers), `Log`, `Driver`, `entry.lm`, `host/go` (the server) |
| `apps/`     | `server.lm`, a handler that exercises the whole contract, and `trap.lm`, one with a deliberate unexpected failure          |

Tests: `test/platforms/phase6-go-http.test.ts` (CI job `platform-extensibility`, which has Go). Hosts are
trusted foreign code and the handle and header checks catch mistakes; none of this is a sandbox.

```sh
# from ts/
bun cli/laminar.ts build examples/platforms/go-http/apps/server.lm --target go -o /tmp/go-http
/tmp/go-http/bin/program -addr 127.0.0.1:8080 &       # prints `listening http://127.0.0.1:8080`
curl -i http://127.0.0.1:8080/greet/Zo%C3%AB          # héllo, Zoë
curl -i --data-binary 'héllo' http://127.0.0.1:8080/echo
bun cli/laminar.ts check examples/platforms/go-http/apps/server.lm --target native
# usage error [platform/unsupported-adapter]: Platform local:go-http has no adapter for profile c-native;
#   supported: local:go-http/go-native (go-native)
```

(`laminar run` also works but buffers the program's output until it exits, so a server is built and
started directly.) The only supported target is `--target go`. Every other target is rejected while the manifest is read,
before any toolchain is probed, with the platform's support list.

## Contract

```text
platform "local:go-http"
requires { handle :: (mut Http.Request) ={Http.Error, !Log.Write}> Http.Response }
exposes [Http, Log, Driver]
```

```text
alias Request  = {method: String, path: String, query: String, headers: String, body: Vector(U8)}
alias Response = {status: Int, headers: String, body: Vector(U8)}
alias Error    = [BadRequest(String), Conflict(String), Forbidden(String), Internal(String),
                 MethodNotAllowed(String), NotFound(String)]
```

Both are closed records, the only shape the wire carries (a list of header records is not transferable),
so headers are one string of `name: value` lines separated by `\n`:

- **Request.** `method`; `path` percent-decoded; `query` raw (no `?`); `headers` one line per value, names
  lower-cased and sorted, `host` included; `body` the bytes (at most `-max-body`, default 1 MiB). Anything
  that is not valid UTF-8 in the method, path, query or a header value cannot be a Laminar string: the host
  answers `400` and the program does not run. The body is bytes and never inspected.
- **Response.** `status` 200..599; header lines parsed by the host, repeated names allowed; `body` bytes. The
  host sets `Content-Length`; a response without `content-type` is `application/octet-stream` (Go never sniffs).
  A status outside 200..599, a line without a colon, a bad header name, a control character, or a header the host
  owns (`connection`, `content-length`, `keep-alive`, `proxy-connection`, `te`, `trailer`, `transfer-encoding`,
  `upgrade`) is a `500` from the host (`internal error`, the reason on stderr), not a crash.
- **Checked errors.** The driver catches every error of `handle` and returns data (the wrapper never throws):
  `BadRequest` 400, `Forbidden` 403, `NotFound` 404, `MethodNotAllowed` 405, `Conflict` 409, `Internal` 500,
  each with its message as a `text/plain; charset=utf-8` body.
- **`Http` helpers** are ordinary Laminar: `text(status, body)`, `encode`/`decode` (UTF-8; `decode` throws
  `BadRequest` for overlong forms, surrogates, truncation and code points above U+10FFFF), `header(headers, name)`,
  `stripPrefix`. Header lookup uses `String.split` and `String.stripPrefix`; `decode` is quadratic in
  the text it builds, which is fine for small bodies, and bytes pass through untouched.
- **`Log.line`** writes `log: <text>` to the host's stderr.

## The host

- **One request, one entry, one fresh instance.** The adapter keeps the default `single`
  policy, under which an instance serves one entry and is then finished, so the server calls
  `bindings.New`, `Handle`, `Destroy` per request. Nothing survives a request, so an unexpected failure
  cannot poison the next one. Setup is cheap: about 0.05 ms per request including HTTP on loopback with
  keep-alive (optimized build, macOS/arm64).
- **Concurrency is an opt-in: `-concurrency N`** (stage 7; default 1). A request takes one of N slots for the
  whole entry, so with the default the server is sequential, exactly as in stage 5, and with `N > 1` up to N
  requests run at once, each on its own instance (further requests wait for a slot). No manifest field and no
  compiler support are involved; the program is unchanged. An entry or `Destroy` on an instance that is running
  is `LifecycleError` whatever N is (tested from inside the entry and from another goroutine).
- **Shared host state.** The only state instances share is stderr (`Log.line`): its mode is _synchronized_, one
  lock per line, so lines never interleave. The instance counters are atomics. No handle, borrow or resource
  crosses an entry (there is none).
- **Unexpected failure is a 500 that says nothing.** A trap (a deferred type error, see `trap.lm`), a host
  panic or any non-`Ok` outcome answers `500 internal error` and logs `fatal: <code>: <message>` to stderr.
  A Go panic inside a hosted operation is recovered by the generated bindings and reaches the host as the
  fixed message `host or runtime panic`.
- **Shutdown.** `SIGINT`/`SIGTERM` close the listener at once and wait for every request in flight, up to
  `-grace` (default 10 s), then print `shutdown: instances created=N destroyed=M live=K` on stderr and exit 0.
  An entry that has not returned when the grace period ends cannot be interrupted: it is reported
  (`shutdown: K entry abandoned`), its instance counts as live and the exit status is **71**.
- **Process.** `go-http [-addr host:port] [-max-body bytes] [-concurrency n] [-grace duration]` (`GO_HTTP_ADDR`
  also sets the address). Port 0 picks one. The only stdout line is `listening http://<address>`. Exit: 0 clean
  shutdown, 64 usage or listen failure, 70 serve failure, 71 shutdown with an entry abandoned.
- Not done here: TLS, HTTP/2 tuning, streaming bodies, trailers, `Expect` handling beyond what `net/http` does,
  a cancellation poll for handlers (the contract adds one only with a measured need; `worker-queue` has it),
  Linux (stage 7's tests ran on macOS/arm64 only; CI is the first Linux run).

Stage 7 tests: `test/platforms/phase6-concurrency.test.ts` (a barrier proves overlap, the cap, failure cleanup,
shutdown with entries in flight, an entry that never returns). Host-triggered callbacks:
[`worker-queue`](../worker-queue/Readme.md).
