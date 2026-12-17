Some thoughts from playing with the repl:
- If the program has finished executing, we don't need to show the "Restart and discard state?" warning, we should just autoreload, as there's no state to discard.
- the "restart and discard state" pre/post display is pretty confusing because of the use of the -> arrow.
    - main: () -> () → () -> () throws {Hie: ()}
    - that's really hard to parse. It should be:
    - main:
        prev: () -> ()
        new : () -> () throws {Hie: ()}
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

- I'm having a different idea about main-less programs. Maybe we should treat them as repl programs instead of wrapping the toplevel expressions in a `main`. I think that's a better match. So when running those programs, we treat all toplevel expressions as though they had been input into the REPL, and we show the result of those expressions as REPL cells.

- platforms/hello-cli/draw.lm seems to be broken?
- while running 'text-game/apps/snake-game.lm', the running indicator flickers between 'waiting for the platform' and 'running' which is super visually glitchy

Plan: [`docs/plans/repl-feedback.md`](../plans/repl-feedback.md)
