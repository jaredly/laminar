# Highlighting very large files is slower than before

The one real missed budget from [direct layout matching](../done/direct-layout-matching-plan.md).
Highlighting a 1,200-function file takes 2.48 times as long as the original matcher; the budget was 1.25.

Both versions run out of the 500,000-step highlighting budget on that file. The new matcher does more
useful work for the same number of steps, so it stops later. Files that do not hit the limit are fine.

Options: charge steps closer to real time, or limit highlighting by time. Lowering the step limit is not
enough by itself, because it changes which code gets colored.

Measure with `bun bench/layout-matching.ts --workload many-small-items --phase color`. The background is
in the [inventory](../done/direct-layout-matching-inventory.md), section 11. The other missed gates there are
single slow calls that vary between runs.
