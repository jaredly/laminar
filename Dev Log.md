
Ok let's talk about "async".
Also let's talk about failable functions.

Rust has `return Result` as the default, and `?` to do 'exception propagation'.
I want the reverse.
I want "exception propagation" as the default, and `try expr` to produce a `Result<T>` 

I think I want a similar thing for async stuff.
Instead of js's `await x` to be the way to do inline async, the default would be inline, and `async a` gives you a `Task<T>`.


----

- TODO: the textmate grammar, so we can ... have it in vscode?


---

Please address docs/tasks/wasm-stale-error-in-handlers.md and docs/tasks/wasm-ts-random-differential-tests.md in a new worktree off main.

---

Thoughts about 'what trips up people / models'

the `type X :=` vs `type X =` is too cute.
Let's just do `alias X =` means structural, and `type X =` means nominal.

---

- retire c emscripten backend
- docs/done/boundary-assembly-drivers.md
- tech-dept step 9 (needs a plan)

- aggressive caching?
- docs/plans/repl-feedback.md

---

I'm wondering about "readonly lens".
In dual mode, a readonly lens would accept any kind of value (shared, owned, or lens).
And then a readwrite lens would be `mut ~lens`, distinct from `my ~lens` which would be the new way to indicate 'owned'.
A readonly lens could not be type-changed. Or swapped. And any sub-lenses must also be readonly.

Seems like a natural feature to have.

--

- [ ] web editor 'inferred types' outline should list type aliases and nominal types, with their docstrings
- [ ] we should capture docstrings on function parameters
- [ ] web editor, on edit, it replaces the inspect thing with 'loading', which is jarring. it should leave the old values until the new compiled info comes back from the worker.
- [ ] web editor, let's make mandelbrot work.
- [ ] web editor, evaluation should happen in a worker, not on the main thread.

---

Curren thrust: the platforms!
-> `derive schema` making it awesome. decode()->Input->Json
-> host bindings! gotta make a plan for it.


---

- [ ] experience of the web playground is bad
    -> should respond as soon as we have inference info
    -> then compilation info comes later

- [x] where-clauses-plan
- [/] then: effects-tracking-plan
- [ ] then: platforms pls
-> then: we can have an actually interested web sandbox yeahhhh
    -> a 'web canvas' platform
    -> a 'web chat ui' platform
-> then: perf pls
-> also: auto json serialization?
-> also: having a setup where the backend is compiled to go and the frontend is js/ts? would be so cool

AT SOME POINT
I want a way to measure the effectiveness of various models vs each other.
-> how many tokens do they use
-> what percent of my weekly allotment w/ that model does that account for?

OK lets think about a 'canvas' platfom
- could it work for (ts/htmlcanvas, wasm/htmlcanvas, glsl???, native/goidk)

There's like an 'interactive canvas' story.
I'm imagining a library that draws Mandelbrots.
And you can have an entrypoint that draws a mandelbrot to an image, using an 'image draw platform'
-> platform expects you to have a main that takes (config?, canvas) and returns ()
-> the platform does some magic on turning the config into cli args, or like an html form


A thing that I think would be cool for this platform story to unlock:
An "imageDraw" platform, that supports c/go/typescript/wasm backends
it expects the laminar app to expose a `Config` type, and a main function that looks like `(Config, ~Canvas) -> ()`
and it provides the effectful function `putPixel: (~Canvas, Int, Int, Rgb) ={BoundsError}> ()` or something.

If you build for c/go, it gives you a cli binary that accepts `Config` as cli args.
(this means that the platform ... would need some way to introspect and do logic on the concrete Config type from the laminar app, so it can construct the cli parsing logic)
If you build for wasm, it gives you a wasm binary that exports a single draw function that expects an HTMLCanvas and the javascript-ified (JS POJO) version of that `Config` type.
If you build for typescript, it gives you a js file that renders an html form version of the Config type, and an HTML Canvas.





---

- [ ] Effects tracking
- [/] A type error at compile time shouldn't block compilation. It should turn into a runtime trap() so you can be working on one part of the code without it blocking you running the program, as long as you don't exercise that code.

- [x] optimizing typescript output
    - [x] 1-plain-fns
    - [x] 2-little-lens
    - [x] bump
    - [x] deep-update
    - [x] errors
- [x] no traps thx
- [x] modules and impl
    - [x] mutual recursion
    - [x] impl
    - [x] opaque types
    - [x] method calls
- [x] is zig worth keeping around?
- [ ] ... a stdlib, string, list, vector, map, set
- [x] doing the value-passing IR for inspection / understanding
- [x] typescript target
- [x] make the web editor show you the compiled code for various things
    - [ ] get mandlebrot working once we have the ts target
    - [ ] compiling mandlebrot takes um a super long time?
    - [x] let's get a rendering for our typed IR
- [/] UI declarative explorations
    - [ ] wait until typescript target to go farther
- [x] benchmark tuning; the tail recursion thing needs work
- [ ] LSP baybeee
- [ ] c green threads
- [ ] wasm target
- [ ] glsl target
- [ ] goose lessons?
- [ ] erlang backend?
- [ ] rust backend?

---

I want a plan for effects tracking. Note that I'm not talking about full algebraic effects; I consider it similar to Exception tracking.
- builtin functions declare what side-effects they can produce, as tagged-union names (I can't think of a reason for the effect union constructors to take any arguments....)
- we infer what effects a function has based on what it calls, just like exceptions
- we need a syntax for indicating effects in a function type signature
- toplevel constants must have no effects, so they can (potentially) be comptime evaluated
- the web/ editor should show effect provenance, just like it shows exception provenance, in the "inferred types" panel.
- I have some notion of using inferred effects to make async compilation better (for typescript and c)... like maybe the platform indicates which effects are "async" or "io-like" or something... and then we know that if a function doesn't have any of those effects, it doesn't need to be a generator function (in the case of typescript)

---

---

- [x] Error provenance
- [x] in-editor outline w/ inferred types goodness
    -> then we can do error provenance

---

- EFFECT goodness. that means, we want to infer whether a function has effects. I also kinda want to know what effects it has.
- I do like the idea that 'all effects come from the platform'.
- I have the sense that we could know which effects are async-needing, allowing us to specialize on async vs not (given that async has much more scaffolding on C and JS)
- so effects would be carried around in a tagged union. A *toplevel exported function* can declare that it doesn't contain any effects. (but only if it doesn't take any functions in its arguments)

---

What would we lose if we dropped custom lens forms?
b/c we're doing a ton of work to support them.
like all of the `back` stuff could be nixed I'm pretty sure.

hmmmm I had been thinking that we'd get free memory management with it
buuuuut it seems like maybe reference counting is going to be necessary anyway,
and works fine/better.
-> ok actually resource cleanup is pretty compelling.

---

- [x] fix lexer papercuts ({x: 1 + 2}) doesn't parse
- [x] make linear IR a little more normal looking, the @ looks weird, we don't need suffixes for names that aren't shadowed
    - binary ops should be inline instead of prefix x == y, not @==(x, y)
    - let t0 = nil; let t1 = cons(4, t0); let t2 = cons(2, t1)... let's inline simple expressions and constants

- ooh what was the thing about loop/recur? I wonder if I should add that.

- alsooo what about an ocaml backend y'all

---

Roc uses ? for functions that might throw.
Do I want that?
Right now I don't require babysitting exception-throwing functions.
Which means you can add or remove an exception, and it doesn't require you to change a bunch of stuff.
Yeah I think allowing stuff to change is important.

Ok, now let's talk about "effectful functions".
-> Let's have "effectfulness" be something that is inferred, and available to you, but not something you have to go around rewriting everything over.
-> At the top level, you do have to declare what effects you expect to be using.
    -> similar to how you have to handle all exceptions, or declare which ones you allow
    -> so like you can throw if you want to
-> I do like the "platforms are the functions that provide effects"

Is an effect just .. a function?
Or do we do some kind of tag union thing as well?
(I do like the idea of being able to override the effectful calls)
(but ... you could just compile the thing against a platform that trades things out)
(is it really necessary to be able to swap out effects on the fly? prolly not.)

-> Editor can:
    -> provide inline annotations for functions that throw
    -> and for functions that have effects

oooh I really like the idea of "a type error at compile time just turns into a runtime error at use time". Type errors don't block your train of thought.

Also, let's be thinking about hot reloading.

Q: does migrating the compiler to rust or something make sense lol
it has a lot of LOC at this point lol.
I guess the first thing is to make it be a language that's at all interesting to use.
Then I can spend the tokens to migrate it.

Alllllternatively, I could ... self-host? hahaha.
ooh I could like have the IR be a communication layer maybee.

GOAL:
- don't make me rewrite a ton of stuff if I add/remove something from an inner function.
    - to that end: no async nonsense
    - exceptions are inferred
    - pure/effectful is inferred
    - #di lets you jump the hoop

---

- [x] do C and Go backends to `test`? They're not showing up in the inspect compiler web dealeio
    - ok trying to run for C and go on the examples/flow.lm, it took 25 seconds for go. thats crazy. why would it take that long. 14 seconds the second time.

- I want to be able to provide a custom eq for a type impl, not just derive eq
- I want to be able to provide a Display for a type implt, to implement Displayable
- I also want to spin some cycles on shrinking down the generated C

---

Before I publicize:
-> do I publish a non-dual mode thing?
-> is there ... a way to lower dual-mode code to pure mode?
    -> shared vbls just need to be duped all the time?
    -> yeah that kinda seems like it'd work
-> I want to switch `mut ~` to `my ~`. Do we want to switch `let mut` to `let my`?

---

Plans in motion




---

Modules ideas
-> I like imports being explicit, listed in the file
    -> module scoping? abc::def from rust, there's something nice about distinguishing from attribute access
-> I like ocaml's ability to have a different internal and external type alias?
    -> `export name :: type annotation` gives you the ability to do a different exported annotation
-> I don't like having a 'module name' that's not just the file name
-> not sure about package management yet (probably git(hub) refs to start with tbh)
-> import ... by relative path? import {} from "./". Yeah its simple.
-> opaque types

---

We need to organize our docs/ folder. Move everything that has been completed to docs/done/.

---

TOP LEVEL CONSTS pls. Also not just consts. Might as well support DI-free execution.
yeah, top level `let`s.

---

Ok my good people,
let's do exception handling now.
we're going to go with 'checked exceptions', with return-value wrapping under the hood.

What's our syntax?
Types need a syntax.
We've already got `(arg, arg, arg) ={Effect, Effect}> result`
Are we gonna glom exceptions into the effect morass?
so what if `record type = DI, union type = error`?
hmmm

```lm
type HttpError {
    NotFound(Number)
    Unauthorized(String)
}

somFn :: () ={HttpError}> Number
fn someFn(input) {
    if input < 12 {
        throw NotFound(23)
    }
    15
}

try {
    someFn(5)
} catch {
    NotFound(value) -> 10
    Unauthorized(value) -> 14
}
```

And we'd need to ... ensure that errors dont share names.
Can we be polymorphic in error kinds? sure why not.

- a `catch` must handle all elements .. hmm... Ok maybe I want polymorphic unions as welllll so that you can eliminate & include individual error constructors.

---

ooh what if i target ocaml lol
or maybe BEAMVM?

---

We also gotta get int and float and char and stuff sorted out.

---

So, pure mode should have a 'lower the typed IR to value-passing-style', so we
can look at it, and gain some intuition for "this really is linear".

---

DI not effects ideas

For the effects, let's actually just start with dependency injection, so no need for resume or abort.

3. can we resolve the non-spread elements before the spread? I would assume that record spread is most useful for dual mode shared values; but mut / plain values should definitely be supported too.
4. yeah that sounds right
6. yes please. also for record patterns, you should be able to only specify a subset of fields (the others being dropped if this is operating on a non-shared non-lens), and a ...rest form makes sense as well.
7. yeah withName would be a top-level fn. `{}` for empty record (not empty block) works for me.


5. again we'll be doing a very limited form of effects (just value map, no continuation magic)
8. leaving out the effect should mean 'inferred'. (a) ={}> c​ means pure, no effects. (a) ={Http, Fs}> c​ means the union of the Http and Fs record types, for example type Http = {get: (string) => string, put: (string, string) => string}; type Fs = {readFile: (string) => string}​. A union constructor can have a type variable that shows up in the effect position for the fn. print, input, sockets, channels, spawn, yeah those are all good candidates. we'll leave traps out of it for now.


---

- [x] restriction that lens arg be final is arbitrary
- [ ] can we return lens and nonlens data together?
- [x] can we pass in multiple lenses?
- [ ] rearrange files to make it better
- [ ] make a web playground, w/ examples and such (incl playable snake game pls)
- [x] can we do .attributes on lenses yet?
- [ ] destructure record in Pat?
- [ ] let {x,y} = ~pos?
- [ ] HOW do we deal with differnet numbers? int vs float?
    - and do we do implicit int/float conversion
    - and how do we have / and + that work on int and float
- [ ] let's add `if let Pat` for fun
- [ ] `let Cons(v) = x` if it's a sole constructor

I'd like to do some row polymorphism I thiiiink
also what do we think about effects?
is there a way to concieve of effects that lends
themselves to nice performant implementation, in the same way that lenses can be pointers?


More language wishlist:
- checked exceptions
- effortless dependency injection (#something -> get 'something' from the DI object that is transparently passed around; `inject something = value` put something into the DI object)
- what would it take to make quicksort really really fast? `arr[i],arr[j]=arr[j],arr[i]` is tricky ... unless we have ... wait for it ... dependent types??? like a proof of i != j.
    -> we could ... prepare for this, by having a notion of disjoint borrows for records. like call(~person.name, ~person.age)` being allowed.

In order to correctly `type` the DI map, do we need row polymorphism?
I'm trying to remember my most recent foray into row polymorphism, and what I liked about it.
    -> hmm I think it was like called `Rose`?

let x = {a: 1}
let y = {...x, b: 2}

let withName = (m) => {...m, name: "Yes"} // m lacks name
let setName = (m) => {...m, name = "Yes"} // m has name: string
let withoutName = (m) => {...m, -name} // m has name: a, and it's removed
let replaceName = (m) => {...m, -name = "Yes"} // m has name: a, and it's replaced with string

Yeah ok I think I can be happy with that?
hmmmmohhhhhwaittt.
const f = (g, h) => {
    g()
    h()
}
g and h might have independent effects (or DI objects)
that need to be combined in ways that make sense.
So multi-record-spread is in fact what needs doing.
hmmmm.
Ok so we can have 'all functions have a floating effect variable'
yeah so that works.

--

- [x] BTW we should allow the lens arg to be anywhere, not just the last of the fn (that's a relic of currying)

- [ ] heyyy what if instead of `mut` we call it `my` lol. So it's owned, not shared.
yeah I like that.


fn ok(my ~x) {}
type Lensers { name: string, arr: ~x }






---

Ok so we've got this dual mode setup.
How do we feel about it?
I'm going to need to try it out a bit.
Still a decent amount of `!` duping needed.
And like, a lens gives you a readonly view.
So there's a bit of a question of 'why would you need immutable data'

BUT ALSO does it result in better/faster code?

Also, what does merge sort look like?

andddd what about like a server or something?

OOF we need to dedup the parser-generator stuff


->

mandelbrot, we've done perf testing.
How about something like merge sort?    

---

let's get if/else going


I want mut not-mut.
lenses can only be done to mut vbls.
not-mut vbls are immutable and can be used any number of times
linear values must always be mut

a not-linear mut value can be passed to a not-mut.
a not-mut value can be dup()ed to be a mut.

a scalar can be passed anywhere.

---

Thinking about scattered constructors, which we currently don't support.

Like `~Some(x)`

What I think would be cool, is to allow returning scattered constructor lenses, but requiring that they be handled as scattered, instead of as thin. Is that possible? b/c it would be really cool to be able to do:

```lm
match ~find(needle, ~lst) {
    Some(one) -> (
        one := two
        ()
    )
    None -> ()
}

fn find(needle, ~lst) ~{
    match ~lst {
        [one, ...two] -> if (dup(~one) == dup(~needle)) {
            Some(one)
        } else {
            find(needle, ~two)
        }
        [] -> None
    }
}
```

That would be super cool.
But it would be invalid if someone did
```lm
match (find(1, ~x) := None) {`
    Some(one) -> invalid double use of the value
    None -> ()
}
```
So we would ... need to be able to, like, in the type system, represent that this lens can only be used scattered.
But that feels like it would introduce unreasonable complexity to the type system?



---

Do we really need _scattered vs _thin? It seems like all we're saving is a little unboxing, and the expense of rather more code?


For handleResponse, we could inline the final assignments and save the tmp variables v47, v48, v49. Is there a structured approach that would avoid producing those tmp variables in the first place?

let's have a plan for Arrays?

---

Vector support!
-> I should write up the builtins for the evalTypeed thing, and then ask AI to bring it to go & c.



----

Cleanup of the generated go:
- `var` hoisting seems uselessss
- `type L0 = float64` is useless why would you even do that
- let's do better type names, `L1` should be like float3tuple or something
- `L2` can be named after the first variable that uses it, in this case `state`

```
Ok so
this:
next = handleResponse(nil, input_2, L10{item0: L9{read: ((min_max_lastGuess).item0).read}, item1: L9{read: ((min_max_lastGuess).item1).read}, item2: L9{read: ((min_max_lastGuess).item2).read}})
should just be
next = handleResponse(nil, input_2, min_max_lastGuess)

We've got some places where `~(min, max, lastGuess)` is being passed along verbatim
so instead of 
L10{item0: L9{read: ((min_max_lastGuess).item0).read}, item1: L9{read: ((min_max_lastGuess).item1).read}, item2: L9{read: ((min_max_lastGuess).item2).read}}
we can just do
min_max_lastGuess

same with
next = nextGuess(nil, v5, L10{item0: L9{read: ((state).item0).read}, item1: L9{read: ((state).item1).read}, item2: L9{read: ((state).item2).read}})
we can just pass `state`, there's no reason to unpack and repack it.

in handleResponse, `v49 =` could be replaced by `*((state).item0).read =`, right?

```


---

- c is maybe mostly working? or largely idk
- do the 'remove manual, aslens is plenty' thing
- get typescript as a target going
- then get wasm as a target going
- then maybe go

---

Next steps:
- type alias & unions
- keep going on go
- then bring c up to speed


---

Feedback:

from systematic, line 557: 2 definitely shouldn't need to be put on the heap. Why are we doing that?

Ahhhh I'm realizing that 2 can be a lens, and so neads to be on the heap. Makes sense.


---

So, what if I ... want to be able to make a little cli.

---

Ok, had codex do a ton of stuff
- a type checker
- monomorphizing to c

---

Pointers, passing all the things I throw at them.
Loving how heap allocation is working.

---

Ok folks, we have liftoff!

Something to think about:
-> do we need to bring back closures? probably. But only for "things owned by stacks we have access to".
-> So like, bindings that are stack pointers.

... so yeah we need to close. How to do it?
-> we can close over things that are stack-declared in scope.

-> ctx.scope needs to know type

---


Pointer (lmp) ... I want to verify the input/output expectations with the non-pointer version

b/c I think

let x = ~(a, b)
... what does that turn into?

let &x = &(a, b)?
that means it's a compound pointer?
idk if that is something I can support just yet.
but it sounds like I'll need to.

---

So we've got .test.lm that handles the full flow.test.lm
and systematic.test.lm

Now I'm trying pointers. .lmp will be pointerfied

---

Ok so.
I could really write a blog post about the runtime characteristics.
BUT ALSO
I could make a version of decompose + eval that are more pointer-based
because that sounds rad
I would want to set it up in such a way that I could feasibly like use
a flat array instead of nested lookups. that would be so cool.
not sure if that's possible though. or how much clairvoyance that
would require.

---

Guess my number, lookin rad.
-> I really need record syntax
-> it would be really cool if (~state) -> print(!state.name) worked, where attribute access does an instaborrow.

So qurstion.
Should I look into C now?

OK so for c, we'd probably have to do a bunch of onthefly structs and stuff, for the tuples.
we'll also need real inference and stuff to know types of all vbls.
BUT
before we do that, we could do like a pseudo-c
that has like a stack and stuff.
hmmmmmmmmmmmmmm
maybe a VM then
an assembly?
or just an IR with explicit stack locations?

---

Games I can try for a demo:
- snake (text output, union input)
- guess my number
- tictactoe
- pokemon battle

---

Now, that's what I call music.

Next up: can we make ourselves a game?
After that: what would it look like to translate this to c?
orrr let's try zig maybe idk

-> The Approach:

-> Take a basic example
-> Translate the IR to zig by hand
-> see if it makes sense.

OR
-> translate the IR to js by hand
-> ask ai to turn it into zig


```lm
fn inc(~x) {x := x + 1}
{
    let x = 5
    inc(~x)
    x
}
```

```ts
function inc(x): [null,number] {
    x = x + 1
    return [null, x]
}

function main() {
    let x = 5
    let [r1, l2] = inc(x)
    x = l2
    console.log(x)
}
```

OR

```c
void inc(int* x) {
    *x = *x + 1;
}

void main() {
    int x = 5;
    inc(&x);
    printf("%d", x);
}
```

Q: do I need to worry about memory representation now??

```c
void* fst(void*[2] tuple) {
    return tuple[0]
}

void main() {
    int x_1 = 1;
    int x_2 = 2;
    int*[2] x = {&x_1, &x_2};
    int* y = fst(&x)
}
```






---

Ok I think this is what Im' going to say.
IF you have a fn with a lens arg and an aslens body, the resolved value of the aslens must be
a replacement for the whole input lens

---

oooh ok so figuring out how to do their "nice file" example, which they were unable to achieve
due to the presence of the "world" argument (required by linear haskell).
So I was like "I wonder if I can do that" and I can!

intersetingly it requires bundling the world into the new lens

```lm
fn useFile(name, ~w) ~{
    lens (fd, _) <- (openFile(name, ~w), w)
    closeFile(fd)
}
```

Hmmmmm. OK SO:
Semantically:
-> `~useFile(name, ~w)` at the callsite is going to say "OK w is borrowed for the duration of the returned lens"
As well it should.
BUT in this case ... it doesn't need to be?

Options include:
-> have a different syntax like ~~w or something, which indicates that:
    -> the return value of this function includes the provided lens back to you.
This obviously can't be used for any functions that actually give you a lens into another lens.
It only makes sense for that kind of "world-modifying thing".

IDEA: what about methods on objects? I'm thinking

`let file = ~world.useFile("example.txt")`

only (maybe) makes sense for functions that don't need to consume the world.

Yeah this is where actual type inference is necessary.
Because that function could be
useFile(~self, string) -> A/A'
useFile(self, string) -> A/A'
and we can't indicate syntactically which it directly is.
BUT ALSO it could be this special third thing
useFile(~~self, string) -> A/A'
but like, what's the purpose of 'world' in linear haskell?

NOTE: the `world` argument is important, because haskell doesn't guarantee sequential processing
of adjacent statements. And so if you want deterministic ordering of side effects, you need
the threaded variable.
ok that's fine.

I still want to figure out the w issue


---

Next up:
- [x] make a fixture snapshot dealio
- [x] much better pretty printing is needed. stringify needs a leg up.
- [x] zed ext for syntax highlighting
- [x] process the rest of flow.test.lm

---

When trying out a lens match with no lens arg, I'm realizing I'm missing something.

let f = fn (side, ~(a, b)) ~(match side {
    Left -> a
    Right -> b
})
my match expects to flow back up through the case pattern, but that's not right
OH But actually its fine? we can just ignore it.
So: a funny thing with me only having one scope ever ... calling the cleanup function, the fn arg is allowed to overwrite the containing scope vbl.
This seems like ... something I should fix.
-> have a different arg to the fn
-> then do a swap(pat, vbl)
-> yeah that feels better.
-> and then I can do real scope management, which is very important

---

A note about lens unions: they can't work.
like `let some = (~x) => ~Some(x)`
Because if the value you get on the backend is `None`, you can't get an `x` out of it, and you're toast. The original x is gone, has been given away.
Now you could do a manual `let some = (default, ~x) => @(Some(x), opt => match opt { Some(x) -> x; None -> default })`, but that's you doing it yourself.

Noice. Ok so the manual route is validated.

---

Let's try using an IR.
-> ok let's talk about unique variables.
debruijn indices yo. maybe I guess.
IR gonna have:
-> a human name that it was known by, maybe
-> a unique index

---

Ok so I'm diving into multi-scoping.
Thought being:
-> what if, instead of passing around the gamma number (via ctx.scopes.length),
    -> we had the /names themselves/ know which scope they belonged to.
    SO: `lensToTS` gives me names that know what scopes they're in.
    `let` adds things to ctx.scopes.

OK so we should do new wraps for let value blocks too ... any block gets its own scope, really. but let scopes can access higher scopes, while function blocks ... probably shouldn't.

Ok here's a comprehensive strategy:
-> if `a` is a lens, then we can deal with an outer scope
-> if `a` is not a lens, then it must have been moved into this scope.

Function bodies can only receive moves.

(btw in their impl, toplevel fns can be called any number of times, but local fns are linear variables)

So my question ... I'm like "how do you make a local function that can be called multiple times",
or maybe "what is the type-level distinction between a toplevel defn and a local defn", and can you
promote a local defn?


I ... think I might need to rewrite the whole tots generation stuff.
I want it to be a lot more ... concerted, now that I mostly know what's going on.

BUT actually before I solve the scope stuff, I can do more of these demos.


---

Next steps on laminar:
-> update their flow.fl to my syntax
-> with tests
-> and comments explaining it all

Once I have all of their tests passing, I can make the followup "here's what linear/flow looks and acts like" because I can be confident in my understanding.

MULTI ARG:
Big question: about about allowing multiple lenses?
Basically, behind the scenes we would conceptually represent that as a tuple of lenses.
ALTHOUGH we can achieve the same thing by explicitly using a tuple of lenses in the moment, so why bother with the charade?
ok.
SO I just need to support 'multiple non-lens args', with the one on the end might be a lens arg.

---

haskelly syntax ... will take a bit of rejiggering
(postponing for now)

---

DSL Status:

- [x] self-lexer -> json.cst -> json-parser.ts
- [x] self-lexer -> self.cst -> self-lexer.ts
- [x] laminar.cst yes please
- [x] configs so we can specify "reserved words"
    - [x] actually use it
- [-] make it so I can put a type annotation after a rule name to simplify things
    - [x] last mile
    - [ ] ooh turns out I might want to be able to have 'more complex colons'
        - like `?:` for example. this would also be like a config option.
        - or `::`
        - anddddd do we want to be able to specify the `listOrder`? like precedence stuff?
        - and what list types can collapse into others?
        - [ ] ignoring this for now
- [ ] allow more rule types in more places, like regex inline
- [x] regex inline thx (id only tho, not op...)
- [ ] allow double duty `{\n;`, means that if both \n and ; show up in the same list, we merge, and \n wins

Q: what about indentation
seems like it might be a thing.
I kinda want to be able to parse the haskellish stuff.
BUT not enough to actually do it.

Q: so, what about "reserved words". Seems like I ought to support that.
so like, `id` and `op` would match anything that's not a reserved word. Pretty simple.

How to declare?
-> some pragma of some sort?
-> like `@reserve {}`
-> then we could have other pragmas for other config stuff.
-> could also have like toml frontmatter or something
--> OOH it could be an error to do an explicit match on something that's not reserved?
YEAH that sounds great. (but you could turn it off)
ALTERNATIVELY we could just use all the explicit matches to infer what's reserved?
-> hmmmm my have a default for that? Some languages will want to be a little squirly.
-> hm yeah let's have you list things out, and then WARN if you match on something that's not reserved?
-> let's have a "nonreserved:" for things that you will match on, but aren't reserved. I like that. then we can error on violation.
-> could be nice to have a script that spits out all your reserved words

--

side quest: DSL

Q: regex?
-> is there a way to lex regex without doing full js parsing along the way? I don't really think so.
-> we could have `re"regex literal"` and that'll work fine

Q: JSX vs <t,vbls>?
-> I'm thinking we'll need like <::> table syntax for one or the other ... which is a shame.

Q: single-quoted string?
-> should be a config option

Q: efficiency?
-> let's do fast failure (wrong # of items in a list, wrong literals somewhere in the list)

Q: suffixes?
-> name:**Rule means "rule gets a list, but doesnt have to consume all of it, because we're matching multiple times"

Q: binops?
-> hmmmm could be something like ...

Q: more complex functions than we want inline?
-> could have js code literals, like function name() {body} that we just stringify back into it? could be fun though.

Q: wanting to reasonable parse and regurgitate js makes me think more about newlines vs commas in lists.

options:

1. lists have a 'newline' flag, which indicates whether the first break was a newline/semicolon or a comma. When printing, we check this flag. This is probably the least change right now. it continues the collapsing of separators, but in a way that js can handle for the most part.
2. we refuse to collapse separators. We say that a ;-separated list is different from a ,-separated list, which may even be different from a \n-separated list. hmm naw it's just those two. so ;\n is collapsed to ;, ,\n still means ,, but bare \n is treated as ; for asi goodness.
   Honestly that seems like a reasonable idea.
   Q: what do we do with a single-item list? or a zero-item list? it has to default in some direction. Let's go with ,, and the parser can make different choices.
   ALSO: this means we could have a list [a,b,c;d,e,f], right? What do we do with that?
3. we say that [a,b,c;d,e,f] is `["[", [";", [",", "a", ...]]]`
   So a `[` by itself only has a single child. it has no notion of a separator. This makes our DSL much more verbose. BUT we could pun it with `["[," ...]` or `["[;" ...]` or even `["[\n" ...]`. ooh we could also pun `["[ " ...]`. Honestly thats attractive. we could also do `["[;\n" ...]` to indicate that both are acceptable.

Ok I'm leaning toward 3, as it errs on the side of expressiveness, which I like. It also feels like it can open up the door for indent-based parsing, with like a `["\n\t" ...]` or similar

Q: comman-newline shouldn't be squished into newline
but comma-semicolon should drop the trailing comma.

Ok bigger question.
Where do newlines go in the scheme of things.

, < ;
' ' < ,
'' < ' '

1,2,3
4,5,6 -> should be `['\n' [',' 1 2 3] [',' 4 5 6]]`

BUT

1,2,3,
4,5,6 -> should be `[',' 1 2 3 4 5 6]`

Does that mean we should just special case
collapsing a newline after another spacer

Trailing colon ...

1,2,3:, ... does that just get dropped? sure.

--

AH I need more disciplined scope handling.
Like, reading something out of the containing scope ... wait ... don't we just say that's not allowed?

-> immediate next step: get all their examples running
-> possible side quest; should I make a parser for their syntax?
-> could be interesting to make an indent-sensitive parser
-> we'd need some kind of 'indent-kind' list I imagine,
and it would be ... hmm
( ) child of ' '?
( ) child of '\n'?
honestly having it be a child of ' ' seems like the right call.
you're going along parsing stuff.

-> nother side quest: making a DSL for parsing.
-> I want ... generated typescript? of some sort.
-> but like maybe we're generating types?
-> so the question is, can we source map it? should be able to.
-> also, can we make it not obnoxiously long?
-> can turn it into like a dsl, but with type assertions
-> do we make a DSL for the DSL for parsing?
-> maybe we just make the human-readable dsl
-> and write it in that. that's nice.

```
Linear {
    ["" ...children:*] -> parseOp(children)
    ["\"" head:id ...interp:(value:Linear tail:id)] -> {head: head.text, interp}
    ["{" child:Linear] -> child
    ["{" ...block:*Block] -> block
    ["("] -> ({type: 'const', value: null})
    ["(" one:Linear] -> one
    ["(" ...items:Linear] -> ({type: "tuple", items})
    [" " one:Linear] -> one
    [" " "match" value:Linear ["{" ...cases:LinearCase]] -> ({type: "case", value, cases})
    // if the fncall has a no binding, then the bindings are splatted in.
    [" " "fn" Ann(["(" ...args:FnArg]) body:FnBody] -> ({type: "fn", args, ann, body})
    [" " lens:Lens ":=" ...value:*Linear] -> ({type: "assign", lens, value})
    [" " left:Linear ...right:(op:op right:Linear)] -> partition(left, right)
}

FnBody {
    ["" "~" ...lens:*Lens] -> ({type: "lens", lens})
    ["{" one:Term] -> one
    ["{" ...block:*Block] -> block
    one:Linear -> Linear
}

// A fn allows optional bindings
Ann(inner) {
    [": " inner ann:Type]
    inner
}

LinearCase {
    [" " pat:Pat "=>" ...body:*Linear] -> ({pat, body})
}

Block {
    ["{" [" " "let" pat:Pat "=" ...value:*Term] ...body:*Block] -> ({type: "let", pat, value, body})
    ["{" value:Term ...body:*Block] => ({type: "let", pat: {type: "tuple", items: []}, value, body})
}

Pat {
    text:id -> ({type: "id", text: text.text})
    ["" "~" inner:Pat] -> ({type: "lens", inner})
    ["" name:id ["(" ...args:Pat]] -> ({type: "constructor", name: name.text, args})
    ["(" ...items:Pat] -> ({type: "tuple", items})
}
```

```
let out = 2
fn ok(x) {
    out := x
}
ok(4)
```

is that allowed?
I thiiink I would disallow it. like the fn would capture it,
so its dead to the outside world.

I WANT full sourcemapping, so errors can be more targetted
ALSO a nice way to write tests would be to have a value
that is a log array, so we can add to it at points (mutating it)
and then assert that the order is correct at the end.

Next steps:

Actually, let's formalize our pseudocode.
the GET/RECV/TEE/TEE2/WRAP stuff
and we can output that, and like, audit that.

- [.] lens x <- y // how do it?
    - [x] basic
    - [x] some error cases
    - [x] update a passed in lens in the destructor
    - working on it
- [ ] case make it work for term->lin
- [ ] split {} {} // fst() snd()
- [ ] figure out ... lens terms broadly
- [ ] case make it work for term->lens

I want to be representing lenses as a thing with a cleanup.
I think there's a cleaner way to do this.
I think once we get into let and case inside lens terms, we'll really need to be disciplined
instead of current loosy goosy.

--

```
fn dropper(a) ~{
    lens b <- a
    ...
}
->
fn dropper(arg) {
    recv(arg, "a")
    return [
        get("a"),
        (res) => {
            recv(res, "b")
            ...
        }
    ]
}
```

--

Ok let's talk about the full syntax. Because, interestingly,
doing

```
incand :: ~Int -> ~Int
incand ~x =
    x := x + 1
    ~x
```

gives me a `can't do ~x there`.
BUT we can do

```
incand :: ~Int -> Int
incand ~x =
    x := x + 1
    20
```

--

definitions:

- lin = linear term
- lens = lens term
- vbl = variable identifier
- term = lin | ~lens

pat
---

vbl
(pat, pat)
()

lin
---

```
vbl
lens := lin
unlens lens in lin
let pat = lin in lin
let pat = ~lens in lin
fn(pat) => lin
fn(pat) => ~lens
lin(lin)
lin(~lens)
(lin, lin)
()
Left(lin)
Right(lin)
case lin
    Left(pat) -> lin
    Right(pat) -> lin
case ~lens
    Left(pat) -> lin
    Right(pat) -> lin
false(term) ???
lin & lin // SPLIT
fst(lin)
snd(lin)
true(lin)
promote??discard??copy??derelict??
```

lens
----

```
vbl
aslens vbl <- lin in lin
let pat = lin in lens
let pat = ~lens in lens
lin(lin)
lin(~lens)
(lens, lens)
()
case lin
    Left(pat) -> lens
    Right(pat) -> lens
case ~lens
    Left(pat) -> lens
    Right(pat) -> lens
false(term)
```

both
----

```
vbl
let pat = term in both
lin(term)
(both, both)
()
case term
    Left(pat) -> both
    Right(pat) -> both
false(term)
```

I think `false` is like `throw` or something.

Some thoughts:

- the lens language supports tuples, but not left/right
- function calls are one or the other depending probably on their return value?
- in the paper, there's no such thing as fn(~x) => ... all fn args are bare variables. I assume they adopted the ~ in a fn pat for clarity and ease of inference?

AH OK SO

```
incand ~x =
    ~(let () = x := x + 1
      x)
```

SHOULD be admitted by the language. the compiler doesn't implement it though.

So what about

let x = ~y
x

can't do that, because x needs to send a value back into y.

let x = ~y
x := 2

works.

So:

- "if a function accepts a ~lens as its argument, the function must provide a value back to it"
  -> that's not quite true. it can ignore it, or swap it
- Q: can you call a function with one lens, and return an unrelated one?
    - this is allowed by the syntax:
        - unrelated ~x = ~(let y = 2 in y)

something I'm trying to make happen:

adds2 ~x = ~(x + 2)

what do I think will happen?

well the thing I want it translated into is something like:

adds2 = \x -> (2, \resv -> resv + 2)

What would it mean for a ~lens to be a literal, like ~2?
its non-updatable. so yeah none of that.

```
Conceptually. if we have (A/B) -> C
that becomes
(A) => [C, B]

and if we expand that
(~x) => t
becomes
(x) => [t, get('x')]

and then, if we talk about a pair
(~(x, y)) => t
becomes
((x, y)) => [t, (get('x'), get('y'))]

## OK NOW let's talk about lenses on the way back ##

(A/B) -> C/D
that becomes
(A) => [C, D => B]

(~(x, y)) => ~x
becomes
((x, y)) => [x, nx => (nx, y)]
so that's like

((x, y)) => [(y, x), value => recv(value, 'x'); (get('x'), get('y'))]

logically, "the returned lens" needs to know about itself in terms of ... something.

let's try swap

(~(x, y)) => ~(y, x)
-->
((x, y)) => [t, value => recv(value, ['y', 'x']); (get('x'), get('y'))]

and swap2

(~(x, (y, z))) => ~(x, z)
-->
((x, (y, z))) => [t, value => recv(value, ['x', 'z']); (get('x'), (get('y'), get('z')))]

so that works for trivial constructions of lenses.


OK let's try using a lens here folks.

useIncd () =
    let x = 5
    inc ~x
    x - 1
->
useIncd () =
    recv(5, 'x')
    let () = tee(inc(get('x')), 'x')
    get('x') - 1

calling a function with a lens `a(~b)` turns into `tee(a(get('b')), 'b')`
where
tee ((a, b), c) = recv(b, c); a

useMore () =
    let x = (5, 6)
    inc ~(fst ~x)
    let (a, b) = x
    a + b * 2
->
useMore () =
    recv((5, 6), 'x')
    tee2(fst(get('x')), tmp1 => tee(inc(get(tmp1)), tmp1), 'x')
    recv(get('x'), ['a', 'b'])
    get('a') + get('b') * 2

tee2 ((value, next), target, as) =
    tmp = genid()
    recv(value, tmp)
    final = target(tmp)
    recv(next(get(tmp)), as)
    final



fn fst(arg) {
    recv(arg, ['a', 'b'])
    return [get('a'), (v) => {
        recv(recv(v, 'a'), []);
        return [get('a'), get('b')]
    }]
}
recv([1,10], 'x')
tee2(fst(get('x')), tmp1 => recv(5, tmp1))
get('x')

x := 5
tee2('x', tmp1 => recv(5, tmp1))
1


{
    recv([1,[10,1]], 'x')
    tee2(snd(get('x')), tmp1 => {
        // get(tmp1) is the return value of snd
        // put(tmp1) is how you send a new value back to the continuation
        return tee2(fst(get(tmp1)), tmp2 => {
            return tee(inc(get(tmp2)), tmp2)
        }, tmp1)
    }, 'x')

}

fn inc(arg) {
    recv(arg, 'c');
    retunr [recv(get('c') + 1, 'c'), get('c')];
}

fn fst(arg) {
    recv(arg, ['a', 'b'])
    return [get('a'), (v) => {
        recv(recv(v, 'a'), []);
        return [get('a'), get('b')]
    }]
}

fn snd(arg) {
    recv(arg, ['a', 'b'])
    return [get('b'), (v) => {
        recv(recv(v, 'b'), []);
        return [get('a'), get('b')]
    }]
}




fstsnd2 = \() ->
    case snd (1 :: Int, 2 :: Int) of (b, res2) ->
    case fst (3 :: Int, 4 :: Int) of (b0, res20) ->
    case fst (b, b0) of (b1, res21) ->
    case inc b1 of (b2, res22) ->
    case res21 res22 of (tres, tres0) ->
    case b2 of () -> (res2 tres, res20 tres0)












QUestions:

    inner () =
        let m = 2
        let x = \x -> x + (dup ~m)
        x m
    -> is it a fundamental limitation that you can't bring a lens into a function?

    unlens x in t <- I'm not sure what `t` is supposed to mean here.
    what are the semantics

    they are sloppy about not wrapping lens function bodies in ~()

    I think the `lens x <- y in z` needs to consume(x) at some point in z. They have `use := λa : A. lens x ← a in x` on page 17. Yeah, page 15's definition of lens specifies that z needs to consume x.


ok frustrating that they don't implement really any logic in lens-world.
Some NOT IMPLEMENTED things

~(case ...)

one ~x =
    ~(let () = x := x + 1
    x)

two ~x =
    let y = ~x
    y := 4

three ~x =
    ~4

a COMPILER BUG

swap2 :: (a,b)/(a,b) -> ~(a, a)
swap2 ~(x, y) = ~(x, x)
-- turns into --
swap2 = \(x, y) -> ((x, ()), \resv -> case resv of (tres, tres0) -> (tres0, y))

the first part of the return value (x, ()) is expected to have type (a, a)

callnul2 :: ~Int -> ~()
callnul2 ~inputv = ~(makenul ())
-- turns into --
callnul2 = \inputv -> case makenul () of (ab, ares) -> case ares () of () -> (ab, \resv -> case inputv resv of v -> v)

pretty sure you're not supposed to be calling `inputv` as a function

wow this is also bug

callnul :: ~Int -> ~(Int, ())
callnul ~inputv = ~(inputv, makenul ())
-- turns into --
callnul = \inputv -> case makenul () of
  (ab, ares) -> case ares () of
    () -> ((inputv, ab), \resv -> case resv of (tres, tres0) -> case () tres0 of () -> tres)

Can't be calling () a unit as a function



```

========

========

=========
--

Ok thinking about impl.

variable access `x` is the same as `x := ()`
which is why `x := x + 2` evaluates to `()`
because it's `x := (x := ()) + 2`

OK let's write some assembly/

```
inc :: ~Int -> ()
inc ~x = x := x + 1

fn inc(ctx) {
    return [swap('x', swap('x', null) + 1), swap('x', null)]
}

fn trade(ctx) {
    // a ~ literal can ONLY contain
    // - variable names
    // - function calls *that return lenses*
    // forbidden, at least by this impl:
    // - literal values
    // - functions that don't return lenses

    return [swap('x', inc)]

}

```

--

Let's talk brass tacks.

defined as linear
you might:

- have a lens arg
- have a lens result
  there are 4 combos of these

```
(a/b) -> c   :: a -> (c, b) ;; you produce the value going back immediately
(a/b) -> c/d :: a -> (c, d -> b) ;; you produce the value in a thunk
(a)   -> b/c :: a -> (b, c -> ())
(a)   -> b   :: a -> b
```

If you call a fn that takes a lense.

```
(a/b) -> c
```

you're expected to pass back that lense... right?

```
let x = ~y
```

if y is already a lens term ... if not, there's nothing for it.

rules: "Only the last parameter in a fn can use a flow pattern"
... hmm need to think about why that would be

So the CPS translation is one way to do it.
if I have full control (not liquid haskell constraints),
it seems like there would be a more direct way to do it.

--
THINGS that are called 'out of scope'

- let z = ~x
- ~2
- let (a, b) = ~x // which is a direct example from the paper

Something that confuses me is the 'promotion' of a linear term to a lens term.
You can do

```
add1 y =
    inc ~y
    y
```

I feel like for ergonimics, I would want primitives to be 'dup on use'.
OR maybe have some simple syntax sugar for `dup(~x)`. maybe +x

---

q: do we want to support 'enforced semicolons'?
like two modes, one where you don't need semicolons, but multiline things can't be hanging.
I guess it's like asi somewhat. but opt-in

OK so we're fine with parsing.
and we have some basic evaluation. very cool.

question on everyone's lips is:

- do I try to do a linear type checker?
- or do I go straight for the flow dealio
- right now my scope eval is a lil nuts

ok lets make our evaluator obey linearity

I find myself frustrated with the notation.

They say
We introduce the notation Γ1 ⊢ t : A ⊣ Γ2 for flow typing judgements to be interpreted as lenses of the form (Γ◦1 , Γ◦2) → (A, 1).

BUT then they use that form for the general case, where 't' might well contain lenses that perform updates on the context.

Ok looking at the liquid haskell compiled output ... it looks like:

"a function that takes a lens must return a pair"
and on the way back, we're looking at CPS of some sort.
IF the return type is a lens, the second item is a lambda.
IS that true?

if a function doesn't touch lenses, then it doesnt need the tuple.

this does mean we have a 'what color is your function' situation, right?
And it means that we can't abstract over the lensedness of things.
this seems like a fine restriction though.

ok BUT you can do lens shenanigans inside a function without anyone knowing. Which seems useful.
