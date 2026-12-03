# Plan: exception provenance graph

Status: implemented, 2026-12-03. Targets the "Inferred types" inspector introduced
on `worktree-toplevel-types-panel` (commit 22e4e28). The work for this plan lives on
`exception-provenance`, branched from that commit.

Implementation note: branch-local `throw` expressions inherit the enclosing `if`'s
offset from the parser (for example both `then throw A` and `else throw B` record the
`if` location). Routes are otherwise line-accurate; the offsets come from the same AST
locations diagnostics already use, and this plan does not change the parser.

## Objective

The playground's **Inferred types** tab lists each top-level item's inferred type and,
for a closed error row, abbreviates it to `[N Exceptions]`. Expanding the abbreviation
lists the cases (`Panic(String)`, `Boom`, …). Today that is where the information stops.

Build a **provenance graph in the compiler**, keyed by stable definition identities, so
that following an exception from a definition through the functions it calls down to the
place it is actually thrown is a short recursive walk — not a name-matching exercise in
the view. Then make each listed exception expandable in the inspector, showing:

- the exact source lines of `throw` expressions at the end of each route;
- each call edge along the route, with the callee's stable identity and the line it is
  called on;
- terminal builtin and imported calls, which are where the compiler stops;
- declared-only cases (listed in a signature but never thrown in the body) and recursion
  cycles, without pretending they have a throw site.

Clicking any site jumps the editor to that offset, exactly as clicking an item does today.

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
  diagnostics (`requireNoThrows`, `requireNoCleanupThrows`, …). It cannot say "Boom is
  thrown at lines 1 and 5", and it does not distinguish a direct `throw` from a call.
- **`ownErrors`** (`src/frontend/infer.ts:962`) is set for the root body at
  `src/frontend/infer.ts:5106` from `thrown.origins`. It is used only for diagnostics
  involving recursion (`loopedBy`). It never leaves the inferencer.
- **`throwPoint`** (`src/frontend/infer.ts:1312`) sounds related but is not provenance:
  it records unwind/cleanup state for lenses at a throw. Do not extend it for this.
- **Definition identities** are already stable and available as `Checker.definitionIds`
  (`src/frontend/check.ts:75`): `native/…` for builtins, `<unit>/definition/<name>` for
  source definitions, and imported identities for modules. This is the key that makes
  the graph traversable. `Elaboration.id` (`src/frontend/elaborated.ts:144`) carries the
  same identity for a checked body.
- The checker threads `definitionIds` into inference as `ElaborationContext.definitions`
  (`src/frontend/check.ts:616`), but the inferencer currently uses it only to name
  generic parameters. It is not stored for call-site resolution.
- **Builtin throws rows** come from `checkedErrors` / `runtimeErrorRow` in
  `src/runtime-imports.ts:572` and `src/runtime-errors.ts:30`. A call to `panic` already
  has `Scheme.body.throws = record([Panic: …])`, so the case is known at the call.
- **`Inference`** (`src/frontend/infer.ts:290`) is what `publish()` returns per body; it
  already carries the scheme, elaboration and resolved types. `CheckedExpression` extends
  it. This is the natural carrier for per-definition sightings.
- The web worker passes `Inspection` by `postMessage` (`web/useInspection.ts:21`,
  `web/compiler.worker.ts:5`), so the graph DTO must be structured-clone-safe. Plain
  arrays and objects satisfy that and keep tests readable.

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

## The graph

Model provenance as a graph whose **nodes are `(definition id, case name)`** and whose
**edges are call sites**. A call site stores the callee's stable `DefinitionId`, not just
its spelling, so an edge is a direct pointer into the graph. Names are presentation only.

```text
gamma:Boom ──call beta@line 3──▶ beta:Boom ──call alpha@line 2──▶ alpha:Boom ──throw@line 1
     │
     └──throw Zap@line 3──▶ (leaf)
```

Leaf kinds:

| Leaf | Meaning |
| --- | --- |
| `throw` | the case is thrown directly at this site |
| `rethrow` | a `try` passes it on and the body has no better site |
| `builtin` | the case comes from a builtin's declared throws row (e.g. `native/panic`) |
| `imported` | the case comes from another unit's declaration; its internals are not here |
| `declared` | a definition lists the case in its signature but its body never throws it |
| `cycle` | recursion re-enters a `(definition, case)` already on this route |

Traversal is then a depth-first walk with a visited set; a dozen lines in
`src/throw-provenance.ts`:

```ts
export function throwProvenancePaths(
    graph: ThrowProvenanceGraph,
    definition: DefinitionId,
    caseName: string,
): ProvenancePath[];
```

The view calls that one function. It never compares names or guesses which definition a
call meant.

### Why not store the callee as a name

A name is not enough to traverse for four reasons:

1. The spelling at the call site can be an import alias, a qualified member
   (`Array.slice`), or a local name that shadows another unit's definition.
2. Mutual recursion members are not in the published environment yet when a sibling is
   inferred; only the group's in-flight identity is stable.
3. A route through `f -> g -> f` needs identity-based cycle detection.
4. The graph must survive being built in one pass over all definitions, with callees
   checked after callers. Edges are filled by identity and resolved lazily.

The internal sighting therefore carries `callee.definition: DefinitionId | undefined`;
the public graph resolves it to a tagged `CalleeRef`.

## Data model

### Internal (`src/throws.ts`)

```ts
/** How a case entered a throws row. */
export type ThrowOrigin =
    | { kind: 'throw' }
    | { kind: 'rethrow' }
    | {
          kind: 'call';
          /** The callee as written at the call site, when it has a name. */
          callee?: {
              name: string;
              /** Stable identity: `native/panic`, `<unit>/definition/f`, … */
              definition?: string;
          };
      };

/** One place a case was seen, before source positions are resolved. */
export type ThrowSighting = ThrowOrigin & { loc: number };
```

`Sink` gains:

```ts
export type Sink = {
    row: Ty;
    pending: { from: Ty; loc: number; origin: ThrowOrigin; inherited?: Sink }[];
    origins: Map<string, number>;   // unchanged: first sighting, for diagnostics
    /** Every sighting of every case, deduplicated. */
    sightings: Map<string, ThrowSighting[]>;
    /** `${case}\0${kind}\0${loc}\0${definition}` keys already in `sightings`. */
    sightingKeys: Set<string>;
    caught?: true;
};
```

### Public (`src/throw-provenance.ts`)

```ts
// `DefinitionId` is the existing stable-id type from
// `src/frontend/elaborated.ts:11`; re-export it rather than introducing a
// second definition.
export type { DefinitionId } from './frontend/elaborated.ts';

/** A call edge's target, resolved by identity. */
export type CalleeRef =
    | { kind: 'definition'; id: DefinitionId; name: string }
    | { kind: 'builtin'; id: DefinitionId; name: string }
    | { kind: 'imported'; id: DefinitionId; name: string }
    | { kind: 'unknown'; name?: string };

/** One immediate place a case was seen in a definition. */
export type ThrowSite =
    | { kind: 'throw'; loc: number; line: number; column: number }
    | { kind: 'rethrow'; loc: number; line: number; column: number }
    | { kind: 'call'; loc: number; line: number; column: number; callee: CalleeRef };

/** One case in a definition's throws row. */
export type ThrowCaseProvenance = {
    /** Row label, e.g. `Panic`. */
    name: string;
    /** Every immediate sighting. Empty for a declared-only case. */
    sites: ThrowSite[];
};

/** One graph node. */
export type DefinitionProvenance = {
    id: DefinitionId;
    /** Display name, e.g. `f`. */
    name: string;
    /** Every case in the definition's closed throws row, in printed order. */
    cases: ThrowCaseProvenance[];
};

/** Plain, structured-clone-safe graph. The traversal helper indexes it. */
export type ThrowProvenanceGraph = {
    definitions: DefinitionProvenance[];
};

/** Where a route ends. */
export type ProvenanceEnd =
    | { kind: 'throw'; definition: DefinitionId }
    | { kind: 'rethrow'; definition: DefinitionId }
    | { kind: 'builtin'; id: DefinitionId; name: string }
    | { kind: 'imported'; id: DefinitionId; name: string }
    | { kind: 'declared'; definition: DefinitionId }
    | { kind: 'cycle'; definition: DefinitionId }
    | { kind: 'unknown'; name?: string };

/** One hop on a route: a site and the definition whose body contains it. */
export type ProvenanceStep = {
    /** The definition whose body the site is in. */
    owner: DefinitionId;
    site: ThrowSite;
};

/** One route from the queried definition to a leaf. Steps are root-to-leaf. */
export type ProvenancePath = {
    case: string;
    steps: ProvenanceStep[];
    end: ProvenanceEnd;
};
```

`line`/`column` are 1-based and come from `locate(source, loc)`
(`src/diagnostics.ts:23`). Including them in the compiler artifact keeps the React view
from re-implementing offset math.

### Item summary (`src/frontend.ts`)

```ts
/** One case listed under an item's `[N Exceptions]` abbreviation. */
export type ThrownCase = {
    /** The row label. */
    name: string;
    /** The printed single-case type, e.g. `Panic(String)` or `Boom`. */
    type: string;
};

export type TopLevelItem = {
    // …
    /** Stable identity used to look the item up in the provenance graph. */
    id?: DefinitionId;
    throws?: ThrownCase[];
    throwsSpan?: [number, number];
};
```

`TopLevelItem` keeps the printed case text (the view renders it); it no longer carries
sites. The graph is the single source of truth for routes. `Inspection`
(`web/inspect.ts:20`) gains `throwProvenance: ThrowProvenanceGraph`.

## Design

### 1. Capture sightings in `Throws` (`src/throws.ts`)

- Add `sightings` and `sightingKeys` to `Sink`; initialize both in `sink()`.
- Extend `include` and `addCase` with an `origin: ThrowOrigin` argument and an optional
  `inherited?: Sink`:
  - Record before the existing dedupe/unification so a case already in the row still
    gains a new route.
  - Deduplicate on `(case, kind, loc, callee.definition)`. Two calls to the same callee
    at different lines both survive; repeated `settle` passes over the same pending row
    do not.
  - When `inherited` supplies sightings for the case, copy those instead of synthesizing
    a site at `loc`. This is how a `try` rethrow points at the original `throw` line.
- Extend `pending` entries with `origin` (and an optional `inherited` sink), and pass them
  through `settle` → `include` so cases that arrive after a callee's row is known are
  still attributed to the call site and carry the callee identity.
- Extend `Later.include` (`src/throws.ts:31`) to accept the origin, and store it in
  `Group.throwEdges` (`src/frontend/infer.ts:363`). `Throws.postpone` must hand each
  pending entry's origin to `Later.include` when it defers a mutual-recursion row.

`origins` keeps its current first-sighting semantics. Do not derive diagnostics from
`sightings`; diagnostics must not shift when provenance dedup changes.

### 2. Resolve callee identities in inference (`src/frontend/infer.ts`)

Every `throws.include` call gains an origin:

| Location | Call | Origin |
| --- | --- | --- |
| `throwValue` (~4039) | `include(this.sink, t.row, n.loc, …)` | `{ kind: 'throw' }` |
| `apply` (~6163) | `include(this.sink, thrown, n.loc, …)` | `{ kind: 'call', callee }` |
| `rethrow` (~4252) | `include(into, rest, n.loc, …)` | `{ kind: 'rethrow' }`, with `inherited: thrown` |
| `settleGroupThrows` (~2226, ~2238) | `include(into, …, loc, edge.origin)` | the edge's stored origin |
| `nameCaught` (~2260) | no `addCase` today | optionally a synthetic `rethrow` at `loc`; otherwise leave it |

For a call, resolve the callee once, before `include`:

```ts
const name =
    global ??
    (calleeNode.type === 'id' || calleeNode.type === 'op'
        ? calleeNode.text
        : undefined);
const definition =
    target?.builder.context.id ?? (name && this.options.definitions?.get(name));
const callee = name ? { name, definition } : undefined;
```

- `global` is already computed at `src/frontend/infer.ts:6047`.
- An `op` node names an intrinsic (`/` is `native//`), so operators resolve through the
  same `options.definitions` lookup rather than appearing as anonymous callees.
- `target` is the mutual-group member at ~6051; its `builder.context.id` is the in-flight
  stable identity even before the member publishes.
- Prior local definitions, builtins and imports resolve through
  `this.options.definitions`, a new option copied from `Checker.definitionIds` at
  `src/frontend/check.ts:613`.
- Dot calls: `MethodTarget` (`src/frontend/methods.ts:8`) already carries its
  `definition`. Extend `InferOptions.methodMember`'s return type from `{ scheme }` to
  `MethodTarget` and retain the identity when `methodCallee` builds the qualified id
  (for example in a `WeakMap<object, DefinitionId>` keyed by the created node). Fall
  back to `undefined` only for genuinely anonymous callees.

Recursive self-calls (`target === this`) produce an edge back to the same definition.
That is truthful and the traversal turns it into a `cycle` leaf. Keep the edge; the view
sorts direct throws first so the useful lines lead.

At the root body (`src/frontend/infer.ts:5106`), retain the sink's sightings next to the
existing `ownErrors`:

```ts
if (own) {
    this.ownErrors = thrown.origins;
    this.ownSightings = thrown.sightings;
}
```

Add `private ownSightings: ReadonlyMap<string, ThrowSighting[]> = new Map()`, include
`throwSightings: this.ownSightings` in the `Inference` returned by `publish()`
(`src/frontend/infer.ts:2472`), and add it to the `Inference` type
(`src/frontend/infer.ts:290`).

### 3. Carry sightings out of the checker

- Add `private throwSightings = new Map<DefinitionId, ReadonlyMap<string, ThrowSighting[]>>()`
  to `Checker`, keyed by elaboration id.
- At the end of `checkGroup` (`src/frontend/check.ts:641`), after inference succeeds:

  ```ts
  for (const member of checked)
      if (member.throwSightings)
          this.throwSightings.set(member.elaboration.id, member.throwSightings);
  ```

  A failed definition publishes nothing, matching the existing scheme behavior.
- Expose `get throwSightingsSnapshot()`.
- Return it from `analyze()` alongside `interface` (`src/frontend.ts:919`).
- `analyzeUnit` spreads the result, so the field flows through unchanged. The module
  graph path may ignore it; items are already empty for a program host.

Do **not** put sightings in `Scheme` or `Elaboration`. Schemes are published, imported and
`structuredClone`d across modules; origins are source-local and would be wrong or stale
after import. Elaborations are frozen and lowered into typed IR (`freezeTree`); provenance
is a view artifact.

### 4. Build the graph (`src/throw-provenance.ts`)

`checkSourceWithItems` builds the graph from `analyze`'s sightings, elaborations,
`iface` and `source`:

```ts
export function buildThrowProvenance(input: {
    source: string;
    elaborations: readonly Elaboration[];
    /** `iface.values`; supplies each definition's scheme and closed throws cases. */
    values: CheckedInterface['values'];
    /** Raw sightings from the checker, keyed by elaboration id. */
    sightings: ReadonlyMap<DefinitionId, ReadonlyMap<string, readonly ThrowSighting[]>>;
}): ThrowProvenanceGraph;
```

Steps:

1. Build `local = new Set(elaborations.map((e) => e.id))`.
2. For each named `fn` elaboration, look up `values.get(ast.name)?.scheme`:
   - take the closed throws row (`scheme.body.throws` when it is a `record` without
     `rest`) and keep its fields in printed order; a row with `rest` still contributes its
     known fields, but the inspector does not abbreviate open rows today;
   - for each field name, take
     `sightings.get(elaboration.id)?.get(name) ?? []`, map each sighting to a public
     `ThrowSite`, and sort by `loc`;
   - include the definition even when it has no cases, so traversal into a
     "throws nothing" callee can terminate cleanly.
3. Resolve each call's callee:

   ```ts
   function classify(
       callee: { name: string; definition?: string } | undefined,
       local: ReadonlySet<string>,
   ): CalleeRef {
       if (!callee?.definition) return { kind: 'unknown', ...(callee?.name ? { name: callee.name } : {}) };
       if (callee.definition.startsWith('native/'))
           return { kind: 'builtin', id: callee.definition, name: callee.name };
       if (local.has(callee.definition))
           return { kind: 'definition', id: callee.definition, name: callee.name };
       return { kind: 'imported', id: callee.definition, name: callee.name };
   }
   ```

   `constructor/…` identities never appear in throws rows today; if one does, treat it as
   `builtin`.
4. Resolve each sighting's `loc` to `line`/`column` with `locate(source, loc)`.

The graph is a plain DTO: safe for `postMessage`, `JSON.stringify`, and hand-built test
fixtures.

### 5. Traverse the graph

`throwProvenancePaths(graph, definition, caseName)`:

1. Index `graph.definitions` by id.
2. Depth-first from `(definition, caseName)`. A `visited` set contains definition ids
   already on the current route (the case name is fixed along a route).
3. For each site, build the step `{ owner: currentDefinition, site }`:
   - `throw` / `rethrow` → emit a path ending in that leaf;
   - `call` with `builtin` or `imported` callee → emit a terminal path;
   - `call` with a `definition` callee:
     - if it is already visited → emit a `cycle` leaf;
     - otherwise recurse into that callee with the step appended;
   - `unknown` → emit an `unknown` leaf.
4. A definition with no site for the case (declared-only, or absent from the graph)
   emits a `declared` leaf.
5. Keep results deterministic: preserve sorted site order; cap the result at a small
   number of paths (for example 100) so pathological diamond-shaped recursion cannot
   explode the view. Cycles already bound depth by the number of definitions.

The helper is the only traversal machinery the view needs:

```ts
const paths = throwProvenancePaths(
    inspection.result.throwProvenance,
    item.id!,
    thrown.name,
);
```

### 6. Public surfaces

- `checkSourceWithItems` gains `throwProvenance` in its return value and builds it from
  `analyze`'s sightings, elaborations, `iface` and `source`.
  `checkSource` keeps returning only `program`.
- `analyze` returns `throwSightings`; `analyzeUnit` passes it through unchanged.
- `web/inspect.ts` adds `throwProvenance` to `Inspection` and initializes
  `{ definitions: [] }` on every early/error path (`web/inspect.ts:36`, and the two
  fallback objects in `web/useInspection.ts:33` and `:46`).
- `src/compiler-core.ts` re-exports `throwProvenancePaths`
  and the graph types so `web/` imports them from the same boundary as `TopLevelItem`.

### 7. View (`web/App.tsx`, `web/editor.css`)

`InferredTypes` currently has one `expanded: string | null` state for the item. Add a
second disclosure level:

- `expandedCase: string | null`, keyed `${itemKey}:${caseName}`.
- Inside the open item, render each `ThrownCase` as a button:
  - label: `thrown.type` (e.g. `Panic(String)`);
  - a muted route count from `throwProvenancePaths(...).length`, or a note when the only
    route is `declared` (`declared in the signature; never thrown here`);
  - `aria-expanded`; click toggles the case, `stopPropagation` so it does not jump the
    editor.
- When a case is open, the default is only its **first level**: the immediate sites of
  the item's own definition, from `throwProvenanceSites(graph, item.id, case)`:

  ```text
  line 1  `gamma` throws here
  line 3  `gamma` calls `beta`
  line 7  `gamma` uses builtin operator `/`
  ```

  Each row is a button calling `onJump(site.loc)`. An operator intrinsic is labeled by
  its spelling (`uses builtin operator \`/\``) rather than as an unnamed function.
- A `Show final sites` toggle switches the same disclosure to the deduplicated ends from
  `throwProvenanceLeaves(graph, item.id, case)`. Routes that reach the same final call
  collapse into one row, which shows a `×N` count when several did. Each leaf names its
  final throw or call line, or says that the callee declares the case without throwing
  it (`declared`) or re-enters a route (`cycle`). The toggle only appears when it would
  show something the first level does not. No full-route view is rendered.
- Reuse the existing `focusAt` path. Every `ThrowSite.loc` is a source offset; no editor
  API changes.
- CSS: extend the `.type-exceptions` block with `.type-exception`,
  `.type-site-count`, `.type-throw-sites`, `.type-site`, `.type-route-count`, and
  `.type-leaf-toggle`; indent the second level and keep the existing red error palette
  and 12px monospace grid.

Click behavior stays: the item row jumps to the definition; the two badge buttons only
disclose.

## Phases

1. **Core sightings** — `src/throws.ts`: `ThrowOrigin`/`ThrowSighting`, `Sink.sightings`,
   dedupe, pending origins, `Later.include` origin. Unit-test dedupe and pending rows.
2. **Identity-carrying inference** — `src/frontend/infer.ts`: origin at `throw`, calls,
   `try` rethrow, group edges; stable callee ids from `group.byName`,
   `options.definitions` and `MethodTarget`; `ownSightings` and `Inference.throwSightings`.
3. **Graph build** — `src/frontend/check.ts`, `src/frontend.ts`,
   `src/throw-provenance.ts`: checker snapshot, `buildThrowProvenance`, `analyze` result,
   `TopLevelItem.id`, `ThrownCase`.
4. **Traversal** — `src/throw-provenance.ts`: `throwProvenancePaths`, cycle/declared/
   unknown leaves, path cap; export through `src/compiler-core.ts`.
5. **View** — `web/inspect.ts`, `web/useInspection.ts`, `web/App.tsx`, `web/editor.css`:
   nested disclosure over paths, site labels, jump.
6. **Tests and docs** — graph and traversal tests plus inspector integration.

## Tests

Run targeted tests only, per the project convention (never the full suite):

```sh
bun test test/web-inspect.test.ts test/throws.test.ts test/throws-solver.test.ts test/throw-provenance.test.ts
```

Add `test/throw-provenance.test.ts` for the pure graph/traversal layer:

- **Direct**: a one-node graph with a `throw` site yields one path ending `throw`.
- **Chain**: `gamma -> beta -> alpha -> throw` yields a path whose steps are
  `[{gamma, call beta}, {beta, call alpha}, {alpha, throw}]` and whose end is `throw`.
- **Multiple routes**: two throw sites yield two paths; a diamond (`f` calls `g` twice)
  yields a path per call.
- **Builtin/imported terminals**: `native/panic` and an imported id end at those leaves.
- **Declared-only**: a callee node with the case and no sites ends `declared`.
- **Cycle**: `f -> g -> f` terminates with a `cycle` leaf, no infinite recursion.
- **Cap**: a synthetic wide graph stops at the configured path limit.

Add to `test/web-inspect.test.ts`:

- **Direct throw**: `fn fail() { throw Boom }` → item has an `id`, its `Boom` case traces
  to a `throw` at line 1.
- **Local propagation**: `fn f() { throw Boom }\nfn g() { f() }` → `g`'s path is
  `[call f (definition), throw in f]`, and the call site line is 2.
- **Builtin**: `fn f(x) { panic(x) }` → `Panic(String)` ends at `builtin native/panic`
  with the call line.
- **Declared-only**: `f :: () ={E}> Int\nfn f() { 1 }` → `declared` leaf, no throw line.
- **Uncaught `try`**: a partial `catch` rethrows a case; the path ends at the original
  `throw` line when the body knows it.
- **Line numbers**: assert `line`/`column` against `locate`, not raw offsets.

Existing assertions that compare `item.throws` to strings will need to read
`item.throws.map((t) => t.type)` instead.

Also run targeted inference tests such as:

```sh
bun test test/infer.test.ts test/typed-ir-throws.test.ts
```

## Edge cases and decisions

- **Open throws rows** (`...r`) are not abbreviated today and get no expander. Keep that
  rule: the inspector only promises complete routes for a closed row. The graph still
  records the known fields.
- **Declared but not thrown** cases have `sites: []`; traversal reports `declared`, and
  the view says so rather than inventing a line.
- **Anonymous callees** (a lambda passed around, a function-valued parameter, a local
  `let` binding) have no stable definition identity. Their call site is recorded as
  `unknown` and the route ends there. Named top-level definitions, mutual-group members,
  builtins and imports are all traversable.
- **Nested closures**: throws inside a `fn` expression belong to that closure's row, not
  the enclosing item's direct throw list. They reach the enclosing definition at the call
  of the closure, which is where the route stops unless the closure has an identity we can
  add later.
- **Higher-order parameters**: a call through a parameter is attributed to the call
  expression, with the parameter's spelling as the name. It is not traced into every
  argument passed.
- **Recursion**: self- and mutual-recursion edges terminate at a `cycle` leaf via the
  visited set. Do not silently drop them; showing the loop is useful.
- **Cross-file**: edges to imported definitions carry the import's stable identity and
  end at `imported`. Their internal throw lines live in the defining unit and are not
  flattened into this one.
- **Performance**: every sink now carries a map of arrays, but only root sinks are read,
  and the data is proportional to the number of throw/call edges in a definition. The
  graph is built once after checking. Benchmark the playground check if noticeable; if
  needed, gate collection behind an `analyze` option set only when items are requested.
  Do not gate `origins`, which diagnostics use.
- **Diagnostics are unchanged**: `Sink.origins` and `requireNoThrows` keep their current
  first-sighting behavior, so error messages and `uncaught-error` positions do not move.

## Out of scope

- Runtime stack traces or exception objects that carry provenance.
- Flattening another unit's internal provenance across imports; imported calls are
  identity-bearing terminals.
- Changing the printed type format or the `[N Exceptions]` abbreviation.
- Provenance for cleanup throws; those are rejected by `requireNoCleanupThrows`.
