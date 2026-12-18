# Implicit `main` and a default platform

Status: Done. Part 1 (Phases 0–5) and Part 2 (Stages A–C) landed.
Request: [`docs/tasks/implicit-main.md`](../tasks/implicit-main.md).

> **Historical note:** the implicit `main` described here has since been retired.
> [`docs/plans/retire-implicit-main.md`](../plans/retire-implicit-main.md) replaced it with
> document cells and a synthesized entry that drops every value, and removed the standalone
> mode this plan's last phase introduced.

## Goal

Unify the two file modes. Before Part 1, a file without a platform was a *script*: top-level
expressions ran in order and the last one was printed. A file with a platform was an
*application*: it defined `main` (or whatever the contract asked for) and had no executable top
level. The request is to make the script shape available everywhere:

- **Implicit main.** If a platform expects a `main` function, the file does not define `main`,
  and the file has top-level expressions, those expressions become the body of `main`. The last
  expression is the result and has to fit the contract's return type. Only for a `main` that takes
  no arguments.
- **Default platform.** A file with no platform header behaves as if it selected a default
  platform (probably `demo-io`), so a script is just an application whose `main` is implicit.

The two parts are very different in size. Part 1 is a contained checker/linker change that ships on
its own. Part 2 touches the reference evaluator, `test`, the web playground and the compatibility
platform, and has open design choices. Do Part 1 first; Part 2 is staged behind explicit decisions
(see [Decisions](#decisions-and-open-questions)).

## Behavior before Part 1 (verified 2026-12-10)

Probed with `demo-io` apps (`bun cli/laminar.ts check ...`):

| File | Result today |
| --- | --- |
| `app {pf: platform "./platforms/demo-io"}`, `import pf.Console`, then `Console.print("hi")` and `1 + 2`, no `main` | Two errors: `uncaught-error` "Nothing catches IoError" at the expression (it is checked as a stand-alone entry expression with an empty throws row), and `unbound-name` for `main` at `fn platformRun() { Driver.run(main) }`. The second points into the linked `entry.lm` text, which the user never wrote. |
| `fn main() { Console.print("hi") }` plus a top-level `Console.print("extra")` | The same `uncaught-error` on the extra expression. If it did not throw it would pass the check and never run: compiled targets root `platformRun`, not the last expression. |
| No header: `1` then `1 + 2` | `run --target reference` prints `3`. |

So before Part 1, top-level expressions in platform files were checked as script entries and
could end up silently dead. Implicit main replaces that accident with a rule.

Relevant machinery (paths from the research pass; confirm line numbers before editing):

- **Header and AST.** `app { pf: platform "../path" }` is an `app-header` item
  (`src/frontend/laminar.cst:803-818`, `src/frontend/ast.ts:140-158`). A contract's
  `requires { main :: <fn type> }` becomes `Requirement {kind: 'value', name, ann}`; for a function
  type, `ann.args.length` is the arity.
- **Linking.** `prepareProject` (`src/platform-project.ts:303`) calls `linkApplication` (`:271`),
  which inserts `import pf.<module>` after the header and appends the platform's `entry.lm` to
  the end of the root text. `entry.lm` defines `platformRun() { Driver.run(main) }` and ends with a
  bare `()`.
- **Checking.** `preparePlatformProject` (`src/platform.ts:629`) validates headers, loads modules
  with `platformModuleOptions`, then `checkPlatformApplication` (`:522`) finds each requirement
  *by name in the root scope* (`platform/missing-requirement` if absent) and checks it by
  appending a synthetic `platformCheckN(main)` probe. Mismatches are relabelled `required main
  interface` at the definition.
- **Module loading.** `src/modules.ts:235-340` parses each source, expands hosted declarations
  and validates headers. This is where root items are first available as an AST for a platform
  application.
- **Item preparation.** `prepareFile` (`src/frontend/dependencies.ts:170`) takes items and an
  optional `transform` hook. A top-level expression is any item that is not a named `fn`, `decl`,
  type declaration, `impl`, `const`, `derive`, `test`, `rejects`, `import` or header. Sequencing in
  a block is `{type: 'let', pat: {type: 'drop'}, value, body}`.
- **Script mode.** A file without an `app` header selects no platform. Top-level expressions
  are checked as `'use'` units. The reference runner executes them in order and prints only
  the last result. Some compiled targets root only the last expression. Scripts and explicit
  platform apps still take separate paths in `cli/laminar.ts`.
- **Platforms.** `demo-io`, `async-cli` and `portable-cli` all require a zero-argument `main`.
  `image-draw` requires `main :: (Config, ~Canvas) ...` and is **not eligible**. `demo-io`
  provides explicit `Console`, `File`, and `Random` operations; it does not display the
  result of `main` automatically.

## Part 1: implicit main for platform applications

### Rules

1. **Eligibility.** The root file of an explicit-platform application, when the contract has a
   value requirement named `main` and:
   - the file has no top-level `fn main` (or `decl main`), and
   - the file has at least one top-level expression.
   Otherwise nothing changes: no expressions gives today's `platform/missing-requirement`.
2. **Arguments.** If the contract's `main` has arguments, report `platform/implicit-main-args`
   at the first top-level expression: "This platform's `main` takes arguments, so it cannot be
   implicit. Define `fn main(...)`." No attempt to bind arguments by name.
3. **Body.** The expressions, in file order, become `fn main() { e1; e2; ...; en }`. Earlier
   values are discarded exactly as in any block. The last expression is the result, even if
   definitions follow it. Definitions, types, constants, `test` and `rejects` items stay at the
   top level and are visible to the body (and to each other) as before.
4. **Types and rows come from the contract.** Result type, throws row, effects and dependency row
   are checked by the existing `checkPlatformApplication` probe; the implicit `main` is an
   ordinary function there. A script ending in `1 + 2` on a platform whose `main` returns `()` is a
   result-type mismatch with the `required main interface` label.
   In defer mode the landed throws coercion applies unchanged, so an error outside the contract's
   throws row becomes a fatal uncaught error rather than a type error
   (see [`allow-toplevel-errors`](../done/allow-toplevel-errors.md)).
5. **`main` and expressions together.** If the file defines `main` *and* has top-level
   expressions, report `platform/unreachable-top-level-expression` at the first expression
   ("top-level expressions in this application never run; `main` is defined at line N"),
   in every mode. This replaces today's silent dead code. See the decision on strictness below.
6. **Only the application root.** Imported modules are untouched. Type modules still reject
   expressions (`module-expression`). Platform contracts still reject non-header bodies.
7. **Appended link source is not user code.** `entry.lm` ends in `()`, which is a top-level
   expression. It, and the probe code `checkPlatformApplication` appends, are excluded by source
   offset (see below).

### Design

**Rewrite the AST, not the text.** A text rewrite would have to move source between positions,
shifting every location after it and leaving diagnostics pointing at the wrong code, which is
already a known annoyance of linking (`docs/platform-author-guide.md:360-367`). Building the
function from the original nodes keeps every `loc`, so errors inside the script point at the script.

New module `src/implicit-main.ts`:

```ts
export type ImplicitMainResult =
    | { kind: 'none' }                                   // not eligible; items unchanged
    | { kind: 'wrapped'; items: TopItem[]; loc: number } // loc of the synthesized main
    | { kind: 'error'; code: string; message: string; loc: number };

export function wrapImplicitMain(
    items: readonly TopItem[],
    options: { arity: number; linkStart: number },
): ImplicitMainResult;
```

- Expression items are those that are not definitions (list above) and have `loc < linkStart`.
- Build `{type: 'fn', name: 'main', args: [], body, loc: first.loc}` where `body` folds the
  expressions right-to-left into `let _ = e in rest`, with the last expression as the tail. Leave
  `ann` unset so the body is inferred and the platform probe produces mismatches (see
  [Decisions](#decisions-and-open-questions) on annotating).
- Place it where the first expression stood; order among definitions does not matter, since
  dependency analysis sorts them.
- Do not mutate the parsed items; `parseSource` results are reused.

**Where it is called.** A new `implicitMain?: { arity: number; linkStart: number }` option on the
module options (`src/modules.ts`, next to `validateHeaders` and `rootImports`), applied to the
root unit's `bodyItems` after header validation and before the type-module checks. `platform.ts`
fills it in from `platformModuleOptions` when the contract has a zero- or n-argument `main`
requirement:

- `arity` from the contract's parsed `Requirement.ann` (`type: 'fn'`).
- `linkStart`: computed in `linkApplication` (`src/platform-project.ts:271`), which knows the
  appended length, and passed through `PlatformProjectInput` to `preparePlatformProject`.
  `checkPlatformApplication` appends its probe after the link text, so `loc >= linkStart` excludes
  the probe too, and the rewrite is re-applied identically on each probe re-analysis.
- Errors from `wrapImplicitMain` become `fail(...)`-style `platform/*` diagnostics, using the
  helper in `src/platform.ts:94`.

Because the rewrite is inside module loading, `main` is in the root scope by the time
`checkPlatformApplication` looks for it, so the existing requirement check, relabelling and
`unbound-name` behavior need no change.

**No backend changes.** The generated program is exactly what a hand-written `fn main` would be.
`platformRun`, the boundary specs and every adapter are unaffected.

**Diagnostics.** A contract mismatch is reported at `main`'s location. For an implicit `main` that
is the first expression, so add a related note: "`main` is implicit: it is made from this file's
top-level expressions". This replaces the old precise "thrown here" `uncaught-error` position in
strict mode; accept it for now and revisit (see risks).

**Edge cases to pin with tests.**

- `main` defined as `const`, as a type, or imported: not "a `main` definition" for this rule, so
  the existing duplicate/conflict diagnostics apply; do not wrap.
- Expressions inside an `impl` or a `rejects` block are not top-level expressions.
- A file with only `test` items and no expressions: unchanged.
- Parse errors never reach the rewrite (the module loader already stops on them).
- A `spawn` in a top-level expression keeps its current rule (`throw-in-task`).
- A top-level expression using `#need` dependencies: the body's dependency row must fit the
  contract's, same as a hand-written `main`.

### Phases

Gates are targeted runs, never the whole suite:
`LAMINAR_VERIFY_IR=1 bun test <files>`.

| Phase | End state | Main risk |
| --- | --- | --- |
| 0 | Current behavior pinned; example inventory | None |
| 1 | `wrapImplicitMain` unit-tested in isolation | Wrong body shape |
| 2 | Checker accepts implicit main on demo-io | Link/probe text mistaken for user code |
| 3 | Runs end to end on ts-node, C, Go | Entry result/exit-code surprises |
| 4 | Conflict and argument diagnostics | Breaking examples with dead expressions |
| 5 | Docs and example conversion | None |

**Phase 0 — Pin and inventory.**
1. Add characterization tests (in `test/platforms/allow-toplevel-errors.test.ts` style, using its
   `workspace(app)` helper) for the two table rows above: no `main` plus expressions, and `main`
   plus a dead expression.
2. Inventory: find every `app` file in `examples/`, `test/` fixtures and docs that has top-level
   expressions alongside `main` (the new error in rule 5). List them in this plan's log or fix them
   in Phase 4.
3. Baseline: `LAMINAR_VERIFY_IR=1 bun test test/platforms/allow-toplevel-errors.test.ts test/platforms/phase5-requirements.test.ts test/platforms/stage4-commands.test.ts`.

**Phase 1 — The rewrite as a pure function.**
1. Add `src/implicit-main.ts` and `test/implicit-main.test.ts` (parse source with `parseSource`,
   call the function, assert on the items: the synthesized `fn main`, preserved `loc`s, dropped
   expressions, retained definitions, nothing wrapped when `main` exists, nothing wrapped without
   expressions, arity and conflict errors, `linkStart` exclusion).
2. Check the produced AST round-trips through `prepareFile` and `analyzeUnit` by checking a
   script-shaped program in a plain (non-platform) test harness: wrap, then check as if `main`
   were hand-written.

Gate: the new test file passes.

**Phase 2 — Wire into platform checking.**
1. Add `implicitMain` to the module options; apply it to the root unit in `src/modules.ts`.
2. Add the `linkStart` plumbing (`linkApplication` -> `PlatformProjectInput` ->
   `platformModuleOptions`).
3. Fill the option from the contract's `main` requirement in `platformModuleOptions`
   (`src/platform.ts:415`).
4. Tests with a demo-io workspace: accepted; strict vs defer on a contract-exceeding throw; wrong
   return type reports `required main interface`; locations of errors inside the script point at
   the script; `platform/implicit-main-args` on an `image-draw`-shaped contract.

Gate: `bun test test/platforms/allow-toplevel-errors.test.ts test/platforms/phase5-requirements.test.ts test/implicit-main.test.ts`.

**Phase 3 — End to end.**
1. In `test/platforms/demo-io.test.ts` or a sibling, run a script-style app on ts-node, C and Go:
   output, exit code 0; `IoError` still exits 74; an out-of-contract throw in defer still reports as
   in `allow-toplevel-errors`.
2. Run the same on `async-cli` (`phase4.test.ts` helpers) and `portable-cli`.
3. Verify `laminar check`, `run`, `build`, `emit` through `test/platforms/stage4-commands.test.ts`
   helpers (`cli(...)`).

Gate: the targeted platform suites, plus a manual `laminar run` of one converted example.

**Phase 4 — Diagnostics and strictness.**
1. Land `platform/unreachable-top-level-expression` (rule 5) and fix or delete the offending
   examples from the Phase 0 inventory.
2. Add the related note on contract mismatches.
3. Add fixtures for new codes as the repo expects. `test/diagnostics-coverage.test.ts` wants
   each front-end code to have a program in `test/diagnostics/codes/`, or an entry in its allowlist
   with a reason; `platform/*` codes are covered in `test/platforms/phase5-requirements.test.ts`
   style tests, so follow whichever the neighbouring codes use.

Gate: diagnostics coverage test and the platform suites pass.

**Phase 5 — Docs and examples.**
1. `docs/platform-author-guide.md`: explain implicit main next to the `main` requirement text
   (around line 124-136), including the arity limit and the dead-expression error.
2. `docs/language-guide.md` (lines 44-50 and 887-905) and `docs/language-cheatsheet.md`: a program
   is definitions plus expressions; with a platform the expressions are `main`.
3. Convert one or two small examples (for example a `demo-io` demo) to the script form; leave
   those that need arguments or tests of explicit `main`.
4. Mark the task landed and, if Part 2 is deferred, leave this plan in `docs/plans/` with Part 1
   marked done.

## Part 2: the default platform

The [no-builtin-effects migration](../done/no-builtin-effects.md) already removed the bundled
compatibility platform and ambient host operations. Part 2 starts from pure standalone scripts,
not from an existing default platform package.

### What actually differs between the two worlds

| Aspect | Standalone script (no platform) | Explicit platform |
| --- | --- | --- |
| Host operations | None | Qualified: `import pf.Console`, `Console.print` |
| Entry | Top-level expressions; the last supplies the result | For example, `platformRun` from `entry.lm` (`Driver.run(main)`) |
| Result | CLI prints the result as JSON | The driver handles `main`'s result; no automatic display |
| Targets | reference, js/linear, direct wasm, native, wasm32, go, ts | native, wasm32, go, ts, ts-browser, wasm-browser |
| Other commands | `test` (reference and compiled), web playground | `test` limited; no reference evaluator |

Before changing the default, preserve support for all current script targets and entry points,
including the reference evaluator, `linear`/`js`, direct Wasm, `laminar test`, and the web
playground. Default-platform result handling is a separate decision from Stage A's script display.

### Recommended staging

**Stage A — Document script mode as an implicit main (done).** The reference host already runs
a script's top-level expressions in order, as if they were the body of a zero-argument `main`,
then displays the last result. `test/implicit-main.test.ts` runs the same expressions both as a
script and in a hand-written `fn main` called by the top-level expression `main()`. Both use the
real standalone CLI reference path. This does not synthesize a named function, select a platform,
revive the compatibility package, or change any backend's entry behavior.

**Stage B — A bundled default platform package (done).** Package `demo-io` (or a superset) so that a
no-header file selects it without a path. Decide naming and how it resolves (`platform
"laminar:default"` versus a path); allow writing the header explicitly so an app can opt in
early. Behind a flag first (`--default-platform` or an `// laminar: platform default` note),
migrate representative standalone scripts (see `test/examples.test.ts`) and measure what breaks.

**Stage C — Flip the default (done).** Make no-header applications select the new default platform
once all existing script targets are supported and `test` and the playground are ready. The old
compatibility platform is already gone.

Stages A and B can each ship without the next. Stage C is the breaking change.

## Decisions and open questions

The settled Part 1 choices are recorded here alongside the open Part 2 questions.

1. **Dead expressions next to a defined `main`: settled in Phase 4 (`0b03571`).** For a platform
   that requires a `main` function, this is a hard error in every mode, including defer mode.
2. **Annotate the synthesized `main` with the contract signature?** Recommend not at first. An
   unannotated body reuses the landed defer-mode throws coercion and produces the same
   `required main interface` errors a hand-written `main` does. Annotating would put return type
   errors on the last expression, which is nicer, but it would interact with the defer-mode
   relaxation and needs its own tests. Revisit after Phase 3.
3. **What does an application return on a platform whose `main` returns `()`?** A final
   `1 + 2` is a contract mismatch on both `demo-io` and `laminar:default`. End the script with
   `Console.print("${1 + 2}")` for observable output, or `()` for a silent computation.
4. **Last-value printing under a default platform** (settled in Stage B). Options:
   - (a) Drop it: scripts print explicitly. Simplest; breaks the playground, the corpus and the
     reference-evaluator expectation tests.
   - (b) Keep it as a property of the default platform only: the default platform's `main`
     result is `show`n by the existing compat display. Needs a way to say "any result" in a
     contract, which does not exist (no wildcard return type).
   - (c) Provide a generic `Console.show`/`print` for any value, so scripts write
     `print(1 + 2)` and the contract stays `()`.
   Stage B uses (a): explicit `Console.print(String)` / `Console.write(String)`, with ordinary
   interpolation for supported scalar types. No wildcard result or general display conversion.
5. **Ambient names versus modules** (for the new default). Ambient host names are already gone.
   The default platform auto-imports its exposed `Console` module into the application root
   without restoring lowercase globals. Stage B ships the portable stdout subset of `demo-io`;
   use `demo-io` explicitly for stdin, files and random numbers.
6. **Default switch target coverage.** Support every existing script backend before flipping
   the default. The reference evaluator and `test` are especially important; the explicit-platform
   path currently has no reference runner and only limited test support.
7. **Where the implicit main lives in the interface listing / hover.** Treated as `main`,
   defined at the span of its first expression. Revisit if/when the language server exists
   (`docs/plans/language-server-plan.md`).

## Risks

- **Offset bookkeeping.** `linkStart` must be computed from the final linked text, and the
  `checkPlatformApplication` probes are appended after it. A mistake here would either wrap
  `entry.lm`'s trailing `()` into `main` (changing its result type) or leave a user expression
  out. Test both with explicit offsets in Phase 1 and a real link in Phase 2.
- **Diagnostic quality in strict mode.** Today a throwing script expression is reported "thrown
  here" at the expression. After the change the row mismatch is reported at `main` (the first
  expression). Mitigate with the related note, and consider listing the throwing expression as
  a related location later.
- **Examples with dead expressions.** The new error in rule 5 may break examples and test
  fixtures that relied on silently ignored expressions. The Phase 0 inventory exists to find these
  before the rule lands.
- **Rewrite is root-only, but module loading is shared.** The option must be unset for every
  non-root unit and for non-platform programs, or type modules and library files would change
  meaning. Cover with a test that an imported lowercase module's top-level expressions are not
  wrapped.
- **Part 2 scope.** Moving script files onto an explicit platform pulls in the reference
  evaluator, `test`, wasm/js backends and the web playground. Do not let Part 1 wait on it.

## Log

### Phase 0 — pin and inventory (2026-12-12)

1. **Characterization tests.** `test/platforms/implicit-main-characterization.test.ts` pins both
   table rows against a `demo-io` workspace (`workspace(app)` style copied from
   `allow-toplevel-errors.test.ts`, strict `check`):
   - No `main` plus `Console.print("hi")` and `1 + 2`: `uncaught-error` "Nothing catches IoError"
     at the expression (span marks `Console`), then `unbound-name` "Unbound name main" with its
     span inside the linked `entry.lm` text, not the user's file.
   - `fn main` plus a dead top-level expression: `uncaught-error` when the expression throws; a
     non-throwing expression (`1 + 2`) passes the check with no diagnostics at all.
2. **Inventory.** App sources with top-level expressions *alongside* a defined `main` (these hit
   the new `platform/unreachable-top-level-expression` in Phase 4):
   - `examples/flow.lm` — `demo-io` app; `fn main` last, plus 9 dead top-level expressions
     (`split`/`splitMany` calls and tuple literals, a block expression, `4.6`).
   - `test/platforms/runtime-services.test.ts` — embedded app template ends `fn main() { ... }`
     with a top-level `main()` call; its synthetic platform has `requires {}`, so confirm rule 5's
     scope for contracts without a `main` requirement before fixing.
   No other hits: 113 `app`-header `.lm` files under `examples/` and `test/` were parsed and
   classified (`flow.lm` the only one with expressions); app sources embedded in test `.ts`
   template strings and the `app` samples fenced in docs were scanned with the same classifier and
   none conflict.
3. **Baseline.** `LAMINAR_VERIFY_IR=1 bun test test/platforms/allow-toplevel-errors.test.ts
   test/platforms/phase5-requirements.test.ts test/platforms/stage4-commands.test.ts
   test/platforms/implicit-main-characterization.test.ts`: 65 pass, 0 fail.

### Phase 5 — docs and examples

- Documented implicit `main` in the platform author guide, language guide, and cheatsheet.
- Converted `examples/platforms/hello-cli/main.lm` and
  `examples/platforms/demo-io/apps/probe.lm` to script style. The CLI checked both and ran
  `hello-cli` in strict TypeScript mode. The strict TypeScript build of the interactive probe
  produced the expected greeting, key, and seeded random number when run with piped input.
- The change preview selected the full suite, so only the implicit-main rewrite and diagnostics
  suites and four named platform CLI tests were run: 25 passed. Part 2 remains open.

### Stage B — bundled default opt-in

Use `--default-platform` on a no-header application, or write
`app { pf: platform "laminar:default" }`. An authored platform always wins over the flag. The
package is mounted from compiler snapshots, so it does not depend on the working directory or
on the example tree. It supplies checked `Console.print(String)` and `Console.write(String)`
and a zero-argument, unit-returning `main` contract. Definitions-only files and test-only files
supply an empty main. The driver returns status 0 on success or 74 on a caught `IoError`;
it never displays an application result. Only the root gets the default `Console` import, and
an explicit binding of that name takes precedence. Unbundled packages and unselected scripts
keep their previous behavior.

`test/platforms/default-platform.test.ts` migrates the plain-functions example and playground
Hello starter in memory. The execution matrix asserts stdout, including UTF-8 and a final
write with no added newline:

| Path | Coverage |
| --- | --- |
| CLI `run` | `reference`, `js` (linear IR), `wasm` (direct), `native` (C), `go`, `ts`, `wasm32` (Emscripten/Node) |
| CLI `emit` / `build` | Linear IR emission, runnable JS with its runtime, runnable direct Wasm with an `i32` status |
| Browser artifacts | `ts-browser` and `wasm-browser`, built and invoked with real stdout callbacks, including callback failures |
| CLI `test` | `reference`, `native`, `go`, including a test-only root and captured output |
| Playground | Both reference and compiled TS engines, plus inspection, with an explicit bundled header |

**Stage C handoff.** Flip the opt-in policy at the CLI and playground callers of
`usesDefaultPlatform` / `checkPlaygroundSource`, not in the low-level language or module APIs.
Keep library/published checks, explicit platform declarations, and library exports out of
the application flip. Migrate result-observing examples, CLI tests and playground starters to
explicit printing, or keep intentionally standalone compiler fixtures on the standalone APIs.
Update CLI output-path expectations: assembled platforms stage artifact directories rather
than standalone C/Go/TS source files. Decide which standalone-only flags must remain available
(e.g. `--export`, `--runtime`, `--concrete`, `--specialize-lenses`, `--sanitize`, `--time`) rather
than assuming the two command lanes have identical flags. Module-backed playground inspection
shows IR and emitted code but does not yet provide the standalone per-item hover metadata.


### Stage C — default applications

- The CLI and playground select the bundled contract for a headerless application. An authored
  `app` header always wins. Type-module entry files (uppercase names), published checks, C library
  exports and platform-neutral compiler APIs retain their non-application behavior. Bundled apps
  retain ordinary library imports, including `../`, without granting platform-package authority.
  Source checking still works without a C, Go or Emscripten toolchain installed.
- Observable output is explicit. The starters and receiver-call example use qualified `Console`
  output, and CLI tests compare stdout instead of last-value JSON. Pure backend and generated-source
  demonstrations choose `--no-default-platform`; this also keeps available standalone flags such
  as `--runtime`, `--concrete`, `--specialize-lenses`, `--sanitize` and `--time` where supported.
  These flags do not implicitly turn off the platform. `--default-platform` still spells the default.
- The Stage B backend matrix now runs without opt-in, including both browser products and
  the compiled/reference test targets. Playground inspection retains item types and throws/effect
  provenance for authored code, including the synthesized `main` when it has a body in the source.
- **Capability limit:** The bundled platform deliberately ships only stdout (`Console.print` and
  `Console.write`). The compiler has a `runtime.getInput` service, but direct Wasm and the linear
  lowering path do not support it. `demo-io`'s File and Random operations are foreign host bindings,
  not portable runtime-service declarations. Adding them to the bundle would require new runtime
  and adapter work (notably Emscripten and browser hosts, plus linear/direct Wasm support or
  target-aware operation availability). `demo-io` remains the explicit native, Go and Node/TS
  platform for stdin, files and random numbers. No ambient operations were restored.
