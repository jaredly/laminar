# Plan: stop using JSON.stringify for analysis, and parse long blocks

Two compile-time failures turned up while looking into slow byte-list literals:

1. Compiler passes use `JSON.stringify` to build keys, compare values and search IR. Some
   of these grow exponentially or quadratically.
2. A block of more than 378 `let` statements does not parse.

## What was measured

Timings are from one macOS machine with `emit --no-cache`, and `LAMINAR_VERIFY_IR=1` where
noted. Bun tests set that variable.

### Nested type keys grow exponentially

`typeKey` (`src/typed-ir/typed-ir.ts`) passes the results of its recursive calls back
through `JSON.stringify`, so each level escapes the escapes below it. Keys grow about 4x
per level of type nesting.

For `let r = {a: {a: … 1}}`, then `dup(~r)`, then printing the innermost field:

| Depth | TypeScript | Wasm |
| --- | --- | --- |
| 16 | 0.18s | 1.0s |
| 20 | 0.47s | "Out of memory" compiler error |
| 22 | 1.4s | "Out of memory" |
| 24 | 6.3s | "Out of memory" |

Tracing `JSON.stringify` showed the growth in `typeKey`, and on Wasm also in `wrapper` in
`src/concrete-ir/lower-concrete.ts`. The out-of-memory allocation itself was not traced.

The same nesting pattern is in `tyKey` (`src/frontend/infer/effects.ts`; growth confirmed
on an isolated copy, not from a program) and in the shape keys of
`src/backends/wasm/lower/values.ts` (read, not measured).

### `escapes` is quadratic

`escapes` (`src/specialize/callable-escape.ts`) serializes the whole function body for
each callable value in it. A 400-element `U8` vector literal makes about 4,000 such calls
on about 2 MB of text each.

A trial that serialized each body once (not the design below) gave identical Wasm output
for the literal programs:

| Program, Wasm, IR verification on | Before | Trial |
| --- | --- | --- |
| 400-element `U8` vector | 9.7s | 0.87s |
| 200 small functions | 6.9s | 2.0s |
| 200 `let` lines | 5.2s | 1.4s |
| 200 closures | 7.4s | 1.9s |

### Long blocks hit nesting limits

The grammar parses a block as nested statements: each `let` takes the rest of the block as
its `body` (`BraceBlock` in `src/frontend/laminar.cst`). Parser depth therefore grows by
about 2 per statement.

| Limit | Largest block of `let` lines | Failure |
| --- | --- | --- |
| `maxDepth: 768` (`src/parse.ts`) | 378 | `parse-limit`, "stopped at its work limit" |
| depth 1000 (`parser-generator/grammar-lexer.ts`) | 494 | uncaught `Error`, "The grammar recursed too deeply" |

The step budget is not the cause: steps are linear at about 292 per statement, and raising
`maxSteps` changes nothing. A 350-line block compiled through TS, Wasm, native and Go
emission and ran on the reference evaluator. Larger blocks have not reached the later
passes, which may have recursion limits of their own.

## Design decisions

- **Keys are built by one small encoder, not by JSON.** Add a module such as `src/keys.ts`
  that composes a tag, atoms and child keys. Atoms are length-prefixed and child keys are
  self-delimiting, so nothing is escaped again and key length is linear in the value's size.
- **No interned numeric ids.** Ids would depend on visit order, and these keys feed
  fingerprints, hashed names and caches that must agree between runs.
- **Key text is not a compatibility contract.** Sort orders and hashed concrete names may
  change. Update snapshots; do not preserve the old encoding. A lowering pass and its
  verifier must use the same encoder.
- **Comparisons use structural equality.** One helper that ignores object key order and
  treats an `undefined` property as absent. Check each call site for reliance on order
  before switching it.
- **Paths are not round-tripped through strings.** Where code stringifies a path and later
  `JSON.parse`s it (`places.ts`, `verify-ir.ts`), store the path beside the key.
- **Serialization stays.** Cache files and content hashes, emitted source, host protocols
  and error messages may keep using `JSON.stringify`.
- **Fix block parsing in the grammar, not by raising limits.** Parse a block's statements
  as a flat list and fold them into the nested AST in the grammar action, so parser depth
  no longer depends on the number of statements. The AST stays as it is.

## Phases

Phases 1–4 fix the failures and come first. Phases 5–7 are cleanup. Phase 8 records a follow-up
found while testing Phase 4.

### Phase 1: key encoder and type keys (complex) [done]

- Add the encoder, with tests that distinct inputs give distinct keys.
- Move `typeKey`, `flowKey`, `positionKey`, `tyKey`, `representationKey`, `memberKey`, the
  `thin`/`backing` shape ids in `src/representations/representations.ts`, and the keys in
  `lower-concrete.ts` and `verify-concrete.ts` onto it.
- Test that key length is linear in nesting depth, and that the depth-24 record program
  emits on TS. If Wasm still fails after this phase, leave its test to phase 2.

### Phase 2: Wasm shape keys (simple) [done]

- Move the print, clone and other shape keys in `src/backends/wasm/lower/values.ts` onto
  the encoder.
- Test that the depth-24 record program emits and runs on Wasm. If it still runs out of
  memory, trace the allocation before changing more.

### Phase 3: `escapes` (simple) [done]

- Replace the text search with one IR walk per function body that collects every value
  used other than as the callee of a call. Cover nested blocks and block results.
- Use it from both `infer-representations.ts` and `verify-representations.ts`. Compute the
  set once per body, outside the per-instruction loop.
- Test each way a callable can escape, and compare emitted output before and after on the
  corpus programs.

### Phase 4: long blocks (complex) [done]

- Change `BraceBlock` and any other statement-sequence rules as described above, then run
  `bun run laminar-parser` and check in both generated files. Changes under
  `parser-generator/` may also need `bun run self` and `bun run irp`.
- Keep source locations on the folded nodes, and check the formatter, highlighter and
  syntax-error tests.
- Add a test with 2,000 statements that goes through checking, the reference evaluator and
  each backend. If a later pass overflows the stack, fix it in this phase or record it here
  as a new phase.
- Make any remaining depth limit a diagnostic, never an uncaught `Error`, and say
  "nesting" rather than "work" when depth is what ran out.

### Phase 5: comparisons (simple) [done]

- Replace `JSON.stringify(a) === JSON.stringify(b)` and `!==` with the helper. Most are in
  `verify-ir.ts`; also `lens-joins.ts`, `optimized-ir/errors.ts`, `optimized-ir/focus.ts`,
  `verify-elaboration.ts`, `elaborated.ts`, `effects.ts`, `dev/swap-key.ts` and
  `module-check/metadata.ts`.

### Phase 6: remaining analysis keys (simple) [done]

- Sweep `rg -n 'JSON\.stringify' src` for keys used in maps, sets and sorting: path keys,
  dedup keys and composite ids.
- `places.ts` path keys and the contract sort inside the per-member loop in
  `verify-concrete.ts` also showed quadratic growth, though they cost only milliseconds.

### Phase 7: guard (simple) [done]

- Add a test that fails when `JSON.stringify` appears in compiler analysis code outside an
  explicit allowlist of serialization files.

### Phase 8: long block expressions in generated TypeScript (complex) [done]

A block of 2,000 `let` statements works through parsing, checking, the reference evaluator and every
backend when the block is a function body, but fails on the TypeScript backend when the block is an
expression in a call argument (for example the `try {CorpusReturned({ ... })}` wrapper the backend
tests put around an entry expression):

- The TypeScript emitter lowers the block expression with one nested lexical `{ ... }` scope per
  binding. The unformatted output is 56 MB with up to 8,004 spaces of indentation; after `oxfmt`
  the runner is 64 MB. Node 24.13.1's built-in type stripping then overflows its stack parsing the
  imported module (`ERR_INTERNAL_ASSERTION: Maximum call stack size exceeded` at
  `parseTypeScript` in `node:internal/modules/typescript`). A bare block or a block passed to a
  call has the same shape; a block as the function body or as a direct `try` body generates flat
  code (330 kB for 2,000 `let` lines) and runs.
- Phase 4 tested 2,000 statements as a function body, which reaches every backend. Fix the
  TypeScript lowering/emission so a long block expression does not create one nested lexical scope
  per binding (or flatten such scopes), and add a 2,000-statement block-expression case (as a call
  argument) to `test/long-block.test.ts`.

The Go lowering slowdown on the same program was also found and fixed in Phase 4: `fact` in
`src/backend/imperative/locals.ts` copied its seen set at every link of a constant chain, making
strictly nested bindings cubic (2,000 statements took about 180 s). A mutable fold-path set brings
Go compilation of the test program to about 7 s.

## Verification

Run targeted tests per phase, for example `test/concrete-ir.test.ts`,
`test/parser-recovery.test.ts`, `test/production-partition.test.ts` and the corpus with the
backends the phase touches. Do not run the full suite. Finish each phase with
`bun run typecheck` and `bun run format:check`.
