# Prepare third-party Go modules without hand-running `go mod vendor`

Status: done. `laminar deps <app.lm> [--target go]` downloads and vendors with idempotent offline freshness checks; assembly stays offline and its missing-vendor diagnostic names the exact command. From the [go-chat README](../../../examples/platforms/go-chat/Readme.md#what-was-awkward-or-missing-in-laminar)
(item 17); listed in the [standard-library plan](../standard-library-from-go-chat.md).

## Problem

A Go platform that uses third-party modules must have them vendored by hand before the first
build. The README's instructions for go-chat are:

```sh
(cd examples/platforms/go-chat/platform/host/go && go mod vendor)
bun run laminar build examples/platforms/go-chat/apps/chat.lm --target go --type-errors strict -o /tmp/go-chat
```

The assembly policy is deliberately offline and reproducible: `inspectGoModule` in
[`src/boundary/assemble/inputs.ts`](../../../src/boundary/assemble/inputs.ts) rejects a module with
external `require`s but no `vendor/modules.txt` (`assembly/go-vendor-required`), and the Go
assembly environment forces `GOWORK=off`, `GOTOOLCHAIN=local`, `GOPROXY=off`, `GOSUMDB=off`,
`CGO_ENABLED=0` and empty `GOFLAGS` (see
[`docs/host-bindings-assembly.md`](../../host-bindings-assembly.md)). Vendored contents are
fingerprinted build inputs. The go-chat integration test works around the missing step with an
ad-hoc `go mod vendor` call in `beforeAll`.

The vendor tree is large (go-chat's modules are about 140 MB and not checked in), so every fresh
checkout or platform package hits the same manual step, and the error message only says to vendor
before assembling.

## Goal

Make preparing a Go platform's third-party modules a first-class, scriptable step, while keeping
assembly itself offline, deterministic and fingerprint-driven.

## Design decisions to settle

- **Separate prepare from build.** Keep `assemble`/`build` network-free. Add an explicit command
  such as `laminar deps <app.lm> --target go` (or a documented `laminar prepare` step) that finds
  the selected platform's Go module, populates the module cache/download and runs
  `go mod vendor` with controlled environment and spawn-argument invocation (no shell). Decide
  whether `laminar build --fetch` is also offered as an opt-in convenience; never fetch in the
  default offline path.
- **Generated package during vendoring.** `go mod vendor` scans imports in the package tree; the
  generated `laminar_generated/bindings` package may not exist yet on a fresh checkout (see the
  comment in [`test/platforms/go-chat.test.ts`](../../../test/platforms/go-chat.test.ts)). Decide
  how preparation makes the scan see those imports without leaving tool-generated files behind
  that would be mistaken for authored input.
- **Environment and toolchain.** Reuse the Go toolchain probe/resolver and security checks
  (`GOTOOLCHAIN=local`, `GOWORK=off`, no `replace`/`toolchain` directives), but preparation is
  precisely the step allowed to use the network/proxy; make that explicit in the command name/help
  and errors. Handle missing `go`, module checksum failures and read-only package directories
  clearly.
- **Vendor ownership and caching.** The vendor tree is an input to assembly and is fingerprinted;
  document whether it is checked in or generated (go-chat says not checked in). Re-running
  preparation should be idempotent and only touch the vendor tree when `go.mod`/`go.sum`
  require it; consider a clear message when it is stale. Ensure changing a dependency version
  changes the vendor fingerprint and therefore the build cache key.
- **Diagnostics.** When `assembly/go-vendor-required` fires, name the exact command to run for
  this platform/app, not just "vendor the module tree before assembling". Keep a clear error when
  preparation itself cannot run offline.

## Scope

- CLI command/flag and platform-project wiring for locating the Go module and its toolchain;
  assembly stays unchanged except for the better diagnostic and any extraction shared with
  preparation.
- Update go-chat README and test harness to use the new step instead of `cd ... && go mod vendor`.
- Tests: fixture module with an external requirement (or a mocked tool invocation where network
  is unavailable) shows the missing-vendor diagnostic, preparation produces `vendor/modules.txt`
  and a successful offline build afterward, re-running is idempotent, version changes invalidate
  the build fingerprint/cache, and assembly never invokes a fetch. Platform-author and
  host-bindings-assembly docs updated.

## Done when

- A fresh go-chat checkout can prepare its Go modules with one documented Laminar command and
  then build offline, with no manual `cd`/`go mod vendor`.
- Builds remain offline and reproducible and vendor changes are reflected in fingerprints.
- The missing-vendor error names the preparation command; preparation failure modes have clear
  diagnostics; targeted tests cover the flow.
