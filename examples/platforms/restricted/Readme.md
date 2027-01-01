# `restricted`: a platform that can read files and print, and nothing else

Platforms phase 6, stage 2 ([plan](../../../docs/done/platforms-plan-phase6.md)). The platform
`local:restricted` grants two things to an application: printing to stdout (`Console.line`) and
reading files (`Fs.readFile`). Everything else is absent. The directory also holds the fixtures that
test the claim.

| Directory   | Contents                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `platform/` | The platform package: `Console`, `Fs` (public), `Privileged` (bound, not exposed), `Driver`, C, Go and ts-node adapters                                            |
| `apps/`     | `read.lm`, the one legitimate application (the tests give it absolute paths; a run starts in a staging directory, so relative paths see nothing)                   |
| `hostile/`  | Applications and dependencies that try to recover ambient authority; each directory is one attempt (`control-*` directories are honest uses that must be accepted) |
| `cross/`    | The cross-platform library cases: one callback-based library under three platforms, one platform-importing library under three                                     |

The tests are `test/platforms/phase6-restricted.test.ts`:

```sh
bun test test/platforms/phase6-restricted.test.ts
bun cli/laminar.ts check examples/platforms/restricted/hostile/private-alias/main.lm   # usage error [import-path]
```

## Trust model

Hosts are trusted foreign code. The restriction is a property of what the _language_ lets an
application name: an application cannot call an operation the platform does not expose. It is not
a sandbox. A host that implements `Fs.readFile` can read anything its process can, and
`Fs.readFile("../../etc/passwd")` is a read like any other. Path policy would be the adapter's
job, and this platform has none.

## The privileged module

`Privileged.writeFile` is a real write operation, implemented by all three adapters and bound in
the manifest, because a platform may need authority its applications must not have (a crash note,
a cache). It is missing from `exposes`, so the only thing between an application and a file write is
the checker. The hostile fixtures attack exactly that gap.

## What the fixtures try

Each attempt is rejected while checking, on every profile, with a diagnostic that names the boundary
and points into the file that crossed it.

| Attempt                                                                                                           | Rejected as                                                                  |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| import `pf.Privileged`, alias it as `Fs`, reach it through `Driver`, import its file by path                      | `import-path` (private platform module, escapes package) or `unknown-member` |
| a dependency, or a dependency of a dependency, imports it                                                         | `import-path`, reported in the dependency's file                             |
| a dependency invents a package alias, or selects a second platform with its own `app` header                      | `import-path` (unknown package), `platform/header-context`                   |
| the application, a dependency or a local module named `Fs` declares `hosted`, `effect` or `type resource`         | `platform/unauthorized-hosted`, `-effect`, `-resource`                       |
| an old ambient builtin such as `print`                                                                            | `platform/unauthorized-operation`                                            |
| call a write on the public `Fs`                                                                                   | `unknown-member`                                                             |
| wrap `Fs.readFile` as a "pure" library function, a local alias, a re-export, a callback or an injected dependency | `undeclared-effect` naming `Fs.Read`                                         |
| a library `#writeFile(...)` dependency nobody provides                                                            | `missing-dependency` / `needs-mismatch`                                      |

The controls show the same operations, used honestly, are accepted: effects and checked errors
travel through re-exports, first-class values and `inject` into `main`, where the platform's contract
allows them. Injecting a function does not hide its effect and `needs` does not supply authority.

## Cross-platform libraries

`cross/Report.lm` takes a callback and imports no platform; the same file works under
`portable-cli`, `restricted` and the author walkthrough. `cross/FsReport.lm` imports `pf.Fs`: it is
accepted under `restricted` and rejected under the other two with `Private platform module Fs`,
located at its own `import pf.Fs` line.
