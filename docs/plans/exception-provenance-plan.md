# Plan: exception provenance

Status: proposed, 2026-12-03. Targets the "Inferred types" inspector introduced on
`worktree-toplevel-types-panel` (commit 22e4e28). The work for this plan lives on
`exception-provenance`, branched from that commit.

## Objective

The playground's **Inferred types** tab lists each top-level item's inferred type and,
for a closed error row, abbreviates it to `[N Exceptions]`. Expanding the abbreviation
lists the cases (`Panic(String)`, `Boom`, …). Today that is where the information stops.

Make each listed exception expandable in turn, showing where it can leave the definition:

- the exact source lines of `throw` expressions in the item's own body;
- the call sites of builtins and imported functions whose declared throws row produces
  the case (for example `line 7: calls builtin panic`);
- the call sites of other definitions, identified by the name written at the call;
- rethrow sites for errors a `try` does not catch, with the original throw site when the
  `try` body knows it.

Clicking a site jumps the editor to that offset, exactly as clicking an item does today.

This is compile-time provenance, not a runtime stack trace. It answers "why does this
definition's type say it can throw X?" for the source being inspected.

## What exists today

The single-file check path is:

```text
analyze()                                  src/frontend.ts:726
  └─ Checker.checkGroup()                  src/frontend/check.ts:558
       └─ Inferencer.inferGroup()          src/frontend/infer.ts:1838
            └─ Inferencer.checkBody()      src/frontend/infer.ts:2109
                 └─ lambda() for the root    src/frontend/infer.ts:~4850
  └─ returns { elaborations, tests, imports, nominalTypes, interface, names }

checkSourceWithItems()                     src/frontend.ts:303
  └─ topLevelItems(elaborations, iface)    src/frontend.ts:326
       └─ abbreviateThrows(scheme)         src/frontend.ts:380
```

Relevant existing machinery:

- **`Sink`** (`src/throws.ts:9`) collects what a body throws. Its `origins:
  Map<string, number>` records only the *first* location each case arose, and only for
  diagnostics (`requireNoThrows`, `requireCleanupThrows`, …). It cannot say "Boom is
  thrown at lines 1 and 5", and it does not distinguish a direct `throw` from a call.
- **`ownErrors`** (`src/frontend/infer.ts:962`) is set for the root body at
  `src/frontend/infer.ts:5106` from `thrown.origins`. It is used only for diagnostics
  involving recursion (`loopedBy`). It never leaves the inferencer.
- **`throwPoint`** (`src/frontend/infer.ts:1312`) sounds related but is not provenance:
  it records unwind/cleanup state for lenses at a throw. Do not extend it for this.
- **Calldefinition identities** are available as `Checker.definitionIds`
  (`src/frontend/check.ts:75`): `native/…` for builtins, `<unit>/definition/<name>` for
  source definitions, and imported identities for modules. The checker already threads
  this map into inference as `ElaborationContext.definitions` (`src/frontend/check.ts:616`),
  though the inferencer currently uses it only to name generic parameters.
- **Builtin throws rows** come from `checkedErrors` / `runtimeErrorRow` in
  `src/runtime-imports.ts:572` and `src/runtime-errors.ts:30`. A call to `panic` already
  has `Scheme.body.throws = record([Panic: …])`, so the case is known at the call.
- **`Inference`** (`src/frontend/infer.ts:290`) is what `publish()` returns per body; it
  already carries the scheme, elaboration and resolved types. `CheckedExpression` extends
  it. This is the natural carrier for per-definition provenance.

The current output, verified on this branch with `inspectSource`, is:

```json
{
  "name": "gamma",
  "kind": "function",
  "type": "() ={[2 Exceptions]}> a",
  "loc": 48,
  "throws": ["Boom", "Zap"],
  "throwsSpan": [5, 19]
}
```

There is no `sites` information.

## What provenance means

Record one **edge**, not a transitive tree, per place a case enters the definition:

| Site kind | Recorded at | Meaning |
| --- | --- | --- |
| `throw` | a `throw e` expression | the case leaves here directly |
| `call` | an application whose callee's row lists the case | the case comes from the callee |
| `rethrow` | a `try` whose uncaught remainder includes the case | a fallback when the body has no better site |

A `call` site carries the callee's source spelling and definition identity. The view
classifies that identity as `builtin`, `imported` or `definition`. This is enough to
satisfy the request: direct throws show exact lines; builtin/imported calls name the
callee and line.

Transitive expansion through a local definition is deliberately *not* flattened into the
caller. Each top-level item carries its own provenance, so a future view can follow a
`definition` call into that item's sites (with cycle protection) without making the
inference engine duplicate information. Cross-file transitive provenance is out of scope.

For example:

```laminar
fn alpha() { throw Boom }        // line 1
fn beta()  { alpha() }           // line 2
fn gamma() { beta(); throw Zap } // line 3
fn usesBuiltin(x) { panic(x) }   // line 4
{0}
```

Opening `gamma`'s `Boom` should show:

```text
line 2  calls `beta` (definition in this file)
line 3  thrown here
```

and `usesBuiltin`'s `Panic(String)`:

```text
line 4  calls builtin `panic`
```

## Data model

Internal, in `src/throws.ts`:

```ts
/** How a case entered a throws row. */
export type ThrowOrigin =
    | { kind: 'throw' }
    | { kind: 'rethrow' }
    | {
          kind: 'call';
          /** The callee as written at the call site, when it has a name. */
          callee?: { name: string; definition?: string };
      };

/** One place a case was seen, before source positions are resolved. */
export type ThrowSite = ThrowOrigin & { loc: number };
```

`Sink` gains:

```ts
export type Sink = {
    row: Ty;
    pending: { from: Ty; loc: number; origin: ThrowOrigin; inherited?: Sink }[];
    origins: Map<string, number>;   // unchanged: first sighting, for diagnostics
    /** Every sighting of every case, deduplicated. */
    sites: Map<string, ThrowSite[]>;
    /** `${case}\0${kind}\0${loc}\0${definition}` keys already in `sites`. */
    siteKeys: Set<string>;
    caught?: true;
};
```

Public, in `src/frontend.ts`:

```ts
/** The kind of place an exception was seen leaving a definition. */
export type ThrowSiteKind = 'throw' | 'call' | 'rethrow';

/** Where a definition provides the callee that produced an exception. */
export type CalleeSource = 'builtin' | 'imported' | 'definition';

export type ThrowSite = {
    kind: ThrowSiteKind;
    /** Offset to pass to `focusAt`. */
    loc: number;
    /** 1-based, from `locate(source, loc)` (`src/diagnostics.ts:23`). */
    line: number;
    column: number;
    /** Present for `kind: 'call'`. */
    callee?: {
        /** The spelling at the call site, e.g. `panic` or `beta`. */
        name: string;
        /** `native/…`, a `<unit>/definition/…` id, or another unit's identity. */
        definition?: string;
        source: CalleeSource;
    };
};

/** One case in a definition's closed throws row. */
export type ThrownCase = {
    /** The row label, e.g. `Panic`. */
    name: string;
    /** The printed single-case type, e.g. `Panic(String)` or `Boom`. */
    type: string;
    /**
     * Every place the case was seen. Empty when the case is only declared in the
     * signature (`f :: () ={Boom}> …`) and the body never throws it.
     */
    sites: ThrowSite[];
};

export type TopLevelItem = {
    // …
    throws?: ThrownCase[];
    throwsSpan?: [number, number];
};
```

`throws` changes from `string[]` to `ThrownCase[]`; the printed case type remains
available as `type`, so the view renders the same text as today.

## Design

### 1. Capture in `Throws` (`src/throws.ts`)

- Add `sites` and `siteKeys` to `Sink`; initialize both in `sink()`.
- Extend `include` and `addCase` with an `origin: ThrowOrigin` argument and an optional
  `inherited?: Sink`:
  - Record before the existing dedupe/unification so a case already in the row still
    gains a new site.
  - Deduplicate on `(case, kind, loc, callee.definition)`. Two calls to the same callee
    at different lines both survive; repeated `settle` passes over the same pending row
    do not.
  - When `inherited` supplies sites for the case, copy those instead of synthesizing a
    site at `loc`. This is how a `try` rethrow points at the original `throw` line.
- Extend `pending` entries with `origin` (and an optional `inherited` sink), and pass them
  through `settle` → `include` so cases that arrive after a callee's row is known are
  still attributed to the call site.
- Extend `Later.include` (`src/throws.ts:31`) to accept the origin, and store it in
  `Group.throwEdges` (`src/frontend/infer.ts:363`).

`origins` keeps its current first-sighting semantics. Do not derive diagnostics from
`sites`; diagnostics must not shift when provenance dedup changes.

### 2. Thread origins at inclusion points (`src/frontend/infer.ts`)

Every `throws.include` call gains an origin:

| Location | Call | Origin |
| --- | --- | --- |
| `throwValue` (~4039) | `include(this.sink, t.row, n.loc, …)` | `{ kind: 'throw' }` |
| `apply` (~6163) | `include(this.sink, thrown, n.loc, …)` | `{ kind: 'call', callee }` |
| `rethrow` (~4252) | `include(into, rest, n.loc, …)` | `{ kind: 'rethrow' }`, with `inherited: thrown` |
| `settleGroupThrows` (~2226, ~2238) | `include(into, …, loc, edge.origin)` | the edge's stored origin |
| `nameCaught` (~2260) | no `addCase` today | optionally a synthetic `rethrow` site at `loc`; otherwise leave it |

For a call, resolve the callee identity once, before `include`:

```ts
const name =
    global ?? (calleeNode.type === 'id' ? calleeNode.text : undefined);
const definition =
    target?.builder.context.id ?? (name && this.options.definitions?.get(name));
const callee = name ? { name, definition } : undefined;
```

`global` is already computed at `src/frontend/infer.ts:6047`; `target` is the mutual-group
member at ~6051. For dot calls, keep the selected member's `definition` from
`MethodTarget` (`src/frontend/methods.ts:8`): extend `InferOptions.methodMember`'s return
type from `{ scheme }` to `MethodTarget`, and have `methodCallee` retain the identity.
`this.options.definitions` is new: pass `this.definitionIds` from `Checker.checkGroup`
(`src/frontend/check.ts:613`) so prior definitions, builtins and imports resolve.

Recursive self-calls (`target === this`) may add a call site for every case the
definition rethrows through recursion. That is truthful, but it can be noisy. Keep the
sites; sort direct throws first in the view so the most useful line leads.

For a `try`, pass the try body's sink as `inherited`. Then an uncaught `Boom` reported
from `try { throw Boom } catch { Other -> () }` points at the original `throw` line
rather than the `try` keyword. If the body sink has no site for the case (for example an
external row), the synthetic `rethrow` site at the `try` is recorded instead.

At the root body (`src/frontend/infer.ts:5106`), retain the sink's sites next to the
existing `ownErrors`:

```ts
if (own) {
    this.ownErrors = thrown.origins;
    this.ownSites = thrown.sites;
}
```

Add `private ownSites: ReadonlyMap<string, ThrowSite[]> = new Map()`, include
`throwSites: this.ownSites` in the `Inference` returned by `publish()`
(`src/frontend/infer.ts:2472`), and add `throwSites` to the `Inference` type
(`src/frontend/infer.ts:290`).

### 3. Carry the sites out of the checker

- Add `private throwSites = new Map<string, ReadonlyMap<string, ThrowSite[]>>()` to
  `Checker`, keyed by elaboration id.
- At the end of `checkGroup` (`src/frontend/check.ts:641`), after building `checked`, do:

  ```ts
  for (const member of checked)
      if (member.throwSites)
          this.throwSites.set(member.elaboration.id, member.throwSites);
  ```

  Do it only after inference succeeds, matching how failed definitions publish nothing.
- Expose a `get throwProvenance()` snapshot, mirroring `checkedInterface`'s defensive
  cloning style but without needing `structuredClone` (the value is plain data).
- Return it from `analyze()` alongside `interface` (`src/frontend.ts:919`).
- `analyzeUnit` spreads the result, so the field flows through unchanged. The module
  graph path may ignore it; items are already empty for a program host.

Do **not** put sites in `Scheme` or `Elaboration`. Schemes are published, imported and
`structuredClone`d across modules; origins are source-local and would be wrong or stale
after import. Elaborations are frozen and lowered into typed IR (`freezeTree`); provenance
is a view concern.

### 4. Build the public summary (`src/frontend.ts`)

`checkSourceWithItems` passes `source` and `throwProvenance` to `topLevelItems`.
`topLevelItems` then:

1. Builds the set of local definition ids from `elaborations.map((e) => e.id)`.
2. Calls `abbreviateThrows`, which now returns the fields' names as well as their
   printed single-case types.
3. For each field, looks up `throwSites.get(elaboration.id)?.get(field.name) ?? []`,
   resolves each site's `line`/`column` with `locate(source, site.loc)`, and classifies a
   callee's `definition`:

   ```ts
   const source = definition?.startsWith('native/')
       ? 'builtin'
       : definition && localIds.has(definition)
         ? 'definition'
         : 'imported'; // also the fallback when no identity is known
   ```

   `constructor/…` identities never appear in throws rows today; if one does, treat it
   as `builtin` rather than `imported`.
4. Sorts sites by `loc` (stable within a kind), and keeps declared-only cases with
   `sites: []`.

`abbreviateThrows` keeps its existing printing and `throwsSpan` logic. Only the shape of
the `throws` return value changes.

`entry` items are unchanged: a top-level expression must not throw, so they have no
throws row.

### 5. View (`web/App.tsx`, `web/editor.css`)

`InferredTypes` currently has one `expanded: string | null` state for the item. Add a
second disclosure level:

- `expandedCase: string | null`, keyed `${itemKey}:${caseName}`.
- Inside the open item, render each `ThrownCase` as a button:
  - label: `thrown.type` (e.g. `Panic(String)`);
  - a muted site count, or a note for `sites.length === 0`
    (`declared in the signature; never thrown here`);
  - `aria-expanded`; click toggles the case, `stopPropagation` so it does not jump the
    editor.
- When a case is open, render its `sites` sorted by line:

  ```text
  line 1  thrown here
  line 4  calls `beta`
  line 7  calls builtin `panic`
  line 9  rethrown here
  ```

  Each row is a button that calls `onJump(site.loc)`.
- Reuse the existing `focusAt` path. `ThrowSite.loc` is a source offset; no new editor
  API is needed.
- CSS: extend the `.type-exceptions` block with `.type-exception`,
  `.type-site-count`, and `.type-throw-sites`; indent the second level and keep the
  existing red error palette. Match the current 12px monospace grid.

Click behavior stays: the item row jumps to the definition; the two badge buttons only
disclose.

## Phases

1. **Core data structure** — `src/throws.ts`: `ThrowOrigin`/`ThrowSite`, `Sink.sites`,
   dedupe, pending origins, `Later.include` origin. Add focused tests for dedupe and for
   a pending row that becomes a record later.
2. **Inference threading** — `src/frontend/infer.ts`: origin at `throw`, calls, `try`
   rethrow, group edges; definition identity on calls; `ownSites` and `Inference.throwSites`.
   Verify with a direct unit/probe script that `alpha`/`beta`/`gamma` shapes are right.
3. **Checker and summary** — `src/frontend/check.ts`, `src/frontend.ts`: per-definition
   map, `analyze` result, `ThrownCase[]` on `TopLevelItem`, line/column and callee
   classification.
4. **View** — `web/App.tsx`, `web/editor.css`: nested disclosure, site labels, jump.
5. **Tests and docs** — update `test/web-inspect.test.ts` and add provenance cases; note
   the design in the plan-adjacent docs if needed.

## Tests

Run targeted tests only, per the project convention (never the full suite):

```sh
bun test test/web-inspect.test.ts test/throws.test.ts test/throws-solver.test.ts
```

Add to `test/web-inspect.test.ts`:

- **Direct throw**: `fn fail() { throw Boom }` → one `throw` site at line 1.
- **Multiple direct throws**: two `throw Boom` statements → two sites, both line-accurate.
- **Local propagation**: `fn f() { throw Boom }\nfn g() { f() }` → `g`'s `Boom` has a
  `call` site naming `f`, tagged `definition`, at line 2.
- **Builtin**: `fn f(x) { panic(x) }` → `Panic(String)` has a `call` site naming `panic`,
  tagged `builtin`, at line 1.
- **Declared-only**: `f :: () ={E}> Int\nfn f() { 1 }` → the case is listed with
  `sites: []`.
- **Uncaught `try`**: a partial `catch` rethrows a case; its site is the original
  `throw` line when the body knows it.
- **Dedup**: a call that gets revisited by `settle` does not duplicate a site.
- **Line numbers**: assert `line`/`column` against `locate`, not raw offsets, so the
  view contract is tested.

Existing assertions that compare `item.throws` to strings will need to read
`item.throws.map((t) => t.type)` instead.

Also run a targeted inference test such as:

```sh
bun test test/infer.test.ts test/typed-ir-throws.test.ts
```

## Edge cases and decisions

- **Open throws rows** (`...r`) are not abbreviated today and get no expander. Keep
  that rule: provenance is only promised for a closed row. No new behavior for generic
  or caller-supplied rows.
- **Cases declared but not thrown** have no sites. The view must not pretend otherwise;
  show them with a muted note.
- **Higher-order parameters**: a call through a parameter is attributed to the call
  expression, with the parameter's spelling as the callee name. It is not traced into
  every argument passed.
- **Mutual recursion and external rows**: pending rows carry their call origin through
  `throwEdges`; the site is the call into the group, not a synthetic group location.
- **Recursive self-calls** may contribute their own call lines. Accepted; the view sorts
  direct throws first.
- **Builtin method calls**: `MethodTarget` already carries the definition id. Retain it
  through `methodCallee`; if a future member resolution has no identity, the fallback
  classification is `imported` and can be tightened later.
- **Performance**: every sink now carries a map of arrays, but only root sinks are read
  and the data is proportional to the number of throw/call edges in a definition. Benchmark
  the playground check if noticeable; if needed, gate collection behind an `analyze`
  option set only when items are requested. Do not gate `origins`, which diagnostics use.
- **Diagnostics are unchanged**: `Sink.origins` and `requireNoThrows` keep their current
  first-sighting behavior, so error messages and `uncaught-error` positions do not move.

## Out of scope

- Runtime stack traces or exception objects that carry provenance.
- Transitive provenance across imported modules. Cross-file calls are identified by
  their import-name and call site; their internal throw lines stay in the defining unit.
- Changing the printed type format or the `[N Exceptions]` abbreviation.
- Provenance for cleanup throws; those are rejected by `requireNoCleanupThrows`.
