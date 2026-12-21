When I try to run the snake game example, I get a type error.

```
[N] jared@MBP ~/c/e/l/ts (main) [1]> bun cli/laminar.ts run examples/platforms/text-game/apps/snake-game.lm --target ts
type error [type-mismatch]: the definition must be `U32`, but it is `() => mut U32`
  --> /Users/jared/clone/exploration/laminar/ts/examples/platforms/text-game/apps/snake-game.lm:23:1
     |
  23 | const fps = 8
     | ^ required fps interface
```

This is a very confusing error. examples/platforms/text-game/platform.lm declares that fps needs to be a U32. snake-game.lm declares it as a U32. Where is the `() => mut U32` coming from?
