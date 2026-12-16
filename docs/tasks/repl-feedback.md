Some thoughts from playing with the repl:
- If the program has finished executing, we don't need to show the "Restart and discard state?" warning, we should just autoreload, as there's no state to discard.
- There's a weird issue around adding an error which changes the inferred type of `main`.
    - Start with a blank playground
    - put this `fn main() {()}`
    - click 'run' and it succeeds
    - replace the body of main with `{throw Foo}`
    - see the "restart and discard state" prompt. Click "Continue" and it looks like things worked, but it doesn't actually run. But then click "run" and you get this error
```
type error [throws-mismatch]: These functions throw different errors: [IoError({message: String, operation: String, resource: String})] and [Foo, ...a]
  --> /playground/bump.lm:6:26
    |
  6 | fn laminarDefaultRun() { DefaultDriverlaminarDefaultRun.run(main) }
```
