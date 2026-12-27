/**
 * Programs that throw and catch (docs/done/exceptions-plan.md). Lens cleanups print, so the output
 * says in what order they ran on the way out. Every backend must print and return the same.
 */
const dual = (
    source: string,
) => `// Fixture logging is best effort. The harness compares all emitted output.
fn recordOutput(text) {try {print(text)} catch {IoError(_) -> ()}}
${source}`;

export const throwsSamples: { name: string; source: string }[] = [
    {
        name: 'the example at the top of the plan',
        source: dual(`alias HttpError = [NotFound(Int), Unauthorized(String)]

someFn :: (Int) ={HttpError}> Int
fn someFn(input) {
    if input < 12 { throw NotFound(23) } else { () }
    15
}

fn fetch(input) {
    try {
        someFn(input)
    } catch {
        NotFound(value) -> value
        Unauthorized(_) -> 14
    }
}
(fetch(5), fetch(20))
`),
    },
    {
        name: 'a partial catch passes the rest through two layers',
        source: dual(`fn fail(n) {
    if n < 1 { throw A(10) } else if n < 2 { throw B("two") } else if n < 3 { throw C } else { n * 1 }
}
fn middle(n) {
    try {
        "\${fail(n)}"
    } catch {
        B(why) -> "middle caught \${why}"
    }
}
fn outer(n) {
    try {
        middle(n)
    } catch {
        A(v) -> "outer caught A \${v}"
        C -> "outer caught C"
    }
}
(outer(0), outer(1), outer(2), outer(3))
`),
    },
    {
        name: 'a rest arm rethrows, and an arm throws',
        source: dual(`fn fail(n) {
    if n < 1 { throw A } else if n < 2 { throw B(1) } else { n * 1 }
}
fn again(n) {
    try { fail(n) } catch {
        A -> throw C(7)
        ...rest -> throw rest
    }
}
fn run(n) {
    try { again(n) } catch {
        C(v) -> v
        B(v) -> v + 100
    }
}
(run(0), run(1), run(2))
`),
    },
    {
        name: 'a payload pattern that does not always match',
        source: dual(`fn fail(n) { throw A(n) }
fn run(n) {
    try {
        try { fail(n) } catch {
            A(1) -> 10
        }
    } catch {
        A(v) -> v * 100
    }
}
(run(1), run(2))
`),
    },
    {
        name: 'cleanups run innermost first on the way out',
        source: dual(`fn noisy(label, mut n) ~{
    lens x <- n
    recordOutput("end \${label} \${x}")
}
fn deep(stop) {
    let a = ~noisy("a", 1)
    let b = ~noisy("b", 2)
    if stop { throw Stop } else { () }
    a := 10
    b := 20
    ()
}
fn run(stop) {
    let c = ~noisy("outer", 0)
    try {
        deep(stop)
        c := 1
        ()
    } catch {
        Stop -> {
            c := 2
            ()
        }
    }
    dup(~c)
}
(run(true), run(false))
`),
    },
    {
        name: 'writes made before a throw stay',
        source: dual(`fn store(mut ~v, n) {
    v[0] := n + 0
    if n > 5 { throw Big(n) } else { () }
    v[1] := n + 0
    ()
}
fn run(n) {
    let mut v = [:0, 0:]
    let caught = try {
        store(~v, n)
        0
    } catch {
        Big(size) -> size
    }
    (caught, v)
}
(run(3), run(9))
`),
    },
    {
        name: 'a throw through a borrowed match rebuilds the owner',
        source: dual(`type Pair = [Pair(Int, String)]
fn poke(mut ~pair, n) {
    match ~pair {
        Pair(count, label) -> {
            count := n + 0
            if n > 5 { throw Big } else { () }
            label := "small"
            ()
        }
    }
}
fn run(n) {
    let mut p = Pair(0, "none")
    try { poke(~p, n) } catch {
        Big -> ()
    }
    match p {
        Pair(count, label) -> "\${count} \${label}"
    }
}
(run(1), run(9))
`),
    },
    {
        name: 'a catch refills what the body emptied',
        source: dual(`fn double(n) { if n > 5 { throw Big } else { n * 2 } }
fn run(n) {
    let mut x = n + 0
    try {
        x := double(x)
        ()
    } catch {
        Big -> {
            x := 0
            ()
        }
    }
    x
}
(run(2), run(9))
`),
    },
    {
        name: 'both paths finish a linear value',
        source: dual(`type linear Conn = [Conn(Int)]
fn finish(mut c) {
    match c {
        Conn(n) -> recordOutput("closed \${n}")
    }
}
fn check(n) { if n > 5 { throw Big } else { () } }
fn run(n) {
    let mut c = Conn(n + 0)
    try {
        check(n)
        recordOutput("passed")
        finish(c)
    } catch {
        Big -> {
            recordOutput("failed")
            finish(c)
        }
    }
}
{
    run(1)
    run(9)
}
`),
    },
    {
        name: 'heap values in scope are dropped on the way out',
        source: dual(`type List2 = [Nil, Link(String, List2)]
fn check(n) { if n > 2 { throw Deep("at \${n}") } else { () } }
fn build(n, mut acc) {
    let note = "note \${n}"
    let mut extra = [:"extra \${n}", "x":]
    check(n)
    build(n + 1, List2.Link("link \${note}", acc))
}
fn temporaries(n) {
    ([:"a \${n}":], "b \${n}", check(n), [:"c":])
}
fn run(n) {
    try {
        let _ = temporaries(n)
        let _ = build(0, List2.Nil)
        "none"
    } catch {
        Deep(message) -> message
    }
}
(run(1), run(9))
`),
    },
    {
        name: 'one higher-order function with a pure and a throwing callback',
        source: dual(`fn twice(f, n) {
    let first = f(n)
    f(first)
}
fn safe(f, n) {
    try { twice(f, n) } catch {
        _ -> 0 - 1
    }
}
(
    twice(fn (x) { x * 2 }, 3),
    safe(fn (x) { if x > 5 { throw Big } else { x * 2 } }, 3),
    safe(fn (x) { if x > 100 { throw Big } else { x * 2 } }, 3),
)
`),
    },
    {
        name: 'an owned lens captured by a closure that throws ends once',
        source: dual(`fn noisy(mut n) ~{
    lens x <- n
    recordOutput("ended \${x}")
}
fn run(stop) {
    let a = ~noisy(5)
    let mut task = fn () {
        a := 6
        if stop { throw Stop } else { () }
    }
    try { task() } catch {
        Stop -> recordOutput("caught")
    }
}
{
    run(true)
    run(false)
}
`),
    },
    {
        name: 'a moved owned lens ends where it is taken',
        source: dual(`fn noisy(label) ~{
    lens x <- label
    recordOutput("ended \${x}")
}
fn consume(own ~h, stop) {
    if stop { throw Stop } else { () }
    h := "used"
    ()
}
fn run(early, stop) {
    try {
        let h = ~noisy("h")
        if early { throw Early } else { () }
        consume(~h, stop)
        recordOutput("done")
    } catch {
        Stop -> recordOutput("stopped")
        Early -> recordOutput("early")
    }
}
{
    run(false, false)
    run(false, true)
    run(true, false)
}
`),
    },
    {
        name: 'errors and dependencies together',
        source: dual(`fn check(n) { if n > #limit() { throw Over(n) } else { n * 1 } }
fn limit() { 5 }
fn run(n) {
    inject limit = limit
    try { check(n) } catch {
        Over(v) -> v * 100
    }
}
(run(1), run(9))
`),
    },
    {
        name: 'recursion that throws from the bottom',
        source: dual(`fn count(n) {
    if n > 50 { throw Bottom(n) } else { count(n + 1) + 1 }
}
try { count(0) } catch {
    Bottom(n) -> n
}
`),
    },
    {
        name: 'a tuple lens parameter is written back on the way out',
        source: dual(`fn check(n) { if n > 5 { throw Big } else { () } }
fn bump(mut ~(a, b), n) {
    a := n + 0
    check(n)
    b := n + 0
    ()
}
fn run(n) {
    let mut pair = (0, 0)
    try { bump(~pair, n) } catch {
        Big -> ()
    }
    pair
}
(run(3), run(9))
`),
    },
    {
        name: 'a record field lens keeps what was written before a throw',
        source: dual(`fn check(n) { if n > 5 { throw Big } else { () } }
fn grow(mut ~world, n) {
    world.count := n + 0
    world.names[0] := "seen \${n}"
    check(n)
    world.count := n * 2
    ()
}
fn run(n) {
    let mut world = {count: 0, names: [:"none":]}
    try { grow(~world, n) } catch {
        Big -> ()
    }
    "\${dup(~world.count)} \${dup(~world.names[0])}"
}
(run(3), run(9))
`),
    },
    {
        name: 'a lens producer that throws before it yields',
        source: dual(`fn check(n) { if n > 5 { throw Big } else { () } }
fn checked(n) {
    check(n)
    n + 100
}
fn opened(n) ~{
    lens x <- checked(n)
    recordOutput("closed \${x}")
}
fn run(n) {
    try {
        let h = ~opened(n)
        recordOutput("using \${dup(~h)}")
    } catch {
        Big -> recordOutput("never opened \${n}")
    }
}
{
    run(1)
    run(9)
}
`),
    },
    {
        name: 'a definition passed where more may be thrown',
        source: dual(`fn double(n) { n * 2 }
fn small(n) { if n > 5 { throw Big } else { n * 1 } }
fn apply(f, n) {
    try { f(n) } catch {
        Big -> 0 - 1
        Odd -> 0 - 2
    }
}
choose :: (Bool) => (Int) ={[Big, Odd]}> mut Int
fn choose(which) {
    if which { double } else { small }
}
fn run(which, n) {
    let f = choose(which)
    apply(f, n)
}
(run(true, 9), run(false, 9), run(false, 2))
`),
    },
    {
        name: 'a try inside a handler, and one inside a branch of a try',
        source: dual(`fn fail(n) {
    if n < 1 { throw A("first \${n}") } else if n < 2 { throw B("second \${n}") } else { "ok \${n}" }
}
fn run(n) {
    let mut log = "start"
    let result = try {
        let first = fail(n)
        match n {
            2 -> {
                try {
                    let _ = fail(0)
                    ()
                } catch {
                    A(why) -> {
                        log := "inner \${why}"
                        ()
                    }
                }
                first
            }
            _ -> first
        }
    } catch {
        A(why) -> {
            try { fail(1) } catch {
                B(other) -> "\${why} then \${other}"
                _ -> why
            }
        }
        B(why) -> why
    }
    "\${result}; \${log}"
}
(run(0), run(1), run(2), run(3))
`),
    },
    {
        name: 'errors that carry heap data through several frames',
        source: dual(`type Trail = [Start, Step(String, Trail)]
fn descend(n, mut trail) {
    if n < 1 { throw Lost([:"a", "b":], trail) } else { descend(n - 1, Trail.Step("at \${n}", trail)) }
}
fn name(mut trail) {
    match trail {
        Trail.Start -> "start"
        Step(here, rest) -> here
    }
}
fn middle(n) {
    let kept = [:"kept \${n}":]
    let out = descend(n, Trail.Start)
    "\${dup(kept[0])} \${out}"
}
fn run(n) {
    try { middle(n) } catch {
        Lost(items, trail) -> {
            let mut got = dup(items)
            "\${dup(~got[1])} \${name(dup(trail))}"
        }
    }
}
(run(0), run(3), run(20))
`),
    },
    {
        name: 'half-built values of every kind are freed',
        source: dual(`type Tree = [Leaf, Node(Tree, String, Tree)]
fn label(n) { if n > 5 { throw Big("big \${n}") } else { "node \${n}" } }
fn count(n) { if n > 5 { throw Big("count \${n}") } else { n * 1 } }
fn use(a, b, c) { "\${a} \${c}" }
fn attempt(which, n) {
    try {
        match which {
            0 -> {
                let t = Node(Node(Leaf, "inner \${n}", Leaf), label(n), Leaf)
                "tree"
            }
            1 -> use("first \${n}", count(n), "third \${n}")
            2 -> {
                let r = {name: "record \${n}", size: count(n)}
                "record"
            }
            3 -> {
                let mut v = [:"a \${n}", label(n), "c":]
                !v[1]
            }
            _ -> {
                let both = ([:"tuple \${n}":], Node(Leaf, "x \${n}", Leaf), label(n))
                "tuple"
            }
        }
    } catch {
        Big(why) -> why
    }
}
(
    attempt(0, 1), attempt(0, 9), attempt(1, 1), attempt(1, 9), attempt(2, 1),
    attempt(2, 9), attempt(3, 1), attempt(3, 9), attempt(4, 1), attempt(4, 9),
)
`),
    },
    {
        name: 'closures that hold heap data are freed or shared correctly',
        source: dual(`fn check(n) { if n > 5 { throw Big } else { () } }
fn run(n) {
    let word = "one \${n}"
    let plain = fn (i) {
        check(i)
        "\${word}"
    }
    let mut held = [:"mut \${n}":]
    let mut once = fn () {
        let mut mine = held
        check(n)
        mine[0] := "changed"
        !mine[0]
    }
    try {
        let a = plain(n)
        let b = once()
        "\${a} \${b} \${plain(n + 10)}"
    } catch {
        Big -> "caught"
    }
}
(run(1), run(9))
`),
    },
    {
        name: 'a throw while other lens arguments are set up',
        source: dual(`fn check(n) { if n > 5 { throw Big } else { n * 1 } }
fn set(mut ~a, mut ~b, n) {
    a := "set \${n}"
    b := "also \${n}"
    ()
}
fn run(n) {
    let mut pair = {left: "l", right: "r"}
    let mut names = [:"x", "y":]
    try {
        set(~pair.left, ~names[0], check(n))
    } catch {
        Big -> ()
    }
    try {
        set(~pair.right, ~names[check(n)], 0)
    } catch {
        Big -> ()
    }
    "\${dup(~pair.left)} \${dup(~pair.right)} \${dup(~names[0])} \${dup(~names[1])}"
}
(run(1), run(9))
`),
    },
    {
        name: 'a shared value read before a throw is released',
        source: dual(`type Box = [Box(String)]
fn check(n) { if n > 5 { throw Big } else { () } }
fn peek(box, n) {
    let copy = box
    let again = copy
    check(n)
    match again {
        Box(s) -> "\${s}"
    }
}
fn run(n) {
    let box = Box("boxed \${n}")
    let first = try { peek(box, n) } catch {
        Big -> "caught"
    }
    let second = try { peek(box, n - 8) } catch {
        Big -> "caught"
    }
    "\${first} / \${second}"
}
(run(1), run(9))
`),
    },
    {
        name: 'a dependency that lists what it throws',
        source: dual(`alias Svc = {get: (Int) ={[Big]}> Int}
use :: (Int) ={Svc, [Big]}> Int
fn use(n) { #get(n) }
fn bounded(n) { if n > 5 { throw Big } else { n * 1 } }
fn run(n) {
    inject get = bounded
    try { use(n) } catch {
        Big -> 0
    }
}
(run(9), run(2))
`),
    },
    {
        name: 'a union that holds a throwing function',
        source: dual(`type Job = [Job(() ={[Big(String)], ![]}> Int)]
fn make(n) {
    Job(fn () { if n > 5 { throw Big("too big: \${n}") } else { n * 1 } })
}
fn start(job) {
    match job {
        Job(f) -> {
            try { "\${f()}" } catch {
                Big(why) -> why
            }
        }
    }
}
(start(make(9)), start(make(2)))
`),
    },
    {
        name: 'recursion under a signature with a plain result',
        source: dual(`count :: (Int) ={[Bottom(Int)]}> Int
fn count(n) {
    if n > 50 { throw Bottom(n) } else { count(n + 1) + 1 }
}
down :: (Int) => Int
fn down(n) { if n > 0 { down(n - 1) } else { n * 1 } }
fn caught() {
    try { count(0) } catch {
        Bottom(n) -> n
    }
}
(caught(), down(3))
`),
    },
    {
        name: 'a union that takes what its function throws as a parameter',
        source: dual(`type Job(x) = [Job(() ={[...x], ![]}> Int), Done(Int)]
type Named(y) = [Named(Job(y), String)]
fn run(job) {
    match job {
        Job(f) -> f()
        Done(n) -> n * 1
    }
}
fn open(named) {
    match named {
        Named(job, name) -> {
            recordOutput(dup(name))
            run(job)
        }
    }
}
fn wrap(f) { Job(f) }
fn big() {
    try { run(Job(fn () { throw Big("big") })) } catch {
        Big(text) -> {
            recordOutput(text)
            1
        }
    }
}
fn small() {
    try { run(wrap(fn () { throw Small(2) })) } catch {
        Small(n) -> n * 1
    }
}
fn nested() {
    try { open(Named(Job(fn () { throw Deep("d") }), "x")) } catch {
        Deep(_) -> 3
    }
}
(big(), small(), nested(), run(Job(fn () { 4 })), run(Done(5)))
`),
    },
    {
        name: 'a throw from an `if` without `else`',
        source: dual(`alias HttpError = [
    NotFound(Int),
    Unauthorized(String)
]

someFn :: (Int) ={HttpError}> Int
fn someFn(input) {
    if input < 12 {
        throw NotFound(23)
    }
    15
}

fn run(n) {
    try {
        someFn(n)
    } catch {
        NotFound(value) -> 10
        Unauthorized(value) -> 14
    }
}
(run(5), run(20))
`),
    },
    {
        name: 'short try returns a result for success and each failure case',
        source: dual(`alias InputError = [Negative(Int), Zero, Bad(String)]
alias Outcome(a, e) = [Ok(a), Err(e)]
checked :: (Int) ={InputError}> Int
fn checked(n) {
    if n < 0 { throw Negative(n) } else if n == 0 { throw Zero } else if n > 10 { throw Bad("too big \${n}") } else { n }
}
fn parse(n): Outcome(Int, InputError) { try checked(n) }
fn plain(n): Outcome(Int, []) { try { n + 1 } }
fn show(r) {
    match r {
        Ok(n) -> "ok \${n}"
        Err(Negative(k)) -> "neg \${0 - k}"
        Err(Zero) -> "zero"
        Err(Bad(why)) -> "bad \${why}"
    }
}
fn showPlain(r) { match r { Ok(n) -> "ok \${n}"\n Err(_) -> "err" } }
(show(parse(3)), show(parse(-2)), show(parse(0)), show(parse(11)), showPlain(plain(3)), showPlain(plain(-1)))
`),
    },
    {
        name: 'short try with an inferred open error row matches each failure case',
        source: dual(`fn wrap(g) { try g() }
fn one() { throw A\n 1 }
fn two() { throw B\n 2 }
fn show(r) { match r { Ok(n) -> "ok \${n}"\n Err(A) -> "a"\n Err(B) -> "b" } }
(show(wrap(one)), show(wrap(two)))
`),
    },
    {
        name: 'short try moves linear values and runs cleanup before Err',
        source: dual(`type linear Conn = [Conn(Int)]
fn noisy(label, mut n) ~{
    lens x <- n
    recordOutput("end \${label} \${x}")
}
fn finish(mut c: Conn) { match c { Conn.Conn(n) -> recordOutput("closed \${n}") } }
fn check(n) { if n > 5 { throw Big(Conn.Conn(n + 0)) } else { () } }
fn run(n) {
    let mut r = try {
        let mut c = ~noisy("c", n + 0)
        check(n)
        c := n + 10
        Conn.Conn(n + 0)
    }
    match r {
        mut Ok(conn) -> { recordOutput("ok")\n finish(conn) }
        mut Err(Big(conn)) -> { recordOutput("err")\n finish(conn) }
    }
}
{
    run(2)
    run(9)
}
`),
    },
];
