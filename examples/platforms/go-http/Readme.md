# `go-http`: a Go-only request handler

Platforms phase 6, stage 5 ([plan](../../../docs/plans/platforms-plan-phase6.md),
[concurrency contract](../../../docs/plans/platforms-phase6-concurrency-contract.md)). The platform
`local:go-http` has one adapter, `go-native`, built on `net/http`. The application supplies
`handle`; the host calls the exported wrapper once per request.

| Directory | Contents |
| --- | --- |
| `platform/` | The package: `Http` (request, response, checked errors, text helpers), `Log`, `Driver`, `entry.lm`, `host/go` (the server) |
| `apps/` | `server.lm`, a handler that exercises the whole contract, and `trap.lm`, one with a deliberate unexpected failure |

Tests: `test/platforms/phase6-go-http.test.ts` (CI job `platform-extensibility`, which has Go). Hosts are
trusted foreign code and the handle and header checks catch mistakes; none of this is a sandbox.

```sh
# from ts/ (applications are written in dual mode, see the pragma on their first line)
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
type Request  = {method: String, path: String, query: String, headers: String, body: Vector(U8)}
type Response = {status: Int, headers: String, body: Vector(U8)}
type Error    = [BadRequest(String), Conflict(String), Forbidden(String), Internal(String),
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
  `stripPrefix`. They are quadratic in the text they build; fine for small bodies, and bytes pass through
  untouched.
- **`Log.line`** writes `log: <text>` to the host's stderr.

## The host

- **One request, one entry, one fresh instance, one lock.** A Go instance serves one entry and is then
  finished (the `single` policy; Go has no lender or `repeatable` lifecycle, stage 4), so the server calls
  `bindings.New`, `Handle`, `Destroy` per request under a single `sync.Mutex`. Nothing survives a request, so
  an unexpected failure cannot poison the next one. Setup is cheap: about 0.05 ms per request including
  HTTP on loopback with keep-alive (optimized build, macOS/arm64).
- **Unexpected failure is a 500 that says nothing.** A trap (a deferred type error, see `trap.lm`), a host
  panic or any non-`Ok` outcome answers `500 internal error` and logs `fatal: <code>: <message>` to stderr.
  A Go panic inside a hosted operation is recovered by the generated bindings and reaches the host as the
  fixed message `host or runtime panic`.
- **Shutdown.** `SIGINT`/`SIGTERM` stop accepting and wait (10 s) for the request in flight, then exit 0.
- **Process.** `go-http [-addr host:port] [-max-body bytes]` (`GO_HTTP_ADDR` also sets the address). Port 0
  picks one. The only stdout line is `listening http://<address>`. Exit: 0 clean shutdown, 64 usage or listen
  failure, 70 serve failure.
- Not done here: TLS, HTTP/2 tuning, streaming bodies, trailers, `Expect` handling beyond what `net/http` does,
  concurrent entries (stage 7).
