# Investigation: modules and multi-file programs

Status: research (2026-11-28). Nothing here is built or decided. The
[recommendation](#recommendation) is one proposal.

## Contents

1. [Summary](#summary)
2. [Where Laminar is today](#where-laminar-is-today)
3. [The design choices](#the-design-choices)
4. [Language survey](#language-survey)
5. [Candidate designs for Laminar](#candidate-designs-for-laminar)
6. [Recommendation](#recommendation)
7. [Decisions to make](#decisions-to-make)
8. [Sources and confidence](#sources-and-confidence)

## Summary

- "A module system" is about nine separate choices. Most languages' designs can be put together
  from them, and several are cheap or already decided for Laminar.
- Laminar is in an unusually good position for the usual hard parts. It has no forward references,
  no mutual recursion and no top-level bindings, and it specializes the whole program. So banning
  import cycles costs almost nothing, there is no initialization order to define, and separate
  compilation is not needed.
- The hard parts are elsewhere. Several namespaces are global by construction. Declared types are
  identified by a bare name string. Type aliases are expanded in the scope where they are *used*.
  Error tags and dependency names are structural labels that no ordinary module system namespaces.
- The strongest reason to add modules may not be file splitting. It is **privacy**. Today any code
  can destructure a `type linear` value and so discard it, which means a library cannot force its
  caller to close a connection.
- I recommend file modules in the style of Gleam: qualified by default, `pub` and `pub opaque`, no
  cycles, no top-level effects in imported files, and no functors or traits at first. Add a package
  manifest later, as a separate step.

## Where Laminar is today

Claims marked **ran** were checked by running small programs through `checkSource` or the lexer.
The rest come from reading the code.

### What makes this easier

| Fact | Consequence |
| --- | --- |
| The checker takes one top-level item at a time and publishes it only if it checks ([`check.ts`](../src/check.ts)). | A module is a natural extension: check dependencies first, then seed the next scope with what they published. |
| A definition sees only earlier ones. `fn a() { b() }` before `b` is `unbound-name`, and so is mutual recursion (**ran**). A type cannot refer to a later type (**ran**). | Programs are already acyclic. Forbidding import cycles removes nothing. |
| There is no top-level `let`. `let x = 1` alone is a syntax error (**ran**). | No global state and no value initialization order. |
| The compiler specializes the whole program and emits one C or Go file ([`specialize.ts`](../src/specialize.ts), [`compiler.ts`](../src/compiler.ts)). | Generics across files need nothing new in the backends. |
| Definitions already have IDs of the form `<unit>/definition/<name>`, and the typed IR refers to definitions by ID. `Checker` accepts a `unitId`. | The IR has a place to put a module path. `compileLibrary` hardcodes `unit/definition/` and would need to change. |
| Backend names go through an allocator that resolves collisions ([`backend/names.ts`](../src/backend/names.ts)). | Two modules with a `map` should compile. Readable output would want a module prefix. |
| `list.map(xs, f)` already parses, as a field access and then a call. `import std/list`, `import "./list" as l` and `pub fn f() { 1 }` already lex (**ran**). | Qualified values may need no grammar change, only resolution before inference. |

### What makes this harder

**1. Almost every namespace is global.**

| Names | Today |
| --- | --- |
| Values, including natives | One flat environment. `fn print(x) { x }` is `duplicate-definition` (**ran**). Locals may shadow. |
| Types | Flat. A second `type A` is `duplicate-type` (**ran**). |
| Declared constructors | Flat. Two unions with a constructor `X` are `duplicate-constructor` (**ran**). |
| Structural tags, including thrown errors | Global by nature. |
| Dependency names (`#log`) | Global by nature: labels in a row. |
| Record fields | Structural. No problem here. |

**2. Types are identified by their bare name.** A declared union becomes `con(name, ...)`
([`infer.ts`](../src/infer.ts), `typeDeclaration`). If two modules each declare `type Shape`, the
solver will treat them as the same type unless the name is made unique. Built-in types such as
`Vector` and `Chan` are also matched by string. The unique name then reaches `typeKey`, layouts,
host handle names and printers, so diagnostics need a way to shorten it again.

**3. Alias bodies are resolved where they are used.** A `TypeDefinition` for an alias stores the
raw syntax of its body, and `annotation` expands it against whatever type table is current. That
is harmless while names are global and only added to. With imports it is a scoping bug: a name in
the body of `geom.Segment` would be looked up in the importer's scope. Aliases must be resolved in
their own module, either by storing the module's scope with the definition or by rewriting every
name in the body to a unique one when it is declared.

**4. Structural tags and declared constructors interact by order.** A capitalized name that nothing
declares is a structural tag. Declaring it after such a use is
`constructor-declared-after-use` (**ran**), and the checker keeps a program-wide `structural` set
for this. Across files, whether two unrelated modules conflict would depend on which was checked
first. Constructor lookup must become per module: a name is a declared constructor only if this
module declares or imports it.

**5. Privacy is missing where linearity needs it.** This is accepted in dual mode (**ran**):

```
// laminar: dual
type linear Conn { Conn(Number) }
fn open() {
    let mut c = Conn(1)
    c
}
{
    let mut c = open()
    match c { Conn(_) -> () }     // "closes" the connection by taking it apart
}
```

The linearity checks work: `dup` and `==` on a `Conn` are rejected (**ran**). But anyone may match
on it, which consumes it. If the constructor were private, the only way to get rid of a `Conn`
would be to call a function its module exports. That turns `type linear` from a check on local
code into a protocol a library can enforce. Typestate follows from the same thing.

**6. Error tags and dependency names collide.** Both fail with `type-mismatch` (**ran**):

```
fn a(x) { if x then throw NotFound(1) else () }
fn b(x) { if x then throw NotFound("k") else () }
fn c() { a(true)
    b(true) }              // Cannot unify Number with String
```

```
fn a() { #log(1) }
fn b() { #log("k") }
fn c() { let _ = a()
    b() }                  // Cannot unify String with Number
```

For errors there is a workaround: wrap each call in its own `try` and rename, which checks
(**ran**). Dependencies are worse. Two libraries that both need `log` share one entry. With
different types they cannot both take it from the same caller. With the same type and different
meanings they will silently share it. The author of the program cannot rename either.

**7. The two modes cannot mix.** [`mode.ts`](../src/mode.ts) says pure and dual are never mixed in
one program, and a file selects its mode with a pragma. The [testing plan](done/testing-plan.md) also
found that a small helper written for pure mode does not check in dual mode. So a Laminar library
belongs to a mode, including any standard library written in Laminar.

**8. Smaller things.**

- `SourceLocation` has a line and a column but no file. Typed IR origins are bare offsets. Every
  diagnostic path needs a file.
- [`frontend.ts`](../src/frontend.ts) must run in a browser, so it cannot read files. The caller
  has to pass in a loader.
- Top-level expressions are items, and the last one is the program's entry. Something must say
  what they mean in an imported file. The testing plan notes that the reference evaluator runs all
  of them, while a native build printed only one.
- Qualified names do not work in types or patterns. `f :: (list.Thing) => Number` reports
  `Unbound name ::`, and the pattern `list.Some(a)` reports `Expected an operator` (**ran**).
- The [testing plan](done/testing-plan.md) already wants test files separate from code once modules
  exist.
- The Zed grammar in `zed/tree-sitter-laminar` and the web examples would need updates.

### One plan that changes the picture

**Note:** the union plan has since been revised. Recursion now goes through nominal types, which
wrap structural unions, and `newtype` is replaced by `:=`. Read `newtype` below as a `:=` type.
This section describes the earlier version. See the
[nominal types design](nominal-types-and-type-modules.md).

[One kind of union](plans/one-kind-of-union-plan.md) (proposed) removes declared unions. Tags become
structural, and `newtype` is the only nominal declaration. For modules this is a large
simplification:

- No module needs to import `Leaf` or `Node` to build or match them.
- The order problem in point 4 mostly goes away.
- The only things with nominal identity are `newtype`s, so point 2 and `opaque` apply to one
  construct.

It also means **tags cannot be private**. Privacy would have to come from `newtype`. The union plan
has two gates and may stop, so a module design should not depend on it. But it is a reason not to
build elaborate importing and renaming of declared constructors now.

## The design choices

### A. What is a module?

| Option | Examples | For | Against |
| --- | --- | --- | --- |
| One file | Python, Elm, Gleam, OCaml, Haskell, Koka | Nothing to declare. Obvious where a name lives. Small privacy boundary. | Large modules become large files. Mutually dependent code must share a file. |
| One directory | Go | Split files freely. Natural for cohesive packages. | A name's file is not visible at its use. File order must not matter. |
| One type per file | Roc, Java | Strong convention. Methods have an obvious home. | Awkward for function-only or many-type modules. |
| Declared blocks in a tree | Rust, OCaml submodules | Namespaces independent of files. Nested privacy. | Two systems to learn: the tree and the files. |
| Namespace independent of files | Kotlin | Free file layout. | Needs build metadata to find code. Weak boundaries. |
| A value (record or struct) | TypeScript objects, OCaml first-class modules, Zig | One concept. Parameterization is just functions. | Needs types in values, or loses them. Needs polymorphic fields. |

**Laminar.** Directory modules conflict with "a definition sees only earlier ones", since files in
a directory have no order. Supporting them means either collecting all declarations first, which
changes inference to work on dependency groups, or ordering files by hand. One file per module
matches the current checker exactly.

### B. How do imports name things?

- **Qualified by default** (Go, Gleam, Python's `import x`): `list.map(xs, f)`. Readable without
  tooling, and adding an export cannot break an importer.
- **Explicit unqualified names** (Gleam, Elm, Rust, TypeScript): `import list.{map}`. Still easy to
  trace.
- **Wildcards** (Python `*`, Haskell open imports, OCaml `open`, Elm `exposing (..)`): terse, but a
  dependency's new export can create a clash or change meaning.
- **Locating a module:** a path relative to the importing file (TypeScript, Python relative
  imports) is simple with no manifest, but moving files rewrites imports. A path from a source root
  (Gleam, Elm, Go) is stable, but needs a defined root. Names the build system assigns (OCaml with
  dune) are flexible but invisible in the source.

**Laminar.** A capitalized name already means a constructor or tag, so a module qualifier should be
lowercase. Then `list.map` is syntactically the same as reading a field of a record `list`. Resolve
it before inference: if the head is an imported module's name, it is a qualified name. To avoid a
meaning that changes with local scope, make a local that shadows an imported module an error.

### C. How is visibility controlled?

| Mechanism | Examples | Notes |
| --- | --- | --- |
| Keyword on each item | Rust `pub`, Gleam `pub`, TypeScript `export`, Koka `pub` | Local and easy to read. |
| Capital letter | Go | No keyword. **Not available:** capitals mean constructors in Laminar. |
| Export list in the header | Haskell, Elm | One place to read the API. Must be kept in step. |
| Separate signature file | OCaml `.mli` | Strongest abstraction and a stable interface. Duplicates declarations. |
| Naming convention | Python `_x` | Nothing enforced. |
| More than two levels | Rust `pub(crate)`, Kotlin `internal`, Go `internal/`, Gleam `internal_modules` | Needed once there are packages, not before. |

For types there are three useful levels: private, **opaque** (the name is public, the
representation is not) and transparent.

**Laminar.** Opaque has to close every way of seeing or building the representation:

- construction, and patterns, both owned and borrowed;
- constructor lenses, and payload retyping in a borrowed match;
- `==`, which compares structure. Allowing it lets a caller test the representation, as OCaml's
  polymorphic equality does. Forbidding it means opaque values cannot be compared until there is a
  way to say that they can.
- `dup`, which would let a caller copy an opaque handle that is not declared linear. Linear already
  prevents this.
- printing, in the entry's result and in the planned `assertEqual`.

Which of the built-in properties (`Comparable`, `Copyable`, `Droppable`) an opaque type exports is
a real design question. Today they are derived from the representation, so they leak part of it.
Deriving them is convenient. Declaring them is a stable promise.

### D. Are import cycles allowed?

- **Forbidden:** Go, Elm, Gleam, Roc, OCaml between files, Rust between crates.
- **Allowed:** TypeScript and Python, with partially initialized modules at run time. Rust within a
  crate and Kotlin within a compilation unit, because the compiler resolves the whole unit
  together.
- **Allowed with extra work:** Haskell with `hs-boot` files, OCaml `module rec`.

**Laminar.** Forbid them. There is no mutual recursion even within a file, so allowing it between
files would mean building mutual recursion first, including HM inference over dependency groups.

### E. Must module boundaries be annotated?

| Option | Examples | For | Against |
| --- | --- | --- | --- |
| Inferred | Gleam, OCaml without `.mli`, Elm (warns) | No ceremony. | A body edit can change the public type. Errors can appear in importers. Dependencies must be checked from source. |
| Required on exports | TypeScript with `isolatedDeclarations`, Kotlin explicit API mode, Rust function items | Stable, readable API. Modules can be checked in parallel. Better errors. | Verbose. The type syntax must be able to say everything. |
| Written to a generated interface | GHC `.hi`, OCaml `.cmi` | Inference plus caching. | Another artifact. The drift is still there, only recorded. |

**Laminar.** This matters more than usual, because a Laminar signature carries much more than an HM
type: ownership of each position, function kind, needs, throws, row constraints, and the bounds
`Comparable`, `Copyable` and `Droppable`. Some of these are inferred from the body. For example,
dropping a value of a generic type adds a `Droppable` bound. The type grammar has no syntax for
bounds, so **not every inferred signature can be written today**. Requiring signatures on exports
is blocked on that. Start with inference.

A cheaper way to see drift is a command that prints a module's public interface, which can be
committed and compared.

### F. What runs when a module is imported?

- **Code runs on import:** Python, TypeScript. Flexible, but order matters, imports cost time and
  tests become harder. Python 3.15 added opt-in `lazy import` to recover startup time.
- **Restricted initialization:** Go orders package variables by dependency, then runs `init`.
- **Declarations only:** Elm, Gleam (constants must be literals), and Haskell's top-level bindings,
  which are lazy and pure.

**Laminar.** Declarations only. An imported file may hold types, signatures, functions and tests.
A top-level expression in it should be an error, not something silently skipped. If constants are
wanted later, restrict them to literal data.

### G. How is code parameterized?

This is separate from namespacing, and is where languages differ most.

| Mechanism | Examples | What it buys | Cost |
| --- | --- | --- | --- |
| Pass functions or records | Gleam, Elm, Go closures | No new feature. | Verbose. Nothing stops two different `compare` functions being used on one map. |
| Structural interfaces | Go, TypeScript | Implementations need no declaration. | Accidental matches. |
| Traits or type classes | Rust, Haskell, Kotlin interfaces (nominal, without coherence) | Generic algorithms with no plumbing. | A large feature. Coherence needs orphan rules, which tie it to modules and packages. |
| Methods found through the type | Roc `where` clauses | Much of the convenience, with no instance declarations. | Needs the type to be known, and nominal types with associated functions. |
| Implicit parameters | Koka | Overloading as ordinary arguments. | Resolution rules to learn. |
| Functors | OCaml | A whole module parameterized over types and values. | A second language over the first. |
| Dependency records or platforms | Laminar `needs`, Roc platforms | Swap implementations, mostly effects. | Not a way to abstract over types. |

**Laminar.** `needs` and `inject` already cover what many projects use module mocking and some
uses of functors for: replacing a service. They do not replace type abstraction. An entry has one
type per row, and the [dependency plan](done/dependency-injection-plan.md) leaves "entries that
work at several types" out.

Records are not yet a substitute for modules either. In dual mode, a record returned by a function
that holds `id` cannot be used as `m.id(1)` and then `m.id("a")`: this is `type-mismatch`, while
two `Number` calls check (**ran**). In pure mode even two `Number` calls are `use-after-move`
(**ran**), because reading a function field moves it. Records also cannot hold types.

The first pressure will probably be an ordered map: it needs a comparison for its key type, and a
union that stores a function is not comparable. That can wait for real library code. The options
then are another built-in bound such as `Ordered`, Roc-style lookup through `newtype`, or traits.
Choose it as its own design.

### H. How is it compiled?

- **Whole program:** simplest, best optimization, and build time grows with the program.
- **Separate compilation with dictionaries or uniform layouts:** fast incremental builds, with
  run-time costs for generics.
- **Per-module checking, then whole-program code generation:** Rust does a version of this at crate
  level with metadata.

**Laminar.** Keep whole-program code generation. Inference and ownership checking are per
definition, so checked modules could later be cached by a hash of their source and their
dependencies' interfaces.

### I. Packages and versions

| System | Notable idea |
| --- | --- |
| Go | Minimal version selection: take the highest of the minimum versions anyone requires. Predictable, with no solver. A new major version gets a new import path. |
| Cargo | Semantic version ranges, a lock file, and several major versions side by side, which can give two incompatible types with one name. |
| Elm | The tool compares APIs and enforces the version number. |
| Roc | Packages are fetched by URL with a content hash in the file's header. |
| npm | Nested versions. Flexible, and duplicated or mismatched instances are common. |
| PyPI | One version of each package per environment. |

**Laminar.** Defer all of this. Do make one choice now: make a definition's identity
`(package, module path, name)` with an implicit local package, so that adding packages does not
change identities.

## Language survey

Each entry gives the model, its strengths and weaknesses, and what carries over.

### Go

**Model.** A package is a directory, and all its files share one scope. Capitalized names are
exported. Imports are paths, and uses are qualified (`strings.Split`). Cycles and unused imports are
errors. An `internal/` directory limits who may import it. Package variables are initialized in
dependency order, then `init` functions run. A module (`go.mod`) is the unit of versioning, with
minimal version selection.

**Pros.** Very predictable. Qualified use is readable without tooling. The acyclic graph keeps
builds fast. Tooling can find everything.

**Cons.** Files give no namespacing, so large packages turn into one big scope. The only level
between private and public is package or `internal/`. `init` adds hidden effects. The cycle ban
sometimes forces awkward interface-only packages.

**For Laminar.** Take qualified use, the cycle ban, and minimal version selection later. Leave
directory packages, which need order-independent declarations, and capitalization, which is taken.

### Python

**Model.** A file is a module object created by running it. A directory is a package.
`import a.b`, `from a import b` and relative forms. Modules are cached after their first run.
Privacy is a convention (`_name`, `__all__`). Cycles are possible and can expose half-built
modules. Python 3.15 added explicit `lazy import`.

**Pros.** Almost no ceremony. Modules are ordinary values, so tools and tests can inspect and
replace them.

**Cons.** Import order is behavior. No enforced privacy. Search path and relative import rules
confuse people. Startup cost led to a language change.

**For Laminar.** Mostly a list of things to avoid. Its one lesson in favor: single-file programs
should keep working with no setup.

### TypeScript

**Model.** The ECMAScript module system: a file with `import` or `export` is a module. Named and
default exports, re-exports and namespace imports. Imports are live bindings. Cycles are allowed,
with run-time hazards. Types are structural, so modules do not create type identity. How a
specifier finds a file depends on configuration, and TypeScript 6.0 deprecated the old
`moduleResolution: node` setting in favor of `nodenext` and `bundler`. `isolatedDeclarations`
requires enough annotations on exports to produce declarations one file at a time.

**Pros.** Explicit and flexible. Importing individual names is pleasant. Structural types keep
boundaries light.

**Cons.** Resolution is famously complicated. Default exports and barrel files cause friction.
Structural typing makes abstract types awkward: people use brands or classes with private fields.

**For Laminar.** Laminar shares the structural-types side: its records and tags need no imports.
That is the argument for keeping an explicit nominal, opaque construct. Have one resolution rule
and no default exports.

### Rust

**Model.** A crate holds a tree of modules declared with `mod`, in one file or several. Paths use
`::`, `use` brings names into scope, and `pub use` re-exports. Items are private by default, with
levels such as `pub(crate)`. Modules may refer to each other freely within a crate, and crates form
an acyclic graph. Trait coherence has orphan rules at crate boundaries. Tests can live in a child
module that sees private items.

**Pros.** Precise privacy. The public API can be shaped separately from the file layout. Crates
give a clear compilation and version boundary.

**Cons.** The relation between `mod`, `use` and files is a common stumbling block. Orphan rules
force wrapper types. The crate is a coarse unit of compilation.

**For Laminar.** `pub` and field-level privacy for nominal types are worth taking. The module tree
solves problems a young language does not have. Its ownership system leans on privacy for safe
abstractions, which is the same argument as point 5 above.

### OCaml

**Model.** Every file is a structure, and an optional `.mli` is its signature. Modules nest.
Signatures can make types abstract. **Functors** are functions from modules to modules, and modules
can be packed as first-class values. OCaml 5.5 (June 2026) added module-dependent functions
("modular explicits"). Files cannot depend on each other cyclically, and `module rec` handles
recursion explicitly.

**Pros.** The most powerful abstraction here, with abstract types as a basic tool. Signatures are
a compile-time firewall.

**Cons.** A second language of modules, with sharing constraints and its own errors. Without traits,
people thread modules through code by hand. Polymorphic equality can look inside abstract types.

**For Laminar.** File equals module, plus abstract types, is the core worth taking. Functors would
have to handle everything a Laminar type carries: linearity, ownership, needs and throws. A functor
parameter would need to say whether an abstract type is linear, copyable or comparable. Do not
start there. OCaml's polymorphic variants are the closest precedent for Laminar's tags, and they
are not namespaced either.

### Gleam

**Model.** A file is a module, named by its path. `import gleam/string as text`, with qualified use
by default and `import gleam/io.{println}` or `{type StringTree}` for unqualified names. `pub` for
public, and `pub opaque type` to hide constructors. Module constants must be literals. Packages can
mark modules internal in `gleam.toml`, which is a promise about stability rather than a barrier.
Import cycles are not allowed. There are no type classes or functors.

**Pros.** Small enough to explain on one page. Readable. Opaque types cover most abstraction needs.

**Cons.** Without ad-hoc polymorphism, functions such as comparisons are passed by hand. Internal
modules are not enforced.

**For Laminar.** The best starting point. It is the nearest in spirit: HM inference, nominal
custom types, no traits, and a small surface.

### Kotlin

**Model.** Files declare a `package`, which need not match their directory. Top-level
declarations are allowed. Declarations are public by default, with `private` (the file, for
top-level ones), `internal` (the compilation module) and class-level modifiers. Imports can be
renamed. Extension functions are resolved statically through imports. A build module is defined by
the build tool, and packages within it may be cyclic. An explicit API mode makes libraries state
visibility and types.

**Pros.** Free organization. Extension functions give good discovery without owning a type.
`internal` fits libraries well.

**Cons.** Packages are not a privacy boundary. Public by default leaks. Much of the model lives in
Gradle.

**For Laminar.** Little to take now. Explicit API mode is a good model for making boundary
annotations an opt-in later. Method-style calls through imports would collide with record field
access.

### Koka

**Model.** A file is a module with a hierarchical name, such as `std/num/float64`. Definitions are
private unless marked `pub`, and imports can be re-exported. Names may be overloaded and told apart
by qualification and type. Version 3 added implicit parameters, which cover much of what type
classes do. Effect declarations are ordinary named definitions, so they are namespaced like other
names.

**Pros.** A simple module core. Overloading and implicit parameters reduce the cost of having no
type classes.

**Cons.** Type-directed name resolution makes errors and inference interact. Koka is a research
language, and its documentation on module details is thin.

**For Laminar.** The closest relative in the type system: row-typed effects with reference
counting. One difference matters a lot. Koka's effect labels name **declarations**, so two
libraries' `log` effects are distinct. Laminar's `#log` is a bare label. See
[point 6](#what-makes-this-harder).

### Haskell

**Model.** One module per file with a hierarchical name and an export list. Imports are open by
default, with `qualified`, `hiding` and selective forms. Abstract types are made by exporting a type
without its constructors. Type class instances are global and cannot be hidden. Orphan instances
are discouraged. Cycles need `hs-boot` files. Backpack adds module-level parameterization and is
little used.

**Pros.** Export lists give precise abstraction. Type classes remove most need for parameterized
modules.

**Cons.** Open imports make names hard to trace. Record field names long collided across modules
and types, and needed extensions. Global instances create coherence problems across packages.

**For Laminar.** Export types without constructors: that is opaque. Do not default to open imports.
If traits come, decide coherence together with packages.

### Elm

**Model.** `module Name exposing (...)` in each file. Imports are qualified unless names are
listed in `exposing`. A type exported without `(..)` is opaque. No cycles. No type classes beyond a
few built-in constraints such as `comparable`. Packages cannot contain JavaScript, and the
publishing tool enforces semantic versioning from the API.

**Pros.** Very easy to learn. Enforced versions and opaque types make dependencies dependable.

**Cons.** The fixed `comparable` constraint cannot be extended to user types, which is a
long-standing complaint. Export lists must be maintained.

**For Laminar.** Its fixed constraints are close to `Comparable`, `Copyable` and `Droppable`. That
is a warning about how far built-in bounds can go. Enforced versioning would suit Laminar well,
since its signatures say so much, including what can be thrown and what is needed.

### Roc

Roc is being rewritten, its compiler ships as nightly builds, and details here may change.

**Model.** There are application, platform, package and type modules, declared by headers. A **type
module** defines a nominal type with the file's name, and its other public things are nested inside
that type as associated items. A module of only functions uses an empty type as a namespace.
Packages list the modules they expose. Imports can rename and expose names. Import cycles are
intentionally forbidden. Method calls resolve through the value's type, and `where` clauses
constrain generic code. Each application picks exactly one **platform**, and effects come from the
platform and not from the standard library. Dependencies can be URLs with hashes in the header, and
a small program needs no header.

**Pros.** One idea covers namespacing, methods and abstraction. Platforms make a program's effects
and host explicit. Single files stay easy.

**Cons.** One type per file strains function-only code and mutually recursive types, which must
share a module. Method resolution depends on knowing types. The design is still moving.

**For Laminar.** Platforms are the most interesting idea in this survey for Laminar. Its
[dependency plan](done/dependency-injection-plan.md) leaves injectable built-ins for later: `print`,
input and sockets would become entries the host provides to the program's entry. That is a platform
in all but name, and it would replace the `runtimeCapabilities` table. Type modules fit less well:
Laminar's data is mostly structural, and `.` already means field access.

### Comparison

| | Unit | Default use | Visibility | Cycles | Parameterization |
| --- | --- | --- | --- | --- | --- |
| Go | directory | qualified | capital letter | no | structural interfaces, generics |
| Python | file | either | convention | yes, fragile | dynamic |
| TypeScript | file | named imports | `export` | yes, fragile | structural types |
| Rust | module tree, crate | `use` paths | `pub` levels | within a crate | traits |
| OCaml | file, nested | qualified | `.mli` signatures | no (files) | functors, first-class modules |
| Gleam | file | qualified | `pub`, `opaque` | no | pass functions |
| Kotlin | package, build module | imports | modifiers | within a module | interfaces, extensions |
| Koka | file | imports, overloading | `pub` | not confirmed | implicits, effects |
| Haskell | file | open | export list | with `hs-boot` | type classes |
| Elm | file | qualified | export list | no | built-in constraints |
| Roc | type module | qualified, methods | nesting, headers | no | `where` clauses, platforms |

## Candidate designs for Laminar

Sizes are relative.

### 1. Merge files into one program

`include "list.lm"` adds another file's items to the same flat scope, in dependency order.

- **Pros.** Small: a loader, file names in diagnostics, and cycle and duplicate detection. No
  change to the type system. Unblocks multi-file work and separate test files.
- **Cons.** No namespaces or privacy, so every collision in point 1 remains and linear protocols
  stay unenforceable. Programs written this way would need migrating.
- **Size:** small. Worth doing only as the first phase of design 2, without exposing `include`.

### 2. File modules in the style of Gleam

```
// geom/shapes.lm
pub type Point = {x: Number, y: Number}

pub opaque type Id { Id(Number) }

pub fn origin() { {x: 0, y: 0} }

fn square(n) { n * n }

pub fn length_squared(p) {
    let {x, y} = p
    square(x) + square(y)
}
```

```
// main.lm
import geom/shapes
import std/list.{map, type List}

shapes.length_squared(shapes.origin())
```

The syntax is illustrative. With the imports and `pub` removed and the files joined, the first
file's code checks in dual mode. In pure mode it is `use-after-move`, because `square(x) + square(y)`
as written uses each field twice (**ran**).

- **Pros.** Matches the checker's one-item, define-before-use design. Real namespaces and privacy.
  Opaque types make linear protocols enforceable. No change to backends beyond names.
- **Cons.** Needs resolution, unique type identity, the alias fix, qualified types and patterns, and
  a definition of opaque against every operation. No generic modules.
- **Size:** medium.

### 3. Directory packages in the style of Go

- **Pros.** Files can be split without changing any imports.
- **Cons.** Needs order-independent declarations, and in practice mutual recursion and inference
  over dependency groups. That interacts with several things: recursive calls are not polymorphic,
  and recursion already has special handling for needs and throws.
- **Size:** large, mostly work that is not about modules.
- A directory form could be added later without breaking file modules.

### 4. Type modules in the style of Roc

- **Pros.** A single way to organize code, and a route to methods and constrained generics.
- **Cons.** Centers nominal types in a language moving toward structural ones. Method syntax
  conflicts with field access and needs types during resolution. A large change to how programs
  read.
- **Size:** large.

### 5. Modules as records

`import` yields a record of a file's public values.

- **Pros.** One concept. Passing and replacing modules needs no new feature.
- **Cons.** Needs polymorphic record fields, which are not there today (shown in
  [G](#g-how-is-code-parameterized)). Reading a function field moves it in pure mode. Types need a
  separate mechanism anyway. Closed and open record types would leak into every module change.
- **Size:** large, with research risk.

### 6. ML modules

- **Pros.** Type-generic modules with real abstraction.
- **Cons.** Signatures would need to describe linearity, ownership, bounds, needs and throws for
  abstract types and their functions. Several of these cannot be written today.
- **Size:** very large.

Design 2 does not block 3 or 6 later. It would block 4 or 5 only in the sense of leaving two ways
to organize code.

## Recommendation

Design 2, in phases. Each is useful when it is done.

1. **Loading.** An `import` item. `checkSource` takes a loader, so that the front end still runs in
   a browser. Build the graph, reject cycles, and check modules in dependency order. Put a file in
   every location and diagnostic. Reject top-level expressions in imported files. A program is the
   root file and everything it reaches.
2. **Namespaces.** Per-module scopes for values, types and declared constructors. Unique identities
   for definitions and nominal types, with short names in messages and generated code. Resolve
   alias bodies in their own module. Add qualified types and patterns. Support qualified use,
   `as`, and explicit unqualified lists. No wildcards.
3. **Visibility.** `pub` and `pub opaque`, with private as the default. Define opaque against every
   item in [C](#c-how-is-visibility-controlled). Reject a public signature that mentions a private
   type. Test this phase mainly with linear protocols in dual mode.
4. **A standard library.** Move natives behind modules, for example `std/vector` and `std/task`,
   with a small prelude. Decide how it serves both modes. This changes existing programs, so it is
   its own step.
5. **Packages.** A manifest, a source root, path dependencies first, then remote ones with minimal
   version selection and content hashes. Enforce one mode across a program here.
6. **Later, if real code asks for it:** ad-hoc polymorphism, platforms for injectable built-ins,
   required export signatures, and cached checking.

### The questions specific to Laminar

**Dependency names.** Settle this before anyone shares libraries.

| Option | For | Against |
| --- | --- | --- |
| Keep bare labels | No change. Independently written code can share a dependency without importing it. | Two libraries can clash with no remedy, or share by accident. |
| Declare them: `pub need log : (String) => ()`, used as `#logging.log` | Distinct identity, one place for the type, good errors, and a natural base for platforms. | More declarations. Unlike the current structural style. |
| Bare labels are local to their module unless exported | Safe by default. | Subtle: the same text means different labels in different files. |

I lean to declarations for anything that crosses a module boundary, keeping bare labels within a
module. What a bare label means in a public signature then needs a rule: the simplest is to reject
it.

**Error tags.** Leave them structural and unqualified. Clashes only matter where two rows meet, and
`try` can rename there. A library that wants a distinct error can wrap it in a tag with a specific
name, or in a `newtype` after the union plan.

**Mode.** Keep one mode per program. Let a package declare it, and report a dependency in the other
mode as `mode-mismatch` at the import. A single file with a pragma keeps working. A module with no
pragma should not take its meaning from whoever imports it: inside a package, the package decides.

**Tests.** A `test` in a module sees its private items. `laminar test <file>` runs that file's tests
only, with a flag to run those of every reached module. Tests in a separate file see only public
items. That is enough for a start, and there is no need for a special companion test file.

**Host exports.** `pub` and `--export` mean different things: visible to Laminar modules, and part
of a C library. Keep them separate, and require an exported definition to be `pub` in the root
module.

**Order with the union plan.** Phase 1 does not depend on it. Before phase 2, either finish or stop
that plan's gates, or keep declared-constructor importing minimal: reach a constructor through its
module, with no per-constructor renaming.

## Decisions to make

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | What is a module? | One file. |
| 2 | Import cycles? | Forbidden. |
| 3 | Default use? | Qualified, with explicit unqualified lists and no wildcards. |
| 4 | Paths relative to the file or to a root? | `./` and `../` for local files now. Bare paths reserved for packages. |
| 5 | Visibility? | Private by default, `pub`, `pub opaque`. |
| 6 | Does opaque allow `==` from outside? | No at first. It is easier to allow later than to take away. |
| 7 | Signatures required on exports? | No. Bounds cannot all be written yet. Add an interface printer. |
| 8 | Top-level expressions in imported files? | An error. |
| 9 | Dependency names across modules? | Declared and namespaced. Worth a separate design note. |
| 10 | Error tags? | Structural, unqualified. |
| 11 | Functors, traits or methods now? | None. |
| 12 | Order relative to the union plan? | Loading first. Settle the union gates before namespacing constructors. |

Decision 4 trades convenience now against churn later. Relative paths need no manifest but make
moving a file rewrite its imports.

## Sources and confidence

Checked online on 2026-11-28:

- Roc: [modules reference](https://roc-lang.org/docs/main/langref/modules/) and
  [new compiler tutorial](https://github.com/roc-lang/roc/blob/main/docs/mini-tutorial-new-compiler.md).
  The module section of the reference was read as a machine summary, so check exact syntax there.
- OCaml: [5.5.0 release](https://ocaml.org/changelog/2026-06-19-ocaml-550).
- Python: [PEP 810](https://peps.python.org/pep-0810/).
- TypeScript: [6.0 announcement](https://devblogs.microsoft.com/typescript/announcing-typescript-6-0/),
  through search excerpts.
- Gleam: [language tour](https://tour.gleam.run/everything/) (imports, `pub`, `opaque`,
  constants) and [`gleam.toml` reference](https://gleam.run/documentation/gleam-toml-reference)
  (internal modules). The pages read did not cover import cycles.
- Go: [specification](https://go.dev/ref/spec#Package_initialization) and
  [minimal version selection](https://go.dev/ref/mod#minimal-version-selection), partly as machine
  summaries.

From background knowledge, not rechecked: Rust, Kotlin, Haskell, Elm, most of Koka, Gleam's cycle
ban, `isolatedDeclarations`, and the packaging comparisons apart from Go and Roc. The attempt to
confirm Koka's module details did not reach them, so verify those before relying on them, in
particular whether it permits cycles and how it namespaces effect labels.

About Laminar: statements marked **ran** were run against the working tree on the
`test-primitives` branch, which had uncommitted changes. Sizes of the candidate designs and
effects on the backends are estimates from reading the code. No design here has been prototyped.
