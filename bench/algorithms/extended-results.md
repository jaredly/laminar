# Extended algorithm measurements

Measured on Apple M5 Pro / darwin 25.6.0 (arm64).
Compiler/workload revision: `48644403dfc2bd72d80269c6bd3c3b766cb84eab`. The checkout was clean before the run; this runner revision records an empty `git status` as `unavailable` in raw metadata.

All seven implemented workload families, all fixture variants, and configured sizes 0, 1, 64 and 512 were run. Each of the 384 implementation/fixture series has 31 measured independent processes after five warmups (11,904 measured processes).
Pilot runs choose one common batch count per fixture for all four implementations, targeting at least 40 ms for the fastest pilot and capping at 20,000 batches. Calibration samples are excluded from reported distributions.

Positive difference means Laminar takes more time: `100 × (Laminar median / handwritten median − 1)`. Negative means less time. Each Laminar backend is compared to its corresponding handwritten language baseline. A dagger (†) marks a difference whose descriptive 95% interval crosses zero. Bootstrap intervals describe sample uncertainty on this uncontrolled host; they do not eliminate machine drift or harness bias.

## Representative cases at configured size 512

Batch counts vary by row and are identical across its four implementations. Compare within each row. Configured size denotes the fixture generator input: queue/heap traces include pushes and pops; tree/map traces include additional queries/deletions.

| Workload | Batches | Laminar C ms | C ms | Difference | Laminar Go ms | Go ms | Difference |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Mergesort (random) | 4917 | 234.034 | 41.732 | +460.8% | 124.826 | 50.215 | +148.6% |
| Ring queue (grow/drain) | 6049 | 136.539 | 41.136 | +231.9% | 74.306 | 50.415 | +47.4% |
| Min heap (enqueue/drain) | 3651 | 103.123 | 37.304 | +176.4% | 79.747 | 43.769 | +82.2% |
| AVL (random + invariant audit) | 516 | 59.833 | 41.792 | +43.2% | 129.993 | 47.509 | +173.6% |
| Hash map (random) | 4643 | 109.973 | 41.358 | +165.9% | 74.204 | 55.107 | +34.7% |
| Adler-32 (random bytes) | 20000 | 79.973 | 33.946 | +135.6% | 35.851 | 33.998 | +5.5% |
| Stored zlib (encode/decode) | 6434 | 138.869 | 40.822 | +240.2% | 73.174 | 45.947 | +59.3% |

| Workload | C difference: 95% interval | Go difference: 95% interval |
| --- | --- | --- |
| Mergesort (random) | +444.1% to +468.5% | +138.2% to +152.5% |
| Ring queue (grow/drain) | +226.9% to +235.8% | +44.1% to +50.1% |
| Min heap (enqueue/drain) | +167.9% to +181.7% | +77.5% to +87.3% |
| AVL (random + invariant audit) | +41.7% to +46.6% | +168.3% to +184.5% |
| Hash map (random) | +161.1% to +170.5% | +32.3% to +37.5% |
| Adler-32 (random bytes) | +118.1% to +143.5% | +0.9% to +13.5% |
| Stored zlib (encode/decode) | +230.8% to +244.1% | +57.4% to +61.6% |

## Interpretation and boundaries

- Durations include process startup, decimal input parsing, repeated construction/work/digest/cleanup, final JSON output and exit; these are not isolated kernel timings.
- AVL includes full order/height/balance validation after every operation on every path.
- Bytes use int64 slots in Adler and stored zlib. Stored zlib covers one final stored block, not Huffman/LZ77 compression.
- C uses Clang `-O2`; Go retains ordinary GC/runtime settings. Optional resource instrumentation, sanitizers and CPU profiling are disabled in timing samples. The intrinsic Laminar C live-context guard remains enabled.
- 71 of 96 fixtures hit the batch cap. 74 fixtures have a fastest observed median below the 40 ms target; treat those rows as short-process measurements even with the larger sample count.
- 17 of 192 Laminar comparisons have descriptive 95% intervals crossing zero; their direction is unresolved by these samples.
- This longer run supersedes the small-sample performance table for current comparisons. It does not by itself identify the cause of overhead.

## Full fixture table

| Fixture | Batches | Laminar C ms | C ms | Difference | Laminar Go ms | Go ms | Difference |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| sort-random-0 | 20000 | 5.636 | 5.219 | +8.0%† | 6.360 | 5.431 | +17.1% |
| sort-sorted-0 | 20000 | 5.116 | 5.353 | -4.4%† | 6.187 | 5.761 | +7.4%† |
| sort-reverse-0 | 20000 | 5.054 | 5.176 | -2.4%† | 6.409 | 5.309 | +20.7% |
| sort-duplicates-0 | 20000 | 6.053 | 5.455 | +11.0%† | 7.608 | 6.230 | +22.1%† |
| queue-grow-drain-0 | 20000 | 7.298 | 6.556 | +11.3% | 8.252 | 6.765 | +22.0% |
| queue-alternating-0 | 20000 | 7.247 | 7.012 | +3.4%† | 8.713 | 6.918 | +25.9% |
| queue-wraparound-0 | 20000 | 9.712 | 8.920 | +8.9% | 10.981 | 8.419 | +30.4% |
| queue-mixed-0 | 20000 | 6.265 | 6.122 | +2.3%† | 7.618 | 6.312 | +20.7% |
| heap-0-0 | 20000 | 6.225 | 5.774 | +7.8% | 7.366 | 6.113 | +20.5% |
| heap-1-0 | 20000 | 6.187 | 5.828 | +6.2%† | 7.189 | 6.331 | +13.6% |
| heap-2-0 | 20000 | 10.316 | 8.210 | +25.7% | 12.153 | 9.920 | +22.5% |
| heap-3-0 | 20000 | 5.386 | 5.428 | -0.8%† | 6.595 | 5.539 | +19.1% |
| hash-map-random-0 | 20000 | 19.887 | 13.489 | +47.4% | 20.677 | 17.030 | +21.4% |
| hash-map-sorted-0 | 20000 | 19.220 | 13.151 | +46.1% | 20.211 | 15.957 | +26.7% |
| hash-map-reverse-0 | 20000 | 19.207 | 13.260 | +44.8% | 20.169 | 16.111 | +25.2% |
| hash-map-churn-0 | 20000 | 19.164 | 13.014 | +47.3% | 20.141 | 15.907 | +26.6% |
| avl-tree-random-0 | 20000 | 72.760 | 29.073 | +150.3% | 98.642 | 40.558 | +143.2% |
| avl-tree-sorted-0 | 20000 | 74.030 | 31.328 | +136.3% | 101.767 | 40.120 | +153.7% |
| avl-tree-reverse-0 | 20000 | 74.948 | 31.547 | +137.6% | 100.364 | 41.951 | +139.2% |
| avl-tree-churn-0 | 20000 | 73.468 | 28.583 | +157.0% | 99.328 | 38.832 | +155.8% |
| zlib-stored-0-0 | 20000 | 7.259 | 6.157 | +17.9% | 9.332 | 6.871 | +35.8% |
| zlib-stored-1-0 | 20000 | 6.837 | 6.006 | +13.8% | 8.961 | 6.437 | +39.2% |
| adler-0-0 | 20000 | 4.577 | 4.257 | +7.5% | 6.446 | 4.993 | +29.1% |
| adler-1-0 | 20000 | 4.621 | 4.402 | +5.0%† | 6.542 | 5.216 | +25.4% |
| sort-random-1 | 20000 | 5.593 | 4.978 | +12.4% | 6.307 | 5.305 | +18.9% |
| sort-sorted-1 | 20000 | 5.589 | 5.157 | +8.4% | 6.200 | 5.388 | +15.1% |
| sort-reverse-1 | 20000 | 6.353 | 5.634 | +12.8% | 6.996 | 5.964 | +17.3% |
| sort-duplicates-1 | 20000 | 5.750 | 5.400 | +6.5% | 6.652 | 5.742 | +15.8% |
| queue-grow-drain-1 | 20000 | 6.679 | 5.928 | +12.7% | 7.636 | 6.477 | +17.9%† |
| queue-alternating-1 | 20000 | 6.592 | 6.035 | +9.2%† | 7.801 | 6.409 | +21.7%† |
| queue-wraparound-1 | 20000 | 9.435 | 8.552 | +10.3%† | 10.477 | 8.375 | +25.1% |
| queue-mixed-1 | 20000 | 7.328 | 6.754 | +8.5%† | 8.707 | 7.126 | +22.2% |
| heap-0-1 | 20000 | 7.085 | 5.964 | +18.8% | 7.922 | 6.414 | +23.5% |
| heap-1-1 | 20000 | 6.666 | 5.882 | +13.3% | 7.965 | 6.185 | +28.8% |
| heap-2-1 | 20000 | 8.057 | 6.122 | +31.6% | 9.688 | 7.543 | +28.4% |
| heap-3-1 | 20000 | 5.917 | 5.394 | +9.7% | 6.752 | 5.706 | +18.3% |
| hash-map-random-1 | 20000 | 19.079 | 11.505 | +65.8% | 19.389 | 14.892 | +30.2% |
| hash-map-sorted-1 | 20000 | 18.774 | 11.219 | +67.3% | 19.115 | 14.892 | +28.4% |
| hash-map-reverse-1 | 20000 | 18.586 | 11.388 | +63.2% | 19.438 | 14.867 | +30.7% |
| hash-map-churn-1 | 20000 | 19.445 | 11.626 | +67.3% | 19.426 | 15.060 | +29.0% |
| avl-tree-random-1 | 20000 | 95.819 | 38.154 | +151.1% | 138.728 | 49.360 | +181.1% |
| avl-tree-sorted-1 | 20000 | 84.286 | 32.993 | +155.5% | 121.066 | 44.762 | +170.5% |
| avl-tree-reverse-1 | 20000 | 86.077 | 33.883 | +154.0% | 124.305 | 45.778 | +171.5% |
| avl-tree-churn-1 | 20000 | 85.230 | 33.303 | +155.9% | 121.353 | 46.684 | +159.9% |
| zlib-stored-0-1 | 20000 | 7.683 | 6.047 | +27.1% | 9.076 | 6.607 | +37.4% |
| zlib-stored-1-1 | 20000 | 9.537 | 7.397 | +28.9% | 10.766 | 7.624 | +41.2% |
| adler-0-1 | 20000 | 5.881 | 5.751 | +2.3%† | 8.205 | 6.483 | +26.6% |
| adler-1-1 | 20000 | 5.793 | 5.243 | +10.5% | 7.665 | 6.054 | +26.6% |
| sort-random-64 | 20000 | 67.497 | 19.712 | +242.4% | 53.107 | 26.193 | +102.8% |
| sort-sorted-64 | 20000 | 66.350 | 20.438 | +224.6% | 46.545 | 25.925 | +79.5% |
| sort-reverse-64 | 20000 | 66.489 | 20.055 | +231.5% | 45.298 | 24.870 | +82.1% |
| sort-duplicates-64 | 20000 | 68.398 | 21.023 | +225.3% | 51.167 | 26.046 | +96.4% |
| queue-grow-drain-64 | 20000 | 56.613 | 23.104 | +145.0% | 40.428 | 27.738 | +45.7% |
| queue-alternating-64 | 20000 | 51.078 | 18.766 | +172.2% | 34.127 | 23.167 | +47.3% |
| queue-wraparound-64 | 20000 | 8.196 | 6.543 | +25.3% | 9.356 | 7.115 | +31.5% |
| queue-mixed-64 | 20000 | 31.421 | 12.826 | +145.0% | 23.917 | 15.917 | +50.3% |
| heap-0-64 | 20000 | 58.823 | 27.956 | +110.4% | 51.338 | 30.681 | +67.3% |
| heap-1-64 | 20000 | 51.610 | 19.040 | +171.1% | 37.538 | 25.594 | +46.7% |
| heap-2-64 | 20000 | 8.016 | 6.056 | +32.4% | 9.452 | 7.415 | +27.5% |
| heap-3-64 | 20000 | 28.463 | 11.726 | +142.7% | 25.727 | 16.193 | +58.9% |
| hash-map-random-64 | 20000 | 71.564 | 29.655 | +141.3% | 55.656 | 40.953 | +35.9% |
| hash-map-sorted-64 | 20000 | 76.174 | 30.467 | +150.0% | 64.436 | 45.503 | +41.6% |
| hash-map-reverse-64 | 20000 | 76.618 | 31.419 | +143.9% | 65.460 | 45.771 | +43.0% |
| hash-map-churn-64 | 13952 | 77.856 | 38.524 | +102.1% | 67.167 | 48.821 | +37.6% |
| avl-tree-random-64 | 3671 | 69.622 | 42.786 | +62.7% | 144.180 | 50.861 | +183.5% |
| avl-tree-sorted-64 | 1302 | 60.344 | 42.960 | +40.5% | 136.274 | 50.944 | +167.5% |
| avl-tree-reverse-64 | 1160 | 56.998 | 40.435 | +41.0% | 130.370 | 47.274 | +175.8% |
| avl-tree-churn-64 | 2824 | 64.849 | 40.409 | +60.5% | 143.238 | 48.670 | +194.3% |
| zlib-stored-0-64 | 20000 | 58.969 | 18.033 | +227.0% | 37.517 | 21.531 | +74.2% |
| zlib-stored-1-64 | 20000 | 60.148 | 18.808 | +219.8% | 38.139 | 21.994 | +73.4% |
| adler-0-64 | 20000 | 14.508 | 8.710 | +66.6% | 10.756 | 9.157 | +17.5% |
| adler-1-64 | 20000 | 15.297 | 9.096 | +68.2% | 11.605 | 9.874 | +17.5% |
| sort-random-512 | 4917 | 234.034 | 41.732 | +460.8% | 124.826 | 50.215 | +148.6% |
| sort-sorted-512 | 6556 | 294.286 | 40.458 | +627.4% | 122.790 | 53.735 | +128.5% |
| sort-reverse-512 | 5717 | 266.815 | 40.269 | +562.6% | 114.490 | 51.575 | +122.0% |
| sort-duplicates-512 | 5548 | 251.388 | 41.215 | +509.9% | 131.199 | 51.035 | +157.1% |
| queue-grow-drain-512 | 6049 | 136.539 | 41.136 | +231.9% | 74.306 | 50.415 | +47.4% |
| queue-alternating-512 | 6534 | 127.509 | 40.296 | +216.4% | 70.446 | 45.470 | +54.9% |
| queue-wraparound-512 | 20000 | 7.617 | 6.042 | +26.1% | 8.521 | 6.519 | +30.7% |
| queue-mixed-512 | 13217 | 140.942 | 41.582 | +239.0% | 86.579 | 53.057 | +63.2% |
| heap-0-512 | 3651 | 103.123 | 37.304 | +176.4% | 79.747 | 43.769 | +82.2% |
| heap-1-512 | 8387 | 163.191 | 40.943 | +298.6% | 89.464 | 54.227 | +65.0% |
| heap-2-512 | 20000 | 8.344 | 7.225 | +15.5% | 10.089 | 7.828 | +28.9% |
| heap-3-512 | 8463 | 104.145 | 40.784 | +155.4% | 84.331 | 45.444 | +85.6% |
| hash-map-random-512 | 4643 | 109.973 | 41.358 | +165.9% | 74.204 | 55.107 | +34.7% |
| hash-map-sorted-512 | 4979 | 115.541 | 40.653 | +184.2% | 77.317 | 56.395 | +37.1% |
| hash-map-reverse-512 | 4855 | 112.028 | 40.076 | +179.5% | 75.849 | 55.120 | +37.6% |
| hash-map-churn-512 | 2558 | 87.965 | 42.149 | +108.7% | 70.809 | 53.435 | +32.5% |
| avl-tree-random-512 | 516 | 59.833 | 41.792 | +43.2% | 129.993 | 47.509 | +173.6% |
| avl-tree-sorted-512 | 246 | 60.313 | 43.006 | +40.2% | 141.346 | 51.843 | +172.6% |
| avl-tree-reverse-512 | 245 | 59.422 | 41.877 | +41.9% | 142.369 | 51.066 | +178.8% |
| avl-tree-churn-512 | 661 | 60.854 | 39.573 | +53.8% | 125.618 | 45.313 | +177.2% |
| zlib-stored-0-512 | 6434 | 138.869 | 40.822 | +240.2% | 73.174 | 45.947 | +59.3% |
| zlib-stored-1-512 | 6948 | 148.659 | 40.724 | +265.0% | 76.476 | 46.418 | +64.8% |
| adler-0-512 | 20000 | 79.973 | 33.946 | +135.6% | 35.851 | 33.998 | +5.5% |
| adler-1-512 | 20000 | 81.875 | 36.015 | +127.3% | 38.211 | 36.489 | +4.7% |

## Reproduction and raw data

```sh
bun bench/algorithms/run.ts --sizes 0,1,64,512 --samples 31 --warmups 5 --batches 32 --target-ms 40 --max-batches 20000 --out bench/algorithms/results/2026-11-29-extended
```

Use a fresh output directory when rerunning. Raw generated sources, binaries, exact build commands, inputs, validation output, calibration pilots, samples and environment are retained in `results/2026-11-29-extended/` (ignored by Git).
Portable [sample data](extended-samples.jsonl) and [environment/summary](extended-environment.json) are committed alongside this report. Each JSONL record retains the fixture identity, all timing samples and the descriptive interval. Full per-process output remains in the raw artifact directory.
