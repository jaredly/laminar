# Should Laminar have a Rust backend?

Status: research note. No compiler code changed, and no Rust backend exists.
Date: 2026-12-24. Base: `94bf3e7`. Linux x86-64, 4 cores, rustc 1.97.0, clang 18.1.3, Go 1.27.5.

## Summary

**It is feasible, and safe Rust looks like the right output.** Laminar's `mut ~x` lens behaves like
`&mut T`, and the IR already has the ownership facts Rust needs. Small handwritten programs in the
proposed shape compile without `unsafe`, run correctly and pass Miri.

**It should not be next, and speed is not the reason to do it.** Rust that copies the way our C does
today runs about as fast as our C. The gain came from moving values at their last use and looping tail
calls. [Last-use moves](performance-architecture-review.md#7-move-at-last-use-complex-highest-value)
would help C, Go and Wasm too.

The real reasons to build it are:

1. **Rust hosts and crates.** A platform author could write the host in Rust. A
   [C shim](#result-the-c-shim) already covers this.
2. **A second ownership check.** `rustc` would reject many wrong moves and aliases that C compiles silently.
3. **Tasks on a native target without a garbage collector.** C has no task runtime.

**Recommendation:** skip this backend for now. A C shim already makes Rust crates usable, and a fifth full
code generator is a permanent cost on every language change. If reasons 2 and 3 come to matter, land last-use
moves and the [lowerer split](../plans/architecture-review-steps-7-8.md), then run the rest of the
[spike](#proposed-spike).

## What was tested

- **Emitted code:** read the C and Go for four small programs covering lenses, type changes, lists,
  closures and errors.
- **Corpus:** counted concrete-IR features over 813 accepted corpus and sample programs.
- **Rust:** wrote each shape by hand, compiled it, and ran the main ones under Miri (nightly 1.103).
- **Not tested:** generated Rust, since there is no emitter. The borrow checker's verdict on the whole
  corpus is the main unknown.

## Where it would plug in

Start from **concrete IR**, as C and Go do. It has already specialized generics, chosen lens shapes, boxed
recursive data and fixed callable ABIs. It also keeps `move`, `copy-read`, `borrow` and `release`, which
Rust needs. The TypeScript route (optimized IR) would mean redoing that work.

Do not translate the C output line by line. Two habits of the C and Go emitters do not carry over:

| C and Go do this | Rust's answer |
| --- | --- |
| Copy a value's bits out through a pointer, then overwrite the source | E0507, cannot move out of a borrow |
| Return a lens pointing at the producer's own backing | E0515, returns a reference to a local |

## Mapping

| Laminar | Rust | Checked |
| --- | --- | --- |
| `Int` arithmetic | `wrapping_*`; test for zero before dividing | `MIN / -1` and `MIN % -1` match the contract |
| Records, unions | `struct`, `enum` | Yes |
| Shared heap data | `Rc<T>` | Yes |
| Lens, same type | `&mut T` | Yes |
| Scattered lens | One `&mut` per field | Yes |
| Type-changing lens `A/B` | `&mut Slot<A, B>` | Yes |
| Computed or returned lens | Owned focus plus `Box<dyn FnOnce(B) + 'a>` | Yes |
| Lens that is direct on one path, computed on another | `enum { Direct, Restored }` | Yes |
| Callable | `Rc<dyn Trait>`, one method per ABI | Yes |
| `once` / `linear` callable | `Box<dyn Trait>` with `self: Box<Self>` | Yes |
| Checked errors | `Result`, with the IR's unwind steps on the `Err` path | `Result` only, not unwind steps |
| Traps | Print and abort; build with `panic=abort` | No |
| `drop-place` | Nothing: Rust drops at scope end | Not the order against restores |

The two lens types that need more than a reference:

```rust
enum Slot<A, B> { Before(A), Empty, After(B) }
struct Restored<'a, A, B> { focus: A, restore: Box<dyn FnOnce(B) + 'a> }
```

**These are common, not corner cases.** Of the 813 programs, 616 have a lens layout, 364 have a
type-changing one, 206 use `aslens`, and 150 join lenses across branches. A Rust subset without them would
prove little.

Two existing rules help:

- **Owned data never contains shared data.** The concrete verifier enforces it, and `let mut x = [1,
  ...shared]` is rejected. So in-place updates can use `Rc::get_mut` and treat failure as a compiler bug.
- **Views of shared values get their own backing.** For `draw(~s, ~s)` Go emits two backings, so `&mut`
  works even for read-only lenses. Using `&T` and skipping that copy is a later optimization.

## Design choices

### Safe Rust or raw pointers?

**Safe Rust.** Raw pointers would let us port the C emitter quickly, and a small translation of it did pass
Miri. But it gives up reason 2, and mixing the styles is a trap: taking `&mut` to an owner while a raw lens
into it is live is undefined behaviour, which Miri confirmed.

If one pattern defeats the borrow checker, put `unsafe` in a small runtime helper, not in emitted functions.

### `Rc` or `Arc`?

**Choose per program**, `Arc` only when the platform has a scheduler. `Rc` cannot
cross threads (E0277), and on the list benchmark `Arc` took 2.6 times as long. The [C green threads plan](../plans/c-green-threads-plan.md) reaches the same split.

### Emptied places

`x := x + "!"` through a lens empties `x`, then refills it. Rust does not allow a hole behind `&mut`. Swap in
a cheap vacant value: `Nil` for a list, `None` for a nullable string. Types with no such value need an
`Option` or a `Slot`. Scalars are copied.

### Strings

Laminar strings are immutable UTF-8, so `Rc<str>` fits. Float printing needs its own helper: Laminar follows
ECMAScript (`1e+21`), while Rust's `{}` prints `1000000000000000000000`, and `inf` for `Infinity`.

## Measurements

Build and sum a 1,000-element list, 20,000 times. Median of five runs, startup included.

| Version | Time |
| --- | ---: |
| C, emitted, `-O2` | 457 ms |
| Go, emitted | 357 ms |
| Rust, copying where C copies, `Rc` | 486 ms |
| Rust, the same with `Arc` (runs ranged 1,010–1,300) | 1,275 ms |
| Rust, moves at last use and loops for tail calls, `Rc` | 276 ms |

The last row changes two things at once, so it does not show how much each contributes. This is one
list-heavy program, not a general comparison.

Compile time, median of five runs (small) and three (large):

| Compiler | Small program | 200 copies of its functions |
| --- | ---: | ---: |
| `clang -O0` | 67 ms | 400 ms |
| `clang -O2` | 96 ms | 2,022 ms |
| `rustc`, check only | 57 ms | 242 ms |
| `rustc`, debug | 103 ms | 495 ms |
| `rustc -O` | 118 ms | 1,465 ms |

So a Rust test lane should cost about as much as the C one. The Rust source is handwritten and shorter than
the emitted C, so expect real output to be slower to build. The check-only mode suits a fast "does the whole
corpus borrow-check?" lane.

## Risks

1. **Correct programs the borrow checker rejects.** This decides the project. Recursive and looping "find an
   element and return a lens to it" functions both compile. Returning a borrow on one path and using the
   owner on the other does not (E0499). Laminar's lexical loans may never produce that shape, but only the
   corpus can show it.
2. **Deep data overflows the stack.** Dropping a 100,000-element `Rc` list crashes. An iterative `Drop` on
   the cons cell handled 1,000,000, but a type with `Drop` cannot be destructured by move (E0509), so match
   lowering must swap fields out. Emitted C also crashes on a 200,000-element version of the benchmark.
3. **No guaranteed tail calls.** Rust needs the shared tail-call pass, and that pass needs last-use moves,
   because a pending drop means the call is not last.
4. **Readable output.** `Slot` and boxed restores are noisier than Go's pointers. Passing a plain `&mut T`
   whenever the type does not change keeps common code clean.
5. **Upkeep.** Each language feature gains another emitter. The Zig backend was removed; the docs in this
   checkout do not say why, so it is worth recalling the reasons before repeating the experiment.

## Size of the work

| Backend | Lines, total | Of which boundary, assembly, build |
| --- | ---: | ---: |
| Go | 8,346 | 1,717 |
| C | 9,267 | 2,476 |

Expect something near Go's size. Garbage collection lets Go skip the ownership work, while Rust can skip
explicit drops but must be exact about moves.

- **Reusable:** `src/backend/imperative/` (tail calls, copy propagation, write-back), naming, reachability
  and the runtime conformance vectors. The storage model is shared too, but it treats a value as an
  expression that can be read twice, which is wrong for a move.
- **New:** the printer, types, lens and match lowering, 54 runtime imports (C and Wasm support 49), a
  `rust-native` boundary target and an assembly driver using Cargo.
- **Wiring:** `src/backend/target.ts`, `src/backend/host.ts`, `src/runtime-imports.ts`, `src/build.ts`,
  `src/build-cache.ts`, `src/abi-profiles.ts`, `src/platform-target.ts`, `src/boundary-targets.ts`, the
  profile rules in `src/boundary/` and the CLI.

## Cheaper alternatives

- **A Rust host on the C backend.** This works; see [the result](#result-the-c-shim).
- **Better C.** Last-use moves target the cost measured here, and sanitizers already cover part of reason 2.

## Result: the C shim

I wrapped a subset of ratatui as [`examples/platforms/ratatui`](../../examples/platforms/ratatui/Readme.md):
eight widgets, styles, keys, ticks and resizing. It runs in a real terminal and in a scripted mode for tests.
**The shim is good enough for using Rust crates, so reason 1 no longer justifies a backend.**

It took about 200 lines of C, a 50-line header and 620 lines of Rust. The compiler needed no changes. A
Rust backend would remove the C and the header, but most of the Rust would remain.

What got in the way, most serious first:

- **Hosted calls leak their arguments on C.** The generated wrapper never drops them, and nothing else does.
  This is an existing bug that affects any `c-native` platform passing heap values, and a widget tree
  per frame makes it obvious: about 35 KB per event in the dashboard. Dropping the arguments after the call
  in `src/backends/c/boundary-marshal.ts` kept memory flat over 20,000 events, and valgrind found no invalid
  accesses. That fix is not in this change.
- **The natural event loop recurses.** `play(update(state, event))` leaves a drop after the call, so C uses
  more stack per event. Lending the state avoids that, but the tail-call pass also misses a call inside
  `if … else if …`, so the loop had to be one flat `if`. Last-use moves would fix the first half.
- **Nested types have no readable C names.** The shim reaches them with `__typeof__`, hex field names and
  `as.cN` numbers that follow alphabetical case order. A wrong number can compile. Named accessors in
  `bindings.h` would help every C host.
- **The library is a separate build step.** Users run a script and set `PKG_CONFIG_PATH`. The build cache
  sees only a library's version, so the script puts a content hash in it. A Cargo assembly step would fix both.

## Proposed spike

Aim to answer risk 1 and nothing else. No CLI target, platforms, tasks or readable names.

1. **Try the C-shim alternative (simple).** Done, and [good enough](#result-the-c-shim) for reason 1. Go on only
   if reasons 2 and 3 matter enough by themselves.
2. **Emit the core (complex).** Scalars, records, unions, direct calls, and same-type, scattered and
   type-changing lenses. Use `Rc`, and clone wherever C shares.
3. **Add computed lenses, lens joins, callables and errors (complex).**
4. **Borrow-check the corpus (simple).** Run `rustc --emit=metadata` over every program and group the
   rejections by error code. Run the accepted ones against the reference evaluator.

**Continue if** every rejection has a known lowering fix, emitted functions contain no `unsafe`, and results
match the reference. **Stop if** whole families of lens programs need raw pointers. Rust would then be a more
awkward C, and the C backend already exists.

## Open questions for you

- Is there a Rust crate that a C shim would not suit, such as one built around callbacks, generics or async?
- Must output be readable enough to maintain by hand, or only to debug?
- Should `rust-native` own `main`, like Go, or produce a crate that a Rust program depends on? The second
  suits reason 1 better, but it needs a public export ABI, which Go does not have either.
