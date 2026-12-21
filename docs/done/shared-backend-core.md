# Shared imperative backend core for Go and C

Status: complete (2026-12-20). Steps 1–4, their follow-up slices and step 5 (phases 0–9
below) are implemented. This was step 11 of the [tech-debt audit](../spikes/tech-debt.md).
Related: [readable compiler output](../plans/compiler-output-readability.md),
[C backend](../c-backend.md), [Go plan](../done/go-codegen-plan.md).

The Zig backend was shelved on 2026-11-30 (tag `archive/zig-backend`). Mentions of Zig
in the sections below are historical.

## Problem

The readability work recorded in
[compiler-output-readability.md](../plans/compiler-output-readability.md) improved only
the Go output. The C output still has the problems that work fixed for Go:
traversal-numbered functions (`fn0`), numbered layouts (`L4`), numbered
temporaries (`v13`), and a `(void)v13;` after every local. Most of the issues
are the same in both languages. Only some depend on the target: ownership,
closures, parallel assignment and string switches.

Readability did not transfer because of how the code is built. `src/backends/go/lower.ts`
and `src/backends/c/lower.ts` were forked from one lowerer. Each is one closure that goes
straight from `ConcreteProgram` to target text. They still have the same
per-instruction cases and the same `Storage`, `read`, `endpoint`, `incoming` and
`flush` helpers. Go's readability work is attached to that code in four ways:

| Mechanism | Location | How target-specific |
| --- | --- | --- |
| Name allocation, source function/parameter names | `go/names.ts` | Neutral except the reserved-word sets |
| Semantic type labels (`Tuple_Number_Number`, `Lens_…`, tags) | `go/types.ts` | Neutral except scalar spellings |
| Terminal join write-back | `go/writeback.ts` | Neutral; the parallel-assignment hook is target-specific |
| Copy propagation, folding, declaration placement | `go/locals.ts` (`GoLocals`) | Algorithm neutral, but it tracks recipes by *printed Go text* and prints Go literals itself |
| Package reachability | `backend/reachable.ts`, `go/reachable.ts` | Shared layout/ABI graph; Go still lexes functions and imports |
| Demand-driven materialization, partial aggregates, backing reuse, match simplification, direct-call signatures | interleaved in `go/lower.ts` | Mostly neutral decisions, mixed into Go string building |

Separately, `src/backends/zig/ast.ts` used the intended architecture (a small
`Expr`/`Stmt` tree plus a `tidy` pass) as a third, independent version of the same
simplification idea. It is gone; the shared tree in `src/backend/imperative/` replaced it.

## Target architecture

```
ConcreteProgram
  → shared imperative lowering
       typed locals; field / deref / address / call / construct;
       tag tests; if / switch / case nodes; closure nodes;
       explicit drop / dup / free nodes
  → shared passes
       demand and dead values, copy/constant simplification,
       declaration placement, terminal write-back, match → if/switch,
       structural reachability, naming
  → thin printers: Go, C
```

Each target provides a small capability description:

- **Memory management.** Go has a GC, so `drop` and `dup` print as nothing. C
  keeps them. Dead-value elimination must never remove disposal of an owned value.
- **Parallel assignment.** Go prints the write-back form directly. C introduces
  temporaries so all right-hand sides are evaluated before any store.
- **Closures.** Go prints restoration closures as function literals. C lifts them
  to a static function plus a context record, as it already does through
  `allocate_context`.
- **Switch on strings.** Go has it. C lowers string matches to an `if` chain.
- **Spelling.** Reserved words and predeclared names, scalar type names
  (`float64` and `double`), declaration syntax, and the representation of special
  floating-point constants.

## Migration plan

A single rewrite of two 2,000-line lowerers is too risky. Each step below can
be reviewed on its own and keeps both corpora passing.

### Step 1: extract the already-neutral pieces

- Move `Storage` into `src/backend/storage.ts`, generic over the leaf data type.
  Go's leaf adds `address`, `constructed` and deferred `key` expressions; C's
  leaf is the plain `{ expression, layout }` shape.
- Move the name allocator, `functionNames`, `patternSlots` and `sourceBinding`
  into `src/backend/names.ts`. Each target supplies its own reserved names
  and generated-name pattern.
- Move semantic layout labels into `src/backend/type-names.ts`. Each target
  supplies its scalar spellings.
- Use these in C. C gets source function names and descriptive layout names
  immediately.

Validation: Go's emitted text is unchanged (regenerated `ok.go` is identical,
and the Go focused tests and corpus pass). The C corpus passes under
ASan/UBSan.

Implementation:

- `src/backend/storage.ts` holds the generic `Storage<L>`. The Go, C and Zig
  `storage.ts` files now only define their leaf types.
- `src/backend/names.ts` holds `NameAllocator` (rules: reserved words plus a
  generated-symbol pattern), `functionNames`, `patternSlots` and
  `sourceBinding`. `go/names.ts` keeps Go's reserved sets as `GoNames`.
  `c/names.ts` defines `CNames`, which reserves C keywords, identifiers from the
  included libc headers, runtime symbols and hidden parameter names, and the
  generated helper families such as `drop_<Type>` and `vector_<op>_<Type>`.
- `src/backend/type-names.ts` holds `layoutNames` and `fingerprint`, and takes
  each target's scalar spellings. C uses `double`, `bool` (via `<stdbool.h>`)
  and a `String` typedef. C no longer emits typedefs for `double` and `bool`.
- C function, layout and ABI names come from one `CNames` namespace. Host
  export symbols are reserved first, so a source definition can never take one.

For `ok.lm`, C now declares `step`, `game`, `nextGuess` and `handleResponse`
over `Tuple_Number_Number_Number`, `Direction` and
`Scattered_Lens_double_Lens_double_Lens_double`, instead of `fn0`–`fn4` over
`L0`–`L12`.

Go's emitted text is byte-identical to its pre-refactoring output across all
769 corpus and sample programs, `ok.lm` included. `test/c/names.test.ts` covers
source and specialization names, and escapes for keywords, libc, runtime and
generated helpers. Its execution cases run natively. The exact-text C
expectations in `test/c/print.test.ts`, `test/c/branch-print.test.ts` and
`test/captured-cleanup.test.ts` were regenerated for the new names.

At this stage, C still had numbered parameters and locals and numeric union
tags. The follow-up slices below now provide source names and named tag
constants.

### Step 2: give `GoLocals` a real expression tree

Replace the text-keyed `Recipe` map with an expression tree in the style of
`zig/ast.ts`, still printed only as Go. This is a pure refactoring, checked by
byte-identical `ok.go` and the focused Go tests.

Implementation:

- `src/backends/go/code.ts` defines `Node` (text, ref, scalar, binary, compose, opaque),
  `Code` (a node plus its Go spelling), `Expr = string | Code`, and `same`
  for comparing spellings. A plain string in an expression position is either a
  registered local name (a read) or literal text with no reads. Nothing looks up
  structure by printed text any more.
- `GoLocals` builds `Code` values from its template, join, format, binary,
  scalar and return helpers. `simplify` and `place` read structure from the
  nodes. The `reads` and `recipes` maps keyed by text are gone.
- `go/lower.ts` passes `Expr` through its expression helpers (`read`, `zero`,
  `incoming`, `flush`, `payload`, `declare`, `defer`, call building). Package
  text that is never optimized (type declarations, signatures, generated names,
  diagnostics) uses a separate `goText` tag that returns a plain string.
- Places that compared expressions by `===`, or relied on an empty string being
  falsy, now compare spellings with `same`. The text-equality checks on storage
  addresses in `lower.ts` and `writeback.ts` were among them. Empty code is
  still `''`, so `joinCode(parts) || fallback` keeps working.

Migration check: a temporary fallback resolved unknown strings by their text and
could be switched off. Corpus output was identical with and without it, so it
was deleted.

Output: `ok.go` is byte-identical. Of the 769 corpus and sample programs, 764
are byte-identical. The other 5 now inline a literal constant they previously
kept in a local, for example `if 4.0 == 4.0` instead of `v1 := 4.0` followed by
`if v1 == 4.0`, and `seek((k - 1.0), v19)`. The old code keyed a scalar's
recipe by its spelling. A later, unrelated expression with the same spelling,
such as a one-argument call's argument list `1.0`, overwrote that recipe, so
inlining depended on unrelated code. Constant folding still prevents Go constant
arithmetic between two literals.

Still Go-specific in `GoLocals`, for step 3: scalar spellings (`math.NaN()`),
declaration printing (`var x T`, `x := v`), and control-flow structure
recovered from `head` text (`if`, `else`, `switch`).

### Step 3: move the tree and passes into `src/backend/imperative/`

Replace `{ head: string; body }` statements with structured `if`, `switch` and
`case` nodes. Base reachability on declaration dependencies instead of lexing
printed text. Go prints from the shared tree.

Implementation:

- `src/backend/imperative/code.ts`: expression nodes, `Code`, `Expr`, `same`.
- `src/backend/imperative/statements.ts`: the statement tree. It has
  declarations and assignments, `IfChain` (one node per `if`/`else if`/`else`
  chain, where an arm without a condition is the `else`), `Switch` (a case
  without a label is the default), and opaque `Block` scopes for target-specific
  loops and closures. Traversal helpers: `expressions`, `bodies`, `mapScope`,
  `visit`.
- `src/backend/imperative/locals.ts`: the `Locals` passes (simplification,
  folding, adjacency fusion, pruning, declaration placement), parameterized by a
  `Syntax` that spells scalars and binary operations. `place` returns declaration
  and assignment nodes instead of Go text. A hoisted cell becomes a
  value-less `local` at the insertion point plus a `set` at its original point.
  Placement reads an `IfChain` or `Switch` as a single statement, so no
  declaration can split its arms. It no longer recognizes `if`/`else`/`switch`
  by their spelling.
- `src/backend/imperative/writeback.ts`: terminal join write-back, generic over a
  storage leaf that has `layout` and an optional `address`.
- Go keeps only its spelling: `goSyntax` and the printer in `go/syntax.ts`, the
  `GoLocals` subclass in `go/locals.ts`, and type aliases in
  `go/writeback.ts`. Go's runtime helpers, which never go through the passes,
  still spell their own control flow as `Block` heads.

Go output is byte-identical to step 2 across all 769 corpus and sample programs.

At this stage, `go/reachable.ts` still lexed all package-level text. The
structural-declaration follow-up below now shares layout/ABI edges with C.
Function bodies and imports still need explicit dependencies before reachability
is fully structural.

### Step 4: port C onto the tree

First, emit nodes instead of strings. This removes the `(void)` suppressions and
gives C simplification and declaration placement. Then represent ownership
operations as explicit nodes, so that demand and dead-value logic can see them
and retain them. The ASan/UBSan C corpus is the safety net: a leaked or
double-freed value fails loudly.

Implementation:

- `c/syntax.ts` provides `cSyntax` (C literal spelling, shared with lowering,
  plus `return v;`) and prints the shared tree. A value-less declaration prints
  as `T x = {0};`, since C locals have no default value. A switch case ends with
  `break;`. Restore and runtime helpers still use opaque `Block` heads.
- `lowerC` builds function bodies with a per-function `Locals(cSyntax)`. A `cc`
  template tag and `joinCode` track references. Package text (typedefs, struct
  declarations, signatures, helper names) uses a plain `cText` tag.
- `declare()` emits `Locals` declarations. Only literal constants and arithmetic
  natives are marked pure, and only arithmetic is marked inlinable. Loads,
  dereferences, calls and allocations keep their sequencing points, so nothing
  is ever evaluated after a `release_context`. Arithmetic natives use
  `Locals.binary`, so constant pairs fold. Otherwise C's integer literals
  could meet inline as integer division.
- Locals that raw statements write through or address are declared with
  `cell()`, which marks them mutable: closure environments, union boxes, lens
  backing, string builders and vector element pointers. They are never
  substituted or pruned, but placement can still hoist them.
- Phis, branch results, the selected-lens index and the focus cell are written
  with `locals.assign`. That blocks them from copy substitution automatically.
- Branches, selected-lens dispatch and restore dispatch emit `IfChain` nodes.
- The selected-lens "lift" pass is gone. It regex-matched `T v = rhs;` lines to
  hoist arm-local storage that deferred cleanup uses. Declaration placement now
  does this from tracked references.
- `(void)` suppression is computed, not blanket. After placement, `suppressUnused`
  marks only parameters and locals that no expression reads. C compiles with
  `-Wall -Wextra -Werror`, which rejects unused ones.

Effect on `ok.lm`'s C: 588 → 453 lines, and 110 → 15 `(void)` suppressions.
Copy chains, single-use constants and arithmetic temporaries are gone, and
branch results are assigned directly in their arms.

Ownership: drops, frees and disposals are expression statements that read the
values they release. That makes them roots for pruning, and copy substitution
never crosses them because only aliases (not loads) are substituted. They are not
separate node kinds. Making them explicit nodes is needed only once C adopts
demand-driven materialization, which can defer a load past a release.

Still C-specific or text-based:

- At this stage, the returned-lens restoration helper was printed, then had its
  captured frame locals rewritten to `ctx->name` by regex. The structured
  restoration follow-up below replaces this. Its body is still not simplified.
- C still materializes every instruction eagerly. Go's demand-driven
  materialization and partial aggregates (items 1, 6, 9) live in `go/lower.ts`.
- Union tags were still numeric at this stage; the follow-up below names them.

### Follow-up: source names and redundant writes in C

`src/backend/local-names.ts` now holds the per-function naming that Go used
(readability item 3): parameter names from binding records (`min_max_lastGuess`
for a destructured parameter), the source name each bound value prefers, the
binding a move or native lens operation reads, and versioned suffixes for later
storage versions (`lastGuess_2`). `hint` returns the raw binding and `takesName`
excludes constants and capture-free callables, which Go keeps distinct for its
inlining decision. Go uses it unchanged; its output is byte-identical.

C computes each body's names before declaring signatures, from a `CNames`
namespace that reserves every package name the body can call. A local declared
after a call to `inc` becomes `inc_2`. Parameters, bound values, moved
bindings, native lens reads and captures use these names; compiler temporaries
remain `vN`.

Source names can coincide with C field names (`read`, `tag`) or words in string
literals. At this stage, the restoration helper's capture rewriting therefore skipped members
after `.` or `->` and whole string literals. Before this, every frame local was `vN` or
`argN`, so plain identifier matching was enough.

Redundant restoration (item 8): C storage leaves carry Go's live-address fact.
`incoming` marks a parameter lens's endpoint reads with their pointers,
projections extend that address, and vector element lenses mark `*at`.
`flush` and element restoration skip a write whose data is still a live read of
the destination with the same layout. Snapshots carry no address, so swaps,
updates and type-changing replacements are still written. `ok.lm`'s
`nextGuess` no longer ends with three self-assignments, and now returns
`round_double(v1)` directly.

`test/c/locals.test.ts` covers source-named and unread locals, omitted and
retained restoration writes (unchanged, partially updated and swapped scattered
lenses), captured names matching C fields, and locals that would shadow a
called function. Each execution case runs natively against the reference
interpreter.

Validation: Go output is byte-identical to step 3. The native corpus passes all
1549 cases under ASan/UBSan at `-O0` and at `-O2`. Exact-text C expectations were
regenerated. One regex was relaxed, because copy substitution now calls an
indirect callee through its parameter directly (`(arg0).invoke0(...)`).

### Follow-up: shared constructor tag names

`src/backend/type-names.ts` now provides `unionTagNames`, extracted from Go's
lowerer. Both targets allocate `<Layout>_<constructor>` constants in their
package namespace. C allocates them before local names, so parameters and locals
also avoid the constants. Reserved host exports, functions, layouts and ABI names
keep priority; colliding constants receive the allocator's usual suffix.

C emits an anonymous enum per union, for example
`enum { List_Number_nil = 0, List_Number_cons = 1 };`. The stored tag remains
`uint32_t`, and variant indices and payload fields keep their existing ABI.
Construction, pattern tests, deep copy, cleanup, list printing, nominal printing
and `charList` construction now refer to these constants.

Validation: all 768 accepted corpus and sample programs plus `ok.lm` emit
byte-identical Go against the committed compiler. The C and Go suites pass
2,052 tests (135 execution cases skipped by default). The naming cases cover
constant declarations and uses, specializations, and reserved-package collisions;
the native naming execution cases pass. The 64 native nominal and string corpus
cases pass at sanitized `-O0` and optimized `-O2`. TypeScript checking passes.
The full native corpus also passes with the structured restoration slice below.

### Follow-up: structured C restoration captures

Returned-lens cleanup stays in the shared statement and expression trees until
printing. C finds the frame locals it needs through `Locals.reads` plus explicit
assignment targets, intersected with the locals that existed before cleanup was
built. Cleanup-local declarations stay local to the restoration helper.

`Locals.rewriteReferences` replaces expression reference nodes with context-member
expressions; C walks nested statements and rewrites captured assignment targets
as stores to those members. The regex scan and printed-text replacement are gone.
Member names are literal nodes, so a captured local named `read` never changes
another value's `.read` field. String literals, type names and package symbols
also retain their spelling. Unused-local suppressions carry tracked references.

String interpolation now uses a structured formatter with both the builder and
appended value as operands. In ordinary function bodies this also lets the existing
passes substitute aliases and inline pure constants that the opaque formatter
previously kept materialized. Rewriting a referenced opaque fragment fails explicitly
rather than silently leaving a frame reference in a lifted helper. Cleanup still
keeps its existing declaration placement and evaluation order; this slice does
not add simplification inside restoration helpers.

Validation: the C/Go and captured-cleanup suites pass 2,055 tests (136 execution
cases skipped by default). Focused native locals and captured-cleanup execution
cases pass under ASan/UBSan at `-O0` and at `-O2`, including the new captured
string interpolation case. Shared expression tests cover nested rewriting,
literal syntax preservation and rejection of opaque captured references. All 768
accepted corpus and sample programs, plus `ok.lm`, retain byte-identical Go output.
The full native corpus passes all 1,549 tests, including execution at sanitized
`-O0` and optimized `-O2`. This also completes the full native validation of the
preceding constructor-tag slice. TypeScript checking passes.

### Follow-up: structural declaration reachability

`src/backend/reachable.ts` provides `Declaration` (name, printed text, dependency
names and an optional initializer-effect root), `reachableNames` (an iterative
walk that handles recursive cycles), and `typeDependencies`. The latter builds
layout edges from value/pointer fields and callable ABI slots, and ABI edges from
parameter/result layouts. It never inspects generated text.

Go now attaches explicit metadata to every generated package declaration: layouts,
ABI types, union constants, backing records and the input-reader variable. Backing
record dependencies are recorded as their fields are built. The shared graph walk
replaces Go's private reachability traversal. The Go adapter still lexes function
signatures/bodies and import uses; raw-string declarations supplied directly to
`reachableGo` retain their compatibility fallback.

C uses the same layout/ABI graph to omit unreachable typedefs, struct forwards,
struct definitions and union constants together. Executable lowering records each
`type(id)` use as a root after the initial declaration-building phase. Every C
function, runtime helper and auxiliary backing/context declaration is still kept,
so all of their type uses are roots, including host-export adapters. Roots are
conservative: constructing an expression or local later removed by simplification
can still retain its type. Naming still reserves the full program namespace before
pruning, preserving collision behavior.

For a scalar entry such as `true`, C now emits no layout or ABI declarations.
Recursive payloads, callable field signatures and exported opaque handles retain
their transitive declarations. Exact-text C expectations were regenerated.
Focused tests cover unreachable recursive cycles, opaque pointers, ABI-only
references, field names that must not create graph edges, and effectful initializer
roots. Go output is byte-identical across all 768 accepted corpus/sample programs.
Validation: 156 focused tests pass (136 execution cases skipped by default),
and the full native corpus passes all 1,549 tests at sanitized `-O0` and optimized
`-O2`. The additional type-presentation execution cases pass on Go and native C.
Native and Wasm host-export checks pass; the Wasm check used a writable temporary
Emscripten cache and omitted the shell's macOS `CPATH`. TypeScript checking passes.

Remaining before broader unification: structural function/runtime/import
references (and C function/helper pruning), plus explicit ownership effects before
adopting Go's demand-driven materialization and partial aggregates in C. The next
follow-up does the C half of the first item.

### Follow-up: structural C function and runtime pruning

`References` in `src/backend/reachable.ts` records which package symbols each
generated declaration mentions, as lowering mentions them. Lowering wraps the
construction of a declaration in `within(owner, …)` and routes every mention of
another function, helper or runtime symbol through `use(name)`. A mention made
outside any owner has no owner and is a root. `graph()` turns the recorded edges
into the graph that `reachableNames` already walks; every mentioned name is a node,
so a declaration with nothing to mention is live once reached. `reachableNames`
itself is unchanged.

C uses it for functions, prototypes and runtime helpers:

- Every generated function is named and owns its mentions: source functions,
  union and vector helpers, native entries, disposers, result adapters and their
  restoration functions, and runtime functions. Shared helpers (`drop_List`,
  `vector_push_…`) use `within` so what they call is attributed to them, not to
  whichever function first created them.
- Function mentions are spelled through `use`: calls, `.invoke`/`.dispose`/
  `.restore` entries, `wrapperFunction`, the entry call in `main` and in each host
  export, and each runtime call (`allocate_context`, `release_context`,
  `string_*`, `builder_*`, `print_*`). `appendFunction(kind)` names the
  interpolation function so the same mapping serves the mention and the call.
- The string runtime declares its own dependencies: each function in
  `stringRuntime()` has an explicit `name` and `uses`. `live_contexts`,
  `allocate_context`, `release_context` and `print_number` are declarations like
  any other. A program that never allocates no longer emits the allocator.
- Prototypes, `LensResult`/`Restore` context typedefs and helper prototypes are
  `Declaration`s named after their function or type, so they leave with it.
- The roots are `main` for a program, and for a library every host export and its
  support code (built outside any owner). `laminar_live_allocations` mentions the
  counter.

Type declarations are still pruned by the earlier, conservative rule: every
`type()` mention is a root, including mentions made while building a function that
is later dropped. Making type roots follow the kept functions needs the types a
shared helper's *signature* mentions attributed to the helper rather than to its
first caller, since the factories receive those names already computed. That is the
next refinement here.

Effect across the 773 corpus and sample programs: 260 change, and C is 10% smaller
by lines (102,848 to 92,564). `examples/ok.lm`'s C drops from 436 to 360 lines, and
`snake.lm`'s from 178 to 132. Programs without strings emit no string runtime,
those that never interpolate omit the builder, and `print_number` appears only
when a Number is printed. Go output is byte-identical to `HEAD`.

Validation: `test/c/functions.test.ts` covers what is kept and dropped for scalar,
Bool, string-literal, interpolation, `dup` and match entries, checks that every
runtime or helper function any execution sample calls is defined, covers library
mode, and runs five programs natively. The native corpus passes under ASan/UBSan at
`-O0` and at `-O2`.

Still lexical: Go's function, import and type mentions in function bodies (its
declarations already carry explicit metadata). Moving them onto `References` is
the same pattern: `type(id)`, `codes.get(id)`, helper factories, `hostHelpers`,
`charLists`, `printers` and the runtime names would each call `use`.

### Follow-up: dead values, simpler matches and NULL environments in C

Reading the generated C after the earlier slices showed that the largest remaining
noise was not the lack of demand-driven materialization. It was four smaller things
that the existing eager structure can handle, so this slice does them first.

- **Unused results.** `LocalDeclaration` has an `effect` flag, set by C lowering for
  call declarations (direct, indirect and adapter calls, and native calls that are
  not arithmetic). In `Locals.simplify`, a call whose result nothing reads and that
  nothing writes becomes an expression statement at the same point, spelled by the
  new optional `Syntax.statement` (`f(x);` in C, the bare expression by default).
  A value without effects still goes only if it is `pure`. `Unit v34 =
  host_print_Unit(v33); (void)v34;` is now `host_print_Unit(v33);`. Go never has an
  unread effectful declaration, so its output does not change.
- **Removable values.** `declare` marks a declaration `pure` (removable, never
  movable) when its initializer is the layout's zero value, and the old-value read of
  a `swap` is marked the same way. An unread projection and an unread unit value
  disappear, together with their `(void)` lines.
- **Matches.** `emitMatch` follows Go's rules. A catch-all ends ordered matching and
  becomes the `else`, and a leading catch-all emits its arm directly. A match
  covering every constructor with irrefutable payloads is a `switch` over the named
  constants with no trap, and a missing constructor adds a `default` that aborts. A
  Bool match tests its condition once as `if (c) … else …`. Only a match that can
  fall through keeps `abort()`. This replaces `else if (1) {…} else { abort(); }`.
- **Environments.** A direct call whose callee has no captures (a wrapper of captured
  code takes its environment; an adapter takes its source's) passes `NULL` rather than
  `((Callable_…){0}).environment`. Indirect calls keep the record's environment.

Effect on the examples' C, before and after this slice: `ok.lm` 397 to 385 lines,
15 to 10 `(void)` lines and 7 to 4 `abort()` calls, with its `else if (1)` gone;
`deep-update.lm` 308 to 299 lines, 19 to 15 `(void)` and 12 to 8 `abort()`;
`snake.lm` 178 to 171; `bump.lm` 139 to 137. A `switch` adds lines for its braces
and `break`, so the gain in readability is larger than the line counts show:
`nextGuess` is a two-case `switch (direction)`, `step` and `handleResponse` call
with `NULL`, and the dead locals and their `(void)` lines are gone.

Not done, with reasons that this slice made clearer:

- Demand-driven materialization. With dead values and matches fixed, what remains
  is staged lens backing (`Backing3 back3 = {0}; back3.read0 = …`) and reconstructed
  aggregates. Those are Go's items 9 and 6, and they need Go's storage-reuse
  analysis, not just deferral. Explicit ownership nodes are not a prerequisite
  for the work done here: drops and releases already read the values they free, so
  nothing moves a read past one.
- Helpers still start with a blanket `(void)value;`.

Validation: Go output is byte-identical to `HEAD` across all 773 corpus and
sample programs. `test/c/control-flow.test.ts` covers each rule, including the
partial matches that must keep their trap, and runs ten programs natively.
Exact-text C expectations were regenerated, and one assertion that expected a tag
comparison now expects the named `case`.

### Follow-up: lens staging in C

Go's item 9 (reduce lens staging and aggregate reconstruction) is ported, with the
same rules. A call's lens argument is adapted in three tiers, tried in order:

1. **Forward.** For a synchronous call over storage that needs no restoration (not
   escaping, `finish === noFinish`, every endpoint a plain read pointer), if the
   lens denotes exactly the storage of an incoming lens parameter, the parameter is
   passed as is. "Exactly" means every endpoint has the same live address and layout;
   equal values do not count. `step` passes `min_max_lastGuess` straight to
   `handleResponse` and to its own recursive call.
2. **Point at live endpoints.** Otherwise each endpoint that already has a live address
   is pointed at directly, `(Lens){.read = (state).item0.read}`, and only the others are
   staged into a stack backing. A lens whose endpoints are all live needs no backing at
   all.
3. **Keep results in place.** A staged call's results stay in the backing: the logical
   storage keeps the backing fields' addresses rather than copying out a detached
   aggregate. A later compatible call points into the same backing, so two sequential
   updates of one scalar share one cell, and reading the result is `back0.read0`
   rather than rebuilding a tuple.

Type-changing calls keep separate typed read and replacement fields, and an escaping
lens keeps heap backing with every field written (heap memory is not zeroed). A lens
with a restoration frontend keeps the earlier copy-out path.

Two supporting changes. A `lens-tuple` whose items all need no restoration now needs
none itself, which is what let `step` be recognized; C always built a fresh closure
before. And the incoming parameters are recorded so a call can find one to forward.
The single thin-lens shortcut added for in-place boxes stays: it is the one place a
lens with a restoration frontend can still be passed by address.

Effect on the examples' C: `ok.lm` 385 to 343 lines, with one backing left (in `game`,
where `state` is an owned local that must be staged); `handleResponse` and `step` no
longer rebuild their lens. Go output is byte-identical.

Left alone: `Backing` typedefs are still one per call site rather than shared by field
layout as in Go, and a staged zero is still written over its zero-initialized backing
(`back0.read0 = 0;`), because the zero is a named constant until the passes fold it.

Validation: `test/c/lens-staging.test.ts` checks forwarding, backing reuse across
sequential calls, typed and heap staging, and runs fifteen of Go's staging cases
natively (reordered endpoints, snapshots before reuse, moved owners, branch joins,
partial projections, type changes, returned-lens restoration, cleanup order, indirect
calls).

### Follow-up: precedence-aware expression spelling

Readability item 12 asked for "precedence-aware printing" and was never done: both
targets printed `((state).item0).read` and `((a + b) / 2)`. Expression trees make it
cheap and, more importantly, safe, because the parentheses an expression needs depend
on what a pass later puts inside it.

- `src/backend/imperative/code.ts` defines `precedence`: 0 is a primary expression
  (a name, a member access), 1 is unary, then multiplicative, additive and a single
  comparison class, with anything undeclared the loosest. A `compose` node may declare
  its own `prec` and, per part, the loosest binding that part may have unparenthesized
  (`operands`).
- `Locals.spelling`, the single place every expression is rendered, wraps an operand
  in parentheses exactly when it binds more loosely than its slot allows. It runs
  after copy substitution and constant folding, so an expression a pass inlines into
  `t.f` becomes `(a + b).f` without the lowering having anticipated it.
- `Locals.access(base, '.'|'->', member)` and `Locals.deref(operand)` build member
  access and dereference nodes with those rules. Both lowerers route every
  member/deref site through `dot` and `star` (25 sites each); code outside a function
  body uses `memberText`.
- `Syntax.binary` now returns `left op right` unparenthesized, and `Locals` decides.
  A right operand of the same rank keeps its parentheses, so `a - (b - c)` is never
  regrouped and floating point rounding is unchanged. A comparison never nests
  unparenthesized in another comparison, because C and Go group them differently.
- Text a pass or lowering built outside these constructors is the loosest, so it is
  parenthesized around a member access rather than guessed at. The restoration helper
  that rewrites frame locals to context members now builds `ctx->name` as a member
  access instead of literal text, so it keeps its precedence.

Result: C's `(direction).tag` is `direction.tag`, `*((state).item0).read` is
`*state.item0.read`, `switch ((o).tag)` is `switch (o.tag)`, and
`v1 = ((max + lastGuess) / 2);` is `v1 = (max + lastGuess) / 2;`. Go reads the
same way. An unparenthesized dereference is never the base of a member access
(`(*v1).item0`).

Safety audit: the only templates that put an interpolated value beside an operator
are comparisons against a literal or tag, address-of, and casts, and each either has
explicit parentheses or takes a member access. Anything inlined into a template that
spells no parentheses of its own would have to be an arithmetic result, and the
templates that receive those (calls, assignments, returns, conditions) are all
contexts that accept a loose expression.

Validation: `test/backend-precedence.test.ts` covers access, dereference, rank,
same-rank regrouping, nested comparisons, unknown text, both syntaxes, and the case
that matters: an expression inlined into a member access or an operand. Existing
text assertions that spelled the old parentheses were updated one by one. Native C
and Go corpora pass (execution is the check that no parenthesis was dropped wrongly).
Go output is no longer byte-identical to earlier slices, by design.

### Follow-up: the shape of the generated C

Three small things that were visible in every program.

- **Zero initializers.** A declaration with no initializer printed `{0}` whatever its
  type, so a scalar read `double v33 = {0};` and a Bool `bool v0 = {0};`. The C printer
  now spells the zero for the declared type: `0` for `double`, `int` and `size_t`,
  `false` for `bool`, `NULL` for a pointer or `String`, and `{0}` for aggregates.
- **Bool constants.** They were `0` and `1`; with `<stdbool.h>` included and the type
  `bool`, they are `true` and `false`, in both the constant spelling used by folding
  and the one used by lowering. Conditions that mean "always true" in generated tests
  still use the text `1`, which is not a Bool constant.
- **Types printed with the types.** Struct types generated while lowering bodies, the
  lens backing and the `LensResult`/`Restore` contexts, were pushed among the
  prototypes. They are collected separately and printed after the program's own types
  and before any prototype. A backing now has one definition per field layout, named
  for its field types (`Backing_double_double_double`) rather than once per call site,
  as Go already did. Source names matching `Backing_*` are escaped. Each function that
  uses a backing mentions it, so an unused definition is dropped with its function.

A second pass over the same output fixed what reading `snake.lm`'s C turned up:

- **Pointer declarators.** `double * v13 = …` and `double * vector_at_…(…)` are now
  `double *v13` and `double *vector_at_…`; the `*` attaches to the name, in local
  declarations and in helper signatures.
- **Character literals.** The test-protocol printing wrote `putchar(91)`, `putchar(44)`
  and `putchar(10)`; it now writes `putchar('[')`, `putchar(',')` and `putchar('\n')`,
  the record separator is `'\x1e'`, and the JSON string escaper compares against
  `'"'` and `'\\'`.
- **Print helpers.** The vector and tuple printers built `(x.item0).length` by text.
  They use the same member-access builder as function bodies. The fallback builders
  for code outside a function body (`memberText`, `derefText`) now return an
  expression that records its binding, so `result0.item0.length` is not re-parenthesized
  when it is the base of another access. Go's package-level code benefits the same way
  (`(result0.item0).item0` is `result0.item0.item0`, `*(arg0.read)` is `*arg0.read`), so
  102 of the 773 Go programs differ from the previous commit, only by those
  parentheses.

Known and left alone: the capture-free callable type `Callable_Value_…` and its dispose
ABI typedef are still emitted although direct calls now pass `NULL` and nothing mentions
them. Type roots are still every `type()` mention, including those in expressions the
passes later delete; making them follow the kept code is the refinement noted under
function pruning.

Validation: `test/c/output-shape.test.ts` covers each point and runs four programs
natively (two backings of one shape, scalar zero initializers, Bool constants, and a
restoration context). Exact-text C expectations were regenerated, and the staging
assertions now match `Backing_…` names. Native and Go corpora pass under
ASan/UBSan.

## Step 5: unify the per-instruction lowering (refreshed 2026-12-19)

### What changed since the plan was written

Done after the last slice above, and not yet recorded in it:

- `src/backend/imperative/tail-calls.ts` (self tail calls to loops) is shared. C and Go
  keep a ~160-line `tail-calls.ts` each, which is now only a `TailDialect` (C adds the
  rule that a call may not be passed a pointer into the reused frame).
- `src/backend/imperative/fusion.ts`, `src/backend/words.ts` (unsigned word helper names)
  and `src/backend/native-call.ts` are shared.
- `src/backend/text.ts` holds `utf8`. The Go → C import of `utf8` is gone, which was the
  audit's first request. Escape tables, string literals and the ECMAScript
  `Number::toString` layout are still written twice (`c/strings.ts` 344 lines,
  `go/strings.ts` 120, plus `c/numbers.ts`).
- Boundary emission left the lowerers' callers: `backends/{c,go}/boundary.ts`,
  `boundary-bindings.ts` and the drivers now own it
  ([boundary-target-registry](../done/boundary-target-registry.md),
  [boundary-assembly-drivers](../done/boundary-assembly-drivers.md)). The wire graph and
  marshalling plan are neutral (`src/backend/boundary-*.ts`). The Emscripten C build is
  gone. The *per-type marshalling helpers* are still `wireHelper` closures inside both
  `lower.ts` files.
- Fatal traps and checked runtime errors
  ([checked-runtime-errors](../plans/checked-runtime-errors-plan.md), phases 1–6) changed what a
  lowerer must emit for errors. The shared passes needed no change.
- A direct Wasm backend exists. It lowers `ConcreteProgram` to bytes and does not use the
  imperative tree. It is **out of scope** here, except as a consumer of the conformance
  tables in phase 2.
- Zig is gone, so "fold Zig's `tidy` into the shared passes" is dropped.
- Go output is no longer byte-identical across slices (precedence-aware spelling, by
  design). Every "byte-identical" gate must be re-baselined against the current `main`.

Size today: `c/lower.ts` 6,142 lines, `go/lower.ts` 5,742 (the audit measured 6,139 and
5,742: nothing has shrunk). Measured by nested declarations in `lowerC`/`lowerGo`:

- 62 helpers have the same name in both, and hold about 3,750 (C) and 3,900 (Go) lines.
- The instruction loop `functions` is 2,456 (C) and 2,833 (Go) lines of that.
- `wireHelper` (boundary marshalling) is 557 and 399 lines.
- Then `print` (88/99), `equalValues` (57/50), `converted` (47/44), `splitWrapper`
  (40/42), `charList`, `sumValue`, `sumWriteBack`, `vectorArray`, `flush`, `rewrap`,
  `endpoint`, `incoming`, `storage`.
- What stays per target: C's ownership (`drop`, `duplicate`, `shareValue`,
  `shareCallable`, arena/bytes/string helpers, `unionHelper`, library exports) and Go's
  package declaration machinery (`declarePackage`, `declareOnce`, `copyValue`).

These figures come from an indentation heuristic, so treat them as ±5%.

Still open from the slices above:

- (Done in phase 3: Go's function, import and type mentions are recorded as lowering
  mentions them, and `go/reachable.ts` no longer reads printed text.)
- (Done in phase 4: C type roots come from the mentions of kept code, and the capture-free
  `Callable_Value_…` typedef is no longer emitted unless a value is read.)
- Runtime helper *specifications* (string equality, vector bounds, number formatting,
  equality, printing) exist only as per-target code; tests catch drift late
  (audit §5.3, §8.3).
- Helpers still start with a blanket `(void)value;` in C.

Dropped from the plan: "explicit ownership nodes before demand-driven materialization in
C". Lens staging (item 9) was ported without them, because drops and releases already read
what they free. Revisit only if a later phase has to move a load past a release.

### Design decisions

- **Capability interface, not a merged lowerer.** The shared lowering is parameterized by
  a `Dialect` that owns ownership (`drop`/`dup`/`free` are no-ops in Go), parallel
  assignment, closure printing, string switches and spelling. Anything that needs more
  than about three dialect hooks to share stays per target. Each phase's gate asks this.
- **Unify by helper family, in the order of the table above, smallest first.** No big-bang
  merge of the two `functions` loops. The common-name list is the work list.
- **Extract before sharing.** The two lowerers are single closures with shared mutable
  state. First split each into modules over an explicit context object by verbatim move
  (the pattern used in [inferencer-decomposition](../done/inferencer-decomposition.md)),
  then share per family. Do not combine both in one commit.
- **Marshalling helpers belong to the boundary target.** `wireHelper` moves out of
  `lower.ts` into `backends/{c,go}/boundary-*.ts`; it is not instruction lowering.
- **Clean design over output stability.** A phase may change emitted text when that
  removes a per-target difference, but must say what changes, and execution results must
  match the reference evaluator on the whole native and Go corpora. Pure moves must
  produce identical text.
- **Wasm, TS and the value-passing JS backend stay out.** Different IR consumers; they
  join only through the conformance tables.
- **Stop rule.** If a family needs more hooks than it saves lines, record it under "Kept
  per target" in this plan and stop. Phase 9 reports the result either way.

### Validation, for every phase

- Before the first phase, record the baseline: emit C and Go for all accepted corpus and
  sample programs plus `ok.lm` from `main` into a scratch directory, with the line and
  `(void)` counts (phase 0 builds the script). Pure moves must produce an empty diff.
- Run only targeted files: `bun run test:native ./test/c/<file>.test.ts` and
  `bun run test:go ./test/go/<file>.test.ts` for the touched area (`names`, `locals`,
  `control-flow`, `lens-staging`, `output-shape`, `functions`, `tail-calls`,
  `writeback`), plus `bun run typecheck` and `bun run format:check`.
- The full native corpus under ASan/UBSan at `-O0` and `-O2` and the Go corpus run only
  at the phases marked **corpus**, and only when asked; do not run bare `bun test` or
  `test:full` (see CLAUDE.md).

### Phases

Each phase is implemented and committed by its own clean subagent, in order. Mark a phase
complete here when it lands.

0. ✅ **Baseline and plan hygiene** (simple, complete). Add `scripts/emit-backend-snapshot.ts`, which
   emits C and Go for the accepted corpus into a directory and prints size counts. Run it
   on `main` and record the numbers here. Run the targeted C and Go lanes once to confirm
   a green start. Nothing else changes.
1. ✅ **Neutral text helpers** (simple, complete; `spellBytes` and `printableAscii` in `text.ts`, `numberDigits`/`formatNumber` reference in `number-format.ts`; C/Go runtime layout stays as emitted code). Move byte escaping, string-literal and character
   literal spelling, and the `Number::toString` digit/exponent layout (as a pure function
   that returns digits, exponent and sign) into `src/backend/text.ts` and
   `src/backend/number-format.ts`. Each target supplies only its quote style and how it
   prints the result. Add unit tests that run the same vectors through the shared
   function. Text output is identical. This finishes audit request 1.
2. ✅ **Runtime-semantics conformance tables** (complex, complete; 2a to 2c done, and the optional helper-stub generation was not taken). Define a declarative
   table in `src/backend/runtime-spec.ts` for the shared helpers: name, argument and
   result layouts, error behavior, display rules, test vectors. It builds on
   `reporting.ts`, `native-semantics.ts` and `runtime-imports.ts`, which already hold part
   of the data.
   - ✅ 2a (simple, complete): the table and vectors, checked against `eval-typed.ts`. The table is
     `src/backend/runtime-spec.ts` (26 helpers, 92 vectors, each a Laminar program with its printed
     output and returned value or checked error); `test/backend-runtime-spec.test.ts` runs them through
     the reference and checks each helper against `runtime-imports.ts` and `native-semantics.ts`.
     Pinned, not fixed: `native-semantics.ts` marks `write` as non-throwing while `runtime-imports.ts`
     gives it `IoError`; the test lists that disagreement explicitly.
   - ✅ 2b (simple, complete): `test/c/runtime-spec.test.ts` and `test/go/runtime-spec.test.ts` run every
     vector through native C (at -O0 under sanitizers and at -O2) and through Go, through the shared
     runner in `test/backend/runtime-spec-vectors.ts`. Both lanes pass 92 of 92. Pinned, not fixed: native
     and Go raise `assertEqual failed` alone for the nine `assert-equal` vectors that show operands, so
     those vectors pin the target outcome (`pinnedVectorDifferences`). Compiled results also reach the
     test as JSON numbers, so a larger Int is compared at double precision.
   - 2c (simple, complete): the same through direct Wasm and generic TS. Direct Wasm:
     `test/wasm/runtime-spec.test.ts` passes 92 of 92, with the same nine `assert-equal` pins as native
     and Go (Wasm also raises `assertEqual failed` alone). Generic TS: `test/ts/runtime-spec.test.ts`
     passes 92 of 92 with no pins, building each vector as a standalone module (`buildTs`) and running
     it under Bun and Node. The TS lane compiles with exact integers (`ints: 'exact'`), the TS mode that
     has the language's 64-bit Int, and compares Int results exactly rather than at double precision.
     In the default integer mode five vectors do not apply: the 64-bit wrap and extreme-Int vectors
     (`add`, `division`, `number-display`) are refused at compile time as `int-range`, and the two
     `IntConversion` vectors (`float-round`, `float-floor`) trap `int-range` instead. Unlike the compiled
     targets, the TS runtime builds the operands of a failed `assertEqual`, so its nine `assert-equal`
     vectors keep the reference outcome. The standalone TS build needed the generated module to carry
     the shared `runtime/errors.ts` as a sibling `errors.ts` (commit "Make generated TS modules
     standalone again").
   Generating helper stubs from the table is optional and decided after 2b.
3. ✅ **Go structural references** (complex, complete). Route Go's function, helper, host-helper, type
   and import mentions through the `References`/`within`/`use` mechanism C uses, and drop
   the token lexer in `go/reachable.ts` (keep the declaration walk). Imports come from
   recorded mentions of the package. Gate: identical Go output, and the Go lanes
   that cover declarations and imports (`bun run test:go ./test/go/types.test.ts`) pass.
   - Done. `go/lower.ts` owns a `References`. `type()`, `tagValue`, the ABI, function,
     helper and host-helper names and the runtime names go through `use`, and every
     generated function is built inside `within(name)`: source functions, native entries,
     result adapters, `main` and the dispatch `test_N`, boundary run and host wrappers,
     and each lazily created helper (`addHelper`, which also covers vector, wire, print,
     char-list, rewrap and conversion helpers, so a helper's types are attributed to it and not
     to its first caller). Declaration text (layouts, ABI types) is built under
     `References.ignoring`, because its dependencies are already explicit.
   - Package mentions: an import is the graph node `importNode(path)` (`import os/exec`),
     recorded with `pkg(path)` where lowering emits text that needs it, or declared in a
     function's new `uses` field when the body is fixed text (the string runtime,
     `printNumber`, host helpers, word helpers). A `Declaration`'s dependencies may name
     imports too. `GoLocals` takes a callback so a constant that spells as `math.NaN()` or
     `math.Inf(..)` mentions `math` when it is spelled. `reachableGo(file, refs, roots)`
     now walks `refs.graph(declarations + uses)`; it reads no printed text, and its import
     filter keeps a path only if its node is live.
   - Laziness, so mentions follow what survives. An eagerly built expression that a pass
     later drops still records its symbols, which retained an unused `Callable_Value_...`
     type in about half the corpus and a few unreachable closures. Those values are now
     built on demand like the other lazily materialized ones: the zero results stored in
     `values`, the capture-free callable and its entries (`entriesOf`), and the unit leaf
     (`unitLeaf`, with an explicit `key` of its spelling so joins compare as before).
   - Validation: Go output is byte-identical to `main` for all 818 corpus, sample and example
     programs (`scripts/emit-backend-snapshot.ts`, before and after), and C is unchanged.
     All 216 Go files emitted from the 264 programs under `examples/` (platform and boundary
     programs, whose function order depends on the checkout path) are identical when both
     versions are built at the same path. While writing it, a temporary comparison of every
     lexed mention against the recorded ones found three real gaps (the uncaught-error
     `os.Exit` path, the `print_` helpers' `fmt`, and graph nodes for imports); it was removed
     afterwards. `test:go` for types (which gained tests for recorded mentions, function
     `uses` and import pruning), names, locals, control-flow, writeback, lens-staging,
     tail-calls, direct-calls, demand, dead-values, simplify, redundant-writes, phase0,
     execute, spawn, runtime-spec, the Go boundary lanes and the Go platform lanes pass.
   - Pinned, not fixed: mentions are still conservative where a symbol is spelled into text
     that a later pass removes (about 1,500 owner-to-symbol edges over the corpus are
     retained that the old lexer would not have found), but no emitted output depends on
     them any more. The lexer also kept a source function whenever any local or parameter
     shared its name (`first`, `handle`); the structural walk does not. Neither changes the
     corpus output. `test/function-conversion-execution.test.ts` ("do not race, by the Go race
     detector") fails on `main` too, with a type error unrelated to Go.
4. ✅ **C type roots follow kept code** (complex, complete). Attribute the types a shared helper's
   signature mentions to the helper rather than to its first caller, and make type roots
   come from kept functions only. This also drops the unused `Callable_Value_…` typedef.
   C text shrinks; Go is unaffected.
   - Done. `type()` records a mention through `References.use` once executable code starts
     (declaration text lists its own dependencies), and `retained()` walks one graph, the
     recorded mentions plus `declarationTypes`, from the roots; `typeRoots` is gone. A type
     is kept only if a kept function, helper or declaration mentions it (so does a tag
     constant, which is declared with its union).
   - Attribution: the result and parameter types of `unionHelper` and `vectorHelper` are
     thunks evaluated inside `within(helper)`, and a helper's name spells its type with
     `spelling` (a non-mention), so a later caller keeps what the helper needs even if the
     first caller is dropped. The same holds for function prototypes, result-adapter
     signatures and context types, restoration prototypes, and `Backing_…` types (which
     re-mention their field layouts under their own name). The always-printed (unnamed)
     host wrappers are roots. Only `main`'s entry printing and dropping mention types as roots.
   - Mentions follow what survives: a zero callable is a thunk in `values` (spelled when
     read), and `declare` spells a local's type and zero under `ignoring`; after the shared
     passes, `mentionDeclared` mentions the types of the declarations still in the body (and
     of the locals a restoration context captures).
   - Validation: Go output is byte-identical for all 818 programs. C shrinks from 118,766 to
     117,911 lines over the same programs (341 of 818 files change). Every difference is a removal:
     682 lines of `Callable_Value_…` forward typedefs and struct definitions, and 173 lines of
     the `Func_to_Unit_…` dispose typedefs only they used. Nothing else is added or changed;
     `(void)` stays at 5,982. 373 files had an unused `Callable_Value_…` and 32 still do (the
     value is read, then dropped by a pass: the type is mentioned where it is spelled).
     All 817 emitted programs compile with `cc -fsyntax-only`.
5. ✅ **Split `c/lower.ts` and `go/lower.ts` into modules** (complex, complete; 5a to 5d done). Two commits per
   target, so four sub-phases, each a verbatim move). Introduce an explicit `LowerContext`
   (names, storage, locals, references, layout tables) and move closures out by family:
   vector helpers, equality and print, union and sum helpers, storage and endpoints,
   `wireHelper`, native operations, the `functions` loop last. Output is identical. No
   sharing happens here. `wireHelper` goes to the target's boundary module.
   - 5a, 5b (simple each): C and Go move of everything except the `functions` loop and
     `wireHelper`.
     - 5a (done): `c/lower.ts` keeps `lowerC`, the `functions` loop, `wireHelper` and the
       ownership/storage/endpoint/native families. Moved verbatim into `src/backends/c/lower/`:
       `context.ts` (the `LowerContext` type; late-bound entries are forwarding arrows),
       `vectors.ts` (vector helpers, 187 lines), `equality.ts` (`pairHelper`, `isDirect`,
       `equalValues`, 123), `unions.ts` (`unionHelper`, `converted`, 108) and `print.ts`
       (`print` with its `printLoops` and `descriptors`, 135). `c/lower.ts`: 6,241 to 5,852
       lines. Gate: `scripts/emit-backend-snapshot.ts` output is identical before and after
       (C and Go, 818 programs). Native tests for names, locals, control-flow, lens-staging,
       output-shape, functions, types, print, branch-print and tail-calls pass. Left in
       `lower.ts`: `storage`/`read`/`rewrap`/`sumValue`/`flush` (the storage and endpoint
       family, which shares the `storage` closure and reads `tagOf`/`variantField`),
       `drop`/`duplicate`/`shareValue`, `charList`, `simpleNative` and the native operations,
       `libraryExports`, and every `let` counter the body reads (`helperCounter`,
       `raisedCounter`, `printLoops` moved with `print`).
     - 5b (done): `go/lower.ts` keeps `lowerGo`, the `functions` loop, `wireHelper`, the
       storage/endpoint/flush/read/rewrap family, `copyValue`/`display`, the host and native
       operations, and the boundary code. Moved verbatim into `src/backends/go/lower/`:
       `context.ts` (the `LowerContext` type; late-bound entries are forwarding arrows),
       `unions.ts` (`sumParts`, `sumValue`, `sumWriteBack`, 110 lines), `conversions.ts`
       (`converted` with its `conversions` map, and `charList`, 101), `vectors.ts` (vector
       helpers, `vectorArray`, `vectorAt`, 107), `equality.ts` (`equalValues`, 74) and
       `print.ts` (`print` with `printers`, `printLoops` and `descriptors`, which
       `lowerGo` reads back, 138). `go/lower.ts`: 6,024 to 5,643 lines. Go has no
       `unionHelper`, so `unions.ts` holds the scattered-sum helpers, not C's file of the same
       name. Gate: `scripts/emit-backend-snapshot.ts` output is identical before and after
       (C and Go, 818 programs). Go tests for types, names, locals, control-flow,
       lens-staging, tail-calls, writeback, execute, runtime-spec, direct-calls,
       owned-lenses, redundant-writes, phase0, dead-values, demand, spawn and simplify pass.
       There is no `test/go/functions.test.ts`. Left in `lower.ts`: `wireHelper`, the
       `functions` loop, the storage family, `copyValue`, `display`, `callableEntries`,
       host and native operations, and `simpleNative`/`table`. `copyValue` and `reachesHeap`
       stay because they are the per-target ownership side (phase 6 kept that side per target).
   - 5c (done): the boundary marshalling section moves out of both lowerers by verbatim
     move into `src/backends/c/boundary-marshal.ts` (1,348 lines) and
     `src/backends/go/boundary-marshal.ts` (864). The name avoids the neutral
     `src/backend/boundary-wire.ts`. The C family holds `cWireType`, the arena, string and
     bytes helpers, `refHelper`, `wireHelper`, `errorPayload`, `emitHostWrapper` and
     `emitBoundaryExport`. It returns `nativeCodes` (shared with the native wrappers), so
     `lowerC` reads it back. The Go family holds `goWireType` through `wireErrorField`, and
     returns `emitGoHostWrapper`, `emitGoRun`, `boundaryHelpers` and `nativeCodes`. Each
     family receives its inputs through `LowerContext`. C adds `boundary`, `codes` and
     `returns`. Go adds `refs`, `declarations` (moved above the context literal, since it is
     a plain empty array), `codeById`, `callCode`, `layouts`, `returns` and `boundary`.
     `c/lower.ts`: 5,852 to 4,540 lines. `go/lower.ts`: 5,643 to 4,822 lines. Gate: the
     snapshot is identical (818 programs, same `(void)` counts). The 130 `.lm` files that
     name a platform, emitted through the CLI to C and Go from the same checkout path, are
     byte-identical before and after (85 emit, 175 fail; exit status, stderr and every
     emitted file match). Targeted native and Go boundary tests fail the same set on this
     branch's HEAD (20 native, 15 Go, all in platform and image-draw conformance). No sharing between C and Go.
   - 5d (done): the `functions` loop is split into per-instruction-kind modules, in two
     commits, both verbatim moves with the same names in C and Go.
     - Leftovers first: `storage.ts` (storage, rewrap, read, endpoint, incoming, flush and
       `sumParts`/`sumValue`/`sumWriteBack` in C), `ownership.ts` (C `drop`, `duplicate`,
       `shareValue`, `shareCallable`, `reaches`; Go `reachesHeap`, `copyValue`, `display`),
       `natives.ts` (`simpleNative`, plus C `charList` and Go's host helpers `declareOnce`,
       `hostFunction`, `table`) and `wrappers.ts` (the dispose, host, native and lens-result
       wrapper emission, which also calls the boundary family). C's `unionHelpers` map moved
       into the context so `storage.ts` can read it. `c/lower.ts` 4,540 to 3,375 lines,
       `go/lower.ts` 4,822 to 3,542.
     - The loop: `lower/function.ts` (new, in both targets) holds the explicit
       `FunctionContext` type, the per-function state and the closures the families share
       (`values`, `lenses`, `places`, `declare`, `block`, ...), plus the lens, handler,
       focus and forward-plan types that were local to the loop. `lowerC`/`lowerGo` build one
       `fn` per function; the members a family defines are forwarding arrows in it, so a family
       reads them as they are when it calls them. Families take `(ctx, fn)` and return their
       closures: `projections.ts` (bind, open, enter focus, settle, write back), `constructs.ts`
       (Go also keeps `defer`, `phi`, `snapshot`, `copyRead` here), `closures.ts` (closure
       lenses, runtime lenses, `homogeneous`, `sameStorage`; Go also `sumUnion`),
       `calls.ts` (`adapt`, `forwardable`), `matches.ts` (patterns, `leave`, join and forget
       helpers; Go's join is `joinStorage`). The `block` switch is dispatched by kind to one
       handler per module: `lowerConstruct` (constant, string, construct, tuple, copy-read,
       scalar-read, move, acquire, lens-tuple, lens-construct, swap, aslens), `lowerClosure`
       (make-callable), `lowerBranch` (scope, throw, try, case, case-focus) and `lowerCall`
       (native, invoke). A handler is the original `switch` over its own cases; case-level
       `continue` became `return undefined`, and `break` still falls to the declare in `block`.
       C returns `{ expr, pure, removable, effect }` and Go `{ expr, constructed }`. Not
       verbatim, by necessity: `activeLocals` is read as `ctx.activeLocals`, `helperCounter++`
       and `raisedCounter++` are `ctx.nextHelper()` and `ctx.nextRaised()`, `contexts++` is
       `fn.contexts++`, and C's `suppressUnused` moved to `function.ts`.
     - Left in `lower.ts`: the per-function frame (state, parameters, the `block` walk and the
       function epilogue) and the file assembly. `c/lower.ts` 3,375 to 1,337 lines,
       `go/lower.ts` 3,542 to 1,172; `go/lower.ts` still holds `callableEntries` and the
       boundary driver code. The block walk and frame could move to `function.ts` later.
     - Gate: the snapshot is identical before and after each commit (818 programs, C 117,911
       lines with 5,982 `(void)`, Go 80,831). The 178 `.lm` examples that mention a platform,
       emitted through the CLI to native and Go from the same checkout path, are byte-identical
       (exit status, stdout and stderr, and every emitted file). Targeted native and Go tests
       for names, locals, control flow, lens staging, output shape, types, print, tail calls,
       writeback, owned lenses, captured cleanup, callable focus, joins and storage, and
       owned-lens execution pass. `typecheck` and `format:check` pass.
6. ✅ **Share the value helpers** (complex, complete; every family kept per target under the
   stop rule, no code change). Vectors, `equalValues`, `charList`, `print` and `converted`
   were each measured and each failed the hook test: 12, 13, 8, 10 and 7 dialect operations
   respectively, against a budget of about three, and for each the shared skeleton was no
   larger than the dialect that would replace it. The leaves are fixed target text with
   different algorithms (Go native slices and `[]rune` against C structs, hand decoding and
   ownership), and the agreement between the copies is already pinned by `runtime-spec.ts`
   and the print and branch-print tests. Nothing was shared and no output changed, so the
   snapshot gate did not apply. `copyValue` and `reachesHeap` (Go) and the C ownership
   family are not in this phase's list and stay per target. The record follows. Vector accessors and
   slicing (`vectorAt`, `vectorSlice`, `vectorArray`, `swapElements`), `equalValues`,
   `charList`, `print`, `converted`. The shared code builds the imperative tree; a dialect
   spells the target operations. Port Go first (identical text), then C (text may change
   only where C lacked a simplification Go had). Each family is its own commit and its own
   gate.
   - **Vector accessors and slicing: kept per target** (stop rule; no code change). Measured
     on `go/lower/vectors.ts` (107 lines) and `c/lower/vectors.ts` (186 lines); sharing would
     not shrink them.
     - What each helper is: a 5 to 15 line body of fixed target text (`{ head, body }` blocks of
       strings), not an imperative-tree expression. Nothing in `Locals`, `Expr` or the shared
       passes touches it, so "share the tree builder" would mean first inventing a tree for
       these bodies, then a dialect to print it.
     - What actually overlaps is one idea per helper (a range check that traps, then an
       access), and every other part differs in representation, not spelling. Go vectors are
       native slices (`value[start:end:end]`, `len`, `cap`, `&value[i]`, `append`-free
       `make`), C vectors are `{ elements, length, capacity }` structs with a `SIZE_MAX`
       capacity marking a slice view. The helper registries differ too: Go's `vectorHelper`
       takes a `GoFunction` thunk; C's takes result and parameter thunks, pushes a prototype
       `Declaration` and attributes the types to the helper.
     - Semantics differ in ways a dialect would have to encode as options: Go `swapElements`
       does no explicit bounds check (the Go runtime panics) and returns nothing, C checks both
       indexes and returns the zero of the result type; Go `vectorSlice` shares the array with
       a capped capacity while C builds a view with `capacity = SIZE_MAX`; Go `vectorArray`
       checks `math.MaxInt32` and imports `math`, C checks `SIZE_MAX / sizeof init`, drops
       `init` on the empty path and allocates from the arena; `vectorUnsliced`, `writeBytes`
       (Go only; C's file write is a runtime helper) and `vectorPush` (C only; Go appends
       natively) have no counterpart.
     - Hook count: a shared `vectorAt` alone needs length, element address and trap; `slice`
       adds view construction and capacity; `swap` adds element exchange and result; `array`
       adds allocation, deep copy and drop. That is about a dozen dialect operations to share
       roughly 60 lines of straight-line text, so the dialect would be larger than what it
       replaces. The spec the two copies must agree on already lives in
       `src/backend/runtime-spec.ts` (vectors, bounds, `swapElements`), and both targets run
       its 92 vectors, which is the cheaper guard against drift.
     - Left as is: `go/lower/vectors.ts` 107 lines, `c/lower/vectors.ts` 186 lines
       (unchanged before and after). The remaining phase 6 families (`equalValues`,
       `charList`, `print`, `converted`) are judged separately.
   - **`equalValues`: kept per target** (stop rule; no code change). Measured on
     `go/lower/equality.ts` (74 lines) and `c/lower/equality.ts` (123 lines, of which about 35
     are the `pairHelper` registry and `isDirect`). Unlike vectors this one does have a shared
     skeleton (scalar, unit, union, vector, record, each a short helper body) and the bodies
     already use the shared `Statement` and `Expr` types. The skeleton is still the smaller
     part of each file; every leaf is target text.
     - Hooks a shared version would need: the by-value test (Go `isScalarStorage`, which
       includes strings and `==`; C `isDirect`, which excludes strings and then needs a
       separate `string_same` case and a `unit` that is the literal `1`, where Go folds unit
       into `==`), the helper registry (Go `vectorHelper` with a `GoFunction` thunk and a
       `func name(left T, right T) bool` signature; C `pairHelper`, which keeps its own map,
       pushes a prototype `Declaration`, wraps in `refs.within`, and seeds `(void)left;
       (void)right;`), the tag mismatch statement, the per-variant tag test, the payload
       accessor (`payload` helper in both, but different projections), the boolean literals
       (`true`/`false` against `1`/`0`, and `return ...;` with or without `;`), the length
       mismatch test (`len(left) != len(right)` against `left.length != right.length`), the
       loop header (`for i := range left` against `for (size_t i = 0; i < left.length; i++)`),
       the element accessor (`left[i]` against `left.elements[i]`), the record field accessor
       (`dot('left', name)` against `field('left', n)`, by name against by position), the
       `&&` join of the field comparisons, and the unsupported-code message. That is 13 or 14
       dialect operations to share about 45 lines of straight-line text, and the dialect
       would be larger than the code it replaces.
     - `pairHelper` and `isDirect` do not correspond to anything shared. Both are used only
       inside C's `equality.ts`; Go has no pair registry (it reuses `vectorHelper`, also
       used by `dup`, `drop` and others) and decides by-value from `isScalarStorage`. C's
       `isDirect` has a second meaning (passed to a host by value), which Go does not need.
       Merging the registries would mean unifying `vectorHelper` across targets, which the
       vectors note above already rules out.
     - The agreement between the two copies is already pinned by `runtime-spec.ts` equality
       cases that both targets run, which is the cheaper guard against drift. Left as is:
       `go/lower/equality.ts` 74 lines, `c/lower/equality.ts` 123 lines (unchanged). The
       remaining phase 6 families (`charList`, `print`, `converted`) are judged separately.
   - **`charList`: kept per target** (stop rule; no code change). Measured on
     `go/lower/conversions.ts` (the `charList` half, 29 lines) and `c/lower/natives.ts` (45
     lines). The one thing both do is the same, "walk the code points last to first and cons
     each onto `nil`", and that loop is three statements. The rest of each body is fixed target
     text with a different algorithm, not a different spelling.
     - Go is `points := []rune(value)` (the language does the UTF-8 decoding and the U+FFFD
       substitution), then a descending `for`, `new(cell)` and a keyed struct literal. C
       decodes by hand: reads `value->length`, checks the `SIZE_MAX / sizeof` overflow,
       `malloc`s a `uint32_t` buffer, traps on out-of-memory, loops `utf8_decode`, allocates
       each cell from the context allocator with a positional literal, `free`s the buffer and
       drops the string, because C consumes it. Go has no ownership step.
     - What a shared version would be: the `nil`/`cons`/boxed-cell lookup and the "cells must
       be boxed" guard (5 lines) and the cons loop. Hooks it would need: decode the string to a
       sequence of points, allocate a cell, build the cell, build the union value, build the
       empty list, the descending loop header, the end-of-helper release, and the helper
       registry (Go `charLists` map with `packageNames.unique` and `addHelper`; C
       `unionHelper('char_list', ...)`, which seeds `(void)value;` and pushes a prototype).
       That is 8 hooks to save about 8 lines per target.
     - The semantics are already pinned by `runtime-spec.ts` (`charList`: code points in order,
       the empty string), which both targets execute. Left as is: 29 lines in
       `go/lower/conversions.ts`, 45 in `c/lower/natives.ts` (unchanged).
   - **`print`: kept per target** (stop rule; no code change). Measured on
     `go/lower/print.ts` (138 lines) and `c/lower/print.ts` (135). This is the closest call of
     the three: the skeleton is real and about 45 lines of each file (descriptor, then
     scalar, vector, tuple and union, the cons-cell list as one array, and one `{"kind":
     "variant", ...}` arm per constructor), and the order of those cases is the output shape.
     Unlike `equalValues` the skeleton is not the smaller part, but it is spelled through the
     leaves, so the hooks sit on nearly every line of it.
     - Hooks a shared version would need: write literal text (`fputs`/`putchar` against
       `fmt.Print`, used for the opaque descriptor, `null`, every `,[]` and the variant
       prefix and suffix); print a scalar by kind (C `print_int`, `print_uint`, `print_char`,
       `print_number`, `print_string` and a `fputs` ternary for bool; Go `fmt.Print` for words,
       `printString(string(c))` for char, an inline `if/else` for bool); the vector loop
       header and the element accessor (`for (size_t i = 0; i < v.length; i++)` and
       `.elements[i]` against `for i := range v` and `(v)[i]`); the tuple item accessor
       (`field(expr, i)` against `dot(expr, name)`); the helper registry (C `unionHelper`
       with a `void` result and a `value` parameter; Go `printers` and `printerNames`,
       `packageNames.unique`, `addHelper`, and a `pkg('fmt')` import that must also run in
       the helper); the cons-cell walk (`int first = 1;` against `first := true`, the flag
       test and reset, the head and tail projections `field(payload('value', id, 1), n)`
       against `(*value.v1).itemN`, and the `value = tail` step); and the variant branch head
       (`if (value.tag == ..)` against `if value.tag == ..`). That is 10 hooks, against a
       budget of about three.
     - What does not line up: C alone checks that the list tail keeps the layout and returns
       `unsupported` otherwise; Go alone calls `pkg('fmt')` on every entry and returns
       `descriptors` for `lowerGo` to read back; the unsupported messages differ. Hoisting
       those into options adds more hooks.
     - Drift is already guarded. The structured output shapes are what the reference
       evaluator prints, and every corpus program's output is compared with it on both
       targets. `runtime-spec.ts` pins the string `print` display rule and `number-display`
       that the scalar leaves implement, and `test/c/print.test.ts` and
       `test/c/branch-print.test.ts` pin the complete C text of the printer helpers. Left as
       is: `go/lower/print.ts` 138 lines, `c/lower/print.ts` 135 (unchanged).
   - **`converted`: kept per target** (stop rule; no code change). Measured on
     `go/lower/conversions.ts` (the `converted` half, 55 lines) and the copy in
     `c/lower/unions.ts` (53 lines, next to `unionHelper`). The two have the same skeleton,
     and it is already mostly shared: `errorRowMapping` (in `optimized-ir/errors.ts`) decides
     which case maps to which, so what is left is "same layout returns the error; a
     one-case source is an inline injection; otherwise a memoized helper that tests each source
     tag and returns the target case". That remainder is about 20 lines.
     - Hooks a shared version would need: the inline injection (`T{tag: t, vN: dot(e, 'v0')}`
       against `(T){.tag = t, .as.vN = dot(dot(e, 'as'), 'v0')}`, which also differs in how the
       payload is projected), the per-case branch head and payload read (`if from.tag == n`
       with `from.vN` against `if (from.tag == n)` with `from.as.vN`), the `return` statement,
       the helper name stem (`convertError` against `convert_error`, from each target's own
       `packageNames`), the helper registry (Go `addHelper` with a `GoFunction` thunk; C
       `refs.within`, a prototype `Declaration` and `helpers.push`), the unmatched-case tail
       (`panic("unmatched case")` against `abort();`), and the call spelling (`go` against `cc`
       templates). That is 7 hooks, and the shared skeleton would be about as long as what it
       replaces in either target.
     - Not a drift risk worth a dialect: the case numbering is already shared through
       `errorRowMapping`, and both targets execute the same handler programs, so a wrong
       mapping fails on the corpus. Left as is: 55 lines in `go/lower/conversions.ts`, 53 in
       `c/lower/unions.ts` (unchanged).
7. ✅ **Share storage, lens and write-back plumbing** (complex, complete; audited, and the
   passing helpers are in [shared-storage-plumbing](../done/shared-storage-plumbing.md)). `storage`,
   `endpoint`, `incoming`, `flush`, `read`, `sumWriteBack`, `sumValue`, `rewrap`,
   `splitWrapper`, `onlyCase`, `element`. These already share `Storage`, `Locals` and
   `writeback`; what remains is the Go/C-parallel glue. The dialect carries the
   parallel-assignment hook and the liveness-address leaf. Gate: lens staging, writeback and
   captured-cleanup lanes.
   - **Audit result (2026-12-20).** Measured on `c/lower/storage.ts` (293 lines),
     `go/lower/storage.ts` (204) and `go/lower/unions.ts` (110, where Go keeps `sumParts`,
     `sumValue` and `sumWriteBack`; C has them in `storage.ts`). Three of the eleven helpers
     are byte-for-byte the same in both targets except for names they already receive, and a
     fourth and fifth differ by one spelled statement. The rest differ in the leaf shape
     (Go's deferred `expression` thunk and `key`, C's `lvalue`) or in the emitted construct.
     Hooks below count operations that spell target text or build a target leaf. `layout`,
     `program` and `unsupported` are data and diagnostics, not hooks. `dot` and `star` are
     the existing per-target member and dereference spellers, counted where used.
   - **`sumParts`: share** (0 hooks; about 28 lines per target, C 138-165, Go
     `unions.ts` 9-37). Pure layout inspection (a tag plus `v<k>[_<n>]` pointer fields),
     identical text. The same file also repeats "the pointers of variant k, sorted by
     index, and whether it has several" in `sumValue`, `sumWriteBack` and `splitWrapper` in
     both targets (about 4 lines each, 6 sites); a shared `variantPointers` returns it.
   - **`endpoint`: share** (0 hooks; 22 lines per target). Reads only `layout`,
     `program.abis`, `program.layouts`, `unsupported` and `sumParts`; the two bodies are
     identical.
   - **`flush`: share** (3 hooks, all one line: `dot`, `store`, and the target's `read`;
     saves about 20 of 24 lines per target). The two bodies differ only in the pushed
     statement, ``cc`*p = v;` `` against ``go`*p = v` `` (C statements carry the semicolon),
     and in `read`, which stays per target.
   - **`incoming`: share, narrowly** (3 hooks: `dot`, `star`, and a `scatteredLeaf` builder
     for Go's thunk plus `key` against C's eager expression; saves about 14 to 18 lines per
     target). The plain pointer-read leaf has the same shape in both and needs no hook.
     Weakest of the four: if the implementation finds the leaf typing needs more than the
     builder, drop it and record it here as kept.
     **Update: kept per target.** Building the plain pointer leaf inside generic code needs a
     cast (an object literal is not assignable to the type parameter `L`) or a fourth hook
     that builds it, so the hooks outweigh the roughly 5 lines saved per target. See phase 3
     of [shared-storage-plumbing](../done/shared-storage-plumbing.md).
   - **`read`: kept per target** (4 hooks: aggregate construction, which is positional
     `(T){a, b}` with a `{0}` fallback in C and keyed `T{f: a}` plus `activeLocals.aggregate`
     in Go; the deferred-leaf expression resolver (`code(...)` in Go); `zero`; and the
     per-target `rewrap`). The skeleton is about 8 lines per target.
   - **`rewrap`: kept per target** (5 hooks; about 25 lines per target). The call site is
     the same idea but the helper registry is not: C keys `unionHelpers`, wraps in
     `refs.within`, pushes a prototype `Declaration` and a helper with the `;`-terminated
     body, in compound-literal syntax with `.as.v0`; Go keeps its own `rewraps` map with
     `packageNames.unique` and `addHelper` over a `GoFunction` thunk, in keyed struct
     syntax. Saves about 10 lines for those hooks.
   - **`splitWrapper`: kept per target** (4 or more hooks; 41 lines C, 43 Go). Each of its
     four leaves differs: Go's carry `key` and thunks, C's carry `lvalue`; the slot is
     `.as.v0` against `.v0`; the address is ``cc`&${place}` `` against ``go`&(*a).v0` ``. Only
     the scattered branch (about 12 lines) is common and it still needs the leaf hook.
   - **`storage` (the split function): kept per target** (2 hooks, about 7 lines saved).
     The shell is "wrapper, else map the item fields" and the only shared lines are the
     guard and the map; the item leaf is target text. The shared version is longer than
     what it replaces.
   - **`sumValue`: kept per target** (4 hooks; 25 lines C, 38 Go). C builds a nested
     ternary of compound literals. Go cannot (no conditional expression), so it emits an
     immediately invoked `func() T { switch ... }()`, with a different single-arm case. The
     construct is not the same, not just spelled differently.
   - **`sumWriteBack`: kept per target** (4 hooks beyond `store`: the `if` statement form,
     the trap (`abort();` against `panic(...)`), the `!=` and `==` condition spelling, and
     the statement terminator; 22 lines C, 32 Go). The saving is about 12 lines per target
     for four hooks. The repeated pointer selection moves out through `variantPointers`.
   - **`onlyCase` and `element`: kept per target** (2 and 6 lines per target; one hook,
     `unsupported`). `onlyCase` also depends on `variant`, which differs (C returns the
     constructor `name`). A shared factory would be as long as the eight lines it removes
     from each target, so it saves nothing. They are free to move into the shared module
     if a later phase needs them there.
   - **Result.** `sumParts`, `endpoint` and `flush` go to a shared module (`incoming` was later kept per target):
     about 80 lines come out of each target (including the type entries in each
     `context.ts`) for roughly 90 shared lines, plus about 8 lines of wiring per target.
     Seven helpers stay (`read`, `rewrap`, `splitWrapper`, `storage`, `sumValue`,
     `sumWriteBack`, `onlyCase`/`element`).
   - **Complete (summary).** Shared in `src/backend/lens-storage.ts` (132 lines): `sumParts`,
     `variantPointers` (the sorted-variant selection that `sumValue`, `sumWriteBack` and
     `splitWrapper` now call, in both targets), `endpoint` and `flush`, which takes a
     `LensDialect` of `dot` and `store` only. `incoming` was kept per target: sharing its
     plain pointer leaf needs a cast or a fourth hook, and the net saving was negative. Kept per
     target: `read`, `rewrap`, `splitWrapper`, `storage`, `sumValue`, `sumWriteBack`,
     `onlyCase`/`element` and `incoming`. Final sizes: C `storage.ts` 226 lines (from 293), Go
     `storage.ts` 170 (from 204), Go `unions.ts` 91 (from 110). Snapshot unchanged throughout
     (C 117,911 lines with 5,982 `(void)` occurrences; Go 80,831 with 0). Record in
     [shared-storage-plumbing](../done/shared-storage-plumbing.md).
8. ✅ **Share the instruction loop** (complex, complete; the shared bookkeeping landed as
   [shared-instruction-lowering](../done/shared-instruction-lowering.md), the handlers stay per
   target). Calls and
   adapters, constructs and projections, matches and branches, closures and restoration,
   natives. One kind per commit, Go first. Ownership, string switches and closure lifting
   come from the dialect. If this phase breaks the stop rule for a kind, that kind is
   listed under "Kept per target".
   - **Audit result (2026-12-20).** Measured on `{c,go}/lower/{calls,constructs,closures,
     matches,projections,natives,function}.ts` and the `block` walk and frame in `lower.ts`
     (Go `block` 193 lines, C 139). Each instruction case and each sub-helper was compared
     on its own. Hooks count operations that spell target text, build a target leaf or run
     target ownership; the existing per-target closures a family already reads (`layout`,
     `storage`, `read`, `zero`, `variant`) are context, not hooks. A unit passes at about
     three hooks or fewer *and* when its net saving per target (lines removed, less hook
     bodies and wiring) is about 15 lines or more. `incoming` (phase 7) is the precedent for
     the leaf rule: shared code cannot build a target `Leaf` without a cast or a hook.
   - **The shape of the result.** The instruction handlers (`lowerCall`, `lowerConstruct`,
     `lowerClosure`, `lowerBranch`, `adapt`, `closureLens`, `leave`, `open`, `bind`,
     `emitMatch`, `matches`, `literal`, `simpleNative`) all fail the stop rule. What passes
     is the bookkeeping around them: joining storage states, forgetting ended lenses,
     identifying equal storage, the focus write-back, the forwarding trial and the block
     frame. These units cost 0 to 3 hooks and total roughly 350 lines net.
   - **Does C ownership thread through every case? No.** The plan named four dialect hooks
     (ownership, string switches, closure lifting, parallel assignment). Ownership shows up
     in 23 lines of C across the six instruction files (`drop`, `duplicate`, `shareValue`,
     `reaches`, `allocate_context`, `release_context`, `reuse_context`, `unique_context`).
     Go has 5 (all `copyValue` and `reachesHeap` in `constructs.ts`). They sit in `construct`,
     `copy-read`/`scalar-read`, `dup`, `bind`, `open`'s close, `closureLens`, `adapt`'s
     release, `leave`'s `drop-place` and `discard`, `normalize` and the native `==`. All of
     those are in handlers that stay per target. Only one passing unit touches ownership
     (the `drop-place` step of the block cleanup walker, one hook, a no-op in Go). The other
     three named hooks are not few: string switches exist in Go's `emitMatch` only, closure
     lifting is the whole body of C's `closureLens` (a context struct, a lifted function and
     a reference rewrite, 134 lines against Go's 60 for a func literal), and parallel
     assignment is already `src/backend/imperative/writeback.ts`. They are not a handful of
     hooks, they are most of the difference between the two files.
   - **Calls and adapters.**
     - `forwardable`: **share** (3 hooks, all one line: the lens struct literal
       (`(T){.read=p}` against `T{read: p}`), the trial parameter flush (C's
       `flushParameters`; Go cannot call its own because it queues a deferred write-back, so
       it flushes directly), and the C-only `variables` mark and reset; saves about 45 lines
       per target). The two 62 and 66 line bodies are the same try, snapshot, trial-restore,
       reset skeleton. The same trial appears in each `lower.ts` as `returnsForwarded`
       (16 and 17 lines) and joins this unit.
     - `adapt`: **kept per target** (7 or more hooks, about 150 lines Go, 190 C). The shape
       is the same, the substance is not: Go declares its backing through `declarePackage`
       with `new` for an escape and a deferred `defer` for the output; C pushes an
       `auxTypes` declaration, allocates with `allocate_context`, releases with
       `release_context` after the copy-out, spells `->` against `.`, and has a second early
       path (a same-layout lens over live storage is passed by address) that Go lacks. Its
       `build` is a spelling per line (`T{read: &b.r0}` against `(T){.read=&b.r0}`), `outputs`
       (11 lines) needs `dot` and `star`, and the `reusable` output tree (8 lines) is the
       only hook-free part. Those two together would save about 12 lines in total, so they
       are not worth a unit.
     - `lowerCall` (native and invoke): **kept per target** (8 or more hooks; 397 lines Go,
       172 C). Go defers the result local until it is read, handles `detached` spawns,
       checked results (`bindResult`) and four lens natives (`size`, `swapElements`,
       `writeBytes`, `slice`, `[]`) inline; C declares the result and lets runtime helpers do
       those natives. The result path is a tuple return and `raised_failed` in Go against a
       `.failed` struct in C. The two argument loops (14 lines) are identical but read six
       closures; a shared copy would be longer than the two it replaces. The pure native
       sets (Go's list in `calls.ts`, C's `pure`/`effect` formula) encode the same idea with
       different members (Go includes `charList`, `[::]`, `[:push:]`; C does not) and belong
       in `native-semantics.ts` as data, not in a shared lowerer.
   - **Constructs and projections.**
     - `constant`, `string`, `construct`, `tuple`, `copy-read`, `scalar-read`, `move`,
       `swap`, `aslens`: **kept per target**. Go builds a deferred value over the `Data`
       model (`defer`, `snapshot`, `copyRead`, `phi`; 135 lines with no C counterpart), C
       declares and owns (`duplicate`, `shareValue`, `drop`, `allocate_context`). Positional
       `(T){a, b}` against keyed `T{f: a}`, `string_builder` against `+` on Go strings. No
       case is a spelling of the other.
     - `lens-construct`: **kept per target** (5 hooks: the tagged-union literal, the
       payload literal, the scattered literal, the tag-mismatch statement with its trap
       (`abort();` against `panic`), and `declare`; about 55 lines each). It also differs in
       when it reads (Go's thunk against C's eager `contents()`).
     - `lens-tuple`, `acquire`: **kept per target** (0 hooks, 5 and 2 lines; the shared copy
       would not be shorter). Go's `lens-tuple` is 12 lines to C's 7 for the same effect; the
       C form is free to adopt inside Go.
     - `variantPointers` adoption: **share** (0 hooks, a zero-hook leftover). The same
       `pointers.filter(p => p.variant === n).sort((a, b) => a.index - b.index)` that phase 7
       moved into `variantPointers` is still written out in five places: Go `constructs.ts`
       (`lens-construct`), Go `projections.ts` (`openScattered`), Go `closures.ts`
       (`sumUnion`), C `constructs.ts` and C `projections.ts`. About 2 lines each.
     - `rememberHome`, `home`, `fieldLayout`: **share** (0 hooks; about 12 lines per target).
       Identical bodies over `homes`, `inPlaceCells` and `storage`.
     - `settle`: **share** (1 hook, the `writeBack` below; 11 lines, identical in both).
     - `writeBack`: **share** (2 hooks: `through`, which takes a leaf in C and an address in
       Go so the Go callers pass `live.address`, and the existing `LensDialect.store`;
       about 14 lines). It is the same recursion over a record's items.
     - `copied`, `nothing`: **kept per target** (1 hook each, 7 and 1 lines; `copied` is a
       snapshot in Go and a `declare` in C).
     - `open`: **kept per target** (8 or more hooks; about 145 lines Go, 130 C). The skeleton
       (`drop`, `literal`, `tuple`, and the constructor's views and close) is about 45
       lines, but the constructor body is all target text: Go reads a deferred payload or a
       pointer into a box, C reuses the old box with `reuse_context`, `release_context` and a
       `kept` flag (ownership), and `matched` is a `Leaf` in Go and an `Expr` in C.
     - `openScattered`: **kept per target** (5 hooks: `dot`, `star`, `zero`, `nothing`, and
       a leaf builder that the generic `L` forces, as for `incoming`; about 30 lines). It
       would pass if the leaf literal were not an issue.
     - `enterFocus`: **kept per target** (2 hooks plus a type parameter for `open`'s
       `matched` argument; about 28 lines, so net about 10 per target). The callers in
       `matches.ts` also differ (`Data` subject against `Expr`).
     - `bind`: **kept per target** (ownership: C empties a box with `unique_context`,
       `shareValue` and `release_context` and drops `drop` and `literal` patterns; Go does
       nothing for a drop and defers the payload).
   - **Matches and branches.**
     - `joinStorage` and its three siblings: **share** (1 hook, `phi`, plus a keep predicate
       passed per site; about 100 lines per target). The recursive storage-version `merge`
       is written out twice in Go (`joinStorage`, `lensJoin`'s `join`) and three times in C
       (`joinPaths`, `lensJoin`'s `join`, the plain `case`'s `merge`). The bodies differ in
       only three things: the early-return test (three variants: equal, equal or more than
       one path, and those or a heap leaf), the error message, and how a differing leaf
       joins. That last one is the hook: Go's own `phi` (a deferred variable with a join
       group) against C's `declare` plus an assignment at the end of each arm. Go's
       `scoped` flag is the same as C's `joinPaths` predicate.
     - `forgetGone`: **share** (1 hook, the existing `nothing`; 19 lines each). The same
       "an ended or moved lens leaves nothing to join" loop appears again inline in both
       `case` bodies (14 lines) and joins this unit, together with the three repeated
       save and restore blocks of the pending lens maps in `leave`, `try` and `case`.
     - `irrefutable`: **share** (0 hooks, 4 lines, the same in both).
     - `leave`: **kept per target** (5 hooks: the `drop-place` and `discard` steps (C
       ownership), the uncaught-exit sequence (`fputs`/`exit` against `fmt.Print`/`os.Exit`
       with `pkg` mentions), the arrival at a handler (`goto` against a `failed` flag and a
       labelled `break`), and the function-level return (a struct against a result,
       `error, true` tuple). The shared skeleton is about 45 lines, the hook bodies about 25
       per target, so the net is about 10 per target.
     - `emitMatch`: **kept per target** (5 hooks: the subject read (Go reads `Data` lazily,
       C takes an `Expr`), the unmatched trap, the string-label switch (Go only), the
       scattered tag selector (Go only, because C resolves it earlier in `case-focus`), and
       the match condition). Shared skeleton about 50 lines; net saving under 20 lines
       across both targets, and C text could change.
     - `matches`, `literal`: **kept per target** (8 and 7 hooks; each case spells its own
       leaf: `string_equals` against `==` on bytes, `cWord` against `T(v)`, `NAN` against
       `math.NaN()`).
     - `lowerBranch` `scope`, `throw`, `try`: **kept per target**. `try` is a labelled `for`
       with a `failed` flag in Go and a `goto` pair of braces in C, so the arrival and the
       join differ in structure, not spelling. `scope` and `throw` are 3 and 12 lines.
     - `case` and `case-focus` (the `lensJoin` arm loop and the `forwardedJoin` block):
       **kept per target** apart from the join helpers above. The forwarded block is about
       25 lines with 2 hooks (`variables.push`, declaration) but sits inside a 200 line case
       body that reads six local closures; extracting it moves the same lines.
   - **Closures and restoration.**
     - `homogeneous`, `sameStorage`: **share** (0 hooks; 8 and 14 lines, identical).
     - `runtimeLens`: **kept per target** (3 hooks: the restore call statement, the
       presence test with its `if`/`else` form, and the final union value, which is
       `sumValue` (an expression) in C and `sumUnion` (statements) in Go for the same
       reason `sumValue` was kept in phase 7). About 20 lines saved per target for about 15
       of hook bodies and wiring.
     - `closureLens`: **kept per target** (this is the named "closure lifting" hook, and it
       is the whole function). Go builds a func literal that captures the frame (60 lines);
       C builds a heap context holding exactly the captured frame locals, a lifted
       function, a rewrite of every reference to `ctx->…`, and the `Declaration`s and
       pruning mentions for both (134 lines). Only `build` (about 25 lines) has the same
       shape, and every line of it is spelling.
     - `sumUnion`: Go only. `make-callable`: **kept per target** (7 hooks; C's `dispose`,
       `NULL` environment shortcut and `optimize` test, Go's lazy `entriesOf`).
   - **Natives.** `simpleNative`: **kept per target** (about 17 hooks; Go 480 lines, C 90).
     The two share the dispatch on the op name and the `binary`/`constant` wrappers (3
     lines each), and every leaf is different: C calls runtime library functions
     (`int_div`, `float_floor`, `char_of_int`) or casts, Go emits a helper function per op
     into the package on first use (`laminarDiv`, `laminarInt`, `laminarRound`, `hostChan*`,
     `hostSleep`, ...) and owns the host-object table. `charList` was already judged in
     phase 6. `nativeParameters`, `declareOnce`, `hostFunction`, `table` are Go-only. The
     agreement is pinned by `runtime-spec.ts`.
   - **The block walk and frame (`lower.ts`).**
     - Per-function state that is identical text in both: `markReturned` (8 lines),
       `movesArgument` (7), `count` (2), `index` (16; C also records `sharedValues`, one
       callback), the `borrow` and `give` instructions (about 25 lines together), the
       end-of-block lens wrapper (24 lines, identical down to the comments) and the
       block-cleanup walker `finish` (14 lines with 1 hook, `drop-place`: C drops, Go
       resets). **Share** (0 or 1 hook; about 90 lines per target).
     - The per-instruction dispatch `switch`: **kept per target**. The four families take
       different argument lists (`value`, `datum`, `hinted`, `operands` in Go; `name` alone
       in C) and what runs after a case differs completely (Go defers the value, C
       declares it).
     - Operand capture (`operandIds`, `datum`), the `trap` call and the function epilogue:
       **kept per target** (Go-only or target text).
   - **Result.** Six units pass; the handlers stay. They are in
     [shared-instruction-lowering](../done/shared-instruction-lowering.md): `variantPointers`
     adoption, lens-identity and focus write-back, storage joins and lens-map bookkeeping,
     the forwarding trial, and the block frame. Estimated net saving is about 350 lines over
     both targets.
   - **Done (phase 8, 2026-12-20).** The shared bookkeeping is in `src/backend/lens-storage.ts`
     (`variantPointers`), `lens-focus.ts` (identity and focus write-back), `lens-joins.ts`
     (lens-map bookkeeping and `joinData`), `lens-forward.ts` (the forwarding trial) and
     `lowering-frame.ts` (block frame helpers), each called from both targets through a small
     per-target dialect of one-line spelling hooks. The instruction handlers, the block
     dispatch and operand capture, and the other families in the list below stay per target.
     Output is unchanged: the snapshot is C 117,911 lines with 5,982 `(void)` and Go 80,831
     with 0, as at baseline. Measured net is about -56 lines across both targets and the
     shared modules (C -325, Go -308, shared +577), not the estimated 350, because the shared
     modules carry doc comments and wiring. The gain is one implementation of each rule. The
     closing sizes are in the shared-instruction-lowering plan's phase 8 record.
   - **Kept per target (list for phase 9).** `adapt`, `lowerCall` and the native `dup`,
     `size`, `slice`, `[]`, `swapElements`, `writeBytes` cases, `constant`, `string`,
     `construct`, `tuple`, `copy-read`/`scalar-read`, `move`, `swap`, `aslens`,
     `lens-construct`, `lens-tuple`, `acquire`, `copied`, `nothing`, `open`, `openScattered`,
     `enterFocus`, `bind`, `leave`, `emitMatch`, `matches`, `literal`, `runtimeLens`,
     `closureLens`, `sumUnion`, `make-callable`, `scope`, `throw`, `try`, `case`/
     `case-focus`, `simpleNative` and the Go host helpers, the block dispatch and operand
     capture, `defer`/`phi`/`snapshot`/`copyRead` (Go only) and `suppressUnused` (C only).
9. ✅ **Close out** (simple, complete 2026-12-20). Final sizes and the "Kept per target"
   list are above (phase 8) and in the table below. The blanket `(void)value;` is gone from
   the generated union and equality helpers: `markUnusedParameters` in
   `src/backends/c/lower/function.ts` now marks only a parameter the generated body never
   reads. Emitted C changes only by those lines (and a few `else if` chains that lost their
   leading marker and now start with `if`); Go is unchanged. The marshalling helpers in
   `boundary-marshal.ts` keep their scalar-case markers: they are boundary code, not
   instruction lowering. Tech-debt step 11 is marked done. The **corpus** run (full native
   under ASan/UBSan at `-O0`/`-O2`, and Go) was not run here; do it when asked. Targeted
   `test:native` for `print`, `types`, `output-shape` and `runtime-spec` (117 tests) pass
   with `-Wall -Werror`.

   | Measure | Baseline | Final |
   | --- | ---: | ---: |
   | C emitted lines (818 programs) | 118,766 | 116,721 |
   | C `(void)` | 5,982 | 4,792 |
   | Go emitted lines | 80,831 | 80,831 |
   | C lowerer (`lower.ts` + `lower/`) | 6,139 (audit) | 5,620 |
   | Go lowerer (`lower.ts` + `lower/`) | 5,742 (audit) | 5,800 |
   | Shared `src/backend/` (+ `imperative/`) | n/a | 5,325 |

   The Go lowerer did not shrink: its sharing moved into `src/backend/`, and it gained
   dialect wiring. The gain is one implementation of each shared rule, not fewer lines.

Phases 3 and 4 are independent of 5–8 and can land first; phase 2 is independent of all
of them. Phases 5 onward need the baseline from phase 0 and must not run alongside other
changes to `lower.ts`: the other plans that touch it (`c-green-threads-plan`, `owned-box-reuse`,
the rest of `checked-runtime-errors`) should either land first or rebase onto the split.

### Baseline (phase 0)

Measured with `bun scripts/emit-backend-snapshot.ts <output-dir>` on commit `25709066`
(branch `worktree-shared-backend-core`, not `main`). The snapshot covers the accepted corpus
and sample programs (817) plus `examples/guess-my-number.lm`, the file this plan calls
`ok.lm`; it was renamed in `9aaa7546`. The example is emitted through the CLI, so only its
`program.c` / `program.go` count. All 818 emit for both targets, with none skipped.

| Target | Lines | `(void)` |
| --- | ---: | ---: |
| C | 118,766 (117,911 after phase 4) | 5,982 |
| Go | 80,831 | 0 |

The earlier figure of 769 programs predates later corpus additions. The script output is
deterministic: two runs produce identical trees. Targeted lanes were green at baseline:
`test:native ./test/c/names.test.ts` (14 pass) and `test:go ./test/go/types.test.ts` (17 pass).

## Risks

- **Ownership versus dead values.** Go can discard an unused aggregate. C must
  still free its owned parts. The shared demand pass must treat disposal as an
  effect.
- **Restoration closures in C.** Declaration placement keeps cells shared with
  Go closures alive by scope. In C, a lifted closure's context holds pointers to
  those cells. Their lifetime must cover every invocation of the closure.
- **Parallel write-back in C.** Temporaries must preserve the swap and aliasing
  behavior that `go/writeback.ts` tests.
- **Determinism.** Shared naming must keep each target's emitted names stable
  when unrelated declarations are added.
