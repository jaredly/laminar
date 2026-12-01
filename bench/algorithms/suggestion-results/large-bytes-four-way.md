# Process execution and build costs

All times include startup, parsing, construction, repeated work, final full output and cleanup. No kernel-only attribution. RSS comes from separate runs. Go GC defaults preserved. Timing profile: uninstrumented.

Percent difference = 100 × (Laminar median / matching handwritten median − 1). Positive means slower. Intervals are descriptive 95% bootstrap intervals, not guarantees on this uncontrolled host.

| Fixture | Implementation | Status | Median ms | p10–p90 ms | Difference | 95% interval | Batches |
| --- | --- | --- | ---: | --- | ---: | --- | ---: |
| zlib-stored-0-65535 | laminar-c | ok | 91.524 | 87.940–95.967 | +70.5% | +64.7% to +75.5% | 64 |
| zlib-stored-0-65535 | laminar-go | ok | 240.754 | 218.116–255.300 | +270.2% | +243.3% to +288.9% | 64 |
| zlib-stored-0-65535 | c | ok | 53.681 | 51.514–56.951 | — | — | 64 |
| zlib-stored-0-65535 | go | ok | 65.039 | 59.987–71.302 | — | — | 64 |
| zlib-stored-1-65535 | laminar-c | ok | 87.548 | 86.319–89.087 | +66.0% | +63.9% to +67.1% | 64 |
| zlib-stored-1-65535 | laminar-go | ok | 217.250 | 213.165–222.694 | +256.6% | +251.7% to +261.1% | 64 |
| zlib-stored-1-65535 | c | ok | 52.742 | 50.916–53.494 | — | — | 64 |
| zlib-stored-1-65535 | go | ok | 60.927 | 60.288–62.209 | — | — | 64 |
| adler-0-65535 | laminar-c | ok | 28.355 | 25.795–30.694 | +49.7% | +37.0% to +57.9% | 64 |
| adler-0-65535 | laminar-go | ok | 41.626 | 39.204–43.144 | +68.4% | +59.4% to +74.1% | 64 |
| adler-0-65535 | c | ok | 18.935 | 18.183–19.894 | — | — | 64 |
| adler-0-65535 | go | ok | 24.713 | 24.023–26.131 | — | — | 64 |
| adler-1-65535 | laminar-c | ok | 29.339 | 27.587–30.631 | +44.3% | +35.2% to +53.7% | 64 |
| adler-1-65535 | laminar-go | ok | 41.344 | 38.511–43.218 | +54.0% | +47.1% to +66.7% | 64 |
| adler-1-65535 | c | ok | 20.337 | 18.151–21.278 | — | — | 64 |
| adler-1-65535 | go | ok | 26.854 | 23.402–27.978 | — | — | 64 |
| zlib-stored-packed-zlib-stored-0-65535 | laminar-c | ok | 64.628 | 63.767–69.740 | +22.7% | +16.4% to +25.6% | 64 |
| zlib-stored-packed-zlib-stored-0-65535 | laminar-go | ok | 162.552 | 155.789–168.333 | +168.7% | +156.4% to +178.1% | 64 |
| zlib-stored-packed-zlib-stored-0-65535 | c | ok | 52.690 | 52.144–55.724 | — | — | 64 |
| zlib-stored-packed-zlib-stored-0-65535 | go | ok | 60.490 | 58.939–63.224 | — | — | 64 |
| zlib-stored-packed-zlib-stored-1-65535 | laminar-c | ok | 64.333 | 62.082–68.770 | +18.3% | +13.1% to +27.5% | 64 |
| zlib-stored-packed-zlib-stored-1-65535 | laminar-go | ok | 163.539 | 159.540–167.205 | +174.3% | +160.2% to +180.4% | 64 |
| zlib-stored-packed-zlib-stored-1-65535 | c | ok | 54.390 | 50.940–57.348 | — | — | 64 |
| zlib-stored-packed-zlib-stored-1-65535 | go | ok | 59.613 | 57.582–63.520 | — | — | 64 |
| adler32-packed-adler-0-65535 | laminar-c | ok | 34.304 | 30.213–35.613 | +37.7% | +30.3% to +43.2% | 64 |
| adler32-packed-adler-0-65535 | laminar-go | ok | 45.012 | 42.319–47.072 | +39.7% | +31.2% to +50.3% | 64 |
| adler32-packed-adler-0-65535 | c | ok | 24.914 | 22.899–26.495 | — | — | 64 |
| adler32-packed-adler-0-65535 | go | ok | 32.218 | 29.394–33.441 | — | — | 64 |
| adler32-view-adler-0-65535 | laminar-c | ok | 34.349 | 32.576–34.833 | +40.0% | +32.1% to +50.9% | 64 |
| adler32-view-adler-0-65535 | laminar-go | ok | 45.101 | 44.063–45.414 | +45.9% | +40.2% to +47.2% | 64 |
| adler32-view-adler-0-65535 | c | ok | 24.536 | 22.384–26.492 | — | — | 64 |
| adler32-view-adler-0-65535 | go | ok | 30.909 | 29.659–32.003 | — | — | 64 |
| adler32-packed-adler-1-65535 | laminar-c | ok | 32.927 | 31.180–34.704 | +32.4% | +29.4% to +40.6% | 64 |
| adler32-packed-adler-1-65535 | laminar-go | ok | 44.120 | 42.165–45.416 | +46.7% | +41.6% to +55.2% | 64 |
| adler32-packed-adler-1-65535 | c | ok | 24.878 | 23.154–25.519 | — | — | 64 |
| adler32-packed-adler-1-65535 | go | ok | 30.079 | 27.821–31.164 | — | — | 64 |
| adler32-view-adler-1-65535 | laminar-c | ok | 34.302 | 32.005–35.385 | +39.2% | +34.8% to +43.5% | 64 |
| adler32-view-adler-1-65535 | laminar-go | ok | 45.024 | 42.939–45.775 | +56.5% | +48.2% to +58.8% | 64 |
| adler32-view-adler-1-65535 | c | ok | 24.645 | 22.039–25.370 | — | — | 64 |
| adler32-view-adler-1-65535 | go | ok | 28.769 | 27.875–30.184 | — | — | 64 |
| crc32-adler-0-65535 | laminar-c | ok | 44.330 | 42.963–47.202 | +22.6% | +18.8% to +30.2% | 64 |
| crc32-adler-0-65535 | laminar-go | ok | 65.333 | 63.605–66.689 | +23.4% | +20.1% to +25.3% | 64 |
| crc32-adler-0-65535 | c | ok | 36.144 | 32.955–37.876 | — | — | 64 |
| crc32-adler-0-65535 | go | ok | 52.943 | 50.967–54.527 | — | — | 64 |
| fnv1a32-adler-0-65535 | laminar-c | ok | 25.254 | 20.875–27.160 | +50.7% | +35.4% to +78.0% | 64 |
| fnv1a32-adler-0-65535 | laminar-go | ok | 36.588 | 33.636–37.277 | +64.9% | +57.2% to +70.8% | 64 |
| fnv1a32-adler-0-65535 | c | ok | 16.760 | 13.466–18.095 | — | — | 64 |
| fnv1a32-adler-0-65535 | go | ok | 22.186 | 19.298–23.188 | — | — | 64 |
| crc32-adler-1-65535 | laminar-c | ok | 44.796 | 42.266–46.283 | +23.8% | +21.5% to +27.2% | 64 |
| crc32-adler-1-65535 | laminar-go | ok | 65.438 | 63.793–66.310 | +26.7% | +25.5% to +30.9% | 64 |
| crc32-adler-1-65535 | c | ok | 36.180 | 34.535–36.735 | — | — | 64 |
| crc32-adler-1-65535 | go | ok | 51.655 | 49.804–52.261 | — | — | 64 |
| fnv1a32-adler-1-65535 | laminar-c | ok | 25.731 | 24.123–27.147 | +52.9% | +43.8% to +70.8% | 64 |
| fnv1a32-adler-1-65535 | laminar-go | ok | 36.305 | 33.025–37.889 | +64.5% | +54.1% to +68.7% | 64 |
| fnv1a32-adler-1-65535 | c | ok | 16.825 | 13.751–17.892 | — | — | 64 |
| fnv1a32-adler-1-65535 | go | ok | 22.067 | 21.255–23.629 | — | — | 64 |
| crc32-known-123456789 | laminar-c | ok | 4.709 | 4.102–5.261 | -1.3% | -14.2% to +13.5% | 64 |
| crc32-known-123456789 | laminar-go | ok | 5.747 | 4.763–5.944 | +7.5% | -5.1% to +17.0% | 64 |
| crc32-known-123456789 | c | ok | 4.769 | 4.172–5.530 | — | — | 64 |
| crc32-known-123456789 | go | ok | 5.345 | 4.587–5.682 | — | — | 64 |
| crc32-known-hello | laminar-c | ok | 7.058 | 4.566–7.742 | +19.3% | -15.3% to +33.9% | 64 |
| crc32-known-hello | laminar-go | ok | 6.239 | 5.705–7.856 | -7.3% | -13.8% to +18.0% | 64 |
| crc32-known-hello | c | ok | 5.917 | 4.792–7.759 | — | — | 64 |
| crc32-known-hello | go | ok | 6.729 | 5.642–8.000 | — | — | 64 |
| crc32-every-byte | laminar-c | ok | 5.685 | 4.828–8.031 | +2.2% | -6.2% to +19.2% | 64 |
| crc32-every-byte | laminar-go | ok | 6.906 | 5.765–7.612 | +5.9% | -8.7% to +18.7% | 64 |
| crc32-every-byte | c | ok | 5.561 | 5.051–6.326 | — | — | 64 |
| crc32-every-byte | go | ok | 6.523 | 5.311–7.465 | — | — | 64 |
| fnv1a32-known-123456789 | laminar-c | ok | 5.692 | 4.236–7.290 | -6.9% | -19.3% to +19.4% | 64 |
| fnv1a32-known-123456789 | laminar-go | ok | 6.423 | 4.957–7.981 | -1.9% | -18.2% to +17.0% | 64 |
| fnv1a32-known-123456789 | c | ok | 6.114 | 4.193–6.941 | — | — | 64 |
| fnv1a32-known-123456789 | go | ok | 6.550 | 4.614–7.637 | — | — | 64 |
| fnv1a32-known-hello | laminar-c | ok | 4.834 | 4.084–6.177 | -0.7% | -15.3% to +15.6% | 64 |
| fnv1a32-known-hello | laminar-go | ok | 5.782 | 5.169–7.447 | -5.4% | -20.5% to +36.1% | 64 |
| fnv1a32-known-hello | c | ok | 4.869 | 4.292–6.638 | — | — | 64 |
| fnv1a32-known-hello | go | ok | 6.112 | 5.022–7.415 | — | — | 64 |
| fnv1a32-every-byte | laminar-c | ok | 4.705 | 4.261–4.834 | +6.2% | -3.0% to +9.8% | 64 |
| fnv1a32-every-byte | laminar-go | ok | 5.205 | 4.885–5.687 | -4.1% | -9.2% to +2.7% | 64 |
| fnv1a32-every-byte | c | ok | 4.432 | 4.282–4.769 | — | — | 64 |
| fnv1a32-every-byte | go | ok | 5.428 | 5.080–5.818 | — | — | 64 |

| Build | Status | Fresh-process ms | Source bytes | Binary bytes |
| --- | --- | ---: | ---: | ---: |
| adler32-laminar-c | ok | 400.7 | 12133 | 35368 |
| adler32-laminar-go | ok | 577.1 | 3968 | 2510530 |
| adler32-c | ok | 113.5 | 521 | 33560 |
| adler32-go | ok | 199.9 | 624 | 2971442 |
| adler32-packed-laminar-c | ok | 413.1 | 12223 | 35416 |
| adler32-packed-laminar-go | ok | 373.8 | 4198 | 2510530 |
| adler32-packed-c | ok | 102.7 | 540 | 33560 |
| adler32-packed-go | ok | 175.6 | 654 | 2971442 |
| adler32-view-laminar-c | ok | 386.6 | 13200 | 35544 |
| adler32-view-laminar-go | ok | 353.0 | 4872 | 2510546 |
| adler32-view-c | ok | 95.2 | 540 | 33560 |
| adler32-view-go | ok | 172.8 | 654 | 2971442 |
| zlib-stored-laminar-c | ok | 905.5 | 24322 | 36440 |
| zlib-stored-laminar-go | ok | 793.8 | 11086 | 2527602 |
| zlib-stored-c | ok | 119.0 | 1690 | 33816 |
| zlib-stored-go | ok | 173.9 | 1703 | 2971586 |
| zlib-stored-packed-laminar-c | ok | 835.9 | 24070 | 36472 |
| zlib-stored-packed-laminar-go | ok | 790.9 | 11521 | 2511074 |
| zlib-stored-packed-c | ok | 105.8 | 1678 | 33816 |
| zlib-stored-packed-go | ok | 155.1 | 1855 | 2971586 |
| crc32-laminar-c | ok | 411.3 | 13672 | 35704 |
| crc32-laminar-go | ok | 393.0 | 4962 | 2510562 |
| crc32-c | ok | 118.7 | 666 | 33560 |
| crc32-go | ok | 195.6 | 763 | 2971442 |
| fnv1a32-laminar-c | ok | 354.3 | 12442 | 35480 |
| fnv1a32-laminar-go | ok | 337.7 | 4386 | 2510530 |
| fnv1a32-c | ok | 95.4 | 560 | 33560 |
| fnv1a32-go | ok | 183.4 | 647 | 2971442 |
