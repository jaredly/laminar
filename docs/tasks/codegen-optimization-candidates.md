# Code generation: remaining optimization candidates

Left over from the [C](../done/c-codegen-plan.md) (phase 8) and [TypeScript](../done/ts-codegen-plan.md)
(phase 10) plans. Much has changed since they were written, so check that a candidate still applies
before starting it.

**C and shared lowering**
- Share storage between compatible versions, and avoid rebuilding an aggregate when one part changes.
- Collapse thin lens input and output backing into one pointer.
- Stack-allocate closure and restoration environments that do not escape.
- Call known callees directly, and merge equivalent specializations.

**TypeScript**
- Inline static projection paths, and access a place directly when its lens does not escape.
- Skip range checks and `-0` normalization where analysis proves them unnecessary.
- Specialize hot definitions to pass fewer dictionaries.

Separate plans cover [vector reads, tuple copies and runtime size in TypeScript](../plans/ts-benchmark-improvements-plan.md),
[direct Wasm](../plans/wasm-boxing-and-allocation-plan.md), [mergesort](../plans/mergesort-lowering-plan.md)
and [box reuse](../plans/owned-box-reuse.md).

**Rule for each one:** start from a program where it matters. Keep it only if a before/after measurement
shows a gain and results still match the reference evaluator.
