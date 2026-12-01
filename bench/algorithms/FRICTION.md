# Capability audit and backlog

Baseline: the worktree's parent revision (recorded by each run); dual source mode for workloads (pure integer probe),
no lens specialization; downstream C uses explicit `-O2`. `compileSource` does not
accept an emitter `optimize` switch. Do not infer emitter settings from build flags.

| ID | Family/API sketch | Evidence, ordinary approach and workaround | Classification / impact |
| --- | --- | --- | --- |
| F1 | `sort(~items, ~scratch)`; `push(value, ~queue)` / `pop(~queue)` | Integer vectors and indexed lens updates work (saved integer probe). Use recursive functions for loops and one scratch vector. A scalar read is `dup(~v[i])`; duplicating a whole vector copies its buffer. | Language ergonomics; capture source and emitted code before attributing copies. |
| F2 | `crc32(~bytes)`, `sha256(~bytes)` | `probes/bitwise.lm` requests shifts/or and is rejected. `runtime-imports.ts` registers arithmetic but no bitwise, rotate, unsigned comparisons or word conversions. | Resolved since this audit: `U8`/`U32`/`U64`, bit operations and conversions exist ([semantics](../../docs/compiler.md#unsigned-words)), and `test/word-types.test.ts` has CRC-32, FNV-1a and SHA-256 known answers on all backends. Matched CRC-32 and FNV-1a-32 benchmarks now exist; SHA throughput remains unmeasured. |
| F3 | `decode(input, outputLimit)`; incremental `feed(state, chunk)` | Runtime offers Unicode `charList`, line `getInput`, and `writeFile(Vector<Int>)`; no packed byte vector, binary file input, or view/slice import. | Since this audit, `Vector<U8>` is packed and `readBytes`, `writeBytes` and `slice` views exist ([semantics](../../docs/compiler.md#byte-buffers-and-views)); the original workloads keep the older representation as controls, with packed Adler/stored-zlib and borrowed-view Adler variants alongside them. As audited: missing library/representation. Adler can use byte values in `Vector<Int>` (8 bytes/value). DEFLATE requires F2, validated bit I/O, malformed-stream limits, and binary corpus input. No zlib compatibility claimed. |
| F4 | `insert(key, ~tree)`, `remove(key, ~tree)` | Recursive unions, borrowed matches and restoration are documented; vector-indexed nodes are another expressible form. | Feasibility still to validate with tree invariants; not a confirmed blocker. |
| F5 | `put(key, value, ~map)` / `delete(key, ~map)` | Integer modulo permits a linear-probing control without bit tricks. Byte keys require a documented representation and matching equality/hash. | Integer family feasible; byte-key maps await a byte API choice (F3). |
| F6 | `measureKernel()` | No clock import. Use independent process samples, repeated-work batches and explicitly include input parsing, construction, result serialization and cleanup. | Missing harness API; no kernel-only time or subtraction of startup noise. |
| F7 | Resource measurement | `buildCompiled` exposes native build artifacts; runtime context counts do not measure allocation volume. No shared cost-measurement runner is present at this baseline. | Instrumentation prerequisite: allocation volume/peak bytes, retains/releases and copied bytes remain unavailable, not zero. |

Probe scope: the integer probe checks 32-bit crossings, signed remainder and vector
updates, not full int64 equivalence. The typed-IR evaluator keeps Int values as bigint internally and reports exact
small results as numbers; this runner’s fixture models use JS numbers, so shared
fixtures deliberately stay exact. Full-width literal/conversion behavior is not
certified by this probe. A passing probe is not proof of unsigned support.

Priority: F2 word semantics and cross-backend known-answer tests; F3 packed bytes,
binary input and views; F6 portable monotonic timing; F7 shared counters. These are
separate compiler/library changes requiring their own regression tests. This suite
must not silently implement those changes as algorithm tuning.

Queue borrowing example: `{ let (buf, _, count) = ~q; if full then grow(~q) }`
(where statements are newline separated) gets `use-while-borrowed`: the aliases
keep q exclusively borrowed. Workaround: `full(~q)` returns a Bool and releases
its aliases before `grow(~q)`. This helper is a language-rule workaround, not
evidence of copying. In dual mode, shared scalar results also need explicit
`dup(...)` on assignment into owned vector slots.

F8 (resolved since this audit by [read-before-write assignment](../../docs/compiler.md#assigning-from-the-vector-being-assigned-to); the original sources keep the workaround so the measurements stay comparable; heap-indexed measures the direct assignment). As audited, an awkward language rule: `buf[i] := dup(~buf[j])` is rejected with
`alias-conflict` because preparing the RHS borrows the same vector whose computed
index lens is active. Heap exchange uses `let y = dup(~buf[j])` before `buf[i] :=
dup(y)`. Saved runnable source: laminar/heap.lm. This adds source ceremony; it does
not establish a runtime cost.

F4 feasibility resolved for vector-indexed AVL nodes: insertion, single/double
rotations, deletion and complete order/height/balance checks pass all four paths.
F5 integer map feasibility resolved: tombstones, bounded probing, rehashing and
updates/deletion pass the shared operation model. Boxed nodes and byte keys remain
separate variants rather than blockers for these implementations.

F3 useful milestone: `laminar/zlib-stored.lm` supports bounded single stored-block
zlib encoding/decoding; tests cross-decode with Python zlib and reject corruption.
This uses decimal division/remainder for aligned LEN/NLEN and trailer bytes, not
bit-operation emulation in a hash/compressed-block timing. General bit I/O, Huffman,
CRC/FNV now have matched word/packed-byte benchmarks. SHA throughput, general bit I/O and full DEFLATE remain future benchmark work.
