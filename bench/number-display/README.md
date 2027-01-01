# Number display benchmark

Measures what one `Float` interpolation (`"${x}"`) costs on C, Go and direct Wasm, and how much
of the program's time that is. It is phase 1 of [the `Number::toString` plan](../../docs/plans/number-to-string-in-laminar.md).

## Usage

Run from the repository root. Needs Bun, clang, Go (with a writable `GOCACHE`), and nothing else.

```sh
bun bench/number-display/run.ts                                  # all targets, 5 samples
bun bench/number-display/run.ts --targets c,wasm --samples 3     # a subset
bun bench/number-display/run.ts --out results.json               # also write JSON
bun bench/number-display/run.ts --compare bench/number-display/baseline.json  # print ratios against gates
bun bench/number-display/run.ts --quick                          # one small sample, validation only
bun bench/number-display/run.ts --keep-work                      # keep build directories
```

`--quick` checks correctness and prints a table, but its timings are startup-dominated and mean
nothing. Do not take a baseline from it.

## Input sets

`laminar/*.lm` holds one program per set. Each defines `sample(i)`, a pure function of `i`, for
4096 inputs per pass:

| Set | Inputs |
| --- | --- |
| `small-integers` | whole numbers from -1000000 to 1000000 |
| `typical-decimals` | the same numbers divided by 100 |
| `extreme-magnitudes` | fixed-seed mantissas with exponents near the smallest and largest finite values (subnormals, tiny and huge values) |
| `random-bits` | fixed-seed 64-bit patterns, so NaN, infinities, subnormals and `-0` all occur |

Random sets use SplitMix64 (`import Rng`) seeded with `i`, so they are deterministic.

## Method

For each set and target the runner builds three programs (`sources.ts` writes the text):

- **format**: every input is interpolated and its text folded into a checksum, over a number of
  rounds that differs by target and set. The checksum is `charCount * 131 + byteCount` of the
  display text, folded as `acc = (acc * 31 + show) mod 1000000007`.
- **control**: the same loop, with `show` replaced by a bit test on the input. Input generation,
  the loop and the process startup are all in both, so they cancel.
- **check**: prints every input's display text and its bits, once.

Correctness is checked before any timing. Each target's check output must agree with the others,
and the display text must equal JS `String(x)` computed from the bits. Every timed run must print
the checksum that JS computes from those texts, so the formatting cannot be removed.

Timed samples are one process at a time (`spawnSync`), interleaved across sets, targets and
modes. A sample is the wall time of the whole process, so it includes startup. Direct Wasm runs in
a fresh Bun process (`wasm-host.ts`) that calls `runWasm`; its time includes Bun and module
startup, which the control subtracts. Builds run up to six at once, and timing starts only after
all of them finish. One warm-up run per series is discarded.

`--rounds-scale <n>` multiplies the rounds of every timed series. Use it when a formatter is much
faster than the baseline and the runner warns about short samples; results are per value, so
they stay comparable.

`baseline.json` holds the measurements of the native C and Go routines and the Wasm host import,
before any target switched to the Laminar formatter.

Reported per set and target:

- `nsPerValue` min and median: a sample's wall time divided by the values it formatted.
- `net` = format median minus control median, in ns per value. Gates compare this.
- `codeBytes` = size of the format build minus the control build: the executable for C and Go,
  the module for Wasm. This includes the formatting code and the interpolation around it, and
  for C and Go the linked libraries that only the formatting path needs.
- Allocation counters: Wasm reports the linear memory size at exit (`memory-bytes`). Go reports
  collections from `GODEBUG=gctrace=1`, in one untimed run. C exposes no counter here, so it
  reports nothing.

Gates from the plan, applied by `--compare` to the ratio of net medians: 1.25 for the small and
typical sets, 2 for extreme and random. The runner prints a ratio per set and target, and it
does not exit non-zero for a missed gate.

## Files

- `baseline.json`: the measurements the gates compare against.
- `run.ts`: builds, checks, times, summarizes, and compares.
- `sources.ts`: the program text for each set and mode.
- `build-worker.ts`: builds one program, in its own process.
- `wasm-host.ts`: runs one Wasm module, in its own process.
- `laminar/*.lm`: the four input sets.
