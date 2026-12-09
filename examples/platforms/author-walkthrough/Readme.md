# Platform author walkthrough (platforms phase 6, stage 1)

One platform, `local:author-walkthrough`, grown in four steps to show what a platform author can
do with declarations and adapters alone, and where compiler work begins. Each `stepN` directory
is a complete platform package with C, Go and ts-node adapters, so the difference between two
steps is exactly what the author edited. The prose is in the
[platform author guide](../../../docs/platform-author-guide.md); this file is the map.

| Step | Adds | Compiler change? |
| --- | --- | --- |
| `step0` | `Console.line`, a driver and a linking wrapper (the `portable-cli` shape) | none |
| `step1` | `Random.nextU32 :: () ={!Draw}> U32`, a scalar operation | none |
| `step2` | `Env.get :: (String) ={Error, !Read}> String` with `Error = [Invalid(String), NotFound(String)]` | none |
| `step3` | `Env.lookup :: (String) ={!Read}> [Found(String), Missing]`, a payload union | **yes**: it does not build |

The applications are in `apps/`. From `ts/`:

```sh
bun cli/laminar.ts run examples/platforms/author-walkthrough/apps/hello.lm --target ts       # step0
bun cli/laminar.ts run examples/platforms/author-walkthrough/apps/draws.lm --target native   # step1
WALKTHROUGH_GREETING=hi bun cli/laminar.ts run examples/platforms/author-walkthrough/apps/env.lm --target go
bun cli/laminar.ts run examples/platforms/author-walkthrough/apps/env-escape.lm --target ts  # exit 66
bun cli/laminar.ts run examples/platforms/author-walkthrough/apps/env-invalid.lm --target ts # exit 64
bun cli/laminar.ts check examples/platforms/author-walkthrough/apps/union-attempt.lm         # ok
bun cli/laminar.ts emit examples/platforms/author-walkthrough/apps/union-attempt.lm --target ts -o /tmp/union
# build error [boundary]: boundary/unsupported-type: result: structural unions are not transferable; use a closed record
```

To see exactly what a step changed:

```sh
git diff --no-index --stat examples/platforms/author-walkthrough/step0 examples/platforms/author-walkthrough/step1
git diff --no-index examples/platforms/author-walkthrough/step1 examples/platforms/author-walkthrough/step2
```

## Contract of the finished platform (`step2`)

```text
platform "local:author-walkthrough"
requires { main :: () ={Console.OutputError, Env.Error, !Console.Stdout, !Env.Read, !Random.Draw}> () }
exposes [Console, Env, Random, Driver]
```

An application supplies `main`. The driver calls it and exits with 0 on success, 64 for an
uncaught `Env.Invalid`, 66 for an uncaught `Env.NotFound` and 74 when output fails; an unexpected
failure (a host fault, a trap) exits 70.

`Random.nextU32` is a deterministic xorshift32 (seed 2463534242) so that all three adapters print
the same sequence. `Env.get` reads the process environment: a name that is empty or contains `=`
or NUL is `Invalid(reason)`, an unset variable is `NotFound(name)`, and on C and Go a value that is
not valid UTF-8 is `Invalid`. Node decodes the environment before the host sees it, so ts-node
cannot report that case (a documented, tested-for difference, not a silent one).

## Why step 3 does not build

`Env.lookup` looks like the obvious way to ask "is it set?", but a union whose cases carry data
has no wire layout, so no adapter could implement it. The declaration is accepted by the checker
and rejected at the boundary with `boundary/unsupported-type` on C, Go and ts-node. Supporting it
is compiler work (layout, generated bindings and converters for every backend). Staying in the
subset is cheap: `{found: Bool, value: String}` or a `has`/`get` pair works today. The test
records the rejected and accepted shapes.

## The CI check

`test/platforms/phase6-extensibility.test.ts` (CI job `platform-extensibility`) asserts that steps
1 and 2 touch only declarations, the manifest and host files, that all three adapters agree, and
that steps 1 and 2 build and run with the compiler as it was in the commit that opened phase 6.
Run it locally with:

```sh
bun test test/platforms/phase6-extensibility.test.ts
```

Trust model: hosts are trusted foreign code; nothing here is a sandbox.
