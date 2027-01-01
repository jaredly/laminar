# Building text from short pieces

What does one short append cost, with a `StringBuilder` and with `text = "${text}x"`? Phase 9 of
[string builders and bytes](../../docs/done/string-builder-and-bytes.md).

Run from the repository root with Bun, clang and Go:

```sh
bun bench/string-builder/run.ts --quick   # small sizes, one sample: checks that it works
bun bench/string-builder/run.ts           # the recorded run, about three minutes
```

`--samples 7` sets the timed samples. `--out <dir>` says where the programs, binaries and every sample
(`results.json`) go, which is `/tmp/string-builder-bench` by default.

| Workload | What it does |
| --- | --- |
| `builder` | `StringBuilder.append(~out, "x")` `n` times, then `take` |
| `concat` | `text = "${text}x"` `n` times |

Each program builds its text again and again until the run is long enough to time: about 20 million appends,
fewer for `concat`, whose appends copy more as the text grows. Its result is the total byte count, and the run
fails if that is wrong. C and Go times are of a whole process, and direct Wasm times of a run inside Bun, with
compiling the program to Wasm left out. Starting one adds a millisecond or two to a run of at least 40 ms. C and Go are optimized builds.
Direct Wasm may use 1 GiB of memory here, where the default is 16 MiB.

No time is a pass or fail threshold.

## Recorded run

2027-01-01, on a shared 4-core Linux x64 virtual machine (Intel Xeon at 2.10 GHz, 15 GB), with Bun 1.4.5, clang
18.1.3 and Go 1.27.5. Each number is the median of 5 samples after one warmup, in nanoseconds for each append.

`builder`:

| Appends | C | Go | Direct Wasm |
| ---: | ---: | ---: | ---: |
| 1,000 | 26 | 2.3 | 13 |
| 4,000 | 21 | 2.2 | 15 |
| 16,000 | 18 | 2.3 | 15 |
| 64,000 | 21 | 2.2 | 14 |
| 256,000 | 21 | 2.2 | 14 |
| 1,024,000 | 20 | 3.4 | 14 |
| 4,096,000 | 22 | 4.3 | 15 |

`concat`:

| Appends | C | Go | Direct Wasm |
| ---: | ---: | ---: | ---: |
| 1,000 | 43 | 211 | 44 |
| 2,000 | 57 | 396 | 123 |
| 4,000 | 84 | 731 | 265 |
| 8,000 | 117 | 1,510 | 463 |
| 16,000 | 174 | 2,320 | 1,905 |
| 32,000 | 424 | 4,187 | 4,252 |
| 64,000 | 1,390 | 8,163 | out of memory |

- **The builder's time grows linearly on C and direct Wasm.** The cost of an append stays flat while the
  text grows 4,096 times. The machine is noisy: samples of one C program differ by up to two times, with no
  trend by size.
- **On Go it is linear up to 256,000 appends, and then somewhat worse**: an append costs about twice as much at
  4 million as at 256,000. The cause was not looked into. It is still far from quadratic, which would be 16 times.
- **Repeated interpolation is quadratic.** An append costs more as the text grows, on every backend. On C the fixed
  cost of an append hides this in short texts.
- A text of 64,000 pieces takes 1.4 ms with a builder and 89 ms without on C, and 0.14 ms and 522 ms on Go.
  At 32,000 pieces, direct Wasm takes about 0.5 ms and 136 ms.
- Direct Wasm frees none of the strings that `concat` leaves behind until the text is done. 64,000 appends leave
  about 2 GB of them.
