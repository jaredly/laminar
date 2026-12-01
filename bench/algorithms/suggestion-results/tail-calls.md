# Implemented benchmark suggestions: measured changes

Before artifacts: /tmp/benchmark-pre-tail-results. After artifacts: /tmp/benchmark-post-tail-results.

Compiler revisions: 12071f9d0b7e205378ce4e9f0e48236ae221a417 → 54c141168721080ea69f705985522684bc626c49.

Negative time change means faster. Source variants compare against controls built with the same after compiler. Revision comparisons use unchanged source. Samples include process startup, text input parsing, construction, all batch work, validation, final output and cleanup. RSS is a separate single run. Intervals are descriptive bootstrap 95%; runs are sequential cohorts on an uncontrolled host. No kernel-only or allocation-volume claims.

| Comparison | Fixture | Target | Before ms | After ms | Speedup | Time change (95%) | RSS before → after |
| --- | --- | --- | ---: | ---: | ---: | --- | --- |
| compiler revision (unchanged source) | sort-random-512 | laminar-c | 52.097 | 30.066 | 1.73× | -42.3% (-44.5% to -38.2%) | 1769472 → 1622016 |
| compiler revision (unchanged source) | sort-random-512 | laminar-go | 34.617 | 34.700 | 1.00× | 0.2% (-3.1% to 6.6%) | 9945088 → 10338304 |
| compiler revision (unchanged source) | sort-random-512 | c | 16.412 | 16.848 | 0.97× | 2.7% (-3.3% to 13.4%) | 1540096 → 1540096 |
| compiler revision (unchanged source) | sort-random-512 | go | 20.381 | 21.387 | 0.95× | 4.9% (-5.0% to 13.9%) | 10092544 → 10076160 |
| compiler revision (unchanged source) | sort-sorted-512 | laminar-c | 51.725 | 31.235 | 1.66× | -39.6% (-43.0% to -37.9%) | 1769472 → 1622016 |
| compiler revision (unchanged source) | sort-sorted-512 | laminar-go | 30.348 | 30.001 | 1.01× | -1.1% (-6.4% to 2.8%) | 10846208 → 10420224 |
| compiler revision (unchanged source) | sort-sorted-512 | c | 14.279 | 15.540 | 0.92× | 8.8% (-6.9% to 18.3%) | 1540096 → 1540096 |
| compiler revision (unchanged source) | sort-sorted-512 | go | 19.960 | 19.567 | 1.02× | -2.0% (-10.2% to 4.8%) | 10305536 → 10600448 |
| compiler revision (unchanged source) | sort-reverse-512 | laminar-c | 52.773 | 30.038 | 1.76× | -43.1% (-46.5% to -38.4%) | 1769472 → 1622016 |
| compiler revision (unchanged source) | sort-reverse-512 | laminar-go | 29.420 | 31.642 | 0.93× | 7.6% (-4.4% to 13.9%) | 10682368 → 10174464 |
| compiler revision (unchanged source) | sort-reverse-512 | c | 14.020 | 15.818 | 0.89× | 12.8% (-5.2% to 30.0%) | 1540096 → 1540096 |
| compiler revision (unchanged source) | sort-reverse-512 | go | 19.412 | 20.406 | 0.95× | 5.1% (-5.7% to 18.4%) | 10993664 → 10502144 |
| compiler revision (unchanged source) | sort-duplicates-512 | laminar-c | 50.330 | 31.622 | 1.59× | -37.2% (-39.5% to -35.8%) | 1753088 → 1622016 |
| compiler revision (unchanged source) | sort-duplicates-512 | laminar-go | 32.457 | 35.053 | 0.93× | 8.0% (0.3% to 10.7%) | 10420224 → 9453568 |
| compiler revision (unchanged source) | sort-duplicates-512 | c | 13.719 | 16.380 | 0.84× | 19.4% (4.9% to 24.2%) | 1540096 → 1540096 |
| compiler revision (unchanged source) | sort-duplicates-512 | go | 17.147 | 20.151 | 0.85× | 17.5% (5.6% to 20.8%) | 10174464 → 10911744 |
| compiler revision (unchanged source) | queue-grow-drain-512 | laminar-c | 29.576 | 17.830 | 1.66× | -39.7% (-46.7% to -33.2%) | 2113536 → 1753088 |
| compiler revision (unchanged source) | queue-grow-drain-512 | laminar-go | 24.572 | 23.522 | 1.04× | -4.3% (-19.2% to 10.2%) | 10485760 → 11321344 |
| compiler revision (unchanged source) | queue-grow-drain-512 | c | 15.623 | 14.913 | 1.05× | -4.5% (-19.2% to 14.2%) | 1687552 → 1687552 |
| compiler revision (unchanged source) | queue-grow-drain-512 | go | 17.391 | 18.278 | 0.95× | 5.1% (-8.4% to 13.2%) | 10862592 → 11075584 |
| compiler revision (unchanged source) | queue-alternating-512 | laminar-c | 27.423 | 16.620 | 1.65× | -39.4% (-42.8% to -37.0%) | 1966080 → 1622016 |
| compiler revision (unchanged source) | queue-alternating-512 | laminar-go | 20.258 | 21.906 | 0.92× | 8.1% (-8.8% to 10.9%) | 9863168 → 10125312 |
| compiler revision (unchanged source) | queue-alternating-512 | c | 14.147 | 13.477 | 1.05× | -4.7% (-18.5% to 11.0%) | 1540096 → 1540096 |
| compiler revision (unchanged source) | queue-alternating-512 | go | 15.794 | 15.824 | 1.00× | 0.2% (-13.9% to 11.3%) | 9437184 → 9633792 |
| compiler revision (unchanged source) | queue-wraparound-512 | laminar-c | 6.096 | 6.164 | 0.99× | 1.1% (-12.2% to 15.2%) | 1654784 → 1556480 |
| compiler revision (unchanged source) | queue-wraparound-512 | laminar-go | 6.545 | 7.293 | 0.90× | 11.4% (-12.3% to 35.2%) | 4505600 → 4308992 |
| compiler revision (unchanged source) | queue-wraparound-512 | c | 6.116 | 5.066 | 1.21× | -17.2% (-27.7% to 16.8%) | 1523712 → 1523712 |
| compiler revision (unchanged source) | queue-wraparound-512 | go | 6.997 | 6.799 | 1.03× | -2.8% (-21.6% to 6.5%) | 4440064 → 4620288 |
| compiler revision (unchanged source) | queue-mixed-512 | laminar-c | 17.979 | 11.801 | 1.52× | -34.4% (-38.3% to -32.7%) | 1949696 → 1736704 |
| compiler revision (unchanged source) | queue-mixed-512 | laminar-go | 15.751 | 14.839 | 1.06× | -5.8% (-13.5% to -1.6%) | 9748480 → 9568256 |
| compiler revision (unchanged source) | queue-mixed-512 | c | 10.236 | 9.274 | 1.10× | -9.4% (-13.6% to -3.7%) | 1654784 → 1638400 |
| compiler revision (unchanged source) | queue-mixed-512 | go | 13.117 | 11.566 | 1.13× | -11.8% (-19.2% to -3.1%) | 10043392 → 9699328 |
| compiler revision (unchanged source) | heap-0-512 | laminar-c | 32.934 | 21.101 | 1.56× | -35.9% (-42.1% to -32.4%) | 1916928 → 1622016 |
| compiler revision (unchanged source) | heap-0-512 | laminar-go | 30.218 | 30.487 | 0.99× | 0.9% (-8.6% to 10.5%) | 9895936 → 10190848 |
| compiler revision (unchanged source) | heap-0-512 | c | 17.504 | 17.603 | 0.99× | 0.6% (-12.3% to 12.0%) | 1507328 → 1507328 |
| compiler revision (unchanged source) | heap-0-512 | go | 21.000 | 19.749 | 1.06× | -6.0% (-12.8% to 10.5%) | 10027008 → 10403840 |
| compiler revision (unchanged source) | heap-1-512 | laminar-c | 27.438 | 13.438 | 2.04× | -51.0% (-53.7% to -48.1%) | 1916928 → 1605632 |
| compiler revision (unchanged source) | heap-1-512 | laminar-go | 23.070 | 21.377 | 1.08× | -7.3% (-13.9% to 0.6%) | 10633216 → 10813440 |
| compiler revision (unchanged source) | heap-1-512 | c | 14.401 | 12.885 | 1.12× | -10.5% (-16.0% to 2.6%) | 1507328 → 1507328 |
| compiler revision (unchanged source) | heap-1-512 | go | 17.396 | 15.463 | 1.13× | -11.1% (-16.5% to 1.1%) | 10649600 → 10567680 |
| compiler revision (unchanged source) | heap-2-512 | laminar-c | 5.909 | 4.843 | 1.22× | -18.0% (-27.8% to 5.5%) | 1638400 → 1556480 |
| compiler revision (unchanged source) | heap-2-512 | laminar-go | 6.711 | 6.288 | 1.07× | -6.3% (-15.8% to 13.1%) | 4620288 → 4423680 |
| compiler revision (unchanged source) | heap-2-512 | c | 5.830 | 4.962 | 1.17× | -14.9% (-27.3% to 4.7%) | 1523712 → 1523712 |
| compiler revision (unchanged source) | heap-2-512 | go | 6.931 | 6.557 | 1.06× | -5.4% (-19.0% to 13.6%) | 4620288 → 4620288 |
| compiler revision (unchanged source) | heap-3-512 | laminar-c | 20.318 | 12.983 | 1.56× | -36.1% (-38.0% to -29.8%) | 1818624 → 1589248 |
| compiler revision (unchanged source) | heap-3-512 | laminar-go | 19.268 | 18.791 | 1.03× | -2.5% (-9.1% to 3.5%) | 9535488 → 9158656 |
| compiler revision (unchanged source) | heap-3-512 | c | 11.507 | 11.635 | 0.99× | 1.1% (-8.3% to 7.6%) | 1540096 → 1523712 |
| compiler revision (unchanged source) | heap-3-512 | go | 14.854 | 13.952 | 1.06× | -6.1% (-14.1% to 1.1%) | 10108928 → 9912320 |
| compiler revision (unchanged source) | zlib-stored-0-512 | laminar-c | 28.358 | 15.334 | 1.85× | -45.9% (-49.3% to -41.1%) | 1769472 → 1638400 |
| compiler revision (unchanged source) | zlib-stored-0-512 | laminar-go | 21.407 | 19.602 | 1.09× | -8.4% (-20.6% to 2.5%) | 10633216 → 9961472 |
| compiler revision (unchanged source) | zlib-stored-0-512 | c | 13.339 | 11.875 | 1.12× | -11.0% (-25.3% to 3.8%) | 1540096 → 1540096 |
| compiler revision (unchanged source) | zlib-stored-0-512 | go | 15.171 | 14.682 | 1.03× | -3.2% (-25.4% to 3.0%) | 10534912 → 10911744 |
| compiler revision (unchanged source) | zlib-stored-1-512 | laminar-c | 28.655 | 16.218 | 1.77× | -43.4% (-46.0% to -40.2%) | 1769472 → 1638400 |
| compiler revision (unchanged source) | zlib-stored-1-512 | laminar-go | 22.323 | 20.226 | 1.10× | -9.4% (-13.1% to -1.6%) | 10682368 → 10223616 |
| compiler revision (unchanged source) | zlib-stored-1-512 | c | 14.001 | 12.807 | 1.09× | -8.5% (-19.5% to -0.3%) | 1540096 → 1540096 |
| compiler revision (unchanged source) | zlib-stored-1-512 | go | 16.722 | 15.268 | 1.10× | -8.7% (-16.0% to -1.9%) | 10010624 → 10076160 |
| compiler revision (unchanged source) | adler-0-512 | laminar-c | 8.817 | 6.348 | 1.39× | -28.0% (-34.5% to -18.6%) | 1671168 → 1556480 |
| compiler revision (unchanged source) | adler-0-512 | laminar-go | 7.854 | 7.312 | 1.07× | -6.9% (-20.8% to 4.6%) | 4669440 → 4374528 |
| compiler revision (unchanged source) | adler-0-512 | c | 5.923 | 5.923 | 1.00× | -0.0% (-7.1% to 9.4%) | 1490944 → 1490944 |
| compiler revision (unchanged source) | adler-0-512 | go | 7.582 | 7.424 | 1.02× | -2.1% (-20.7% to 6.5%) | 4456448 → 4554752 |
| compiler revision (unchanged source) | adler-1-512 | laminar-c | 10.553 | 6.980 | 1.51× | -33.9% (-42.7% to -25.8%) | 1654784 → 1556480 |
| compiler revision (unchanged source) | adler-1-512 | laminar-go | 9.119 | 9.118 | 1.00× | -0.0% (-18.8% to 5.6%) | 4390912 → 4227072 |
| compiler revision (unchanged source) | adler-1-512 | c | 7.645 | 7.342 | 1.04× | -4.0% (-13.4% to 6.1%) | 1490944 → 1490944 |
| compiler revision (unchanged source) | adler-1-512 | go | 9.679 | 9.146 | 1.06× | -5.5% (-23.9% to 0.9%) | 4341760 → 4308992 |
