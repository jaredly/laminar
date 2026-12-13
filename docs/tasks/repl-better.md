
the web repl should be an extension of the playground document. There shouldn't be a sepapate "console" and "repl"; evaluating the playground document hot reloads into the repl. Then in the repl you can use anything you defined (or imported) in the playground.
This also means that the repl has the same platform support as the playground.

In the example of `examples/snake.lm`; while evaluating a function that uses `waitKey`, the repl's input should be disabled, and keyboard events be captured directly.

This work introduces the concept of hot reloading, which as some subtleties: some hot reloads will invalidate subsequent repl-defined values, for example if the playground-defined definition has an incompatible type change.

For example, if the playground has:
```
fn bigger(n: Int) n + 2
type Mouse := {name: String}
```
and in the repl you've defined
```
fn bigtwo(n: Int) bigger(n + 5)
fn mouseName(m: Mouse) m.name
fn veryBig(n: Int) bigger(bigger(n))
const june := Mouse.{name: "June"}
```
then you change the playground to be
```
fn bigger(n: Int) {value: n + 2, amount: 2}
type Mouse := {name: String, age: Int}
```
then both `veryBig` and `june` will have to be removed as invalid.
however, `bigtwo` and `mouseName` can both remain, as they are
still compatible with the new versions of bigger and Mouse.
It's possible that hot reloading will involve recompiling bigtwo
and mouseName with the new definitions (in a future wasm evaluator,
that will definitely be the case).

*If, when hot reloading, some repl values or definitions need to be dropped*,
we need to show a popover warning on top of the REPL, listing out the things
that will be dropped, with `Continue` and `Cancel` buttons, so that the
destruction isn't a surprise.
