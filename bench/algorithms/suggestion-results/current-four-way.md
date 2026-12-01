# Process execution and build costs

All times include startup, parsing, construction, repeated work, final full output and cleanup. No kernel-only attribution. RSS comes from separate runs. Go GC defaults preserved. Timing profile: uninstrumented.

Percent difference = 100 × (Laminar median / matching handwritten median − 1). Positive means slower. Intervals are descriptive 95% bootstrap intervals, not guarantees on this uncontrolled host.

| Fixture | Implementation | Status | Median ms | p10–p90 ms | Difference | 95% interval | Batches |
| --- | --- | --- | ---: | --- | ---: | --- | ---: |
| sort-random-512 | laminar-c | ok | 29.566 | 28.250–34.035 | +99.7% | +55.8% to +126.1% | 1000 |
| sort-random-512 | laminar-go | ok | 35.205 | 32.765–39.166 | +84.2% | +62.1% to +111.1% | 1000 |
| sort-random-512 | c | ok | 14.804 | 14.316–18.939 | — | — | 1000 |
| sort-random-512 | go | ok | 19.115 | 17.523–22.171 | — | — | 1000 |
| sort-sorted-512 | laminar-c | ok | 28.385 | 26.068–31.277 | +133.3% | +125.2% to +148.5% | 1000 |
| sort-sorted-512 | laminar-go | ok | 26.841 | 24.468–27.662 | +68.5% | +61.1% to +95.8% | 1000 |
| sort-sorted-512 | c | ok | 12.166 | 10.672–13.014 | — | — | 1000 |
| sort-sorted-512 | go | ok | 15.929 | 13.365–17.041 | — | — | 1000 |
| sort-reverse-512 | laminar-c | ok | 29.098 | 27.255–29.965 | +106.9% | +89.6% to +120.4% | 1000 |
| sort-reverse-512 | laminar-go | ok | 29.548 | 27.571–30.888 | +55.2% | +43.6% to +77.2% | 1000 |
| sort-reverse-512 | c | ok | 14.061 | 13.106–15.738 | — | — | 1000 |
| sort-reverse-512 | go | ok | 19.043 | 16.518–20.807 | — | — | 1000 |
| sort-duplicates-512 | laminar-c | ok | 30.059 | 27.970–32.211 | +88.3% | +75.7% to +98.2% | 1000 |
| sort-duplicates-512 | laminar-go | ok | 34.864 | 32.319–35.739 | +78.8% | +68.8% to +93.8% | 1000 |
| sort-duplicates-512 | c | ok | 15.963 | 15.180–16.892 | — | — | 1000 |
| sort-duplicates-512 | go | ok | 19.499 | 17.312–20.953 | — | — | 1000 |
| queue-grow-drain-512 | laminar-c | ok | 18.708 | 17.675–20.506 | +25.1% | +14.9% to +40.7% | 1000 |
| queue-grow-drain-512 | laminar-go | ok | 23.347 | 21.890–24.894 | +24.9% | +19.2% to +29.3% | 1000 |
| queue-grow-drain-512 | c | ok | 14.949 | 13.208–16.620 | — | — | 1000 |
| queue-grow-drain-512 | go | ok | 18.692 | 17.127–20.986 | — | — | 1000 |
| queue-alternating-512 | laminar-c | ok | 17.298 | 16.100–18.273 | +32.1% | +21.2% to +39.3% | 1000 |
| queue-alternating-512 | laminar-go | ok | 20.322 | 19.445–21.827 | +26.8% | +9.8% to +36.6% | 1000 |
| queue-alternating-512 | c | ok | 13.097 | 12.306–14.758 | — | — | 1000 |
| queue-alternating-512 | go | ok | 16.022 | 14.735–19.052 | — | — | 1000 |
| queue-wraparound-512 | laminar-c | ok | 5.471 | 4.107–6.359 | +1.1% | -17.6% to +11.5% | 1000 |
| queue-wraparound-512 | laminar-go | ok | 6.031 | 5.332–6.713 | -8.3% | -23.9% to +1.7% | 1000 |
| queue-wraparound-512 | c | ok | 5.413 | 4.403–6.640 | — | — | 1000 |
| queue-wraparound-512 | go | ok | 6.575 | 5.543–8.654 | — | — | 1000 |
| queue-mixed-512 | laminar-c | ok | 11.659 | 9.426–12.630 | +22.3% | +12.3% to +41.5% | 1000 |
| queue-mixed-512 | laminar-go | ok | 15.011 | 12.134–15.800 | +23.9% | +0.4% to +31.6% | 1000 |
| queue-mixed-512 | c | ok | 9.533 | 6.859–10.069 | — | — | 1000 |
| queue-mixed-512 | go | ok | 12.114 | 9.179–13.779 | — | — | 1000 |
| heap-0-512 | laminar-c | ok | 23.226 | 20.936–23.852 | +22.7% | +13.9% to +33.5% | 1000 |
| heap-0-512 | laminar-go | ok | 31.680 | 29.783–32.578 | +41.9% | +32.5% to +51.5% | 1000 |
| heap-0-512 | c | ok | 18.924 | 16.487–19.908 | — | — | 1000 |
| heap-0-512 | go | ok | 22.328 | 20.602–23.698 | — | — | 1000 |
| heap-1-512 | laminar-c | ok | 13.776 | 12.524–14.900 | +7.8% | +3.0% to +18.1% | 1000 |
| heap-1-512 | laminar-go | ok | 21.008 | 20.116–22.039 | +34.0% | +27.6% to +39.7% | 1000 |
| heap-1-512 | c | ok | 12.780 | 10.504–13.140 | — | — | 1000 |
| heap-1-512 | go | ok | 15.683 | 14.759–16.486 | — | — | 1000 |
| heap-2-512 | laminar-c | ok | 5.201 | 4.641–7.298 | +3.1% | -9.8% to +30.5% | 1000 |
| heap-2-512 | laminar-go | ok | 5.744 | 5.412–8.439 | -9.1% | -19.4% to +16.2% | 1000 |
| heap-2-512 | c | ok | 5.043 | 4.475–7.024 | — | — | 1000 |
| heap-2-512 | go | ok | 6.318 | 5.216–7.509 | — | — | 1000 |
| heap-3-512 | laminar-c | ok | 13.011 | 10.578–14.040 | +13.2% | -3.2% to +21.0% | 1000 |
| heap-3-512 | laminar-go | ok | 18.918 | 17.349–20.505 | +29.6% | +15.8% to +41.0% | 1000 |
| heap-3-512 | c | ok | 11.495 | 9.068–12.909 | — | — | 1000 |
| heap-3-512 | go | ok | 14.598 | 12.943–19.504 | — | — | 1000 |
| hash-map-random-512 | laminar-c | ok | 18.579 | 16.271–19.848 | +33.8% | +9.9% to +41.8% | 1000 |
| hash-map-random-512 | laminar-go | ok | 24.813 | 22.063–25.544 | +26.0% | +18.8% to +34.4% | 1000 |
| hash-map-random-512 | c | ok | 13.889 | 11.558–16.900 | — | — | 1000 |
| hash-map-random-512 | go | ok | 19.692 | 15.803–21.337 | — | — | 1000 |
| hash-map-sorted-512 | laminar-c | ok | 15.820 | 13.312–19.313 | +16.1% | -14.0% to +39.5% | 1000 |
| hash-map-sorted-512 | laminar-go | ok | 24.260 | 20.738–26.661 | +28.4% | +10.9% to +41.1% | 1000 |
| hash-map-sorted-512 | c | ok | 13.627 | 12.400–17.434 | — | — | 1000 |
| hash-map-sorted-512 | go | ok | 18.893 | 17.456–21.964 | — | — | 1000 |
| hash-map-reverse-512 | laminar-c | ok | 18.595 | 15.548–19.065 | +23.4% | +2.7% to +32.0% | 1000 |
| hash-map-reverse-512 | laminar-go | ok | 26.548 | 23.588–27.334 | +29.9% | +21.7% to +39.9% | 1000 |
| hash-map-reverse-512 | c | ok | 15.074 | 13.564–17.332 | — | — | 1000 |
| hash-map-reverse-512 | go | ok | 20.441 | 17.346–21.428 | — | — | 1000 |
| hash-map-churn-512 | laminar-c | ok | 29.605 | 26.128–30.882 | +23.9% | +16.9% to +32.2% | 1000 |
| hash-map-churn-512 | laminar-go | ok | 37.338 | 33.516–39.244 | +24.8% | +18.2% to +30.4% | 1000 |
| hash-map-churn-512 | c | ok | 23.900 | 20.614–24.395 | — | — | 1000 |
| hash-map-churn-512 | go | ok | 29.917 | 27.484–30.855 | — | — | 1000 |
| avl-tree-random-512 | laminar-c | ok | 101.701 | 99.508–102.977 | +40.4% | +35.9% to +42.6% | 1000 |
| avl-tree-random-512 | laminar-go | ok | 237.401 | 234.400–240.674 | +181.1% | +178.3% to +188.9% | 1000 |
| avl-tree-random-512 | c | ok | 72.450 | 70.863–74.582 | — | — | 1000 |
| avl-tree-random-512 | go | ok | 84.448 | 81.734–85.716 | — | — | 1000 |
| avl-tree-sorted-512 | laminar-c | ok | 217.096 | 214.421–221.551 | +44.7% | +41.3% to +47.7% | 1000 |
| avl-tree-sorted-512 | laminar-go | ok | 529.390 | 527.126–537.686 | +187.1% | +186.1% to +191.1% | 1000 |
| avl-tree-sorted-512 | c | ok | 149.998 | 146.466–153.315 | — | — | 1000 |
| avl-tree-sorted-512 | go | ok | 184.374 | 182.694–186.231 | — | — | 1000 |
| avl-tree-reverse-512 | laminar-c | ok | 210.938 | 209.791–215.985 | +46.2% | +44.5% to +48.7% | 1000 |
| avl-tree-reverse-512 | laminar-go | ok | 538.702 | 537.227–555.356 | +200.0% | +198.8% to +205.6% | 1000 |
| avl-tree-reverse-512 | c | ok | 144.237 | 142.185–146.100 | — | — | 1000 |
| avl-tree-reverse-512 | go | ok | 179.561 | 176.993–182.057 | — | — | 1000 |
| avl-tree-churn-512 | laminar-c | ok | 80.833 | 78.190–87.071 | +47.9% | +40.7% to +56.4% | 1000 |
| avl-tree-churn-512 | laminar-go | ok | 185.031 | 182.428–190.830 | +179.3% | +174.8% to +191.7% | 1000 |
| avl-tree-churn-512 | c | ok | 54.660 | 51.194–58.491 | — | — | 1000 |
| avl-tree-churn-512 | go | ok | 66.237 | 62.352–68.206 | — | — | 1000 |
| zlib-stored-0-512 | laminar-c | ok | 12.971 | 12.583–15.692 | +31.9% | +18.7% to +37.1% | 1000 |
| zlib-stored-0-512 | laminar-go | ok | 17.297 | 16.564–18.310 | +38.2% | +14.5% to +49.8% | 1000 |
| zlib-stored-0-512 | c | ok | 9.831 | 9.352–12.128 | — | — | 1000 |
| zlib-stored-0-512 | go | ok | 12.513 | 11.638–15.002 | — | — | 1000 |
| zlib-stored-1-512 | laminar-c | ok | 13.245 | 12.515–16.063 | +29.8% | +9.3% to +59.4% | 1000 |
| zlib-stored-1-512 | laminar-go | ok | 18.972 | 16.707–20.112 | +36.2% | +23.6% to +60.7% | 1000 |
| zlib-stored-1-512 | c | ok | 10.202 | 9.361–12.038 | — | — | 1000 |
| zlib-stored-1-512 | go | ok | 13.925 | 11.777–15.313 | — | — | 1000 |
| adler-0-512 | laminar-c | ok | 5.679 | 5.534–6.309 | +1.4% | -1.7% to +8.2% | 1000 |
| adler-0-512 | laminar-go | ok | 7.013 | 6.689–7.223 | +6.0% | +0.6% to +8.1% | 1000 |
| adler-0-512 | c | ok | 5.602 | 5.439–6.051 | — | — | 1000 |
| adler-0-512 | go | ok | 6.616 | 6.417–7.012 | — | — | 1000 |
| adler-1-512 | laminar-c | ok | 5.745 | 5.453–5.962 | +2.4% | -7.4% to +6.1% | 1000 |
| adler-1-512 | laminar-go | ok | 7.030 | 6.710–7.317 | +4.3% | -2.2% to +8.8% | 1000 |
| adler-1-512 | c | ok | 5.612 | 5.408–6.952 | — | — | 1000 |
| adler-1-512 | go | ok | 6.742 | 6.456–7.110 | — | — | 1000 |
| heap-indexed-heap-0-512 | laminar-c | ok | 20.329 | 19.557–20.511 | +26.6% | +22.7% to +27.2% | 1000 |
| heap-indexed-heap-0-512 | laminar-go | ok | 29.679 | 27.398–30.056 | +52.1% | +48.5% to +54.0% | 1000 |
| heap-indexed-heap-0-512 | c | ok | 16.058 | 15.837–16.947 | — | — | 1000 |
| heap-indexed-heap-0-512 | go | ok | 19.511 | 19.168–20.030 | — | — | 1000 |
| heap-swap-heap-0-512 | laminar-c | ok | 24.196 | 20.767–25.893 | +47.8% | +14.4% to +57.4% | 1000 |
| heap-swap-heap-0-512 | laminar-go | ok | 26.515 | 24.536–30.086 | +14.1% | +5.1% to +41.5% | 1000 |
| heap-swap-heap-0-512 | c | ok | 16.376 | 15.488–20.474 | — | — | 1000 |
| heap-swap-heap-0-512 | go | ok | 23.239 | 19.151–24.601 | — | — | 1000 |
| heap-indexed-heap-1-512 | laminar-c | ok | 13.861 | 12.873–17.600 | +14.7% | -2.8% to +36.0% | 1000 |
| heap-indexed-heap-1-512 | laminar-go | ok | 21.786 | 19.818–24.962 | +34.9% | +24.3% to +49.2% | 1000 |
| heap-indexed-heap-1-512 | c | ok | 12.087 | 11.391–14.441 | — | — | 1000 |
| heap-indexed-heap-1-512 | go | ok | 16.152 | 14.474–19.336 | — | — | 1000 |
| heap-swap-heap-1-512 | laminar-c | ok | 14.137 | 13.196–15.305 | +18.3% | +14.0% to +29.2% | 1000 |
| heap-swap-heap-1-512 | laminar-go | ok | 20.895 | 19.822–22.855 | +31.9% | +19.2% to +39.4% | 1000 |
| heap-swap-heap-1-512 | c | ok | 11.952 | 10.569–12.689 | — | — | 1000 |
| heap-swap-heap-1-512 | go | ok | 15.848 | 14.764–17.754 | — | — | 1000 |
| heap-indexed-heap-2-512 | laminar-c | ok | 4.618 | 3.932–6.266 | +3.3% | -9.0% to +40.0% | 1000 |
| heap-indexed-heap-2-512 | laminar-go | ok | 5.759 | 5.127–7.387 | +3.9% | -29.1% to +30.8% | 1000 |
| heap-indexed-heap-2-512 | c | ok | 4.470 | 3.975–5.639 | — | — | 1000 |
| heap-indexed-heap-2-512 | go | ok | 5.544 | 4.916–7.918 | — | — | 1000 |
| heap-swap-heap-2-512 | laminar-c | ok | 4.615 | 4.432–6.822 | +6.5% | -6.3% to +55.7% | 1000 |
| heap-swap-heap-2-512 | laminar-go | ok | 5.714 | 5.168–6.843 | +2.2% | -9.8% to +14.1% | 1000 |
| heap-swap-heap-2-512 | c | ok | 4.332 | 3.921–5.354 | — | — | 1000 |
| heap-swap-heap-2-512 | go | ok | 5.592 | 4.951–7.676 | — | — | 1000 |
| heap-indexed-heap-3-512 | laminar-c | ok | 13.042 | 12.401–13.513 | +13.0% | +7.9% to +19.2% | 1000 |
| heap-indexed-heap-3-512 | laminar-go | ok | 18.899 | 17.965–20.415 | +31.1% | +21.9% to +38.5% | 1000 |
| heap-indexed-heap-3-512 | c | ok | 11.544 | 10.742–12.078 | — | — | 1000 |
| heap-indexed-heap-3-512 | go | ok | 14.412 | 13.242–16.017 | — | — | 1000 |
| heap-swap-heap-3-512 | laminar-c | ok | 14.512 | 13.384–16.783 | +22.3% | +7.4% to +38.9% | 1000 |
| heap-swap-heap-3-512 | laminar-go | ok | 17.696 | 15.453–19.228 | +19.0% | +2.3% to +30.8% | 1000 |
| heap-swap-heap-3-512 | c | ok | 11.866 | 10.512–16.153 | — | — | 1000 |
| heap-swap-heap-3-512 | go | ok | 14.866 | 13.333–19.503 | — | — | 1000 |
| zlib-stored-packed-zlib-stored-0-512 | laminar-c | ok | 13.512 | 10.914–13.688 | +8.3% | -7.8% to +16.6% | 1000 |
| zlib-stored-packed-zlib-stored-0-512 | laminar-go | ok | 15.919 | 13.483–16.577 | +14.1% | +10.0% to +29.5% | 1000 |
| zlib-stored-packed-zlib-stored-0-512 | c | ok | 12.482 | 10.254–12.866 | — | — | 1000 |
| zlib-stored-packed-zlib-stored-0-512 | go | ok | 13.946 | 11.537–14.468 | — | — | 1000 |
| zlib-stored-packed-zlib-stored-1-512 | laminar-c | ok | 13.642 | 13.208–14.824 | +8.2% | +3.9% to +11.7% | 1000 |
| zlib-stored-packed-zlib-stored-1-512 | laminar-go | ok | 16.145 | 15.710–16.697 | +16.1% | +9.0% to +19.0% | 1000 |
| zlib-stored-packed-zlib-stored-1-512 | c | ok | 12.612 | 12.367–13.445 | — | — | 1000 |
| zlib-stored-packed-zlib-stored-1-512 | go | ok | 13.910 | 13.417–15.899 | — | — | 1000 |
| adler32-packed-adler-0-512 | laminar-c | ok | 6.951 | 6.856–8.898 | +3.9% | +2.2% to +6.4% | 1000 |
| adler32-packed-adler-0-512 | laminar-go | ok | 7.795 | 7.643–8.706 | +0.5% | -2.1% to +4.7% | 1000 |
| adler32-packed-adler-0-512 | c | ok | 6.691 | 6.506–6.830 | — | — | 1000 |
| adler32-packed-adler-0-512 | go | ok | 7.753 | 7.532–8.188 | — | — | 1000 |
| adler32-view-adler-0-512 | laminar-c | ok | 6.524 | 6.005–6.973 | +5.6% | -4.1% to +8.6% | 1000 |
| adler32-view-adler-0-512 | laminar-go | ok | 7.133 | 6.755–7.478 | +5.7% | -0.1% to +10.6% | 1000 |
| adler32-view-adler-0-512 | c | ok | 6.180 | 5.986–7.548 | — | — | 1000 |
| adler32-view-adler-0-512 | go | ok | 6.749 | 6.203–7.542 | — | — | 1000 |
| adler32-packed-adler-1-512 | laminar-c | ok | 8.523 | 6.603–9.356 | +4.6% | -12.5% to +26.3% | 1000 |
| adler32-packed-adler-1-512 | laminar-go | ok | 9.500 | 7.821–10.129 | +3.7% | -2.0% to +25.4% | 1000 |
| adler32-packed-adler-1-512 | c | ok | 8.147 | 6.441–9.336 | — | — | 1000 |
| adler32-packed-adler-1-512 | go | ok | 9.161 | 7.374–9.697 | — | — | 1000 |
| adler32-view-adler-1-512 | laminar-c | ok | 7.817 | 6.081–8.726 | +0.1% | -20.9% to +37.2% | 1000 |
| adler32-view-adler-1-512 | laminar-go | ok | 8.296 | 6.549–9.723 | -5.5% | -22.6% to +20.7% | 1000 |
| adler32-view-adler-1-512 | c | ok | 7.812 | 5.706–8.884 | — | — | 1000 |
| adler32-view-adler-1-512 | go | ok | 8.781 | 6.607–9.533 | — | — | 1000 |
| crc32-adler-0-512 | laminar-c | ok | 10.272 | 7.309–11.630 | -0.3% | -25.2% to +43.5% | 1000 |
| crc32-adler-0-512 | laminar-go | ok | 12.732 | 9.399–13.172 | +3.6% | -15.9% to +25.0% | 1000 |
| crc32-adler-0-512 | c | ok | 10.300 | 7.272–11.003 | — | — | 1000 |
| crc32-adler-0-512 | go | ok | 12.289 | 9.340–12.754 | — | — | 1000 |
| fnv1a32-adler-0-512 | laminar-c | ok | 5.865 | 5.747–6.142 | +1.4% | -1.8% to +4.7% | 1000 |
| fnv1a32-adler-0-512 | laminar-go | ok | 6.809 | 6.389–7.191 | +3.2% | -0.3% to +6.6% | 1000 |
| fnv1a32-adler-0-512 | c | ok | 5.782 | 5.544–6.052 | — | — | 1000 |
| fnv1a32-adler-0-512 | go | ok | 6.597 | 6.314–7.041 | — | — | 1000 |
| crc32-adler-1-512 | laminar-c | ok | 10.829 | 9.659–11.245 | +4.5% | -1.9% to +8.3% | 1000 |
| crc32-adler-1-512 | laminar-go | ok | 12.999 | 11.544–13.539 | -2.6% | -4.8% to +4.4% | 1000 |
| crc32-adler-1-512 | c | ok | 10.360 | 9.521–10.945 | — | — | 1000 |
| crc32-adler-1-512 | go | ok | 13.343 | 11.809–13.477 | — | — | 1000 |
| fnv1a32-adler-1-512 | laminar-c | ok | 5.921 | 5.558–6.212 | +0.9% | -2.4% to +5.8% | 1000 |
| fnv1a32-adler-1-512 | laminar-go | ok | 6.911 | 6.535–7.654 | +1.6% | -14.7% to +9.5% | 1000 |
| fnv1a32-adler-1-512 | c | ok | 5.871 | 5.465–6.190 | — | — | 1000 |
| fnv1a32-adler-1-512 | go | ok | 6.803 | 6.404–8.657 | — | — | 1000 |
| crc32-known-123456789 | laminar-c | ok | 5.741 | 4.933–7.481 | +9.5% | -23.2% to +41.4% | 1000 |
| crc32-known-123456789 | laminar-go | ok | 6.395 | 5.656–8.330 | +7.3% | -16.7% to +34.3% | 1000 |
| crc32-known-123456789 | c | ok | 5.244 | 4.646–7.523 | — | — | 1000 |
| crc32-known-123456789 | go | ok | 5.959 | 4.994–8.573 | — | — | 1000 |
| crc32-known-hello | laminar-c | ok | 4.499 | 4.110–6.689 | +1.8% | -4.6% to +42.7% | 1000 |
| crc32-known-hello | laminar-go | ok | 5.382 | 4.984–7.641 | +7.4% | -1.4% to +49.9% | 1000 |
| crc32-known-hello | c | ok | 4.419 | 4.231–5.822 | — | — | 1000 |
| crc32-known-hello | go | ok | 5.010 | 4.671–6.595 | — | — | 1000 |
| crc32-every-byte | laminar-c | ok | 8.152 | 5.840–8.975 | +3.6% | -25.8% to +19.6% | 1000 |
| crc32-every-byte | laminar-go | ok | 9.457 | 7.259–10.139 | -1.3% | -22.7% to +6.8% | 1000 |
| crc32-every-byte | c | ok | 7.871 | 6.015–9.043 | — | — | 1000 |
| crc32-every-byte | go | ok | 9.579 | 7.314–10.303 | — | — | 1000 |
| fnv1a32-known-123456789 | laminar-c | ok | 6.025 | 4.808–6.839 | +0.6% | -19.5% to +39.3% | 1000 |
| fnv1a32-known-123456789 | laminar-go | ok | 6.017 | 5.119–7.395 | -14.6% | -26.8% to +5.7% | 1000 |
| fnv1a32-known-123456789 | c | ok | 5.992 | 4.293–6.816 | — | — | 1000 |
| fnv1a32-known-123456789 | go | ok | 7.044 | 4.935–8.075 | — | — | 1000 |
| fnv1a32-known-hello | laminar-c | ok | 5.241 | 4.475–7.713 | +0.9% | -7.0% to +44.1% | 1000 |
| fnv1a32-known-hello | laminar-go | ok | 6.510 | 5.577–8.272 | +7.1% | -6.2% to +30.5% | 1000 |
| fnv1a32-known-hello | c | ok | 5.193 | 4.260–5.532 | — | — | 1000 |
| fnv1a32-known-hello | go | ok | 6.080 | 5.072–7.714 | — | — | 1000 |
| fnv1a32-every-byte | laminar-c | ok | 5.791 | 4.457–7.410 | +22.0% | -4.0% to +50.9% | 1000 |
| fnv1a32-every-byte | laminar-go | ok | 5.429 | 5.215–7.427 | -3.1% | -10.0% to +6.5% | 1000 |
| fnv1a32-every-byte | c | ok | 4.744 | 4.492–6.229 | — | — | 1000 |
| fnv1a32-every-byte | go | ok | 5.602 | 5.066–6.959 | — | — | 1000 |

| Build | Status | Fresh-process ms | Source bytes | Binary bytes |
| --- | --- | ---: | ---: | ---: |
| mergesort-laminar-c | ok | 954.1 | 23170 | 36008 |
| mergesort-laminar-go | ok | 1020.7 | 9833 | 2510690 |
| mergesort-c | ok | 117.9 | 1422 | 33608 |
| mergesort-go | ok | 188.4 | 1150 | 2971586 |
| ring-queue-laminar-c | ok | 733.6 | 19473 | 35848 |
| ring-queue-laminar-go | ok | 637.6 | 7878 | 2510690 |
| ring-queue-c | ok | 107.8 | 1477 | 33624 |
| ring-queue-go | ok | 164.9 | 1226 | 2971522 |
| heap-laminar-c | ok | 612.7 | 19149 | 35768 |
| heap-laminar-go | ok | 615.0 | 7741 | 2510690 |
| heap-c | ok | 99.5 | 1094 | 33560 |
| heap-go | ok | 173.3 | 1190 | 2971522 |
| avl-tree-laminar-c | ok | 2231.2 | 31059 | 36920 |
| avl-tree-laminar-go | ok | 2099.1 | 14361 | 2544242 |
| avl-tree-c | ok | 120.1 | 2761 | 33912 |
| avl-tree-go | ok | 225.7 | 3062 | 2971794 |
| hash-map-laminar-c | ok | 1106.8 | 24961 | 36520 |
| hash-map-laminar-go | ok | 949.3 | 10889 | 2511074 |
| hash-map-c | ok | 118.6 | 1822 | 33656 |
| hash-map-go | ok | 190.4 | 1804 | 2971698 |
| adler32-laminar-c | ok | 344.6 | 12133 | 35368 |
| adler32-laminar-go | ok | 368.3 | 3968 | 2510530 |
| adler32-c | ok | 108.1 | 521 | 33560 |
| adler32-go | ok | 183.9 | 624 | 2971442 |
| zlib-stored-laminar-c | ok | 857.8 | 24322 | 36440 |
| zlib-stored-laminar-go | ok | 811.6 | 11086 | 2527602 |
| zlib-stored-c | ok | 106.5 | 1690 | 33816 |
| zlib-stored-go | ok | 187.1 | 1703 | 2971586 |
| adler32-packed-laminar-c | ok | 348.6 | 12223 | 35416 |
| adler32-packed-laminar-go | ok | 325.1 | 4198 | 2510530 |
| adler32-packed-c | ok | 100.7 | 540 | 33560 |
| adler32-packed-go | ok | 165.0 | 654 | 2971442 |
| adler32-view-laminar-c | ok | 368.9 | 13200 | 35544 |
| adler32-view-laminar-go | ok | 353.6 | 4872 | 2510546 |
| adler32-view-c | ok | 103.2 | 540 | 33560 |
| adler32-view-go | ok | 165.3 | 654 | 2971442 |
| zlib-stored-packed-laminar-c | ok | 786.6 | 24070 | 36472 |
| zlib-stored-packed-laminar-go | ok | 701.8 | 11521 | 2511074 |
| zlib-stored-packed-c | ok | 110.7 | 1678 | 33816 |
| zlib-stored-packed-go | ok | 163.5 | 1855 | 2971586 |
| heap-indexed-laminar-c | ok | 637.7 | 19163 | 35768 |
| heap-indexed-laminar-go | ok | 568.1 | 7755 | 2510690 |
| heap-indexed-c | ok | 104.2 | 1094 | 33560 |
| heap-indexed-go | ok | 162.1 | 1190 | 2971522 |
| heap-swap-laminar-c | ok | 572.2 | 19098 | 35784 |
| heap-swap-laminar-go | ok | 552.3 | 7601 | 2510658 |
| heap-swap-c | ok | 116.8 | 1094 | 33560 |
| heap-swap-go | ok | 186.5 | 1190 | 2971522 |
| crc32-laminar-c | ok | 384.7 | 13672 | 35704 |
| crc32-laminar-go | ok | 370.8 | 4962 | 2510562 |
| crc32-c | ok | 105.1 | 666 | 33560 |
| crc32-go | ok | 180.5 | 763 | 2971442 |
| fnv1a32-laminar-c | ok | 394.0 | 12442 | 35480 |
| fnv1a32-laminar-go | ok | 328.7 | 4386 | 2510530 |
| fnv1a32-c | ok | 99.6 | 560 | 33560 |
| fnv1a32-go | ok | 171.4 | 647 | 2971442 |
