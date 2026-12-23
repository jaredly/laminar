const dual = '// laminar: dual\n';
/** Programs with their results, as the reference evaluator reports them. */
export const diSamples: [name: string, source: string, result: unknown][] = [
    [
        'the example from the plan',
        `fn log(message) { "\${#now()} \${message}" }
fn fetch(mut url) {
    (log("get \${dup(~url)}"), #get(url))
}
fn noon() { "noon" }
fn contents(url) { "contents of \${url}" }
fn main() {
    inject now = noon
    inject get = contents
    fetch("a")
}
main()`,
        ['noon get a', 'contents of a'],
    ],
    [
        'plain data entries',
        `fn f() { (#a + 1, #b) }
{
    inject b = "bee"
    inject a = 41
    f()
}`,
        [42, 'bee'],
    ],
    [
        'callbacks with different needs',
        `fn both(g, h) { (g(), h()) }
fn a() { dup(#x) }
fn b() { dup(#y) }
{
    inject x = "x"
    inject y = 2
    both(a, b)
}`,
        ['x', 2],
    ],
    [
        'one definition at two layouts and at none',
        `fn call(g) { g(1) }
fn plus(n) { n + #k }
fn times(n) { n * #z }
fn inc(n) { n + 1 }
{
    inject k = 10
    inject z = 3
    (call(plus), call(times), call(inc))
}`,
        [11, 3, 2],
    ],
    [
        'a definition that needs nothing where needs are expected',
        `fn apply2(g, h) { (g(1), h(2)) }
fn plus(n) { n + #k }
fn inc(n) { n + 1 }
{
    inject k = 10
    apply2(plus, inc)
}`,
        [11, 3],
    ],
    [
        'an import where needs are expected',
        `fn use(g, h) { (g(), h()) }
fn k() { dup(#k) }
{
    inject k = 1
    use(k, heapsize)
}`,
        [1, 0],
    ],
    [
        'a closure made under inject reads its caller',
        `fn mk() {
    inject a = "inner"
    fn () { #a }
}
{
    let f = mk()
    inject a = "outer"
    f()
}`,
        'outer',
    ],
    [
        'inject over an entry of another type',
        `fn f() {
    let before = #a + 1
    let inner = {
        inject a = "s"
        #a
    }
    (before, inner, #a + 2)
}
{
    inject a = 1
    f()
}`,
        [2, 's', 3],
    ],
    [
        'a callback under inject sees the injected entry',
        // The new logger captures the outer one, so pure mode would refuse it.
        `// laminar: dual
fn quietly(job) {
    let loud = #log
    inject log = fn (m) { loud("(quiet) \${m}") }
    job()
}
fn job() { #log("hi") }
{
    inject log = fn (m) { "log: \${m}" }
    (quietly(job), job())
}`,
        ['log: (quiet) hi', 'log: hi'],
    ],
    [
        'an injected function is bound at its inject',
        `fn noon() { "noon" }
fn night() { "night" }
fn stamp(m) { "\${#now()} \${m}" }
fn go() {
    inject now = noon
    inject log = stamp
    inject now = night
    (#log("a"), #now())
}
go()`,
        ['noon a', 'night'],
    ],
    [
        'an injected definition with needs',
        `fn stamped(m) { "\${#now()} \${m}" }
fn noon() { "noon" }
fn go() {
    inject now = noon
    inject log = stamped
    #log("b")
}
go()`,
        'noon b',
    ],
    [
        'a record of functions as an entry',
        `fn got(u) { "got \${u}" }
fn go() {
    inject http = {get: got, tag: "t"}
    #http.get("x")
}
go()`,
        'got x',
    ],
    [
        'recursion under inject with a declaration',
        `f :: (mut Int) ={depth: Int}> Int
fn f(mut n) { if !n > 0 then {
    inject depth = !n
    f(n - 1)
} else #depth }
{
    inject depth = 100
    f(3)
}`,
        1,
    ],
    [
        'a closed definition called with more entries',
        `f :: () ={a: Int}> Int
fn f() { #a }
fn g() { (f(), #b) }
{
    inject b = "b"
    inject a = 7
    g()
}`,
        [7, 'b'],
    ],
    [
        'a closed parameter called with more entries',
        `type Clock = {now: String}
f :: (() ={Clock}> mut String) ={Clock, a: String}> (String, String)
fn f(g) { (#a, g()) }
fn tick() { "tick \${#now}" }
{
    inject a = "A"
    inject now = "noon"
    f(tick)
}`,
        ['A', 'tick noon'],
    ],
    [
        'heap entries read twice',
        `fn first() {
    let mut v = dup(#v)
    dup(~v[0])
}
{
    inject v = [:"a", "b":]
    inject s = "str"
    (first(), first(), #s, #s)
}`,
        ['a', 'a', 'str', 'str'],
    ],
    [
        'dual: plain values through calls',
        dual +
            `fn log(message) { "\${#now()} \${message}" }
fn fetch(url) {
    (log("get \${url}"), #get(url))
}
fn main() {
    inject now = fn () { "noon" }
    inject get = fn (url) { "contents of \${url}" }
    (fetch("a"), fetch("b"))
}
main()`,
        [
            ['noon get a', 'contents of a'],
            ['noon get b', 'contents of b'],
        ],
    ],
    [
        'dual: a callback that takes `mut`, written and stored',
        dual +
            `fn first(mut v) { v[0] := "changed"\n v }
type IndexError = [IndexOutOfBounds({index: Int, length: Int})]
ap :: (mut (mut Vector(String)) ={IndexError}> Vector(String)) ={step: (mut Vector(String)) ={IndexError}> Vector(String), IndexError}> (Vector(String), Vector(String))
fn ap(mut f) {
    let v = [:"a", "b":]
    (f(dup(v)), #step(dup(v)))
}
fn go() {
    inject step = first
    ap(first)
}
go()`,
        [
            ['changed', 'b'],
            ['changed', 'b'],
        ],
    ],
    [
        'dual: a definition as a declared entry',
        dual +
            `fn get(u) { "g \${u}" }
f :: (String) ={get: (String) => String}> (String, String)
fn f(u) { (#get(u), #get(u)) }
fn go() {
    inject get = get
    f("x")
}
go()`,
        ['g x', 'g x'],
    ],
    [
        'dual: a shared vector entry is not written through',
        dual +
            `fn peek() {
    let v = #v
    let mut own = dup(v)
    own[0] := "changed"
    own
}
fn go() {
    inject v = [:"a", "b":]
    (peek(), #v, peek())
}
go()`,
        [
            ['changed', 'b'],
            ['a', 'b'],
            ['changed', 'b'],
        ],
    ],
    [
        'an adapter with arguments',
        `fn both(g, h) { (g(1), h(2)) }
fn plus(n) { n + #k }
fn double(n) { n * 2 }
fn go() {
    inject k = 10
    both(plus, double)
}
go()`,
        [11, 4],
    ],
    [
        'a definition that needs nothing as an entry',
        `fn noon() { "noon" }
fn pick() {
    inject now = noon
    #now()
}
pick()`,
        'noon',
    ],
    [
        'entries read in branches',
        `fn f(c) { if c then #a else #b }
{
    inject a = "A"
    inject b = "B"
    (f(true), f(false))
}`,
        ['A', 'B'],
    ],
    [
        'a dependency in the setup of a computed lens',
        dual +
            `fn conn() ~{
    lens fd <- #base + 1
    try {print("done")} catch {IoError(_) -> ()}
}
fn go() {
    inject base = 10
    let c = ~conn()
    dup(~c)
}
go()`,
        11,
    ],
    [
        'a lens function with needs',
        `fn bump(~c) { c := c + #step }
{
    inject step = 5
    let mut n = 1
    bump(~n)
    n
}`,
        6,
    ],
    [
        'a union with an unused needs row',
        `type Job(e) := [Job(() ={e, ![]}> Int)]
fn run(j) { match j { Job.Job(f) -> f() } }
fn one() { 1 }
run(Job.Job(one))`,
        1,
    ],
    [
        'a union with a needy function',
        `type Job(e) := [Job(() ={e, ![]}> Int)]
fn run(j) { match j { Job.Job(f) -> f() } }
fn needy() { #a + 0 }
{
    inject a = 5
    run(Job.Job(needy))
}`,
        5,
    ],
    [
        'inferred recursion',
        'fn count(mut n) { if !n > 0 then count(n - #step) else !n }\n{\n    inject step = 2\n    count(7)\n}',
        -1,
    ],
    [
        'mutate a copy of an entry',
        'fn change() {\n    let mut v = dup(#v)\n    v[0] := "changed"\n    dup(~v[0])\n}\n{\n    inject v = [:"a", "b":]\n    (change(), change(), #v)\n}',
        ['changed', 'changed', ['a', 'b']],
    ],
    [
        'closure escapes to another layout',
        'fn mk(tag) { fn () { "${tag} ${#a}" } }\nfn use(f) {\n    inject b = "extra"\n    inject c = "more"\n    (f(), #b)\n}\n{\n    let f = mk("t")\n    inject a = "A"\n    use(f)\n}',
        ['t A', 'extra'],
    ],
    [
        'generic over types and layouts',
        'fn get(x) { (x, #k) }\n{\n    let first = {\n        inject k = 1\n        get("s")\n    }\n    let second = {\n        inject k = "two"\n        get(true)\n    }\n    (first, second)\n}',
        [
            ['s', 1],
            [true, 'two'],
        ],
    ],
    [
        'callbacks in a list',
        'fn one() { dup(#a) }\nfn two() { #a + 1 }\nfn sum(list) {\n    match list {\n        [f, ...rest] -> f() + sum(rest)\n        [] -> 0\n    }\n}\nsums :: () ={a: Int}> Int\nfn sums() { sum([one, two]) }\n{\n    inject a = 10\n    sums()\n}',
        21,
    ],
    [
        'inject in a match arm',
        'fn f(c) {\n    match c {\n        true -> {\n            inject a = "yes"\n            #a\n        }\n        false -> #a\n    }\n}\n{\n    inject a = "no"\n    (f(true), f(false))\n}',
        ['yes', 'no'],
    ],
    [
        // Pure mode never copies a function, so this is the dual language's shared closure.
        'copy a needy closure',
        dual +
            'fn mk() { fn () { #a } }\nfn go() {\n let f = mk()\n inject a = 5\n let g = f\n (g(), f())\n }\ngo()',
        [5, 5],
    ],
    [
        'function sent over a channel needs the receiver',
        dual +
            'fn worker(jobs, replies) {\n    let mut job = chanRecv(jobs)\n    inject who = "worker"\n    chanSend(replies, job())\n}\nfn go() {\n    let jobs = chanNew()\n    let replies = chanNew()\n    spawn(fn () { worker(jobs, replies) })\n    chanSend(jobs, fn () { "job run by ${#who}" })\n    chanRecv(replies)\n}\ngo()',
        'job run by worker',
    ],
    [
        'spawn passes ambient entries',
        dual +
            'fn report(replies) {\n    let v = #v\n    let mut own = dup(v)\n    chanSend(replies, try {Some("${#name}: ${dup(~own[1])}")} catch {IndexOutOfBounds(_) -> None})\n}\nfn go() {\n    inject name = "task"\n    inject v = [:"a", "b":]\n    let replies = chanNew()\n    spawn(fn () { report(replies) })\n    spawn(fn () { report(replies) })\n    (chanRecv(replies), chanRecv(replies), #name, #v)\n}\ngo()',
        [
            { kind: 'variant', name: 'Some', items: ['task: b'] },
            { kind: 'variant', name: 'Some', items: ['task: b'] },
            'task',
            ['a', 'b'],
        ],
    ],
    [
        'dual: mut copy of a need',
        dual +
            'fn go() {\n    inject v = [:1:]\n    let mut own = dup(#v)\n    own[0] := 2\n    (dup(~own), #v)\n}\ngo()',
        [[2], [1]],
    ],
    [
        'entry is record, field read twice',
        'fn f() { (#cfg.name, #cfg.n + 1) }\n{\n    inject cfg = {name: "svc", n: 1}\n    f()\n}',
        ['svc', 2],
    ],
];
