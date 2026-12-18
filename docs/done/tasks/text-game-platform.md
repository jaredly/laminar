
Let's make a simple platform for text-based games. A big motivator for this is exercising the hot-reloading capability that we just built, but don't have a way to really demonstrate with the current platforms.

The acceptance will be make a snake-game.lm based on the existing snake.lm example, but hosted on the new platform, and showing that hot reloading modifies the rendering.

Platform features:
- backends: ts, reference
- cli + browser

platform.lm
```
platform "local:text-game"
requires {
    type State
    fps :: U32
    init :: () ={![]}> State
    step :: (State) ={![]}> State
    onKey :: (State, String) ={![]}> State
    display :: (State) ={![]}> String
}
```

fps controls how often `step` is called. Editing that value should hot-reload, retaining the current `State`, and the platform should change how often it calls step.
onKey is called whenever the user presses a key.
