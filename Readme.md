# Laminar

A linear/flow language, based on the paper [Flow Typing: A New Lens on Linearity](https://people.cs.nott.ac.uk/pszgmh/flow-typing.pdf) by Sky Wilshaw and [Graham Hutton](https://x.com/haskellhutt).

## Compiler

The compiler checks Laminar source and emits C, Go, TypeScript, or WebAssembly. See [compiler usage](docs/done/compiler.md#running-the-compiler) and the [architecture guide](docs/architecture.md). Run `bun cli/laminar.ts --help` for the current targets and options. For what each backend supports, see the [language feature × backend matrix](docs/backend-feature-matrix.md).

For diagnostics, hover and navigation in Zed and Vim, see the [language server guide](docs/language-server.md).

See [hot reload and the live REPL](docs/hot-reload.md) for swapping definitions in a running
program and evaluating REPL cells against it, in the playground and with `run --hot-reload` /
`--repl`; `laminar repl` opens a prompt with or without a program. `laminar dev` serves an
application to a browser page on `127.0.0.1` and swaps or reloads the page on each edit; see [browser pages](docs/hot-reload.md#browser-pages-laminar-dev).

**Breaking change: headerless CLI apps and playground programs now use `laminar:default`.**
End `main` with `()` and use `Console.print(String)` or `Console.write(String)` instead of
relying on last-value display. An explicit `app` header still wins. A main-less document's
top-level expressions run as REPL cells on the reference evaluator, the playground and
`run --hot-reload` / `--repl`; compiled targets run them in order and drop every value, so a
failing expression aborts the run. Use `--platform examples/platforms/test-platform`
to check or compile a headerless file against the minimal test platform (compiler tests and
raw C, Go or TypeScript source).
The bundled platform provides stdout only; use an explicit platform for other host operations.

`run`, `build`, `emit` and `test` report type errors but defer them to runtime traps, so code that does not reach an error still runs; `check` and `--type-errors strict` reject them. See [type errors](docs/done/compiler.md#type-errors).

## What it looks like

```
fn inc(mut ~c) { c := c + 1 }
fn first(mut ~(a, b)) { ~a }

{
    let mut x = (1, 10)
    inc(~first(~x))
    x
}

(2, 10)

fn incfst(mut ~x) {
    let (a, b) = ~x
    inc(~a)
    2
}

{
    let mut m = (4, 10)
    (incfst(~m), m)
}

(2, (5, 10))

fn update(mut ~x) {
    let y = ~x
    y := 5
}

{
    let mut x = 2
    (update(~x), x)
}

(2, 5)
```

## Development

Install dependencies with `bun install`. For local changes, run the relevant Bun test file or name filter, not the full suite. See [CONTRIBUTING.md](CONTRIBUTING.md) for examples, toolchain requirements, and formatting commands.

Assertion-only IR verification is disabled during normal compilation. Run with `LAMINAR_VERIFY_IR=1` to enable compiler assertions while debugging. Bun tests enable verification automatically, including compiler subprocesses.
