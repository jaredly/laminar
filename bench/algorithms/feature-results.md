# Language feature results

Measured 2026-12-25 at compiler revision `8bd10621`, on a shared 4-core Linux x64 cloud
machine with Bun 1.4.5, clang 18.1.3 and Go 1.27.5. The native and hosted runs shared the machine,
so read small differences as noise.

## Time against the handwritten version

Median of 7 processes on random input of size 256, including startup, divided by the handwritten
program for the same target. C and Go ran 200 batches; TS and Wasm ran 4, so their startup hides
more of the gap.

| Workload | C | Go | TS | Wasm |
| --- | ---: | ---: | ---: | ---: |
| string-build | 3.3× | 5.5× | 4.8× | 11.9× |
| word-count | 7.8× | 6.1× | 5.9× | 13.4× |
| float-format | 5.0× | 7.5× | 6.5× | 3.0× |
| particles | 1.0× | 1.5× | 6.0× | 3.3× |
| list-pipeline | 1.9× | 1.2× | 4.1× | 5.2× |
| expr-tree | 1.3× | 1.6× | 3.7× | 3.5× |
| checked-errors | 1.0× | 1.3× | 5.0× | 2.6× |
| dispatch | 5.9× | 1.2× | 5.7× | 3.0× |
| grid | 1.3× | 1.6× | 14.9× | 3.5× |
| snapshots | 2.0× | 1.1× | 4.7× | 2.3× |

Some gaps include a difference in algorithm. In `word-count`, Laminar rebuilds the list up to the
changed entry, and the handwritten versions update it in place. In `float-format`, the C baseline
tries 15 to 17 digits while the runtime starts from one digit. The manifest records these.

## Growth

One batch on random input at 500, 2,000, 8,000 and 32,000 values. Every handwritten program ran at
every size without quadratic growth. The generated programs that failed or grew quadratically:

| Workload | Target | Result |
| --- | --- | --- |
| `string-build` | C | Quadratic time and memory: 680 ms and 1.9 GiB at 32,000 (handwritten: about 4 ms) |
| `string-build` | Go | Quadratic time: 582 ms at 32,000 (handwritten: about 11 ms) |
| `string-build` | Wasm | Traps at 2,000 |
| `list-pipeline` | Wasm | Superlinear time and memory (429 MiB at 2,000), traps at 8,000 |
| `list-pipeline` | TS | Call stack exceeded at 32,000 |
| `word-count` | Wasm | 669 MiB at 8,000, traps at 32,000 |
| `dispatch` | C | Stack overflow at 32,000 |
| `snapshots` | C | Stack overflow at 32,000 |

Causes, as far as they were checked:

- **C strings.** In the generated `build`, the old accumulator is dropped only after the recursive
  call returns. Every prefix therefore stays allocated until the end, and the call cannot become a
  loop. Each append also copies the whole text. This is items 7 and 12 of the
  [performance review](../../docs/spikes/performance-architecture-review.md), which had measured the time
  but not the memory.
- **C stack overflows.** Both programs finish correctly with an unlimited stack, so this is
  recursion depth. Both pass a shared value through the loop, as `build` does.
- **Wasm traps.** The runtime reports only an unreachable instruction (trap 1). Memory exhaustion is
  likely, given the growth and the arena that is never freed, but it was not confirmed.
- **TS.** `map` and `filter` are not tail recursive, and neither is their Laminar source.

No compiler change was made. The [borrowed shared parameters plan](../../docs/plans/borrowed-shared-parameters-plan.md)
covers the shared-accumulator cases, and these workloads can measure it.
