# Layout facts, and breaking up the backend lowerers

Status: complete
Date: 2026-12-23
Source: [architecture review](../spikes/architecture-review.md#suggested-order), steps 7 and 8
(findings 8 and 7)

Two changes to the backends, in this order:

- **Step 7.** A layout states what it is, so nothing parses its `key`.
- **Step 8.** `lowerWasm` (2,264 lines), `emitOptimizedTs` (2,543), `lowerC` (1,328) and `lowerGo`
  (1,058) become small top-level functions.

**The emitted code does not change, byte for byte.** That is the main check on every phase, so phase 1
builds the tool for it. Line numbers are for `88d0f1f9`.

## Order with other work

- Step 6 ([shared schemes](shared-published-schemes-plan.md)) works in the frontend. Only phase 3 here
  edits the same files, so land step 6 before phase 3. The other phases do not depend on it.
- [Wasm boxing](../plans/wasm-boxing-and-allocation-plan.md) and phases 5 and 6 of the
  [TS benchmark plan](../plans/ts-benchmark-improvements-plan.md) change emitted code in these files. Do them
  after the phases here for that backend, or finish them first. Do not interleave them.
- Step 9 (one record per native) builds on phases 3 and 6.

## What makes this hard

A mechanical extraction would get these wrong.

**Wasm**

1. **Order is output.** Helpers are named and numbered by first use (`print0`, `dispose3`, `restore1`),
   locals by a count, and function indexes by when each is pushed. Asking for a helper earlier changes
   the binary.
2. **JavaScript argument order is output too.** `b.body.push(A, B, b.words(...))` emits the words
   *before* A and B. That shape caused review finding 1. It survives, harmlessly, in the `string` and
   `bytes` cases of `bridgeRead`. The review says that there were no others.
3. **A callback captures everything known so far.** `callback` packs every entry of `values`, `places`
   and `loans` into an environment, so what is in those maps decides the output.
4. **Arms restore some state.** `case` puts back `places`, `loans` and `placeTypes`, but not `values`,
   `types` or `lensValues`.
5. **`endpoint` invents layouts.** It adds `read:` layouts to the `layouts` map, with the made-up key
   `[null,null,"data"]`. They are never in `program.layouts`.

**TypeScript**

6. **The plan changes while printing.** `armStart` adds to `typedPlaces` and `lensPlaces`, `slot` adds to
   `locals`, and the `let` declarations are printed from `locals` after the body.
7. **A block has two results.** `block` returns text and sometimes also stores a tree in `blockTrees`.
   Callers use the tree if there is one. Whether there is one affects simplification, and so the output.
8. **A block can be rendered twice**, with different completions. View adapters are created on demand
   while rendering, and read afterwards.
9. **`cast` counts.** `castCount` is part of the result, so rendering text and discarding it is visible.

**C and Go**

10. **Building a family emits code.** `wrapperFamily` emits every wrapper when it is called, so the order
    in which families are built is the order of the output.
11. **Mentions are recorded.** Calling `type(id)` or `use(name)` keeps a declaration alive. An extra call
    keeps dead code; a missing one drops live code. `trackTypeUses` and `activeLocals` switch modes.
12. **Boxes have made-up layouts**, whose `key` is not JSON.

## Design decisions

- **`origin` is the fact, and `key` is derived from it.** The verifier rebuilds each key from its origin
  and compares, so an origin cannot be wrong. Keys keep their exact text, since names in C and Go output
  contain a hash of them.
- **`Builder.emit` takes one instruction.** Its argument is then always built before it is appended, so
  fact 2 cannot recur. The review suggested a rule about `push`; this needs no rule.
- **State is a few named objects, and behaviour is top-level functions.** Functions import each other, so a
  file's imports show what it depends on. The alternative, one context with a member per function, is what
  C and Go have now, and is what finding 7 criticises.
- **No import cycles.** `test/import-rules.test.ts` forbids them at run time. Instructions contain blocks,
  so lowering a block is the one operation passed in as a function.
- **In TypeScript, decide first, then print.** What can be known before printing goes in a read-only plan.
  What is discovered while printing goes in a separate, visibly mutable state object (fact 6).
- **No unifying of C and Go.** They get the same file and object names, which makes a later comparison of
  `matches.ts` easier.
- **No new permanent size test.** The limit below is checked when each part is done.

Not included: `verifyTypedProgram`, `runTypedProgram`, `lowerTypedUnit` and `analyze`; any change to
emitted code; the opaque type key that `nominalBaseName` parses in `backend/boundary-reference.ts`, which
is not a layout key.

## Rules for every phase

- One commit per phase, or one per numbered part where a phase has them. Each passes
  `bun run typecheck`, `bun run format:check`, `bun test ./test/import-rules.test.ts` and the comparison.
- No snapshot, golden file or expected message changes. If one does, the phase has a mistake.
- Move code with its comments. Drop the "Moved verbatim out of" notes. Leave no wrapper or re-export behind.
- If existing behaviour looks wrong, record it here and keep it. Fixes are separate commits.
- Run the tests listed for the phase, not the full suite.

## Part A: the gate

### Phase 1: compare emitted code for all four targets (simple) — complete

`scripts/emit-backend-snapshot.ts` already writes C and Go for 814 programs. It takes 41 s in one process.

- Add `ts` and `wasm`. For Wasm, write the text from `printWasm` and a hash of the binary. For TypeScript,
  write `castCount` too.
- Cover the options that select other code:

  | Target | Variants |
  | --- | --- |
  | Wasm | plain, `singleValue`, `exitCode`, `dispatch`, platform boundary |
  | TypeScript | plain, `debug`, `javascript`, exact integers, optimization off, `suspending`, `hot`, library exports, reference interface |
  | C | plain, `optimize`, `dispatch`, exports, platform boundary |
  | Go | plain, platform boundary |

  Run the plain variant on every program. For the others, a fixed sample of about 100 is enough, as long as
  it includes lenses, `try`, closures, unions, vectors and tasks. Boundary variants use the applications in
  `examples/platforms/`, prepared in process instead of through the CLI.
- Write each rejection to the manifest with its message. Today rejections are only counted, so a changed
  diagnostic would be missed.
- Add `--target` and `--shard i/n`. The full set should take about a minute over four processes.
- Compare with `diff -r` against a snapshot from the starting commit. Check that the tool works: two runs of
  one commit must match, and swapping two emitted instructions must show up.
- Record how long each target takes to lower, for the speed check at the end.

## Part B: step 7

### Phase 2: say what a layout is (simple) — complete

```ts
export type LayoutOrigin =
    | { kind: 'data'; type: SemanticType }
    | { kind: 'aggregate'; items: string[] }
    | { kind: 'lens'; shape: string }
    | { kind: 'environment'; captures: string[] }
    | { kind: 'callable'; abis: string[] }
    /** Made up by a backend while lowering. Never in a `ConcreteProgram`. */
    | { kind: 'synthetic' };
```

- Add `origin` to `ConcreteLayout`. `ConcreteLayoutTable.record` takes an origin in place of `keyParts`, and
  derives the key from it. A `data` key also contains the schema key, which the table already computes.
- In `verify-concrete.ts`, replace `JSON.parse(l.key)` with rebuilding the key from the origin. Compare data
  types by `typeKey`, since two types with one key can differ in details that the key leaves out. Refuse
  `synthetic`.
- Change every consumer:

  | Consumer | Reads instead |
  | --- | --- |
  | `lensLayout` in `wasm/lower.ts:290`, and `wasm/layout.ts:14` | `origin.kind === 'lens'` |
  | `constructorArity` in `layout-definitions.ts:67` | takes the union's name |
  | `layoutReportingDescriptor` in `reporting.ts:35` | takes a layout; uses `reportingDescriptor` on its type |
  | `semantic` and `layoutNames` in `backend/type-names.ts` | walk the `SemanticType` |
  | `handle` in `c/lower.ts:1179` | walks the `SemanticType` |
  | the hint in `print-concrete.ts:147` (not in the review) | `origin`, and the `try` around it goes |

- The boxes in the C and Go `layout` functions become `synthetic`. The `read:` layouts in Wasm become
  `aggregate`, which is what they are.
- Document `key` as opaque: compare it or hash it, but do not parse it.

Tests: `concrete-ir`, `print-concrete`, `backend-reachable` (its hand-made layouts need an origin),
`c/names`, `c/types`, `go/types`, `opaque-output`, `verification`. Add one that the verifier refuses a layout
whose origin does not match its key.

### Phase 3: one place for definition names (simple) — complete

Do this after step 6 lands.

- Add `src/definition-names.ts` with `nativeDefinition(name)`, `nativeName(id)`, which is `undefined` for
  anything else, `constructorDefinition(type, tag)` and `isConstructor(id)`.
- Replace the tests, slices and templates on `native/` and `constructor/`: about 100 lines in 42 files. Find
  them with `grep -rnE "['\"\`](native|constructor)/" src`.
- `importName` stays only where a caller really accepts either form. Otherwise it goes.
- Beware of operators: `/` is `native//`, so never split on the last slash of a native.

Tests: `runtime-imports`, `constant-keys`, `native-errors`, `throw-provenance`, `union-execution`,
`specialize`, `typed-ir`.

## Part C: `lowerWasm`

Target layout, in `src/backends/wasm/lower/`:

| File | Holds |
| --- | --- |
| `builder.ts` | `Builder` |
| `module.ts` | `WasmLowering`: the program and module, name and layout lookups, tags, function table, static data |
| `values.ts` | the printer, copy, equality, display and disposer made for each layout |
| `natives.ts` | native operations |
| `wire.ts` | bridge sizes, writers and readers, and the host wrapper |
| `state.ts` | `FunctionState`, what is known at a point of one function, with slots, cleanup and deferred restores |
| `patterns.ts` | `bind`, `condition`, `focus`, `endpoint` |
| `instructions.ts`, `calls.ts`, `branches.ts` | one function per instruction |
| `functions.ts`, `entries.ts` | code and wrappers; `main`, entry thunks, `reset` and constants |

### Phase 4: the builder and shared state (simple) — complete

- Make `Builder.body` private. Add `emit(one)`, `trap(code)` and `into(() => ...)`, which returns what was
  emitted inside it. `into` replaces the 28 places that swap `b.body` by hand, and most `new Builder(fn, [])`.
- Where a `push` mixed finished instructions with a call that emits, name the emitted value first. That keeps
  today's order (fact 2).
- Add `loop` helpers for the repeated block-and-loop shape in `each`, `eachCons`, the list printer and the
  list disposer. Keep the label names, which the snapshot text contains.
- Add `WasmLowering`. Move `values.ts` out.

### Phase 5: the bridge and the entries (simple) — complete

- Move `wire.ts` out, with one function per wire kind for size, write and read. The memo per wire type stays.
- Move `entries.ts` out, with `main`, the entry thunks, `reset` and constants as separate functions.
- `lowerWasm` becomes: check options, start a module, lower code, lower wrappers, add entries, finish.

### Phase 6: natives as a table (simple) — complete

- Replace the 352-line `native` with a record from native name to a function of `NativeCall`, which holds the
  builder, arguments, layouts, scalar reads, `box` and `checked`. Group arithmetic, comparison, bit, rounding
  and conversion operations in functions that several entries share.
- `checked` picks an error's payload from its name. Have each native pass its own payload instead.
- Keep the message for an unknown native. A test checks that the table's names match the Wasm imports in
  `runtime-imports.ts`. Step 9 can then derive one from the other.

### Phase 7: one function per instruction (complex) — complete

- `lowerInstruction` is a switch that calls one function for each `op` and ends in `satisfies never`. Move
  `invoke` and `native` to `calls.ts`, and `case`, `case-focus`, `try` and `throw` to `branches.ts`.
- `FunctionState` replaces `Context`. Give it `withHandler(label, run)` and `withArms(run)`, so that what is
  saved and restored is written down once, including what is deliberately not restored (fact 4).
- `calls.ts` gets named steps: tail jump, callee and environment, call, failure edge, finishing adapters.
- Look up loans, wrappers and callables in maps made once, instead of searching the program each time.

This phase is complex because of facts 1 to 4.

Tests for phases 4 to 7: `test/wasm/` except the corpus. Run `wasm/corpus` and the Wasm part of
`test:random` at the end of phase 7.

## Part D: `emitOptimizedTs`

Target layout, in `src/backends/ts/lower/`:

| File | Holds |
| --- | --- |
| `module.ts` | what is reachable, names, numeric dictionaries, and the options that every step reads |
| `exports.ts` | the export checks and public wrappers |
| `hosted.ts` | hosted-call shims |
| `assemble.ts` | constants, entry, registration, imports, and the final text for each kind of module |
| `plan.ts` | `planFunction` |
| `function.ts` | `FunctionState`, the parameters, and the text around a body |
| `places.ts` | slots, paths, symbolic views and cleanup |
| `patterns.ts` | binding and testing a pattern, and the two trees of a focus view |
| `block.ts` | `BlockState`, how control leaves a block, and what a block or an instruction comes to |
| `instructions.ts`, `lenses.ts`, `calls.ts`, `branches.ts` | one function per instruction |

### Phase 8: everything outside a function body (simple) — complete

- Move out `module.ts`, `exports.ts`, `hosted.ts` and `assemble.ts`. `emitOptimizedTs` becomes: prepare,
  lower definitions, lower exports, assemble.
- Split each export into `checkExport`, which only throws, and `exportWrapper`, which only prints. The order of
  the checks decides which message a user sees, so keep it.
- `assemble.ts` has one function each for a program, a library, the reference interface and a hot module.

### Phase 9: decide before printing (complex) — complete

- `planFunction(module, unit, fn, definition)` returns a read-only `FunctionPlan`. It holds today's
  `functionPlan`, and what `functionCode` works out before printing: the fast reader, terminal moves, direct
  parameters, direct globals, direct swaps, used values and focused values.
- `FunctionState` holds what printing changes: `recipes`, `symbolicPlaces`, `symbolicValues`, `locals`,
  `lensPlaces`, `placeTypes`, `typedPlaces` and `values`. The plan gives the starting contents of
  `typedPlaces` and `lensPlaces`, which the state copies (fact 6).
- Remove `storage.releaseDirectPlaces` from `cells` inside the plan. Today that happens to a finished plan.
- Test `planFunction` directly on small programs: a self tail call with a borrowed argument, an owned lens, a
  fast reader, and the same function with `debug`.

### Phase 10: one function per instruction (complex) — complete

1. `block` returns `Rendered`, a list of statements, in place of text plus `blockTrees`. Where there is no
   tree today, it returns one `opaque` statement with the same text, so simplification sees what it does now
   (fact 7). Do not turn those into trees here.
2. Each instruction function returns an `Outcome`: `value` with an expression, `done` if it emitted what it
   needed, or `finished` if it ended the block. These are today's `break`, `continue` and `return code()`.
   One function then handles descriptors, recipes and locals for `value`.
3. Split `call` into argument preparation, invocation, completion and the failure edge. Tail-position forms
   (`inject`, `try`, `scope`, `case` and the self call) go in functions of their own.

Tests for phases 8 to 10: `test/ts/`, `emit-cache`, `hot-ts`, `boundary/ts-*`, `web-hot-session`. Run the
TypeScript part of `test:random` at the end of phase 10.

## Part E: the C and Go contexts

`LowerContext` has 73 members in C and 72 in Go. `FunctionContext` has about 75 more in each. Few families use
most of them: `print` uses 13. Four objects replace `LowerContext`:

| Object | Holds |
| --- | --- |
| `names` | package names, function names, `spelling`, type names, and the recording of mentions |
| `layouts` | `layout`, `variant`, `onlyCase`, `element`, `tagOf`, `sumParts`, `endpoint`, `unit` |
| `code` | building expressions: `cc` or `go`, `dot`, `star`, `field`, `payload`, `zero`, and the active locals |
| `registry` | declarations, helper functions, auxiliary types, counters, and the memo for generated helpers |

What families provide to each other (`drop`, `duplicate`, `read`, `equalValues`, ...) becomes imported
functions, in place of forwarding arrows. I checked the destructured members for cycles:

- **Outside function bodies there is one cycle**, `ownership` with `vectors`. It exists only because
  `vectorHelper`, a memo, lives in `vectors`. Moving `vectorHelper`, `unionHelper` and `pairHelper` to
  `registry` removes it.
- **Inside function bodies**, calls and matches need each other in C only for `leave`, which unwinds an
  error. In Go, constructs also share `phi`, `snapshot`, `defer` and `copyRead` with other families. With these
  and `literal` in a file of their own, only `block` is recursive.

### Phase 11: C outside function bodies (complex) — complete

- Add the four objects, and one function for each kind of declaration that `lowerC` writes before the code.
- Turn `storage`, `unions`, `ownership`, `vectors`, `equality`, `print`, `natives` and `wrappers` into
  top-level functions. `c/boundary-marshal.ts` takes the same context, so change it too.
- What a family does when built becomes a named step that `lowerC` calls in the same order: dispose wrappers,
  then native and host wrappers, then result adapters (fact 10).
- Move `libraryExports` (175 lines) to `lower/exports.ts`.

This phase is complex because of facts 10 and 11.

### Phase 12: C function bodies (complex) — complete

- `FunctionState` keeps the data in `FunctionContext`: values, lenses, places, locals, loans, handlers and so
  on. Its functions become imports, and `block` is passed in.
- Move the 414-line function body lowering out of `lowerC`, as parameters, captures, body and return.
- Split `lowerBranch` (352), `adapt` (195), `lowerCall` (172), `lowerConstruct` (265) and the native wrapper
  loop (445) by instruction or by step.

### Phase 13: Go (complex) — complete

The same as phases 11 and 12, as two commits, using the C file and object names. Also split `simpleNative`
(484 lines) and `lowerCall` (401). Go keeps `conversions.ts`, and what C has no need for, such as `pkg` and
`hostImports`, goes in `registry`.

Tests for phases 11 to 13: `test/c/` or `test/go/`, `backend-reachable`, `backend-lens-storage`,
`captured-cleanup`, and `boundary/emit-golden`. At the end of each language, run its corpus lane with
`test:native` or `test:go`.

## Phase 14: finish (simple) — complete

- Run the whole comparison against the starting commit once more. Then compare the lowering times from phase 1:
  they should be no slower, beyond the noise between two runs of one commit.
- Update `docs/architecture.md` with the new directories, and the compiler map in `CLAUDE.md` if it changes.
- Mark steps 7 and 8 done in the architecture review, and move this plan to `docs/done/`.

## Done when

- No code parses a layout's `key`, and prefixes such as `native/` are spelled only in `definition-names.ts`.
- `lowerWasm`, `emitOptimizedTs`, `lowerC` and `lowerGo` are under 80 lines, and no function in the `lower/`
  directories is over 150. A flat switch or table may be longer.
- `LowerContext`, `FunctionContext` and their forwarding arrows are gone.
- The comparison finds no difference in any target or variant.

## Result

- The four entry functions are now `lowerWasm` 8 lines, `emitOptimizedTs` 9, `lowerC` 38 and `lowerGo` 23.
  The largest function in any `lower/` directory is `prepareModule` at 131 lines.
- The comparison against main (5b0a64e5) finds no difference in any target or variant.
- Lowering times over three alternating runs are the same within noise: C 1.27 s before and 1.29 s after,
  Go 1.64 s and 1.61 s, TypeScript 0.55 s and 0.54 s, Wasm 1.45 s and 1.44 s (one fifth of the programs).

## Found on the way

- The Wasm `read:` layouts from `endpoint` take origin `aggregate`, as the plan says, but keep their made-up
  key `[null,null,"data"]`, because keys keep their text. They are not in `program.layouts`, so the verifier
  never checks the pair. Giving them a key derived from the origin needs the target identity in the Wasm
  lowering; left for later.
- `layoutReportingDescriptor` used to throw on a `read:` layout (`JSON.parse` of the missing type). It now
  returns no descriptor. Nothing is known to reach that path.
- `test/backend-lens-storage.test.ts` and `test/boundary/union-plan.test.ts` cast hand-made layouts to
  `ConcreteLayout` without an origin. They type-check and do not read the origin, so they were left alone.
- `random` is in the native table, but no runtime import has that name, so `requireImport` refuses it
  before the table is read. Its branch cannot run. `test/wasm/natives.test.ts` lists it as the one known
  difference between the table and the Wasm imports. Removing it is a separate change.
- The old `cmp` and `bit` lookups read plain object literals, so a name such as `constructor` would have
  matched `Object.prototype`. The table is a `Map`. `requireImport` refuses such names first, so nothing
  reaches the difference.
- `getInput` on a Wasm target without the `stdin` feature is refused by `requireImport`, not by the table.
- The `String concatenation` and string negation refusals cannot be reached from source, because the
  checker rejects `+` and `-` on strings first. They stay.
- `values`, the type of each value in a TypeScript body, is in `FunctionPlan`, not in `FunctionState` as
  phase 9 lists it. Printing only set each entry again to the type it already had, since the verifier
  requires every value identity to be unique in its unit. The plan also gives the starting contents of
  `placeTypes`, next to those of `typedPlaces` and `lensPlaces`.
- Planning needs no names: a fast reader is planned as its parameters, field and types, and printed later.
  So `planFunction` neither chooses a name nor counts a cast, and everything phase 9 lists as a planning
  decision could be one.
- `planFunction` collects the functionally backed focuses of the whole module again for each function, as
  before. Collecting them once in `prepareModule` would give the same text.
- `slot` in the TypeScript lowering had a branch for a stored lens after both cases of a stored lens had
  returned. It could not run and was dropped.
- A scope in the last position of a TypeScript closure is lowered as `return`, where every other form
  passes on the closure's `delegate`. So an array or tuple is not moved into its use inside such a scope,
  though it would be outside one. Kept, in `returnScope`.
- Printing an action counts a cast in `debug`, so the cleanup of a block is printed once for each of the
  two texts that hold it (`crossing`). A native call is also built twice, as a tree and as text. Building
  either once would lower `castCount`.
- The C lowerer has branches for `waitKey`, `random`, `readBytes`, `writeFile` and `writeBytes`, but no
  runtime import has those names, so `requireImport` refuses them first. The branches moved unchanged.
- In C, the `share` helper of a closure and `char_list` start with `body.pop()` on an empty body, which does
  nothing. The `share` and `drop` helpers of a union spell their second arm `if` and later ones `else if`.
  Both were kept.
- In C, one `Storage` served every function, so a join also compared the cells of all earlier functions. It
  now belongs to the function (`FunctionState.storage`). Those cells never differed, so the output is the
  same.
- In C, whether a forwarded lens can be returned as it is gets tried even where the body always throws,
  and the answer is then not used. The trial can record mentions, so it stays (`lowerBody`).
- The TypeScript lowering (`requiredDictionaries` in `lower/module.ts`, and `scalars.ts`) takes the name of
  every global and native by cutting off its first seven characters, without testing it, and then asks
  `needsNumeric`, which also tests for the prefix `bit`. So a user global whose text from index 7 starts with
  `bit`, such as `abcdef/bitfoo`, gets numeric dictionaries. Kept with `withoutNativePrefix`, which keeps the
  cut; a change of output, so for a later step.
- `importName` accepts a bare name as well as a native, because the helper specs in `runtime-spec.ts` name
  their natives bare (`native: '=='`). So `requireImport` also accepts a bare definition that matches a
  registered name. Kept.
- A Go platform application that interpolates a `Float`, or a `String` inside a tuple, does not build
  (`undefined: formatNumber`, `undefined: quoteDisplay`). Only test programs add the string runtime
  (`goStringRuntime` in `lowerGo`), and `boundaryProgram` does not. Fixing it changes emitted code, so it
  is a separate change.
- The Go lowerer has branches for `listen`, `accept`, `recv`, `send`, `closeHandle`, `readBytes`,
  `writeBytes`, `writeFile`, `random` and `waitKey`, both checked and unchecked. No runtime import has those
  names, so `requireImport` refuses them first. The branches moved unchanged. The unchecked `[]`, `slice` and
  `swapElements` in `lens-natives.ts` cannot be reached either, since those natives always have an error ABI.
- In Go, `raised0_value, raised0_error, raised0_failed := call` picks its first name when it is printed, not
  when it is built: `placeLocals` rebinds each checked call after the locals are placed, and then spells
  every expression again. A formatter that captures the choice looks right and passes the gate, but keeps
  unused results.
- In Go, one `Storage` served every function and wrapper, as in C. It now belongs to the function.
