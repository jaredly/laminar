# Implemented benchmark suggestions: measured changes

Before artifacts: /Users/jared/.claude/jobs/c56dff8c/tmp/before-sort. After artifacts: /Users/jared/.claude/jobs/c56dff8c/tmp/after-sort.

Compiler revisions: 8e9f96f → 9feae2719c5d52ad50aaba6e36084086af143a4e.

Negative time change means faster. Source variants compare against controls built with the same after compiler. Revision comparisons use unchanged source. Samples include process startup, text input parsing, construction, all batch work, validation, final output and cleanup. RSS is a separate single run. Intervals are descriptive bootstrap 95%; runs are sequential cohorts on an uncontrolled host. No kernel-only or allocation-volume claims.

| Comparison | Fixture | Target | Before ms | After ms | Speedup | Time change (95%) | RSS before → after |
| --- | --- | --- | ---: | ---: | ---: | --- | --- |
| compiler revision (unchanged source) | sort-random-256 | laminar-wasm | 38.414 | 30.187 | 1.27× | -21.4% (-24.0% to -18.6%) | 85131264 → 83771392 |
| compiler revision (unchanged source) | sort-random-256 | wasm | 11.292 | 11.530 | 0.98× | 2.1% (-3.8% to 13.8%) | 20037632 → 20070400 |
| compiler revision (unchanged source) | sort-sorted-256 | laminar-wasm | 37.464 | 29.580 | 1.27× | -21.0% (-23.1% to -17.8%) | 80265216 → 79822848 |
| compiler revision (unchanged source) | sort-sorted-256 | wasm | 11.358 | 10.750 | 1.06× | -5.4% (-11.9% to 6.6%) | 19955712 → 20070400 |
| compiler revision (unchanged source) | sort-reverse-256 | laminar-wasm | 37.960 | 29.770 | 1.28× | -21.6% (-23.2% to -13.2%) | 80232448 → 81018880 |
| compiler revision (unchanged source) | sort-reverse-256 | wasm | 12.184 | 11.600 | 1.05× | -4.8% (-13.4% to 2.4%) | 20119552 → 19955712 |
| compiler revision (unchanged source) | sort-duplicates-256 | laminar-wasm | 39.318 | 30.412 | 1.29× | -22.6% (-25.9% to -20.3%) | 82051072 → 83787776 |
| compiler revision (unchanged source) | sort-duplicates-256 | wasm | 11.982 | 12.055 | 0.99× | 0.6% (-5.3% to 12.3%) | 19890176 → 19939328 |
