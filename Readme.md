# Laminar

Laminar is a statically checked language built around *flow typing*. Values are either shared and
immutable, or owned and updated in place, and the type checker keeps track of which. Functions borrow the
places they update through **lenses**, so there is mutation without hidden aliasing. Types, errors and
effects are inferred.

The compiler emits C, Go, TypeScript and WebAssembly. The language is based on the paper
[Flow Typing: A New Lens on Linearity](https://people.cs.nott.ac.uk/pszgmh/flow-typing.pdf) by Sky Wilshaw
and [Graham Hutton](https://x.com/haskellhutt).

## What it looks like

```laminar
// `mut ~n` borrows a place the function may write.
fn increment(mut ~n) { n = n + 1 }

// A function can return a lens on part of what it was given.
fn first(mut ~(a, b)) { ~a }

fn withdraw(mut ~balance, amount) {
    if amount > balance { throw Overdrawn(amount - balance) }
    balance = balance - amount
}

test "a refused withdrawal leaves the balance alone" {
    let mut balance = 10
    try { withdraw(~balance, 25) } catch { Overdrawn(by) -> assertEqual(by, 15) }
    assertEqual(balance, 10)
}

fn main() {
    let mut pair = (1, 10)
    increment(~first(~pair))
    let (a, b) = pair
    Console.print("pair: ${a}, ${b}")

    let mut balance = 100
    try { withdraw(~balance, 30) } catch { Overdrawn(by) -> Console.print("short by ${by}") }
    Console.print("balance: ${balance}")
}
```

This prints `pair: 2, 10` and `balance: 70`. The type of `withdraw` includes the error it can throw, and
`laminar check` rejects a program that leaves an error like that unhandled.

## Try it

You need [Bun](https://bun.sh); CI uses 1.4.5. Laminar currently runs from a checkout.

```sh
git clone https://github.com/jaredly/laminar.git
cd laminar
bun install
```

Save the program above as `main.lm`, then check it, run it, and run its test:

```sh
bun run laminar check main.lm
bun run laminar run main.lm --target reference
bun run laminar test main.lm
```

`reference` is an interpreter that needs no other tools. `--target ts` and `--target wasm` need nothing
more either. The default target, `native`, needs `clang`, and `--target go` needs Go.

**A program that runs may still have type errors.** `run`, `build`, `emit` and `test` report them, and then
run everything that does not reach the invalid code. `check` is always strict, and so are the other
commands with `--type-errors strict`.

To use the browser playground, run `bun run web` and open the address it prints.

## Where to go next

- [Language guide](docs/language-guide.md): learn the language.
- [Examples](examples/Readme.md): small programs, games, web servers and browser apps.
- [Command-line reference](docs/cli.md): commands, targets and options.
- [Hot reload and the REPL](docs/hot-reload.md): edit a program while it runs.
- [Editor support](docs/language-server.md): a language server, with extensions for [VS Code](editors/vscode/README.md), [Zed](editors/zed/README.md) and [Vim](editors/vim/README.md).
- [Platform author guide](docs/platform-author-guide.md): connect Laminar to your own host code.
- [All documentation](docs/Readme.md).

Backends do not all support every feature. For example, tasks run on the reference evaluator, TypeScript
and Go, but not on C or WebAssembly. The [feature matrix](docs/backend-feature-matrix.md) has the details.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests and formatting, and the
[architecture guide](docs/architecture.md) for how the compiler is put together.
