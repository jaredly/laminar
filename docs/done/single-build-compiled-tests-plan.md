# One build for compiled tests (Go and C)

## Problem

`laminar test --target go|native` compiles and builds one program per test
(`runCompiled` in `src/compiled-test-runner.ts`). `examples/flow.lm` has 29 tests and
takes about 28s with `--target go`, against about 1.5s on the reference evaluator.

## Goal

Build one binary per test run and run it once per test, selecting the test by argument:

```
./program 0
./program 1
```

Each test keeps its own process, so panics, traps, deadlocks, timeouts, leaked state and
the native `live_contexts` leak check behave as they do now. Reports do not change.

A binary that runs every test in one process is out of scope: it would need in-language
recovery from fatal traps and a way to stop a hung test.

## Design

### 1. Merge the test programs

`checkTests` returns one `TypedProgram` per test: the shared definitions plus that test's
entry unit. Add a function (next to the runner, or in `src/typed-ir/`) that merges them:

- `units`: the union by unit `id`, keeping first-seen order. Test units already have
  distinct ids (`<unit>/test/<loc>`).
- `imports`: the union by `definition`. Reject conflicting entries, as
  `checkProgramTests` in `src/module-check.ts` does.
- `nominalTypes`: the union by `name`.
- `ints` and `sources`: the same for every test in a run.

Return the new program and the entry unit id of each test, in test order. Run
`verifyTypedProgram` on the result.

Merging after checking leaves `checkTests` and the reference runner untouched.

### 2. Compile with many roots

`compileProgram` (`src/compiler-core.ts`) roots only the last non-definition unit.
`compileOptimizedConcreteProgram` already takes a list of roots, and both emitters
already loop over `program.entries`.

Add an option that takes the entry unit ids and sets `dispatch`:

- Root each id, in order, so `program.entries[i]` is test `i`.
- Pass `dispatch` to `emitC` / `emitGo`.

The default is unchanged, so `run`, `build`, `emit` and library output stay byte-identical.

### 3. Emit a dispatching `main`

Without `dispatch`, today's `main` calls every entry in sequence. With it, `main` runs
only the entry named by the first argument. The body of each case is the current
per-entry code: call, record separator if the program does host I/O, print, newline and,
in C, drop.

**Go** (`src/backends/go/lower.ts`, the `mainBody` loop):

```go
func main() {
    switch os.Args[1] {
    case "0":
        test_0()
    case "1":
        test_1()
    default:
        os.Exit(2)
    }
}
```

- Put each case body in its own function. This keeps locals separate and `main` small.
- Add `os` to the import candidates. `reachableGo` drops unused imports, and `os` is
  already allowed by the build cache.
- Reserve the `test_N` names through the package name allocator.

**C** (`src/backends/c/lower.ts`, the `main` statements):

```c
int main(int argc, char **argv) {
    if (argc != 2) return 2;
    long test = strtol(argv[1], NULL, 10);
    switch (test) { case 0: test_0(); break; /* ... */ default: return 2; }
    if (live_contexts != 0) abort();
    return 0;
}
```

- One `static void test_N(void)` for each entry, registered so reachability keeps it.
- Include `<stdlib.h>` (already in the build cache's header list).
- The output must stay clean under `-Wall -Wextra -Werror -pedantic`.

### 4. Runner

In `runCompiledTests`:

1. Select tests and settle `rejects` blocks as now.
2. Merge, compile and build once.
3. For test `i`, spawn `built.command` with `[...built.args, String(i)]`, using the same
   timeout, `maxBuffer` and output parsing.
4. Remove the build directory after the last test.
5. Return reports in file order.

`--filter` still applies before merging, so only selected tests are compiled. For wasm,
`built.args` already holds the script path, so appending the index works.

### 5. Fall back when the combined build fails

Today an unsupported feature or a build error fails only the tests that use it. Keep
that: if merging, compiling or building the combined program fails with a `CompileError`,
run the existing per-test path for all tests. It reports the right diagnostic for each.

This costs one extra attempt, only when something is already wrong. Splitting the set in
halves would be faster there, but is not worth adding until it matters.

Keep the build directory of a failed combined build only if its error is reported;
otherwise remove it, so a successful fallback leaves nothing behind.

Errors that are not `CompileError`s are compiler bugs and should still propagate, so a
merge bug is not silently hidden by the fallback.

## Things to check while implementing

- **Unit order and duplicates with `--dependencies`.** Tests from different modules list
  definitions differently (`checkProgramTests` filters by source). Confirm that a given
  unit id means the same elaboration in each program, and whether the verifier or lowering
  needs dependency order. If so, order by the module graph instead of first-seen.
- **Per-program properties become global.** Host I/O use (the `\x1e` separator), runtime
  helpers and static initializers now cover all tests. Confirm that no initializer has an
  effect an unrelated test could see, such as terminal setup or starting a goroutine
  (which would change Go's deadlock detection).
- **Optimization and specialization** see all callers at once. Results must match, though
  the emitted code may differ.
- **Compiler limits** (layout and specialization bounds) apply to the combined program.
  Exceeding one should reach the fallback.
- **Tests that clang refuses to build**, such as obvious infinite recursion, now send the
  whole file to the fallback.

## Tests

- Existing: `test/testing-execution.test.ts`, `test/compiled-failure-outcomes.test.ts`
  and the compiled cases in `test/module-backends.test.ts`, with `LAMINAR_EXEC=1`.
- New, for both Go and native:
  - a passing run builds exactly once (count with `LAMINAR_BUILD_CACHE_STATS=1`, or
    inject the builder);
  - a trap or panic in one test does not affect the next;
  - a program where only one test uses host I/O reports correct output for all;
  - one unsupported test fails alone and the rest pass through the fallback;
  - `--filter` and `--dependencies` give the same reports as before;
  - native with `--sanitize`.
- Emitted code for non-test commands is unchanged (existing snapshots).

## Done when

- `examples/flow.lm` does one build for each of `--target go` and `--target native`.
- Reports for the files in `examples/` match those from before the change.
- Before and after wall times are recorded here, with a cold build cache.

## Order of work

1. Merge function, with a unit test over single-file and multi-module programs.
2. `dispatch` option and the Go emitter.
3. Runner changes and fallback, for Go.
4. C emitter, then turn on the same path for native.
5. Tests and timings.

## Results

Implemented as designed. The merge is `src/typed-ir/merge-programs.ts`, the compile option is
`CompileOptions.dispatch`, and the new tests are `test/compiled-single-build.test.ts`.

`laminar test examples/flow.lm`, 29 tests, with an empty `LAMINAR_BUILD_CACHE_DIR` (Go's own
`GOCACHE` was not cleared). One run each, on macOS:

| Target | Before | After |
| ------ | -----: | ----: |
| go     | 26.7s  | 4.6s  |
| native | 22.9s  | 4.5s  |

Each target now does one build, and its reports are identical to those from before. `flow.lm` is
the only file in `examples/` with tests. Native also matches with `--sanitize` and `--optimize`.

### What the checks found

- A unit id means the same definition in every test's program. Copies differ only in the
  `displayName` of some bindings, which depends on the module that was checked; the first is kept.
  First-seen order was enough for a multi-module program, with no reordering by the module graph.
- Go package variables added for host I/O start no goroutine and touch no terminal. The key
  readers start on first use. Imports are now the union over all tests; a test that uses `net` or
  `os/exec` brings them into the binary the others run in.
- The fallback is tested on native, with a test that uses channels. No test covers a fallback on
  Go, or one caused by exceeding a compiler limit only in the combined program.
