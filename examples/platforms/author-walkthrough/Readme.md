# Platform author walkthrough (platforms phase 6, stage 1)

One platform, `local:author-walkthrough`, grown in four steps to show what a platform author can
do with declarations and adapters alone, and where compiler work began (step 3 needed payload
unions, which the compiler now supports). Each `stepN` directory
is a complete platform package with C, Go and ts-node adapters, so the difference between two
steps is exactly what the author edited. The prose is in the
[platform author guide](../../../docs/platform-author-guide.md); this file is the map.

| Step    | Adds                                                                                                                                                                            | Compiler change?                          |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `step0` | `Console.line`, a driver and a linking wrapper (the `portable-cli` shape)                                                                                                       | none                                      |
| `step1` | `Random.nextU32 :: () ={!Draw}> U32`, a scalar operation                                                                                                                        | none                                      |
| `step2` | `Env.get :: (String) ={Error, !Read}> String` with `Error = [Invalid(String), NotFound(String)]`                                                                                | none                                      |
| `step3` | `Env.lookup :: (String) ={!Read}> [Found(String), Missing]` (the host builds a union) and `Env.describe :: ([Found(String), Missing]) ={!Read}> String` (the host inspects one) | none now; it needed platform unions first |

The applications are in `apps/`. From the repository root:

```sh
bun cli/laminar.ts run examples/platforms/author-walkthrough/apps/hello.lm --target ts       # step0
bun cli/laminar.ts run examples/platforms/author-walkthrough/apps/draws.lm --target native   # step1
WALKTHROUGH_GREETING=hi bun cli/laminar.ts run examples/platforms/author-walkthrough/apps/env.lm --target go
bun cli/laminar.ts run examples/platforms/author-walkthrough/apps/env-escape.lm --target ts  # exit 66
bun cli/laminar.ts run examples/platforms/author-walkthrough/apps/env-invalid.lm --target ts # exit 64
WALKTHROUGH_GREETING='héllo ✓' bun cli/laminar.ts run examples/platforms/author-walkthrough/apps/lookup.lm --target go   # step3
# found: héllo ✓ / missing / host saw: Found(héllo ✓) / host saw: Missing
bun cli/laminar.ts check examples/platforms/author-walkthrough/apps/union-attempt.lm         # ok (step 3 linked, no call)
```

To see exactly what a step changed:

```sh
git diff --no-index --stat examples/platforms/author-walkthrough/step0 examples/platforms/author-walkthrough/step1
git diff --no-index examples/platforms/author-walkthrough/step1 examples/platforms/author-walkthrough/step2
```

## Contract of the platform (`step2`; `step3` adds only the two union operations)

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

## Step 3: a payload union

`Env.lookup` is the obvious way to ask "is it set?" without a checked error: it answers with data,
`[Found(String), Missing]`. A union whose cases carry data used to have no wire layout, so the
declaration was accepted by the checker and rejected at the boundary on every adapter with
`boundary/unsupported-type` until the compiler learned to transfer closed structural unions.

Step 3 shows both directions on each adapter. Every host builds a union with the **generated
constructors** (a hosted result) and inspects one with the **generated helpers** (a hosted parameter):

|                                 | C                                                                     | Go                                                         | ts-node                                        |
| ------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------- |
| Build `Found(text)` / `Missing` | `lm_env_lookup_result_Found(view)` / `lm_env_lookup_result_Missing()` | `bindings.LmEnvLookupResult_Found(text)` / `..._Missing()` | `LmEnvLookupResult.Found(text)` / `.Missing()` |
| Inspect a union argument        | `lm_env_describe_arg0__get_Found(value, &text)`                       | `bindings.LmEnvDescribeArg0__Get_Found(value)`             | `switch (value.tag)`                           |

A union is `{ tag: 'Found', items: [text] }` or `{ tag: 'Missing' }` in TypeScript, and a tagged struct whose
cases are numbered from one in alphabetical order by case name (`Found` 1, `Missing` 2) in C and Go. That
numbering is independent of the checked error `Env.Error` (`Invalid` 1, `NotFound` 2), and a union value is
ordinary data, never an error. The exact spellings, ownership and invalid-value rules are in the
[platform author guide](../../../docs/platform-author-guide.md#the-second-boundary-unions-and-where-compiler-work-begins);
the browser profile runs the same union corpus in `test/boundary/union-conformance.test.ts`.

Staying outside the wire subset is still cheap when a shape really is unsupported (a tuple or a
callback): `{found: Bool, value: String}` or a `has`/`get` pair works. The test records the
rejected and accepted shapes.

## The CI check

`test/platforms/phase6-extensibility.test.ts` (CI job `platform-extensibility`) asserts that steps
1 and 2 touch only declarations, the manifest and host files, that all three adapters agree, and
that step 3 builds and runs both union cases on every adapter.
Run it locally with:

```sh
bun test test/platforms/phase6-extensibility.test.ts
```

Trust model: hosts are trusted foreign code; nothing here is a sandbox.
