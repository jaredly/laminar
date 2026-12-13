# Implemented benchmark suggestions: measured changes

Before artifacts: /Users/jared/.claude/jobs/c56dff8c/tmp/before-avl. After artifacts: /Users/jared/.claude/jobs/c56dff8c/tmp/after-avl.

Compiler revisions: 8e9f96f → 9feae2719c5d52ad50aaba6e36084086af143a4e.

Negative time change means faster. Source variants compare against controls built with the same after compiler. Revision comparisons use unchanged source. Samples include process startup, text input parsing, construction, all batch work, validation, final output and cleanup. RSS is a separate single run. Intervals are descriptive bootstrap 95%; runs are sequential cohorts on an uncontrolled host. No kernel-only or allocation-volume claims.

| Comparison | Fixture | Target | Before ms | After ms | Speedup | Time change (95%) | RSS before → after |
| --- | --- | --- | ---: | ---: | ---: | --- | --- |
| compiler revision (unchanged source) | avl-tree-random-256 | laminar-wasm | 110.847 | 33.295 | 3.33× | -70.0% (-70.8% to -69.1%) | 81625088 → 84197376 |
| compiler revision (unchanged source) | avl-tree-random-256 | wasm | 13.767 | 13.791 | 1.00× | 0.2% (-5.9% to 11.1%) | 26656768 → 26247168 |
| compiler revision (unchanged source) | avl-tree-sorted-256 | laminar-wasm | 230.498 | 48.315 | 4.77× | -79.0% (-79.5% to -78.9%) | 147603456 → 148029440 |
| compiler revision (unchanged source) | avl-tree-sorted-256 | wasm | 14.605 | 13.661 | 1.07× | -6.5% (-12.8% to 1.8%) | 26558464 → 26722304 |
| compiler revision (unchanged source) | avl-tree-reverse-256 | laminar-wasm | 231.170 | 48.110 | 4.81× | -79.2% (-79.4% to -78.9%) | 147668992 → 147701760 |
| compiler revision (unchanged source) | avl-tree-reverse-256 | wasm | 14.195 | 13.767 | 1.03× | -3.0% (-10.8% to 7.4%) | 26640384 → 26427392 |
| compiler revision (unchanged source) | avl-tree-churn-256 | laminar-wasm | 88.700 | 30.482 | 2.91× | -65.6% (-66.7% to -65.1%) | 77086720 → 76660736 |
| compiler revision (unchanged source) | avl-tree-churn-256 | wasm | 12.747 | 12.800 | 1.00× | 0.4% (-5.2% to 8.7%) | 26132480 → 25804800 |
