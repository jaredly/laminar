# Optimization costs

Revision `cf7c8117ee773d3809ff13c9f0e2e41d06b97eb4`, Ubuntu clang version 18.1.3 (1ubuntu1), Bun 1.4.5, Intel(R) Xeon(R) Processor @ 2.30GHz on linux x64. 2026-12-29.

Timed builds use `-std=c11 -Wall -Wextra -Werror -pedantic -O2`, without counters. Each time is one process, 7 samples after a warm-up.

| Workload | Optimized | n | Rounds | Checksum | Allocations | Peak live bytes | Retains | Releases | Copied bytes | C bytes | Binary bytes | Median ms | Min–max ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| boxed-rebuild | no | 1000 | 500 | 999500 | 501000 | 12024000 | 0 | 501000 | 0 | 4793 | 17608 | 23.20 | 22.85–24.43 |
| boxed-rebuild | yes | 1000 | 500 | 999500 | 501000 | 12024000 | 0 | 501000 | 0 | 4793 | 17608 | 23.40 | 21.64–24.47 |
| closure-unit | no | 1000 | 500 | 500000 | 500000 | 1 | 0 | 500000 | 0 | 3950 | 17528 | 1.48 | 1.44–1.55 |
| closure-unit | yes | 1000 | 500 | 500000 | 0 | 0 | 0 | 0 | 0 | 2645 | 17072 | 1.37 | 1.20–1.47 |
| closure-owned | no | 1000 | 200 | 200000 | 400000 | 22 | 0 | 400000 | 978600 | 6761 | 17984 | 13.56 | 13.38–13.81 |
| closure-owned | yes | 1000 | 200 | 200000 | 400000 | 22 | 0 | 400000 | 978600 | 6761 | 17984 | 13.69 | 13.52–13.96 |
| vector-grown | no | 64 | 5000 | 12822500 | 25000 | 768 | 0 | 25000 | 2400000 | 7865 | 21656 | 4.29 | 4.21–4.45 |
| vector-grown | yes | 64 | 5000 | 12822500 | 25000 | 768 | 0 | 25000 | 2400000 | 7865 | 21656 | 4.24 | 4.16–4.33 |
| vector-moved | no | 64 | 5000 | 64 | 2 | 536 | 0 | 2 | 504 | 16619 | 18064 | 1.25 | 1.17–1.34 |
| vector-moved | yes | 64 | 5000 | 64 | 2 | 536 | 0 | 2 | 504 | 16619 | 18064 | 1.19 | 1.13–1.36 |
| nested-aggregates | no | 16 | 5000 | 12662500 | 170000 | 1312 | 0 | 170000 | 5124576 | 10317 | 22296 | 3.85 | 3.77–4.00 |
| nested-aggregates | yes | 16 | 5000 | 12662500 | 170000 | 1312 | 0 | 170000 | 5124576 | 10317 | 22296 | 3.92 | 3.81–4.01 |
| numeric | no | 1000 | 2000 | 2268625536 | 0 | 0 | 0 | 0 | 0 | 2371 | 17104 | 2.81 | 2.69–2.89 |
| numeric | yes | 1000 | 2000 | 2268625536 | 0 | 0 | 0 | 0 | 0 | 2371 | 17104 | 2.76 | 2.71–2.83 |
