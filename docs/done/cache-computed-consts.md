# Cache computed constants across compilations

[Task](../tasks/cache-computed-consts.md)

A warm compile should run zero initializers after an unrelated edit. Changing a helper or an
imported constant should run only initializers that can reach the change. The resulting program
and diagnostics must agree with a cold compile.

## Where reuse belongs

- In `src/module-check.ts`, ordinary lowering passes `checked.lowering` to `finalizeConstants`.
  `sessionOf` already supplies the same `UnitIRCache` for lowering and optimization. Its
  `refine` keys describe units **after** folding. Look up values on the original units **before**
  folding and keep refining the rewritten units as today.
- `evaluateConstants` already decodes known entries before entering an initializer. Cache frozen
  `ConstantEntry` data in memory for the session. Each loaded image can still build its own
  aggregate storage. Leave disk formats, emitters and runtime storage alone.
- The CLI bypasses the ordinary command's session setup, but `src/hot/cli-runner.ts` calls
  `checkPlaygroundSource` and `playgroundPromptChecker`. In `web/platform.ts` the default and
  bundled platform paths already use the long-lived `playgroundSession`. The standalone document
  branch drops the resolved session, and prompt preparation hardcodes the playground session for
  platforms. Check those branches separately before changing any host wiring.

## Implementation

### 1. Give the session bounded storage (simple)

- [x] Add a narrow optional constant memo to `LoweringMemo` in `src/cache-types.ts`. Have
  `UnitIRCache` expose the original unit's content key and a string-keyed memo backed by its
  existing capacity and eviction policy. Keep key construction with constant evaluation.
- [x] Test isolation between sessions, eviction and missing content keys in
  `test/unit-cache.test.ts`. Exercise a unit whose source positions moved but content stayed
  the same. Preserve the uncached path for callers without a memo.

### 2. Compute sound keys from unfinished typed IR (complex)

- [x] Index units by canonical definition and collect direct edges once per unit. Audit
  `src/typed-ir/typed-ir.ts` against definition lookups in `src/eval-typed.ts`. Walk the entry,
  every local function and every nested block, including cleanup and handlers. Cover globals
  passed as values, closures, `call.constant`, native and constructor instances, copy instances,
  both lens instances and recursive constructor patterns. Distinguish local value IDs from
  external definitions. Make instruction handling exhaustive so new forms demand review.
- [x] For each constant, collect the root and its full reachable set, continuing through other
  constants. Use a visited set per root so recursive helpers terminate without caching partial
  closures. Sort pairs of definition and content key and encode them structurally. A missing
  unit key or unresolved dependency disables reuse for every root that reaches it. Account
  for built-ins through their schemes and compiler identity. Leave cycle diagnostics to the
  evaluator since a statically reachable branch may never execute.
- [x] Include the result scheme, quantified variables and bounds. Follow nested type arguments
  and constructor payloads with a recursion guard. Mirror `encodeEntry` in `src/eval-constants.ts`,
  including nominal resource and linear flags and the fallback to constructors in
  `program.imports`. Include relevant type information for reachable constants too. Avoid
  hashing unrelated declarations, source locations or the whole module graph.
- [x] Include effective integer settings and resolved `maxSteps` and `maxValues` defaults.
  Test sensitivity to each input, recursive helpers, higher-order calls, a missing transitive
  key and stability under unrelated edits.

### 3. Reuse hits and preserve evaluation semantics (complex)

- [x] In `src/finalize-constants.ts`, look up eligible roots and pass hits through the existing
  known-value path. Keep explicit `options.known` authoritative for same-check test programs.
  Bypass session lookup and publication for that path so supplied values cannot contaminate
  another compile. Keep evaluating all misses, including unused constants.
- [x] Preserve dependency order in `ConstantPool.entries`. Today `evaluateConstants` prepends
  reused entries in lookup order. A cached parent read before its dependency can reverse
  them, and the dependency may have been evicted. Record direct constant reads in first-read
  order during evaluation, including reads already satisfied in `readConstant`. Store those
  IDs alongside each successful entry. Replay that order when assembling the pool, visiting
  dependencies before parents and emitting each once. Use actual reads for ordering and
  static reachability for invalidation. Test a forward reference, partial eviction and a
  cycle behind an untaken branch against cold pool order.
- [x] Publish fresh entries only after successful evaluation. On failure retain no partial
  writes or diagnostics. Run the existing builder, folding, refinement and verification
  steps on hits and misses alike. Keep the no-constants fast path.
- [x] In `test/computed-consts.test.ts`, observe settled definitions at the evaluator boundary
  with a test hook. Assert exact sets for cold, identical, unrelated, transitive-helper and
  imported-constant edits, with an independent sibling in each fixture. Compare warm results
  with fresh compilations. Repeat a failing edit, repair it, and lower each budget after a
  successful compile to prove cached successes cannot mask errors.

### 4. Verify document reload and prompt reuse (simple)

- [x] Trace document and prompt options through to `lowerCheckedProgram`. Forward the resolved
  session wherever it is dropped, including standalone checks that support caching. Honor an
  explicitly supplied session in prompt preparation. Keep one session across loads and prompts
  and avoid creating a second CLI cache.
- [x] Exercise the CLI checker path in `test/hot-cli.test.ts` or `test/hot-cli-runner.test.ts`
  and the playground in `test/web-hot-session.test.ts`. Load a document, edit unrelated code,
  then change an imported helper and read the new value through the running program or prompt.
  Assert zero initializer runs on the unrelated edit and selective evaluation on the change.
  Include an aggregate so rebuilding image storage cannot be mistaken for running its initializer.

## Verification

Run the targeted files as each phase lands, then typecheck. Use evaluation counts and cold
equivalence as acceptance criteria. Timing alone cannot establish reuse.

```sh
bun test ./test/unit-cache.test.ts ./test/computed-consts.test.ts
bun test ./test/hot-cli.test.ts ./test/hot-cli-runner.test.ts ./test/web-hot-session.test.ts
bun run typecheck
```
