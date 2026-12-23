# Builtin type modules

Builtin type members are available in every file, including single-file and browser APIs,
without an import or loader. They use the existing primitive types and prelude `List` and
`Option` identities. Builtin imports and user `impl` blocks for these types are not supported.
`List` and `Option` keep their existing constructors and have no new collection members.

| Type | Members | Previous global names |
| --- | --- | --- |
| `Vector` | `array`, `size`, `swapElements`, `slice` | same member names |
| `String` | `charList` | `charList` |
| `Char` | `code`, `fromCode` | `charCode`, `charFromCode` |
| `Float` | `fromInt`, `round`, `floor`, `ceil`, `trunc` | `toFloat`, `round`, `floor`, `ceil`, `trunc` |
| `Int` | `fromInteger` | `toInt` |
| `U8`, `U32`, `U64` | `fromInteger` | `toU8`, `toU32`, `toU64`, respectively |
| `Bool` | `not` | `not` (operator keyword) |

For example:

```laminar
try {
    let items = Vector.array(3, 7)
    let count = Vector.size(~items)
    let letters = String.charList("abc")
    (dup(~count), letters, Float.floor(Float.fromInt(count)))
} catch { _ -> (0, [], 0) }
```

Argument order, lens positions, polymorphism, ownership, bounds, checked errors and target
support follow the original native contracts. `Vector.size(~items)` explicitly borrows the
vector; `Vector.slice(start, end, ~items)` returns a fixed lens. In dual mode `Vector.slice`,
`Vector.swapElements` and `fst` need a writable lens (`mut ~items`); `Vector.size` takes a read-only
one. `Vector.array` requires a copyable initializer in both modes. `fromInteger` retains the generic `Integer` bound and
truncation/sign-extension behavior; it does not add checked conversion. Float rounding still
returns `Int` and may throw `IntConversion`. Character conversion checks Unicode scalar validity.

Members can be used as values: `let measure = Vector.size`. Each use of the top-level member
instantiates its existing generic scheme. A stored local function value follows the usual
local ownership and polymorphism rules.

The previous global spellings have been removed. An unbound `size` suggests `Vector.size`;
a user declaration or exposed source import named `size` works normally. `not false` remains
operator syntax alongside `Bool.not(false)`. Arithmetic, comparisons, indexing and vector
literals remain protected intrinsic operations under lexical shadowing.

The globals `dup`, `fst`, `panic`, `assert`, `assertEqual` and generic word/bit operations
remain global. Effectful host services (I/O, files, threads, channels, networking, key input
and randomness, including `heapsize`) are platform-provided: an application selects
`app { pf: platform "../path" }` and imports the platform's modules. There are no ambient
compatibility globals; a platformless program cannot resolve them. A platform adapter may
still route a declared operation to a compiler runtime service such as `runtime.print` or
`runtime.getInput`. This change does not add host-service namespaces or backend support.

The compiler's exhaustive inventory is in `src/frontend/builtin-modules.ts`. Public schemes are
derived from `src/runtime-imports.ts` through `builtinTypes`; a member resolves directly to the
existing native identity, such as `Vector.size` to `native/size`. Qualification introduces no
runtime records, forwarding functions, synthetic source files or exports in the current file.
The [completed plan](done/builtins-as-type-modules-plan.md) records migration and execution checks.
