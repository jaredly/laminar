I want the linear IR to have an additional form, called `try`, that simplifies the output of the `match x { Ok(..) -> {..}, Raised(..) -> {..} }` that shows up all over the place when using exception-throwing functions.

Here's how I want it to look:

```
match @[](t3, board1) {
    Ok(t4, !back0) -> {
        let (r6, player4) = @dup(player1)
        let board4 = back0(r6)
        drop t4
        Ok((), player4, board4)
    }
    Raised(e3, board5) -> Raised(e3, player1, board5)
}
```
becomes
```
let (t4, !back0) = try{+player1, =board5} @[](t3, board1)
let (r6, player4) = @dup(player1)
let board4 = back0(r6)
drop t4
Ok((), player4, board4)
```

And
```
match @putLE(28, 24, 2, bytes8) {
    Ok(r7, bytes9) -> {
        drop r7
        match @pixelBytes() {
            Ok(r8) -> match @putLE(34, r8, 4, bytes9) {
                Ok(r9, bytes10) -> {
                    drop r9
                    match @putLE(38, 2835, 4, bytes10) {
                        Ok(r10, bytes11) -> {
                            drop r10
                            @putLE(42, 2835, 4, bytes11)
                        }
                        Raised(e0, bytes12) -> Raised(e0, bytes12)
                    }
                }
                Raised(e1, bytes13) -> Raised(e1, bytes13)
            }
            Raised(e2) -> Raised(e2, bytes9)
        }
    }
    Raised(e3, bytes14) -> Raised(e3, bytes14)
}
```
becomes
```
let (r7, bytes9) = try{=bytes14} @putLE(28, 24, 2, bytes8)
drop r7
let r8 = try{+bytes9} @pixelBytes()
let (r9, bytes10) = try{=bytes13} @putLE(34, r8, 4, bytes9)
drop r9
let (r10, bytes11) = try{=bytes12} @putLE(38, 2835, 4, bytes10)
drop r10
@putLE(42, 2835, 4, bytes11)
```

The things that go in a try:
- `-name` -> a var that is dropped, from the matched Raised
- `--name` -> a var that is dropped from external scope
- `+name` -> a var that is captured: added to the returned Raised form from external scope
- `=name` -> a var that is passed: comes from the matched Raised, and included in the returned Raised

So for a full example
```
Raised(e3, num10, bytes12) ->
    drop num10
    drop foul5
    Raised(e3, what4, bytes12)
```
would populate the try with
```
try{-num10, --foul5, +what4, =bytes12}
```
