# Laminar

A linear/flow language, based on the paper [Flow Typing: A New Lens on Linearity](https://people.cs.nott.ac.uk/pszgmh/flow-typing.pdf) by Sky Wilshaw and [Graham Hutton](https://x.com/haskellhutt).

## Compiler

The compiler checks Laminar source, lowers it through typed and concrete IR, and emits C or Go. See [compiler usage and supported features](docs/compiler.md) and the [architecture guide](docs/architecture.md).

`run`, `build`, `emit` and `test` report type errors but defer them to runtime traps, so code that does not reach an error still runs; `check` and `--type-errors strict` reject them. See [type errors](docs/done/compiler.md#type-errors).

## What it looks like

```
fn inc(~c) { c := c + 1 }
fn fst(~(a, b)) { ~a }

{
    let x = (1, 10)
    inc(~fst(~x))
    x
}

(2, 10)

fn incfst(~x) {
    let (a, b) = ~x
    inc(~a)
    2
}

{
    let m = (4, 10)
    (incfst(~m), m)
}

(2, (5, 10))

fn alias(~x) {
    let y = ~x
    y := 5
}

{
    let x = 2
    (alias(~x), x)
}

(2, 5)
```

## Development

Install dependencies with `bun install` and run `bun run test` and `bunx tsc --noEmit`. Use `bun run test:full` for regression, compiled execution, and algorithm validation. See the [architecture guide](docs/architecture.md#tests) for the test tiers and their toolchain requirements.

Assertion-only IR verification is disabled during normal compilation. Run with `LAMINAR_VERIFY_IR=1` to enable compiler assertions while debugging. Bun tests enable verification automatically, including compiler subprocesses.
