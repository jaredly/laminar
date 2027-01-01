Aggregate lens/error Stage 0 observations

Run from the repository root:

```sh
bun test/optimized-ir/capture-aggregate.ts
bun test test/optimized-ir/aggregate-baseline.test.ts
LAMINAR_BACKENDS=reference,native,go bun test test/optimized-ir/aggregate-baseline.test.ts
```

`aggregate-stage0.json` is a historical baseline, separate from the earlier
`baseline/`, `stage5-metrics.json`, and `stage7-metrics.json`. Later optimization
stages should write new records rather than overwrite it. The explicit capture
command overwrites this record for initial baseline review only.

The capture emits all six examples through the real CLI twice, checks deterministic
bytes and exact TS external-runtime assembly against independently formatted
`lowerTs` output, and records full-module hashes. Tests compare the fresh CLI with
all checked-in review artifacts (TS controls plus TS/C/Go aggregate examples).
No artifact needed regeneration at this baseline. Native CLI identities currently
contain the checkout's absolute path; hashes and bytes therefore depend on checkout
location. API enabled/disabled measurements use source-only identities and are
recorded separately; they must not be compared directly with CLI bytes.

Byte partitions cover every emitted byte: function declarations, type declarations,
ABI/runtime helpers, result printers, entry adapters, error conversions, and
callable adapters. Per-function observations include the signature and separator
whitespace; repeated types within signatures count with their function. The TS API
measurements omit the external runtime; CLI measurements include runtime imports.
The runtime implementation itself is external and unchanged. Top-level declaration
boundaries and scaffold counts are textual observations of the current emitters,
never compiler optimization decisions. Category declaration counts include preamble
chunks. Catch counts and rethrow statement counts are separate, because a handler
can have multiple rethrow edges. `rebuilds` counts scoped callbacks conservatively;
not every scoped callback is structural reconstruction. `focusCells` counts the
named `held` cells in focus arms. These are static sites, not allocation counts.
IR operation counts include cleanup bodies, focus-arm counts, unwind-step counts,
and known/unknown completion facts; unknown is not an empty completion proof.

The oracle witness records retain exact original-evaluator values and the complete
host/raise/disposal trace. Successful `errors` prints both closing messages, then
returns `Completed(())`; the IO injection raises `IoError` from log cleanup on both
normal and exceptional exits, while the bounds injection uses an empty log vector
and fails in record and its best-effort cleanup. The latter propagates
`Failed(IndexOutOfBounds((0,0)))` after the first three output lines. Original and
optimized evaluators and TS debug/release execution compare these traces/results.
A separate real host-output exception test compares the original evaluator and TS,
asserting exactly two attempted closes. C/Go execute the portable language-level
failure injections with optimization enabled and disabled; C runs with sanitizers
and at O2. The exact external-runtime artifacts also typecheck and execute under
Bun and Node. Only target representation (lists, variants and index-error payloads)
is normalized at test boundaries.

Final Stage 6 capture: run `bun test/optimized-ir/capture-aggregate-stage6.ts`.
It regenerates the TS controls plus all nine aggregate TS/C/Go CLI artifacts and
writes `aggregate-stage6.json`; historical captures remain intact. The live
`aggregate-integration.test.ts` ratchets per-example whole-module sizes and ties
structural assertions to verified focus/copy/checked-cleanup facts, while the
baseline execution tests retain their original oracle and injected failures.
The final implementation and validation evidence are recorded in
[the aggregate plan](../../docs/done/aggregate-lens-and-error-output-plan.md).
