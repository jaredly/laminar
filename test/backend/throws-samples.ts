/**
 * Programs that throw and catch (docs/exceptions-plan.md). Lens cleanups print, so the output
 * says in what order they ran on the way out. Every backend must print and return the same.
 */
const dual = (source: string) => `// laminar: dual\n${source}`;

export const throwsSamples: { name: string; source: string }[] = [
    {
        name: 'the example at the top of the plan',
        source: dual(`type HttpError = [NotFound(Number), Unauthorized(String)]

someFn :: (Number) ={HttpError}> Number
fn someFn(input) {
    if input < 12 then throw NotFound(23) else ()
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
    if n < 1 then throw A(10) else if n < 2 then throw B("two") else if n < 3 then throw C else n * 1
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
    if n < 1 then throw A else if n < 2 then throw B(1) else n * 1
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
    print("end \${label} \${x}")
}
fn deep(stop) {
    let a = ~noisy("a", 1)
    let b = ~noisy("b", 2)
    if stop then throw Stop else ()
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
        source: dual(`fn store(~v, n) {
    v[0] := n + 0
    if n > 5 then throw Big(n) else ()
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
        source: dual(`type Pair {
    Pair(Number, String)
}
fn poke(~pair, n) {
    match ~pair {
        Pair(count, label) -> {
            count := n + 0
            if n > 5 then throw Big else ()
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
        source: dual(`fn double(n) { if n > 5 then throw Big else n * 2 }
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
        source: dual(`type linear Conn {
    Conn(Number)
}
fn finish(mut c) {
    match c {
        Conn(n) -> print("closed \${n}")
    }
}
fn check(n) { if n > 5 then throw Big else () }
fn run(n) {
    let mut c = Conn(n + 0)
    try {
        check(n)
        print("passed")
        finish(c)
    } catch {
        Big -> {
            print("failed")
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
        source: dual(`type List2 {
    Nil
    Link(String, List2)
}
fn check(n) { if n > 2 then throw Deep("at \${n}") else () }
fn build(n, mut acc) {
    let note = "note \${n}"
    let mut extra = [:"extra \${n}", "x":]
    check(n)
    build(n + 1, Link("link \${note}", acc))
}
fn temporaries(n) {
    ([:"a \${n}":], "b \${n}", check(n), [:"c":])
}
fn run(n) {
    try {
        let _ = temporaries(n)
        let _ = build(0, Nil)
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
    safe(fn (x) { if x > 5 then throw Big else x * 2 }, 3),
    safe(fn (x) { if x > 100 then throw Big else x * 2 }, 3),
)
`),
    },
    {
        name: 'an owned lens captured by a closure that throws ends once',
        source: dual(`fn noisy(mut n) ~{
    lens x <- n
    print("ended \${x}")
}
fn run(stop) {
    let a = ~noisy(5)
    let mut task = fn () {
        a := 6
        if stop then throw Stop else ()
    }
    try { task() } catch {
        Stop -> print("caught")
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
    print("ended \${x}")
}
fn consume(mut ~h, stop) {
    if stop then throw Stop else ()
    h := "used"
    ()
}
fn run(early, stop) {
    try {
        let h = ~noisy("h")
        if early then throw Early else ()
        consume(~h, stop)
        print("done")
    } catch {
        Stop -> print("stopped")
        Early -> print("early")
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
        source: dual(`fn check(n) { if n > #limit() then throw Over(n) else n * 1 }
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
    if n > 50 then throw Bottom(n) else count(n + 1) + 1
}
try { count(0) } catch {
    Bottom(n) -> n
}
`),
    },
];
