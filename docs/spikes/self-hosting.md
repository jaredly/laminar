# Self-hosting the compiler

Status: research and recommendation (not an implementation plan)
Date: 2026-12-24
Update (2026-12-24): blocker 1, quadratic C emission, is fixed. Its section describes the state before.
The C runtime now has a block pool, and the performance section has new times.
Update (2027-01-01): string builders and UTF-8 conversion exist. Their two rows in
[the standard library](#4-the-standard-library-is-too-small-simple-but-a-lot-of-it) say what is there now.
Base: `main` at `94bf3e7`. Intel Xeon 2.1 GHz, 4 cores, Linux; Bun 1.4.5, clang 18.1.3.

Should the Laminar compiler be written in Laminar? The goal is a safer and faster compiler. This looks
at what the language can do today, what a port would gain, and what stands in the way. The test programs
are in [`self-hosting/`](self-hosting/README.md), with a script that repeats most of these measurements.

## Recommendation

**Not yet. Fix the blockers first, then port the lexer and parser as a trial, and decide on the rest from
the result.**

- **Laminar can already express compiler code.** A byte lexer, a unification-based type inferencer and a
  generic hash map all pass strict checking.
- **A port today would not be clearly faster.** Compiled to C, the lexer takes half as long as the same program
  handwritten in TypeScript and run on Bun, but the type inferencer takes twice as long.
- **The compiler is still too slow to build it.** Emitting C for 1,380 lines takes about 10 seconds. It took over
  100 before the fix to blocker 1.
- **The safety gain is real but partial.** Laminar would rule out several kinds of bug the compiler has
  had. It would not catch wrong output, which is the more serious risk.

The blockers are worth fixing even if the port never happens, because they affect every large Laminar
program. If compiler speed is the pressing need, the fixes in the
[performance review](performance-architecture-review.md) are much cheaper: its prototypes made some
stages 2–5× faster in the existing TypeScript.

## Would it be faster?

It depends on the code. Each pair below runs the same algorithm and prints the same digest.
Times are per iteration, from the difference between a short and a long run, so startup is excluded.

| Program | TypeScript on Bun | Laminar → C | Laminar → Go |
| --- | ---: | ---: | ---: |
| Lex 2.2 MB and intern identifiers | 29 ms | 15 ms (0.5×) | 169 ms (5.8×) |
| Build an AST and infer its types | 7.4 ms | 15 ms (2.0×) | 18 ms (2.4×) |

The lexer took 65 ms in C until its main loop compiled to a loop (blocker 3). It works on bytes and integers, where C does
well. The type inferencer builds and walks trees, which is closer to most of a compiler.

The TypeScript versions are small and suit a JIT well. The real compiler, with many object shapes and heavy use
of `Map`, is probably further from its best, so a port may compare better than this. That is a guess until
a real component is ported.

An earlier version of this document said that allocation was not the main cost in the type inferencer. That was
wrong. It rested on swapping `malloc` for a pool with `LD_PRELOAD`, which missed what Laminar itself did for
each value in a platform program: a 32-byte header and a linked list of everything allocated.

- **Allocation was the largest cost.** The C runtime now keeps small blocks in a pool on each instance
  (`src/backends/c/pool.ts`), with an 8-byte header. That took the type inferencer from 27 to 15 ms.
- **Reference counting was the next one.** Immutable parameters were counted at every call, though the caller
  kept them alive anyway. The [plan](../done/borrowed-shared-parameters-plan.md) now borrows them, and hands over
  the ones a function keeps. Measured here (4-core Intel Xeon at 2.30 GHz, Bun 1.4.5, clang 18.1.3, `--optimize`),
  `hm.lm` for input 45 took 0.559 s of CPU time before the plan and 0.394 s after (medians of 25 alternating runs).
  In `measure.py`, its native time went from 11.3 to 8.0 ms per iteration. The table above predates this work.
- **Rewriting the program with `~` parameters does not help.** It was slightly slower.

Two gains do not depend on generated code quality:

- **Startup.** A native program starts in milliseconds. `laminar --help` took 72–86 ms in the
  performance review, on a faster machine.
- **Parallelism.** Independent modules could be checked at once. Only the Go backend has tasks today; C and
  Wasm do not.

TypeScript's own port shows that a large gain is possible: version 7, in Go, is reported as
[8–12× faster on full builds](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/). That
team moved *away* from self-hosting to get it, to a language with a mature optimizer, garbage collector and
threads.

## Would it be safer?

For some kinds of bug, yes.

| Today in TypeScript | In Laminar |
| --- | --- |
| About 400 `map.get(key)!` lookups that assume the key exists | A lookup returns `Option`, and the missing case must be handled |
| 396 `throw new` sites, invisible in function types | Checked errors appear in the signature |
| 56 `structuredClone` calls, plus freezing, to guard against accidental mutation | Shared values are immutable, and mutation needs a visible `mut ~` borrow |
| 13 `as any`, 11 `as unknown as` and several hundred other casts | No casts |
| Exhaustive switches where the author adds `satisfies never` | Every match must be exhaustive |

A recent Wasm miscompile is a good example. A lowering function appended to an instruction list while that same
list was being passed to `push`, so the
[instructions came out in the wrong order](architecture-review.md#1-wasm-runs-handlers-and-cleanups-with-a-stale-error).
Written with a borrowed list, that is two overlapping borrows in one call, which Laminar rejects.

What it would not fix, or would make worse:

- **Wrong output.** A type-correct compiler can still generate wrong code. The IR verifiers, the reference
  evaluator and random differential tests catch that, and all of them would still be needed.
- **Stack overflow.** Deep recursion crashes the C build with a segmentation fault. In JavaScript it is a catchable
  exception.
- **Bugs that hide themselves.** A miscompile could end up in the compiler that builds the next compiler.
  Keeping the TypeScript reference evaluator as an independent check reduces this risk.
- **Less mature foundations.** Bun and `tsc` have far more users than Laminar's backends.

Some of this safety is available now: a lookup helper that reports which key was missing, and
`noUncheckedIndexedAccess`, which `tsconfig.json` currently turns off.

## What blocks it

### 1. Emitting C is quadratic (fixed)

Time to run `emit --target native` on N copies of the type inferencer, one per module, without the cache:

| Modules | Lines | Today | With trial fix |
| ---: | ---: | ---: | ---: |
| 1 | 90 | 1.9 s | 1.5 s |
| 2 | 176 | 3.7 s | 2.1 s |
| 4 | 348 | 9.7 s | 3.4 s |
| 8 | 692 | not run | 5.6 s |
| 16 | 1,380 | over 100 s | 11.4 s |

Go and Wasm take about as long as C, since they share this stage. In `src/concrete-ir/lower-concrete.ts:294`,
`wrapper` builds a key containing `graphKey`, which describes the whole program, and hashes it with SHA-256
before checking whether the wrapper already exists. That was about half of the 348-line compile.

The fix replaces `graphKey` with its hash, in the lowerer and in `verify-concrete.ts`. A test in
`test/concrete-ir.test.ts` counts the text hashed for a program and for one twice its size. That grew 3.8× before
the fix, and grows 2.0× after it.

### 2. Compiling is still slow after that (complex)

The C path needs about 66,000 lines of today's `src/`: the frontend, module checking, the IRs, specialization,
shared backend code and the C emitter. That leaves out platforms, the boundary and the other backends.
Extending the measured rates to a compiler of that size:

| Step | Measured | At 66,000 lines |
| --- | ---: | ---: |
| Cold check | 1.7 ms per line | about 2 minutes |
| Emit C, with the trial fix | 8 ms per line | about 9 minutes |
| `clang -O2` | 2.5 s for 1,380 lines | about 2 minutes |

These are rough: they assume growth stays linear and that Laminar needs as many lines as TypeScript. They
still show the scale of the problem. Today the compiler runs from source with no build step.

Edits matter more than cold builds. With a warm cache, re-checking 1,380 lines took 1.5 s, whether or not
anything had changed. Self-hosting needs a compile that costs what changed, not what exists.

### 3. Some loops overflow the C stack (partly fixed)

Three things used stack for every step at the usual 8 MB limit:

- **Fixed: calls in nested branches.** The lexer crashed between 32 KB and 128 KB of input, because its main loop calls
  itself from inside nested `if` branches. Both C and Go now compile that shape to a loop.
- **Fixed: freeing a long list.** Each element was freed by a nested call, so a million-element list crashed. The last
  field of the same type is now freed by a loop. Other recursive fields, such as a tree's left side, still nest.
- **Fixed with `--optimize`: values dropped after the call.** `list.lm` builds a 200,000-element list with a shared
  accumulator. It crashed, because the old value was dropped after each call. Moving values at their last use, and
  handing over the parameters that a function keeps ([plan](../done/borrowed-shared-parameters-plan.md)), makes it a
  loop, and it now runs in the default 8 MB stack. Unoptimized builds still crash, since they hand over nothing.
  Deep recursion that is not a tail call still uses stack, as before.

Go still uses stack for calls that are not loops, but its limit is 1 GB.

Laminar has no `for` or `while`, so every loop in the compiler depends on this.

### 4. The standard library is too small (simple, but a lot of it)

The compiler creates about 960 maps and 660 sets. Laminar's builtins have neither.

| Needed | Today |
| --- | --- |
| Map and set, with string keys | Can be written: the generic hash map probe works with a `where` clause |
| Growable vector, sort, list helpers | `Vector` grows (`push`, `pop`, `insert` and so on); sort and list helpers must be written |
| String slicing, indexing and search | Only `String.charList`, which allocates a list of every character |
| Bytes of a string | **Done.** `String.toUtf8` and `String.fromUtf8` convert to and from `Vector(U8)`, which has indexing and slices |
| Fast string building | **Done.** Appending to a [`StringBuilder`](../language-guide.md#string-builders-and-utf-8-bytes) in a loop takes [linear time](../../bench/string-builder/README.md) on C and direct Wasm, and nearly so on Go |
| SHA-256, JSON | SHA-256 exists as a test; JSON exists as a prototype |
| Files, arguments, running `clang` | A platform must supply them; `demo-io` reads and writes whole files |

String access needs compiler or runtime support. The rest can be ordinary Laminar. This work helps
every Laminar user.

### 5. Import cycles are not allowed (design work)

Laminar rejects import cycles, including cycles through types. The TypeScript compiler has no cycles between values, but
counting `import type`, **99 files and 45,700 lines form a single cycle**. A direct port of those files is
impossible. Splitting shared types into lower modules is worthwhile in TypeScript too, and can be done first.

### 6. The playground needs a compiler in the browser (complex)

The playground, hot reload and the REPL run the compiler in a web worker. A self-hosted compiler would have to
get there through one of these:

| Route | Problem today |
| --- | --- |
| Direct Wasm | Memory is only reclaimed when the program ends, with a default limit of 16 MiB |
| Laminar → TypeScript | The type inferencer takes about 1.1 s per iteration, 150× handwritten |
| C → Wasm through clang | Probably the best route, but the Emscripten targets were retired |

Otherwise the TypeScript compiler has to be kept for the browser, which means maintaining two compilers.

### 7. Constants need the evaluator

Constants are computed during compilation by the reference evaluator, `src/eval-typed.ts` (2,137 lines). A
self-hosted compiler needs its own evaluator, which would then no longer be an independent check.

## Design choices

**Port, or redesign?** Port in structure, but design the data for Laminar. The TypeScript team chose a port
[to keep existing behavior](https://github.com/microsoft/typescript-go/discussions/411), and here too it allows
comparing the two compilers stage by stage. Data does need to change: the solver's linked, mutable type variables
should become integer ids into a vector, as in the probe. Interning types
(item 11 of the performance review) moves the TypeScript in that direction now.

**Which target?** C, with Go as a fallback. C gives the fastest startup, and the project controls its allocation
and layout. Go had the better time on the type inferencer, overflows far later, and has tasks, but
gives less room to improve.

**How to bootstrap?** Check in the generated C for a recent version of the compiler, so that building needs only
`clang`. Lean does this, with
[pre-built C files in the repository](https://github.com/leanprover/lean4/blob/master/doc/dev/bootstrap.md).
Zig checks in a [Wasm build of its compiler](https://ziglang.org/news/goodbye-cpp/) instead. At the rate measured here, C for
a 66,000-line compiler would be about 37 MB, so it must shrink or be stored outside Git. Until the port is
complete, the TypeScript compiler does this job and nothing needs checking in.

**Mix the two languages for good?** No. Passing trees between TypeScript and native code costs time and needs
conversion code on both sides. Use it only to test ported stages.

**Is self-hosting required?** No. Roc
[does not plan to self-host](https://gist.github.com/rtfeldman/77fb430ee57b42f5f2ca973a3992532f). Porting to Go
or Rust would be the more reliable way to get speed alone. Self-hosting is worth the extra cost if you also want a
large, demanding program to push the language forward.

## Suggested path

Each step is useful if the work stops there. Only the last one commits to replacing the compiler.

| Step | Work | Difficulty | Continue when |
| --- | --- | --- | --- |
| 1 | **Done.** Fix the `graphKey` hashing and add a test that compile work grows linearly | simple | 1,380 lines emit in about 11 s, and doubling the program doubles the time |
| 2 | **Done.** Finish C loops (done), and [borrow shared parameters and move values at last use](../done/borrowed-shared-parameters-plan.md) | complex | `list.lm` also runs in the default stack (met with `--optimize`) |
| 3 | Reuse lowering and C output for unchanged modules | complex | A one-module edit to 1,380 lines rebuilds in under 5 s |
| 4 | Add string access and building (building is done), then write maps, sets, growable vectors and sort in Laminar | mixed | The probes use the library with no loss of speed |
| 5 | Break the type-import cycle in the TypeScript | simple, long | `test/import-rules.test.ts` enforces it |
| 6 | **Trial:** port the lexer and parser, and compare trees with the TypeScript parser on every `.lm` file | complex | See below |
| 7 | Decide. If yes, port checking, then the IRs, then the C emitter, comparing each stage's output | complex | Compiler builds itself, and the result builds an identical copy |

The parser is a good trial. It is self-contained, its output is easy to compare, there are over 500 `.lm` files to
test on, and it uses strings, vectors, maps and trees. Generate it from `laminar.cst` by giving the parser generator a Laminar
output, so the grammar keeps one definition.

**Continue past step 6 only if all of these hold:**

1. The ported parser is at least twice as fast as the TypeScript one, measured in-process on the same files.
2. It agrees with the TypeScript parser on every file, including those with syntax errors.
3. An edit to it rebuilds in under 5 seconds.
4. There is a tested way to run it in the browser.
5. Writing it was reasonable, with the language problems found along the way recorded.

If the first fails, porting the rest will not make the compiler faster, and the case rests on safety and on testing
the language.

**Main cost of step 7:** two compilers have to stay in step while the language is still changing quickly. Lens
syntax alone changed this month. Waiting for it to settle would reduce that cost more than anything
else.

## What was not covered

- No part of the real compiler was ported. The probes are about 100 lines each.
- Memory use was not compared. A cold check of 1,380 lines peaked at 327 MB in the TypeScript compiler.
- I did not estimate the port in working time.
- The web sources for TypeScript 7's speedup and Zig's bootstrap were read as search summaries, because this
  environment could not open those sites. The TypeScript port discussion and the Lean and Roc pages were read
  directly.

## Method

- Probe times are medians of 7 process runs. Per-iteration figures subtract a 1-iteration run from an
  11-iteration one (lexer), or 5 from 45 (type inferencer). The emitted TypeScript figure is one run each of 1 and
  9 iterations, on Node.
- The C programs were timed with an unlimited stack, which the lexer needed before blocker 3 was partly fixed.
- Laminar programs were built with `--optimize --type-errors strict`.
- Compile times are single runs of the CLI with `--no-cache`. The test modules are copies of one another, so real
  code may scale differently.
- Source counts are text searches over `src/`, so treat them as approximate. The generated parser was
  left out of all but the `map.get(key)!` count. The import cycle was found from
  static `import` and `export` statements in `src/`, `cli/` and `parser-generator/`.
