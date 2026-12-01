# Implemented benchmark suggestions: measured changes

Before artifacts: /tmp/benchmark-paired-small. After artifacts: /tmp/benchmark-paired-small.

Compiler revisions: 88cd5118f1d1b1d2b2f3820e735dec849bd96690 → 88cd5118f1d1b1d2b2f3820e735dec849bd96690.

Negative time change means faster. Source variants compare against controls built with the same after compiler. Revision comparisons use unchanged source. Samples include process startup, text input parsing, construction, all batch work, validation, final output and cleanup. RSS is a separate single run. Intervals are descriptive bootstrap 95%; runs are sequential cohorts on an uncontrolled host. No kernel-only or allocation-volume claims.

| Comparison | Fixture | Target | Before ms | After ms | Speedup | Time change (95%) | RSS before → after |
| --- | --- | --- | ---: | ---: | ---: | --- | --- |
| source: heap-indexed / heap | heap-indexed-heap-0-512 | laminar-c | 20.964 | 21.265 | 0.99× | 1.4% (-8.9% to 9.3%) | 1605632 → 1622016 |
| source: heap-indexed / heap | heap-indexed-heap-0-512 | laminar-go | 29.828 | 29.308 | 1.02× | -1.7% (-10.5% to 5.9%) | 9977856 → 9994240 |
| source: heap-indexed / heap | heap-indexed-heap-0-512 | c | 16.528 | 15.884 | 1.04× | -3.9% (-15.0% to 2.0%) | 1507328 → 1507328 |
| source: heap-indexed / heap | heap-indexed-heap-0-512 | go | 18.943 | 19.492 | 0.97× | 2.9% (-5.2% to 15.4%) | 10190848 → 9781248 |
| source: heap-swap / heap | heap-swap-heap-0-512 | laminar-c | 20.964 | 20.788 | 1.01× | -0.8% (-8.5% to 9.0%) | 1605632 → 1638400 |
| source: heap-swap / heap | heap-swap-heap-0-512 | laminar-go | 29.828 | 24.949 | 1.20× | -16.4% (-23.9% to -11.4%) | 9977856 → 10125312 |
| source: heap-swap / heap | heap-swap-heap-0-512 | c | 16.528 | 16.180 | 1.02× | -2.1% (-14.2% to 8.9%) | 1507328 → 1507328 |
| source: heap-swap / heap | heap-swap-heap-0-512 | go | 18.943 | 19.117 | 0.99× | 0.9% (-6.3% to 14.2%) | 10190848 → 10944512 |
| source: heap-indexed / heap | heap-indexed-heap-1-512 | laminar-c | 10.909 | 10.655 | 1.02× | -2.3% (-14.8% to 21.8%) | 1622016 → 1622016 |
| source: heap-indexed / heap | heap-indexed-heap-1-512 | laminar-go | 17.855 | 17.594 | 1.01× | -1.5% (-8.3% to 7.7%) | 10649600 → 10485760 |
| source: heap-indexed / heap | heap-indexed-heap-1-512 | c | 8.956 | 9.067 | 0.99× | 1.2% (-14.3% to 18.2%) | 1507328 → 1507328 |
| source: heap-indexed / heap | heap-indexed-heap-1-512 | go | 12.260 | 12.224 | 1.00× | -0.3% (-12.8% to 17.9%) | 10125312 → 10321920 |
| source: heap-swap / heap | heap-swap-heap-1-512 | laminar-c | 10.909 | 12.904 | 0.85× | 18.3% (-9.0% to 32.5%) | 1622016 → 1638400 |
| source: heap-swap / heap | heap-swap-heap-1-512 | laminar-go | 17.855 | 16.586 | 1.08× | -7.1% (-10.3% to 7.8%) | 10649600 → 10469376 |
| source: heap-swap / heap | heap-swap-heap-1-512 | c | 8.956 | 9.477 | 0.95× | 5.8% (-13.0% to 20.8%) | 1507328 → 1507328 |
| source: heap-swap / heap | heap-swap-heap-1-512 | go | 12.260 | 11.699 | 1.05× | -4.6% (-16.2% to 13.4%) | 10125312 → 10190848 |
| source: heap-indexed / heap | heap-indexed-heap-2-512 | laminar-c | 4.181 | 4.073 | 1.03× | -2.6% (-13.2% to 5.5%) | 1556480 → 1523712 |
| source: heap-indexed / heap | heap-indexed-heap-2-512 | laminar-go | 4.906 | 5.237 | 0.94× | 6.7% (-2.4% to 16.7%) | 4325376 → 4554752 |
| source: heap-indexed / heap | heap-indexed-heap-2-512 | c | 3.984 | 3.943 | 1.01× | -1.0% (-10.8% to 6.2%) | 1523712 → 1507328 |
| source: heap-indexed / heap | heap-indexed-heap-2-512 | go | 4.986 | 5.166 | 0.97× | 3.6% (-3.7% to 10.8%) | 4489216 → 4767744 |
| source: heap-swap / heap | heap-swap-heap-2-512 | laminar-c | 4.181 | 4.368 | 0.96× | 4.5% (-9.3% to 9.1%) | 1556480 → 1540096 |
| source: heap-swap / heap | heap-swap-heap-2-512 | laminar-go | 4.906 | 5.191 | 0.95× | 5.8% (-3.3% to 9.2%) | 4325376 → 4489216 |
| source: heap-swap / heap | heap-swap-heap-2-512 | c | 3.984 | 3.941 | 1.01× | -1.1% (-11.8% to 4.4%) | 1523712 → 1507328 |
| source: heap-swap / heap | heap-swap-heap-2-512 | go | 4.986 | 4.860 | 1.03× | -2.5% (-6.7% to 3.8%) | 4489216 → 4505600 |
| source: heap-indexed / heap | heap-indexed-heap-3-512 | laminar-c | 9.972 | 10.193 | 0.98× | 2.2% (-11.5% to 14.1%) | 1605632 → 1589248 |
| source: heap-indexed / heap | heap-indexed-heap-3-512 | laminar-go | 15.124 | 15.486 | 0.98× | 2.4% (-9.6% to 13.3%) | 9109504 → 9355264 |
| source: heap-indexed / heap | heap-indexed-heap-3-512 | c | 8.430 | 8.214 | 1.03× | -2.6% (-8.2% to 8.2%) | 1523712 → 1523712 |
| source: heap-indexed / heap | heap-indexed-heap-3-512 | go | 10.145 | 11.473 | 0.88× | 13.1% (-8.0% to 25.0%) | 9863168 → 9994240 |
| source: heap-swap / heap | heap-swap-heap-3-512 | laminar-c | 9.972 | 10.128 | 0.98× | 1.6% (-8.0% to 13.9%) | 1605632 → 1654784 |
| source: heap-swap / heap | heap-swap-heap-3-512 | laminar-go | 15.124 | 13.365 | 1.13× | -11.6% (-20.9% to 1.2%) | 9109504 → 9256960 |
| source: heap-swap / heap | heap-swap-heap-3-512 | c | 8.430 | 8.344 | 1.01× | -1.0% (-7.2% to 13.6%) | 1523712 → 1507328 |
| source: heap-swap / heap | heap-swap-heap-3-512 | go | 10.145 | 10.193 | 1.00× | 0.5% (-18.0% to 5.9%) | 9863168 → 9404416 |
| source: zlib-stored-packed / zlib-stored | zlib-stored-packed-zlib-stored-0-512 | laminar-c | 13.116 | 12.816 | 1.02× | -2.3% (-26.8% to 5.2%) | 1622016 → 1654784 |
| source: zlib-stored-packed / zlib-stored | zlib-stored-packed-zlib-stored-0-512 | laminar-go | 16.443 | 13.194 | 1.25× | -19.8% (-25.2% to -9.7%) | 11288576 → 6701056 |
| source: zlib-stored-packed / zlib-stored | zlib-stored-packed-zlib-stored-0-512 | c | 10.180 | 9.807 | 1.04× | -3.7% (-17.9% to 22.3%) | 1556480 → 1540096 |
| source: zlib-stored-packed / zlib-stored | zlib-stored-packed-zlib-stored-0-512 | go | 11.995 | 11.190 | 1.07× | -6.7% (-13.9% to 14.1%) | 9715712 → 5865472 |
| source: zlib-stored-packed / zlib-stored | zlib-stored-packed-zlib-stored-1-512 | laminar-c | 12.738 | 10.864 | 1.17× | -14.7% (-30.8% to 0.2%) | 1638400 → 1638400 |
| source: zlib-stored-packed / zlib-stored | zlib-stored-packed-zlib-stored-1-512 | laminar-go | 16.463 | 13.291 | 1.24× | -19.3% (-27.9% to -9.4%) | 9584640 → 6635520 |
| source: zlib-stored-packed / zlib-stored | zlib-stored-packed-zlib-stored-1-512 | c | 9.865 | 10.657 | 0.93× | 8.0% (-16.7% to 30.6%) | 1540096 → 1540096 |
| source: zlib-stored-packed / zlib-stored | zlib-stored-packed-zlib-stored-1-512 | go | 12.391 | 11.392 | 1.09× | -8.1% (-21.3% to 10.7%) | 9519104 → 5619712 |
| source: adler32-packed / adler32 | adler32-packed-adler-0-512 | laminar-c | 5.707 | 6.080 | 0.94× | 6.5% (-1.6% to 14.0%) | 1572864 → 1572864 |
| source: adler32-packed / adler32 | adler32-packed-adler-0-512 | laminar-go | 7.097 | 7.251 | 0.98× | 2.2% (-4.9% to 9.9%) | 4276224 → 4292608 |
| source: adler32-packed / adler32 | adler32-packed-adler-0-512 | c | 6.027 | 6.199 | 0.97× | 2.8% (-4.9% to 19.0%) | 1490944 → 1490944 |
| source: adler32-packed / adler32 | adler32-packed-adler-0-512 | go | 6.792 | 6.977 | 0.97× | 2.7% (-2.0% to 10.4%) | 4587520 → 4718592 |
| source: adler32-view / adler32-packed | adler32-view-adler-0-512 | laminar-c | 6.080 | 6.144 | 0.99× | 1.0% (-6.2% to 6.8%) | 1572864 → 1605632 |
| source: adler32-view / adler32-packed | adler32-view-adler-0-512 | laminar-go | 7.251 | 6.984 | 1.04× | -3.7% (-13.3% to 5.9%) | 4292608 → 4325376 |
| source: adler32-view / adler32-packed | adler32-view-adler-0-512 | c | 6.199 | 6.157 | 1.01× | -0.7% (-10.6% to 6.5%) | 1490944 → 1490944 |
| source: adler32-view / adler32-packed | adler32-view-adler-0-512 | go | 6.977 | 6.916 | 1.01× | -0.9% (-11.3% to 5.2%) | 4718592 → 4718592 |
| source: adler32-packed / adler32 | adler32-packed-adler-1-512 | laminar-c | 5.977 | 6.545 | 0.91× | 9.5% (-4.8% to 18.1%) | 1572864 → 1572864 |
| source: adler32-packed / adler32 | adler32-packed-adler-1-512 | laminar-go | 7.316 | 7.198 | 1.02× | -1.6% (-9.3% to 3.5%) | 4194304 → 4177920 |
| source: adler32-packed / adler32 | adler32-packed-adler-1-512 | c | 5.824 | 6.162 | 0.95× | 5.8% (-0.3% to 12.5%) | 1490944 → 1490944 |
| source: adler32-packed / adler32 | adler32-packed-adler-1-512 | go | 6.849 | 7.137 | 0.96× | 4.2% (-6.6% to 12.6%) | 4308992 → 4423680 |
| source: adler32-view / adler32-packed | adler32-view-adler-1-512 | laminar-c | 6.545 | 6.680 | 0.98× | 2.1% (-7.9% to 15.9%) | 1572864 → 1605632 |
| source: adler32-view / adler32-packed | adler32-view-adler-1-512 | laminar-go | 7.198 | 7.090 | 1.02× | -1.5% (-9.2% to 7.1%) | 4177920 → 4259840 |
| source: adler32-view / adler32-packed | adler32-view-adler-1-512 | c | 6.162 | 6.364 | 0.97× | 3.3% (-11.1% to 10.2%) | 1490944 → 1490944 |
| source: adler32-view / adler32-packed | adler32-view-adler-1-512 | go | 7.137 | 6.874 | 1.04× | -3.7% (-8.0% to 10.0%) | 4423680 → 4308992 |
